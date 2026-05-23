/**
 * Skill 接口定义——OpenClaw 风格的能力单元
 *
 * 设计缘由（参见 Negotiation.md Phase 3.1）：
 * Skill 是 OpenClaw 的核心扩展机制。一个 Skill 是一个预打包的"能力单元"，
 * 包含元信息、动态提示词生成和专属工具列表。
 *
 * 与 Tool 的区别：
 * - Tool 是原子操作（读文件、执行命令），Skill 是高层能力（"分析代码库"、
 *   "编写单元测试"），一个 Skill 可能调用多个 Tool。
 * - Skill 的 buildPrompt() 可以根据运行时参数动态调整 Agent 行为，
 *   而 Tool 的 description 是静态的。
 * - Skill 的 tools() 返回该能力所需的工具白名单，
 *   Agent 加载 Skill 后只暴露相关工具，减少 LLM 的决策空间。
 */
import type { ToolInfo } from "../core/tool.ts";

/** Skill 元信息 */
export interface SkillInfo {
  /** Skill 唯一标识（如 "code-review"、"write-tests"） */
  readonly name: string;
  /** 简短描述——用于 Skill 列表展示和 LLM 选择 */
  readonly description: string;
  /** Skill 版本 */
  readonly version: string;
  /** 所需工具列表——Agent 加载此 Skill 时只暴露这些工具 */
  readonly requiredTools: readonly string[];
}

/** Skill 运行时参数——从用户输入或配置解析 */
export interface SkillContext {
  /** 用户传入的参数（如 Skill 名称后的参数） */
  readonly args: readonly string[];
  /** 当前工作目录 */
  readonly cwd: string;
  /** 关联的会话 ID */
  readonly sessionId: string;
}

/** Skill 接口——所有 Skill 实现的统一抽象 */
export interface Skill {
  /** 返回 Skill 元信息 */
  info(): SkillInfo;

  /**
   * 动态生成提示词——根据运行时上下文调整 Agent 行为
   * 返回的文本会被注入到 system prompt 中
   */
  buildPrompt(context: SkillContext): string;

  /**
   * 返回此 Skill 需要的工具白名单
   * 为空则使用所有已注册工具
   */
  tools(): readonly string[];
}

/**
 * Skill 注册表——管理所有已加载的 Skill
 *
 * 设计缘由：与 ToolRegistry 分离，因为 Skill 是更高层的抽象。
 * 一个 Agent 实例可以加载多个 Skill，每个 Skill 约束可用的工具子集。
 * Skill 加载是可选的——不加载任何 Skill 时 Agent 行为与 OpenCode 核心一致。
 */
export class SkillRegistry {
  private readonly skills: Map<string, Skill> = new Map();

  /** 注册 Skill */
  register(skill: Skill): void {
    const info = skill.info();
    this.skills.set(info.name, skill);
  }

  /** 获取 Skill */
  get(name: string): Skill | null {
    return this.skills.get(name) ?? null;
  }

  /** 列出所有已注册 Skill 的 info */
  listSkillInfos(): SkillInfo[] {
    const infos: SkillInfo[] = [];
    for (const skill of this.skills.values()) {
      infos.push(skill.info());
    }
    return infos;
  }

  /** 注销 Skill */
  unregister(name: string): boolean {
    return this.skills.delete(name);
  }
}
