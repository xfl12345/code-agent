/**
 * Provider 接口——所有 LLM 后端的统一抽象
 *
 * 设计缘由：不同 LLM 厂商（Anthropic、OpenAI、Google 等）的 API 格式各异，
 * 但核心行为一致：接收消息列表，返回文本和/或工具调用。
 * 用统一接口将厂商差异隔离在具体实现中，Agent Loop 只依赖这个接口。
 *
 * 两个方法的设计：
 * - send(): 非流式，等完整响应返回。适合测试和单次调用场景。
 * - stream(): 流式，返回 AsyncGenerator。生产环境使用，实时输出 token。
 */
import type { ChatMessage, ProviderResponse } from "../types/messages.ts";
import type { StreamEvent } from "../types/events.ts";
import type { ToolInfo } from "./tool.ts";

/** Provider 接口 — 所有 LLM 后端的统一抽象 */
export interface Provider {
  /** 模型标识（如 "claude-sonnet-4-20250514"） */
  readonly modelId: string;

  /**
   * 非流式调用——等待完整响应后返回
   * 用于测试场景和不需要实时输出的场景
   */
  send(
    messages: readonly ChatMessage[],
    tools?: readonly ToolInfo[],
  ): Promise<ProviderResponse>;

  /**
   * 流式调用——逐 token 输出
   * 返回事件异步生成器，调用方用 for await 消费
   */
  stream(
    messages: readonly ChatMessage[],
    tools?: readonly ToolInfo[],
  ): AsyncGenerator<StreamEvent>;
}
