/**
 * 流式事件类型定义
 *
 * 设计缘由：Agent 循环中 Provider 的输出是流式的（逐 token 到达），
 * 调用方需要实时感知每一步的进展（文本输出、工具调用、思考过程），
 * 因此用联合类型将所有可能的事件收拢到一个 StreamEvent 里。
 * 调用方用 switch(event.type) 即可穷举处理，不会遗漏。
 *
 * StreamEventType 用 enum 定义，这样可以：
 * - 通过 StreamEventTypes 常量数组在运行时遍历所有合法值
 * - 在 switch 中获得穷举检查
 */
import type { Simplify, LiteralUnion } from "type-fest";

/** Agent 循环中产生的流式事件类型——用 enum 以便运行时获取常量数组 */
export enum StreamEventType {
  TextDelta = "text_delta",       // 文本增量——LLM 逐 token 输出
  ThinkingDelta = "thinking_delta", // 推理过程增量——扩展思考模型专用
  ToolCall = "tool_call",           // 工具调用——LLM 决定调用某个工具
  ToolResult = "tool_result",       // 工具执行结果——本地工具执行完毕后注入
  Complete = "complete",            // 完成事件——一轮 LLM 调用结束
  Error = "error",                  // 错误事件——可恢复或不可恢复
}

/** 所有合法的事件类型值——从 enum 派生的常量数组 */
export const StreamEventTypes: readonly StreamEventType[] = Object.values(StreamEventType);

/** 文本增量事件 */
export interface TextDeltaEvent {
  readonly type: StreamEventType.TextDelta;
  readonly content: string;
}

/** 推理/思考过程增量事件 */
export interface ThinkingDeltaEvent {
  readonly type: StreamEventType.ThinkingDelta;
  readonly content: string;
}

/** 工具调用事件——LLM 返回了要调用的工具名和参数 */
export interface ToolCallEvent {
  readonly type: StreamEventType.ToolCall;
  readonly callId: string;
  readonly toolName: string;
  /** JSON 字符串格式的工具参数 */
  readonly arguments: string;
}

/** 工具执行结果事件——本地执行完毕后发出 */
export interface ToolResultEvent {
  readonly type: StreamEventType.ToolResult;
  readonly callId: string;
  readonly content: string;
  /** 工具执行是否出错 */
  readonly isError: boolean;
}

/**
 * 完成事件——一轮 LLM 调用结束
 * finishReason 用 LiteralUnion 允许厂商特有的 stop reason 同时保证基础值有提示
 */
export interface CompleteEvent {
  readonly type: StreamEventType.Complete;
  readonly finishReason: LiteralUnion<"stop" | "tool_calls" | "max_tokens", string>;
  readonly usage: TokenUsage;
}

/** 错误事件——recoverable=true 时 Agent 会尝试继续循环 */
export interface ErrorEvent {
  readonly type: StreamEventType.Error;
  readonly message: string;
  readonly recoverable: boolean;
}

/** Token 使用统计——用于上下文管理和成本追踪 */
export interface TokenUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
}

/**
 * 流式事件联合类型
 *
 * Simplify 将交叉类型拍平，让 IDE 提示更友好。
 * 所有字段都是 readonly——事件是不可变的，避免下游消费方意外修改。
 */
export type StreamEvent = Simplify<
  | TextDeltaEvent
  | ThinkingDeltaEvent
  | ToolCallEvent
  | ToolResultEvent
  | CompleteEvent
  | ErrorEvent
>;
