/**
 * Tool 接口——所有内置/扩展工具的统一抽象
 *
 * 设计缘由：Agent 的能力来自工具。从最简单的文件读取到复杂的容器执行，
 * 都需要统一的注册、查询、执行接口。ToolInfo 的 JSON Schema 格式
 * 直接兼容 LLM 的 function calling 协议，不需要额外转换。
 *
 * AvailableTool 扩展了基础 Tool，增加可用性检查（如 container 工具
 * 需要检测 docker/podman 是否安装）。工具在启动时检查一次，不可用的
 * 工具会被过滤掉，不会发给 LLM。
 *
 * ToolAvailability 和 LiteralParameterType 用 enum 定义，
 * 方便运行时遍历和 switch 穷举。
 */

/**
 * 内置工具名称——所有硬编码注册的工具统一在此枚举
 *
 * 设计缘由：工具名在多处被 switch 匹配（readOnly 判断、路径提取、并发安全分级），
 * 用枚举可以在编译期发现拼写错误，且新增工具时 IDE 会提示更新所有 switch。
 */
export enum BuiltinToolName {
  BASH = "bash",
  READ = "read",
  WRITE = "write",
  EDIT = "edit",
  GLOB = "glob",
  GREP = "grep",
  CONTAINER = "container",
}

/** 所有内置工具名——从 enum 派生的常量数组 */
export const BuiltinToolNames: readonly BuiltinToolName[] = Object.values(BuiltinToolName);

/** 工具参数类型——限定为 JSON Schema 支持的基本类型 */
export enum LiteralParameterType {
  String = "string",
  Number = "number",
  Boolean = "boolean",
  Array = "array",
  Object = "object",
}

/** 所有合法的参数类型——从 enum 派生 */
export const LiteralParameterTypes: readonly LiteralParameterType[] = Object.values(LiteralParameterType);

/** 工具参数定义——描述单个参数的类型和含义 */
export interface ToolParameter {
  readonly type: LiteralParameterType;
  readonly description?: string;
  /** 可选的枚举约束 */
  readonly enum?: readonly string[];
}

/**
 * 工具 Schema 定义
 * 兼容 LLM function calling 的 JSON Schema 格式，
 * 所以 properties 的 key 是参数名，value 是参数定义。
 */
export interface ToolInfo {
  readonly name: string;
  readonly description: string;
  readonly parameters: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, ToolParameter>>;
    readonly required?: readonly string[];
  };
}

/** 工具调用请求——LLM 返回的工具调用信息 */
export interface ToolCall {
  readonly callId: string;
  readonly toolName: string;
  /** JSON 字符串格式的参数 */
  readonly arguments: string;
}

/** 工具执行结果 */
export interface ToolResult {
  readonly callId: string;
  readonly content: string;
  readonly isError: boolean;
}

/** 工具接口——所有内置/扩展工具的统一抽象 */
export interface Tool {
  /** 返回工具的 JSON Schema 元信息，用于注册到 LLM 的 tool 列表 */
  info(): ToolInfo;

  /** 执行工具调用 */
  execute(call: ToolCall): Promise<ToolResult>;
}

/** 工具可用性状态 */
export enum ToolAvailability {
  Available = "available",       // 工具可用
  Unavailable = "unavailable",   // 工具不可用（如未安装 docker）
  Checking = "checking",         // 正在检查中
}

/** 所有可用性状态值 */
export const ToolAvailabilities: readonly ToolAvailability[] = Object.values(ToolAvailability);

/**
 * 带索引的工具调用——并发执行时需要保持原始顺序
 *
 * Agent Loop 将 ToolCallContent 数组分组为并发/串行队列，
 * 执行完毕后按 index 写回结果数组，保持与原始调用一致的顺序。
 */
export interface IndexedToolCall {
  readonly index: number;
  readonly call: ToolCall;
}

/**
 * 带可用性检查的工具接口
 * 某些工具依赖外部环境（如 docker/podman），启动时需要检测。
 * 不可用的工具不会发给 LLM，避免 LLM 调用后执行失败。
 */
export interface AvailableTool extends Tool {
  /** 异步检查工具当前是否可用（如检测 docker 是否安装） */
  checkAvailability(): Promise<ToolAvailability>;
  /** 当前可用性状态 */
  readonly availability: ToolAvailability;
}
