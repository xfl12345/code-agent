/**
 * TypeORM Entity 定义——会话与消息的持久化模型
 *
 * 设计缘由（参见 Negotiation.md 2.1）：
 * - 只用两个 Entity（Session + Message），Message.parts 存为 JSON 列。
 * - 消息内容 part 是消息的子结构，几乎不会单独查询，无需拆为第三张表。
 * - SQLite 的 JSON1 扩展支持 json_extract()，需要时仍可查询 JSON 内部字段。
 * - TypeORM 的 `simple-json` 类型自动处理 JS 对象 ↔ JSON 字符串的转换。
 */
import { Entity, PrimaryColumn, Column, CreateDateColumn, UpdateDateColumn, Index } from "typeorm";
import type { MessageRole } from "../types/messages.ts";
import type { MessageContent } from "../types/messages.ts";

/** 会话 Entity——每个对话对应一行 */
@Entity("sessions")
export class SessionEntity {
  /** 会话 ID（UUID v4），主键 */
  @PrimaryColumn("text")
  id!: string;

  /** 会话标题（通常从首条用户消息截取） */
  @Column("text", { default: "" })
  title!: string;

  /** 消息数量（由触发器或代码维护，避免 COUNT 查询） */
  @Column("integer", { default: 0 })
  messageCount!: number;

  /** 累计 prompt token 数 */
  @Column("integer", { default: 0 })
  promptTokens!: number;

  /** 累计 completion token 数 */
  @Column("integer", { default: 0 })
  completionTokens!: number;

  /** 上下文窗口最大 token 数（用户可手动设定） */
  @Column("integer", { default: 200000 })
  maxTokens!: number;

  @CreateDateColumn({ type: "integer" })
  createdAt!: number;

  @UpdateDateColumn({ type: "integer" })
  updatedAt!: number;
}

/** 消息 Entity——每条消息对应一行，parts 存为 JSON */
@Entity("messages")
@Index(["sessionId"])  // 按会话 ID 索引，加速按会话查询消息
export class MessageEntity {
  /** 消息 ID（UUID v4），主键 */
  @PrimaryColumn("text")
  id!: string;

  /** 所属会话 ID */
  @Column("text")
  sessionId!: string;

  /** 消息角色（user/assistant/system/tool） */
  @Column("text")
  role!: string;

  /**
   * 消息内容 parts（JSON 数组）
   * 每个 part 是 MessageContent 联合类型的一个实例，
   * 包含 type（text/thinking/tool_call/tool_result）和对应的字段。
   */
  @Column("simple-json")
  parts!: MessageContent[];

  /** 生成此消息的模型标识 */
  @Column("text", { default: "" })
  model!: string;

  @CreateDateColumn({ type: "integer" })
  createdAt!: number;

  @UpdateDateColumn({ type: "integer" })
  updatedAt!: number;
}
