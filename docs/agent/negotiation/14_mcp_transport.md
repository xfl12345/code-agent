# MCP Client 传输层

## 方案 A

1. 仅 stdio 传输——MCP Server 作为子进程运行，通过 stdin/stdout 通信
2. stdio + SSE 双传输——stdio 用于本地 Server，SSE 用于远程 Server

## 方案 A 思考及结论

- 思考
  - 选项 1
    - 优势：stdio 是 MCP 最常用的传输方式；用 Deno.Command 启动子进程，无需额外依赖；Server 生命周期与 Client 绑定
    - 劣势：无法连接远程 MCP Server
    - 评价：先实现 stdio 覆盖 90% 的使用场景
  - 选项 2
    - 优势：同时支持本地和远程 Server
    - 劣势：SSE 传输需要 HTTP 客户端、重连逻辑、事件解析，实现复杂度显著增加
    - 评价：当前阶段 YAGNI——先做 stdio，后续有需求再加 SSE
- 选定：选项 1（stdio），SSE 传输层留作后续扩展。
