import Anthropic from "@anthropic-ai/sdk";
import type { Provider } from "../core/provider.ts";
import type { ToolInfo } from "../core/tool.ts";
import type { ChatMessage, ProviderResponse, ToolCallContent } from "../types/messages.ts";
import type { StreamEvent, TokenUsage } from "../types/events.ts";
import { StreamEventType } from "../types/events.ts";
import { MessageRole, ContentPartType } from "../types/messages.ts";

// —— Anthropic SDK 事件/内容类型枚举 ——
// SDK 本身用字符串字面量定义这些类型，我们用枚举包装以在 switch 中获得穷举检查。

/** Anthropic 流式事件类型——SDK stream() 返回的 event.type 值 */
enum AnthropicStreamEvent {
  CONTENT_BLOCK_DELTA = "content_block_delta",
  CONTENT_BLOCK_START = "content_block_start",
  CONTENT_BLOCK_STOP = "content_block_stop",
  MESSAGE_DELTA = "message_delta",
  MESSAGE_START = "message_start",
  MESSAGE_STOP = "message_stop",
  INPUT_JSON_DELTA = "input_json_delta",
}

/** Anthropic 响应 content block 类型——response.content[].type 的可能值 */
enum AnthropicBlockType {
  TEXT = "text",
  TOOL_USE = "tool_use",
}

/** Anthropic delta 子类型——content_block_delta 中 delta.type 的可能值 */
enum AnthropicDeltaType {
  TEXT_DELTA = "text_delta",
  THINKING_DELTA = "thinking_delta",
}

// —— Anthropic SDK 流式事件的内部类型 ——
// SDK 的 stream() 返回 MessageStreamEvent 联合类型，
// 但每个变体的 delta/content_block 字段需要用 as 断言提取。
// 这里用 interface 定义断言目标，避免重复写内联类型。

/** content_block_delta 事件中 delta 字段的形状 */
interface AnthropicContentBlockDelta {
  readonly type: string;
  readonly text?: string;
  readonly thinking?: string;
}

/** content_block_start 事件中 content_block 字段的形状 */
interface AnthropicContentBlockStart {
  readonly type: string;
  readonly id?: string;
  readonly name?: string;
}

/** message_delta 事件的整体形状 */
interface AnthropicMessageDeltaEvent {
  readonly type: string;
  readonly delta: { readonly stop_reason: string | null };
  readonly usage?: AnthropicUsage;
}

/** input_json_delta 事件的整体形状 */
interface AnthropicInputJsonDeltaEvent {
  readonly type: string;
  readonly partial_json: string;
  readonly index: number;
}

/** Anthropic SDK 返回的 token 用量格式 */
interface AnthropicUsage {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
}

/** 工具调用缓冲区——流式接收 input_json_delta 时逐步拼接 */
interface ToolCallBuffer {
  name: string;
  input: string;
}

/** Anthropic Provider 配置 */
export interface AnthropicProviderOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly maxTokens: number;
  readonly baseUrl: string;
}

/** Anthropic Provider 实现 */
export class AnthropicProvider implements Provider {
  readonly modelId: string;
  private readonly client: Anthropic;
  private readonly maxTokens: number;

  constructor(options: AnthropicProviderOptions) {
    this.modelId = options.model;
    this.maxTokens = options.maxTokens;
    this.client = new Anthropic({
      apiKey: options.apiKey,
      baseURL: options.baseUrl,
    });
  }

  async send(
    messages: readonly ChatMessage[],
    tools?: readonly ToolInfo[],
  ): Promise<ProviderResponse> {
    const params = this.buildParams(messages, tools);
    const response = await this.client.messages.create(params);
    return this.mapResponse(response as Anthropic.Message);
  }

  async *stream(
    messages: readonly ChatMessage[],
    tools?: readonly ToolInfo[],
  ): AsyncGenerator<StreamEvent> {
    const params = this.buildParams(messages, tools);
    const stream = this.client.messages.stream(params);

    // 用数组存储 tool call buffer，index 与 SDK 的 content block index 对应
    // SDK 的 index 是所有 content block 的全局序号（0=文本, 1=第一个工具调用, ...），
    // 所以用数组 + index 比 Map 更可靠
    const toolCallBuffers: (ToolCallBuffer & { callId: string })[] = [];

    // 辅助函数：确保数组足够大
    function ensureBuffer(index: number): void {
      while (toolCallBuffers.length <= index) {
        toolCallBuffers.push({ callId: "", name: "", input: "" });
      }
    }

    for await (const event of stream) {
      const eventType: string = event.type;

      switch (eventType) {
        case AnthropicStreamEvent.CONTENT_BLOCK_DELTA: {
          const rawEvent = event as { type: string; index: number; delta: { type: string; text?: string; thinking?: string; partial_json?: string } };
          const delta = rawEvent.delta;
          if (delta.type === AnthropicDeltaType.TEXT_DELTA && delta.text !== void 0) {
            yield { type: StreamEventType.TextDelta, content: delta.text };
          } else if (delta.type === AnthropicDeltaType.THINKING_DELTA && delta.thinking !== void 0) {
            yield { type: StreamEventType.ThinkingDelta, content: delta.thinking };
          } else if (delta.type === AnthropicStreamEvent.INPUT_JSON_DELTA && delta.partial_json !== void 0) {
            // input_json_delta 是 content_block_delta 的子类型，通过 index 定位 buffer
            const buf = toolCallBuffers[rawEvent.index];
            if (buf !== void 0) {
              buf.input += delta.partial_json;
            }
          }
          break;
        }
        case AnthropicStreamEvent.CONTENT_BLOCK_START: {
          const rawEvent = event as { type: string; index: number; content_block: AnthropicContentBlockStart };
          const contentBlock = rawEvent.content_block;
          if (contentBlock.type === AnthropicBlockType.TOOL_USE && contentBlock.id !== void 0 && contentBlock.name !== void 0) {
            ensureBuffer(rawEvent.index);
            toolCallBuffers[rawEvent.index] = {
              callId: contentBlock.id,
              name: contentBlock.name,
              input: "",
            };
          }
          break;
        }
        case AnthropicStreamEvent.CONTENT_BLOCK_STOP: {
          break;
        }
        case AnthropicStreamEvent.MESSAGE_DELTA: {
          const msgDelta = event as AnthropicMessageDeltaEvent;
          const stopReason = msgDelta.delta.stop_reason;
          if (stopReason === "end_turn" || stopReason === "max_tokens") {
            const usage = this.extractUsage(msgDelta.usage);
            yield {
              type: StreamEventType.Complete,
              finishReason: stopReason === "end_turn" ? "stop" : "max_tokens",
              usage,
            };
          } else if (stopReason === "tool_use") {
            for (const buf of toolCallBuffers) {
              if (buf.callId.length > 0) {
                yield {
                  type: StreamEventType.ToolCall,
                  callId: buf.callId,
                  toolName: buf.name,
                  arguments: buf.input,
                };
              }
            }
            const usage = this.extractUsage(msgDelta.usage);
            yield {
              type: StreamEventType.Complete,
              finishReason: "tool_calls",
              usage,
            };
          }
          break;
        }
        case AnthropicStreamEvent.MESSAGE_START:
        case AnthropicStreamEvent.MESSAGE_STOP:
          break;
        default:
          break;
      }
    }
  }

  private buildParams(
    messages: readonly ChatMessage[],
    tools: readonly ToolInfo[] | undefined,
  ): Anthropic.MessageCreateParams {
    const systemMessage = messages.find((m) => m.role === "system");
    const chatMessages = messages.filter((m) => m.role !== "system");

    const formatted: Anthropic.MessageParam[] = chatMessages.map((m) => {
      switch (m.role) {
        case MessageRole.User:
          return { role: "user" as const, content: m.content };
        case MessageRole.Assistant: {
          if (m.toolCalls !== void 0 && m.toolCalls.length > 0) {
            const content: Anthropic.ContentBlockParam[] = m.toolCalls.map((tc) => ({
              type: "tool_use" as const,
              id: tc.callId,
              name: tc.toolName,
              input: JSON.parse(tc.arguments) as Record<string, unknown>,
            }));
            if (m.content !== "") {
              content.unshift({ type: "text" as const, text: m.content });
            }
            return { role: "assistant" as const, content };
          }
          return { role: "assistant" as const, content: m.content };
        }
        case MessageRole.Tool:
          return {
            role: "user" as const,
            content: [{
              type: "tool_result" as const,
              tool_use_id: m.toolCallId ?? "",
              content: m.content,
            }],
          };
        default:
          return { role: "user" as const, content: m.content };
      }
    });

    const params: Anthropic.MessageCreateParams = {
      model: this.modelId,
      max_tokens: this.maxTokens,
      messages: formatted,
    };

    if (systemMessage !== void 0) {
      params.system = systemMessage.content;
    }

    if (tools !== void 0 && tools.length > 0) {
      params.tools = tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters as Anthropic.Tool.InputSchema,
      }));
    }

    return params;
  }

  private mapResponse(response: Anthropic.Message): ProviderResponse {
    const toolCalls: ToolCallContent[] = [];
    let content = "";

    for (const block of response.content) {
      switch (block.type) {
        case AnthropicBlockType.TEXT:
          content += block.text;
          break;
        case AnthropicBlockType.TOOL_USE:
          toolCalls.push({
            type: ContentPartType.ToolCall,
            callId: block.id,
            toolName: block.name,
            arguments: JSON.stringify(block.input),
          });
          break;
      }
    }

    return {
      content,
      toolCalls,
      finishReason: response.stop_reason === "end_turn" ? "stop"
        : response.stop_reason === "tool_use" ? "tool_calls"
        : "max_tokens",
      usage: {
        promptTokens: response.usage.input_tokens,
        completionTokens: response.usage.output_tokens,
        totalTokens: response.usage.input_tokens + response.usage.output_tokens,
      },
    };
  }

  private extractUsage(usage?: AnthropicUsage): TokenUsage {
    const prompt = usage?.input_tokens ?? 0;
    const completion = usage?.output_tokens ?? 0;
    return {
      promptTokens: prompt,
      completionTokens: completion,
      totalTokens: prompt + completion,
    };
  }
}
