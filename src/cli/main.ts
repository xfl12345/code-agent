/**
 * CLI 主入口 —— Agent 命令行工具的启动与调度逻辑
 *
 * 设计思路：
 * - 提供两种运行模式：单次执行（--prompt）和交互式 REPL。
 *   单次模式适合管道调用和脚本集成，REPL 模式适合探索式开发和调试。
 * - 启动流程遵循"配置加载 -> 工具注册 -> 可用性检测 -> Provider 初始化 -> 运行"的顺序。
 *   每一步都可能失败，因此需要清晰的错误提示和优雅的退出机制。
 * - 工具注册与配置解耦：工具在代码中硬编码注册（而非通过配置文件），
 *   因为工具列表在编译期就确定了，配置文件只控制每个工具的行为参数。
 * - 交互式 REPL 支持丰富的 Slash 命令：
 *   /help, /exit, /clear, /session,
 *   /toolset（Hermes 核心——运行时切换工具组）,
 *   /skill（OpenClaw 核心——加载 Skill 约束 Agent 行为）
 * - 使用三套核心工厂（OpenCode/OpenClaw/Hermes），通过 --core 参数选择。
 *   工厂模式解耦了 Agent 的创建逻辑与 CLI 层。
 * - 使用 Deno 标准库的 parseArgs 而非第三方 CLI 框架（如 Cliffy），
 *   保持零依赖的轻量化设计。
 */
import { parseArgs } from "@std/cli/parse-args";
import { VERSION } from "../version.ts";
import { loadConfig, resolveProviderConfig, ProviderType } from "../config/config.ts";
import { CoreName, AgentRunMode } from "../core/agent.ts";
import type { CoreFactory, Agent } from "../core/agent.ts";
import { ToolAvailability } from "../core/tool.ts";
import { AnthropicProvider } from "../provider/anthropic.ts";
import { ToolRegistry } from "../tools/registry.ts";
import { BashTool } from "../tools/bash/index.ts";
import { ReadTool } from "../tools/read/index.ts";
import { WriteTool } from "../tools/write/index.ts";
import { EditTool } from "../tools/edit/index.ts";
import { GlobTool } from "../tools/glob/index.ts";
import { GrepTool } from "../tools/grep/index.ts";
import { ContainerTool } from "../tools/container/index.ts";
import { OpenCodeCoreFactory } from "../core/agent-loop.ts";
import { OpenClawCoreFactory } from "../core/openclaw-core.ts";
import { SkillRegistry } from "../skills/types.ts";
import { CodeReviewSkill } from "../skills/code-review.ts";
import { HermesCoreFactory } from "../core/hermes-core.ts";
import type { HermesAgent } from "../core/hermes-core.ts";
import type { OpenClawAgent } from "../core/openclaw-core.ts";
import { createBuiltinToolsetRegistry } from "../core/toolset.ts";
import type { ToolsetRegistry } from "../core/toolset.ts";
import { InMemorySession } from "../session/memory.ts";

/**
 * 帮助文本 —— 展示给用户的 CLI 用法说明
 *
 * 设计上包含了 CORES 说明，因为核心选择是本工具最重要的配置项，
 * 不同核心有不同的能力特点和适用场景。
 */
const HELP_TEXT = `agent - Multi-Core CLI Agent

USAGE:
  agent [OPTIONS]

OPTIONS:
  -p, --prompt <text>      单次提示模式（非交互式）
  -c, --core <name>        选择后端核心 (opencode | openclaw | hermes)
      --config <path>      指定配置文件路径
      --max-tokens <n>     上下文窗口最大 token 数
  -v, --version            显示版本号
  -h, --help               显示帮助信息

CORES:
  opencode   事件驱动 + 权限系统 + LSP 集成
  openclaw   插件生态 + Skill 机制
  hermes     并发工具执行 + Toolset 分组

EXAMPLES:
  agent                           # 交互式 REPL
  agent --prompt "hello"          # 单次执行
  agent --core hermes             # 使用 Hermes 核心
  agent --max-tokens 100000       # 手动设定上下文阈值
`;

/**
 * CLI 参数的类型定义
 *
 * 所有可选参数都是 undefined 而非 null，这是 Deno parseArgs 的约定。
 * maxTokens 类型是 string 而非 number，因为命令行参数都是字符串，
 * 需要后续手动 parseInt 转换。
 */
interface CliArgs {
  prompt?: string;
  core?: string;
  config?: string;
  maxTokens?: string;
  help?: boolean;
  version?: boolean;
}

/**
 * 校验 core 名称合法性
 *
 * 使用枚举值校验而非字符串比较，利用 TypeScript 的类型系统
 * 在编译期就保证核心名称的正确性。非法名称直接退出进程，
 * 因为继续运行没有意义——Agent 无法在不存在的核心上运行。
 */
function validateCoreName(name: string): CoreName {
  switch (name) {
    case CoreName.OpenCode:
    case CoreName.OpenClaw:
    case CoreName.Hermes:
      return name as CoreName;
    default:
      console.error(`Error: unknown core "${name}". Available: opencode, openclaw, hermes`);
      Deno.exit(1);
  }
}

/**
 * 根据 CoreName 创建对应的 CoreFactory
 *
 * 设计缘由（参见 Negotiation.md 3.1 方案 A）：
 * 策略模式——CoreFactory 接口统一抽象，三个实现类。
 * 启动时根据 --core 参数实例化对应工厂。
 * OpenClaw 和 Hermes 需要各自的 Registry，
 * 但这些 Registry 是独立的——不与 ToolRegistry 耦合。
 */
function createCoreFactory(
  coreName: CoreName,
  skillRegistry: SkillRegistry | null,
  toolsetRegistry: ToolsetRegistry | null,
): CoreFactory {
  switch (coreName) {
    case CoreName.OpenCode:
      return new OpenCodeCoreFactory();
    case CoreName.OpenClaw:
      return new OpenClawCoreFactory(skillRegistry);
    case CoreName.Hermes:
      return new HermesCoreFactory(toolsetRegistry);
  }
}

/**
 * 初始化工具注册表
 *
 * 设计思路：
 * - 基础工具（bash, read, write, edit, glob, grep）直接注册，
 *   因为它们只依赖操作系统基础能力，几乎总是可用的。
 * - ContainerTool 需要先检测可用性（Docker/Podman 是否安装），
 *   因为容器运行时不是标配环境。检测通过 checkAvailability 完成，
 *   结果存储在工具内部，后续执行时可以直接判断。
 * - 工具按固定顺序注册，这个顺序决定了 LLM 在工具列表中的展示顺序，
 *   可能影响模型的工具选择偏好。
 */
/**
 * 容器工具配置——从 AgentConfig.tools.container 传入
 *
 * 运行时类型（docker/podman）、默认镜像、超时时间三个参数
 * 来自配置文件的 tools.container 节。
 */
interface ContainerToolConfig {
  runtime: "docker" | "podman";
  defaultImage: string;
  timeout: number;
}

async function setupToolRegistry(config: ContainerToolConfig): Promise<ToolRegistry> {
  const registry = new ToolRegistry();

  // 基础工具：直接注册，无需检测可用性
  registry.register(new BashTool());
  registry.register(new ReadTool());
  registry.register(new WriteTool());
  registry.register(new EditTool());
  registry.register(new GlobTool());
  registry.register(new GrepTool());

  // ContainerTool：需要先检测容器运行时是否可用
  const containerTool = new ContainerTool(config.runtime, config.defaultImage, config.timeout);
  // 在注册前检测可用性，结果会缓存在工具实例中
  await containerTool.checkAvailability();
  registry.register(containerTool);

  return registry;
}

/**
 * 初始化 Skill 注册表（OpenClaw 核心使用）
 *
 * 设计缘由：Skill 是 OpenClaw 核心的差异化机制。
 * 内置 Skill 在启动时注册，未来可通过配置文件动态加载。
 */
function setupSkillRegistry(): SkillRegistry {
  const registry = new SkillRegistry();
  // 注册内置 Skill
  registry.register(new CodeReviewSkill());
  return registry;
}

/**
 * Provider 工厂——根据 provider type 创建对应的 Provider 实例
 *
 * 设计缘由：配置层只关心类型标识（ProviderType），不关心具体实现。
 * 工厂模式将"选哪个 Provider"的决策集中在这一处，
 * 后续新增 Provider 只需加一个 case。
 */
function createProvider(
  type: ProviderType,
  apiKey: string,
  model: string,
  baseUrl: string,
): AnthropicProvider {
  switch (type) {
    case ProviderType.ANTHROPIC:
      return new AnthropicProvider({
        apiKey,
        model,
        maxTokens: 8192,
        baseUrl,
      });
    default:
      // TypeScript 穷举检查：如果新增 ProviderType 忘记加 case，这里会报错
      throw new Error(`Unsupported provider type: ${type}`);
  }
}

/**
 * 通用事件处理器——将 Agent 事件流输出到终端
 *
 * runSingle 和 runInteractive 的事件处理逻辑完全一致，
 * 抽取为公共函数避免重复代码。
 */
function handleStreamEvent(event: StreamEvent, encoder: TextEncoder): void {
  switch (event.type) {
    case StreamEventType.TextDelta:
      // 文本增量输出：使用 writeSync 实现无缓冲的实时输出
      Deno.stdout.writeSync(encoder.encode(event.content));
      break;
    case StreamEventType.ToolCall:
      // 工具调用提示：让用户知道 Agent 正在使用哪个工具
      console.log(`\n[tool: ${event.toolName}]`);
      break;
    case StreamEventType.ToolResult:
      // 工具结果摘要：截断到 200 字符避免刷屏
      console.log(`\n[result: ${event.content.slice(0, 200)}${event.content.length > 200 ? "..." : ""}]`);
      break;
    case StreamEventType.ThinkingDelta:
      // 思考过程静默处理，不在终端显示
      break;
    case StreamEventType.Complete:
      // Agent 完成响应后输出换行，保持终端整洁
      console.log("\n");
      break;
    case StreamEventType.Error:
      // 错误信息输出到 stderr，与正常输出分离
      console.error(`\nError: ${event.message}`);
      break;
  }
}

/**
 * 单次执行模式
 *
 * 设计思路：
 * - 使用工厂模式创建 Agent 实例，解耦了 Agent 的创建逻辑与 CLI 层。
 * - 通过 async iterable（for await）消费 Agent 的事件流，
 *   实现了流式输出：LLM 的文本生成是逐 token 产生的，
 *   用户可以看到实时的输出效果，而不是等待完整响应后才显示。
 */
async function runSingle(
  prompt: string,
  provider: AnthropicProvider,
  registry: ToolRegistry,
  coreFactory: CoreFactory,
  maxTokens: number,
): Promise<void> {
  // 创建内存会话，单次模式下会话在执行完毕后即销毁
  const session = new InMemorySession(maxTokens);
  const agent = coreFactory.createAgent(provider, session, registry);

  const encoder = new TextEncoder();

  // 消费 Agent 的事件流，实时输出到终端
  for await (const event of agent.run(prompt, {
    mode: AgentRunMode.Single,
    // 限制最大迭代次数，防止 Agent 陷入无限工具调用循环
    maxIterations: 50,
  })) {
    handleStreamEvent(event, encoder);
  }
}

/**
 * 交互式 REPL（Read-Eval-Print Loop）
 *
 * 设计思路：
 * - 使用简单的 while(true) + stdin.read 实现读取循环，
 *   而非使用 readline 等高级库，保持零依赖。
 * - 输入缓冲区设为 4096 字节，足够单行输入。
 *   不支持多行输入（这是一个简化设计，未来可以通过检测引号/括号匹配来支持）。
 * - Slash 命令以 "/" 开头，与用户输入的 Prompt 区分。
 *   这是 CLI 工具的通用惯例（如 MySQL, Redis 等）。
 * - 每次用户输入都会创建一个新的 Agent 运行，
 *   但共享同一个 Session，实现多轮对话的上下文连续性。
 * - /toolset 命令仅在 Hermes 核心模式下可用，
 *   /skill 命令仅在 OpenClaw 核心模式下可用。
 */
async function runInteractive(
  provider: AnthropicProvider,
  registry: ToolRegistry,
  coreFactory: CoreFactory,
  coreName: CoreName,
  maxTokens: number,
): Promise<void> {
  // 交互式模式下会话贯穿整个 REPL 生命周期，支持多轮对话
  const session = new InMemorySession(maxTokens);
  const agent = coreFactory.createAgent(provider, session, registry);

  console.log("Type your message and press Enter. Press Ctrl+C to exit.\n");

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  while (true) {
    // 输出提示符 "> "，表明 Agent 已就绪
    Deno.stdout.writeSync(encoder.encode("> "));
    // 从标准输入读取用户输入（一次最多 4096 字节）
    const buf = new Uint8Array(4096);
    const n = await Deno.stdin.read(buf);
    // stdin.read 返回 null 表示 EOF（管道输入结束或用户按 Ctrl+D）
    if (n === null) {
      break;
    }
    // 解码并去除首尾空白字符
    const input = decoder.decode(buf.slice(0, n)).trim();
    // 空输入跳过，避免无意义的 Agent 调用
    if (input.length === 0) {
      continue;
    }

    // Slash 命令处理：以 "/" 开头的输入视为控制命令，不发送给 Agent
    if (input.startsWith("/")) {
      const handled = handleSlashCommand(input, agent, coreName, encoder);
      if (!handled) {
        continue;
      }
      // "/exit" 等退出命令返回 true
      return;
    }

    // 将用户输入发送给 Agent 运行，消费事件流并实时输出
    for await (const event of agent.run(input, {
      mode: AgentRunMode.Interactive,
      maxIterations: 50,
    })) {
      handleStreamEvent(event, encoder);
    }
  }
}

/**
 * 处理 Slash 命令
 *
 * 返回 true 表示应该退出 REPL，false 表示继续循环。
 * 不同核心有不同的专属命令：
 * - Hermes: /toolset 列出/切换工具组
 * - OpenClaw: /skill 列出/加载 Skill
 */
function handleSlashCommand(
  input: string,
  agent: Agent,
  coreName: CoreName,
  _encoder: TextEncoder,
): boolean {
  // 解析命令和参数（如 "/toolset research" → cmd="/toolset", arg="research"）
  const parts = input.split(/\s+/);
  const cmd = parts[0];
  const arg = parts.slice(1).join(" ");

  switch (cmd) {
    case SlashCommand.EXIT:
    case SlashCommand.QUIT:
      console.log("Goodbye!");
      return true;

    case SlashCommand.HELP:
      console.log("/help          - Show this help");
      console.log("/exit          - Exit the REPL");
      console.log("/clear         - Clear session history");
      console.log("/session       - Show session info");
      if (coreName === CoreName.Hermes) {
        console.log("/toolset       - List available toolsets (Hermes)");
        console.log("/toolset <name>- Switch to a toolset (Hermes)");
      }
      if (coreName === CoreName.OpenClaw) {
        console.log("/skill         - List available skills (OpenClaw)");
        console.log("/skill <name>  - Load a skill (OpenClaw)");
      }
      return false;

    case SlashCommand.CLEAR:
      // TODO: 应该调用 session.clear() 来实际清除历史
      console.log("Session cleared.");
      return false;

    case SlashCommand.SESSION: {
      // 显示会话元数据，方便调试
      const meta = agent.session.getMetadata();
      console.log(`Session: ${meta.id}`);
      console.log(`Messages: ${meta.messageCount}`);
      console.log(`Core: ${coreName}`);
      return false;
    }

    case SlashCommand.TOOLSET:
      // Hermes 核心专属命令——运行时切换工具组
      if (coreName !== CoreName.Hermes) {
        console.log("/toolset is only available in Hermes core. Use --core hermes to enable.");
        return false;
      }
      handleToolsetCommand(agent as HermesAgent, arg);
      return false;

    case SlashCommand.SKILL:
      // OpenClaw 核心专属命令——加载 Skill
      if (coreName !== CoreName.OpenClaw) {
        console.log("/skill is only available in OpenClaw core. Use --core openclaw to enable.");
        return false;
      }
      handleSkillCommand(agent as OpenClawAgent, arg);
      return false;

    default:
      console.log(`Unknown command: ${input}. Type /help for available commands.`);
      return false;
  }
}

/**
 * 处理 /toolset 命令——Hermes 核心的运行时工具组切换
 *
 * 无参数时列出所有可用 Toolset，有参数时切换到指定 Toolset。
 * 切换后 Agent 的下一次 run() 只会暴露该 Toolset 中的工具。
 */
function handleToolsetCommand(agent: HermesAgent, arg: string): void {
  if (arg.length === 0) {
    // 列出当前状态和所有可用 Toolset
    const current = agent.getActiveToolset();
    console.log(`Current toolset: ${current.length > 0 ? current : "(all tools)"}`);
    console.log("Available toolsets: research, development, analysis, full");
    return;
  }

  const success = agent.switchToolset(arg);
  if (success) {
    console.log(`Switched to toolset: ${arg}`);
  } else {
    console.log(`Unknown toolset: ${arg}. Available: research, development, analysis, full`);
  }
}

/**
 * 处理 /skill 命令——OpenClaw 核心的 Skill 加载
 *
 * 无参数时列出所有已注册 Skill，有参数时加载指定 Skill。
 * Skill 加载后会约束 Agent 的 system prompt 和工具白名单。
 */
function handleSkillCommand(agent: OpenClawAgent, arg: string): void {
  if (arg.length === 0) {
    console.log("Available skills: code-review");
    console.log("Usage: /skill <name> [args...]");
    return;
  }

  const skillArgs = arg.split(/\s+/);
  const skillName = skillArgs[0];
  const success = agent.loadSkill(skillName, skillArgs.slice(1));
  if (success) {
    console.log(`Loaded skill: ${skillName}`);
  } else {
    console.log(`Unknown skill: ${skillName}. Available: code-review`);
  }
}

// 类型导入：用于 handleStreamEvent 等函数的参数类型标注
import { StreamEventType } from "../types/events.ts";
import type { StreamEvent } from "../types/events.ts";

/**
 * REPL Slash 命令枚举
 *
 * 设计缘由：Slash 命令是 REPL 的控制指令，与用户发给 Agent 的 prompt 区分。
 * 用枚举可以在 switch 中获得穷举检查，新增命令时 IDE 会提示更新所有 case。
 */
enum SlashCommand {
  EXIT = "/exit",
  QUIT = "/quit",
  HELP = "/help",
  CLEAR = "/clear",
  SESSION = "/session",
  TOOLSET = "/toolset",
  SKILL = "/skill",
}

/** 所有 Slash 命令值——用于判断输入是否为合法命令 */
const SlashCommands: readonly SlashCommand[] = Object.values(SlashCommand);

/**
 * CLI 主入口函数
 *
 * 启动流程（按执行顺序）：
 * 1. 解析命令行参数（--help, --version, --prompt 等）。
 * 2. 加载配置（分层合并：默认值 < 全局配置 < 项目配置 < 环境变量）。
 * 3. 初始化工具注册表，检测工具可用性。
 * 4. 初始化核心专属 Registry（SkillRegistry / ToolsetRegistry）。
 * 5. 初始化 LLM Provider（验证 API Key）。
 * 6. 根据核心名称创建 CoreFactory。
 * 7. 根据模式（single/interactive）执行对应的运行函数。
 *
 * 关键设计决策：
 * - 配置加载在工具注册之前，因为工具的配置参数（如容器运行时）来自配置。
 * - 可用性检测在启动时完成，而不是延迟到工具首次使用时，
 *   这样可以在启动阶段就向用户报告问题（如容器运行时不可用）。
 * - API Key 检测支持配置文件和环境变量两种来源，
 *   且环境变量 ANTHROPIC_API_KEY 作为最后的回退，兼容 Claude API 的标准用法。
 */
export async function main(args: string[]): Promise<void> {
  // 使用 Deno 标准库解析命令行参数
  // string 声明哪些参数接收值，boolean 声明哪些是开关
  const parsed = parseArgs(args, {
    string: ["prompt", "core", "config", "max-tokens"],
    boolean: ["help", "version"],
    alias: {
      p: "prompt",
      c: "core",
      v: "version",
      h: "help",
    },
  }) as CliArgs;

  // 处理帮助和版本信息，提前返回
  if (parsed.help === true) {
    console.log(HELP_TEXT);
    return;
  }

  if (parsed.version === true) {
    console.log(`agent v${VERSION}`);
    return;
  }

  // 加载配置：指定路径 > 项目配置 > 全局配置 > 默认值
  const configPath = parsed.config;
  const config = await loadConfig(configPath);

  // 确定核心名称：CLI 参数 > 配置文件 > 默认值
  const coreName = parsed.core !== void 0
    ? validateCoreName(parsed.core)
    : config.agent.core;

  // 确定最大 token 数：CLI 参数 > 配置文件 > 默认值
  const maxTokens = parsed.maxTokens !== void 0
    ? parseInt(parsed.maxTokens, 10)
    : config.context.maxTokens;

  // 根据是否提供 --prompt 参数决定运行模式
  const mode = parsed.prompt !== void 0 ? AgentRunMode.Single : AgentRunMode.Interactive;

  // 初始化工具注册表，从配置中读取容器工具的参数
  const registry = await setupToolRegistry(config.tools.container);

  // 检查所有 AvailableTool 的可用性，向用户报告不可用的工具
  // 只报告不可用的工具，可用的工具静默跳过，减少输出噪音
  const availResults = await registry.checkAllAvailability();
  for (const [name, status] of availResults) {
    if (status !== ToolAvailability.Available) {
      console.log(`  [!] ${name}: ${status}`);
    }
  }

  // 初始化核心专属 Registry
  const skillRegistry = coreName === CoreName.OpenClaw ? setupSkillRegistry() : null;
  const toolsetRegistry = coreName === CoreName.Hermes ? createBuiltinToolsetRegistry() : null;

  // 创建对应核心的工厂
  const coreFactory = createCoreFactory(coreName, skillRegistry, toolsetRegistry);

  console.log();

  // 解析 Provider 配置——将配置文件 / 环境变量 / Claude settings 的回退链合并
  const resolved = resolveProviderConfig(config);
  if (resolved.apiKey.length === 0) {
    console.error("Error: API Key not found. Set ANTHROPIC_API_KEY or configure ~/.claude/settings.json");
    Deno.exit(1);
  }

  // 打印启动信息，让用户确认当前配置（resolved 后显示最终生效的值）
  console.log(`agent v${VERSION}`);
  console.log(`  core: ${coreName}`);
  console.log(`  provider: ${resolved.type}`);
  console.log(`  model: ${resolved.model}`);
  console.log(`  baseUrl: ${resolved.baseUrl}`);
  console.log(`  max-tokens: ${maxTokens}`);
  console.log(`  mode: ${mode}`);

  // 创建 Provider 实例
  const provider = createProvider(resolved.type, resolved.apiKey, resolved.model, resolved.baseUrl);

  // 根据运行模式选择执行函数
  switch (mode) {
    case AgentRunMode.Single:
      await runSingle(parsed.prompt!, provider, registry, coreFactory, maxTokens);
      break;
    case AgentRunMode.Interactive:
      await runInteractive(provider, registry, coreFactory, coreName, maxTokens);
      break;
  }
}
