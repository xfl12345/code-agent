/**
 * 内存会话实现 —— 基于 Message 数组的轻量级会话管理
 *
 * 设计思路：
 * - 这是 Phase 1 的简易实现，所有消息存储在内存中（不持久化）。
 *   优点是零依赖、实现简单、适合开发和快速迭代。
 *   后续 Phase 2 会替换为 TypeORM + SQLite 版本，实现会话持久化。
 * - Token 计数采用"4 字符约 1 Token"的经验公式进行估算。
 *   精确的 Token 计数需要调用 LLM 的 tokenizer，但那样会增加网络延迟和复杂度。
 *   对于上下文窗口管理的场景，估算值已经足够使用。
 * - compact（压缩）策略采用"保留系统提示词 + 最近 N 条消息"的方式。
 *   系统提示词包含 Agent 的行为指令，必须始终保留；最近的消息包含当前对话上下文，
 *   是 Agent 理解用户意图的关键。中间的历史消息被丢弃，是一种简单有效的上下文管理策略。
 * - getMetadata 返回会话的摘要信息，用于调试和状态展示，
 *   其中 promptTokens 和 completionTokens 目前由外部设置（非自动统计）。
 */
import type { Session, SessionMetadata } from "../core/session.ts";
import type { Message } from "../types/messages.ts";
import { MessageRole, ContentPartType } from "../types/messages.ts";

/** 内存中的简单会话实现（Phase 2 会替换为 TypeORM + SQLite 版本） */
export class InMemorySession implements Session {
  // 所有消息存储在内存数组中，进程退出后数据丢失
  private messages: Message[] = [];
  // 上下文窗口的最大 token 数，超过时需要 compact
  private _maxTokens: number;
  // Token 使用统计（目前由外部赋值，非自动计算）
  private _promptTokens = 0;
  private _completionTokens = 0;

  /**
   * @param maxTokens 上下文窗口的最大 token 数限制
   */
  constructor(maxTokens: number) {
    this._maxTokens = maxTokens;
    // 使用 crypto.randomUUID() 生成唯一的会话 ID，保证全局唯一性
    this.id = crypto.randomUUID();
    this.title = "";
  }

  // 会话唯一标识符，创建后不可修改
  readonly id: string;
  // 会话标题，可用于显示和检索
  title: string;

  /** 追加消息到会话末尾，保持对话的时间顺序 */
  async appendMessage(message: Message): Promise<void> {
    this.messages.push(message);
  }

  /** 获取所有消息的只读引用，防止外部意外修改内部状态 */
  async getMessages(): Promise<readonly Message[]> {
    return this.messages;
  }

  /** 获取最近 N 条消息，用于构建 LLM 的上下文窗口 */
  async getRecentMessages(count: number): Promise<readonly Message[]> {
    return this.messages.slice(-count);
  }

  /**
   * 估算当前会话的总 token 数。
   *
   * 采用"4 字符约 1 Token"的经验公式：
   * - 这是英文文本的粗略估算（英文平均 1 token ≈ 4 字符）。
   * - 中文文本的 token 效率更低（通常 1-2 个中文字符 = 1 token），
   *   但作为触发 compact 的阈值判断，这个估算已经足够。
   * - 遍历消息的所有部分（文本、工具调用、工具结果），
   *   确保所有内容都被计入，不会低估 token 使用量。
   */
  async getTokenCount(): Promise<number> {
    // 累计所有消息部分的字符数
    let totalChars = 0;
    for (const msg of this.messages) {
      for (const part of msg.parts) {
        if (part.type === ContentPartType.Text) {
          // 文本内容直接计算字符数
          totalChars += part.text.length;
        } else if (part.type === ContentPartType.ToolCall) {
          // 工具调用的参数也是 token 消耗的一部分
          totalChars += part.arguments.length;
        } else if (part.type === ContentPartType.ToolResult) {
          // 工具执行结果通常是最占 token 的部分
          totalChars += part.content.length;
        }
      }
    }
    // 经验公式：每 4 个字符约 1 token，向上取整避免低估
    return Math.ceil(totalChars / 4);
  }

  /** 获取上下文窗口的最大 token 数 */
  getMaxTokens(): number {
    return this._maxTokens;
  }

  /** 动态调整上下文窗口大小，支持运行时修改 */
  setMaxTokens(maxTokens: number): void {
    this._maxTokens = maxTokens;
  }

  /**
   * 压缩会话历史，释放上下文窗口空间。
   *
   * 策略：保留 system prompt + 最近 10 条消息，丢弃中间的历史消息。
   *
   * 为什么保留系统提示词：
   * - 系统提示词包含 Agent 的行为规范和约束，丢失后 Agent 可能出现行为异常。
   *
   * 为什么保留最近 10 条：
   * - 10 条消息通常足以覆盖当前对话的完整上下文（用户最近的指令 + Agent 的响应）。
   * - 这是经验和性能的平衡点：太少会丢失重要上下文，太多则达不到压缩效果。
   *
   * 为什么阈值是 12（> 12 才触发压缩）：
   * - 12 = 1 条系统提示词 + 11 条对话消息。
   * - 只有当消息数超过这个阈值时，说明有足够多的历史可以丢弃，压缩才有意义。
   */
  async compact(): Promise<void> {
    // 只在消息数超过阈值时才压缩，避免频繁压缩影响对话连贯性
    if (this.messages.length > 12) {
      // 提取系统消息（通常只有一条，但防御性编程支持多条）
      const systemMsgs = this.messages.filter((m) => m.role === MessageRole.System);
      // 保留最近 10 条消息，覆盖当前对话上下文
      const recent = this.messages.slice(-10);
      // 合并：系统消息在前（保持指令的优先级），最近消息在后
      this.messages = systemMsgs.length > 0
        ? [systemMsgs[0], ...recent]
        : recent;
    }
  }

  /**
   * 获取会话的元数据摘要。
   *
   * 注意：createdAt 和 updatedAt 目前使用 Date.now()，
   * 即每次调用都返回当前时间。这是因为内存会话没有持久化创建/更新时间。
   * Phase 2 的持久化版本会正确跟踪这些时间戳。
   */
  getMetadata(): SessionMetadata {
    return {
      id: this.id,
      title: this.title,
      messageCount: this.messages.length,
      promptTokens: this._promptTokens,
      completionTokens: this._completionTokens,
      // 内存版本无法持久化时间戳，每次返回当前时间
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }
}
