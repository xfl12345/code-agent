/**
 * TypeORM DataSource 配置——SQLite 数据库连接
 *
 * 设计缘由：
 * - 使用 better-sqlite3 驱动（同步 API，性能优于异步驱动）
 * - WAL 模式提升并发读写性能（参考 HermesAgent 的选择）
 * - 数据库文件存储在项目目录的 .agent/data.db，不污染用户主目录
 * - TypeORM synchronize: true 仅用于开发阶段，生产环境应使用 migration
 */
import { DataSource } from "typeorm";
import { SessionEntity } from "./entities.ts";
import { MessageEntity } from "./entities.ts";
import { join } from "@std/path";
import { ensureDir } from "@std/fs/ensure-dir";

/** better-sqlite3 数据库实例——仅声明 prepareDatabase 回调所需的 pragma 方法 */
interface BetterSqlite3Database {
  pragma(pragma: string): void;
}

/** 创建 TypeORM DataSource */
export async function createDataSource(dbPath?: string): Promise<DataSource> {
  // 默认数据库路径：项目目录下的 .agent/data.db
  const resolvedPath = dbPath ?? join(Deno.cwd(), ".agent", "data.db");

  // 确保数据库目录存在
  await ensureDir(join(resolvedPath, ".."));

  const dataSource = new DataSource({
    type: "better-sqlite3",
    database: resolvedPath,
    entities: [SessionEntity, MessageEntity],
    synchronize: true, // 开发阶段自动同步 schema
    logging: false,
    prepareDatabase: (db: BetterSqlite3Database) => {
      // 开启 WAL 模式——读写不互相阻塞，性能更好
      db.pragma("journal_mode = WAL");
      // 开启外键约束（SQLite 默认关闭）
      db.pragma("foreign_keys = ON");
    },
  });

  await dataSource.initialize();
  return dataSource;
}
