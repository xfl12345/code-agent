import Anthropic from "@anthropic-ai/sdk";
import type { Provider } from "../core/provider.ts";
import type { ToolInfo } from "../core/tool.ts";
import type { ChatMessage, ProviderResponse, ToolCallContent } from "../types/messages.ts";
import type { StreamEvent, TokenUsage } from "../types/events.ts";
import { StreamEventType } from "../types/events.ts";
import { ContentPartType } from "../types/messages.ts";

/** Anthropic Provider 配置 */
export interface AnthropicProviderOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly maxTokens: number;
  readonly baseUrl?: string;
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

    const toolCallBuffers: Map<string, { name: string; input: string }> = new Map();

    for await (const event of stream) {
      const eventType: string = event.type;

      switch (eventType) {
        case "content_block_delta": {
          const delta = (event as { type: string; delta: { type: string; text?: string; thinking?: string } }).delta;
          if (delta.type === "text_delta" && delta.text !== void 0) {
            yield { type: StreamEventType.TextDelta, content: delta.text };
          } else if (delta.type === "thinking_delta" && delta.thinking !== void 0) {
            yield { type: StreamEventType.ThinkingDelta, content: delta.thinking };
          }
          break;
        }
        case "content_block_start": {
          const contentBlock = (event as { type: string; content_block: { type: string; id?: string; name?: string } }).content_block;
          if (contentBlock.type === "tool_use" && contentBlock.id !== void 0 && contentBlock.name !== void 0) {
            toolCallBuffers.set(contentBlock.id, {
              name: contentBlock.name,
              input: "",
            });
          }
          break;
        }
        case "content_block_stop": {
          break;
        }
        case "message_delta": {
          const msgDelta = event as { type: string; delta: { stop_reason: string | null }; usage?: { input_tokens?: number; output_tokens?: number } };
          const stopReason = msgDelta.delta.stop_reason;
          if (stopReason === "end_turn" || stopReason === "max_tokens") {
            const usage = this.extractUsage(msgDelta.usage);
            yield {
              type: StreamEventType.Complete,
              finishReason: stopReason === "end_turn" ? "stop" : "max_tokens",
              usage,
            };
          } else if (stopReason === "tool_use") {
            for (const [callId, buffer] of toolCallBuffers) {
              yield {
                type: StreamEventType.ToolCall,
                callId,
                toolName: buffer.name,
                arguments: buffer.input,
              };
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
        case "message_start":
        case "message_stop":
          break;
        default: {
          // 处理 input_json_delta 等其他事件
          if (eventType === "input_json_delta") {
            const jsonDelta = event as { type: string; partial_json: string; index: number };
            const entries = Array.from(toolCallBuffers.entries());
            const entry = entries[jsonDelta.index];
            if (entry !== void 0) {
              entry[1].input += jsonDelta.partial_json;
            }
          }
          break;
        }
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
        case "user":
          return { role: "user" as const, content: m.content };
        case "assistant": {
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
        case "tool":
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
        case "text":
          content += block.text;
          break;
        case "tool_use":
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

  private extractUsage(usage?: { input_tokens?: number; output_tokens?: number }): TokenUsage {
    const prompt = usage?.input_tokens ?? 0;
    const completion = usage?.output_tokens ?? 0;
    return {
      promptTokens: prompt,
      completionTokens: completion,
      totalTokens: prompt + completion,
    };
  }
}
