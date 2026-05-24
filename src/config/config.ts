/**
 * 配置管理模块 —— 提供分层的配置加载与合并机制
 *
 * 设计思路：
 * - 采用"分层覆盖"的配置架构：默认值 < 全局配置 < 项目配置 < 环境变量。
 *   这种设计让配置既可以在全局层面统一管理，又可以在项目层面定制，
 *   环境变量作为最高优先级，方便 CI/CD 和容器化部署时动态注入。
 * - 配置结构使用 TypeScript 接口严格定义，每个配置项都有类型约束和注释说明，
 *   确保在编译期就能发现配置错误，而非运行时。
 * - 使用 JSON 作为配置文件格式（而非 YAML/TOML），因为：
 *   1) JSON 是 Deno 标准库原生支持的格式，无需额外依赖。
 *   2) JSON 的语法更简单，不容易出现缩进错误。
 * - 全局配置放在 `~/.agent/config.json`，项目配置放在 `.agent.json`，
 *   遵循 Unix 工具的惯例（点号前缀表示项目级配置）。
 * - mergeConfig 使用展开运算符实现浅合并，而非深度递归合并。
 *   这是因为配置结构只有两层，浅合并已经足够，且更容易理解和调试。
 */
import { join } from "@std/path";
import { exists } from "@std/fs/exists";
import { CoreName } from "../core/agent.ts";

/**
 * 截断策略枚举
 *
 * 使用 enum 而非 union type，因为 enum 可以在运行时提供值列表（通过 Object.values），
 * 便于配置校验和自动补全。同时 enum 的序列化/反序列化也更直观。
 *
 * - RecentN: 保留最近 N 条消息，丢弃更早的。实现简单高效，但可能丢失重要上下文。
 * - Summarize: 用 LLM 对旧消息做摘要压缩。更智能但实现复杂，留作 Phase 3 扩展。
 */
export enum TruncationStrategy {
  RecentN = "recent_n",     // 保留最近 N 轮
  Summarize = "summarize",  // 摘要压缩（Phase 3 扩展）
}

/**
 * 所有截断策略值的数组，用于配置校验时检查用户输入是否合法
 * 通过 Object.values(enum) 自动生成，与枚举定义保持同步
 */
export const TruncationStrategies: readonly TruncationStrategy[] = Object.values(TruncationStrategy);

// —— Provider 类型与端点配置 ——

/**
 * LLM Provider 类型枚举
 *
 * 设计缘由：支持多种 LLM 后端，当前只有 Anthropic（兼容协议）。
 * 后续可扩展 OpenAI 等类型。type 字段决定了使用哪个 Provider 实现。
 */
export enum ProviderType {
  ANTHROPIC = "anthropic",
}

/** 所有 Provider 类型值——从 enum 派生 */
export const ProviderTypes: readonly ProviderType[] = Object.values(ProviderType);

/**
 * 各 Provider 的原厂默认配置
 *
 * key 为 ProviderType，value 包含该类型的官方 baseUrl 和推荐默认模型。
 * 用户可通过配置文件或环境变量覆盖这些默认值。
 */
const PROVIDER_DEFAULTS: Record<ProviderType, { baseUrl: string; model: string }> = {
  [ProviderType.ANTHROPIC]: {
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-4-20250514",
  },
};

/**
 * Claude Code 的 settings.json 中 env 字段的关键变量名
 *
 * 设计缘由：自动读取 ~/.claude/settings.json 可以让本工具
 * 与 Claude Code 共享同一套凭证和端点配置，用户无需重复配置。
 */
const CLAUDE_SETTINGS_KEYS = {
  authToken: "ANTHROPIC_AUTH_TOKEN",
  baseUrl: "ANTHROPIC_BASE_URL",
  sonnetModel: "ANTHROPIC_DEFAULT_SONNET_MODEL",
} as const;

/** Claude Code settings.json 的 env 字段结构 */
interface ClaudeSettingsEnv {
  readonly [key: string]: string;
}

/**
 * 上下文配置 —— 控制 Agent 的上下文窗口行为
 *
 * maxTokens 决定了 Agent 可以"看到"多少内容。
 * truncationStrategy 决定了超限后如何处理（保留最近 N 条 vs 摘要压缩）。
 */
export interface ContextConfig {
  /** 最大 token 数，用户可手动设定 */
  maxTokens: number;
  /** 截断策略 */
  truncationStrategy: TruncationStrategy;
}

/**
 * LLM Provider 配置
 *
 * 设计缘由：采用"兼容"设计——预置原厂 URL，但允许用户覆盖。
 * baseUrl 默认值由 PROVIDER_DEFAULTS 按类型提供，用户可通过配置文件
 * 或环境变量指向任何兼容协议的端点（代理、私有部署等）。
 * apiKey 为空时会从多个来源回退查找（环境变量 > Claude settings）。
 */
export interface ProviderConfig {
  /** Provider 类型——决定使用哪个 Provider 实现 */
  type: ProviderType;
  /** API Key（优先从环境变量 / Claude settings 读取） */
  apiKey: string;
  /** 模型 ID（如 "claude-sonnet-4-20250514"） */
  model: string;
  /** API 端点 URL（默认为原厂 URL，可覆盖为兼容端点） */
  baseUrl: string;
}

/**
 * Agent 行为配置
 *
 * core 决定了使用哪种 Agent 核心实现（不同核心有不同的调度策略）。
 * maxIterations 防止 Agent 陷入无限循环（如工具调用死循环）。
 * toolWhitelist 留空表示允许所有工具，可以按需限制以提高安全性。
 */
export interface AgentConfig {
  /** 默认核心名称 */
  core: CoreName;
  /** 最大迭代次数（防止无限循环） */
  maxIterations: number;
  /** 系统提示词（覆盖默认提示词） */
  systemPrompt: string;
  /** 工具白名单（空列表 = 允许所有工具） */
  toolWhitelist: string[];
}

/**
 * 工具配置
 *
 * enabled 列表控制哪些工具被注册到 Agent，未列出的工具不会被加载。
 * 每个工具还可以有独立的配置项（如超时、允许的模式等）。
 */
export interface ToolConfig {
  /** 启用的工具列表 */
  enabled: string[];
  /** bash 工具配置 */
  bash: BashToolConfig;
  /** container 工具配置 */
  container: ContainerToolConfig;
}

/**
 * bash 工具配置
 *
 * allowedPatterns 留空表示允许所有命令，在生产环境中应配置白名单
 * 以限制 Agent 可以执行的命令范围，提高安全性。
 */
export interface BashToolConfig {
  /** 允许执行的命令模式（glob 格式） */
  allowedPatterns: string[];
  /** 超时毫秒 */
  timeout: number;
}

/**
 * 容器工具配置
 *
 * runtime 支持 docker 和 podman 两种容器运行时，ContainerTool 会自动回退。
 * defaultImage 使用 ubuntu:24.04 作为默认镜像，这是 LTS 版本，稳定可靠。
 * timeout 设置为 60 秒，比 bash 工具更长，因为容器启动需要额外时间。
 */
export interface ContainerToolConfig {
  /** 运行时：docker 或 podman */
  runtime: "docker" | "podman";
  /** 默认镜像 */
  defaultImage: string;
  /** 超时毫秒 */
  timeout: number;
}

/** 完整项目配置，组合了所有子配置项 */
export interface AppConfig {
  provider: ProviderConfig;
  agent: AgentConfig;
  context: ContextConfig;
  tools: ToolConfig;
}

/**
 * 默认配置值
 *
 * 所有配置项都有合理的默认值，确保用户零配置即可启动 Agent。
 * - model 默认使用 claude-sonnet-4，平衡了性能和成本。
 * - maxTokens 默认 200000，是 Claude 系列模型的典型上下文窗口大小。
 * - core 默认使用 opencode，这是功能最完整的核心实现。
 * - enabled 列表包含所有内置工具，让开箱即用体验最好。
 */
const DEFAULT_CONFIG: AppConfig = {
  provider: {
    type: ProviderType.ANTHROPIC,
    apiKey: "",
    model: PROVIDER_DEFAULTS[ProviderType.ANTHROPIC].model,
    baseUrl: PROVIDER_DEFAULTS[ProviderType.ANTHROPIC].baseUrl,
  },
  agent: {
    core: CoreName.OpenCode,
    maxIterations: 50,
    systemPrompt: "",
    toolWhitelist: [],
  },
  context: {
    maxTokens: 200000,
    truncationStrategy: TruncationStrategy.RecentN,
  },
  tools: {
    enabled: ["bash", "read", "write", "edit", "glob", "grep", "container"],
    bash: {
      allowedPatterns: [],
      timeout: 30000,
    },
    container: {
      runtime: "docker",
      defaultImage: "ubuntu:24.04",
      timeout: 60000,
    },
  },
};

/**
 * 环境变量键名常量
 *
 * 使用 AGENT_ 前缀避免与其他工具的环境变量冲突。
 * 所有环境变量覆盖都通过这个常量映射，方便统一管理和文档化。
 */
const ENV_KEYS = {
  apiKey: "AGENT_PROVIDER_API_KEY",
  model: "AGENT_MODEL",
  core: "AGENT_CORE",
  maxTokens: "AGENT_MAX_TOKENS",
  providerBaseUrl: "AGENT_PROVIDER_BASE_URL",
  providerType: "AGENT_PROVIDER_TYPE",
} as const;

/**
 * 从环境变量读取配置覆盖值
 *
 * 环境变量是最高优先级的配置源，适合 CI/CD 和容器化部署场景。
 * 每个环境变量只在非空时才应用覆盖，避免空字符串意外覆盖配置文件的值。
 *
 * 实现中使用懒初始化的 Partial<AppConfig>，只在需要时创建子对象，
 * 避免创建不必要的空配置结构。
 */
function readEnvOverrides(): Partial<AppConfig> {
  const overrides: Partial<AppConfig> = {};

  /** 懒初始化 provider 子对象——确保 type/model/baseUrl 有默认值 */
  function ensureProvider(): ProviderConfig {
    if (overrides.provider === void 0) {
      overrides.provider = {
        type: ProviderType.ANTHROPIC,
        apiKey: "",
        model: "",
        baseUrl: "",
      };
    }
    return overrides.provider;
  }

  // 读取 Provider 类型
  const providerType = Deno.env.get(ENV_KEYS.providerType);
  if (providerType !== void 0 && providerType !== "") {
    ensureProvider().type = providerType as ProviderType;
  }

  // 读取 API Key
  const apiKey = Deno.env.get(ENV_KEYS.apiKey);
  if (apiKey !== void 0 && apiKey !== "") {
    ensureProvider().apiKey = apiKey;
  }

  // 读取模型名称
  const model = Deno.env.get(ENV_KEYS.model);
  if (model !== void 0 && model !== "") {
    ensureProvider().model = model;
  }

  // 读取自定义 API endpoint
  const baseUrl = Deno.env.get(ENV_KEYS.providerBaseUrl);
  if (baseUrl !== void 0 && baseUrl !== "") {
    ensureProvider().baseUrl = baseUrl;
  }

  // 读取核心选择
  const core = Deno.env.get(ENV_KEYS.core);
  if (core !== void 0 && core !== "") {
    if (overrides.agent === void 0) {
      overrides.agent = { core: CoreName.OpenCode, maxIterations: 50, systemPrompt: "", toolWhitelist: [] };
    }
    overrides.agent.core = core as CoreName;
  }

  // 读取最大 token 数——需要数值验证
  const maxTokens = Deno.env.get(ENV_KEYS.maxTokens);
  if (maxTokens !== void 0 && maxTokens !== "") {
    const parsed = parseInt(maxTokens, 10);
    if (!isNaN(parsed) && parsed > 0) {
      if (overrides.context === void 0) {
        overrides.context = { maxTokens: 200000, truncationStrategy: TruncationStrategy.RecentN };
      }
      overrides.context.maxTokens = parsed;
    }
  }

  return overrides;
}

/**
 * 合并两个配置对象
 *
 * 使用展开运算符实现"浅层覆盖"：overlay 中非 undefined 的字段会覆盖 base 中的对应字段。
 * 对于嵌套对象（如 provider、agent），也是整体覆盖而非递归合并字段。
 * 这种策略简单可靠，避免了深度合并带来的意外行为（如数组拼接而非覆盖）。
 */
function mergeConfig(base: AppConfig, overlay: Partial<AppConfig>): AppConfig {
  return {
    // 每个子配置独立合并，overlay 中有值则覆盖 base，否则保留 base 的值
    provider: { ...base.provider, ...overlay.provider },
    agent: { ...base.agent, ...overlay.agent },
    context: { ...base.context, ...overlay.context },
    tools: { ...base.tools, ...overlay.tools },
  };
}

/**
 * 获取配置文件的查找路径
 *
 * 全局配置路径：`~/.agent/config.json` —— 适用于所有项目的通用配置。
 * 项目配置路径：`<cwd>/.agent.json` —— 仅适用于当前项目的特定配置。
 *
 * 注意：项目配置使用相对路径（基于 cwd），这意味着同一个项目在不同目录下运行
 * 可能使用不同的配置。这是有意为之的设计：让开发者可以在不同分支或环境中
 * 使用不同的配置文件。
 */
/** 配置文件路径对——全局配置 + 项目配置 */
interface ConfigPaths {
  global: string;
  project: string;
}

function getConfigPaths(): ConfigPaths {
  // 兼容 Unix (HOME) 和 Windows (USERPROFILE) 的家目录环境变量
  const home = Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE") ?? ".";
  return {
    global: join(home, ".agent", "config.json"),
    project: join(Deno.cwd(), ".agent.json"),
  };
}

/**
 * 从 JSON 文件加载配置
 *
 * 文件不存在时返回空对象（而非报错），这是"可选配置"的设计理念：
 * 用户不需要创建配置文件就能使用默认配置。
 * 文件存在但格式错误时会抛出异常（JSON.parse 失败），
 * 这是合理的行为——无效的配置应该被立即发现。
 */
async function loadConfigFile(filePath: string): Promise<Partial<AppConfig>> {
  const fileExists = await exists(filePath);
  if (!fileExists) {
    // 文件不存在不是错误，返回空对象让上层使用默认值
    return {};
  }
  const content = await Deno.readTextFile(filePath);
  return JSON.parse(content) as Partial<AppConfig>;
}

/**
 * 加载完整配置（核心入口）
 *
 * 配置优先级从低到高：默认值 < 全局配置 < 项目配置 < 环境变量
 *
 * 加载流程：
 * 1. 从默认配置开始（DEFAULT_CONFIG）。
 * 2. 读取并合并全局配置文件（~/.agent/config.json）。
 * 3. 读取并合并项目配置文件（.agent.json 或 --config 指定的路径）。
 * 4. 读取并合并环境变量覆盖。
 *
 * 每一步都会覆盖前一步的同名字段，最终得到完整的配置。
 * 这种逐层合并的方式确保了高优先级的配置源始终生效。
 *
 * @param overridePath 通过 --config 参数指定的配置文件路径，
 *                     如果指定则替代默认的项目配置文件路径
 */
export async function loadConfig(
  overridePath?: string,
): Promise<AppConfig> {
  const paths = getConfigPaths();

  // 加载全局配置（适用于所有项目）
  const globalConfig = await loadConfigFile(paths.global);
  // 加载项目配置：优先使用 --config 指定的路径，否则使用默认的项目配置路径
  const projectConfig = overridePath !== void 0
    ? await loadConfigFile(overridePath)
    : await loadConfigFile(paths.project);

  // 读取环境变量覆盖（最高优先级）
  const envOverrides = readEnvOverrides();

  // 按优先级逐层合并：默认值 -> 全局配置 -> 项目配置 -> 环境变量
  let config = mergeConfig(DEFAULT_CONFIG, globalConfig);
  config = mergeConfig(config, projectConfig);
  config = mergeConfig(config, envOverrides);

  return config;
}

export { DEFAULT_CONFIG, ENV_KEYS };

// —— Claude settings 兼容读取 ——

/**
 * 从 ~/.claude/settings.json 读取 Claude Code 的配置
 *
 * 设计缘由：本工具应能自动读取 Claude Code 已有的凭证和端点配置，
 * 让已安装 Claude Code 的用户零配置即可启动。settings.json 的 env 字段
 * 包含了 API Key、端点 URL、模型名等关键信息。
 *
 * 读取失败时静默返回 null（文件不存在、格式错误等均不报错），
 * 因为 Claude settings 是可选的配置来源。
 */
function readClaudeSettings(): ClaudeSettingsEnv | null {
  const home = Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE");
  if (home === void 0) {
    return null;
  }
  try {
    const content = Deno.readTextFileSync(join(home, ".claude", "settings.json"));
    const parsed = JSON.parse(content) as { env?: ClaudeSettingsEnv };
    return parsed.env ?? null;
  } catch {
    // 文件不存在或解析失败——静默跳过
    return null;
  }
}

/**
 * 解析 Provider 配置——将多层回退链合并为最终的可用配置
 *
 * 回退优先级（从高到低）：
 * 1. 项目配置文件 (.agent.json) 中的显式值
 * 2. AGENT_* 环境变量
 * 3. ~/.claude/settings.json 的 env 字段（Claude Code 兼容）
 * 4. ANTHROPIC_API_KEY 传统环境变量
 * 5. PROVIDER_DEFAULTS 原厂默认值
 *
 * 设计缘由：将回退逻辑集中在 config 层处理，
 * 而不是散落在 main.ts 里做 if-else 判断。
 */
export interface ResolvedProviderConfig {
  readonly type: ProviderType;
  readonly apiKey: string;
  readonly model: string;
  readonly baseUrl: string;
}

export function resolveProviderConfig(config: AppConfig): ResolvedProviderConfig {
  const type = config.provider.type;
  const defaults = PROVIDER_DEFAULTS[type];

  // 读取 Claude Code settings 作为额外的回退来源
  const claudeEnv = readClaudeSettings();

  // API Key 回退链：配置文件 > AGENT env > Claude settings > ANTHROPIC_API_KEY
  const apiKey = config.provider.apiKey
    || Deno.env.get(ENV_KEYS.apiKey)
    || (claudeEnv !== null ? claudeEnv[CLAUDE_SETTINGS_KEYS.authToken] : void 0)
    || Deno.env.get("ANTHROPIC_API_KEY")
    || "";

  // Base URL 回退链：配置文件 > AGENT env > Claude settings > 原厂默认
  // 注意：DEFAULT_CONFIG 的 baseUrl 就是原厂默认值，
  // 所以如果值仍等于原厂默认，说明用户没有显式覆盖，此时应让 Claude settings 生效
  const isBaseUrlFromDefault = config.provider.baseUrl === defaults.baseUrl;
  const baseUrl = (!isBaseUrlFromDefault ? config.provider.baseUrl : "")
    || Deno.env.get(ENV_KEYS.providerBaseUrl)
    || (claudeEnv !== null ? claudeEnv[CLAUDE_SETTINGS_KEYS.baseUrl] : void 0)
    || config.provider.baseUrl;

  // Model 回退链：配置文件 > AGENT env > Claude settings > 原厂默认
  // 同理：如果值仍等于原厂默认，让 Claude settings 的模型名生效
  const isModelFromDefault = config.provider.model === defaults.model;
  const model = (!isModelFromDefault ? config.provider.model : "")
    || Deno.env.get(ENV_KEYS.model)
    || (claudeEnv !== null ? claudeEnv[CLAUDE_SETTINGS_KEYS.sonnetModel] : void 0)
    || config.provider.model;

  return { type, apiKey, model, baseUrl };
}
