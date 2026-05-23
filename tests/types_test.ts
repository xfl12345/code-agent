/**
 * 类型定义单元测试
 *
 * 验证 enum 值、常量数组、类型守卫等类型系统基础设施。
 * 使用 JSON 定值数据集 + 随机动态值。
 */
import { assertEquals, assert } from "@std/assert";
import {
  StreamEventType,
  StreamEventTypes,
  type StreamEvent,
} from "../src/types/events.ts";
import {
  MessageRole,
  MessageRoles,
  ContentPartType,
  ContentPartTypes,
} from "../src/types/messages.ts";
import {
  LiteralParameterType,
  LiteralParameterTypes,
  ToolAvailability,
  ToolAvailabilities,
} from "../src/core/tool.ts";
import {
  CoreName,
  CoreNames,
  AgentRunMode,
} from "../src/core/agent.ts";
import { TruncationStrategy, TruncationStrategies } from "../src/config/config.ts";

// —— enum 值完整性测试 ——

Deno.test("StreamEventType: 所有枚举值与常量数组一致", () => {
  const expected = [
    StreamEventType.TextDelta,
    StreamEventType.ThinkingDelta,
    StreamEventType.ToolCall,
    StreamEventType.ToolResult,
    StreamEventType.Complete,
    StreamEventType.Error,
  ];
  assertEquals(StreamEventTypes.length, expected.length);
  for (const val of expected) {
    assert(StreamEventTypes.includes(val), `StreamEventTypes 应包含 ${val}`);
  }
});

Deno.test("MessageRole: 所有枚举值与常量数组一致", () => {
  const expected = [
    MessageRole.User,
    MessageRole.Assistant,
    MessageRole.System,
    MessageRole.Tool,
  ];
  assertEquals(MessageRoles.length, expected.length);
  for (const val of expected) {
    assert(MessageRoles.includes(val), `MessageRoles 应包含 ${val}`);
  }
});

Deno.test("ContentPartType: 所有枚举值与常量数组一致", () => {
  const expected = [
    ContentPartType.Text,
    ContentPartType.Thinking,
    ContentPartType.ToolCall,
    ContentPartType.ToolResult,
  ];
  assertEquals(ContentPartTypes.length, expected.length);
  for (const val of expected) {
    assert(ContentPartTypes.includes(val), `ContentPartTypes 应包含 ${val}`);
  }
});

Deno.test("LiteralParameterType: 所有枚举值与常量数组一致", () => {
  const expected = [
    LiteralParameterType.String,
    LiteralParameterType.Number,
    LiteralParameterType.Boolean,
    LiteralParameterType.Array,
    LiteralParameterType.Object,
  ];
  assertEquals(LiteralParameterTypes.length, expected.length);
  for (const val of expected) {
    assert(LiteralParameterTypes.includes(val), `LiteralParameterTypes 应包含 ${val}`);
  }
});

Deno.test("ToolAvailability: 所有枚举值与常量数组一致", () => {
  const expected = [
    ToolAvailability.Available,
    ToolAvailability.Unavailable,
    ToolAvailability.Checking,
  ];
  assertEquals(ToolAvailabilities.length, expected.length);
  for (const val of expected) {
    assert(ToolAvailabilities.includes(val), `ToolAvailabilities 应包含 ${val}`);
  }
});

Deno.test("CoreName: 所有枚举值与常量数组一致", () => {
  const expected = [CoreName.OpenCode, CoreName.OpenClaw, CoreName.Hermes];
  assertEquals(CoreNames.length, expected.length);
  for (const val of expected) {
    assert(CoreNames.includes(val), `CoreNames 应包含 ${val}`);
  }
});

Deno.test("AgentRunMode: 枚举值正确", () => {
  assertEquals(AgentRunMode.Interactive, "interactive");
  assertEquals(AgentRunMode.Single, "single");
});

Deno.test("TruncationStrategy: 所有枚举值与常量数组一致", () => {
  const expected = [TruncationStrategy.RecentN, TruncationStrategy.Summarize];
  assertEquals(TruncationStrategies.length, expected.length);
});

// —— enum 值字符串正确性测试 ——

Deno.test("StreamEventType: 枚举值等于预期的字符串", () => {
  assertEquals(StreamEventType.TextDelta, "text_delta");
  assertEquals(StreamEventType.ThinkingDelta, "thinking_delta");
  assertEquals(StreamEventType.ToolCall, "tool_call");
  assertEquals(StreamEventType.ToolResult, "tool_result");
  assertEquals(StreamEventType.Complete, "complete");
  assertEquals(StreamEventType.Error, "error");
});

Deno.test("MessageRole: 枚举值等于预期的字符串", () => {
  assertEquals(MessageRole.User, "user");
  assertEquals(MessageRole.Assistant, "assistant");
  assertEquals(MessageRole.System, "system");
  assertEquals(MessageRole.Tool, "tool");
});

// —— switch 穷举测试（编译期保证，运行期验证） ——

Deno.test("StreamEventType: switch 可以穷举所有事件类型", () => {
  const allTypes: StreamEventType[] = Object.values(StreamEventType);

  for (const t of allTypes) {
    let matched = false;
    switch (t) {
      case StreamEventType.TextDelta:
      case StreamEventType.ThinkingDelta:
      case StreamEventType.ToolCall:
      case StreamEventType.ToolResult:
      case StreamEventType.Complete:
      case StreamEventType.Error:
        matched = true;
        break;
    }
    assert(matched, `${t} 应该被 switch 穷举匹配`);
  }
});

// —— 动态值测试：随机选择 enum 值验证 ——

Deno.test("随机选择: 从 MessageRoles 中随机取值都应是合法的 MessageRole", () => {
  for (let i = 0; i < 50; i++) {
    const idx = Math.floor(Math.random() * MessageRoles.length);
    const role = MessageRoles[idx];
    // 验证 role 是 MessageRole 的合法值
    switch (role as MessageRole) {
      case MessageRole.User:
      case MessageRole.Assistant:
      case MessageRole.System:
      case MessageRole.Tool:
        break; // 合法
      default:
        throw new Error(`${role} 不是合法的 MessageRole`);
    }
  }
});

Deno.test("随机选择: 从 CoreNames 中随机取值都应是合法的 CoreName", () => {
  for (let i = 0; i < 50; i++) {
    const idx = Math.floor(Math.random() * CoreNames.length);
    const core = CoreNames[idx];
    switch (core as CoreName) {
      case CoreName.OpenCode:
      case CoreName.OpenClaw:
      case CoreName.Hermes:
        break;
      default:
        throw new Error(`${core} 不是合法的 CoreName`);
    }
  }
});

// —— 构造 StreamEvent 并验证类型 ——

Deno.test("StreamEvent: 可以用 enum 值构造并区分事件类型", () => {
  const events: StreamEvent[] = [
    { type: StreamEventType.TextDelta, content: "hello" },
    { type: StreamEventType.ThinkingDelta, content: "hmm" },
    { type: StreamEventType.ToolCall, callId: "c1", toolName: "bash", arguments: "{}" },
    { type: StreamEventType.ToolResult, callId: "c1", content: "ok", isError: false },
    { type: StreamEventType.Complete, finishReason: "stop", usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } },
    { type: StreamEventType.Error, message: "oops", recoverable: true },
  ];

  assertEquals(events.length, 6);

  for (const event of events) {
    let typeChecked = false;
    switch (event.type) {
      case StreamEventType.TextDelta:
        assertEquals(event.content, "hello");
        typeChecked = true;
        break;
      case StreamEventType.ThinkingDelta:
        assertEquals(event.content, "hmm");
        typeChecked = true;
        break;
      case StreamEventType.ToolCall:
        assertEquals(event.callId, "c1");
        typeChecked = true;
        break;
      case StreamEventType.ToolResult:
        assertEquals(event.isError, false);
        typeChecked = true;
        break;
      case StreamEventType.Complete:
        assertEquals(event.usage.totalTokens, 15);
        typeChecked = true;
        break;
      case StreamEventType.Error:
        assertEquals(event.recoverable, true);
        typeChecked = true;
        break;
    }
    assert(typeChecked, `事件 ${event.type} 应该被 switch 匹配`);
  }
});
