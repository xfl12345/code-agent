/**
 * Hermes 风格核心——并发工具执行 + Toolset 分组的 Agent 实现
 *
 * 设计缘由（参见 Negotiation.md 3.2 方案 C）：
 * Hermes 核心的差异化在于：
 * - Toolset 分组：通过 ToolsetRegistry 管理预定义的工具分组，
 *   Agent 加载一个 Toolset 后只暴露该组的工具
 * - 运行时切换：用户可以通过 /toolset 命令实时切换工具组
 * - 增强并发策略：在 OpenCode 的 readOnly/write 分类基础上，
 *   增加路径冲突检测和安全性分级（参考 Hermes 的 tool_executor.py）
 * - Provider 降级：当 Provider 返回 rate_limit 或 server_error 时，
 *   自动尝试降级策略（如减少 maxTokens 重试）
 *
 * 与 OpenCode 核心（AgentLoop）的区别：
 * - OpenCode 是通用 Agent，所有工具都可用，简单 readOnly/write 并发
 * - Hermes 是 Toolset 驱动的 Agent，工具集合可动态切换，
 *   并发策略更精细（路径冲突检测、安全性分级）
 *
 * 与 OpenClaw 核心（OpenClawAgent）的区别：
 * - OpenClaw 用 Skill 约束行为（含动态提示词），由 LLM 选择
 * - Hermes 用 Toolset 约束工具范围，由用户显式切换
 */
import type { Provider } from "./provider.ts";
import type { Session } from "./session.ts";
import type { Tool, ToolCall, ToolResult } from "./tool.ts";
import { BuiltinToolName } from "./tool.ts";
import type { Agent, AgentRunOptions, CoreFactory } from "./agent.ts";
import { CoreName } from "./agent.ts";
import type { StreamEvent } from "../types/events.ts";
import { StreamEventType } from "../types/events.ts";
import type { ChatMessage, ToolCallContent } from "../types/messages.ts";
import { MessageRole, ContentPartType } from "../types/messages.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { ToolsetRegistry } from "./toolset.ts";

// —— 工具并发安全分级 ——

/**
 * 工具并发安全等级
 *
 * 参考 Hermes 的 tool_executor.py 的安全分类系统，
 * 在 OpenCode 的 readOnly/write 分类基础上细化：
 *
 * - NeverParallel：永远不能并发执行（如需要用户交互的工具）
 * - ParallelSafe：总是可以安全并发（只读、无共享状态）
 * - PathScoped：路径作用域——同一文件/目录的多个操作不能并发
 * - Sequential：有副作用的写操作，必须串行（兜底默认）
 */
export enum ConcurrencySafety {
  /** 永远不能并发（如需要用户交互的工具） */
  NeverParallel = "never_parallel",
  /** 总是可以安全并发（只读、无共享状态） */
  ParallelSafe = "parallel_safe",
  /** 路径作用域——同路径不并发，不同路径可并发 */
  PathScoped = "path_scoped",
  /** 有副作用的写操作，必须串行 */
  Sequential = "sequential",
}

/** 所有安全等级 */
export const ConcurrencySafeties: readonly ConcurrencySafety[] = Object.values(ConcurrencySafety);

/** 永远不能并发的工具集合 */
const NEVER_PARALLEL_TOOLS: ReadonlySet<string> = new Set([
  // 目前没有需要用户交互的工具，预留扩展位
]);

/** 总是可以安全并发的工具集合（只读、无共享状态） */
const PARALLEL_SAFE_TOOLS: ReadonlySet<string> = new Set([
  BuiltinToolName.READ,
  BuiltinToolName.GLOB,
  BuiltinToolName.GREP,
]);

/** 路径作用域工具——同路径不并发，不同路径可并发 */
const PATH_SCOPED_TOOLS: ReadonlySet<string> = new Set([
  BuiltinToolName.READ,
  BuiltinToolName.WRITE,
  BuiltinToolName.EDIT,
]);

/**
 * 最大并发工具执行数
 *
 * 限制并发度的原因：
 * - 避免过多并发工具调用导致资源耗尽（文件描述符、内存）
 * - Hermes 默认 max_workers=8，这里采用保守值 4
 */
const MAX_CONCURRENT_TOOLS = 4;

/**
 * 从工具调用参数中提取路径参数
 *
 * 路径冲突检测需要知道每个工具调用操作的是哪个路径。
 * 这个函数从 arguments JSON 中提取第一个看起来像路径的参数。
 * 如果提取失败返回空字符串——冲突检测会保守处理（视为冲突）。
 */
function extractPathFromArgs(toolName: string, argsJson: string): string {
  try {
    const args = JSON.parse(argsJson);
    // 不同工具的路径参数名不同
    switch (toolName) {
      case BuiltinToolName.READ:
      case BuiltinToolName.WRITE:
      case BuiltinToolName.EDIT:
        return args.file_path ?? args.path ?? "";
      case BuiltinToolName.GLOB:
        return args.pattern ?? "";
      case BuiltinToolName.GREP:
        return args.path ?? "";
      default:
        return "";
    }
  } catch {
    return "";
  }
}

/**
 * 判断两个路径是否可能冲突
 *
 * 使用简单的字符串前缀匹配：
 * - /a/b 和 /a/b/c → 冲突（一个是另一个的前缀）
 * - /a/b 和 /a/d → 不冲突
 *
 * 这是一个保守的近似——实际上 /a/../b 和 /a/b 是同一路径，
 * 但路径规范化在这里不值得额外复杂度。
 */
function pathsOverlap(pathA: string, pathB: string): boolean {
  if (pathA.length === 0 || pathB.length === 0) {
    // 路径未知时保守处理——视为冲突
    return true;
  }
  return pathA.startsWith(pathB) || pathB.startsWith(pathA);
}

/**
 * Provider 错误分类——用于降级策略
 *
 * 参考 Hermes 的 error_classifier.py，将 Provider 错误分为几类，
 * 每类有不同的处理策略。
 */
export enum ProviderErrorClass {
  /** 速率限制——可以等待后重试或降级 */
  RateLimit = "rate_limit",
  /** 服务端错误——可以重试 */
  ServerError = "server_error",
  /** 认证错误——不可重试，需要用户介入 */
  AuthError = "auth_error",
  /** 上下文超长——可以截断后重试 */
  ContextTooLong = "context_too_long",
  /** 未知错误——保守处理，不重试 */
  Unknown = "unknown",
}

/** 所有错误分类 */
export const ProviderErrorClasses: readonly ProviderErrorClass[] = Object.values(ProviderErrorClass);

/**
 * 最大重试次数
 *
 * 速率限制和服务端错误最多重试 3 次，
 * 超过后向上层报告错误。
 */
const MAX_RETRIES = 3;

/** Hermes 风格 Agent 实现 */
export class HermesAgent implements Agent {
  private abortController: AbortController | null = null;

  /** 当前活跃的 Toolset 名称——空字符串表示使用全部工具 */
  private activeToolset: string = "";

  /** 当前重试计数——用于降级策略 */
  private retryCount: number = 0;

  constructor(
    public readonly provider: Provider,
    public readonly session: Session,
    public readonly tools: readonly Tool[],
    private readonly registry: ToolRegistry,
    private readonly toolsetRegistry: ToolsetRegistry | null,
  ) {}

  /**
   * 切换 Toolset——约束后续 Agent 可用的工具集合
   *
   * 返回 true 表示切换成功，false 表示 Toolset 不存在。
   * 切换到空字符串表示恢复全部工具。
   */
  switchToolset(name: string): boolean {
    if (name.length === 0) {
      this.activeToolset = "";
      return true;
    }
    if (this.toolsetRegistry === null) {
      return false;
    }
    const resolved = this.toolsetRegistry.resolve(name);
    if (resolved === null) {
      return false;
    }
    this.activeToolset = name;
    return true;
  }

  /** 获取当前活跃的 Toolset 名称 */
  getActiveToolset(): string {
    return this.activeToolset;
  }

  async *run(
    prompt: string,
    options: AgentRunOptions,
  ): AsyncGenerator<StreamEvent> {
    this.abortController = new AbortController();
    this.retryCount = 0;

    // 组装 system prompt
    const basePrompt = options.systemPrompt ?? "You are a helpful AI assistant with access to tools. Use them when needed.";
    const messages: ChatMessage[] = [
      { role: MessageRole.System, content: basePrompt },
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

    // 工具白名单：Toolset 解析结果 > 用户指定 > 全部工具
    let toolWhitelist = options.toolWhitelist;
    if (toolWhitelist === void 0 && this.activeToolset.length > 0 && this.toolsetRegistry !== null) {
      const resolved = this.toolsetRegistry.resolve(this.activeToolset);
      if (resolved !== null) {
        toolWhitelist = resolved;
      }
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
          case StreamEventType.Error: {
            // —— Provider 降级策略 ——
            const errorClass = this.classifyError(event.message);
            const shouldRetry = this.shouldRetryOnError(errorClass);
            yield event;

            if (shouldRetry && this.retryCount < MAX_RETRIES) {
              this.retryCount++;
              // 降级策略：重试当前迭代（不计入 iteration）
              iteration--;
              continue;
            }
            if (!event.recoverable) {
              return;
            }
            break;
          }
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

      // 工具执行——Hermes 增强并发策略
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

      // 每轮工具执行后重置重试计数
      this.retryCount = 0;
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

  /**
   * 增强的工具执行——基于安全分级的并发策略
   *
   * 分组策略（参考 Hermes tool_executor.py）：
   * 1. NeverParallel → 串行执行（如需要用户交互的工具）
   * 2. ParallelSafe → 无条件并发
   * 3. PathScoped → 不同路径可并发，同路径串行
   * 4. Sequential（默认）→ 串行执行
   *
   * 执行顺序：
   * 1. 先并发执行 ParallelSafe + 无路径冲突的 PathScoped 工具
   * 2. 再串行执行 NeverParallel + Sequential + 有路径冲突的 PathScoped 工具
   */
  private async executeToolCalls(calls: readonly ToolCallContent[]): Promise<ToolResult[]> {
    const results: ToolResult[] = new Array(calls.length);

    // —— 第一步：分类所有工具调用 ——
    const concurrentCalls: { index: number; call: ToolCall }[] = [];
    const serialCalls: { index: number; call: ToolCall }[] = [];

    // 路径冲突检测：记录已占用的路径
    const reservedPaths: string[] = [];

    for (let i = 0; i < calls.length; i++) {
      const tc = calls[i];
      const call: ToolCall = { callId: tc.callId, toolName: tc.toolName, arguments: tc.arguments };
      const safety = this.classifyToolSafety(tc.toolName);

      switch (safety) {
        case ConcurrencySafety.NeverParallel:
          // 永远不能并发——直接进串行队列
          serialCalls.push({ index: i, call });
          break;

        case ConcurrencySafety.ParallelSafe:
          // 总是可以安全并发
          concurrentCalls.push({ index: i, call });
          break;

        case ConcurrencySafety.PathScoped: {
          // 路径作用域——检查是否与已并发分配的路径冲突
          const path = extractPathFromArgs(tc.toolName, tc.arguments);
          const hasConflict = reservedPaths.some((reserved) => pathsOverlap(reserved, path));
          if (hasConflict) {
            serialCalls.push({ index: i, call });
          } else {
            concurrentCalls.push({ index: i, call });
            if (path.length > 0) {
              reservedPaths.push(path);
            }
          }
          break;
        }

        case ConcurrencySafety.Sequential:
        default:
          serialCalls.push({ index: i, call });
          break;
      }
    }

    // —— 第二步：并发执行安全工具（限制最大并发数）——
    if (concurrentCalls.length > 0) {
      // 限制并发度，避免资源耗尽
      const batches = this.batchCalls(concurrentCalls, MAX_CONCURRENT_TOOLS);
      for (const batch of batches) {
        const promises = batch.map(({ index, call }) =>
          this.registry.execute(call).then((result) => { results[index] = result; })
        );
        await Promise.all(promises);
      }
    }

    // —— 第三步：串行执行剩余工具 ——
    for (const { index, call } of serialCalls) {
      results[index] = await this.registry.execute(call);
    }

    return results;
  }

  /**
   * 将工具调用分批——控制最大并发数
   *
   * 当并发调用数量超过 MAX_CONCURRENT_TOOLS 时，
   * 分成多个批次逐批执行，避免同时打开过多文件描述符。
   */
  private batchCalls(
    calls: { index: number; call: ToolCall }[],
    batchSize: number,
  ): { index: number; call: ToolCall }[][] {
    const batches: { index: number; call: ToolCall }[][] = [];
    for (let i = 0; i < calls.length; i += batchSize) {
      batches.push(calls.slice(i, i + batchSize));
    }
    return batches;
  }

  /**
   * 判断工具的并发安全等级
   *
   * 查表顺序：NEVER_PARALLEL → PARALLEL_SAFE → PATH_SCOPED → Sequential
   * 不在以上任何集合中的工具默认为 Sequential（最安全的兜底策略）
   */
  private classifyToolSafety(toolName: string): ConcurrencySafety {
    if (NEVER_PARALLEL_TOOLS.has(toolName)) {
      return ConcurrencySafety.NeverParallel;
    }
    // ParallelSafe 和 PathScoped 可能有重叠（如 read 在两个集合中）
    // PathScoped 的检查更严格，优先使用
    if (PATH_SCOPED_TOOLS.has(toolName)) {
      return ConcurrencySafety.PathScoped;
    }
    if (PARALLEL_SAFE_TOOLS.has(toolName)) {
      return ConcurrencySafety.ParallelSafe;
    }
    return ConcurrencySafety.Sequential;
  }

  /**
   * 分类 Provider 错误——用于降级策略
   *
   * 根据错误消息中的关键词判断错误类型：
   * - 包含 "rate" / "429" → RateLimit
   * - 包含 "5xx" / "server" / "503" / "500" → ServerError
   * - 包含 "auth" / "401" / "403" / "key" → AuthError
   * - 包含 "context" / "too long" / "token" → ContextTooLong
   * - 其他 → Unknown
   */
  private classifyError(message: string): ProviderErrorClass {
    const lower = message.toLowerCase();
    if (lower.includes("rate") || lower.includes("429")) {
      return ProviderErrorClass.RateLimit;
    }
    if (lower.includes("500") || lower.includes("503") || lower.includes("server")) {
      return ProviderErrorClass.ServerError;
    }
    if (lower.includes("auth") || lower.includes("401") || lower.includes("403") || lower.includes("key")) {
      return ProviderErrorClass.AuthError;
    }
    if (lower.includes("context") || lower.includes("too long") || lower.includes("token")) {
      return ProviderErrorClass.ContextTooLong;
    }
    return ProviderErrorClass.Unknown;
  }

  /**
   * 判断是否应该在 Provider 错误后重试
   *
   * 重试策略：
   * - RateLimit：可重试（速率限制是暂时的）
   * - ServerError：可重试（服务端错误可能是暂时的）
   * - ContextTooLong：不重试（需要截断上下文，当前未实现）
   * - AuthError：不重试（需要用户介入）
   * - Unknown：不重试（保守处理）
   */
  private shouldRetryOnError(errorClass: ProviderErrorClass): boolean {
    switch (errorClass) {
      case ProviderErrorClass.RateLimit:
      case ProviderErrorClass.ServerError:
        return true;
      case ProviderErrorClass.AuthError:
      case ProviderErrorClass.ContextTooLong:
      case ProviderErrorClass.Unknown:
        return false;
    }
  }
}

/** Hermes 风格核心工厂 */
export class HermesCoreFactory implements CoreFactory {
  readonly name = CoreName.Hermes;

  constructor(private readonly toolsetRegistry: ToolsetRegistry | null) {}

  createAgent(provider: Provider, session: Session, registry: ToolRegistry): Agent {
    const tools = registry.listToolInfos()
      .map((info) => registry.get(info.name))
      .filter((t): t is Tool => t !== null);

    return new HermesAgent(provider, session, tools, registry, this.toolsetRegistry);
  }
}
