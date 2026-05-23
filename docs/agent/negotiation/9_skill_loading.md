# Skill 加载与执行

## 方案 A

1. Skill 是纯 JSON 文件（name + description + promptTemplate + toolList），Agent 启动时读取 Skill 目录
2. Skill 是 TypeScript 模块，导出 `SkillDefinition` 接口；包含 info()（元信息）、buildPrompt()（动态生成提示词）、tools()（Skill 专属工具）

## 方案 A 思考及结论

- 思考
  - 选项 1
    - 优势：格式简单，易于编辑和分发
    - 劣势：纯静态，无法处理需要运行时参数的 Skill；不支持自定义逻辑
    - 评价：限制了 Skill 的表达能力
  - 选项 2
    - 优势：TypeScript 模块可以实现任意逻辑；buildPrompt() 可以接收运行时参数生成动态提示词
    - 劣势：需要动态 import（Deno 2 对 ESM 动态 import 支持良好，不是问题）
    - 评价：和 OpenClaw 的插件式 Skill 高度一致，表达力强
- 选定：选项 2。Skill 接口包含 info/buildPrompt/tools 三个方法。
