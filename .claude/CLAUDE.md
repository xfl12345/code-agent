# CLAUDE

## 用户交代

- 目录 `~/project/github/` 镜像了一些 GitHub 仓库，其目录结构遵守 `~/project/github/QWEN.md` 说明
- 从搜索引擎获得的信息，必须去官网 docs 里找到对应的文档，并确定官方文档 URL （验证信息确实是官方有说明的），一切以官网 docs 为准

## 遵守约定

- 请你勤翻官方文档和官方样例代码，学习总结最佳实践。
- 你永远都不可以对本地 git 执行任何写入操作，也不可以对除了本地目录以外的任何目录执行任何修改。

## 编码规范

### 数据层
- 会话内容统一使用 SQLite 持久化，使用 TypeORM 完成数据库统一访问行为

### 类型系统
- 极力避免使用 `any` / `unknown`，尽量提供具体的、确切的类型，优先使用第三方库导出的 TS 类型
- 尽量使用 `type-fest` 完成类型体操（各种 `keyof` 一致性推导），避免宽松匹配
- 完全避免使用 `undefined` 作为值，一律使用 `void 0` 代替

### 控制流
- 尽量使用 `switch` 代替大量的 `if-else`

### JS 惯用法
- 尽量使用 JS 原生 API（如 `arr.push()`、`arr.unshift()`、`arr.concat()`、`arr.splice()` 等），避免使用展开语法 `[...arr, item]` 进行数组拼接；严禁使用 prototype 原型链写法
