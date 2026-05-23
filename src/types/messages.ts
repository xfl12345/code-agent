/**
 * 消息类型定义
 *
 * 设计缘由：消息系统要同时满足两个需求：
 * 1. 存储层：Message.parts 是多态的（文本/工具调用/工具结果/思考过程），
 *    需要用联合类型精确描述每种 part，便于序列化到 SQLite JSON 列
 * 2. LLM 交互层：ChatMessage 是扁平的，直接映射到 Anthropic/OpenAI 的 API 格式
 *
 * MessageRole 和 ContentPartType 用 enum 定义，
 * 以便运行时用 Object.values() 获取常量数组和 switch 穷举。
 */
import type { Simplify, LiteralUnion } from "type-fest";

/** 消息角色 */
export enum MessageRole {
  User = "user",
  Assistant = "assistant",
  System = "system",
  Tool = "tool",
}

/** 所有合法的角色值——从 enum 派生的常量数组 */
export const MessageRoles: readonly MessageRole[] = Object.values(MessageRole);

/** 存储层消息内容的 part 类型标识 */
export enum ContentPartType {
  Text = "text",             // 文本内容
  Thinking = "thinking",     // 推理/思考内容（扩展思考模型专用）
  ToolCall = "tool_call",    // 工具调用请求
  ToolResult = "tool_result", // 工具执行结果
}

/** 所有合法的 part 类型值 */
export const ContentPartTypes: readonly ContentPartType[] = Object.values(ContentPartType);

// —— 存储层消息内容（多态 part） ——

/** 文本内容 */
export interface TextContent {
  readonly type: ContentPartType.Text;
  readonly text: string;
}

/** 推理/思考内容——部分模型（如 Claude extended thinking）会输出 */
export interface ThinkingContent {
  readonly type: ContentPartType.Thinking;
  readonly text: string;
}

/** 工具调用内容——LLM 发起的工具调用请求 */
export interface ToolCallContent {
  readonly type: ContentPartType.ToolCall;
  readonly callId: string;
  readonly toolName: string;
  /** 参数为 JSON 字符串，执行时需 parse */
  readonly arguments: string;
}

/** 工具结果内容——本地工具执行后的返回 */
export interface ToolResultContent {
  readonly type: ContentPartType.ToolResult;
  readonly callId: string;
  readonly content: string;
  readonly isError: boolean;
}

/**
 * 消息内容多态联合类型
 * 一条消息可以有多个 part（例如 assistant 消息可以同时包含文本和多个 tool_call）
 */
export type MessageContent = Simplify<
  | TextContent
  | ThinkingContent
  | ToolCallContent
  | ToolResultContent
>;

/** 存储层消息结构——完整的历史记录 */
export interface Message {
  readonly id: string;
  readonly sessionId: string;
  readonly role: MessageRole;
  /** 多态内容数组——一条消息可以包含多种类型的 part */
  readonly parts: readonly MessageContent[];
  readonly model: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

// —— LLM 交互层消息（扁平格式，直接映射 API） ——

/** LLM 请求用的扁平消息 */
export interface ChatMessage {
  readonly role: MessageRole;
  readonly content: string;
  /** assistant 消息中携带的工具调用 */
  readonly toolCalls?: readonly ToolCallContent[];
  /** tool 角色消息对应的工具调用 ID */
  readonly toolCallId?: string;
}

/** LLM 响应 */
export interface ProviderResponse {
  readonly content: string;
  readonly toolCalls: readonly ToolCallContent[];
  readonly finishReason: LiteralUnion<"stop" | "tool_calls" | "max_tokens", string>;
  readonly usage: {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly totalTokens: number;
  };
}
