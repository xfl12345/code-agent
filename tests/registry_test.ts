/**
 * ToolRegistry 单元测试
 *
 * 测试工具注册、查询、白名单过滤、readOnly 判断等核心行为。
 * 使用 JSON 定值数据集和随机生成的动态值混合测试。
 */
import { assertEquals, assert } from "@std/assert";
import { ToolRegistry } from "../src/tools/registry.ts";
import { BashTool } from "../src/tools/bash/index.ts";
import { ReadTool } from "../src/tools/read/index.ts";
import { WriteTool } from "../src/tools/write/index.ts";
import { EditTool } from "../src/tools/edit/index.ts";
import { GlobTool } from "../src/tools/glob/index.ts";
import { GrepTool } from "../src/tools/grep/index.ts";
import { ToolAvailability, LiteralParameterType } from "../src/core/tool.ts";
import type { Tool, ToolInfo, ToolCall, ToolResult } from "../src/core/tool.ts";

// —— JSON 定值数据集 ——

/** 预定义的工具名称列表，用于验证注册和查询 */
const KNOWN_TOOL_NAMES: readonly string[] = [
  "bash", "read", "write", "edit", "glob", "grep",
];

/** 预期的 readOnly 工具列表 */
const READONLY_TOOLS: readonly string[] = ["read", "glob", "grep"];

/** 预期的非 readOnly（写操作）工具列表 */
const WRITE_TOOLS: readonly string[] = ["bash", "write", "edit"];

// —— 测试用 Mock 工具 ——

/** 创建一个指定名称的 mock 工具，用于动态测试 */
function createMockTool(name: string): Tool {
  return {
    info(): ToolInfo {
      return {
        name,
        description: `Mock tool: ${name}`,
        parameters: {
          type: "object",
          properties: {
            input: { type: LiteralParameterType.String, description: "test input" },
          },
          required: ["input"],
        },
      };
    },
    async execute(call: ToolCall): Promise<ToolResult> {
      return { callId: call.callId, content: `mock:${call.toolName}`, isError: false };
    },
  };
}

// —— 测试：注册与查询 ——

Deno.test("ToolRegistry: 注册内置工具后可以查询到", () => {
  const registry = new ToolRegistry();
  registry.register(new BashTool());
  registry.register(new ReadTool());

  const bash = registry.get("bash");
  const read = registry.get("read");
  const unknown = registry.get("nonexistent");

  assert(bash !== null, "bash 工具应该被注册");
  assert(read !== null, "read 工具应该被注册");
  assertEquals(unknown, null, "不存在的工具应返回 null");
});

Deno.test("ToolRegistry: listToolInfos 返回所有已注册工具的 info", () => {
  const registry = new ToolRegistry();
  registry.register(new BashTool());
  registry.register(new ReadTool());
  registry.register(new WriteTool());

  const infos = registry.listToolInfos();
  const names = infos.map((info) => info.name);

  assertEquals(names.length, 3);
  assert(names.includes("bash"), "应包含 bash");
  assert(names.includes("read"), "应包含 read");
  assert(names.includes("write"), "应包含 write");
});

Deno.test("ToolRegistry: listToolInfosByWhitelist 过滤白名单工具", () => {
  const registry = new ToolRegistry();
  registry.register(new BashTool());
  registry.register(new ReadTool());
  registry.register(new WriteTool());
  registry.register(new EditTool());

  // 白名单只允许 bash 和 read
  const infos = registry.listToolInfosByWhitelist(["bash", "read"]);
  const names = infos.map((info) => info.name);

  assertEquals(names.length, 2);
  assert(names.includes("bash"));
  assert(names.includes("read"));
});

Deno.test("ToolRegistry: 空白名单返回所有工具", () => {
  const registry = new ToolRegistry();
  registry.register(new BashTool());
  registry.register(new ReadTool());

  const infos = registry.listToolInfosByWhitelist([]);
  assertEquals(infos.length, 2);
});

Deno.test("ToolRegistry: 白名单包含未注册工具时静默跳过", () => {
  const registry = new ToolRegistry();
  registry.register(new BashTool());

  const infos = registry.listToolInfosByWhitelist(["bash", "nonexistent"]);
  assertEquals(infos.length, 1);
  assertEquals(infos[0].name, "bash");
});

// —— 测试：注销 ——

Deno.test("ToolRegistry: 注销工具后无法查询", () => {
  const registry = new ToolRegistry();
  registry.register(new BashTool());
  assert(registry.get("bash") !== null);

  const removed = registry.unregister("bash");
  assertEquals(removed, true);
  assertEquals(registry.get("bash"), null);
});

Deno.test("ToolRegistry: 注销不存在的工具返回 false", () => {
  const registry = new ToolRegistry();
  const removed = registry.unregister("nonexistent");
  assertEquals(removed, false);
});

// —— 测试：readOnly 判断 ——

Deno.test("ToolRegistry: readOnly 工具判断正确", () => {
  const registry = new ToolRegistry();
  registry.register(new BashTool());
  registry.register(new ReadTool());
  registry.register(new WriteTool());
  registry.register(new EditTool());
  registry.register(new GlobTool());
  registry.register(new GrepTool());

  for (const name of READONLY_TOOLS) {
    assertEquals(registry.isToolReadOnly(name), true, `${name} 应该是 readOnly`);
  }

  for (const name of WRITE_TOOLS) {
    assertEquals(registry.isToolReadOnly(name), false, `${name} 不应该是 readOnly`);
  }

  assertEquals(registry.isToolReadOnly("nonexistent"), false, "不存在的工具不是 readOnly");
});

// —— 测试：execute ——

Deno.test("ToolRegistry: 执行未知工具返回错误结果", async () => {
  const registry = new ToolRegistry();

  const result = await registry.execute({
    callId: "test-1",
    toolName: "nonexistent",
    arguments: "{}",
  });

  assertEquals(result.isError, true);
  assert(result.content.includes("Unknown tool"), "错误信息应包含工具名");
});

// —— 测试：动态值（随机生成） ——

Deno.test("ToolRegistry: 动态注册大量随机工具后正确计数", () => {
  const registry = new ToolRegistry();
  const count = 50 + Math.floor(Math.random() * 50); // 50-99 个随机工具

  for (let i = 0; i < count; i++) {
    registry.register(createMockTool(`tool_${i}_${Math.random().toString(36).slice(2, 8)}`));
  }

  const infos = registry.listToolInfos();
  assertEquals(infos.length, count);
});

Deno.test("ToolRegistry: 动态注册后随机查询", () => {
  const registry = new ToolRegistry();
  const toolNames: string[] = [];

  // 注册 20 个随机命名的工具
  for (let i = 0; i < 20; i++) {
    const name = `dynamic_${i}_${Math.random().toString(36).slice(2, 6)}`;
    toolNames.push(name);
    registry.register(createMockTool(name));
  }

  // 随机选 5 个验证
  for (let trial = 0; trial < 5; trial++) {
    const idx = Math.floor(Math.random() * toolNames.length);
    const tool = registry.get(toolNames[idx]);
    assert(tool !== null, `工具 ${toolNames[idx]} 应该存在`);
    assertEquals(tool.info().name, toolNames[idx]);
  }

  // 验证不存在的
  assertEquals(registry.get("absolutely_not_exist"), null);
});

Deno.test("ToolRegistry: 动态注册后批量注销验证", () => {
  const registry = new ToolRegistry();
  const names: string[] = [];

  for (let i = 0; i < 30; i++) {
    const name = `rem_${i}_${Math.random().toString(36).slice(2, 6)}`;
    names.push(name);
    registry.register(createMockTool(name));
  }

  assertEquals(registry.listToolInfos().length, 30);

  // 随机注销一半
  const toRemove = Math.floor(names.length / 2);
  for (let i = 0; i < toRemove; i++) {
    registry.unregister(names[i]);
  }

  assertEquals(registry.listToolInfos().length, names.length - toRemove);

  // 验证注销的不在了，未注销的还在
  for (let i = 0; i < names.length; i++) {
    const expected = i >= toRemove;
    assertEquals(registry.get(names[i]) !== null, expected);
  }
});
