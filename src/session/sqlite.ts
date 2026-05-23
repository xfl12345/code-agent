/**
 * SQLite 会话实现——基于 TypeORM 的持久化 Session
 *
 * 设计缘由：
 * - 实现 Session 接口，用 SQLite 替代 InMemorySession
 * - 所有消息持久化到 messages 表，支持跨重启恢复会话
 * - 上下文截断通过 SQL 查询实现（保留 system prompt + 最近 N 条）
 * - maxTokens 支持用户手动设定（对应 --max-tokens 参数）
 */
import type { Session, SessionMetadata } from "../core/session.ts";
import type { Message, MessageContent } from "../types/messages.ts";
import { MessageRole, ContentPartType } from "../types/messages.ts";
import { SessionEntity } from "./entities.ts";
import { MessageEntity } from "./entities.ts";
import type { DataSource, Repository } from "typeorm";

export class SqliteSession implements Session {
  private sessionRepo: Repository<SessionEntity>;
  private messageRepo: Repository<MessageEntity>;
  private _maxTokens: number;
  private _id: string;
  title: string;

  constructor(
    private readonly dataSource: DataSource,
    sessionEntity: SessionEntity,
  ) {
    this.sessionRepo = dataSource.getRepository(SessionEntity);
    this.messageRepo = dataSource.getRepository(MessageEntity);
    this._id = sessionEntity.id;
    this.title = sessionEntity.title;
    this._maxTokens = sessionEntity.maxTokens;
  }

  get id(): string {
    return this._id;
  }

  async appendMessage(message: Message): Promise<void> {
    const entity = new MessageEntity();
    entity.id = message.id;
    entity.sessionId = message.sessionId;
    entity.role = message.role;
    entity.parts = Array.from(message.parts);
    entity.model = message.model;
    entity.createdAt = message.createdAt;
    entity.updatedAt = message.updatedAt;

    await this.messageRepo.save(entity);

    // 更新会话的 messageCount
    await this.sessionRepo.increment(
      { id: this._id },
      "messageCount",
      1,
    );
  }

  async getMessages(): Promise<readonly Message[]> {
    const entities = await this.messageRepo.find({
      where: { sessionId: this._id },
      order: { createdAt: "ASC" },
    });

    return entities.map((e) => this.entityToMessage(e));
  }

  async getRecentMessages(count: number): Promise<readonly Message[]> {
    const entities = await this.messageRepo.find({
      where: { sessionId: this._id },
      order: { createdAt: "DESC" },
      take: count,
    });

    // DESC 取出后需要反转为 ASC
    return entities.reverse().map((e) => this.entityToMessage(e));
  }

  async getTokenCount(): Promise<number> {
    const messages = await this.getMessages();
    // 简单估算：每 4 个字符约 1 token
    let totalChars = 0;
    for (const msg of messages) {
      for (const part of msg.parts) {
        switch (part.type) {
          case ContentPartType.Text:
            totalChars += part.text.length;
            break;
          case ContentPartType.ToolCall:
            totalChars += part.arguments.length;
            break;
          case ContentPartType.ToolResult:
            totalChars += part.content.length;
            break;
          case ContentPartType.Thinking:
            totalChars += part.text.length;
            break;
        }
      }
    }
    return Math.ceil(totalChars / 4);
  }

  getMaxTokens(): number {
    return this._maxTokens;
  }

  setMaxTokens(maxTokens: number): void {
    this._maxTokens = maxTokens;
    // 持久化到数据库
    this.sessionRepo.update({ id: this._id }, { maxTokens });
  }

  async compact(): Promise<void> {
    // 截断策略（参见 Negotiation.md 2.2 方案 A）：
    // 保留 system prompt + 最近 10 条消息，删除其余
    const allMessages = await this.messageRepo.find({
      where: { sessionId: this._id },
      order: { createdAt: "ASC" },
    });

    if (allMessages.length <= 12) {
      // 消息不多，无需截断
      return;
    }

    // 找到 system 消息和最近 10 条
    const systemIds: string[] = [];
    for (const msg of allMessages) {
      if (msg.role === MessageRole.System) {
        systemIds.push(msg.id);
      }
    }

    const recentIds: string[] = [];
    const recent = allMessages.slice(-10);
    for (const msg of recent) {
      recentIds.push(msg.id);
    }

    // 收集要保留的 ID
    const keepIds: Set<string> = new Set();
    for (const id of systemIds) {
      keepIds.add(id);
    }
    for (const id of recentIds) {
      keepIds.add(id);
    }

    // 删除不在保留集合中的消息
    for (const msg of allMessages) {
      if (!keepIds.has(msg.id)) {
        await this.messageRepo.delete(msg.id);
      }
    }

    // 更新 messageCount
    await this.sessionRepo.update(
      { id: this._id },
      { messageCount: keepIds.size },
    );
  }

  getMetadata(): SessionMetadata {
    return {
      id: this._id,
      title: this.title,
      messageCount: 0, // 简化，实际应从 entity 读
      promptTokens: 0,
      completionTokens: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }

  /** Entity 转 Message 类型 */
  private entityToMessage(entity: MessageEntity): Message {
    return {
      id: entity.id,
      sessionId: entity.sessionId,
      role: entity.role as MessageRole,
      parts: entity.parts as readonly MessageContent[],
      model: entity.model,
      createdAt: entity.createdAt,
      updatedAt: entity.updatedAt,
    };
  }
}
