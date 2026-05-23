# Multi-Core CLI Agent — Project Progress

## 项目概述

基于 Deno + TypeScript 构建一个多核心 CLI Agent。设计统一的抽象层（接口），以 OpenClaw / OpenCode / HermesAgent 三家的设计为蓝本，实现可插拔的后端核心。

**核心思路**：定义一套统一的 Agent Core 接口规范，每个"核心"是该接口的一种具体实现，用户可按需切换。

---

## 参考项目速览

| 维度 | OpenClaw | OpenCode | HermesAgent |
|------|----------|----------|-------------|
| 语言 | TypeScript (Node.js) | Go | Python |
| CLI 框架 | Commander.js | Cobra (Bubble Tea TUI) | Fire + prompt_toolkit |
| Provider 抽象 | 插件式 Provider，Zod 校验 | 泛型 `baseProvider[C]`，10+厂商 | ProviderProfile 声明式，OpenAI SDK 统一传输 |
| 会话存储 | 文件系统 + Session Store | SQLite (sqlc + goose) | SQLite WAL + FTS5 |
| 工具系统 | 插件 ToolDescriptor + Schema | BaseTool 接口 + MCP | 自注册 Registry + Toolset 分组 |
| 配置 | YAML/JSON + $include + 环境变量 | JSON 多层级合并 | config.yaml + .env |
| 流式输出 | AsyncGenerator + Transport Stream | Channel-based ProviderEvent | Delta callbacks + Rich |
| 特色 | 插件生态、Skill 机制、多渠道网关 | LSP 集成、权限系统、事件驱动 | 自我改进循环、并发工具执行、Cron 调度 |

---

## Phase 0 — 基础骨架 ✅

**目标**：Deno 项目可运行，CLI 能启动，核心接口定义到位。

### 0.1 CLI 入口与参数解析
- [x] 实现 `main.ts` CLI 入口，支持子命令结构
- [x] 支持 `run`（交互式）、`--prompt`（单次）、`--help`、`--version`
- [x] 支持 `--core <name>` 选择后端核心（openclaw / opencode / hermes）
- [x] 支持 `--config <path>` 指定配置文件路径

### 0.2 配置系统
- [x] 定义 `AgentConfig` 类型（模型、Provider、工具白名单等）
- [x] 实现 JSON 配置文件加载（全局 `~/.agent/config.json` + 项目级 `.agent.json`）
- [x] 支持环境变量覆盖（`AGENT_MODEL`、`AGENT_PROVIDER` 等）

### 0.3 核心接口定义（Agent Core Interface）
- [x] 定义 `Provider` 接口：`send()` / `stream()`
- [x] 定义 `Tool` 接口：`info()` / `execute()`
- [x] 定义 `Session` 接口：消息读写、上下文截断
- [x] 定义 `Agent` 接口：`run(prompt, options)` → 流式输出
- [x] 定义 `StreamEvent` 联合类型（text-delta / tool-call / tool-result / thinking / complete / error）

---

## Phase 1 — Agent 循环 ✅

**目标**：跑通完整的 Agent Loop（prompt → LLM → tool call → observe → 回到 prompt）。

### 1.1 Provider 抽象层
- [x] 实现 `Provider` 接口（Anthropic Provider）
- [x] 流式输出（@anthropic-ai/sdk）
- [x] Provider 工厂函数，根据 config 字符串返回对应实例

### 1.2 Tool 系统
- [x] 实现 `ToolRegistry`：注册、查找、列举、动态注册/注销
- [x] 7 个内置工具：bash, read, write, edit, glob, grep, container
- [x] Tool Schema 定义（与 LLM function calling 兼容）
- [x] ContainerTool 可用性自动检测（docker/podman 回退）

### 1.3 Agent 主循环
- [x] 实现 `AgentLoop`（OpenCode 风格核心）
- [x] 混合并发策略：readOnly 并发 + write 串行
- [x] 支持最大迭代次数限制
- [x] 支持中断（Ctrl+C 优雅退出）

---

## Phase 2 — 会话与上下文 ✅

**目标**：多轮对话持久化，上下文窗口管理。

### 2.1 消息模型
- [x] 定义 `Message` 类型（role、parts 多态内容）
- [x] Content Part 枚举：text / thinking / tool-call / tool-result

### 2.2 会话持久化
- [x] TypeORM Entity（SessionEntity + MessageEntity）
- [x] SqliteSession 实现（better-sqlite3 + WAL 模式）
- [x] InMemorySession 测试实现

### 2.3 上下文管理
- [x] 上下文阈值用户可手动设定（`--max-tokens`）
- [x] 截断策略枚举（RecentN / Summarize）

---

## Phase 3 — 多核心切换 ✅

**目标**：三套核心实现可插拔切换。

### 3.1 OpenCode 风格核心
- [x] `AgentLoop` + `OpenCodeCoreFactory`
- [x] 事件驱动架构（AsyncGenerator）
- [x] 混合并发工具执行策略

### 3.2 OpenClaw 风格核心
- [x] `OpenClawAgent` + `OpenClawCoreFactory`
- [x] Skill 机制（SkillRegistry + Skill 接口）
- [x] 动态提示词注入 + 工具白名单
- [x] 示例 Skill：CodeReviewSkill

### 3.3 Hermes 风格核心
- [x] `HermesAgent` + `HermesCoreFactory`
- [x] Toolset 分组（ToolsetRegistry + 组合继承）
- [x] 增强并发策略（安全性分级 + 路径冲突检测）
- [x] Provider 降级（错误分类 + 重试策略）
- [x] 内置 Toolset：research / development / analysis / full

### 3.4 核心切换机制
- [x] CoreFactory 策略模式 + `createCoreFactory()` 工厂函数
- [x] CLI `--core` 参数切换
- [x] REPL `/toolset` 和 `/skill` 命令支持
- [x] 配置文件指定默认核心

---

## Phase 4 — 终端体验 ✅

**目标**：生产级 CLI 交互体验。

### 4.1 流式输出渲染
- [x] Markdown 渲染器（marked + highlight.js 语法高亮）
- [x] Tool 调用状态 Spinner 显示
- [x] ANSI 转义序列样式化（粗体/斜体/代码块/链接/标题）

### 4.2 交互式 REPL
- [x] Slash 命令：/help /exit /clear /session /toolset /skill
- [x] 核心专属命令：Hermes `/toolset`，OpenClaw `/skill`

### 4.3 MCP 协议支持
- [x] MCP Client 接口定义（McpTransport + McpClient）
- [x] stdio 传输层实现（StdioTransport）
- [x] MCP 工具适配器（McpToolAdapter → Tool 接口）
- [x] 自动工具发现和注册到 ToolRegistry

---

## Phase 5 — 测试与发布 🔄

**目标**：可交付。

### 5.1 测试
- [x] 类型系统测试（14 tests）——枚举值、常量数组、switch 穷举
- [x] 工具注册表测试（12 tests）——注册/注销/白名单/可用性/动态注册
- [x] 配置系统测试（3 tests）——默认值/分层合并
- [x] Hermes 核心测试（23 tests）——ToolsetRegistry/Safety/ErrorClass/内置Toolset
- [x] MCP Client 测试（14 tests）——JSON-RPC/Adapter/MockTransport
- [x] 全部 66 个测试通过
- [ ] 集成测试：完整 Agent Loop 端到端
- [ ] 三个核心的对比回归测试

### 5.2 文档与发布
- [ ] README：安装、配置、使用
- [ ] 核心接口文档
- [ ] Deno task 构建 + 发布流程

---

## 测试统计

| 测试文件 | 测试数 | 状态 |
|---------|--------|------|
| tests/types_test.ts | 14 | ✅ |
| tests/registry_test.ts | 12 | ✅ |
| tests/config_test.ts | 3 | ✅ |
| tests/hermes_test.ts | 23 | ✅ |
| tests/mcp_test.ts | 14 | ✅ |
| **合计** | **66** | **✅** |

---

## 项目文件结构

```
src/
├── cli/
│   ├── main.ts           # CLI 入口（三核心切换 + REPL）
│   └── renderer.ts       # 终端 Markdown 渲染器
├── config/
│   └── config.ts         # 分层配置系统
├── core/
│   ├── mod.ts             # 核心模块导出
│   ├── agent.ts           # Agent/CoreFactory 接口
│   ├── agent-loop.ts      # OpenCode 核心
│   ├── openclaw-core.ts   # OpenClaw 核心
│   ├── hermes-core.ts     # Hermes 核心
│   ├── toolset.ts         # Toolset 分组系统
│   ├── tool.ts            # Tool 接口定义
│   ├── provider.ts        # Provider 接口
│   └── session.ts         # Session 接口
├── mcp/
│   └── client.ts          # MCP Client + stdio 传输
├── provider/
│   └── anthropic.ts       # Anthropic Provider
├── session/
│   ├── mod.ts
│   ├── memory.ts          # 内存 Session
│   ├── sqlite.ts          # SQLite Session
│   ├── entities.ts        # TypeORM Entity
│   └── data-source.ts     # DataSource 工厂
├── skills/
│   ├── types.ts           # Skill 接口 + SkillRegistry
│   └── code-review.ts     # 示例 Skill
├── tools/
│   ├── registry.ts        # 工具注册表
│   ├── bash/index.ts
│   ├── read/index.ts
│   ├── write/index.ts
│   ├── edit/index.ts
│   ├── glob/index.ts
│   ├── grep/index.ts
│   └── container/index.ts
├── types/
│   ├── events.ts          # StreamEvent 类型
│   └── messages.ts        # ChatMessage 类型
└── version.ts
```
