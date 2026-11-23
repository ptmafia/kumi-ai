import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "../../server/store.ts";

/**
 * 两种方言共用的测试夹具。TEST_DB 选方言，默认 sqlite（本地与 CI 零依赖）。
 * pg 下所有测试文件共用同一个库、每个文件 dropSchema 重建，因此
 * test:pg 必须 --test-concurrency=1 串行跑（Task 12 Step 2）。
 * 夹具一律用 repo()：在调用方的 tx() 里自动落进那个事务（Task 4B）。
 */
export function testDialect(): "sqlite" | "pg" {
  const kind = process.env.TEST_DB || "sqlite";
  if (kind === "sqlite" || kind === "pg") return kind;
  throw new Error(`TEST_DB 只支持 sqlite | pg，收到 ${kind}`);
}

/** DATABASE_URL 的 scheme 对应的测试方言；file: / 未设置 → sqlite；认不出返回 null。 */
function dialectOfUrl(url: string | undefined): "sqlite" | "pg" | null {
  if (!url || url.startsWith("file:")) return "sqlite";
  if (/^postgres(ql)?:/.test(url)) return "pg";
  return null;
}

export function testDbUrl(): string | undefined {
  const kind = testDialect();
  // 旧的冒烟写法（`DB_SMOKE=1 DATABASE_URL=postgres://… npx tsx --test …`）不设 TEST_DB。
  // 这时若静默删掉 DATABASE_URL 改跑 sqlite，会得到一份"pg 冒烟全绿"的假报告——
  // 拒绝执行，而不是回退 sqlite。TEST_DB 与 DATABASE_URL 的 scheme 不一致同样拒绝。
  // DATABASE_URL 未设置时不检查：方言完全由 TEST_DB 决定。
  const envUrl = process.env.DATABASE_URL;
  const envKind = dialectOfUrl(envUrl);
  if (envUrl && envKind !== kind)
    throw new Error(
      `测试方言由 TEST_DB 选择（当前 ${process.env.TEST_DB ? `TEST_DB=${process.env.TEST_DB}` : "未设置，即 sqlite"}），` +
        `但环境里的 DATABASE_URL 指向 ${envKind ?? "无法识别的数据库"}（${envUrl}）。为避免把 sqlite 的结果误当成 ` +
        `pg 冒烟，拒绝执行。跑 pg 请改用：TEST_DB=pg DB_SMOKE=1 …，` +
        `目标库用 TEST_PG_URL 覆盖；只跑 sqlite 请 unset DATABASE_URL。`,
    );
  if (kind === "sqlite") return undefined;
  // 与 tests/db-data-source.test.ts 同一道闸：共享库会被 dropSchema，必须显式确认
  if (process.env.DB_SMOKE !== "1")
    throw new Error(`TEST_DB=${kind} 会对目标库执行 dropSchema，请显式传 DB_SMOKE=1`);
  // 5433 是本项目自己的 kumi-pg 容器（Task 4B Step 5）；5432 属于别的项目，禁止连接
  return process.env.TEST_PG_URL || "postgres://postgres:postgres@127.0.0.1:5433/kumi";
}

let createdDataDir: string | null = null;

export async function setupTestDb(label: string): Promise<void> {
  // DATA_DIR 一律 mkdtemp：pg 下 JSONL 会话文件等仍写 DATA_DIR，不能落进真实 ./data
  process.env.DATA_DIR = createdDataDir = mkdtempSync(join(tmpdir(), `kumi-${label}-`));
  // 实时取数的短期缓存（server/ontology/live-cache.ts）默认关：测试会在两次查询之间改假平台的数据。
  // 要验缓存的测试自己设 ONTOLOGY_LIVE_CACHE_TTL_MS（tests/ontology-live-speed.test.ts）
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS ??= "0";
  // 本体发布后的多语言叫法（server/ontology/name-labels.ts）默认不在后台生成：要验的测试换假翻译（_setLabelTranslatorForTests）
  process.env.KUMI_ONTOLOGY_LABELS ??= "off";
  const url = testDbUrl();
  if (url) process.env.DATABASE_URL = url;
  // sqlite：testDbUrl 已保证 DATABASE_URL 未设置或是 file:，删掉它让 sqlite 落进临时 DATA_DIR
  else delete process.env.DATABASE_URL;
  const { initDb } = await import("../../server/db/data-source.ts");
  // initDb 内部已 runMigrations()，不再重复调用。共享库每次跑前清空，sqlite 用新临时目录
  await initDb({ dropSchema: !!url });
}

/**
 * 停掉本进程所有在途运行并等它们落定，最多 graceMs。用 requestRunCancel（先记原因再级联中止），不用裸的
 * abortRunCascade：运行还没拿到 lane / 审批等待还没登记时，裸中止什么也拦不住——原因没记下，运行随后照常
 * 进入审批，一等就是审批超时（默认 30 分钟），文件的 after 钩子跟着挂住。每轮重读在途表并重发取消：
 * 「排到下一轮」接力的运行会在上一个运行落定之后才登记。
 */
export async function stopInflightRuns(graceMs = 15_000): Promise<{ total: number; settled: boolean }> {
  const { harnessRuns, requestRunCancel } = await import("../../server/engine/concurrency.ts");
  const seen = new Set<string>();
  const deadline = Date.now() + graceMs;
  while (harnessRuns.size) {
    for (const rid of harnessRuns.keys()) {
      seen.add(rid);
      requestRunCancel(rid, "测试结束，停止遗留运行");
    }
    const left = deadline - Date.now();
    if (left <= 0) return { total: seen.size, settled: false };
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...harnessRuns.values()]),
      new Promise((r) => (timer = setTimeout(r, Math.min(left, 200)))),
    ]);
    clearTimeout(timer);
  }
  return { total: seen.size, settled: true };
}

export async function teardownTestDb(): Promise<void> {
  // 先停掉还在途的运行并等它们收尾（与 server/index.ts 停机排空同一个入口）：某条用例中途断言失败、
  // 跳过了等运行落定的那几行时，运行还挂着（比如卡在审批上），关库之后它继续写库——「数据库尚未初始化」
  // / 「用例结束后的异步活动」就是这么来的。没有在途运行时这一步立即返回。
  const { total, settled } = await stopInflightRuns();
  if (total) console.warn(`[teardownTestDb] 文件结束时仍有 ${total} 个运行在途，已停止${settled ? "" : "（15 秒内未全部落定）"}`);
  // 再等所有已排队的事件写入落库，再关库：否则 pg 连接池关掉后队列里的
  // INSERT 会报 "Connection is not established" 之类的噪音（与 server/index.ts 停机顺序一致）
  // 运行结束钩子（自动评估、补写评审结论等）也要在关库前跑完
  const { runHooksSettled } = await import("../../server/engine/run-hooks.ts");
  await runHooksSettled();
  const { allEventsFlushed } = await import("../../server/runtime.ts");
  await allEventsFlushed();
  // durable 轨道：关掉进程内宿主开着的会话（停事件流、关 Harness、释放租约），再关库
  const { closeKumiHost } = await import("../../server/engine/durable/kumi-run.ts");
  await closeKumiHost();
  await allEventsFlushed();
  const { closeDb } = await import("../../server/db/data-source.ts");
  await closeDb();
  // setupTestDb 建的临时 DATA_DIR 一并清掉，不在 $TMPDIR 里越积越多
  if (createdDataDir) {
    rmSync(createdDataDir, { recursive: true, force: true });
    createdDataDir = null;
  }
}

export async function seedUser(id: string, email = `${id}@example.com`): Promise<void> {
  const { repo } = await import("../../server/db/data-source.ts");
  const { Users } = await import("../../server/db/entities.ts");
  await repo(Users).insert({ id, email, name: id, password: "x", createdAt: Date.now() });
}

/**
 * 种一个工作空间。默认连同用户与 owner 成员关系一起建（审批钩子等会回查 memberships）；
 * member:false 只建 workspaces 这一行，给只需要工作空间外键的用例用。
 */
export async function seedWorkspace(
  opts: { workspaceId?: string; userId?: string; name?: string; createdAt?: number; member?: boolean } = {},
): Promise<{ ctx: Context; workspaceId: string; userId: string }> {
  const workspaceId = opts.workspaceId ?? "ws_fixture";
  const userId = opts.userId ?? "u_fixture";
  const { repo, tx } = await import("../../server/db/data-source.ts");
  const { Workspaces, Memberships } = await import("../../server/db/entities.ts");
  // 调用方已在 tx() 里时，这个 tx() 直接加入外层事务（Task 4B 的嵌套语义）
  await tx(async () => {
    if (opts.member !== false) await seedUser(userId);
    await repo(Workspaces).insert({
      id: workspaceId, name: opts.name ?? "Fixture",
      createdAt: opts.createdAt ?? Date.now(), settings: "{}",
    });
    if (opts.member !== false) await repo(Memberships).insert({ workspaceId, userId, role: "owner" });
  });
  return { ctx: { workspaceId, userId, role: "owner" }, workspaceId, userId };
}

/** 表名 → 实体。测试按表名取数，不写 SQL；实体在 initDb() 之后才有值，所以每次现取。 */
const TABLE_ENTITY = {
  users: "Users",
  auth_sessions: "AuthSessions",
  workspaces: "Workspaces",
  memberships: "Memberships",
  sessions: "Sessions",
  runs: "Runs",
  messages: "Messages",
  events: "Events",
  actions: "Actions",
  api_keys: "ApiKeys",
  oauth_states: "OAuthStates",
  audit: "Audit",
  idempotency: "Idempotency",
  interrupted_effects: "InterruptedEffects",
  spans: "Spans",
  run_commands: "RunCommands",
  session_meta: "SessionMeta",
  session_commits: "SessionCommits",
  session_owners: "SessionOwners",
  app_installs: "AppInstalls",
  store_listings: "StoreListings",
  app_tokens: "AppTokens",
  session_references: "SessionReferences",
  session_ui_context: "SessionUiContext",
  mcp_ui_resources: "McpUiResources",
  publish_locks: "PublishLocks",
  invites: "Invites",
  system_meta: "SystemMeta",
  assets: "Assets",
  asset_grants: "AssetGrants",
  asset_paths: "AssetPaths",
  asset_links: "AssetLinks",
  notifications: "Notifications",
  asset_versions: "AssetVersions",
  blob_holders: "BlobHolders",
  asset_agents: "AssetAgents",
  asset_skills: "AssetSkills",
  asset_tools: "AssetTools",
  asset_mcps: "AssetMcps",
  asset_providers: "AssetProviders",
  asset_memories: "AssetMemories",
  asset_pages: "AssetPages",
  asset_files: "AssetFiles",
  asset_apps: "AssetApps",
  asset_messages: "AssetMessages",
  asset_tables: "AssetTables",
  table_rows: "TableRows",
  asset_templates: "AssetTemplates",
  app_builds: "AppBuilds",
  asset_evalsets: "AssetEvalsets",
  eval_runs: "EvalRuns",
  eval_results: "EvalResults",
  eval_policies: "EvalPolicies",
  asset_integrations: "AssetIntegrations",
  integration_credentials: "IntegrationCredentials",
  asset_reviews: "AssetReviews",
  review_reviewers: "ReviewReviewers",
  review_responses: "ReviewResponses",
  session_reads: "SessionReads",
  asset_ontologies: "AssetOntologies",
  onto_versions: "OntoVersions",
  onto_objects: "OntoObjects",
  onto_links: "OntoLinks",
  onto_extensions: "OntoExtensions",
  onto_object_versions: "OntoObjectVersions",
  onto_violations: "OntoViolations",
  onto_identities: "OntoIdentities",
  onto_sync_states: "OntoSyncStates",
  onto_sync_runs: "OntoSyncRuns",
  onto_quarantine: "OntoQuarantine",
  onto_consents: "OntoConsents",
  onto_suppressions: "OntoSuppressions",
  billing_subscriptions: "BillingSubscriptions",
  credit_balances: "CreditBalances",
  credit_grants: "CreditGrants",
  credit_ledger: "CreditLedger",
  usage_events: "UsageEvents",
  model_prices: "ModelPrices",
  billing_invoices: "BillingInvoices",
  trial_claims: "TrialClaims",
  billing_catalog: "BillingCatalog",
  scheduled_jobs: "ScheduledJobs",
  onto_owners: "OntoOwners",
  onto_rules: "OntoRules",
  onto_rule_states: "OntoRuleStates",
  onto_rule_runs: "OntoRuleRuns",
  automations: "Automations",
  automation_runs: "AutomationRuns",
  onto_gaps: "OntoGaps",
  onto_aliases: "OntoAliases",
  oauth_clients: "OAuthClients",
  oauth_requests: "OAuthRequests",
  oauth_codes: "OAuthCodes",
  oauth_grants: "OAuthGrants",
  oauth_tokens: "OAuthTokens",
  mcp_confirmations: "McpConfirmations",
  forms: "Forms",
  form_versions: "FormVersions",
  form_responses: "FormResponses",
  form_reports: "FormReports",
  landing_pages: "LandingPages",
  landing_page_versions: "LandingPageVersions",
  landing_page_stats: "LandingPageStats",
  module_media: "ModuleMedia",
  module_revisions: "ModuleRevisions",
  lp_components: "LpComponents",
  plans: "Plans",
  plan_candidates: "PlanCandidates",
  asset_design_specs: "AssetDesignSpecs",
  ptengine_profiles: "PtengineProfiles",
  domains: "Domains",
  domain_claims: "DomainClaims",
  landing_page_components: "LandingPageComponents",
} as const;
export type TableName = keyof typeof TABLE_ENTITY;

async function repoOf(table: TableName) {
  const { repo } = await import("../../server/db/data-source.ts");
  const entities: any = await import("../../server/db/entities.ts");
  const schema = entities[TABLE_ENTITY[table]];
  if (!schema) throw new Error(`未知表 ${table}，或 initDb() 尚未调用`);
  return repo(schema) as import("typeorm").Repository<any>;
}

/**
 * 行数。where 省略时数全表。经 repo() 取当前上下文的 manager：在调用方的 tx()
 * 里时能看到未提交的行。
 */
export async function countRows(table: TableName, where: Record<string, unknown> = {}): Promise<number> {
  return (await repoOf(table)).count({ where });
}

/** 按条件取一行（没有则 null）。where 里不要放 null：TypeORM 1.x 会抛错，用 IsNull()。 */
export async function findRow<T = any>(table: TableName, where: Record<string, unknown>): Promise<T | null> {
  return (await repoOf(table)).findOne({ where });
}

/** 按条件取多行，可指定排序。 */
export async function findRows<T = any>(
  table: TableName,
  where: Record<string, unknown> = {},
  order?: Record<string, "ASC" | "DESC">,
): Promise<T[]> {
  return (await repoOf(table)).find({ where, order });
}

/** 直接插资产行的测试补上闭包表（server/assets/paths.ts）：自身一行 + 父目录的祖先 */
async function addPaths(id: string, parentId: unknown): Promise<void> {
  const paths = await repoOf("asset_paths");
  await paths.insert({ ancestorId: id, assetId: id, depth: 0 });
  if (parentId) {
    const up = (await paths.find({ where: { assetId: String(parentId) } })) as { ancestorId: string; depth: number }[];
    for (const a of up) await paths.insert({ ancestorId: a.ancestorId, assetId: id, depth: a.depth + 1 });
  }
}

export async function insertRow(table: TableName, row: Record<string, unknown>): Promise<void> {
  await (await repoOf(table)).insert(row);
  if (table === "assets") await addPaths(String(row.id), row.parentId);
  // 会话也是资产（conversation）：直接插会话行的测试同时补上资产行，全体成员可编辑（与改造前「会话人人可见」一致）。
  // 要测会话权限的用例自己用 createSession 或改资产的可见性。
  if (table === "sessions") {
    const t = Number(row.createdAt ?? Date.now());
    await (await repoOf("assets")).insert({
      id: String(row.id),
      workspaceId: String(row.workspaceId),
      kind: "conversation",
      locatorId: String(row.id),
      parentId: null,
      name: String(row.name ?? "会话"),
      description: "",
      ownerId: String(row.appUserId ?? "system"),
      visibility: "edit",
      summary: JSON.stringify({ agentId: row.agentId ?? "", appRef: row.appRef ?? "" }),
      size: 0,
      hasSecret: false,
      version: 0,
      createdBy: "system",
      updatedBy: "system",
      createdAt: t,
      updatedAt: t,
      deletedAt: null,
    });
    await addPaths(String(row.id), null);
  }
}

/** 返回受影响行数。 */
export async function updateRows(
  table: TableName,
  where: Record<string, unknown>,
  patch: Record<string, unknown>,
): Promise<number> {
  return Number((await (await repoOf(table)).update(where, patch)).affected ?? 0);
}

/** 返回受影响行数。 */
export async function deleteRows(table: TableName, where: Record<string, unknown>): Promise<number> {
  return Number((await (await repoOf(table)).delete(where)).affected ?? 0);
}

/**
 * 某次运行的事件，按 id 升序（取代 ORDER BY rowid）。emit() 是按 runId 异步排队
 * 落库的，先 await eventsFlushed(runId)，与原先同步写入时"驱动完立刻可见"一致。
 */
export async function eventsOfRun(runId: string, type?: string): Promise<EventRowT[]> {
  const { eventsFlushed } = await import("../../server/runtime.ts");
  await eventsFlushed(runId);
  return findRows("events", type ? { runId, type } : { runId }, { id: "ASC" });
}
type EventRowT = import("../../server/db/entities.ts").EventRow;
type ActionRowT = import("../../server/db/entities.ts").ActionRow;

/** 某次运行的审批/工具动作。终态更新走同一条 runId 写入链，先 eventsFlushed(runId)。 */
export async function actionsOfRun(runId: string): Promise<ActionRowT[]> {
  const { eventsFlushed } = await import("../../server/runtime.ts");
  await eventsFlushed(runId);
  return findRows("actions", { runId });
}

/** 按 id 取动作：先读出 runId，等该运行的写入链落库后再读一次终态。 */
export async function actionById(id: string): Promise<ActionRowT | null> {
  const first = await findRow<ActionRowT>("actions", { id });
  if (!first) return null;
  const { eventsFlushed } = await import("../../server/runtime.ts");
  await eventsFlushed(first.runId);
  return findRow<ActionRowT>("actions", { id });
}

export async function messagesOfSession(sessionId: string) {
  const { repo } = await import("../../server/db/data-source.ts");
  const { Messages } = await import("../../server/db/entities.ts");
  // 按 seq 排序，取代原先的 ORDER BY rowid
  return repo(Messages).find({ where: { sessionId }, order: { seq: "ASC" } });
}

export async function lastEventOfType(runId: string, type: string) {
  const { eventsFlushed } = await import("../../server/runtime.ts");
  await eventsFlushed(runId);
  const { repo } = await import("../../server/db/data-source.ts");
  const { Events } = await import("../../server/db/entities.ts");
  return repo(Events).findOne({ where: { runId, type }, order: { id: "DESC" } });
}


/** 资产明细行里的加密密钥（资产模型：密钥在明细表，按 assets.locatorId 找） */
export async function assetSecretRow(assetId: string): Promise<{ secret: string | null } | null> {
  const a = (await findRow("assets", { id: assetId })) as { kind: string; locatorId: string } | null;
  if (!a) return null;
  const table = ({ tool: "asset_tools", mcp: "asset_mcps", provider: "asset_providers", agent: "asset_agents", skill: "asset_skills", memory: "asset_memories", integration: "asset_integrations" } as Record<string, TableName>)[a.kind];
  return table ? ((await findRow(table, { id: a.locatorId })) as { secret: string | null }) : null;
}
export async function setAssetSecret(assetId: string, encrypted: string | null): Promise<void> {
  const a = (await findRow("assets", { id: assetId })) as { kind: string; locatorId: string };
  const table = ({ tool: "asset_tools", mcp: "asset_mcps", provider: "asset_providers" } as Record<string, TableName>)[a.kind];
  await updateRows(table, { id: a.locatorId }, { secret: encrypted });
}
