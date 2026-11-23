// 删除工作空间（DELETE /api/workspaces/:id）。只有所有者能删，请求体要带和工作空间名完全一致的 confirmName。
//
// 有运行在跑（运行中、等确认、排队）、或后台任务正在执行时**拒绝**（409，写明是哪些会话），不替用户取消：
//   - 取消会丢掉对方正在等的结果（等确认的卡片、排队的问题），删除前应该由人看一眼再停；
//   - 别的实例上的运行只能异步通知取消，一个请求里没法确定它们都停干净了——边删边写会留下孤儿行；
//   - 拒绝是确定的：停掉之后再点一次删除就行。
// 能自动停的直接停：定时自动化、自动规则检查、记忆整理等后台任务都是 scheduled_jobs 里的行，与其余数据在同一个事务里删掉，
// 事务提交后就不会再被认领；已认领在跑的算「后台任务正在执行」，同样拒绝。
//
// 删除在一个事务里完成（sqlite 与 pg 都是）：pg 先 SELECT … FOR UPDATE 锁住工作空间这一行——往引用它的表里插新行（新会话、新运行）
// 要等这个事务结束，结束时工作空间已经没了，插入因外键失败；锁住之后再查一次有没有在跑的运行。
// 表按实体元数据逐张处理：带 workspaceId 列的按列删（RETAINED 里的除外，写明了理由）；没有 workspaceId 的经父表删（VIA_PARENT）；
// 不属于任何工作空间的写在 NOT_WORKSPACE_DATA。tests/workspace-delete.test.ts 检查每张表都归了类，新加的表不归类测试就失败。
//
// 凭据：删行之前先把密钥列清空；sqlite 在事务里打开 secure_delete（删掉 / 改掉的内容在库文件页里清零），提交后做一次 WAL 截断检查点，
// 库文件与 WAL 里都不留密文；pg 删除后对带密钥的表做一次 VACUUM（尽力而为）。
// 文件正文在对象存储里按工作空间分前缀存（<工作空间>/<sha>，server/blobs/store.ts），别的工作空间持有同样内容时是它自己前缀下的一份——
// 删掉这个工作空间的前缀不影响别人；技能文件、上传、旧版会话正文（DATA_DIR 下按工作空间分目录）同理。
// 工作空间自己的审计跟着删，所以在平台级审计（workspaceId = "_platform"）记一条：谁、何时、删了哪个工作空间。
// 删完后自己或别的成员没有任何工作空间了：按注册时的逻辑给他建一个（server/api.ts 登录 / 注册分支）。
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { In, IsNull, MoreThan, Not } from "typeorm";
import { z } from "zod";
import { getDataSource, repo, tx } from "./db/data-source.ts";
import {
  AssetApps,
  Assets,
  AssetReviews,
  AssetTables,
  Audit,
  BillingSubscriptions,
  EvalResults,
  IntegrationCredentials,
  SkillEnvValues,
  Memberships,
  OAuthGrants,
  Runs,
  ScheduledJobs,
  Sessions,
  Users,
  Workspaces,
} from "./db/entities.ts";
import { DETAIL_TABLE, SECRET_KINDS } from "./assets/codecs.ts";
import { authorize, dataDir, fail, id, now, parse, requireOwner, workspaces, type Context } from "./store";
import { translate, type Locale } from "../shared/i18n/index.ts";
import { log } from "./log";

/** 平台级审计的「工作空间」（与计费定时任务的 _platform 同一个约定）：不属于任何工作空间，工作空间被删也还在 */
export const PLATFORM_AUDIT_WORKSPACE = "_platform";

/** 带 workspaceId、但删除工作空间时保留的表与理由 */
export const RETAINED: Record<string, string> = {
  trial_claims: "试用资格的防重复领取记录（按邮箱、域名、付款卡）：删了工作空间再建一个不能重新领试用；只有判定键，没有工作空间的内容",
};

/** 没有 workspaceId 列、经父表找到属于这个工作空间的行 */
export const VIA_PARENT: Record<string, string> = {
  session_owners: "sessions.id → sessionId（会话的运行所有权租约）",
  asset_grants: "assets.id → assetId（按人授权）",
  asset_paths: "assets.id → assetId / ancestorId（目录闭包表）",
  asset_agents: "assets.locatorId → id（kind = agent 的明细）",
  asset_skills: "assets.locatorId → id",
  asset_tools: "assets.locatorId → id",
  asset_mcps: "assets.locatorId → id",
  asset_providers: "assets.locatorId → id",
  asset_memories: "assets.locatorId → id",
  asset_pages: "assets.locatorId → id",
  asset_files: "assets.locatorId → id",
  asset_apps: "assets.locatorId → id",
  asset_messages: "assets.locatorId → id",
  asset_templates: "assets.locatorId → id",
  asset_evalsets: "assets.locatorId → id",
  asset_integrations: "assets.locatorId → id",
  asset_design_specs: "assets.locatorId → id（kind = design_spec 的明细）",
  table_rows: "asset_tables.id → tableId（应用数据表的行）",
  review_reviewers: "asset_reviews.id → reviewId",
  review_responses: "asset_reviews.id → reviewId",
  oauth_tokens: "oauth_grants.id → grantId（外部 AI 客户端的访问 / 刷新令牌，只存哈希）",
  mcp_confirmations: "oauth_grants.id → grantId（外部 AI 客户端的一次性确认凭据，只存哈希）",
};

/** 不属于任何工作空间的表 */
export const NOT_WORKSPACE_DATA: Record<string, string> = {
  users: "账号",
  auth_sessions: "登录",
  email_verifications: "邮箱验证",
  system_meta: "系统元数据",
  model_prices: "平台价目",
  quality_daily: "平台级的质量把关计数（不含原文、不分工作空间）",
  billing_catalog: "平台套餐目录",
  publish_locks: "应用发布的短期锁（带过期时间）",
  rate_windows: "跨节点共享的限流计数（带过期时间，键里是 IP / 表单 / 连接，不按工作空间分）",
  store_listings: "应用商店的上架快照：平台级，源应用删了照常可用（server/engine/apps/store.ts）",
  oauth_clients: "外部 AI 客户端的登记（动态注册 / 客户端元数据地址）：平台级，不属于哪个工作空间",
  oauth_requests: "外部 AI 客户端的授权请求（同意之前还没选工作空间，10 分钟过期）",
};

/** 按工作空间分目录存的文件（资产正文在对象存储里，另删：server/blobs/store.ts） */
const WORKSPACE_DIRS = ["uploads", "skills", "sessions"];
/** 有运行在跑的状态（与 server/engine/instance.ts 的 RUNNING_STATUSES、run-queue 的 queued 一致） */
const ACTIVE_RUN_STATUSES = ["running", "awaiting_approval", "queued"];
/** 后台任务心跳多久内算还在跑（与 scheduler 的认领过期一致） */
const JOB_FRESH_MS = 3 * 60_000;
const CHUNK = 300;

const chunks = <T>(xs: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK));
  return out;
};

export type WorkspaceRef = { id: string; name: string };

/** 有在跑的运行或后台任务就 409（事务外先查一次给出清楚的说法，事务里锁住之后再查一次） */
async function assertIdle(workspaceId: string): Promise<void> {
  const runs = await repo(Runs).find({ where: { workspaceId, status: In(ACTIVE_RUN_STATUSES) }, select: { id: true, sessionId: true } });
  if (runs.length) {
    const sessionIds = [...new Set(runs.map((r) => r.sessionId))];
    const rows = await repo(Sessions).find({ where: { id: In(sessionIds.slice(0, CHUNK)), workspaceId }, select: { id: true, name: true } });
    const sessions = rows.map((s) => ({ id: s.id, name: s.name }));
    fail(
      409,
      "有 {n} 个会话正在运行或等待确认（{names}），请先在会话里停止，再删除工作空间",
      { n: sessionIds.length, names: sessions.slice(0, 3).map((s) => s.name).join(" · ") + (sessions.length > 3 ? " …" : "") },
      { code: "workspace_busy", details: { sessions } },
    );
  }
  const fresh = now() - JOB_FRESH_MS;
  const jobs = await repo(ScheduledJobs).count({ where: { workspaceId, status: "running", heartbeatAt: MoreThan(fresh) } });
  const evals = await repo(EvalResults).count({ where: { workspaceId, status: "running", heartbeatAt: MoreThan(fresh) } });
  if (jobs || evals) fail(409, "工作空间里有后台任务正在执行（自动化、自动规则检查或评估），请过几分钟再删除", undefined, { code: "workspace_busy", details: { sessions: [] } });
}

/** 有进行中的 A/B 测试（发布中 / 测试中 / 推全中）：真实访客还在被分到两个版本，先停止或推全（删了工作空间就没人能停了） */
async function assertNoLiveAbTests(workspaceId: string): Promise<void> {
  const { AbTests } = await import("./db/entities.ts");
  const { AB_TEST_LIVE } = await import("../shared/abtests/schema.ts");
  const live = await repo(AbTests).find({ where: { workspaceId, status: In([...AB_TEST_LIVE]) }, select: { id: true } });
  if (!live.length) return;
  const names = (await repo(Assets).find({ where: { id: In(live.slice(0, CHUNK).map((t) => t.id)), workspaceId }, select: { id: true, name: true } })).map((a) => a.name);
  fail(409, "有 {n} 个 A/B 测试还在进行（{names}），请先在测试面板里停止或推全，再删除工作空间", { n: live.length, names: names.slice(0, 3).join(" · ") + (names.length > 3 ? " …" : "") }, { code: "workspace_abtest_running", details: { tests: live.map((t) => t.id) } });
}

/** 有投放中的站内触达（发布中 / 已排期 / 投放中 / 更新投放中）：真实访客还看得到，先停止（删了工作空间就没人能停了） */
async function assertNoLiveOnsite(workspaceId: string): Promise<void> {
  const { OnsiteMessages } = await import("./db/entities.ts");
  const { ONSITE_LIVE } = await import("../shared/onsite/schema.ts");
  const live = await repo(OnsiteMessages).find({ where: { workspaceId, status: In([...ONSITE_LIVE]) }, select: { id: true, status: true, stage: true, error: true, engageId: true } });
  if (!live.length) return;
  const names = (await repo(Assets).find({ where: { id: In(live.slice(0, CHUNK).map((t) => t.id)), workspaceId }, select: { id: true, name: true } })).map((a) => a.name);
  const params = { n: live.length, names: names.slice(0, 3).join(" · ") + (names.length > 3 ? " …" : "") };
  // 停在发布中途、Ptengine 里还没开始投放的（还没建记录，或停在建 / 核对记录那几步）：没有可停的，要的是「放弃」
  const early = new Set(["publish:compile", "publish:record", "publish:verify"]);
  const stuck = live.filter((r) => r.status === "publishing" && r.error && (!r.engageId || early.has(r.stage ?? "")));
  if (stuck.length) fail(409, "有 {n} 条站内触达还在投放或停在发布中途（{names}）：投放中的先停止，停在发布中途的在编辑页点「放弃」，再删除工作空间", params, { code: "workspace_onsite_live", details: { items: live.map((t) => t.id), discard: stuck.map((t) => t.id) } });
  fail(409, "有 {n} 条站内触达还在投放（{names}），请先停止，再删除工作空间", params, { code: "workspace_onsite_live", details: { items: live.map((t) => t.id) } });
}

/** 草稿 / 已停止的站内触达在 Ptengine 里还有 Kumi 建的记录：与 A/B 测试同一做法，删库之前同步尽力删（每条最多等 5 秒），删不掉不拦，返回还剩几条 */
async function removeOnsiteRecords(workspaceId: string, userId: string): Promise<number> {
  const { OnsiteMessages } = await import("./db/entities.ts");
  const rows = await repo(OnsiteMessages).find({ where: { workspaceId, engageId: Not(IsNull()) }, select: { id: true, sid: true, engageId: true, profileAssetId: true } });
  if (!rows.length) return 0;
  const { onsiteEngage } = await import("./integrations/ptengine/engage/onsite.ts");
  const sys: Context = { workspaceId, userId, role: "owner", system: true };
  let left = 0;
  for (const r of rows) {
    const ok = await Promise.race([
      onsiteEngage.removeRecord(sys, { onsiteId: r.id, sid: r.sid, engageId: r.engageId!, profileAssetId: r.profileAssetId }).then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((res) => setTimeout(() => res(false), 5_000).unref?.()),
    ]);
    if (!ok) left++;
  }
  return left;
}

/**
 * 已停止 / 草稿的 A/B 测试在 Ptengine 里还有 Kumi 建的记录：删库之前同步尽力删（每条最多等 5 秒，经内部写门禁、只删草稿 / 已停止的）。
 * 删不掉不拦（工作空间照删）；返回还剩几条，写进返回值与平台审计，提示用户可以在 Ptengine 里删。
 */
async function removeAbTestRecords(workspaceId: string, userId: string): Promise<number> {
  const { AbTests } = await import("./db/entities.ts");
  const rows = await repo(AbTests).find({ where: { workspaceId, engageId: Not(IsNull()) }, select: { id: true, sid: true, engageId: true, profileAssetId: true, engageVersion: true } });
  if (!rows.length) return 0;
  const { engage } = await import("./integrations/ptengine/engage/index.ts");
  const sys: Context = { workspaceId, userId, role: "owner", system: true };
  let left = 0;
  for (const r of rows) {
    const ok = await Promise.race([
      engage.removeRecord(sys, { testId: r.id, sid: r.sid, engageId: r.engageId!, profileAssetId: r.profileAssetId, engageVersion: r.engageVersion }).then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((res) => setTimeout(() => res(false), 5_000).unref?.()),
    ]);
    if (!ok) left++;
  }
  return left;
}

/** 线上付款的订阅还在续费：先取消，否则删了工作空间还会继续扣款 */
async function assertNoLiveSubscription(workspaceId: string): Promise<void> {
  const sub = await repo(BillingSubscriptions).findOne({ where: { workspaceId } });
  if (sub && sub.channel === "stripe" && sub.subscriptionRef && ["active", "past_due"].includes(sub.status))
    fail(409, "这个工作空间还有在线付款的订阅，请先在「工作空间设置 → 套餐与账单」里取消订阅，再删除工作空间", undefined, { code: "workspace_subscription_active" });
}

/** 已发布的应用先在线上换成「已停用」（与彻底删除应用同一做法）；下线失败就不删，免得留下没人管的线上应用 */
async function unpublishApps(workspaceId: string): Promise<void> {
  const apps = await repo(Assets).find({ where: { workspaceId, kind: "app" }, select: { id: true, name: true, locatorId: true } });
  const locators = apps.filter((a) => a.locatorId).map((a) => a.locatorId!);
  if (!locators.length) return;
  const { platformPublishConfig } = await import("./engine/cloudflare-platform");
  const cfg = platformPublishConfig();
  for (const part of chunks(locators)) {
    for (const row of await repo(AssetApps).find({ where: { id: In(part) }, select: { id: true, scriptName: true, data: true } })) {
      let unpublishedAt: unknown = null;
      try {
        unpublishedAt = JSON.parse(row.data || "{}")?.unpublishedAt ?? null;
      } catch {
        /* 坏数据按没下线处理 */
      }
      if (!row.scriptName || unpublishedAt) continue;
      // 平台已关掉应用发布：线上的应用平台那边已经管不到，这里也下不了线，只记日志
      if (!cfg) {
        log.warn("删除工作空间：平台未开通应用发布，跳过下线", { workspaceId, scriptName: row.scriptName });
        continue;
      }
      const { unpublishScript } = await import("./engine/cloudflare-publish");
      try {
        await unpublishScript(cfg, row.scriptName);
      } catch (e) {
        const name = apps.find((a) => a.locatorId === row.id)?.name ?? row.scriptName;
        fail(409, "应用「{name}」没能停用：{error}，请稍后重试", { name, error: e instanceof Error ? e.message : String(e) }, { code: "workspace_app_unpublish_failed" });
      }
    }
  }
}

/** 落地页的边缘脚本写墓碑（删工作空间前）：平台没配应用发布时只记日志 */
async function unpublishLandingScripts(pages: { id: string; slug: string }[]): Promise<void> {
  if (!pages.length) return;
  const { platformPublishConfig } = await import("./engine/cloudflare-platform");
  const cfg = platformPublishConfig();
  if (!cfg) return void log.warn("删除工作空间：平台未开通应用发布，跳过下线落地页", { count: pages.length });
  const { unpublishScript } = await import("./engine/cloudflare-publish");
  const { pageScriptName } = await import("../shared/landing-pages/source.ts");
  for (const p of pages) {
    try {
      await unpublishScript(cfg, pageScriptName(p.id));
    } catch (e) {
      fail(409, "落地页「{name}」没能下线：{error}，请稍后重试", { name: p.slug, error: e instanceof Error ? e.message : String(e) }, { code: "workspace_lp_unpublish_failed" });
    }
  }
}

/** 进程里这个工作空间的会话：关掉开着的 durable 会话、结束沙箱计时（它们收尾时会写库，必须在删行之前） */
async function closeLiveSessions(workspaceId: string, sessionIds: string[]): Promise<void> {
  const { closeDurableSession } = await import("./engine/durable/kumi-run.ts");
  const { sandboxMeter } = await import("./billing/sandbox-meter");
  for (const s of sessionIds) await closeDurableSession(s).catch((e) => log.warn("删除工作空间：关闭会话失败", { workspaceId, sessionId: s, err: e }));
  await sandboxMeter.closeWorkspace(workspaceId).catch((e) => log.warn("删除工作空间：结束沙箱计时失败", { workspaceId, err: e }));
}

/** 事务里删掉这个工作空间在所有表里的行，并记平台审计 */
async function deleteRows(ws: { id: string; name: string }, actor: string, meta: Record<string, unknown>): Promise<void> {
  const ds = getDataSource();
  const sqlite = ds.options.type === "better-sqlite3";
  const workspaceId = ws.id;
  const wsMetas = ds.entityMetadatas.filter((m) => m.columns.some((c) => c.propertyName === "workspaceId"));
  const metaOf = (table: string) => {
    const m = ds.entityMetadatas.find((x) => x.tableName === table);
    if (!m) throw new Error(`未知表 ${table}`);
    return m;
  };
  await tx(async (m) => {
    // pg：锁住工作空间这一行，往引用它的表里插新行要等本事务结束（结束时外键失败）；sqlite 整个事务持进程锁，本来就串行
    if (!sqlite) await m.query(`SELECT "id" FROM "workspaces" WHERE "id" = $1 FOR UPDATE`, [workspaceId]);
    if (!(await repo(Workspaces).existsBy({ id: workspaceId }))) fail(404, "工作空间不存在");
    await assertIdle(workspaceId);
    let secureDelete: number | null = null;
    if (sqlite) {
      secureDelete = Number((await m.query("PRAGMA secure_delete"))?.[0]?.secure_delete ?? 0);
      await m.query("PRAGMA secure_delete = ON");
    }
    try {
      const assets = await repo(Assets).find({ where: { workspaceId }, select: { id: true, kind: true, locatorId: true } });
      const assetIds = assets.map((a) => a.id);
      const sessionIds = (await repo(Sessions).find({ where: { workspaceId }, select: { id: true } })).map((s) => s.id);
      const tableIds = (await repo(AssetTables).find({ where: { workspaceId }, select: { id: true } })).map((t) => t.id);
      const reviewIds = (await repo(AssetReviews).find({ where: { workspaceId }, select: { id: true } })).map((r) => r.id);
      const grantIds = (await repo(OAuthGrants).find({ where: { workspaceId }, select: { id: true } })).map((g) => g.id);
      const del = async (table: string, col: string, ids: string[]) => {
        const target = metaOf(table).target;
        for (const part of chunks(ids)) await m.getRepository(target).delete({ [col]: In(part) } as never);
      };
      // 1. 凭据：先把密钥列清空再删行
      const byDetail = new Map<string, string[]>();
      for (const a of assets) {
        const table = DETAIL_TABLE[a.kind as keyof typeof DETAIL_TABLE];
        if (!table || !a.locatorId) continue;
        byDetail.set(table, [...(byDetail.get(table) ?? []), a.locatorId]);
      }
      const secretTables = new Set<string>([...SECRET_KINDS].map((k) => DETAIL_TABLE[k]).filter((t): t is NonNullable<typeof t> => !!t));
      for (const [table, ids] of byDetail)
        if (secretTables.has(table)) for (const part of chunks(ids)) await m.getRepository(metaOf(table).target).update({ id: In(part) } as never, { secret: null } as never);
      await repo(IntegrationCredentials).update({ workspaceId }, { secret: "" });
      await repo(SkillEnvValues).update({ workspaceId }, { secret: "" });
      // 2. 没有 workspaceId 的子表（经父表）
      await del("session_owners", "sessionId", sessionIds);
      await del("asset_grants", "assetId", assetIds);
      await del("asset_paths", "assetId", assetIds);
      await del("asset_paths", "ancestorId", assetIds);
      for (const [table, ids] of byDetail) if (table in VIA_PARENT) await del(table, "id", ids);
      await del("table_rows", "tableId", tableIds);
      await del("review_reviewers", "reviewId", reviewIds);
      await del("review_responses", "reviewId", reviewIds);
      await del("oauth_tokens", "grantId", grantIds);
      await del("mcp_confirmations", "grantId", grantIds);
      // 3. 带 workspaceId 的表：父表（会话、资产、成员）放最后，外键级联前子表已经空了
      const last = ["sessions", "assets", "memberships"];
      const ordered = [...wsMetas.filter((x) => !last.includes(x.tableName)), ...last.map(metaOf)];
      for (const x of ordered) {
        if (x.tableName in RETAINED) continue;
        await m.getRepository(x.target).delete({ workspaceId } as never);
      }
      await repo(Workspaces).delete({ id: workspaceId });
      // 4. 平台审计（工作空间自己的审计刚刚一起删了）
      await repo(Audit).insert({
        id: id("aud"),
        workspaceId: PLATFORM_AUDIT_WORKSPACE,
        userId: actor,
        action: "workspace.delete",
        target: workspaceId,
        detail: JSON.stringify({ name: ws.name, ...meta }),
        createdAt: now(),
      } as never);
    } finally {
      if (sqlite && secureDelete !== null) await m.query(`PRAGMA secure_delete = ${secureDelete ? "ON" : "OFF"}`);
    }
  });
}

/** 提交之后：删目录、清进程里的缓存、把密钥的物理痕迹清掉 */
async function afterDelete(workspaceId: string, sessionIds: string[]): Promise<void> {
  await (await import("./blobs/store.ts")).deleteWorkspaceBlobs(workspaceId).catch((e) => log.warn("删除工作空间：删对象存储内容失败", { workspaceId, err: e }));
  for (const d of WORKSPACE_DIRS) await rm(join(dataDir, d, workspaceId), { recursive: true, force: true }).catch((e) => log.warn("删除工作空间：删目录失败", { workspaceId, dir: d, err: e }));
  const { forgetSessionState } = await import("./engine/durable/replay-cache.ts");
  for (const sessionId of sessionIds) forgetSessionState({ workspaceId, sessionId });
  const caches: [string, () => Promise<void>][] = [
    ["密钥脱敏清单", async () => (await import("./redact.ts")).invalidateWorkspaceSecrets(workspaceId)],
    ["模型连接", async () => (await import("./engine/models.ts")).invalidateWorkspaceModels(workspaceId)],
    ["实时取数", async () => (await import("./ontology/live-cache.ts")).invalidateLiveCache(workspaceId)],
    ["套餐权益", async () => (await import("./billing/subscriptions.ts")).invalidateEntitlements(workspaceId)],
  ];
  for (const [label, fn] of caches) await fn().catch((e) => log.warn(`删除工作空间：清缓存（${label}）失败`, { workspaceId, err: e }));
  const ds = getDataSource();
  try {
    if (ds.options.type === "better-sqlite3") await ds.query("PRAGMA wal_checkpoint(TRUNCATE)");
    else for (const t of ["asset_agents", "asset_skills", "asset_tools", "asset_mcps", "asset_providers", "asset_memories", "asset_integrations", "integration_credentials"]) await ds.query(`VACUUM "${t}"`);
  } catch (e) {
    log.warn("删除工作空间：回收已删除的密钥存储失败（不影响删除结果）", { workspaceId, err: e });
  }
}

/** 删完后没有任何工作空间的人：按注册时的逻辑建一个（名字「<名字>的工作空间」，带示例内容） */
async function ensureSomeWorkspace(userId: string, lang: Locale, timezone?: string): Promise<WorkspaceRef | null> {
  const list = await workspaces(userId);
  if (list.length) return { id: list[0].id, name: list[0].name };
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, name: true } });
  if (!u) return null;
  const { createWorkspace } = await import("./seed");
  const w = await createWorkspace(userId, translate(lang, "{name}的工作空间", { name: u.name }), lang, true, timezone ? { timezone } : {});
  return { id: w.id, name: w.name };
}

/**
 * DELETE /api/workspaces/:id。返回删掉的工作空间与接下来去哪个（调用者的第一个工作空间；没有就新建的那个）。
 * 只接受登录用户：API Key 在路由里就 403（server/api.ts）。
 */
export async function deleteWorkspace(
  userId: string,
  workspaceId: string,
  body: unknown,
  o: { lang: Locale; timezone?: string },
): Promise<{ deleted: WorkspaceRef; next: WorkspaceRef; ptengineRecordsLeft: number }> {
  const ctx = await authorize(userId, workspaceId);
  requireOwner(ctx);
  const b = parse(z.object({ confirmName: z.string().max(200) }), body ?? {});
  const ws = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, name: true } });
  if (!ws) fail(404, "工作空间不存在");
  if (b.confirmName !== ws!.name) fail(400, "输入的名称和工作空间名称不一致", undefined, { code: "workspace_name_mismatch" });
  await assertNoLiveSubscription(workspaceId);
  await assertIdle(workspaceId);
  await assertNoLiveAbTests(workspaceId);
  await assertNoLiveOnsite(workspaceId);
  const members = (await repo(Memberships).find({ where: { workspaceId }, select: { userId: true } })).map((x) => x.userId);
  const sessionIds = (await repo(Sessions).find({ where: { workspaceId }, select: { id: true } })).map((s) => s.id);
  const counts = {
    members: members.length,
    sessions: sessionIds.length,
    assets: await repo(Assets).count({ where: { workspaceId, kind: Not(In(["conversation"])) } }),
  };
  await unpublishApps(workspaceId);
  // 客户自定义域名：释放自定义主机名（同应用下线：失败就不删）；删完库（认领随之删掉）再同步这些主机，路径表的键随之删掉
  // 落地页的应用发布地址（KV alias:<slug> / script:<脚本>）：删完库再同步，键随之删掉（每天的对账兜底）
  const { LandingPages } = await import("./db/entities.ts");
  const edgePages = await repo(LandingPages).find({ where: { workspaceId, publishedVersion: Not(IsNull()) }, select: { id: true, slug: true, host: true } });
  // 先给发在边缘的落地页脚本（lpp-<hex>）写墓碑，再释放域名（同应用下线：失败就不删，免得留下没人管的线上页面；评审 M-7）——
  // 反过来的话墓碑失败时主机名已经释放了，工作空间却还在
  await unpublishLandingScripts(edgePages.filter((p) => p.host === "edge"));
  const hosts = await (await import("./domains/service.ts")).releaseWorkspaceDomains(workspaceId);
  await closeLiveSessions(workspaceId, sessionIds);
  // A/B 测试与站内触达在 Ptengine 里的记录：尽力删，剩几条写进平台审计与返回值（删不掉不拦）；站内触达同样（草稿 / 已停止的记录；投放中的上面已经拦下）
  const ptengineRecordsLeft = (await removeAbTestRecords(workspaceId, userId)) + (await removeOnsiteRecords(workspaceId, userId));
  await deleteRows(ws!, userId, { ...counts, ptengineRecordsLeft });
  if (edgePages.length) {
    const { syncPageEdge, coolSlug } = await import("./landing-pages/edge.ts");
    // 应用发布地址上用过的 slug 释放后同样冷却 60 秒（各地缓存的旧映射先过期，评审 M-6）
    for (const p of edgePages) if (p.host === "edge") await coolSlug(p.slug).catch(() => undefined);
    for (const p of edgePages) await syncPageEdge(p).catch((e) => log.warn("删除工作空间：同步落地页地址失败（每天的对账会删掉残留的键）", { workspaceId, pageId: p.id, err: e }));
  }
  if (hosts.length) {
    const { syncHostRoutes } = await import("./domains/routes.ts");
    for (const h of hosts) await syncHostRoutes(h).catch((e) => log.warn("删除工作空间：同步路径表失败（每天的对账会删掉残留的键）", { workspaceId, host: h, err: e }));
  }
  await afterDelete(workspaceId, sessionIds);
  log.info("工作空间已删除", { workspaceId, name: ws!.name, by: userId, ...counts });
  // 别的成员如果因此一个工作空间都没有了，同样补建（用他自己的界面语言）
  for (const m of members) {
    if (m === userId) continue;
    const u = await repo(Users).findOne({ where: { id: m }, select: { id: true, locale: true } });
    const lang = (["zh", "en", "ja"].includes(String(u?.locale)) ? u!.locale : "zh") as Locale;
    await ensureSomeWorkspace(m, lang).catch((e) => log.warn("删除工作空间：给成员补建工作空间失败", { userId: m, err: e }));
  }
  const next = await ensureSomeWorkspace(userId, o.lang, o.timezone);
  return { deleted: { id: ws!.id, name: ws!.name }, next: next!, ptengineRecordsLeft };
}
