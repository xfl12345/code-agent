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

## Phase 0 — 基础骨架

**目标**：Deno 项目可运行，CLI 能启动，核心接口定义到位。

### 0.1 CLI 入口与参数解析
- [ ] 实现 `main.ts` CLI 入口，支持子命令结构
- [ ] 支持 `run`（交互式）、`--prompt`（单次）、`--help`、`--version`
- [ ] 支持 `--core <name>` 选择后端核心（openclaw / opencode / hermes）
- [ ] 支持 `--config <path>` 指定配置文件路径
- **验收标准**：`deno run main.ts --help` 输出帮助；`deno run main.ts --core opencode --prompt "hello"` 能走通到 Provider 调用前的全链路（可先 mock Provider）

### 0.2 配置系统
- [ ] 定义 `AgentConfig` 类型（模型、Provider、工具白名单等）
- [ ] 实现 JSON 配置文件加载（全局 `~/.agent/config.json` + 项目级 `.agent.json`）
- [ ] 支持环境变量覆盖（`AGENT_MODEL`、`AGENT_PROVIDER` 等）
- **验收标准**：空配置时使用合理默认值；项目级配置能覆盖全局；环境变量优先级最高

### 0.3 核心接口定义（Agent Core Interface）
- [ ] 定义 `Provider` 接口：`send()` / `stream()`
- [ ] 定义 `Tool` 接口：`info()` / `execute()`
- [ ] 定义 `Session` 接口：消息读写、上下文截断
- [ ] 定义 `Agent` 接口：`run(prompt, options)` → 流式输出
- [ ] 定义 `StreamEvent` 联合类型（text-delta / tool-call / tool-result / thinking / complete / error）
- **验收标准**：接口文件通过 Deno 类型检查；每个接口有配套 JSDoc 说明

---

## Phase 1 — Agent 循环

**目标**：跑通完整的 Agent Loop（prompt → LLM → tool call → observe → 回到 prompt）。

### 1.1 Provider 抽象层
- [ ] 实现 `Provider` 接口，参考 OpenCode 的泛型 Provider 模式
- [ ] 实现至少一个真实 Provider（Anthropic 或 OpenAI），支持流式
- [ ] Provider 工厂函数，根据 config 字符串返回对应实例
- **验收标准**：流式输出一段文本到终端，无 tool call 场景下完整工作

### 1.2 Tool 系统
- [ ] 实现 `ToolRegistry`：注册、查找、列举工具
- [ ] 实现首批内置工具（参考 OpenCode 的 9 工具集）：
  - `bash` — 执行 shell 命令
  - `read` — 读文件
  - `write` — 写文件
  - `edit` — 编辑文件（字符串替换）
  - `glob` — 文件模式匹配
  - `grep` — 内容搜索
  - `container` — 创建一次性容器执行命令（仅允许 `--rm`，禁止持久容器）；主程序启动时自动检测 docker/podman 可用性，不可用时该工具降级为不可用状态
- [ ] Tool Schema 定义（与 LLM function calling 兼容的 JSON Schema）
- **验收标准**：LLM 返回 tool_call 时，Agent 能解析 schema、调用对应工具、将结果注入下一轮对话

### 1.3 Agent 主循环
- [ ] 实现 `AgentLoop`：
  1. 组装 system prompt + 历史 + 用户输入
  2. 调用 Provider
  3. 若响应含 tool_calls → 执行工具 → 结果追加为 tool message → 回到 2
  4. 若响应纯文本 → 流式输出 → 结束
- [ ] 支持最大迭代次数限制
- [ ] 支持中断（Ctrl+C 优雅退出）
- **验收标准**：完整的对话能走完"提问 → LLM 调用 bash → 拿到结果 → LLM 总结回答"的全流程

---

## Phase 2 — 会话与上下文

**目标**：多轮对话持久化，上下文窗口管理。

### 2.1 消息模型
- [ ] 定义 `Message` 类型（role、parts 多态内容：text / tool-call / tool-result / thinking）
- [ ] 参考 OpenCode 的 Content Part 多态设计
- **验收标准**：单条消息能序列化/反序列化为 JSON，保留所有 part 类型信息

### 2.2 会话持久化
- [ ] 基于 SQLite + TypeORM 实现会话存储
- [ ] 支持 create / read / update / list session
- [ ] 支持会话标题自动生成（首条用户消息截取）
- **验收标准**：退出 CLI 后重新启动，能加载之前的对话历史继续聊

### 2.3 上下文管理
- [ ] 实现 Token 计数（基于模型 tokenizer 或 tiktoken 等价方案）
- [ ] 上下文阈值允许用户手动设定（配置项 `context.maxTokens` 或 CLI 参数 `--max-tokens`）
- [ ] 上下文窗口超出时的截断策略：
  - 保留 system prompt
  - 保留最近 N 轮
  - 可选：摘要压缩（参考 HermesAgent 的压缩触发）
- **验收标准**：长对话超过模型上下文窗口时不报错，自动截断并正常继续

---

## Phase 3 — 多核心切换

**目标**：三套核心实现可插拔切换。

### 3.1 OpenCode 风格核心
- [ ] 参照 OpenCode 的 Agent/Provider/Tool 分层实现一套 Core
- [ ] 特色功能提取：
  - 事件驱动架构（pub/sub）
  - 权限请求系统（tool 调用前确认）
  - LSP 集成（代码诊断工具）
- **验收标准**：`--core opencode` 启动后，行为符合 OpenCode 的交互模式

### 3.2 OpenClaw 风格核心
- [ ] 参照 OpenClaw 的插件架构实现一套 Core
- [ ] 特色功能提取：
  - Skill 机制（预打包能力单元）
  - Provider 插件系统
  - 模型目录 + ModelRef 解析
- **验收标准**：`--core openclaw` 启动后，能加载 Skill 并执行 Skill 描述的任务

### 3.3 Hermes 风格核心
- [ ] 参照 HermesAgent 的自改进循环实现一套 Core
- [ ] 特色功能提取：
  - 并发工具执行（线程池 → Deno Worker）
  - Toolset 分组（research / development / analysis）
  - Provider 降级与凭证轮换
- **验收标准**：`--core hermes` 启动后，支持 toolset 切换和并发工具执行

### 3.4 核心切换机制
- [ ] 统一的 Core Factory，根据 `--core` 参数加载对应实现
- [ ] 运行时动态切换（如果可行）
- [ ] 配置文件指定默认核心
- **验收标准**：不改动代码，仅通过 `--core` 或配置项即可切换行为模式

---

## Phase 4 — 终端体验

**目标**：生产级 CLI 交互体验。

### 4.1 流式输出渲染
- [ ] Markdown 渲染（代码块语法高亮）
- [ ] Thinking/推理过程折叠显示
- [ ] Tool 调用状态实时展示（spinner + 结果摘要）
- **验收标准**：输出体验对标 Claude Code / OpenCode 的终端效果

### 4.2 交互式 REPL
- [ ] 多行输入支持
- [ ] 命令历史（上下箭头）
- [ ] Slash 命令（/help、/model、/clear、/session 等）
- [ ] Tab 补全
- **验收标准**：交互体验流畅，不低于主流 CLI Agent 工具水准

### 4.3 MCP 协议支持
- [ ] 实现 MCP Client，能连接外部 MCP Server
- [ ] 自动发现并注册 MCP 提供的工具
- **验收标准**：配置一个 MCP Server 后，Agent 能调用其提供的工具

---

## Phase 5 — 测试与发布

**目标**：可交付。

### 5.1 测试
- [ ] 每个 Phase 配套单元测试
- [ ] 集成测试：完整 Agent Loop 端到端
- [ ] 三个核心的对比回归测试
- **验收标准**：`deno test` 全绿，覆盖率 > 70%

### 5.2 文档与发布
- [ ] README：安装、配置、使用
- [ ] 核心接口文档
- [ ] Deno task 构建 + 发布流程
- **验收标准**：新用户按 README 能在 5 分钟内跑通
