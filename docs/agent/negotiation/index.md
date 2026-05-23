# Multi-Core CLI Agent — 决策备忘录

## 约定

1. 每个决策占一个独立文件，文件名格式 `${seq}_${name}.md`
   - seq：扁平整数，按创建顺序递增
   - name：英文计算机专业名词，空格转下划线
2. 文件内部结构：
   - `#### 方案 A` — 有序列表，每项只描述"是什么"，不含评价
   - `#### 方案 A 思考及结论` — 逐项评价（优势/劣势/评价），最后选定
   - 若方案 A 全部不满意，新增 `#### 方案 B` + `#### 方案 B 思考及结论`
3. 禁止：
   - 选项列表中夹带评价性内容（优劣属于思考及结论）
   - 硬选——如果初始选项都不好，必须推倒设计新方案

## 索引

| # | 决策 | 选定 |
|---|------|------|
| 1 | [LLM Provider SDK 选型](1_llm_provider_sdk.md) | 官方 SDK |
| 2 | [Tool 注册与执行模型](2_tool_registration.md) | 目录组织 + 动态注册 |
| 3 | [Tool Call 循环策略](3_tool_call_loop_strategy.md) | 混合并发（readOnly 并发 + write 串行） |
| 4 | [流式输出架构](4_streaming_output.md) | AsyncGenerator |
| 5 | [TypeORM Entity 设计](5_typeorm_entity.md) | 两个 Entity + JSON 列 |
| 6 | [上下文截断策略](6_context_truncation.md) | 保留最近 N 轮 |
| 7 | [核心切换机制](7_core_switching.md) | CoreFactory 策略模式 |
| 8 | [核心差异化实现策略](8_core_differentiation.md) | 组合注入 |
| 9 | [Skill 加载与执行](9_skill_loading.md) | TypeScript 模块 |
| 10 | [Toolset 定义与切换](10_toolset_definition.md) | 可配置 + 组合继承 |
| 11 | [Markdown 渲染方案](11_markdown_rendering.md) | marked + highlight.js |
| 12 | [并发安全分级](12_concurrency_safety.md) | 四级安全分级（方案 B） |
| 13 | [Provider 降级策略](13_provider_fallback.md) | 错误分类 + 差异化重试（方案 B） |
| 14 | [MCP Client 传输层](14_mcp_transport.md) | stdio |
