/**
 * 端到端集成测试——固定 prompt 验证完整 Agent Loop
 *
 * 测试策略：
 * - 使用 resolveProviderConfig() 获取真实 Provider 配置
 * - 跑通完整的 Agent 循环：prompt → LLM → tool call → 执行 → 结果
 * - 验证 LLM 能调用 read 工具读取文件并返回正确内容
 *
 * 前提条件：~/.claude/settings.json 或环境变量中配置了有效的 API Key
 */
import { assertEquals } from "@std/assert";
import { loadConfig, resolveProviderConfig } from "../src/config/config.ts";
import { AnthropicProvider } from "../src/provider/anthropic.ts";
import { ToolRegistry } from "../src/tools/registry.ts";
import { ReadTool } from "../src/tools/read/index.ts";
import { OpenCodeCoreFactory } from "../src/core/agent-loop.ts";
import { InMemorySession } from "../src/session/memory.ts";
import { VERSION } from "../src/version.ts";
import { StreamEventType } from "../src/types/events.ts";
import type { StreamEvent } from "../src/types/events.ts";

Deno.test("E2E: 读取 src/version.ts 的内容", async () => {
  // 解析 Provider 配置——从 Claude settings / 环境变量读取凭证
  const config = await loadConfig();
  const resolved = resolveProviderConfig(config);

  // 跳过条件：没有可用的 API Key
  if (resolved.apiKey.length === 0) {
    console.log("  [SKIP] 没有可用的 API Key，跳过端到端测试");
    return;
  }

  // 创建 Provider
  const provider = new AnthropicProvider({
    apiKey: resolved.apiKey,
    model: resolved.model,
    maxTokens: 4096,
    baseUrl: resolved.baseUrl,
  });

  // 注册 read 工具
  const registry = new ToolRegistry();
  registry.register(new ReadTool());

  // 创建 OpenCode 核心
  const factory = new OpenCodeCoreFactory();
  const session = new InMemorySession(200000);
  const agent = factory.createAgent(provider, session, registry);

  // 运行 Agent
  const events: StreamEvent[] = [];
  for await (const event of agent.run("帮我看看 src/version.ts 里写了什么", {
    mode: { toString: () => "single" } as any,
    maxIterations: 5,
  })) {
    events.push(event);
  }

  // 验证：至少有一个 text_delta 事件
  const textDeltas = events.filter((e) => e.type === StreamEventType.TextDelta);
  assertEquals(textDeltas.length > 0, true, "应该有文本输出");

  // 验证：完整文本包含版本号
  const fullText = textDeltas
    .map((e) => (e as { type: string; content: string }).content)
    .join("");
  assertEquals(fullText.includes(VERSION), true, `响应应包含版本号 "${VERSION}"`);

  // 验证：有一个 complete 事件
  const completes = events.filter((e) => e.type === StreamEventType.Complete);
  assertEquals(completes.length >= 1, true, "应该有完成事件");
});
