/**
 * 工具注册表——管理所有工具的注册、查询、执行和可用性检查
 *
 * 设计缘由：Agent 需要一个中心化的工具管理器：
 * - 注册/注销：支持动态添加工具（Phase 4 MCP 扩展需要）
 * - 可用性检查：container 工具需要检测 docker/podman 是否安装
 * - 执行分发：根据 toolName 找到对应工具并执行
 * - 并发调度：通过 isToolReadOnly() 判断工具是否可以并发执行
 *
 * 用 Map 而非 Object 存储是因为 Map 的 key 不限于 string 子集，
 * 且遍历顺序是插入顺序，行为可预测。
 */
import { ToolAvailability, BuiltinToolName } from "../core/tool.ts";
import type { Tool, ToolInfo, ToolCall, ToolResult, AvailableTool } from "../core/tool.ts";

/** 工具注册表 */
export class ToolRegistry {
  /** 已注册的所有工具，key 为工具名 */
  private readonly tools: Map<string, Tool> = new Map();
  /** 带可用性检查的工具子集 */
  private readonly availableTools: Map<string, AvailableTool> = new Map();

  /** 注册一个工具 */
  register(tool: Tool): void {
    const info = tool.info();
    this.tools.set(info.name, tool);
    // 如果工具实现了 AvailableTool 接口，也加入可用性检查集合
    if (this.isAvailableTool(tool)) {
      this.availableTools.set(info.name, tool);
    }
  }

  /** 批量注册 */
  registerAll(tools: readonly Tool[]): void {
    for (const tool of tools) {
      this.register(tool);
    }
  }

  /** 注销工具（MCP 扩展卸载时使用） */
  unregister(name: string): boolean {
    this.availableTools.delete(name);
    return this.tools.delete(name);
  }

  /** 根据名称获取工具实例 */
  get(name: string): Tool | null {
    return this.tools.get(name) ?? null;
  }

  /** 获取所有已注册工具的 info（用于发给 LLM 的 tool 列表） */
  listToolInfos(): ToolInfo[] {
    const infos: ToolInfo[] = [];
    for (const tool of this.tools.values()) {
      infos.push(tool.info());
    }
    return infos;
  }

  /** 获取白名单内的工具 info */
  listToolInfosByWhitelist(whitelist: readonly string[]): ToolInfo[] {
    if (whitelist.length === 0) {
      return this.listToolInfos();
    }
    const infos: ToolInfo[] = [];
    for (const name of whitelist) {
      const tool = this.tools.get(name);
      if (tool !== void 0) {
        infos.push(tool.info());
      }
    }
    return infos;
  }

  /**
   * 检查所有 AvailableTool 的可用性（并发执行）
   * 在启动时调用一次，结果缓存在各工具实例中
   */
  async checkAllAvailability(): Promise<Map<string, ToolAvailability>> {
    const results: Map<string, ToolAvailability> = new Map();
    const entries = Array.from(this.availableTools.entries());
    // 并发检查所有工具的可用性——启动时一次性完成
    const checks = entries.map(([name, tool]) =>
      tool.checkAvailability().then((status) => {
        results.set(name, status);
        return [name, status] as const;
      })
    );
    await Promise.all(checks);
    return results;
  }

  /**
   * 按可用性过滤，返回可用的工具 info
   * 不可用的工具（如没有 docker 的 container）不会发给 LLM
   */
  getAvailableToolInfos(whitelist?: readonly string[]): ToolInfo[] {
    const candidates = whitelist !== void 0 && whitelist.length > 0
      ? whitelist
      : Array.from(this.tools.keys());

    const infos: ToolInfo[] = [];
    for (const name of candidates) {
      const tool = this.tools.get(name);
      if (tool === void 0) {
        continue;
      }
      // 如果是 AvailableTool，检查其可用性状态
      const availTool = this.availableTools.get(name);
      if (availTool !== void 0 && availTool.availability !== "available") {
        continue;
      }
      infos.push(tool.info());
    }
    return infos;
  }

  /**
   * 执行工具调用
   * 找不到工具时返回错误结果而非抛异常——Agent Loop 需要继续运行
   */
  async execute(call: ToolCall): Promise<ToolResult> {
    const tool = this.tools.get(call.toolName);
    if (tool === void 0) {
      return {
        callId: call.callId,
        content: `Unknown tool: ${call.toolName}`,
        isError: true,
      };
    }
    return tool.execute(call);
  }

  /**
   * 判断工具是否只读——用于 Agent Loop 的并发调度决策
   * readOnly 工具可以并发执行，写操作工具必须串行
   */
  isToolReadOnly(name: string): boolean {
    const tool = this.tools.get(name);
    if (tool === void 0) {
      return false;
    }
    const info = tool.info();
    // 读操作类工具标记为 readOnly
    switch (info.name) {
      case BuiltinToolName.READ:
      case BuiltinToolName.GLOB:
      case BuiltinToolName.GREP:
        return true;
      default:
        return false;
    }
  }

  /** 类型守卫：判断工具是否实现了 AvailableTool 接口 */
  private isAvailableTool(tool: Tool): tool is AvailableTool {
    return "checkAvailability" in tool && "availability" in tool;
  }
}
