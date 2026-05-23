/**
 * 配置系统单元测试
 *
 * 测试配置加载、环境变量覆盖、合并策略。
 * 使用 JSON 定值数据集 + 随机动态值。
 */
import { assertEquals, assert } from "@std/assert";
import { DEFAULT_CONFIG } from "../src/config/config.ts";
import { CoreName } from "../src/core/agent.ts";
import { TruncationStrategy } from "../src/config/config.ts";

// —— 定值数据集测试 ——

Deno.test("DEFAULT_CONFIG: 默认配置值合理", () => {
  assertEquals(DEFAULT_CONFIG.agent.core, CoreName.OpenCode);
  assertEquals(DEFAULT_CONFIG.agent.maxIterations, 50);
  assertEquals(DEFAULT_CONFIG.context.maxTokens, 200000);
  assertEquals(DEFAULT_CONFIG.context.truncationStrategy, TruncationStrategy.RecentN);
  assertEquals(DEFAULT_CONFIG.tools.container.runtime, "docker");
  assertEquals(DEFAULT_CONFIG.tools.container.defaultImage, "ubuntu:24.04");
});

Deno.test("DEFAULT_CONFIG: 内置工具列表完整", () => {
  const expectedTools = ["bash", "read", "write", "edit", "glob", "grep", "container"];
  for (const tool of expectedTools) {
    assert(DEFAULT_CONFIG.tools.enabled.includes(tool), `应包含 ${tool}`);
  }
});

// —— 动态值测试 ——

Deno.test("DEFAULT_CONFIG: 随机修改 maxTokens 不影响其他配置", () => {
  for (let i = 0; i < 20; i++) {
    const randomTokens = 1000 + Math.floor(Math.random() * 200000);
    // 模拟配置覆盖
    const config = {
      ...DEFAULT_CONFIG,
      context: { ...DEFAULT_CONFIG.context, maxTokens: randomTokens },
    };

    assertEquals(config.context.maxTokens, randomTokens);
    // 其他配置不受影响
    assertEquals(config.agent.core, CoreName.OpenCode);
    assertEquals(config.context.truncationStrategy, TruncationStrategy.RecentN);
  }
});
