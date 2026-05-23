# Toolset 定义与切换

## 方案 A

1. Toolset 是预定义的工具名字符串数组；硬编码三组：research / development / analysis
2. Toolset 是可配置的对象（name + description + toolNames[]）；支持用户自定义（通过配置文件）；支持组合继承（includes）；运行时通过 /toolset 命令切换

## 方案 A 思考及结论

- 思考
  - 选项 1
    - 优势：实现最简单
    - 劣势：不可扩展——用户可能需要 "database" 或 "frontend" 工具集；修改需要改代码
    - 评价：硬编码不适合真实使用场景
  - 选项 2
    - 优势：可配置更灵活；组合继承模式让 Toolset 复用成为可能；slash 命令切换符合 HermesAgent 的交互设计
    - 劣势：需要 ToolsetRegistry 管理注册和解析
    - 评价：灵活性带来的收益远大于额外复杂度
- 选定：选项 2。
