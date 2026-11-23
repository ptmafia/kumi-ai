import "reflect-metadata";
import { AsyncLocalStorage } from "node:async_hooks";
import { DataSource, MigrationExecutor, type EntityManager, type EntitySchema, type ObjectLiteral,
  type QueryRunner, type Repository } from "typeorm";
import { mkdirSync, chmodSync, existsSync, rmSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { resolveDbConfig, migrationBackupPath } from "./config.ts";
import { buildEntities } from "./entities.ts";
import { Baseline1758000000000 } from "./migrations/1758000000000-Baseline.ts";
import { MessageAuditSeq1758000001000 } from "./migrations/1758000001000-MessageAuditSeq.ts";
import { InterruptedEffects1758000002000 } from "./migrations/1758000002000-InterruptedEffects.ts";
import { RunLanes1758000003000 } from "./migrations/1758000003000-RunLanes.ts";
import { RunCost1758000004000 } from "./migrations/1758000004000-RunCost.ts";
import { Spans1758000005000 } from "./migrations/1758000005000-Spans.ts";
import { RunCommands1758000006000 } from "./migrations/1758000006000-RunCommands.ts";
import { SessionStore1758000007000 } from "./migrations/1758000007000-SessionStore.ts";
import { RunInstance1758000008000 } from "./migrations/1758000008000-RunInstance.ts";
import { Apps1758000009000 } from "./migrations/1758000009000-Apps.ts";
import { StoreListings1758000010000 } from "./migrations/1758000010000-StoreListings.ts";
import { AppTokens1758000011000 } from "./migrations/1758000011000-AppTokens.ts";
import { AppToolGuards1758000012000 } from "./migrations/1758000012000-AppToolGuards.ts";
import { AppsHardening1758000013000 } from "./migrations/1758000013000-AppsHardening.ts";
import { HotIndexes1758000014000 } from "./migrations/1758000014000-HotIndexes.ts";
import { SessionSandboxes1758000015000 } from "./migrations/1758000015000-SessionSandboxes.ts";
import { PublishLocks1758000015100 } from "./migrations/1758000015100-PublishLocks.ts";
import { Invites1758000016000 } from "./migrations/1758000016000-Invites.ts";
import { SystemMeta1758000017000 } from "./migrations/1758000017000-SystemMeta.ts";
import { IdempotencyScope1758000018000 } from "./migrations/1758000018000-IdempotencyScope.ts";
import { AssetModel1758000019000 } from "./migrations/1758000019000-AssetModel.ts";
import { UserLocale1758000020000 } from "./migrations/1758000020000-UserLocale.ts";
import { AssetPaths1758000021000 } from "./migrations/1758000021000-AssetPaths.ts";
import { LinksAndNotifications1758000022000 } from "./migrations/1758000022000-LinksAndNotifications.ts";
import { AgentMemoryPerUser1758000023000 } from "./migrations/1758000023000-AgentMemoryPerUser.ts";
import { AppCreation1758000024000 } from "./migrations/1758000024000-AppCreation.ts";
import { AgentEval1758000025000 } from "./migrations/1758000025000-AgentEval.ts";
import { Integrations1758000026000 } from "./migrations/1758000026000-Integrations.ts";
import { KumiRename1758000027000 } from "./migrations/1758000027000-KumiRename.ts";
import { SessionReferences1758000028000 } from "./migrations/1758000028000-SessionReferences.ts";
import { SessionKind1758000028500 } from "./migrations/1758000028500-SessionKind.ts";
import { SessionApprovalMode1758000028700 } from "./migrations/1758000028700-SessionApprovalMode.ts";
import { EvalRunsList1758000028600 } from "./migrations/1758000028600-EvalRunsList.ts";
import { InteractiveUi1758000029000 } from "./migrations/1758000029000-InteractiveUi.ts";
import { RunAgent1758000029100 } from "./migrations/1758000029100-RunAgent.ts";
import { Reviews1758000030000 } from "./migrations/1758000030000-Reviews.ts";
import { EvalUiStats1758000031000 } from "./migrations/1758000031000-EvalUiStats.ts";
import { UiHost1758000032000 } from "./migrations/1758000032000-UiHost.ts";
import { RunStatus1758000033000 } from "./migrations/1758000033000-RunStatus.ts";
import { RunWait1758000034500 } from "./migrations/1758000034500-RunWait.ts";
import { RunLimitDefaults1758000034600 } from "./migrations/1758000034600-RunLimitDefaults.ts";
import { AppCreatorSwitch1758000037000 } from "./migrations/1758000037000-AppCreatorSwitch.ts";
import { EvalDefaultSet1758000038000 } from "./migrations/1758000038000-EvalDefaultSet.ts";
import { RunGuard1758000034700 } from "./migrations/1758000034700-RunGuard.ts";
import { AppTables1758000036000 } from "./migrations/1758000036000-AppTables.ts";
import { Ontology1758000039000 } from "./migrations/1758000039000-Ontology.ts";
import { OntologyP11758000040000 } from "./migrations/1758000040000-OntologyP1.ts";
import { Billing1758000050000 } from "./migrations/1758000050000-Billing.ts";
import { EmailVerifications1758000051000 } from "./migrations/1758000051000-EmailVerifications.ts";
import { SandboxPlatformOnly1758000052000 } from "./migrations/1758000052000-SandboxPlatformOnly.ts";
import { PersonalMemory1758000056000 } from "./migrations/1758000056000-PersonalMemory.ts";
import { SingleAssistant1758000057000 } from "./migrations/1758000057000-SingleAssistant.ts";
import { SessionOwners1758000058000 } from "./migrations/1758000058000-SessionOwners.ts";
import { UsageMeterKey1758000059050 } from "./migrations/1758000059050-UsageMeterKey.ts";
import { Automations1758000060000 } from "./migrations/1758000060000-Automations.ts";
import { BlobHolders1758000064000 } from "./migrations/1758000064000-BlobHolders.ts";
import { RuleTitleRepair1758000064500 } from "./migrations/1758000064500-RuleTitleRepair.ts";
import { McpServer1758000070000 } from "./migrations/1758000070000-McpServer.ts";
import { HomeToday1758000071500 } from "./migrations/1758000071500-HomeToday.ts";
import { HomeTodayGaps1758000072500 } from "./migrations/1758000072500-HomeTodayGaps.ts";
import { IntegrationUsage1758000073200 } from "./migrations/1758000073200-IntegrationUsage.ts";
import { McpHealth1758000073600 } from "./migrations/1758000073600-McpHealth.ts";
import { MemoryStructure1758000074400 } from "./migrations/1758000074400-MemoryStructure.ts";
import { ReasoningAuto1758000075100 } from "./migrations/1758000075100-ReasoningAuto.ts";
import { QualityDaily1758000075200 } from "./migrations/1758000075200-QualityDaily.ts";
import { OntologyLabels1758000075700 } from "./migrations/1758000075700-OntologyLabels.ts";
import { SkillEnv1758000076000 } from "./migrations/1758000076000-SkillEnv.ts";
import { UiConfigs1758000076600 } from "./migrations/1758000076600-UiConfigs.ts";
import { Onboarding1758000077300 } from "./migrations/1758000077300-Onboarding.ts";
import { BillingGlobalOnly1758000077500 } from "./migrations/1758000077500-BillingGlobalOnly.ts";
import { HomeTodayPulse1758000078300 } from "./migrations/1758000078300-HomeTodayPulse.ts";
import { DecisionReceipts1758000079000 } from "./migrations/1758000079000-DecisionReceipts.ts";
import { LearnItems1758000079200 } from "./migrations/1758000079200-LearnItems.ts";
import { Suggestions1758000079400 } from "./migrations/1758000079400-Suggestions.ts";
import { SeatsNext1758000079650 } from "./migrations/1758000079650-SeatsNext.ts";
import { UserTheme1758000079700 } from "./migrations/1758000079700-UserTheme.ts";
import { OfficialModules1758000080000 } from "./migrations/1758000080000-OfficialModules.ts";
import { LpComponents1758000080300 } from "./migrations/1758000080300-LpComponents.ts";
import { ModuleMediaUnique1758000080400 } from "./migrations/1758000080400-ModuleMediaUnique.ts";
import { PlanAndDesignSpec1758000080500 } from "./migrations/1758000080500-PlanAndDesignSpec.ts";
import { ImageAssets1758000080600 } from "./migrations/1758000080600-ImageAssets.ts";
import { ModuleContentBlobs1758000080700 } from "./migrations/1758000080700-ModuleContentBlobs.ts";
import { AssetContentBlobs1758000080800 } from "./migrations/1758000080800-AssetContentBlobs.ts";
import { CoreContentBlobs1758000080900 } from "./migrations/1758000080900-CoreContentBlobs.ts";
import { ClusterState1758000081000 } from "./migrations/1758000081000-ClusterState.ts";
import { SessionUploads1758000081100 } from "./migrations/1758000081100-SessionUploads.ts";
import { LegacyFilesToBlobs1758000081200 } from "./migrations/1758000081200-LegacyFilesToBlobs.ts";
import { LandingPageSeo1758000081300 } from "./migrations/1758000081300-LandingPageSeo.ts";
import { LandingPageSeoBlobs1758000081400 } from "./migrations/1758000081400-LandingPageSeoBlobs.ts";
import { PlanContent1758000081500 } from "./migrations/1758000081500-PlanContent.ts";
import { RevisionRestoredFrom1758000081600 } from "./migrations/1758000081600-RevisionRestoredFrom.ts";
import { PlanHandoffs1758000081700 } from "./migrations/1758000081700-PlanHandoffs.ts";
import { FontAssets1758000081800 } from "./migrations/1758000081800-FontAssets.ts";
import { PtengineProfiles1758000081900 } from "./migrations/1758000081900-PtengineProfiles.ts";
import { Domains1758000082000 } from "./migrations/1758000082000-Domains.ts";
import { DomainsPtengineReg1758000082100 } from "./migrations/1758000082100-DomainsPtengineReg.ts";
import { LandingPageVersionNoIndex1758000082300 } from "./migrations/1758000082300-LandingPageVersionNoIndex.ts";
import { PtengineProfilesV51758000082200 } from "./migrations/1758000082200-PtengineProfilesV5.ts";
import { PtengineDomainsReadAt1758000082450 } from "./migrations/1758000082450-PtengineDomainsReadAt.ts";
import { LandingPageBlocks1758000082500 } from "./migrations/1758000082500-LandingPageBlocks.ts";
import { LandingPageBlockMetrics1758000082700 } from "./migrations/1758000082700-LandingPageBlockMetrics.ts";
import { LandingPageBlockKeep1758000082800 } from "./migrations/1758000082800-LandingPageBlockKeep.ts";
import { RevisionOrigin1758000083100 } from "./migrations/1758000083100-RevisionOrigin.ts";
import { AbTests1758000083500 } from "./migrations/1758000083500-AbTests.ts";
import { AbTestsRunning1758000083900 } from "./migrations/1758000083900-AbTestsRunning.ts";
import { AbTestsPromote1758000084300 } from "./migrations/1758000084300-AbTestsPromote.ts";
import { OnsiteMessages1758000085100 } from "./migrations/1758000085100-OnsiteMessages.ts";
import { OnsitePublish1758000085500 } from "./migrations/1758000085500-OnsitePublish.ts";
import { OnsiteReport1758000085900 } from "./migrations/1758000085900-OnsiteReport.ts";
import { OnsiteOrigin1758000085950 } from "./migrations/1758000085950-OnsiteOrigin.ts";
import { OnsiteAbTest1758000086200 } from "./migrations/1758000086200-OnsiteAbTest.ts";
import { FormResponseStep1758000080100 } from "./migrations/1758000080100-FormResponseStep.ts";
import { FormShopifySync1758000080200 } from "./migrations/1758000080200-FormShopifySync.ts";
import { RunQueue1758000062000 } from "./migrations/1758000062000-RunQueue.ts";

let ds: DataSource | null = null;
let initializing: Promise<DataSource> | null = null;

/**
 * 当前异步上下文所在的事务。manager 在 ds.transaction() 回调里才拿到，
 * 所以先建 ctx、进 ALS，再在回调里回填——BEGIN 发出时 ALS 里已经有 ctx，
 * sqlite 的语句锁才能认出 BEGIN 属于持锁事务。
 * active 在事务落定后置 false：事务体里漏出去的 fire-and-forget 回调仍会继承
 * 这个 ctx，不能让它在事务结束后还被当成"事务内"（绕过锁、用已结束的 manager）。
 */
type TxCtx = { manager: EntityManager | null; holdsSqliteLock: boolean; active: boolean; isTx: boolean; after?: (() => void)[]; afterCommit?: (() => void)[]; committed?: boolean };
const txContext = new AsyncLocalStorage<TxCtx>();

/**
 * sqlite 进程内互斥锁：一条 promise 链。尾巴吞掉 rejection，前一个失败不影响后一个。
 *
 * 看门狗（Ruling Y 第 2 条）：等锁超过阈值（默认 5s，DB_LOCK_WARN_MS 可调，
 * 仅供测试/排障）时 console.error 一次，打印等待方与当前持有方的调用栈，只记日志、
 * 从不抛错。开销控制：
 * - 持有方调用栈只在 tx() 入口采集（一个事务一个 Error 对象）；单条语句持有方只
 *   记 SQL 文本，不采集栈——单条语句在 better-sqlite3 上是同步执行的，不会长时间
 *   持锁，真正会卡住全站的只有事务体里 await 了外部操作的 tx()。
 * - 等待方只在锁确实被占用时才采集调用栈、挂定时器；无竞争的语句零额外开销。
 *   tx() 等待方复用入口处已有的 Error。Error 的 .stack 字符串到打印时才格式化。
 */
type LockHolder = { label: string; origin?: Error };
let sqliteTail: Promise<unknown> = Promise.resolve();
let sqlitePending = 0;
let sqliteHolder: (LockHolder & { since: number }) | null = null;
const lockWarnMs = () => { const n = Number(process.env.DB_LOCK_WARN_MS); return n > 0 ? n : 5000; };
function withSqliteLock<T>(fn: () => Promise<T>, who: LockHolder): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (sqlitePending > 0) {
    const waiter = who.origin ?? new Error("sqlite 锁等待方");
    const ms = lockWarnMs(), t0 = Date.now();
    timer = setTimeout(() => {
      const h = sqliteHolder;
      console.error(
        `[db] 等待 sqlite 进程内锁已超过 ${ms}ms（实际 ${Date.now() - t0}ms），疑似某个事务体在 await 非数据库操作。\n` +
        `等待方：${who.label.slice(0, 200)}\n${waiter.stack}\n` +
        (h ? `持有方（已持有 ${Date.now() - h.since}ms）：${h.label.slice(0, 200)}\n${h.origin?.stack ?? "（单条语句持有方不采集调用栈）"}`
           : "持有方：（定时器触发时锁恰好空闲）"),
      );
    }, ms);
    timer.unref?.();
  }
  sqlitePending++;
  const run = sqliteTail.then(async () => {
    if (timer) clearTimeout(timer);
    sqliteHolder = { ...who, since: Date.now() };
    try { return await fn(); } finally { sqliteHolder = null; sqlitePending--; }
  });
  sqliteTail = run.then(() => undefined, () => undefined);
  return run;
}

const isSqlite = (s: DataSource) => s.options.type === "better-sqlite3";
const liveCtx = () => { const c = txContext.getStore(); return c?.active ? c : undefined; };

/**
 * sqlite 专有：把单例 queryRunner 的 query() 包一层，让事务外的单条语句也排进
 * 同一把锁。better-sqlite3 驱动全进程只有一个 queryRunner（BetterSqlite3Driver
 * createQueryRunner 的 `??=`），Repository / QueryBuilder / ds.query / 事务的
 * BEGIN/COMMIT 最终都调它的 query()——这是唯一收口点。
 * 调用方处在持锁事务的 ALS 上下文里 → 直通；否则为这一条语句单独取锁。
 * 单条语句执行期间也进一个 holdsSqliteLock 的 ctx，防止 TypeORM 内部在 query()
 * 里再调 this.query()（如 loadTableRecords）时自己等自己。
 *
 * startTransaction 也要收口（Ruling Y 第 1 条）：TypeORM 会自己开隐式事务——
 * save()/remove()/softRemove()（EntityPersistExecutor 在 !isTransactionActive 时
 * startTransaction）、ds.transaction()/manager.transaction()、QueryBuilder 的
 * useTransaction(true)。这些事务的 BEGIN/语句/COMMIT 各自单独取锁，别的 tx()
 * 会插进中间、落进 SAVEPOINT 分支，最后被人家的 ROLLBACK 一起撤掉。所以不在
 * tx() 持锁上下文里的 startTransaction 一律拒绝：要么用 tx()，要么显式
 * { transaction: false }。
 */
function installSqliteStatementLock(source: DataSource): void {
  const qr = source.createQueryRunner();
  if (qr !== source.createQueryRunner())
    throw new Error("better-sqlite3 驱动不再复用单个 queryRunner，sqlite 串行化的前提失效，请复核 data-source.ts");
  const original = qr.query.bind(qr) as QueryRunner["query"];
  qr.query = ((...args: Parameters<QueryRunner["query"]>) => {
    if (liveCtx()?.holdsSqliteLock) return original(...args);
    return withSqliteLock(() =>
      txContext.run({ manager: null, holdsSqliteLock: true, active: true, isTx: false }, () => original(...args)),
      { label: String(args[0]) });
  }) as QueryRunner["query"];
  const originalStart = qr.startTransaction.bind(qr);
  qr.startTransaction = async (...args: Parameters<QueryRunner["startTransaction"]>) => {
    const c = liveCtx();
    if (!(c?.isTx && c.holdsSqliteLock))
      throw new Error(
        "sqlite 下禁止在 tx() 之外开启事务（save/remove 等方法会隐式开事务）：请把调用放进 tx()，或显式传 { transaction: false }",
      );
    return originalStart(...args);
  };
}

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
  // 全新安装（本次启动前库文件还不存在）没有可丢的数据，迁移前备份跳过：否则会
  // 留下一份空库的 .pre-seq.bak，看上去像一份可用的备份（final review batch 2,
  // Minor 4）。必须在 initialize() 之前取——initialize() 会把文件建出来。
  const sqliteFileExisted = cfg.type === "better-sqlite3" && existsSync(cfg.database);
  const entities = buildEntities(cfg.type);
  // 连接池（pg）：DB_POOL_MAX（默认 10）、DB_CONNECT_TIMEOUT_MS（默认 10s）、DB_STATEMENT_TIMEOUT_MS（pg，默认 60s）
  const pool = {
    max: Number(process.env.DB_POOL_MAX) || 10,
    connectMs: Number(process.env.DB_CONNECT_TIMEOUT_MS) || 10_000,
    statementMs: Number(process.env.DB_STATEMENT_TIMEOUT_MS) || 60_000,
  };
  const source = new DataSource({
    ...(cfg.type === "better-sqlite3"
      ? { type: "better-sqlite3" as const, database: cfg.database }
      : {
          type: "postgres" as const,
          url: cfg.url,
          poolSize: pool.max,
          connectTimeoutMS: pool.connectMs,
          // 语句超时 / 事务空闲超时：数据库或网络卡住时请求与运行不会无限期挂着，连接也不会被半截事务长期占住
          extra: { statement_timeout: pool.statementMs, idle_in_transaction_session_timeout: 120_000, keepAlive: true, idleTimeoutMillis: 30_000 },
        }),
    entities,
    synchronize: false,
    dropSchema: opts.dropSchema === true,
    // 显式 import 迁移类，不用 glob 字符串：esbuild 打包（server/index.ts --bundle
    // --packages=external）看不到 glob 指向哪些文件，迁移类不会被打进
    // dist/server.js；生产环境 node dist/server.js 时该路径相对 cwd 也不存在，
    // 结果是开发环境迁移正常、生产环境一张表都不建，且不报错。
    migrations: [Baseline1758000000000, MessageAuditSeq1758000001000, InterruptedEffects1758000002000, RunLanes1758000003000, RunCost1758000004000, Spans1758000005000, RunCommands1758000006000, SessionStore1758000007000, RunInstance1758000008000, Apps1758000009000, StoreListings1758000010000, AppTokens1758000011000, AppToolGuards1758000012000, AppsHardening1758000013000, HotIndexes1758000014000, SessionSandboxes1758000015000, PublishLocks1758000015100, Invites1758000016000, SystemMeta1758000017000, IdempotencyScope1758000018000, AssetModel1758000019000, UserLocale1758000020000, AssetPaths1758000021000, LinksAndNotifications1758000022000, AgentMemoryPerUser1758000023000, AppCreation1758000024000, AgentEval1758000025000, Integrations1758000026000, KumiRename1758000027000, SessionReferences1758000028000, SessionKind1758000028500, EvalRunsList1758000028600, SessionApprovalMode1758000028700, InteractiveUi1758000029000, RunAgent1758000029100, Reviews1758000030000, EvalUiStats1758000031000, UiHost1758000032000, RunStatus1758000033000, RunWait1758000034500, RunLimitDefaults1758000034600, RunGuard1758000034700, AppTables1758000036000, AppCreatorSwitch1758000037000, EvalDefaultSet1758000038000, Ontology1758000039000, OntologyP11758000040000, Billing1758000050000, EmailVerifications1758000051000, SandboxPlatformOnly1758000052000, PersonalMemory1758000056000, SingleAssistant1758000057000, SessionOwners1758000058000, UsageMeterKey1758000059050, Automations1758000060000, RunQueue1758000062000, BlobHolders1758000064000, RuleTitleRepair1758000064500, McpServer1758000070000, HomeToday1758000071500, HomeTodayGaps1758000072500, IntegrationUsage1758000073200, McpHealth1758000073600, MemoryStructure1758000074400, ReasoningAuto1758000075100, QualityDaily1758000075200, OntologyLabels1758000075700, SkillEnv1758000076000, UiConfigs1758000076600, Onboarding1758000077300, BillingGlobalOnly1758000077500, HomeTodayPulse1758000078300, DecisionReceipts1758000079000, LearnItems1758000079200, Suggestions1758000079400, SeatsNext1758000079650, UserTheme1758000079700, OfficialModules1758000080000, FormResponseStep1758000080100, FormShopifySync1758000080200, LpComponents1758000080300, ModuleMediaUnique1758000080400, PlanAndDesignSpec1758000080500, ImageAssets1758000080600, ModuleContentBlobs1758000080700, AssetContentBlobs1758000080800, CoreContentBlobs1758000080900, ClusterState1758000081000, SessionUploads1758000081100, LegacyFilesToBlobs1758000081200, LandingPageSeo1758000081300, LandingPageSeoBlobs1758000081400, PlanContent1758000081500, RevisionRestoredFrom1758000081600, PlanHandoffs1758000081700, FontAssets1758000081800, PtengineProfiles1758000081900, Domains1758000082000, DomainsPtengineReg1758000082100, PtengineProfilesV51758000082200, LandingPageVersionNoIndex1758000082300, PtengineDomainsReadAt1758000082450, LandingPageBlocks1758000082500, LandingPageBlockMetrics1758000082700, LandingPageBlockKeep1758000082800, RevisionOrigin1758000083100, AbTests1758000083500, AbTestsRunning1758000083900, AbTestsPromote1758000084300, OnsiteMessages1758000085100, OnsitePublish1758000085500, OnsiteReport1758000085900, OnsiteOrigin1758000085950, OnsiteAbTest1758000086200],
    // 每个迁移各自一个事务：个别迁移（如 pg 的 CREATE INDEX CONCURRENTLY）必须在事务外执行
    migrationsTransactionMode: "each",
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
        const pending = sqliteFileExisted ? await pendingMigrationNames(source) : [];
        if (pending.length) {
          // 备份路径跟着待跑迁移走（config.ts 的 migrationBackupPath）：一次迁移一份
          // 快照，后来的迁移不覆盖前一次迁移的备份；同一迁移重试时目标相同，走下面
          // 同一套 tmp + rename 原子替换。
          const bak = migrationBackupPath(cfg.database, pending);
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
            // 备份是库的完整副本（含加密后的 secret），权限与库文件一致收紧到
            // 0600；VACUUM INTO 按 umask 建文件（通常 0644）。在 rename 之前改
            // tmp，最终路径上从一出现就是 0600。与库文件同样 best-effort。
            try { chmodSync(tmp, 0o600); } catch {}
            renameSync(tmp, bak);
          } catch (e) {
            try { if (existsSync(tmp)) rmSync(tmp); } catch {}
            throw new Error(
              `sqlite 迁移前备份失败（${bak}），拒绝在没有备份的前提下迁移：${(e as Error).message}`,
            );
          }
        }
      }
      if (process.env.MIGRATE_ON_START === "false") {
        // 多实例部署：迁移由单独的一步（npm run migrate / Kubernetes Job）先做完；实例启动只核对
        if (await source.showMigrations())
          throw new Error("数据库有待执行的迁移：请先运行 npm run migrate（MIGRATE_ON_START=false 时实例启动不会自己迁移）");
      } else await runMigrationsLocked(source);
      // 迁移期间 ds 尚未发布，不可能有并发访问；迁移本身不走 tx()，所以拦截装在
      // runMigrations() 之后、发布 ds 之前（Task 4B）。
      if (cfg.type === "better-sqlite3") installSqliteStatementLock(source);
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
      // 新建一个连接（pg 上是真实存在的竞态：两个连接同时抢着操作同一份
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

/**
 * 跨实例安全地执行待跑迁移：pg 用会话级咨询锁，同一时刻只有一个实例在迁移，
 * 后到的等锁、拿到锁时迁移已完成就什么也不做（多个新实例同时启动不再抢着建表、互相报错）。
 * 迁移连接上关掉语句超时（大表建索引可能很久），但设锁等待超时：DDL 等不到表锁就失败重试，
 * 不会排在长事务后面把所有读写都堵住。
 */
export async function runMigrationsLocked(source: DataSource): Promise<void> {
  const d = source.options.type;
  if (d === "better-sqlite3") {
    await source.runMigrations({ transaction: "each" });
    return;
  }
  const qr = source.createQueryRunner();
  await qr.connect();
  try {
    await qr.query("SET statement_timeout = 0");
    await qr.query("SET lock_timeout = '15s'");
    // 迁移事务里会等对象存储（1758000080700 把内容搬进去）：别让空闲事务超时把迁移连接断掉
    await qr.query("SET idle_in_transaction_session_timeout = 0");
    // 用 try 版轮询而不是阻塞等锁：阻塞中的 pg_advisory_lock 是一条一直开着的语句，
    // 拿到锁的一方执行 CREATE INDEX CONCURRENTLY 时要等所有进行中的事务结束——两边互等，死锁（实测）
    const deadline = Date.now() + 10 * 60_000;
    for (;;) {
      const [r] = await qr.query("SELECT pg_try_advisory_lock(77310001) AS ok");
      if (r?.ok === true || r?.ok === "t") break;
      if (Date.now() > deadline) throw new Error("等待迁移锁超时（另一个实例正在迁移）");
      await new Promise((res) => setTimeout(res, 500));
    }
    const executor = new MigrationExecutor(source, qr);
    executor.transaction = "each";
    await executor.executePendingMigrations();
  } finally {
    try {
      await qr.query("SELECT pg_advisory_unlock(77310001)");
      await qr.query("RESET statement_timeout");
      await qr.query("RESET lock_timeout");
      await qr.query("RESET idle_in_transaction_session_timeout");
    } catch {
      /* 连接坏了：锁随会话结束自动释放 */
    }
    await qr.release();
  }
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
  return (liveCtx()?.manager ?? getDataSource().manager).getRepository(schema);
}

/**
 * 事务。与旧的同步 transaction() 有语义差别：async 版每个 await 都是调度点。
 * - 块内的 repo() 经 ALS 自动落进本事务（不必显式用参数 m）。
 * - 嵌套调用直接加入外层事务，不开 SAVEPOINT：内层抛错会让整个外层回滚。
 * - sqlite：整个事务持有进程内互斥锁，事务外的语句也排同一把锁（见
 *   installSqliteStatementLock），所以事务体内禁止 await 任何非数据库操作
 *   （Global Constraints）。pg：由数据库自身隔离级别兜底。
 * - 事务体里的每一次数据库调用都必须 await。发出了却没 await 的调用：事务还没
 *   结束时执行，就会被并进本事务（随它提交或回滚）；pg 下如果它在提交之后
 *   才真正执行，还可能落到已释放的 queryRunner 上报错。
 * - sqlite 下 tx() 之外不能开隐式事务（save/remove 等），见 installSqliteStatementLock。
 * check-then-act 仍须另行加固（spec §6.3、本计划 Task 9）。
 */
export function tx<T>(
  fn: (m: EntityManager) => Promise<T>,
  opts: { serializable?: boolean } = {},
): Promise<T> {
  const outer = liveCtx();
  if (outer?.manager) return fn(outer.manager);
  const source = getDataSource();
  const needLock = isSqlite(source) && !outer?.holdsSqliteLock;
  // serializable（Task 9 / N17）：pg 用 SERIALIZABLE 隔离级别开事务，供"先
  // COUNT/EXISTS 再写入、且没有唯一约束可以裁决"的少数场景用；冲突的一方以
  // isSerializationFailure() 可识别的错误失败，由调用方重试。sqlite 整个事务本就
  // 持进程锁串行，不需要也不传隔离级别。嵌套调用加入外层事务，沿用外层的隔离级别。
  const level = opts.serializable && !isSqlite(source) ? ("SERIALIZABLE" as const) : undefined;
  const run = () => {
    const ctx: TxCtx = { manager: null, holdsSqliteLock: isSqlite(source), active: true, isTx: true };
    const body = (m: EntityManager) => { ctx.manager = m; return fn(m); };
    return txContext
      .run(ctx, () => (level ? source.transaction(level, body) : source.transaction(body)))
      .then((v) => {
        ctx.committed = true;
        return v;
      })
      .finally(() => {
        ctx.active = false;
        for (const f of [...(ctx.after ?? []), ...(ctx.committed ? (ctx.afterCommit ?? []) : [])]) {
          try { f(); } catch { /* 落定后的回调出错不影响事务结果 */ }
        }
      });
  };
  return needLock ? withSqliteLock(run, { label: "tx()", origin: new Error("tx() 入口调用栈") }) : run();
}

/**
 * 在"不属于任何事务"的异步上下文里执行 fn（txContext.exit）。fn 及其内部登记的
 * then/await 回调都看不到调用方的 tx()：repo() 落到全局 manager，sqlite 下单独排锁。
 * 用于调用方可能身处事务体、但写入本身必须独立提交的场景（runtime.ts 的 emit 写入
 * 队列）。注意：在持锁事务体里 await 这样发出的数据库调用会自己等自己——只能
 * fire-and-forget，由事务结束后再落库。
 */
export function outsideTx<T>(fn: () => T): T {
  return txContext.exit(fn);
}

/**
 * 当前事务落定（提交或回滚）之后再执行 fn；不在事务里时立即执行。用于必须读到提交后数据的后台动作
 * （例如重载工作区密钥的脱敏清单：在事务体里就开始重载，pg 会读到提交前的旧值）。fn 同步调用、不 await。
 */
export function afterTx(fn: () => void): void {
  const c = liveCtx();
  if (c?.isTx) (c.after ??= []).push(fn);
  else fn();
}

/** 当前事务提交之后再执行 fn（回滚就不执行）；不在事务里时立即执行。fn 同步调用、不 await。 */
export function afterCommit(fn: () => void): void {
  const c = liveCtx();
  if (c?.isTx) (c.afterCommit ??= []).push(fn);
  else fn();
}

// 两种方言的驱动错误形状不同，且 TypeORM 的 QueryFailedError 会把原始驱动错误包在
// driverError 里；这里只声明用得到的可选字段，不用 any 换取免检查。
type DriverErrorLike = {
  code?: unknown;
  message?: unknown;
  driverError?: { code?: unknown };
};

/**
 * 两种方言的唯一键冲突识别。用于把约束冲突翻译回业务语义的 409（spec §6.3）——
 * 让数据库的约束做裁决，应用层只负责把错误翻译回业务语义，比应用层自己抢锁更稳。
 */
export function isUniqueViolation(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const x = e as DriverErrorLike;
  // pg: 23505 | better-sqlite3: SQLITE_CONSTRAINT_UNIQUE /
  // SQLITE_CONSTRAINT_PRIMARYKEY（扩展结果码）。只认这几个精确的码：sqlite 的
  // SQLITE_CONSTRAINT_* 还包括 FOREIGNKEY / NOTNULL / CHECK，以前用 startsWith
  // 会把它们都误判成唯一冲突，被翻译成 409。也不再按错误信息文本兜底：两个驱动
  // 都稳定地给出上述码（tests/db-data-source.test.ts 两种方言实测），文本匹配只会
  // 把碰巧含 unique/duplicate 字样的其他错误误吞。
  const code = String(x.code ?? x.driverError?.code ?? "");
  if (code === "23505") return true;
  return code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT_PRIMARYKEY";
}

/**
 * 可重试的并发冲突：pg 的 serialization_failure（40001）/ deadlock_detected（40P01）。SERIALIZABLE 事务（tx 的 serializable 选项）
 * 在并发下的正常失败形态——整个事务已回滚，重新执行一遍即可。
 */
export function isSerializationFailure(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const x = e as DriverErrorLike;
  const code = String(x.code ?? x.driverError?.code ?? "");
  return code === "40001" || code === "40P01";
}

/**
 * 尚未执行的迁移类名（按注册顺序）。与 showMigrations() 同一判据——对照 TypeORM 的
 * `migrations` 记录表——但要名字，好决定备份写到哪个文件。记录表还不存在（存量库
 * 第一次跑迁移）时全部待跑。只在 sqlite 分支里调用。
 */
async function pendingMigrationNames(source: DataSource): Promise<string[]> {
  const table = source.options.migrationsTableName || "migrations";
  const exists = (await source.query(
    "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
    [table],
  )).length > 0;
  const done = new Set<string>(
    exists ? (await source.query(`SELECT name FROM "${table}"`)).map((r: any) => r.name) : [],
  );
  return source.migrations.map((m) => m.name ?? m.constructor.name).filter((n) => !done.has(n));
}
