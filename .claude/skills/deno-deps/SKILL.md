---
name: deno-deps
description: Deno 2 依赖管理规范。本项目中凡是涉及添加/移除/管理 Deno 依赖、修改 deno.json imports 字段、处理 JSR/npm 包引入、配置锁文件与 vendoring 的场景，都必须遵循此 skill 的指引。当用户提到 deno add、deno install、deno remove、依赖管理、imports、deno.json、JSR、npm 包引入时触发。
---

# Deno 依赖管理

Deno 原生 ESM，没有 CommonJS `require`，没有 `node_modules`（除非使用 npm 包且开启 `nodeModulesDir`）。

## 添加依赖

始终使用 `deno add` 命令，它会自动将依赖写入 `deno.json` 的 `"imports"` 字段。

```bash
# JSR 包（Deno 官方注册表，推荐首选）
deno add jsr:@std/path
deno add jsr:@std/fs

# npm 包（Node 生态兼容）
deno add npm:typeorm
deno add npm:type-fest
```

代码中使用裸标识符引用：

```ts
import { join } from "@std/path";
import { DataSource } from "typeorm";
```

不要在代码中写 `jsr:` 或 `npm:` 前缀——这些前缀只出现在 `deno.json` 的 imports 字段中。

## 移除依赖

```bash
deno remove @luca/cases
```

## 依赖来源优先级

1. **JSR** — Deno 官方注册表，原生 TypeScript 支持，推荐首选
2. **npm** — Node 生态兼容，用于没有 JSR 替代品的场景（如 typeorm、better-sqlite3）
3. **HTTPS URL** — 仅用于单文件/小项目，本项目不使用

## deno.json imports 字段规则

在 `deno.json` 的 `"imports"` 中集中管理所有外部依赖：

```jsonc
{
  "imports": {
    "@std/path": "jsr:@std/path@^1.0.6",
    "typeorm": "npm:typeorm@^0.3.0",
    "type-fest": "npm:type-fest@^4.0.0"
  }
}
```

**不要**创建单独的 `import_map.json` 文件。`deno.json` 内建的 `"imports"` 字段已自动处理子路径映射，无需手动添加尾部 `/` 条目。

## 版本范围

- `@scope/pkg@1.2.3` — 精确版本
- `@scope/pkg@^1.2.3` — 兼容范围（推荐，`deno add` 默认使用此格式）
- `@scope/pkg@~1.2.3` — 近似版本

## 锁文件

项目存在 `deno.json` 时 Deno 自动维护 `deno.lock`。CI 场景使用冻结模式：

```bash
deno install --frozen --entrypoint main.ts
deno run --cached-only main.ts
```

## 离线构建

```jsonc
{
  "vendor": true
}
```

设置后 Deno 自动将依赖缓存到 `vendor/` 目录，支持 `--cached-only` 纯离线运行。

## 本地模块导入

本地模块导入**必须带完整文件扩展名**（`.ts`）：

```ts
// 错误
import { add } from "./calc";

// 正确
import { add } from "./calc.ts";
```

## 本项目已使用的依赖

参阅 `docs/deno-dependencies.md` 获取完整列表和详细说明。

## 官方文档

- 模块与依赖：https://docs.deno.com/runtime/fundamentals/modules/
- 配置文件：https://docs.deno.com/runtime/fundamentals/configuration/
