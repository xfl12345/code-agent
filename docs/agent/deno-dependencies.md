# Deno 依赖管理指南

> 官方文档：https://docs.deno.com/runtime/fundamentals/modules/

## 核心理念

Deno 原生 ESM，**没有** CommonJS (`require`)、**没有** `node_modules`（除非使用 npm 包且开启 `nodeModulesDir`）。所有导入都是标准的 `import/export` 语法。

本地模块导入**必须带完整文件扩展名**：

```ts
// 错误
import { add } from "./calc";

// 正确
import { add } from "./calc.ts";
```

## 三种依赖来源

### 1. JSR（推荐首选）

JSR (JavaScript Registry) 是 Deno 官方包注册表，原生支持 TypeScript。

```ts
// 直接在代码中引用（不推荐，版本分散难管理）
import { camelCase } from "jsr:@luca/cases@1.0.0";
```

### 2. npm（Node 生态兼容）

```ts
import express from "npm:express@4";
import { z } from "npm:zod@^3.23";
```

Deno 2.8+ 中 `npm:` 前缀可省略（通过 `deno add` 时自动处理）。

### 3. HTTPS URL（小项目/单文件场景）

```ts
import { Application } from "https://deno.land/x/oak/mod.ts";
```

**不推荐**在大型项目中使用——版本分散、无完整性校验、`deno add` 不支持。

## deno.json 中的 imports 字段（Import Map）

这是**推荐做法**：在 `deno.json` 的 `"imports"` 中集中声明所有外部依赖，代码中用裸标识符引用。

```jsonc
// deno.json
{
  "imports": {
    // JSR 包
    "@std/path": "jsr:@std/path@^1.0.6",
    "@std/assert": "jsr:@std/assert@^1.0.0",

    // npm 包
    "typeorm": "npm:typeorm@^0.3.0",
    "better-sqlite3": "npm:better-sqlite3@^11.0.0",
    "type-fest": "npm:type-fest@^4.0.0",

    // HTTPS（可选，不推荐）
    "oak": "https://deno.land/x/oak/mod.ts"
  }
}
```

代码中即可使用裸标识符：

```ts
import { join } from "@std/path";
import { DataSource } from "typeorm";
import { Simplify } from "type-fest";
```

### 重要区别：`imports` vs `importMap`

| 方式 | 文件 | 是否需要尾部 `/` 条目 |
|------|------|----------------------|
| `deno.json` 的 `"imports"` 字段 | deno.json | **不需要**（Deno 自动扩展） |
| 外部 import map（`--import-map` 或 `"importMap"` 字段） | import_map.json | **需要**同时写 `@std/async` 和 `@std/async/` 两条 |

**结论**：直接用 `deno.json` 的 `"imports"` 字段即可，不要另建 import_map.json。

## CLI 依赖管理命令

### `deno add` — 添加依赖

```bash
# 从 JSR 添加
deno add jsr:@std/path
deno add jsr:@luca/cases@1.0.0       # 指定精确版本

# 从 npm 添加
deno add npm:typeorm
deno add npm:type-fest                # Deno 2.8+ 可省 npm: 前缀

# 批量添加
deno add jsr:@std/path jsr:@std/assert npm:zod
```

执行后自动写入 `deno.json` 的 `"imports"` 字段。

**如果项目有 `package.json`**：npm 包会写入 `package.json` 的 `dependencies` 而非 `deno.json`。

### `deno remove` — 移除依赖

```bash
deno remove @luca/cases
```

### `deno install` — 安装/缓存依赖

```bash
# 按入口文件安装所有传递依赖
deno install --entrypoint main.ts

# CI 中冻结安装（任何新依赖都会报错）
deno install --frozen --entrypoint main.ts
```

## 版本范围语法

```
@scope/pkg              # 最新版本
@scope/pkg@1.2.3        # 精确版本
@scope/pkg@^1.2.3       # 兼容 1.2.3（>=1.2.3 <2.0.0）
@scope/pkg@~1.2.3       # 近似 1.2.3（>=1.2.3 <1.3.0）
@scope/pkg@>=1.2.3      # 大于等于
@scope/pkg@1.x          # 1.x 任意版本
```

## 锁文件 (deno.lock)

只要项目目录（或上级）存在 `deno.json`，Deno 会自动维护 `deno.lock` 文件，记录精确版本和完整性哈希。

```jsonc
// deno.json — 推荐 CI 配置
{
  "lock": {
    "frozen": true    // 遇到未知依赖直接报错，不静默写入
  }
}
```

CI 流水线：

```bash
deno install --frozen --entrypoint main.ts
deno run --cached-only main.ts
```

## 离线构建 (Vendoring)

```jsonc
// deno.json
{
  "vendor": true    // 自动将依赖缓存到 vendor/ 目录
}
```

或手动：

```bash
deno install --entrypoint main.ts    # 下载到 vendor/
deno run --cached-only main.ts       # 纯离线运行
```

## 本项目依赖添加流程

以本项目为例：

```bash
# 1. 添加 TypeORM + SQLite 驱动
deno add npm:typeorm npm:better-sqlite3
deno add npm:@types/better-sqlite3   # 类型定义

# 2. 添加 type-fest
deno add npm:type-fest

# 3. 添加 Deno 标准库
deno add jsr:@std/path jsr:@std/fs jsr:@std/cli

# 4. 验证安装
deno install --entrypoint main.ts
deno check main.ts
```

对应的 `deno.json` 将自动更新为：

```jsonc
{
  "imports": {
    "@std/path": "jsr:@std/path@^1.0.6",
    "@std/fs": "jsr:@std/fs@^1.0.0",
    "@std/cli": "jsr:@std/cli@^1.0.0",
    "typeorm": "npm:typeorm@^0.3.0",
    "better-sqlite3": "npm:better-sqlite3@^11.0.0",
    "@types/better-sqlite3": "npm:@types/better-sqlite3@^7.6.0",
    "type-fest": "npm:type-fest@^4.0.0"
  }
}
```
