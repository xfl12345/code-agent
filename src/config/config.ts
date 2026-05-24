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
 * apiKey 为空时会尝试从 ANTHROPIC_API_KEY 环境变量读取，
 * 这是为了避免在配置文件中明文存储密钥的安全风险。
 */
export interface ProviderConfig {
  /** API Key（优先从环境变量读取） */
  apiKey: string;
  /** 模型 ID，如 "claude-sonnet-4-20250514" */
  model: string;
  /** 自定义 endpoint，用于代理或私有部署场景 */
  baseUrl?: string;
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
    apiKey: "",
    model: "claude-sonnet-4-20250514",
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

  // 读取 API Key 环境变量
  const apiKey = Deno.env.get(ENV_KEYS.apiKey);
  if (apiKey !== void 0 && apiKey !== "") {
    // 懒初始化 provider 子对象，避免创建不必要的空结构
    if (overrides.provider === void 0) {
      overrides.provider = { apiKey: "", model: "" };
    }
    overrides.provider.apiKey = apiKey;
  }

  // 读取模型名称环境变量
  const model = Deno.env.get(ENV_KEYS.model);
  if (model !== void 0 && model !== "") {
    if (overrides.provider === void 0) {
      overrides.provider = { apiKey: "", model: "" };
    }
    overrides.provider.model = model;
  }

  // 读取自定义 API endpoint 环境变量
  const baseUrl = Deno.env.get(ENV_KEYS.providerBaseUrl);
  if (baseUrl !== void 0 && baseUrl !== "") {
    if (overrides.provider === void 0) {
      overrides.provider = { apiKey: "", model: "" };
    }
    overrides.provider.baseUrl = baseUrl;
  }

  // 读取核心选择环境变量
  const core = Deno.env.get(ENV_KEYS.core);
  if (core !== void 0 && core !== "") {
    if (overrides.agent === void 0) {
      // 需要提供完整的默认值，因为 mergeConfig 是浅合并
      overrides.agent = { core: CoreName.OpenCode, maxIterations: 50, systemPrompt: "", toolWhitelist: [] };
    }
    overrides.agent.core = core as CoreName;
  }

  // 读取最大 token 数环境变量，需要额外的数值验证
  const maxTokens = Deno.env.get(ENV_KEYS.maxTokens);
  if (maxTokens !== void 0 && maxTokens !== "") {
    const parsed = parseInt(maxTokens, 10);
    // 验证解析结果：必须是有效的正整数，避免无效输入导致配置错误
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
