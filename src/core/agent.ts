/**
 * Agent 接口与 CoreFactory——Agent 循环的核心抽象
 *
 * 设计缘由：Agent 是"一次完整的对话循环"的载体：
 * 用户输入 → LLM 推理 → 工具调用 → 观察结果 → 回到 LLM → 输出回答
 *
 * CoreFactory 是三套核心（OpenCode/OpenClaw/Hermes）的切换入口。
 * 通过组合注入（而非继承）实现差异化——每套核心本质上是
 * Agent 的行为参数 + 特有特性模块的组合（参见 Negotiation.md 3.2）。
 */
import type { Provider } from "./provider.ts";
import type { Session } from "./session.ts";
import type { Tool } from "./tool.ts";
import type { StreamEvent } from "../types/events.ts";
import type { ToolRegistry } from "../tools/registry.ts";

/** Agent 运行模式 */
export enum AgentRunMode {
  Interactive = "interactive",   // 多轮交互式 REPL
  Single = "single",             // 单次执行后退出
}

/** Agent 运行选项——控制每次 run() 的行为 */
export interface AgentRunOptions {
  /** 运行模式 */
  readonly mode: AgentRunMode;
  /** 最大迭代次数（防止无限 tool call 循环） */
  readonly maxIterations: number;
  /** 系统提示词覆盖——为空时使用默认 */
  readonly systemPrompt?: string;
  /** 工具白名单（为空则使用所有已注册且可用的工具） */
  readonly toolWhitelist?: readonly string[];
}

/** Agent 核心接口——一次完整的 Agent 交互 */
export interface Agent {
  /** 关联的 Provider */
  readonly provider: Provider;

  /** 关联的会话 */
  readonly session: Session;

  /** 已注册的工具列表 */
  readonly tools: readonly Tool[];

  /**
   * 运行 Agent 主循环
   * 返回 AsyncGenerator<StreamEvent>——调用方用 for await 实时消费
   */
  run(
    prompt: string,
    options: AgentRunOptions,
  ): AsyncGenerator<StreamEvent>;

  /** 中断当前运行（Ctrl+C 时调用） */
  abort(): void;
}

/** 核心类型标识——三套实现的名称 */
export enum CoreName {
  OpenCode = "opencode",   // 事件驱动 + 权限系统 + LSP 集成
  OpenClaw = "openclaw",   // 插件生态 + Skill 机制
  Hermes = "hermes",       // 并发工具执行 + Toolset 分组
}

/** 所有核心名称——从 enum 派生的常量数组 */
export const CoreNames: readonly CoreName[] = Object.values(CoreName);

/**
 * 核心工厂接口——根据名称创建对应的 Agent 实现
 * 每个 CoreFactory 实现代表一种 Agent 行为风格，
 * 通过注入不同的 ToolRegistry 配置实现差异化。
 */
export interface CoreFactory {
  /** 核心名称 */
  readonly name: CoreName;

  /**
   * 创建 Agent 实例
   * 接收 ToolRegistry 而非 Tool[]——因为 Agent Loop 需要
   * registry 的 isToolReadOnly() 来决定并发/串行调度
   */
  createAgent(
    provider: Provider,
    session: Session,
    registry: ToolRegistry,
  ): Agent;
}
