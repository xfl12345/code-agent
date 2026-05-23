# Provider 降级策略

## 方案 A

1. Provider 返回错误直接向上层报告，Agent Loop 在遇到不可恢复错误时终止

## 方案 A 思考及结论

- 思考
  - 选项 1
    - 优势：零额外复杂度
    - 劣势：RateLimit（429）和 ServerError（500/503）是暂时性的，直接终止会浪费已收集的上下文
    - 评价：偶发的 429 错误不应该终止整个会话
- 结论：方案 A 不够。需要区分哪些错误值得重试、哪些不值得。

## 方案 B

1. 错误分类：RateLimit / ServerError / AuthError / ContextTooLong / Unknown
2. 差异化重试：RateLimit 和 ServerError 自动重试（最多 3 次），其余直接报告

## 方案 B 思考及结论

- 思考
  - 选项 1
    - 优势：每种错误有明确的处理策略
    - 劣势：错误分类基于关键词匹配
    - 评价：关键词匹配在 Provider 层面是唯一可行的方式，且覆盖了常见的错误模式
  - 选项 2
    - 优势：暂时性错误自动恢复，不可恢复错误立即报告
    - 劣势：重试计数需要额外维护
    - 评价：参考 Hermes 的 error_classifier.py + failover 机制
- 选定：方案 B。
