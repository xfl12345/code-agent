/**
 * MCP（Model Context Protocol）客户端——连接外部 MCP Server
 *
 * 设计缘由（参见 ProjectProgress.md Phase 4.3）：
 * MCP 是 Anthropic 提出的工具协议标准，允许外部服务暴露工具给 AI Agent。
 * 实现 MCP Client 后，Agent 可以：
 * - 连接到任意 MCP Server（如数据库、API 网关、IDE 等）
 * - 自动发现 Server 提供的工具
 * - 将这些工具注册到 ToolRegistry，Agent Loop 自动使用
 *
 * MCP 协议基于 JSON-RPC 2.0，通信方式支持：
 * - stdio：子进程通信（最常见）
 * - SSE：HTTP Server-Sent Events（远程服务）
 *
 * 当前实现先定义接口和 stdio 传输层，
 * SSE 传输层和完整的 tool/capability 发现留作后续迭代。
 *
 * 参考：https://spec.modelcontextprotocol.io/specification/basic/
 */
import type { Tool, ToolInfo, ToolCall, ToolResult } from "../core/tool.ts";
import { ToolAvailability } from "../core/tool.ts";
import type { ToolRegistry } from "../tools/registry.ts";

/**
 * MCP 传输方式枚举
 *
 * 设计缘由：MCP 协议支持多种传输方式，当前实现 stdio，
 * 后续可能扩展 SSE（HTTP Server-Sent Events）。
 * 用枚举在 createTransport() 的 switch 中获得穷举检查。
 */
export enum McpTransportType {
  STDIO = "stdio",
  SSE = "sse",
}

/** 所有传输方式值——从 enum 派生 */
export const McpTransportTypes: readonly McpTransportType[] = Object.values(McpTransportType);

/** MCP 传输层接口 */
export interface McpTransport {
  /** 发送 JSON-RPC 请求并等待响应 */
  send(request: McpRequest): Promise<McpResponse>;
  /** 关闭连接 */
  close(): void;
}

/** JSON-RPC 2.0 请求 */
export interface McpRequest {
  readonly jsonrpc: "2.0";
  readonly id: number;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

/** JSON-RPC 2.0 响应 */
export interface McpResponse {
  readonly jsonrpc: "2.0";
  readonly id: number;
  readonly result?: unknown;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
  };
}

/** MCP Server 配置 */
export interface McpServerConfig {
  /** Server 名称（用于日志和调试） */
  readonly name: string;
  /** 传输方式 */
  readonly transport: McpTransportType;
  /** stdio 传输：启动子进程的命令 */
  readonly command?: string;
  /** stdio 传输：命令参数 */
  readonly args?: readonly string[];
  /** sse 传输：Server URL */
  readonly url?: string;
}

/** MCP 工具定义——Server 返回的工具格式 */
export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, unknown>>;
    readonly required?: readonly string[];
  };
}

/** MCP 工具调用结果——tools/call 返回的 result 字段 */
interface McpToolCallResult {
  readonly content: Array<{ readonly type: string; readonly text?: string }>;
}

/** MCP 工具列表结果——tools/list 返回的 result 字段 */
interface McpToolsListResult {
  readonly tools: McpToolDefinition[];
}

/** MCP 工具能力声明 */
interface McpToolsCapability {
  readonly listChanged?: boolean;
}

/** MCP 资源能力声明 */
interface McpResourcesCapability {
  readonly subscribe?: boolean;
  readonly listChanged?: boolean;
}

/** MCP 提示词能力声明 */
interface McpPromptsCapability {
  readonly listChanged?: boolean;
}

/** MCP Server 信息 */
interface McpServerInfo {
  readonly name: string;
  readonly version: string;
}

/** MCP 初始化响应 */
export interface McpInitializeResult {
  readonly protocolVersion: string;
  readonly capabilities: {
    readonly tools?: McpToolsCapability;
    readonly resources?: McpResourcesCapability;
    readonly prompts?: McpPromptsCapability;
  };
  readonly serverInfo: McpServerInfo;
}

/**
 * stdio 传输层——通过子进程 stdin/stdout 与 MCP Server 通信
 *
 * 设计缘由：stdio 是 MCP 最常用的传输方式，
 * Server 作为子进程运行，Client 通过 stdin 发请求、stdout 收响应。
 * 使用 Deno.Command 启动子进程，无需额外依赖。
 */
export class StdioTransport implements McpTransport {
  private process: Deno.ChildProcess | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private nextId: number = 1;
  /** 待处理的请求映射——id → resolve 函数 */
  private pending: Map<number, { resolve: (response: McpResponse) => void }> = new Map();
  private readLoopRunning: boolean = false;

  constructor(
    private readonly command: string,
    private readonly args: readonly string[],
  ) {}

  /** 启动子进程 */
  async connect(): Promise<void> {
    const cmd = new Deno.Command(this.command, {
      args: [...this.args],
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    });

    this.process = cmd.spawn();
    this.writer = this.process.stdin.getWriter();
    this.reader = this.process.stdout.getReader();

    // 启动读取循环——从 stdout 读取 JSON-RPC 响应
    this.startReadLoop();
  }

  /** 发送 JSON-RPC 请求 */
  async send(request: McpRequest): Promise<McpResponse> {
    if (this.writer === null) {
      throw new Error("Transport not connected");
    }

    const json = JSON.stringify(request) + "\n";
    const encoded = new TextEncoder().encode(json);
    await this.writer.write(encoded);

    // 等待响应
    return new Promise<McpResponse>((resolve) => {
      this.pending.set(request.id, { resolve });
    });
  }

  /** 关闭连接 */
  close(): void {
    if (this.writer !== null) {
      this.writer.close();
      this.writer = null;
    }
    if (this.reader !== null) {
      this.reader.cancel();
      this.reader = null;
    }
    if (this.process !== null) {
      this.process.kill();
      this.process = null;
    }
    this.readLoopRunning = false;
  }

  /** 后台读取循环——从 stdout 逐行读取 JSON-RPC 响应 */
  private async startReadLoop(): Promise<void> {
    if (this.reader === null || this.readLoopRunning) {
      return;
    }
    this.readLoopRunning = true;

    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (this.readLoopRunning && this.reader !== null) {
        const { value, done } = await this.reader.read();
        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });

        // 逐行解析 JSON-RPC 响应
        const lines = buffer.split("\n");
        // 最后一个元素可能是不完整的行，保留在 buffer 中
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.length === 0) {
            continue;
          }
          try {
            const response = JSON.parse(trimmed) as McpResponse;
            const pending = this.pending.get(response.id);
            if (pending !== void 0) {
              this.pending.delete(response.id);
              pending.resolve(response);
            }
          } catch {
            // 忽略无法解析的行——可能是 Server 的日志输出
          }
        }
      }
    } catch {
      // 读取循环异常退出（子进程关闭等）
    }
  }

  /** 生成下一个请求 ID */
  getNextId(): number {
    return this.nextId++;
  }
}

/**
 * MCP 工具适配器——将 MCP Server 的工具包装为 Tool 接口
 *
 * 设计缘由：ToolRegistry 只接受 Tool 接口的实现。
 * MCP Server 提供的工具定义格式与 ToolInfo 不同，
 * 需要一个适配器来转换格式并代理执行。
 */
export class McpToolAdapter implements Tool {
  readonly availability = ToolAvailability.Available;

  constructor(
    private readonly toolDef: McpToolDefinition,
    private readonly transport: McpTransport,
  ) {}

  info(): ToolInfo {
    return {
      name: this.toolDef.name,
      description: this.toolDef.description,
      parameters: {
        type: "object",
        properties: this.toolDef.inputSchema.properties as Record<string, import("../core/tool.ts").ToolParameter>,
        required: this.toolDef.inputSchema.required,
      },
    };
  }

  async execute(call: ToolCall): Promise<ToolResult> {
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(call.arguments);
    } catch {
      return {
        callId: call.callId,
        content: `Invalid JSON arguments: ${call.arguments}`,
        isError: true,
      };
    }

    // 通过 MCP 协议调用工具
    const request: McpRequest = {
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: {
        name: this.toolDef.name,
        arguments: args,
      },
    };

    try {
      const response = await this.transport.send(request);
      if (response.error !== void 0) {
        return {
          callId: call.callId,
          content: `MCP error: ${response.error.message}`,
          isError: true,
        };
      }

      // MCP 工具调用结果的 content 是一组 content blocks
      const result = response.result as McpToolCallResult;
      const textParts: string[] = [];
      if (result.content !== void 0) {
        for (const block of result.content) {
          if (block.type === "text" && block.text !== void 0) {
            textParts.push(block.text);
          }
        }
      }

      return {
        callId: call.callId,
        content: textParts.join("\n"),
        isError: false,
      };
    } catch (err) {
      return {
        callId: call.callId,
        content: `MCP transport error: ${err instanceof Error ? err.message : String(err)}`,
        isError: true,
      };
    }
  }
}

/**
 * MCP 客户端——管理 MCP Server 连接和工具发现
 *
 * 使用方式：
 * 1. 创建客户端：`const client = new McpClient(config)`
 * 2. 连接 Server：`await client.connect()`
 * 3. 发现工具：`await client.discoverTools()`
 * 4. 注册到 ToolRegistry：`client.registerTools(registry)`
 * 5. 使用完毕关闭：`client.close()`
 */
export class McpClient {
  private transport: McpTransport | null = null;
  private discoveredTools: McpToolAdapter[] = [];
  private serverInfo: McpInitializeResult | null = null;
  private connected: boolean = false;

  constructor(private readonly config: McpServerConfig) {}

  /** 是否已连接 */
  get isConnected(): boolean {
    return this.connected;
  }

  /** 获取 Server 信息 */
  getServerInfo(): McpInitializeResult | null {
    return this.serverInfo;
  }

  /** 获取已发现的工具列表 */
  getDiscoveredTools(): ToolInfo[] {
    return this.discoveredTools.map((adapter) => adapter.info());
  }

  /**
   * 连接到 MCP Server
   *
   * 流程：
   * 1. 根据配置创建传输层
   * 2. 发送 initialize 请求，交换能力信息
   * 3. 发送 initialized 通知，完成握手
   */
  async connect(): Promise<void> {
    this.transport = this.createTransport();
    await this.transport.send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: {
          name: "multi-core-agent",
          version: "0.1.0",
        },
      },
    });

    this.connected = true;
  }

  /**
   * 发现 MCP Server 提供的工具
   *
   * 调用 tools/list 方法获取 Server 的工具列表，
   * 为每个工具创建 McpToolAdapter。
   */
  async discoverTools(): Promise<ToolInfo[]> {
    if (this.transport === null) {
      return [];
    }

    const response = await this.transport.send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });

    if (response.error !== void 0) {
      console.error(`MCP tools/list error for ${this.config.name}: ${response.error.message}`);
      return [];
    }

    const result = response.result as McpToolsListResult;
    if (result.tools === void 0) {
      return [];
    }

    this.discoveredTools = result.tools.map((def) => new McpToolAdapter(def, this.transport!));
    return this.getDiscoveredTools();
  }

  /**
   * 将发现的工具注册到 ToolRegistry
   *
   * 注册后 Agent Loop 就可以像使用内置工具一样使用 MCP 工具。
   */
  registerTools(registry: ToolRegistry): void {
    for (const adapter of this.discoveredTools) {
      registry.register(adapter);
    }
  }

  /** 关闭连接 */
  close(): void {
    if (this.transport !== null) {
      this.transport.close();
      this.transport = null;
    }
    this.connected = false;
  }

  /** 根据配置创建传输层 */
  private createTransport(): McpTransport {
    switch (this.config.transport) {
      case McpTransportType.STDIO:
        return new StdioTransport(
          this.config.command ?? "",
          this.config.args !== void 0 ? [...this.config.args] : [],
        );
      default:
        throw new Error(`Unsupported transport: ${this.config.transport}`);
    }
  }
}
