# LLM Provider SDK 选型

## 方案 A

1. 直接使用 `fetch` 调用各 LLM 厂商的 HTTP API（Anthropic Messages API、OpenAI Chat Completions API 等）
2. 使用官方 SDK（`npm:@anthropic-ai/sdk`、`npm:openai`）
3. 使用 Vercel AI SDK（`npm:ai`）统一抽象层

## 方案 A 思考及结论

- 思考
  - 选项 1
    - 优势：零依赖，完全可控
    - 劣势：需要自行处理请求/响应格式、流式 SSE 解析、错误重试
    - 评价：可控性最高但工作量巨大——每个 Provider 都要自己实现 SSE 解析、重试、类型。
  - 选项 2
    - 优势：SDK 已内置流式解析、重试、类型定义
    - 劣势：额外依赖，但类型完备、维护跟进 API 变更
    - 评价：官方 SDK 提供精确的 TypeScript 类型（符合编码规范"极力避免 any/unknown"），流式解析和错误处理成熟，且 Deno 2 对 npm 包兼容良好。
  - 选项 3
    - 优势：一套 API 调多家 Provider，内置流式、tool calling
    - 劣势：引入框架依赖，抽象可能限制灵活性
    - 评价：抽象层过重，且 Vercel AI SDK 对 Deno 兼容性不明。
- 选定：选项 2，先实现 Anthropic Provider（因为配置默认模型是 claude-sonnet），后续扩展 OpenAI 等。
