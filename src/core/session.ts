/**
 * Session 接口——会话的读写与上下文管理
 *
 * 设计缘由：会话是 Agent 状态的核心载体。它需要：
 * 1. 持久化消息（写到 SQLite）
 * 2. 管理上下文窗口（token 计数 + 截断）
 * 3. 允许用户手动设定上下文阈值（config 或 --max-tokens）
 *
 * getMaxTokens / setMaxTokens 分离是因为：
 * 初始值来自配置，但运行中用户可能通过 /max-tokens 命令调整。
 */
import type { Message } from "../types/messages.ts";

/** 会话接口 — 消息读写与上下文管理 */
export interface Session {
  /** 会话 ID */
  readonly id: string;

  /** 会话标题（通常从首条用户消息截取） */
  title: string;

  /** 追加一条消息到会话 */
  appendMessage(message: Message): Promise<void>;

  /** 获取所有消息（按时间排序） */
  getMessages(): Promise<readonly Message[]>;

  /** 获取最近 N 条消息——上下文截断时使用 */
  getRecentMessages(count: number): Promise<readonly Message[]>;

  /** 获取当前 token 使用量估算 */
  getTokenCount(): Promise<number>;

  /** 获取上下文窗口最大 token 数 */
  getMaxTokens(): number;

  /**
   * 设置上下文窗口最大 token 数
   * 用户可通过 --max-tokens 或 /max-tokens 命令随时调整
   */
  setMaxTokens(maxTokens: number): void;

  /** 执行上下文截断——超出阈值时丢弃旧消息，保留 system prompt + 最近 N 轮 */
  compact(): Promise<void>;

  /** 获取会话元数据（用于 /session 命令展示） */
  getMetadata(): SessionMetadata;
}

/** 会话元数据——不包含消息内容，用于展示和统计 */
export interface SessionMetadata {
  readonly id: string;
  readonly title: string;
  readonly messageCount: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}
