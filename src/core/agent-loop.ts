/**
 * Agent Loop 实现——Agent 主循环的核心逻辑
 *
 * 设计缘由：参考 OpenCode 的事件驱动架构，但用 AsyncGenerator 替代 pubsub
 * （参见 Negotiation.md 1.4），实现更简单、类型更安全。
 *
 * 工具执行策略（参见 Negotiation.md 1.3）：
 * - readOnly 工具（read/glob/grep）并发执行——它们不会修改文件系统
 * - 写操作工具（write/edit/bash/container）串行执行——避免竞态条件
 *
 * 循环流程：
 * 1. 组装 system prompt + 历史 + 用户输入 → 发给 Provider
 * 2. 如果 LLM 返回 tool_calls → 分组执行（并发/串行） → 结果注入下一轮
 * 3. 如果 LLM 返回纯文本 → 流式输出给调用方 → 循环结束
 */
import type { Provider } from "./provider.ts";
import type { Session } from "./session.ts";
import type { Tool, ToolCall, ToolResult } from "./tool.ts";
import type { Agent, AgentRunOptions, CoreFactory } from "./agent.ts";
import { AgentRunMode, CoreName } from "./agent.ts";
import type { StreamEvent } from "../types/events.ts";
import { StreamEventType } from "../types/events.ts";
import type { ChatMessage, ToolCallContent } from "../types/messages.ts";
import { MessageRole } from "../types/messages.ts";
import { ContentPartType } from "../types/messages.ts";
import type { ToolRegistry } from "../tools/registry.ts";

/** Agent Loop 实现——组合式设计，不含继承 */
export class AgentLoop implements Agent {
  /** 中断控制器——Ctrl+C 时触发 */
  private abortController: AbortController | null = null;

  constructor(
    public readonly provider: Provider,
    public readonly session: Session,
    public readonly tools: readonly Tool[],
    /** 依赖 ToolRegistry 来判断 readOnly 和执行工具 */
    private readonly registry: ToolRegistry,
  ) {}

  async *run(
    prompt: string,
    options: AgentRunOptions,
  ): AsyncGenerator<StreamEvent> {
    this.abortController = new AbortController();

    // —— 组装消息列表 ——

    const systemPrompt = options.systemPrompt ?? "You are a helpful AI assistant with access to tools. Use them when needed.";

    const messages: ChatMessage[] = [
      { role: MessageRole.System, content: systemPrompt },
    ];

    // 加载会话历史（Phase 2 会从 SQLite 读取，当前从内存）
    const history = await this.session.getMessages();
    for (const msg of history) {
      for (const part of msg.parts) {
        switch (part.type) {
          case ContentPartType.Text:
            messages.push({ role: msg.role, content: part.text });
            break;
          case ContentPartType.ToolCall:
            messages.push({
              role: msg.role,
              content: "",
              toolCalls: [part],
            });
            break;
          case ContentPartType.ToolResult:
            messages.push({
              role: MessageRole.Tool,
              content: part.content,
              toolCallId: part.callId,
            });
            break;
        }
      }
    }

    // 追加当前用户输入
    messages.push({ role: MessageRole.User, content: prompt });

    // 获取可用工具的 info（过滤掉不可用的，如没有 docker 的 container）
    const toolInfos = this.registry.getAvailableToolInfos(options.toolWhitelist);

    let iteration = 0;
    let continueLoop = true;

    // —— 主循环：最多迭代 maxIterations 次 ——
    while (continueLoop && iteration < options.maxIterations) {
      // 检查是否被用户中断
      if (this.abortController.signal.aborted) {
        yield { type: StreamEventType.Error, message: "Aborted by user", recoverable: false };
        return;
      }

      iteration++;

      // 调用 Provider 流式输出
      let responseContent = "";
      const toolCalls: ToolCallContent[] = [];
      let finishReason = "";
      let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

      for await (const event of this.provider.stream(messages, toolInfos)) {
        switch (event.type) {
          case StreamEventType.TextDelta:
            responseContent += event.content;
            yield event;
            break;
          case StreamEventType.ThinkingDelta:
            yield event;
            break;
          case StreamEventType.ToolCall:
            // 收集所有 tool_call，等本轮结束后统一执行
            toolCalls.push({
              type: ContentPartType.ToolCall,
              callId: event.callId,
              toolName: event.toolName,
              arguments: event.arguments,
            });
            yield event;
            break;
          case StreamEventType.Complete:
            finishReason = event.finishReason;
            usage = event.usage;
            break;
          case StreamEventType.Error:
            yield event;
            if (!event.recoverable) {
              return;
            }
            break;
          case StreamEventType.ToolResult:
            // Provider stream 不会产出 tool_result，这是本地工具执行后才发出的
            break;
        }
      }

      // 如果没有 tool calls，本轮结束
      if (toolCalls.length === 0 || finishReason !== "tool_calls") {
        messages.push({
          role: MessageRole.Assistant,
          content: responseContent,
        });
        yield { type: StreamEventType.Complete, finishReason: "stop", usage };
        continueLoop = false;
        continue;
      }

      // 追加含 tool_calls 的 assistant 消息
      messages.push({
        role: MessageRole.Assistant,
        content: responseContent,
        toolCalls,
      });

      // —— 执行工具调用（readOnly 并发，写操作串行）——
      const results = await this.executeToolCalls(toolCalls);

      // 将结果注入对话，供下一轮 LLM 消费
      for (const result of results) {
        yield {
          type: StreamEventType.ToolResult,
          callId: result.callId,
          content: result.content,
          isError: result.isError,
        };
        messages.push({
          role: MessageRole.Tool,
          content: result.content,
          toolCallId: result.callId,
        });
      }
    }

    // 达到最大迭代次数
    if (iteration >= options.maxIterations) {
      yield {
        type: StreamEventType.Error,
        message: `Max iterations reached (${options.maxIterations})`,
        recoverable: true,
      };
    }

    this.abortController = null;
  }

  /** 用户中断（Ctrl+C） */
  abort(): void {
    if (this.abortController !== null) {
      this.abortController.abort();
    }
  }

  /**
   * 执行多个 tool calls，readOnly 并发，写操作串行
   *
   * 分组策略：read/glob/grep 是只读的，可以放心并发；
   * write/edit/bash/container 有副作用，必须串行保证顺序。
   * 这是混合策略（参见 Negotiation.md 1.3 方案 C）
   */
  private async executeToolCalls(calls: readonly ToolCallContent[]): Promise<ToolResult[]> {
    const readOnlyCalls: { index: number; call: ToolCall }[] = [];
    const writeCalls: { index: number; call: ToolCall }[] = [];

    for (let i = 0; i < calls.length; i++) {
      const tc = calls[i];
      const call: ToolCall = { callId: tc.callId, toolName: tc.toolName, arguments: tc.arguments };
      if (this.registry.isToolReadOnly(tc.toolName)) {
        readOnlyCalls.push({ index: i, call });
      } else {
        writeCalls.push({ index: i, call });
      }
    }

    // 预分配结果数组，保持与 calls 一致的顺序
    const results: ToolResult[] = new Array(calls.length);

    // 并发执行 readOnly 工具
    if (readOnlyCalls.length > 0) {
      const promises = readOnlyCalls.map(({ index, call }) =>
        this.registry.execute(call).then((result) => {
          results[index] = result;
        })
      );
      await Promise.all(promises);
    }

    // 串行执行写操作——保证不会并发修改文件系统
    for (const { index, call } of writeCalls) {
      results[index] = await this.registry.execute(call);
    }

    return results;
  }
}

/**
 * OpenCode 风格核心工厂
 * 当前只有一套实现，Phase 3 会增加 OpenClaw 和 Hermes 风格
 */
export class OpenCodeCoreFactory implements CoreFactory {
  readonly name = CoreName.OpenCode;

  createAgent(
    provider: Provider,
    session: Session,
    registry: ToolRegistry,
  ): Agent {
    // 从 registry 提取所有工具实例传给 AgentLoop
    const tools: Tool[] = registry.listToolInfos()
      .map((info) => registry.get(info.name))
      .filter((t): t is Tool => t !== null);

    return new AgentLoop(provider, session, tools, registry);
  }
}
