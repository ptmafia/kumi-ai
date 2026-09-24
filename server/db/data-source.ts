import "reflect-metadata";
import { DataSource, type EntityManager, type EntitySchema, type ObjectLiteral, type Repository } from "typeorm";
import { mkdirSync, chmodSync, existsSync, rmSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { resolveDbConfig, preSeqBackupPath } from "./config.ts";
import { buildEntities } from "./entities.ts";
import { Baseline1758000000000 } from "./migrations/1758000000000-Baseline.ts";
import { MessageAuditSeq1758000001000 } from "./migrations/1758000001000-MessageAuditSeq.ts";

let ds: DataSource | null = null;
let initializing: Promise<DataSource> | null = null;

/**
 * 幂等初始化。并发调用共享同一个 Promise，避免重复建连接——这不仅是为了不重复
 * 建连接，更是因为 buildEntities() 会重新赋值 entities.ts 里的模块级导出常量
 * （Users / Messages 等）；同一进程里对不同方言调用两次，这些导出名会静默指向
 * 另一批 EntitySchema 对象。initializing 把并发调用收拢到同一次 buildEntities()。
 * synchronize 永远为 false —— 它会对存量库做破坏性重建（spec §7）。
 */
export async function initDb(opts: { dropSchema?: boolean } = {}): Promise<DataSource> {
  if (ds?.isInitialized) return ds;
  if (initializing) return initializing;
  const cfg = resolveDbConfig();
  if (cfg.type === "better-sqlite3") mkdirSync(dirname(cfg.database), { recursive: true, mode: 0o700 });
  const entities = buildEntities(cfg.type);
  const source = new DataSource({
    ...(cfg.type === "better-sqlite3"
      ? { type: "better-sqlite3" as const, database: cfg.database }
      : cfg.type === "mysql"
        ? { type: "mysql" as const, url: cfg.url }
        : { type: "postgres" as const, url: cfg.url }),
    entities,
    synchronize: false,
    dropSchema: opts.dropSchema === true,
    // 显式 import 迁移类，不用 glob 字符串：esbuild 打包（server/index.ts --bundle
    // --packages=external）看不到 glob 指向哪些文件，迁移类不会被打进
    // dist/server.js；生产环境 node dist/server.js 时该路径相对 cwd 也不存在，
    // 结果是开发环境迁移正常、生产环境一张表都不建，且不报错。
    migrations: [Baseline1758000000000, MessageAuditSeq1758000001000],
    logging: process.env.DB_LOGGING === "true",
  });
  initializing = (async () => {
    try {
      await source.initialize();
      if (cfg.type === "better-sqlite3") {
        // 原 store.ts:26 的连接初始化，sqlite 专有语法，其他方言不执行
        for (const p of ["PRAGMA journal_mode=WAL", "PRAGMA foreign_keys=ON", "PRAGMA busy_timeout=5000"])
          await source.query(p);
        // 原 store.ts:79 的权限收紧：库文件里存着加密后的 secret，不能留成新建
        // 文件默认的 0644。initialize() 之后文件必然已存在，才能在这里 chmod。
        // 失败（比如某些文件系统不支持 chmod）不应该阻止启动，只做 best-effort。
        try { chmodSync(cfg.database, 0o600); } catch {}
        // 迁移前备份（2026-09-24 Ruling X，取代原来的 wal_checkpoint(TRUNCATE)
        // + copyFileSync）：只有确实存在待跑迁移时才备份，用 VACUUM INTO 而不是
        // "先 checkpoint 再复制主文件"——VACUUM INTO 自己就是一份内部一致的
        // 完整快照，含 WAL 里已提交但未 checkpoint 的数据，不需要先取得独占锁，
        // 不会被其他连接的只读事务卡住（旧方案被 reviewer 实测复现：另一进程
        // 开着只读事务时 wal_checkpoint(TRUNCATE) 卡住/拒绝启动，见 finding 1）。
        // VACUUM INTO 不能在事务里跑，这里在 runMigrations() 之前、还没有打开
        // 事务时执行；没有待跑迁移的库完全跳过，既不备份也不 checkpoint。
        if (await source.showMigrations()) {
          const bak = preSeqBackupPath(cfg.database);
          // 备份轮换必须是原子的（2026-09-24 review round 2, finding 1）：
          // 先 VACUUM INTO 到同目录下的临时文件，只有整个 VACUUM INTO 成功了
          // 才 renameSync 原地替换旧备份——同一文件系统内的 rename 是原子操作，
          // 不会出现"旧备份已经被删、新备份还没写完"这种两头都没有效备份的
          // 中间状态。VACUUM INTO 半路失败或者进程在这中间被杀掉，旧备份都
          // 原封不动。
          const tmp = `${bak}.tmp`;
          try {
            // tmp 只是一次性中间产物、不是权威备份，可以放心覆盖：清掉上一次
            // 失败/崩溃残留的同名文件，VACUUM INTO 遇到已存在的目标文件会
            // 直接报错。
            if (existsSync(tmp)) rmSync(tmp);
            await source.query(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
            renameSync(tmp, bak);
          } catch (e) {
            try { if (existsSync(tmp)) rmSync(tmp); } catch {}
            throw new Error(
              `sqlite 迁移前备份失败（${bak}），拒绝在没有备份的前提下迁移：${(e as Error).message}`,
            );
          }
        }
      }
      await source.runMigrations();
      ds = source;
      initializing = null;
      return source;
    } catch (e) {
      // 初始化失败不能让 initializing 停在一个已经 reject 的 promise 上：不
      // 清掉的话，后续任何一次 initDb() 调用都会命中 `if (initializing) return
      // initializing;`，永远重放同一个错误，即便起因已经排除也没法重试
      // （review finding 2）。已经建立的连接也要关掉，否则每次失败重试都会
      // 再泄漏一个连接。
      //
      // 顺序很重要（2026-09-24 review round 2, finding 2）：必须先把这个失败
      // 的连接销毁完，再清空 initializing。如果先清空 initializing 再
      // await destroy()，中间有一个窗口期——一次并发的 initDb() 调用会看到
      // initializing 已经是 null，从而在这个失败的连接还没销毁完的时候就去
      // 新建一个连接（pg/mysql 上是真实存在的竞态：两个连接同时抢着操作同一份
      // migrations 表）。destroy() 本身失败要吞掉（只记日志），不能让它盖过
      // 原始错误——调用方真正需要看到的是"迁移前置检查为什么失败"，不是
      // "关闭连接又失败了一次"。
      if (source.isInitialized) {
        try {
          await source.destroy();
        } catch (destroyErr) {
          console.error("[db] initDb 失败后清理连接也失败（不影响原始错误上抛）：", destroyErr);
        }
      }
      initializing = null;
      throw e;
    }
  })();
  return initializing;
}

export async function closeDb(): Promise<void> {
  if (ds?.isInitialized) await ds.destroy();
  ds = null;
  initializing = null;
}

export function getDataSource(): DataSource {
  if (!ds?.isInitialized) throw new Error("数据库尚未初始化，请先 await initDb()");
  return ds;
}

export function repo<T extends ObjectLiteral>(schema: EntitySchema<T>): Repository<T> {
  return getDataSource().getRepository(schema);
}

/**
 * 事务。注意与旧的同步 transaction() 有语义差别：同步版执行期间事件循环整个被
 * 阻塞，块内语句无法与其他请求交错；async 版每个 await 都是调度点，只剩数据库
 * 自身的隔离级别兜底。check-then-act 模式必须另行加固（spec §6.3、本计划 Task 9）。
 */
export function tx<T>(fn: (m: EntityManager) => Promise<T>): Promise<T> {
  return getDataSource().transaction(fn);
}

// 三方言的驱动错误形状不同，且 TypeORM 的 QueryFailedError 会把原始驱动错误包在
// driverError 里；这里只声明用得到的可选字段，不用 any 换取免检查。
type DriverErrorLike = {
  code?: unknown;
  errno?: unknown;
  message?: unknown;
  driverError?: { code?: unknown; errno?: unknown };
};

/**
 * 三方言的唯一键冲突识别。用于把约束冲突翻译回业务语义的 409（spec §6.3）——
 * 让数据库的约束做裁决，应用层只负责把错误翻译回业务语义，比应用层自己抢锁更稳。
 */
export function isUniqueViolation(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const x = e as DriverErrorLike;
  // pg: 23505 | mysql: ER_DUP_ENTRY / 1062 | better-sqlite3: SQLITE_CONSTRAINT_UNIQUE
  const code = String(x.code ?? x.driverError?.code ?? "");
  if (code === "23505" || code === "ER_DUP_ENTRY") return true;
  if (code.startsWith("SQLITE_CONSTRAINT")) return true;
  if (Number(x.errno ?? x.driverError?.errno) === 1062) return true;
  // 兜底：某个驱动版本换了错误码形状时，仍能靠错误信息文本识别。
  return /unique|duplicate/i.test(String(x.message ?? ""));
}
