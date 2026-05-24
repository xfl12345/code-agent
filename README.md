# Multi-Core CLI Agent

基于 Deno 2 + TypeScript 构建的多核心 CLI Agent。

定义了一套统一的 Agent Core 接口规范，以 OpenCode / OpenClaw / HermesAgent 三家的设计为蓝本，实现了三套可插拔的后端核心。用户可通过 `--core` 参数按需切换。

## 特性

- **三套可切换核心**：opencode（事件驱动）、openclaw（Skill 机制）、hermes（并发工具执行 + Toolset 分组）
- **7 个内置工具**：bash, read, write, edit, glob, grep, container（Docker/Podman 自动检测）
- **MCP 协议支持**：通过 stdio 传输层连接外部 MCP Server，自动发现并注册工具
- **流式输出**：AsyncGenerator 驱动的逐 token 实时输出，Markdown + 语法高亮渲染
- **多轮对话**：交互式 REPL 支持上下文连续的会话，SQLite 持久化
- **零配置启动**：合理默认值，环境变量 `ANTHROPIC_API_KEY` 即可运行

## 前置要求

- [Deno](https://docs.deno.com/runtime/) 2.x
- Anthropic API Key（`claude-sonnet-4` 为默认模型）

## 快速开始

```bash
# 1. 克隆项目
git clone <repo-url> && cd code-agent

# 2. 设置 API Key
export ANTHROPIC_API_KEY=your-key

# 3. 启动交互式 REPL
deno task run

# 4. 或单次执行
deno task run -- --prompt "用 TypeScript 写一个快速排序"
```

## CLI 用法

```
agent [OPTIONS]

OPTIONS:
  -p, --prompt <text>      单次提示模式（非交互式）
  -c, --core <name>        选择后端核心 (opencode | openclaw | hermes)
      --config <path>      指定配置文件路径
      --max-tokens <n>     上下文窗口最大 token 数
  -v, --version            显示版本号
  -h, --help               显示帮助信息
```

### 示例

```bash
# 交互式 REPL（默认 opencode 核心）
deno task run

# 使用 Hermes 核心——并发工具执行 + Toolset 分组
deno task run -- --core hermes

# 使用 OpenClaw 核心——Skill 机制
deno task run -- --core openclaw

# 单次执行，适合管道调用
deno task run -- --prompt "分析当前目录结构"

# 手动设定上下文阈值
deno task run -- --max-tokens 100000
```

## REPL 命令

交互模式下支持以下 Slash 命令：

| 命令 | 说明 | 适用核心 |
|------|------|---------|
| `/help` | 显示帮助 | 所有 |
| `/exit` | 退出 REPL | 所有 |
| `/clear` | 清除会话历史 | 所有 |
| `/session` | 显示会话信息 | 所有 |
| `/toolset` | 列出 / 切换工具组 | Hermes |
| `/toolset <name>` | 切换到指定工具组 | Hermes |
| `/skill` | 列出可用 Skill | OpenClaw |
| `/skill <name>` | 加载指定 Skill | OpenClaw |

## 三套核心

### OpenCode（默认）

事件驱动架构，功能最完整的核心实现。

- 所有内置工具均可使用
- readOnly 工具并发、写操作串行的混合并发策略
- AsyncGenerator 流式输出

### OpenClaw

插件生态 + Skill 机制的 Agent。

- 通过 Skill 约束 Agent 行为（system prompt + 工具白名单）
- 内置 CodeReviewSkill 示例
- `/skill` 命令运行时加载

### Hermes

并发工具执行 + Toolset 分组的 Agent。

- **四级并发安全分级**：NeverParallel / ParallelSafe / PathScoped / Sequential
- **路径冲突检测**：同文件操作串行，不同文件可并发
- **Toolset 分组**：research / development / analysis / full，运行时 `/toolset` 切换
- **Provider 降级策略**：错误分类 + 差异化重试

## 配置

配置系统采用分层覆盖：**默认值 < 全局配置 < 项目配置 < 环境变量**。

### 配置文件

- 全局配置：`~/.agent/config.json`
- 项目配置：`<cwd>/.agent.json`

### 配置结构

```json
{
  "provider": {
    "apiKey": "",
    "model": "claude-sonnet-4-20250514",
    "baseUrl": ""
  },
  "agent": {
    "core": "opencode",
    "maxIterations": 50,
    "systemPrompt": "",
    "toolWhitelist": []
  },
  "context": {
    "maxTokens": 200000,
    "truncationStrategy": "recent_n"
  },
  "tools": {
    "enabled": ["bash", "read", "write", "edit", "glob", "grep", "container"],
    "bash": {
      "allowedPatterns": [],
      "timeout": 30000
    },
    "container": {
      "runtime": "docker",
      "defaultImage": "ubuntu:24.04",
      "timeout": 60000
    }
  }
}
```

### 环境变量

| 变量 | 说明 |
|------|------|
| `ANTHROPIC_API_KEY` | Anthropic API Key（必须） |
| `AGENT_MODEL` | 覆盖默认模型 |
| `AGENT_PROVIDER` | 覆盖默认 Provider |

## 开发

```bash
# 类型检查
deno task check

# 开发模式（文件变动自动重启）
deno task dev

# 运行测试
deno test tests/

# 单独运行某个测试文件
deno test tests/hermes_test.ts
```

## 项目结构

```
src/
├── cli/
│   ├── main.ts              # CLI 入口（三核心切换 + REPL）
│   └── renderer.ts          # 终端 Markdown 渲染器
├── config/
│   └── config.ts            # 分层配置系统
├── core/
│   ├── agent.ts             # Agent/CoreFactory 接口
│   ├── agent-loop.ts        # OpenCode 核心
│   ├── openclaw-core.ts     # OpenClaw 核心
│   ├── hermes-core.ts       # Hermes 核心
│   ├── toolset.ts           # Toolset 分组系统
│   ├── tool.ts              # Tool 接口 + 枚举定义
│   ├── provider.ts          # Provider 接口
│   └── session.ts           # Session 接口
├── mcp/
│   └── client.ts            # MCP Client + stdio 传输
├── provider/
│   └── anthropic.ts         # Anthropic Provider
├── session/
│   ├── memory.ts            # 内存 Session
│   ├── sqlite.ts            # SQLite Session
│   ├── entities.ts          # TypeORM Entity
│   └── data-source.ts       # DataSource 工厂
├── skills/
│   ├── types.ts             # Skill 接口 + SkillRegistry
│   └── code-review.ts       # 示例 Skill
├── tools/
│   ├── registry.ts          # 工具注册表
│   ├── bash/index.ts
│   ├── read/index.ts
│   ├── write/index.ts
│   ├── edit/index.ts
│   ├── glob/index.ts
│   ├── grep/index.ts
│   └── container/index.ts
└── types/
    ├── events.ts            # StreamEvent 类型
    └── messages.ts          # ChatMessage 类型
```

## 测试

| 测试文件 | 测试数 | 覆盖范围 |
|---------|--------|---------|
| types_test.ts | 14 | 枚举值、常量数组、switch 穷举 |
| registry_test.ts | 12 | 工具注册/注销/白名单/可用性 |
| config_test.ts | 3 | 默认值/分层合并 |
| hermes_test.ts | 23 | ToolsetRegistry/安全分级/错误分类/内置Toolset |
| mcp_test.ts | 14 | JSON-RPC/Adapter/MockTransport |
| **合计** | **66** | |

## 许可证

MIT
