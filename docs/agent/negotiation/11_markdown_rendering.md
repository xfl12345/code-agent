# Markdown 渲染方案

## 方案 A

1. 使用 `npm:marked` + `npm:highlight.js` 组合
2. 使用 `npm:ink` + `npm:ink-markdown`（React for CLI）

## 方案 A 思考及结论

- 思考
  - 选项 1
    - 优势：经典组合，轻量——终端 Markdown 渲染的核心需求是代码块语法高亮和基本格式
    - 劣势：依赖两个 npm 包
    - 评价：两个包都是最轻量的选择，依赖代价可接受
  - 选项 2
    - 优势：组件化渲染，支持复杂交互
    - 劣势：引入 React 依赖，过重；ink 在 Deno 中兼容性不明确
    - 评价：React for CLI 对终端渲染来说是杀鸡用牛刀
- 选定：选项 1。
