/**
 * OpenClaw 风格核心——基于 Skill 机制的 Agent 实现
 *
 * 设计缘由（参见 Negotiation.md 3.2 方案 C）：
 * OpenClaw 核心的差异化在于：
 * - Skill 加载器：通过 SkillRegistry 管理预打包的能力单元
 * - 动态提示词：加载 Skill 后，buildPrompt() 的输出注入 system prompt
 * - 工具白名单：Skill 的 requiredTools 约束 Agent 只使用相关工具
 *
 * 与 OpenCode 核心（AgentLoop）的区别：
 * - OpenCode 是通用 Agent，所有工具都可用，没有 Skill 概念
 * - OpenClaw 是 Skill 驱动的 Agent，用户选择一个 Skill 后 Agent 行为被约束
 */
import type { Provider } from "./provider.ts";
import type { Session } from "./session.ts";
import type { Tool, ToolCall, ToolResult } from "./tool.ts";
import type { Agent, AgentRunOptions, CoreFactory } from "./agent.ts";
import { CoreName } from "./agent.ts";
import type { StreamEvent } from "../types/events.ts";
import { StreamEventType } from "../types/events.ts";
import type { ChatMessage, ToolCallContent } from "../types/messages.ts";
import { MessageRole, ContentPartType } from "../types/messages.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { Skill, SkillContext } from "../skills/types.ts";
import { SkillRegistry } from "../skills/types.ts";

/** OpenClaw 核心 Agent 实现 */
export class OpenClawAgent implements Agent {
  private abortController: AbortController | null = null;
  private activeSkill: Skill | null = null;

  constructor(
    public readonly provider: Provider,
    public readonly session: Session,
    public readonly tools: readonly Tool[],
    private readonly registry: ToolRegistry,
    private readonly skillRegistry: SkillRegistry | null,
  ) {}

  /** 加载一个 Skill——约束后续行为 */
  loadSkill(skillName: string, args: readonly string[]): boolean {
    if (this.skillRegistry === null) {
      return false;
    }
    const skill = this.skillRegistry.get(skillName);
    if (skill === null) {
      return false;
    }
    this.activeSkill = skill;
    return true;
  }

  async *run(
    prompt: string,
    options: AgentRunOptions,
  ): AsyncGenerator<StreamEvent> {
    this.abortController = new AbortController();

    // 组装 system prompt：基础 + Skill 注入
    const basePrompt = options.systemPrompt ?? "You are a helpful AI assistant with access to tools. Use them when needed.";
    let systemPrompt = basePrompt;

    if (this.activeSkill !== null) {
      const skillContext: SkillContext = {
        args: [],
        cwd: Deno.cwd(),
        sessionId: this.session.id,
      };
      const skillPrompt = this.activeSkill.buildPrompt(skillContext);
      systemPrompt = `${basePrompt}\n\n${skillPrompt}`;
    }

    const messages: ChatMessage[] = [
      { role: MessageRole.System, content: systemPrompt },
    ];

    // 加载会话历史
    const history = await this.session.getMessages();
    for (const msg of history) {
      for (const part of msg.parts) {
        switch (part.type) {
          case ContentPartType.Text:
            messages.push({ role: msg.role, content: part.text });
            break;
          case ContentPartType.ToolCall:
            messages.push({ role: msg.role, content: "", toolCalls: [part] });
            break;
          case ContentPartType.ToolResult:
            messages.push({ role: MessageRole.Tool, content: part.content, toolCallId: part.callId });
            break;
        }
      }
    }

    messages.push({ role: MessageRole.User, content: prompt });

    // 工具白名单：Skill 的 requiredTools 或用户指定的 whitelist
    let toolWhitelist = options.toolWhitelist;
    if (toolWhitelist === void 0 && this.activeSkill !== null) {
      toolWhitelist = this.activeSkill.tools();
    }
    const toolInfos = this.registry.getAvailableToolInfos(toolWhitelist);

    let iteration = 0;
    let continueLoop = true;

    while (continueLoop && iteration < options.maxIterations) {
      if (this.abortController.signal.aborted) {
        yield { type: StreamEventType.Error, message: "Aborted by user", recoverable: false };
        return;
      }

      iteration++;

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
            if (!event.recoverable) { return; }
            break;
          case StreamEventType.ToolResult:
            break;
        }
      }

      if (toolCalls.length === 0 || finishReason !== "tool_calls") {
        messages.push({ role: MessageRole.Assistant, content: responseContent });
        yield { type: StreamEventType.Complete, finishReason: "stop", usage };
        continueLoop = false;
        continue;
      }

      messages.push({ role: MessageRole.Assistant, content: responseContent, toolCalls });

      // 工具执行（复用 AgentLoop 的 readOnly 并发 + 写串行策略）
      const results = await this.executeToolCalls(toolCalls);

      for (const result of results) {
        yield {
          type: StreamEventType.ToolResult,
          callId: result.callId,
          content: result.content,
          isError: result.isError,
        };
        messages.push({ role: MessageRole.Tool, content: result.content, toolCallId: result.callId });
      }
    }

    if (iteration >= options.maxIterations) {
      yield { type: StreamEventType.Error, message: `Max iterations reached (${options.maxIterations})`, recoverable: true };
    }

    this.abortController = null;
  }

  abort(): void {
    if (this.abortController !== null) {
      this.abortController.abort();
    }
  }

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

    const results: ToolResult[] = new Array(calls.length);

    if (readOnlyCalls.length > 0) {
      const promises = readOnlyCalls.map(({ index, call }) =>
        this.registry.execute(call).then((result) => { results[index] = result; })
      );
      await Promise.all(promises);
    }

    for (const { index, call } of writeCalls) {
      results[index] = await this.registry.execute(call);
    }

    return results;
  }
}

/** OpenClaw 风格核心工厂 */
export class OpenClawCoreFactory implements CoreFactory {
  readonly name = CoreName.OpenClaw;

  constructor(private readonly skillRegistry: SkillRegistry | null) {}

  createAgent(provider: Provider, session: Session, registry: ToolRegistry): Agent {
    const tools = registry.listToolInfos()
      .map((info) => registry.get(info.name))
      .filter((t): t is Tool => t !== null);

    return new OpenClawAgent(provider, session, tools, registry, this.skillRegistry);
  }
}
