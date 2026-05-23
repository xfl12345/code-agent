# TypeORM Entity 设计

## 方案 A

1. 两个 Entity：`SessionEntity` 和 `MessageEntity`；`MessageEntity.parts` 存为 JSON 列
2. 三个 Entity：`SessionEntity`、`MessageEntity`、`MessagePartEntity`；每个 content part 一行

## 方案 A 思考及结论

- 思考
  - 选项 1
    - 优势：表少、JOIN 少、读写快；`Message.parts` 的类型在 TypeScript 侧已严格定义，JSON 列的反序列化直接映射到类型；SQLite 的 JSON1 扩展支持 `json_extract` 等函数，需要时仍可查询 JSON 列内部字段
    - 劣势：无法按 part 类型建立数据库级索引
    - 评价：几乎不会单独查询"所有 thinking 类型的 part"，索引需求不成立
  - 选项 2
    - 优势：每个 part 可独立索引查询
    - 劣势：过度正规化，JOIN 开销大；part 是消息的子结构，不应该独立存在
    - 评价：为不存在的查询需求增加复杂度，不值得
- 选定：选项 1。
