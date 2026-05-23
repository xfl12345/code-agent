/**
 * MCP Client 单元测试——传输层和工具适配器
 *
 * 测试策略：
 * - MCP 类型定义：接口字段完整性
 * - McpToolAdapter：info() 格式转换、execute() 错误处理
 * - McpClient：配置解析、连接状态管理
 * - JSON-RPC 消息格式
 * - 使用 mock 传输层避免真实子进程启动
 */
import { assertEquals, assertNotEquals } from "@std/assert";
import type { McpRequest, McpResponse, McpTransport, McpToolDefinition } from "../src/mcp/client.ts";
import { McpToolAdapter, McpClient, McpTransportType } from "../src/mcp/client.ts";
import type { ToolInfo } from "../src/core/tool.ts";

// —— Mock 传输层——用于测试不启动真实子进程 ——

/** Mock 传输层——记录请求并返回预设响应 */
class MockTransport implements McpTransport {
  private responses: Map<string, McpResponse> = new Map();
  private sentRequests: McpRequest[] = [];
  private closed: boolean = false;

  /** 预设方法对应的响应 */
  setResponse(method: string, response: McpResponse): void {
    this.responses.set(method, response);
  }

  /** 获取已发送的请求列表 */
  getSentRequests(): McpRequest[] {
    return this.sentRequests;
  }

  /** 是否已关闭 */
  get isClosed(): boolean {
    return this.closed;
  }

  async send(request: McpRequest): Promise<McpResponse> {
    this.sentRequests.push(request);
    const response = this.responses.get(request.method);
    if (response !== void 0) {
      return response;
    }
    // 默认返回空成功响应
    return { jsonrpc: "2.0", id: request.id, result: {} };
  }

  close(): void {
    this.closed = true;
  }
}

// —— JSON-RPC 格式测试 ——

Deno.test("McpRequest: JSON-RPC 格式正确", () => {
  const request: McpRequest = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
  };
  assertEquals(request.jsonrpc, "2.0");
  assertEquals(request.id, 1);
  assertEquals(request.method, "tools/list");
});

Deno.test("McpResponse: 成功响应格式", () => {
  const response: McpResponse = {
    jsonrpc: "2.0",
    id: 1,
    result: { tools: [] },
  };
  assertEquals(response.jsonrpc, "2.0");
  assertEquals(response.error, void 0);
  assertEquals(response.result !== void 0, true);
});

Deno.test("McpResponse: 错误响应格式", () => {
  const response: McpResponse = {
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32600, message: "Invalid Request" },
  };
  assertEquals(response.error !== void 0, true);
  assertEquals(response.error!.code, -32600);
  assertEquals(response.error!.message, "Invalid Request");
});

// —— McpToolAdapter 测试 ——

Deno.test("McpToolAdapter: info() 转换 MCP 工具定义为 ToolInfo", () => {
  const toolDef: McpToolDefinition = {
    name: "query_database",
    description: "Query a database",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "SQL query" },
      },
      required: ["sql"],
    },
  };

  const transport = new MockTransport();
  const adapter = new McpToolAdapter(toolDef, transport);

  const info: ToolInfo = adapter.info();
  assertEquals(info.name, "query_database");
  assertEquals(info.description, "Query a database");
  assertEquals(info.parameters.type, "object");
  assertEquals(info.parameters.required, ["sql"]);
});

Deno.test("McpToolAdapter: execute() 通过 MCP 协议调用工具", async () => {
  const toolDef: McpToolDefinition = {
    name: "echo",
    description: "Echo input",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
      },
    },
  };

  const transport = new MockTransport();
  // 预设 tools/call 的响应
  transport.setResponse("tools/call", {
    jsonrpc: "2.0",
    id: 1,
    result: {
      content: [{ type: "text", text: "hello world" }],
    },
  });

  const adapter = new McpToolAdapter(toolDef, transport);
  const result = await adapter.execute({
    callId: "test-call-1",
    toolName: "echo",
    arguments: JSON.stringify({ text: "hello world" }),
  });

  assertEquals(result.callId, "test-call-1");
  assertEquals(result.isError, false);
  assertEquals(result.content, "hello world");
});

Deno.test("McpToolAdapter: execute() 处理 MCP 错误响应", async () => {
  const toolDef: McpToolDefinition = {
    name: "fail_tool",
    description: "Always fails",
    inputSchema: { type: "object", properties: {} },
  };

  const transport = new MockTransport();
  transport.setResponse("tools/call", {
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32603, message: "Internal error" },
  });

  const adapter = new McpToolAdapter(toolDef, transport);
  const result = await adapter.execute({
    callId: "test-call-2",
    toolName: "fail_tool",
    arguments: JSON.stringify({}),
  });

  assertEquals(result.isError, true);
  assertEquals(result.content.includes("MCP error"), true);
});

Deno.test("McpToolAdapter: execute() 处理无效 JSON 参数", async () => {
  const toolDef: McpToolDefinition = {
    name: "test_tool",
    description: "Test",
    inputSchema: { type: "object", properties: {} },
  };

  const transport = new MockTransport();
  const adapter = new McpToolAdapter(toolDef, transport);

  const result = await adapter.execute({
    callId: "test-call-3",
    toolName: "test_tool",
    arguments: "invalid json{{{",
  });

  assertEquals(result.isError, true);
  assertEquals(result.content.includes("Invalid JSON"), true);
});

// —— MockTransport 测试 ——

Deno.test("MockTransport: 记录请求并返回预设响应", async () => {
  const transport = new MockTransport();
  transport.setResponse("test/method", {
    jsonrpc: "2.0",
    id: 42,
    result: { data: "test" },
  });

  const response = await transport.send({
    jsonrpc: "2.0",
    id: 42,
    method: "test/method",
  });

  assertEquals(response.result, { data: "test" });
  assertEquals(transport.getSentRequests().length, 1);
  assertEquals(transport.getSentRequests()[0].method, "test/method");
});

Deno.test("MockTransport: close 设置关闭状态", () => {
  const transport = new MockTransport();
  assertEquals(transport.isClosed, false);
  transport.close();
  assertEquals(transport.isClosed, true);
});

// —— McpClient 配置测试 ——

Deno.test("McpClient: 初始状态为未连接", () => {
  const client = new McpClient({
    name: "test-server",
    transport: McpTransportType.STDIO,
    command: "echo",
    args: [],
  });
  assertEquals(client.isConnected, false);
});

Deno.test("McpClient: getServerInfo 初始为 null", () => {
  const client = new McpClient({
    name: "test-server",
    transport: McpTransportType.STDIO,
    command: "echo",
  });
  assertEquals(client.getServerInfo(), null);
});

Deno.test("McpClient: getDiscoveredTools 初始为空", () => {
  const client = new McpClient({
    name: "test-server",
    transport: McpTransportType.STDIO,
    command: "echo",
  });
  assertEquals(client.getDiscoveredTools().length, 0);
});

// —— 动态值测试 ——

Deno.test("McpToolAdapter: 随机工具名和描述", () => {
  const name = `test-tool-${Math.random().toString(36).slice(2, 8)}`;
  const desc = `Description ${Math.random().toString(36).slice(2, 8)}`;

  const transport = new MockTransport();
  const adapter = new McpToolAdapter({
    name,
    description: desc,
    inputSchema: { type: "object", properties: {} },
  }, transport);

  assertEquals(adapter.info().name, name);
  assertEquals(adapter.info().description, desc);
});

Deno.test("McpToolAdapter: 多个参数工具", () => {
  const paramCount = Math.floor(Math.random() * 5) + 1;
  const properties: Record<string, unknown> = {};
  for (let i = 0; i < paramCount; i++) {
    properties[`param_${i}`] = { type: "string", description: `Param ${i}` };
  }

  const transport = new MockTransport();
  const adapter = new McpToolAdapter({
    name: "multi_param",
    description: "Multi param tool",
    inputSchema: { type: "object", properties },
  }, transport);

  const info = adapter.info();
  assertEquals(Object.keys(info.parameters.properties).length, paramCount);
});
