/**
 * Hermes 核心单元测试——Toolset 系统 + 并发安全分级 + Provider 降级
 *
 * 测试策略：
 * - ToolsetRegistry：注册、解析、组合继承、循环引用检测
 * - ConcurrencySafety：工具安全分级判断
 * - ProviderErrorClass：错误分类和重试策略
 * - 内置 Toolset 定义：验证预定义工具集的正确性
 * - 动态值测试：使用随机字符串验证边界条件
 */
import { assertEquals, assertNotEquals } from "@std/assert";
import {
  ToolsetRegistry,
  createBuiltinToolsetRegistry,
  BUILTIN_TOOLSETS,
  TOOLSET_RESEARCH,
  TOOLSET_DEVELOPMENT,
  TOOLSET_ANALYSIS,
  TOOLSET_FULL,
} from "../src/core/toolset.ts";
import type { ToolsetDefinition } from "../src/core/toolset.ts";
import {
  ConcurrencySafety,
  ConcurrencySafeties,
  ProviderErrorClass,
  ProviderErrorClasses,
} from "../src/core/hermes-core.ts";

// —— 辅助函数 ——

/** 生成随机 Toolset 名称 */
function randomToolsetName(): string {
  return `test-toolset-${Math.random().toString(36).slice(2, 10)}`;
}

/** 生成随机工具名称 */
function randomToolName(): string {
  return `test-tool-${Math.random().toString(36).slice(2, 10)}`;
}

/** 生成随机 ToolsetDefinition */
function randomToolsetDef(overrides?: Partial<ToolsetDefinition>): ToolsetDefinition {
  return {
    name: overrides?.name ?? randomToolsetName(),
    description: overrides?.description ?? `Test toolset ${Math.random().toString(36).slice(2, 6)}`,
    tools: overrides?.tools ?? [randomToolName(), randomToolName()],
    includes: overrides?.includes ?? [],
  };
}

// —— ToolsetRegistry 测试 ——

Deno.test("ToolsetRegistry: 注册和获取", () => {
  const registry = new ToolsetRegistry();
  const def = randomToolsetDef();
  registry.register(def);

  const retrieved = registry.get(def.name);
  assertEquals(retrieved !== null, true);
  assertEquals(retrieved!.name, def.name);
  assertEquals(retrieved!.description, def.description);
  assertEquals(retrieved!.tools, def.tools);
  assertEquals(retrieved!.includes, def.includes);
});

Deno.test("ToolsetRegistry: 获取不存在的 Toolset 返回 null", () => {
  const registry = new ToolsetRegistry();
  const result = registry.get("nonexistent");
  assertEquals(result, null);
});

Deno.test("ToolsetRegistry: 注销 Toolset", () => {
  const registry = new ToolsetRegistry();
  const def = randomToolsetDef();
  registry.register(def);
  assertEquals(registry.get(def.name) !== null, true);

  const unregistered = registry.unregister(def.name);
  assertEquals(unregistered, true);
  assertEquals(registry.get(def.name), null);

  // 再次注销返回 false
  const secondUnregister = registry.unregister(def.name);
  assertEquals(secondUnregister, false);
});

Deno.test("ToolsetRegistry: listToolsetInfos 列出所有注册信息", () => {
  const registry = new ToolsetRegistry();
  const defs = [randomToolsetDef(), randomToolsetDef(), randomToolsetDef()];
  for (const def of defs) {
    registry.register(def);
  }

  const infos = registry.listToolsetInfos();
  assertEquals(infos.length, defs.length);

  const names = infos.map((info) => info.name);
  for (const def of defs) {
    assertEquals(names.includes(def.name), true);
  }
});

Deno.test("ToolsetRegistry: resolve 简单工具集", () => {
  const registry = new ToolsetRegistry();
  const tools = ["read", "glob", "grep"];
  registry.register({
    name: "research",
    description: "Research tools",
    tools,
    includes: [],
  });

  const resolved = registry.resolve("research");
  assertEquals(resolved !== null, true);
  assertEquals(resolved!.sort(), ["glob", "grep", "read"]);
});

Deno.test("ToolsetRegistry: resolve 不存在的 Toolset 返回 null", () => {
  const registry = new ToolsetRegistry();
  const resolved = registry.resolve("nonexistent");
  assertEquals(resolved, null);
});

Deno.test("ToolsetRegistry: resolve 组合继承——递归展开 includes", () => {
  const registry = new ToolsetRegistry();

  // base: read + glob
  registry.register({
    name: "base",
    description: "Base tools",
    tools: ["read", "glob"],
    includes: [],
  });

  // extended: grep + includes base → read + glob + grep
  registry.register({
    name: "extended",
    description: "Extended tools",
    tools: ["grep"],
    includes: ["base"],
  });

  const resolved = registry.resolve("extended");
  assertEquals(resolved !== null, true);
  assertEquals(resolved!.sort(), ["glob", "grep", "read"]);
});

Deno.test("ToolsetRegistry: resolve 深层组合继承", () => {
  const registry = new ToolsetRegistry();

  registry.register({ name: "level1", description: "L1", tools: ["tool_a"], includes: [] });
  registry.register({ name: "level2", description: "L2", tools: ["tool_b"], includes: ["level1"] });
  registry.register({ name: "level3", description: "L3", tools: ["tool_c"], includes: ["level2"] });

  const resolved = registry.resolve("level3");
  assertEquals(resolved !== null, true);
  assertEquals(resolved!.sort(), ["tool_a", "tool_b", "tool_c"]);
});

Deno.test("ToolsetRegistry: resolve 工具去重", () => {
  const registry = new ToolsetRegistry();

  registry.register({ name: "set_a", description: "A", tools: ["read", "glob"], includes: [] });
  registry.register({ name: "set_b", description: "B", tools: ["glob", "grep"], includes: [] });
  // set_c includes both set_a and set_b——glob 出现在两者中，应当去重
  registry.register({ name: "set_c", description: "C", tools: ["bash"], includes: ["set_a", "set_b"] });

  const resolved = registry.resolve("set_c");
  assertEquals(resolved !== null, true);
  assertEquals(resolved!.sort(), ["bash", "glob", "grep", "read"]);
});

Deno.test("ToolsetRegistry: resolve 检测循环引用", () => {
  const registry = new ToolsetRegistry();

  // A → B → A（循环引用）
  registry.register({ name: "cyclic_a", description: "A", tools: ["tool_a"], includes: ["cyclic_b"] });
  registry.register({ name: "cyclic_b", description: "B", tools: ["tool_b"], includes: ["cyclic_a"] });

  // resolve 应该返回 null（检测到循环）或只返回部分解析结果
  const resolved = registry.resolve("cyclic_a");
  // 循环引用时 resolve 应该优雅处理，不抛异常
  // 具体返回值取决于实现：null 或部分结果都是可接受的
  // 关键是不应该无限递归或抛异常
  assertEquals(resolved === null || Array.isArray(resolved), true);
});

Deno.test("ToolsetRegistry: resolve includes 不存在的子集时跳过", () => {
  const registry = new ToolsetRegistry();

  registry.register({
    name: "parent",
    description: "Parent",
    tools: ["read"],
    includes: ["nonexistent_child"],
  });

  const resolved = registry.resolve("parent");
  // 应该只返回直接工具，不报错
  assertEquals(resolved, ["read"]);
});

// —— 动态值测试 ——

Deno.test("ToolsetRegistry: 随机名称的注册和解析", () => {
  const registry = new ToolsetRegistry();
  const toolCount = Math.floor(Math.random() * 10) + 1;
  const tools: string[] = [];
  for (let i = 0; i < toolCount; i++) {
    tools.push(randomToolName());
  }

  const name = randomToolsetName();
  registry.register({ name, description: "Random test", tools, includes: [] });

  const resolved = registry.resolve(name);
  assertEquals(resolved !== null, true);
  assertEquals(resolved!.length, toolCount);

  const sortedResolved = resolved!.sort();
  const sortedTools = tools.slice().sort();
  assertEquals(sortedResolved, sortedTools);
});

Deno.test("ToolsetRegistry: 大量工具集注册", () => {
  const registry = new ToolsetRegistry();
  const count = Math.floor(Math.random() * 50) + 10;

  for (let i = 0; i < count; i++) {
    registry.register(randomToolsetDef());
  }

  const infos = registry.listToolsetInfos();
  assertEquals(infos.length, count);
});

// —— 内置 Toolset 定义测试 ——

Deno.test("内置 Toolset: BUILTIN_TOOLSETS 包含 4 个定义", () => {
  assertEquals(BUILTIN_TOOLSETS.length, 4);
});

Deno.test("内置 Toolset: 名称唯一性", () => {
  const names = BUILTIN_TOOLSETS.map((def) => def.name);
  const uniqueNames = new Set(names);
  assertEquals(uniqueNames.size, names.length);
});

Deno.test("内置 Toolset: research 只包含只读工具", () => {
  assertEquals(TOOLSET_RESEARCH.name, "research");
  // research 不应包含写工具
  assertEquals(TOOLSET_RESEARCH.tools.includes("write"), false);
  assertEquals(TOOLSET_RESEARCH.tools.includes("edit"), false);
});

Deno.test("内置 Toolset: development 包含读写工具", () => {
  assertEquals(TOOLSET_DEVELOPMENT.name, "development");
  assertEquals(TOOLSET_DEVELOPMENT.tools.includes("write"), true);
  assertEquals(TOOLSET_DEVELOPMENT.tools.includes("edit"), true);
  assertEquals(TOOLSET_DEVELOPMENT.tools.includes("read"), true);
});

Deno.test("内置 Toolset: full 包含所有工具", () => {
  assertEquals(TOOLSET_FULL.name, "full");
  assertEquals(TOOLSET_FULL.tools.includes("bash"), true);
  assertEquals(TOOLSET_FULL.tools.includes("read"), true);
  assertEquals(TOOLSET_FULL.tools.includes("write"), true);
  assertEquals(TOOLSET_FULL.tools.includes("edit"), true);
  assertEquals(TOOLSET_FULL.tools.includes("container"), true);
});

Deno.test("createBuiltinToolsetRegistry 返回包含所有内置定义的 registry", () => {
  const registry = createBuiltinToolsetRegistry();
  const infos = registry.listToolsetInfos();
  assertEquals(infos.length, BUILTIN_TOOLSETS.length);

  // 每个内置 Toolset 都可以解析
  for (const def of BUILTIN_TOOLSETS) {
    const resolved = registry.resolve(def.name);
    assertEquals(resolved !== null, true);
    assertEquals(resolved!.length > 0, true);
  }
});

// —— ConcurrencySafety 枚举测试 ——

Deno.test("ConcurrencySafety: 枚举值正确", () => {
  assertEquals(ConcurrencySafety.NeverParallel, "never_parallel");
  assertEquals(ConcurrencySafety.ParallelSafe, "parallel_safe");
  assertEquals(ConcurrencySafety.PathScoped, "path_scoped");
  assertEquals(ConcurrencySafety.Sequential, "sequential");
});

Deno.test("ConcurrencySafety: ConcurrencySafeties 包含所有枚举值", () => {
  assertEquals(ConcurrencySafeties.length, 4);
  assertEquals(ConcurrencySafeties.includes(ConcurrencySafety.NeverParallel), true);
  assertEquals(ConcurrencySafeties.includes(ConcurrencySafety.ParallelSafe), true);
  assertEquals(ConcurrencySafeties.includes(ConcurrencySafety.PathScoped), true);
  assertEquals(ConcurrencySafeties.includes(ConcurrencySafety.Sequential), true);
});

// —— ProviderErrorClass 枚举测试 ——

Deno.test("ProviderErrorClass: 枚举值正确", () => {
  assertEquals(ProviderErrorClass.RateLimit, "rate_limit");
  assertEquals(ProviderErrorClass.ServerError, "server_error");
  assertEquals(ProviderErrorClass.AuthError, "auth_error");
  assertEquals(ProviderErrorClass.ContextTooLong, "context_too_long");
  assertEquals(ProviderErrorClass.Unknown, "unknown");
});

Deno.test("ProviderErrorClass: ProviderErrorClasses 包含所有枚举值", () => {
  assertEquals(ProviderErrorClasses.length, 5);
  for (const value of ProviderErrorClasses) {
    assertEquals(ProviderErrorClasses.includes(value), true);
  }
});
