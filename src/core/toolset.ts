/**
 * Toolset 系统——Hermes 风格的工具分组与运行时切换
 *
 * 设计缘由（参见 Negotiation.md 3.2）：
 * Hermes 核心的差异化在于 Toolset 分组机制：
 * - 预定义的工具集：research（只读探索）、development（读写开发）、
 *   analysis（分析审计）等，每组约束可用工具范围
 * - 组合继承：Toolset 可以 include 其他 Toolset，实现工具集的复用
 * - 运行时切换：通过 /toolset 命令实时切换工具组，
 *   改变 Agent 在当前对话中可用的工具集合
 *
 * 与 OpenClaw Skill 的区别：
 * - Skill 是"能力单元"，包含动态提示词和工具白名单，是 LLM 行为约束
 * - Toolset 是"工具分组"，纯粹约束可用工具集合，不修改 system prompt
 * - Skill 由 LLM 自动选择，Toolset 由用户显式切换
 *
 * 参考实现：Hermes Agent 的 toolsets.py
 * - 支持组合（includes）和工具集继承
 * - 支持启用/禁用过滤
 * - 运行时动态切换
 */
import type { ToolInfo } from "./tool.ts";

/** Toolset 元信息 */
export interface ToolsetInfo {
  /** Toolset 唯一标识（如 "research"、"development"） */
  readonly name: string;
  /** 简短描述——用于 /toolset 列表展示 */
  readonly description: string;
}

/** Toolset 定义——可组合的工具分组 */
export interface ToolsetDefinition {
  /** Toolset 唯一标识 */
  readonly name: string;
  /** 简短描述 */
  readonly description: string;
  /** 直接包含的工具名称列表 */
  readonly tools: readonly string[];
  /**
   * 引用其他 Toolset 的名称列表——解析时会递归展开
   * 例如：debugging includes ["web", "file"] 表示 debugging 拥有
   * web + file 的所有工具 + 自己的 tools
   */
  readonly includes: readonly string[];
}

/**
 * Toolset 注册表——管理所有已定义的工具分组
 *
 * 设计缘由：与 ToolRegistry 分离，因为 Toolset 是更高层的抽象。
 * Toolset 只管理工具名称的分组关系，不管理工具实例本身。
 * Agent 通过 Toolset 获取工具白名单，再通过 ToolRegistry 获取实际工具。
 *
 * 组合解析需要检测循环引用（A includes B, B includes A），
 * 避免无限递归——使用 visited 集合追踪已访问的节点。
 */
export class ToolsetRegistry {
  private readonly toolsets: Map<string, ToolsetDefinition> = new Map();

  /** 注册一个 Toolset */
  register(def: ToolsetDefinition): void {
    this.toolsets.set(def.name, def);
  }

  /** 获取 Toolset 定义 */
  get(name: string): ToolsetDefinition | null {
    return this.toolsets.get(name) ?? null;
  }

  /** 列出所有已注册 Toolset 的元信息 */
  listToolsetInfos(): ToolsetInfo[] {
    const infos: ToolsetInfo[] = [];
    for (const def of this.toolsets.values()) {
      infos.push({ name: def.name, description: def.description });
    }
    return infos;
  }

  /** 注销 Toolset */
  unregister(name: string): boolean {
    return this.toolsets.delete(name);
  }

  /**
   * 解析 Toolset——递归展开 includes，返回扁平化的工具名列表
   *
   * 递归展开策略：
   * 1. 收集当前 Toolset 的 tools
   * 2. 递归解析 includes 引用的 Toolset
   * 3. 用 Set 去重——同一个工具可能被多个 Toolset 引用
   * 4. 检测循环引用——通过 visited 集合追踪已访问节点
   *
   * 返回 null 表示 Toolset 不存在或检测到循环引用
   */
  resolve(name: string): string[] | null {
    const resolved = this.resolveRecursive(name, new Set<string>());
    return resolved;
  }

  /**
   * 递归解析实现——visited 集合检测循环引用
   *
   * 如果检测到循环（A → B → A），返回 null 并输出警告。
   * 生产环境中循环引用是配置错误，应当修复 Toolset 定义。
   */
  private resolveRecursive(name: string, visited: Set<string>): string[] | null {
    // 循环引用检测：如果 name 已在访问路径上，说明存在环
    if (visited.has(name)) {
      console.warn(`Toolset cycle detected: ${Array.from(visited).join(" → ")} → ${name}`);
      return null;
    }

    const def = this.toolsets.get(name);
    if (def === void 0) {
      return null;
    }

    visited.add(name);

    // 从当前 Toolset 的直接工具开始
    const toolNames: Set<string> = new Set(def.tools);

    // 递归展开 includes
    for (const includeName of def.includes) {
      const included = this.resolveRecursive(includeName, visited);
      if (included === null) {
        // 子 Toolset 不存在或循环引用——跳过，继续解析其他
        continue;
      }
      for (const tool of included) {
        toolNames.add(tool);
      }
    }

    return Array.from(toolNames);
  }
}

// —— 内置 Toolset 定义 ——

/** 内置工具集：research——只读探索 */
export const TOOLSET_RESEARCH: ToolsetDefinition = {
  name: "research",
  description: "只读探索工具集——文件查看和搜索，不修改文件系统",
  tools: ["read", "glob", "grep", "bash"],
  includes: [],
};

/** 内置工具集：development——读写开发 */
export const TOOLSET_DEVELOPMENT: ToolsetDefinition = {
  name: "development",
  description: "开发工具集——文件读写、编辑、命令执行，包含完整开发能力",
  tools: ["bash", "read", "write", "edit", "glob", "grep"],
  includes: [],
};

/** 内置工具集：analysis——分析审计 */
export const TOOLSET_ANALYSIS: ToolsetDefinition = {
  name: "analysis",
  description: "分析审计工具集——代码阅读、搜索和命令执行，适用于代码审查和安全审计",
  tools: ["read", "glob", "grep", "bash"],
  includes: [],
};

/** 内置工具集：full——全部工具 */
export const TOOLSET_FULL: ToolsetDefinition = {
  name: "full",
  description: "全部工具——包含所有已注册工具（含容器工具）",
  tools: ["bash", "read", "write", "edit", "glob", "grep", "container"],
  includes: [],
};

/** 所有内置 Toolset 定义 */
export const BUILTIN_TOOLSETS: readonly ToolsetDefinition[] = [
  TOOLSET_RESEARCH,
  TOOLSET_DEVELOPMENT,
  TOOLSET_ANALYSIS,
  TOOLSET_FULL,
];

/**
 * 创建包含所有内置 Toolset 的 ToolsetRegistry
 * CLI 启动时调用，也可以用于自定义 Toolset 注册
 */
export function createBuiltinToolsetRegistry(): ToolsetRegistry {
  const registry = new ToolsetRegistry();
  for (const def of BUILTIN_TOOLSETS) {
    registry.register(def);
  }
  return registry;
}
