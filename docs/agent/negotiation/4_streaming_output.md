# 流式输出架构

## 方案 A

1. Agent.run() 返回 `AsyncGenerator<StreamEvent>`，调用方用 `for await` 消费
2. 基于事件发射器（EventEmitter / pubsub），订阅者监听事件类型

## 方案 A 思考及结论

- 思考
  - 选项 1
    - 优势：Deno 原生支持；TypeScript 有完整的泛型类型支持；调用方用 `for await` 消费，模式简单清晰
    - 劣势：单消费者模型，不支持多订阅者
    - 评价：当前阶段 CLI 是唯一消费者，AsyncGenerator 足够
  - 选项 2
    - 优势：支持多订阅者，事件驱动架构更灵活
    - 劣势：增加复杂度，需要管理订阅/取消订阅的生命周期
    - 评价：过度设计，当前不需要
- 选定：选项 1。
