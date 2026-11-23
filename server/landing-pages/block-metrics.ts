// 落地页的 Ptengine 分析状态与区块数据（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 13；设计 2026-11-22-ptengine-native-design.md §3.1–§3.3；
// 类型与常量在 shared/landing-pages/block-metrics.ts）。发布页、编辑器数据层、Agent 工具、本体与企划都从这里取，不各自推导。
//
// analysisState(ctx, pageId)：只读库，推导一个状态 + 此刻能取到的数据级别 + 下一步动作（第一个是主按钮，按调用者权限给 allowed / 该找谁）。
//   档案取法：页面 → landing_pages.domainId → domains.profileAssetId → ptengine_profiles.sid（与本体多站点 C1 的 site = sid 一致）。
//   权限：对页面有 view；对档案有 view（Kumi 可见范围）才给数据，看不到档案时状态是 no_access。
// blockMetrics(ctx, pageId, q)：Kumi 服务端用档案的连接凭证调 Ptengine data-query（source.ts profileQuery → proxy.ts callProfileJson：
//   同一套白名单、正文 profile_id 一律是这个档案的 sid、共享限流与在途名额；不经浏览器可调的 HTTP 代理）。
//   - 区块级：page_block_metrics（backend composite-query landing-page-blocks.handler.ts）。Ptengine 在查询时按「当前」区块配置的
//     yStart / yEnd 现算每块的曝光、停留、流失，按块名返回；Kumi 用写进去的配置快照（landing_page_block_configs.configSha 的 devices）把块名对回
//     data-pt-block。对不上（被人在 Ptengine 改过 / 删了）就退到页面级（CP-4），不伪造区块数字。
//   - 页面级：page_insight（同一地址、全部设备）。区块配置不是 written 时只有它。
//   - 时间：默认「这一版上线以来」（这一版 publishedAt 那天到今天，档案时区；Ptengine 只收日期，两端都含）。选了更早的起点时标 spansVersions：
//     更早的访问也按这一版的区块位置算。
//   - 上一版对比：页面级按上一版在线的日期实时取（上一版不在同一地址时不给）；区块级用冻结的数据——改版写入新的区块配置之前，后台任务先把上一版的
//     区块数据冻结一份（freezeVersionMetrics，blocks.ts runBlockConfig 在覆盖 / 离开旧配置之前调用；冻结带上档案的转化目标，存原始计数），
//     写入后 Ptengine 就只能按新坐标算了。冻结按「版本 + 这段在线的起点」认：同一版回滚后再上线会重新冻结覆盖。
//   - 档案标着未开通新版分析且检查已久：取数时顺带只读探测一次；对档案有 view 的人也能手动只读重新检查（共享限流）。
//   - 缓存：同参数 5 分钟（server/ontology/live-cache.ts，同查询合并），键不含调用者（权限先查过，数据人人相同）；
//     「刷新」按作用域 lp:<页面 id> 失效，经跨节点失效通道让所有节点一起丢掉这页的缓存。
import { repo } from "../db/data-source.ts";
import { Assets, Domains, LandingPageBlockConfigs, LandingPages, LandingPageVersions, Memberships, PtengineProfiles, Users, type DomainRow, type LandingPageBlockConfigRow, type LandingPageRow, type LandingPageVersionRow } from "../db/entities.ts";
import { getBlobText, putBlob } from "../blobs/store.ts";
import { ApiError, fail, now, requireEdit, ROLE_RANK, type Context } from "../store";
import { getAsset, type LoadedAsset } from "../assets/repo.ts";
import { log } from "../log";
import { rateLimit } from "../cluster/ratelimit.ts";
import { cacheGet, cacheKeyOf, cachePut, invalidateLiveScope, liveGeneration, liveScopeGeneration, singleFlight } from "../ontology/live-cache.ts";
import { loadProfile, noteV5Status, ptengineAppUrl, type LoadedProfile } from "../integrations/ptengine/profiles.ts";
import { profileQuery, type ProfileQueryResult } from "../integrations/ptengine/source.ts";
import { blockConfigWriteEnabled, heatmapLinkEnabled } from "../integrations/ptengine/proxy.ts";
import { BLOCK_CONFIG_JOB, MEASURE_FAILS_MAX, ptengineUrlKey, queueBlockConfig, versionBlocks, type BlockConfigSnapshot } from "./blocks.ts";
import {
  BLOCK_DATA_DELAY_MIN,
  BLOCK_LOW_SAMPLE,
  BLOCK_METRICS_CACHE_MS,
  BLOCK_RANGE_MAX_DAYS,
  V5_RECHECK_STALE_MIN,
  type AnalysisAction,
  type AnalysisActionKind,
  type AnalysisLevel,
  type AnalysisState,
  GOAL_ID_RE,
  KUMI_FORM_SUBMIT,
  defaultGoal,
  type AnalysisStateKind,
  type BlockDevice,
  type BlockFallback,
  type BlockMetricsBlock,
  type BlockMetricsResult,
  type BlockMetricValues,
  type BlockRangeKind,
  type BlockStatus,
  type FrozenBlockMetrics,
  type FrozenBlockRow,
  type PageMetricValues,
} from "../../shared/landing-pages/block-metrics.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const sysCtx = (workspaceId: string): Context => ({ workspaceId, userId: "system", role: "owner", system: true });
const scopeOf = (pageId: string) => `lp:${pageId}`;
/** Ptengine 的设备桶 ↔ Kumi 区块配置快照里的设备 */
const SNAPSHOT_DEVICE: Record<BlockDevice, "PC" | "MOBILE"> = { pc: "PC", phone: "MOBILE" };

// ── 日期（档案时区） ─────────────────────────────────

/** 某一刻在这个时区是哪天（YYYY-MM-DD）；时区写错时按 UTC */
export function dayIn(ms: number, timeZone: string): string {
  const fmt = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  try {
    return fmt(timeZone || "UTC");
  } catch {
    return fmt("UTC");
  }
}
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s: string) => DAY_RE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

// ── 推导 ─────────────────────────────────

type Resolved = {
  asset: LoadedAsset;
  page: LandingPageRow;
  version: LandingPageVersionRow | null;
  domain: DomainRow | null;
  profile: LoadedProfile | null;
  config: LandingPageBlockConfigRow | null;
  state: AnalysisState;
};

const canEdit = (perm: string | undefined) => perm === "edit" || perm === "manage";

async function nameOf(userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, name: true } });
  return u?.name ?? null;
}

/** 按库推导一页的分析状态（同时交回推导用到的行，blockMetrics 接着用） */
async function resolve(ctx: Context, pageId: string): Promise<Resolved> {
  const asset = await getAsset(asUser(ctx), String(pageId ?? ""), { need: "view", kinds: ["landing_page"], withData: false });
  const ws = ctx.workspaceId;
  const page = await repo(LandingPages).findOneBy({ id: asset.id, workspaceId: ws });
  if (!page) fail(404, "找不到资产，或资产不属于当前工作空间");
  const p = page!;
  const version = p.publishedVersion ? await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: p.publishedVersion }) : null;
  const domain = p.publishedVersion && p.domainId ? await repo(Domains).findOneBy({ id: p.domainId, workspaceId: ws }) : null;
  const profAsset = domain?.profileAssetId ? await repo(Assets).findOne({ where: { id: domain.profileAssetId, workspaceId: ws }, select: { id: true, name: true, ownerId: true, deletedAt: true } }) : null;
  let profile: LoadedProfile | null = null;
  let hidden = false;
  if (profAsset && !profAsset.deletedAt) {
    try {
      profile = await loadProfile(ctx, profAsset.id, "view");
    } catch (e) {
      if (!(e instanceof ApiError && (e.status === 403 || e.status === 404))) throw e;
      hidden = true;
    }
  }
  const config = await repo(LandingPageBlockConfigs).findOneBy({ pageId: p.id, workspaceId: ws });
  // 域名：看得到（view）才给 id、才能打开 / 重新检查；不能做时找域名所有者
  const domAsset = domain ? await getAsset(asUser(ctx), domain.id, { need: "view", withData: false }).catch(() => null) : null;
  const domOwnerId = domain ? (domAsset?.ownerId ?? (await repo(Assets).findOne({ where: { id: domain.id, workspaceId: ws }, select: { id: true, ownerId: true } }))?.ownerId) : null;

  const pageOwner = async () => ({ name: (await nameOf(asset.ownerId)) ?? "" });
  const profileOwner = async () => ({ name: (await nameOf(profAsset?.ownerId)) ?? "" });
  const domainOwner = async () => ({ name: (await nameOf(domOwnerId)) ?? "" });
  /** 看不到档案时找谁：页面所有者（就是自己时找工作空间所有者）——档案所有者是谁也属于看不到的信息 */
  const accessContact = async () => {
    if (asset.ownerId && asset.ownerId !== ctx.userId) return pageOwner();
    const o = await repo(Memberships).findOne({ where: { workspaceId: ws, role: "owner" }, select: { userId: true } });
    return { name: (await nameOf(o?.userId)) ?? "" };
  };
  const editor = ROLE_RANK[ctx.role] >= ROLE_RANK.editor;
  const pageEdit = canEdit(asset.permission) && editor;
  // 写 Ptengine 档案（接管 / 重新写区块配置）：要登录（不收 API Key）、编辑者以上、对页面与档案都有 edit——与 blocks.ts 的写入身份同一口径
  const profEdit = !!profile && canEdit(profile.asset.permission) && editor && !ctx.apiKeyId;
  const action = async (kind: AnalysisActionKind, allowed: boolean, extra: Partial<AnalysisAction> = {}, contact: () => Promise<{ name: string }> = pageOwner): Promise<AnalysisAction> => ({
    kind,
    allowed,
    ...extra,
    contact: allowed ? null : await contact(),
  });

  const base = {
    pageId: p.id,
    version: p.publishedVersion,
    url: p.publishedVersion ? p.publishedUrl : null,
    publishedAt: version?.publishedAt == null ? null : Number(version.publishedAt),
    draftChanged: !!version && version.sourceSha !== p.draftSha,
    domain: domain ? { id: domAsset ? domain.id : null, host: domain.host } : null,
    profile: profile ? { id: profile.asset.id, name: profile.asset.name, sid: profile.row.sid } : null,
    ptengineUrl: profile ? ptengineAppUrl(profile.row.sid) : null,
    readyAt: null as number | null,
    pending: false,
    blocks: null as number | null,
    kept: null as AnalysisState["kept"],
  };
  const out = (state: AnalysisStateKind, level: AnalysisLevel, actions: AnalysisAction[], extra: Partial<AnalysisState> = {}): Resolved => ({
    asset,
    page: p,
    version,
    domain,
    profile,
    config,
    state: { ...base, state, level, reason: null, actions, ...extra },
  });

  if (!p.publishedVersion || !version) return out("not_published", "none", [await action("publish", pageEdit)]);
  if (!domain) return out("kumi_address", "none", [await action("publish_to_domain", pageEdit)]);
  if (domain.status !== "active") return out("domain_issue", "none", [await action("open_domain", !!domAsset, {}, domainOwner)]);
  if (!profAsset || profAsset.deletedAt) {
    const domEdit = editor && canEdit(domAsset?.permission);
    return out("no_profile", "none", [await action("choose_profile", domEdit, domEdit ? { api: `/domains/${domain.id}` } : {}, domainOwner)]);
  }
  if (hidden || !profile) return out("no_access", "none", [await action("request_access", false, {}, accessContact)]);
  const prof = profile;
  if (prof.row.status !== "connected" || !prof.row.secret)
    return out("reconnect", "none", [await action("reconnect", prof.asset.permission === "manage" && !ctx.apiKeyId, {}, profileOwner)], { reason: prof.row.statusReason ?? null });
  if (domain.ptengineReg !== "covered")
    return out("awaiting_registration", "none", [
      await action("open_ptengine_settings", true, { href: ptengineAppUrl(prof.row.sid) }),
      await action("recheck_registration", !!domAsset && ROLE_RANK[ctx.role] >= ROLE_RANK.member && !ctx.apiKeyId, domAsset ? { api: `/domains/${domain.id}/ptengine/recheck` } : {}, domainOwner),
    ]);
  if (prof.row.v5Status === "not_enabled")
    return out("v5_not_enabled", "none", [
      await action("enable_v5", true, { href: ptengineAppUrl(prof.row.sid) }),
      // 只读探测：对档案有 view 就能点（走到这里已经看得到档案）
      await action("recheck_v5", true, { api: `/landing-pages/${p.id}/analysis/recheck` }),
    ]);

  // 页面级起就有访问可看：热图深链开关开着时多一个「打开热图」；关着时就绪仍给「在 Ptengine 打开」档案首页。
  // 热图链接长期有效、拿到的人都能看（Ptengine 没有过期 / 作废），生成它按「分享」算：要页面 edit（档案 view 走到这里已有）、要登录（API Key 时 needs: login）
  const heatOn = heatmapLinkEnabled();
  const heatAct = async (): Promise<AnalysisAction> => ({ ...(await action("open_heatmap", pageEdit && !ctx.apiKeyId, { api: `/landing-pages/${p.id}/heatmap-link` })), ...(ctx.apiKeyId ? { needs: "login" as const } : {}) });
  const heat = async () => (heatOn ? [await heatAct()] : []);
  // 页面级从这里起就能取；区块级看区块配置写没写进去（只有 written 表示 Ptengine 的 page_block_config 里有 Kumi 写的配置）
  const writeAct = async () => action("retry_blocks", pageEdit && profEdit, { api: `/landing-pages/${p.id}/block-config/retry` }, profileOwner);
  const current = !!config && config.version === p.publishedVersion && !!p.publishedUrl && ptengineUrlKey(config.url) === ptengineUrlKey(p.publishedUrl) && config.sid === prof.row.sid;
  const writeOn = blockConfigWriteEnabled();
  if (!current || (config!.status === "computed" && writeOn)) {
    const { getJob } = await import("../engine/scheduler.ts");
    const pending = !!(await getJob(ws, BLOCK_CONFIG_JOB, p.id));
    return out("blocks_pending", "page", [...(pending ? [] : [await writeAct()]), ...(heatmapLinkEnabled() ? [await action("open_heatmap", !ctx.apiKeyId, { api: `/landing-pages/${p.id}/heatmap-link` })] : [])], { pending });
  }
  const cfg = config!;
  // Ptengine 里现在放着的是不是线上这一版的配置（writtenVersion / writtenConfigSha，Task 12：之后落的 denied / reconnect / conflict 不改它们）——
  // 是的话即使最近一次写入没成，区块数据照样能取
  const live = cfg.writtenVersion === p.publishedVersion && !!cfg.writtenConfigSha && !!cfg.writtenAt;
  const level: AnalysisLevel = live && cfg.blocks > 0 ? "blocks" : "page";
  if (cfg.status === "computed") return out("blocks_waiting_ptengine", level, await heat());
  if (cfg.status === "conflict") {
    const decide = pageEdit && profEdit;
    const kept = cfg.keptAt ? { by: (await nameOf(cfg.keptBy)) ?? "", at: Number(cfg.keptAt) } : null;
    const api = `/landing-pages/${p.id}/block-config`;
    // 没决定：接管 / 保留并列；保留了：只剩「改为接管」（撤回保留在界面的 toast 里，同一个接口带 keep:false）
    const acts = [await action("takeover_blocks", decide, { api: `${api}/takeover` }, profileOwner), ...(kept ? [] : [await action("keep_blocks", decide, { api: `${api}/keep` }, profileOwner)])];
    return out("blocks_conflict", level, [...acts, ...(await heat())], { kept });
  }
  if (cfg.status === "denied") return out("blocks_denied", level, [await writeAct(), ...(await heat())], { reason: cfg.reason });
  if (cfg.status !== "written") return out("blocks_failed", level, [await writeAct(), ...(await heat())], { reason: cfg.status === "reconnect" ? "reconnect" : (cfg.reason ?? null) });

  const since = Math.max(Number(version.publishedAt ?? 0), Number(cfg.writtenAt ?? 0));
  const readyAt = since + BLOCK_DATA_DELAY_MIN * 60_000;
  const extra = { blocks: cfg.blocks };
  if (now() < readyAt) return out("collecting", level, await heat(), { ...extra, readyAt });
  return out("ready", level, [await action("view_data", true), heatOn ? await heatAct() : await action("open_ptengine", true, { href: ptengineAppUrl(prof.row.sid) })], extra);
}

/** 一页的分析状态（发布页、编辑器、Agent 共用）：对页面有 view 才能看 */
export async function analysisState(ctx: Context, pageId: string): Promise<AnalysisState> {
  return (await resolve(ctx, pageId)).state;
}

/** 同一个档案的「重新检查新版分析」多久最多一次（跨节点共享） */
const V5_RECHECK_WINDOW_MS = 60_000;

/**
 * 只读重新检查档案的新版分析开通情况（POST /api/landing-pages/:id/analysis/recheck；对页面与档案有 view 即可）：只在 v5_not_enabled 时探测
 * （与导入后初始化同一个只读探测 init.ts probeV5，结果写回档案），同一档案每分钟最多一次（跨节点）。auto：取区块数据时顺带的，被限流或探测失败都不报错。
 */
export async function recheckV5(ctx: Context, pageId: string, o: { auto?: boolean } = {}): Promise<AnalysisState> {
  const r = await resolve(ctx, pageId);
  if (r.state.state !== "v5_not_enabled" || !r.profile) return r.state;
  const rl = await rateLimit(`lp-v5-recheck:${r.profile.asset.id}`, 1, V5_RECHECK_WINDOW_MS);
  if (!rl.ok) {
    if (o.auto) return r.state;
    fail(429, "刚检查过，{n} 秒后可以再检查一次", { n: rl.retryAfter }, { code: "lp_v5_recheck_throttled", details: { retryAfter: rl.retryAfter } });
  }
  try {
    const { probeV5 } = await import("../integrations/ptengine/init.ts");
    await probeV5(ctx.workspaceId, r.profile.asset.id);
  } catch (e) {
    if (!o.auto) throw e;
    log.warn("[landing-pages] 顺带检查新版分析没成功", { pageId, err: e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e) });
  }
  return (await resolve(ctx, pageId)).state;
}

// ── 取数 ─────────────────────────────────

/** 一次场景取数（同参数 5 分钟缓存、同查询合并；作用域 lp:<页面 id> 可整页失效）。geometry：区块数据依赖的配置快照（换了配置就不是同一份数） */
async function cachedQuery(ctx: Context, p: LoadedProfile, pageId: string, scenario: string, params: Record<string, unknown>, geometry: string | null): Promise<{ value: ProfileQueryResult; at: number }> {
  const ws = ctx.workspaceId;
  const scope = scopeOf(pageId);
  const key = `lpbm:${cacheKeyOf({ ws, sid: p.row.sid, scenario, params, geometry })}`;
  const hit = cacheGet<ProfileQueryResult>(key);
  if (hit) return { value: hit.value, at: hit.at };
  const gen = liveGeneration(ws);
  const scopeGen = liveScopeGeneration(ws, scope);
  return singleFlight(
    ws,
    key,
    undefined,
    async () => {
      const at = Date.now();
      const value = await profileQuery(ctx, p, scenario, params);
      cachePut(ws, key, value, { at, ttlMs: BLOCK_METRICS_CACHE_MS, gen, rows: value.rows.length, scope, scopeGen });
      return { value, at };
    },
    undefined,
    { scope },
  );
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const timeRange = (from: string, to: string) => ({ key: "custom", startTime: from, endTime: to });

const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
/** 一行的列取值器（按 metadata.column_meta 的列名） */
const cols = (r: ProfileQueryResult) => (n: string) => r.columns.indexOf(n);

/** page_block_metrics 的行 → 块名 → 指标 */
function blockRowsByName(r: ProfileQueryResult, goal: string | null): Map<string, BlockMetricValues> {
  const at = cols(r);
  const [iName, iImp, iImpRate, iExit, iExitRate, iStay] = ["blockName", "impressionNumber", "impressionRate", "exitNumber", "exitRate", "avgStayTime"].map(at);
  const iCv = goal ? at(`goal_${goal}_rate`) : -1;
  const out = new Map<string, BlockMetricValues>();
  if (iName < 0) return out;
  for (const row of r.rows) {
    if (!Array.isArray(row)) continue;
    out.set(String(row[iName]), {
      impressions: num(row[iImp]),
      impressionRate: num(row[iImpRate]),
      avgStaySec: num(row[iStay]),
      exits: num(row[iExit]),
      exitRate: num(row[iExitRate]),
      conversionRate: iCv >= 0 ? num(row[iCv]) : null,
    });
  }
  return out;
}
/** page_block_metrics 的行 → 块名 → 冻结用的原始计数（设备浏览数由曝光率反推；各转化目标的次数与比率） */
function frozenRowsByName(r: ProfileQueryResult, goals: string[]): Map<string, Omit<FrozenBlockRow, "id">> {
  const at = cols(r);
  const [iName, iImp, iImpRate, iExit, iExitRate, iStay] = ["blockName", "impressionNumber", "impressionRate", "exitNumber", "exitRate", "avgStayTime"].map(at);
  const out = new Map<string, Omit<FrozenBlockRow, "id">>();
  if (iName < 0) return out;
  for (const row of r.rows) {
    if (!Array.isArray(row)) continue;
    const imp = num(row[iImp]);
    const exits = num(row[iExit]);
    const ir = num(row[iImpRate]);
    const er = num(row[iExitRate]);
    const devicePv = ir > 0 ? Math.round(imp / ir) : er > 0 ? Math.round(exits / er) : null;
    const g: Record<string, { count: number; rate: number }> = {};
    for (const id of goals) {
      const ic = at(`goal_${id}_count`);
      const ir2 = at(`goal_${id}_rate`);
      if (ic >= 0 || ir2 >= 0) g[id] = { count: num(row[ic]), rate: num(row[ir2]) };
    }
    out.set(String(row[iName]), { impressions: imp, exits, avgStaySec: num(row[iStay]), devicePv, goals: g });
  }
  return out;
}
/** 冻结的一块 → 指标（比率按原始计数重算；转化率取这个目标冻结时的比率，没冻结这个目标为 null） */
const frozenValues = (f: FrozenBlockRow, goal: string | null): BlockMetricValues => ({
  impressions: f.impressions,
  impressionRate: f.devicePv ? r4(f.impressions / f.devicePv) : 0,
  avgStaySec: f.avgStaySec,
  exits: f.exits,
  exitRate: f.devicePv ? r4(f.exits / f.devicePv) : 0,
  conversionRate: goal ? (f.goals[goal]?.rate ?? null) : null,
});
/** 回答里列出的、这个设备上配置了的块名（metadata.configuredBlocks：没有访问记录的块也在里面） */
function configuredNames(r: ProfileQueryResult, device: BlockDevice): Set<string> {
  const list = Array.isArray(r.metadata.configuredBlocks) ? (r.metadata.configuredBlocks as { deviceType?: unknown; blockName?: unknown }[]) : [];
  return new Set(list.filter((b) => String(b?.deviceType ?? "") === device).map((b) => String(b?.blockName ?? "")));
}
/** Ptengine 认不出这个转化目标时会在 metadata.warnings 里列出它的编号（按编号判断，不认文字） */
function rejectUnknownGoal(r: ProfileQueryResult, goal: string | null): void {
  if (!goal) return;
  const warnings = Array.isArray(r.metadata.warnings) ? r.metadata.warnings.map(String) : [];
  if (warnings.some((w) => w.includes(goal))) fail(400, "转化目标的编号不对", undefined, { code: "invalid_goal" });
}
/** page_insight 的第一行 → 页面级指标 */
function pageMetricsOf(r: ProfileQueryResult, goal: string | null): PageMetricValues {
  const row = (r.rows[0] ?? []) as unknown[];
  const v = (n: string) => num(row[r.columns.indexOf(n)]);
  const iCv = goal ? r.columns.indexOf(`goal_${goal}_rate`) : -1;
  return { visits: v("visits"), pv: v("pv"), visitors: v("uniqueVisitors"), avgDurationSec: v("avgPageDuration"), bounceRate: v("bounceRate"), exitRate: v("exitRate"), conversionRate: iCv >= 0 ? num(row[iCv]) : null };
}
/** 全页平均：比率取算术平均，平均停留按曝光加权（没有曝光时取算术平均）；转化率只在都有时给 */
function averageOf(list: BlockMetricValues[]): BlockMetricValues | null {
  if (!list.length) return null;
  const n = list.length;
  const sum = (f: (m: BlockMetricValues) => number) => list.reduce((s, m) => s + f(m), 0);
  const imp = sum((m) => m.impressions);
  const cvs = list.map((m) => m.conversionRate).filter((c): c is number => c !== null);
  return {
    impressions: Math.round(imp / n),
    impressionRate: r4(sum((m) => m.impressionRate) / n),
    avgStaySec: r4(imp > 0 ? sum((m) => m.avgStaySec * m.impressions) / imp : sum((m) => m.avgStaySec) / n),
    exits: Math.round(sum((m) => m.exits) / n),
    exitRate: r4(sum((m) => m.exitRate) / n),
    conversionRate: cvs.length === n ? r4(cvs.reduce((s, c) => s + c, 0) / n) : null,
  };
}

async function readJson<T>(ws: string, sha: string | null | undefined): Promise<T | null> {
  if (!sha) return null;
  try {
    return JSON.parse(await getBlobText(ws, sha)) as T;
  } catch {
    return null;
  }
}

/** 这一页上线过的版本（publishedAt 有值），按上线时间从早到晚 */
async function liveVersions(ws: string, pageId: string): Promise<LandingPageVersionRow[]> {
  const rows = await repo(LandingPageVersions).find({ where: { pageId, workspaceId: ws } });
  return rows.filter((v) => v.publishedAt != null).sort((a, b) => Number(a.publishedAt) - Number(b.publishedAt));
}

/**
 * 一版在线的日期段（档案时区，两端都含）：从它上线那天到下一版上线那天；跨两天以上时结束日取下一版上线的前一天（不和下一版混在同一天），
 * 只在线了一天以内时结束日就是那天、overlap = true。没有下一版（下线了 / 换了地址）到 endMs 那天。
 */
function liveSpan(startMs: number, nextMs: number | null, endMs: number, tz: string): { from: string; to: string; overlap: boolean } {
  const from = dayIn(startMs, tz);
  if (nextMs == null) return { from, to: dayIn(endMs, tz), overlap: false };
  const nextDay = dayIn(nextMs, tz);
  return nextDay > from ? { from, to: addDays(nextDay, -1), overlap: false } : { from, to: nextDay, overlap: true };
}

export type BlockMetricsQuery = { range?: BlockRangeKind; from?: string; to?: string; version?: number; device: BlockDevice; goal?: string | null; fresh?: boolean };
const GOAL_RE = GOAL_ID_RE;

/**
 * 区块数据（对页面有 view、对档案有 view）。状态不能取数时返回 level none（带状态与下一步）；Ptengine 暂时出错时抛（界面给「重试」）。
 * 取数时发现档案没开通新版分析 / 凭证失效：记到档案上，按新的状态返回 level none。档案标着没开通、且检查已久时，先顺带只读探测一次。
 */
export async function blockMetrics(ctx: Context, pageId: string, q: BlockMetricsQuery): Promise<BlockMetricsResult> {
  const device: BlockDevice = q.device === "phone" ? "phone" : "pc";
  const goal = q.goal ? String(q.goal) : null;
  if (goal && !GOAL_RE.test(goal)) fail(400, "转化目标的编号不对", undefined, { code: "invalid_goal" });
  const kind: BlockRangeKind = q.range ?? "since_version";
  if (kind === "custom" && (!q.from || !q.to || !validDay(q.from) || !validDay(q.to) || q.from > q.to)) fail(400, "自定义时间范围要写开始和结束日期（YYYY-MM-DD，开始不晚于结束）", undefined, { code: "invalid_range" });
  try {
    return await compute(ctx, pageId, { ...q, device, goal, range: kind });
  } catch (e) {
    if (e instanceof ApiError && (e.code === "ptengine_v5_off" || e.code === "ptengine_reconnect")) {
      // 取数时才知道的：没开通新版分析（记到档案上，与只读探测同两列）/ 凭证不认了（代理已标「需要重新连接」并通知管理者）
      if (e.code === "ptengine_v5_off") {
        const r = await resolve(ctx, pageId);
        if (r.profile) await noteV5Status(ctx.workspaceId, r.profile.row, "not_enabled");
      }
      const state = (await resolve(ctx, pageId)).state;
      return empty(state, device, goal);
    }
    throw e;
  }
}

const empty = (state: AnalysisState, device: BlockDevice, goal: string | null, fallback: BlockFallback | null = null): BlockMetricsResult => ({
  state,
  level: "none",
  fallback: fallback ?? state.state,
  version: state.version,
  device,
  range: null,
  goal,
  blocks: [],
  average: null,
  page: null,
  previous: null,
  draftChanged: state.draftChanged,
  insufficient: false,
  fetchedAt: null,
});

async function compute(ctx: Context, pageId: string, q: BlockMetricsQuery & { device: BlockDevice; goal: string | null; range: BlockRangeKind }): Promise<BlockMetricsResult> {
  let r = await resolve(ctx, pageId);
  // 档案标着没开通新版分析、且很久没检查：顺带只读探测一次（开通了就接着取数，不用人去点「重新检查」）
  if (r.state.state === "v5_not_enabled" && r.profile && now() - Number(r.profile.row.v5CheckedAt ?? 0) > V5_RECHECK_STALE_MIN * 60_000) {
    await recheckV5(ctx, pageId, { auto: true });
    r = await resolve(ctx, pageId);
  }
  const { state } = r;
  if (state.level === "none" || !r.profile || !r.version) return empty(state, q.device, q.goal);
  const ws = ctx.workspaceId;
  // 刷新：权限查过之后才让所有节点丢掉这页的缓存
  if (q.fresh) await invalidateLiveScope(ws, scopeOf(pageId));
  const p = r.profile;
  const tz = p.row.timeZone || "UTC";
  const url = r.page.publishedUrl!;
  const urlKey = ptengineUrlKey(url);
  const today = dayIn(now(), tz);
  const versions = await liveVersions(ws, pageId);
  const want = q.version ?? r.page.publishedVersion!;
  const target = want === r.page.publishedVersion ? r.version : versions.find((v) => v.version === want);
  if (!target || target.publishedAt == null) fail(400, "这一版没有上线过", undefined, { code: "invalid_version" });
  const tv = target!;
  const isCurrent = tv.version === r.page.publishedVersion;
  const startDay = dayIn(Number(tv.publishedAt), tz);
  const after = versions.find((v) => Number(v.publishedAt) > Number(tv.publishedAt) && v.version !== tv.version);
  const before = [...versions].reverse().find((v) => Number(v.publishedAt) < Number(tv.publishedAt) && v.version !== tv.version);
  if (!isCurrent && q.range !== "since_version") fail(400, "看以前的版本时只能看它在线的那段时间", undefined, { code: "invalid_range" });
  // 以前的版本：它在线的那几天、它当时的地址
  const tvUrl = isCurrent ? url : (tv.liveUrl ?? url);

  let from = startDay;
  let to = today;
  if (!isCurrent) ({ from, to } = liveSpan(Number(tv.publishedAt), after ? Number(after.publishedAt) : null, now(), tz));
  if (isCurrent && q.range === "7d") from = addDays(today, -6);
  if (isCurrent && q.range === "30d") from = addDays(today, -29);
  if (isCurrent && q.range === "custom") {
    from = q.from!;
    to = q.to! > today ? today : q.to!;
    if (from > to) fail(400, "自定义时间范围要写开始和结束日期（YYYY-MM-DD，开始不晚于结束）", undefined, { code: "invalid_range" });
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 > BLOCK_RANGE_MAX_DAYS) fail(400, "时间范围最长 {n} 天", { n: BLOCK_RANGE_MAX_DAYS }, { code: "invalid_range" });
  }
  if (from > to) from = to;
  const range = { kind: q.range, from, to, spansVersions: from < startDay };
  const conv = q.goal ? { conversions: [q.goal] } : {};

  // 区块：线上这一版用 Ptengine 现算（区块配置是这一版的才行）；以前的版本用冻结的数据
  const list = (await versionBlocks(tv)) ?? { v: 1 as const, blocks: [] };
  const prevList = before ? await versionBlocks(before) : null;
  const prevIds = prevList ? new Set(prevList.blocks.map((b) => b.id)) : null;
  /** 并行取数的结果放在一处（回调里赋值，不靠局部变量的类型收窄） */
  const acc: { fallback: BlockFallback | null; byId: Map<string, BlockMetricValues> | null; tracked: Set<string>; fetchedAt: number | null; page: PageMetricValues | null; prevPage: PageMetricValues | null } = {
    fallback: state.level === "page" ? state.state : null,
    byId: null,
    tracked: new Set(),
    fetchedAt: null,
    page: null,
    prevPage: null,
  };
  const seen = (at: number) => (acc.fetchedAt = Math.min(acc.fetchedAt ?? at, at));
  const pending: Promise<unknown>[] = [];
  if (isCurrent && state.level === "blocks" && r.config?.writtenConfigSha) {
    const geometry = r.config.writtenConfigSha;
    const snap = await readJson<BlockConfigSnapshot>(ws, geometry);
    const geo = snap?.devices?.[SNAPSHOT_DEVICE[q.device]]?.blocks ?? [];
    const idByName = new Map(geo.map((b) => [b.name, b.id]));
    pending.push(
      cachedQuery(ctx, p, pageId, "page_block_metrics", { pageUrls: [url], deviceType: [q.device], timeRange: timeRange(from, to), ...conv }, geometry).then(({ value, at }) => {
        rejectUnknownGoal(value, q.goal);
        seen(at);
        const names = configuredNames(value, q.device);
        // Ptengine 里这个设备没有任何区块配置（被删了）/ 有配置但一块都对不上（被人改过）：退到页面级，不伪造区块数字（CP-4）
        if (!names.size) return void (acc.fallback = "no_config");
        const matched = [...idByName.keys()].filter((n) => names.has(n));
        if (!matched.length) return void (acc.fallback = "unmatched");
        const rows = blockRowsByName(value, q.goal);
        const byId = new Map<string, BlockMetricValues>();
        for (const n of matched) {
          acc.tracked.add(idByName.get(n)!);
          const m = rows.get(n);
          if (m) byId.set(idByName.get(n)!, m);
        }
        acc.byId = byId;
      }),
    );
  } else if (!isCurrent) {
    const frozen = await readJson<FrozenBlockMetrics>(ws, tv.blockMetricsSha);
    const dev = frozen?.devices?.[q.device];
    if (!dev) acc.fallback = "frozen_missing";
    else {
      acc.fallback = null;
      acc.byId = new Map(dev.rows.map((f) => [f.id, frozenValues(f, q.goal)]));
      const rowIds = new Set(dev.rows.map((x) => x.id));
      acc.tracked = new Set(list.blocks.filter((b) => dev.configured.includes(b.name) || rowIds.has(b.id)).map((b) => b.id));
      acc.fetchedAt = frozen!.frozenAt;
    }
  }
  // 页面级（全部设备）：这一版 + 上一版在线的那几天（上一版在同一个地址时）
  pending.push(
    cachedQuery(ctx, p, pageId, "page_insight", { pageUrls: [tvUrl], timeRange: timeRange(from, to), ...conv }, null).then(({ value, at }) => {
      rejectUnknownGoal(value, q.goal);
      seen(at);
      acc.page = pageMetricsOf(value, q.goal);
    }),
  );
  const prevSpan = before ? liveSpan(Number(before.publishedAt), Number(tv.publishedAt), now(), tz) : null;
  const prevSameUrl = !!before?.liveUrl && ptengineUrlKey(before.liveUrl) === ptengineUrlKey(tvUrl);
  if (before && prevSameUrl)
    pending.push(
      cachedQuery(ctx, p, pageId, "page_insight", { pageUrls: [tvUrl], timeRange: timeRange(prevSpan!.from, prevSpan!.to), ...conv }, null).then(({ value }) => {
        acc.prevPage = pageMetricsOf(value, q.goal);
      }),
    );
  await Promise.all(pending);
  // 取到了就说明开通了新版分析（与只读探测同两列；没变不写）
  await noteV5Status(ws, p.row, "enabled");

  // 上一版的区块数据（冻结的）：是它最近这段在线、而且在现在这个地址上的才拿来比
  const prevFrozenRaw = before ? await readJson<FrozenBlockMetrics>(ws, before.blockMetricsSha) : null;
  const prevFrozen = prevFrozenRaw?.devices && prevFrozenRaw.since === Number(before!.publishedAt) && ptengineUrlKey(prevFrozenRaw.url) === ptengineUrlKey(tvUrl) ? prevFrozenRaw : null;
  const prevRows = new Map((prevFrozen?.devices?.[q.device]?.rows ?? []).map((f) => [f.id, frozenValues(f, q.goal)]));

  const byId = acc.byId;
  const level: AnalysisLevel = byId ? "blocks" : "page";
  const blocks: BlockMetricsBlock[] = byId
    ? list.blocks.map((b) => {
        const m = byId.get(b.id) ?? null;
        const status: BlockStatus = !acc.tracked.has(b.id) ? "not_tracked" : !m || m.impressions <= 0 ? "no_data" : m.impressions < BLOCK_LOW_SAMPLE ? "low_sample" : "ok";
        return { id: b.id, name: b.name, section: b.section, isNew: !!prevIds && !prevIds.has(b.id), status, metrics: status === "no_data" || status === "not_tracked" ? null : m, previous: prevRows.get(b.id) ?? null };
      })
    : [];
  const withData = blocks.filter((b) => b.metrics).map((b) => b.metrics!);
  const pageNow = acc.page;
  return {
    state,
    level,
    fallback: level === "blocks" ? null : acc.fallback,
    version: tv.version,
    device: q.device,
    range,
    goal: q.goal,
    blocks,
    average: averageOf(withData),
    page: pageNow,
    previous: before ? { version: before.version, from: prevSpan!.from, to: prevSpan!.to, overlap: prevSpan!.overlap, page: acc.prevPage, average: averageOf([...prevRows.values()]), frozenAt: prevFrozen ? prevFrozen.frozenAt : null } : null,
    draftChanged: state.draftChanged,
    insufficient: level === "blocks" ? withData.every((m) => m.impressions < BLOCK_LOW_SAMPLE) : (pageNow?.pv ?? 0) < BLOCK_LOW_SAMPLE,
    fetchedAt: acc.fetchedAt,
  };
}

// ── 冻结上一版的区块数据（blocks.ts runBlockConfig 在覆盖 / 离开旧配置前调） ─────────────────────────────────

/**
 * 冻结遇到可重试的错误、还没到次数上限：调用方（lp_block_config）这次不覆盖、不清理，按任务 payload 的 fails 退避后带 attempt = fails 再调。
 * 到上限时冻结自己记 unavailable: "transient_exhausted" 并正常返回，调用方接着写新配置（不让上一版的数据挡住新版上线）。
 */
export class FreezeTransient extends Error {
  constructor(readonly upstream: unknown) {
    super("区块数据暂时没冻结成，稍后重试");
    this.name = "FreezeTransient";
  }
}
/** 冻结一起带上的转化目标最多几个（每个目标 Ptengine 要多跑一条 CV 查询） */
const FREEZE_GOALS_MAX = 20;
/** Kumi 表单提交的事件名：同名的转化目标排在最前 */

/** 错误能不能重试（Ptengine 信封的 retry 判断见 source.ts upstreamRetry；连不上 / 超时 / 限流 / 名额满可以；别的不用） */
function retryOf(e: unknown): "yes" | "once" | "no" {
  if (!(e instanceof ApiError)) return "yes";
  if (e.code === "ptengine_query_failed") return ((e.details as { retry?: "yes" | "once" | "no" } | undefined)?.retry ?? "no") as "yes" | "once" | "no";
  return e.status === 429 || e.status >= 500 ? "yes" : "no";
}

/** 档案的转化目标（List-Catalog kind=goals），Kumi 表单提交在前、最多 FREEZE_GOALS_MAX 个；取不到时给原因 */
/** 档案的转化目标（List-Catalog kind=goals，与界面的目标列表同一个接口）；取不到时 unavailable 写原因 */
export async function profileGoalList(ctx: Context, p: LoadedProfile): Promise<{ goals: { id: string; name: string }[]; unavailable?: string }> {
  try {
    const { callProfileJson } = await import("../integrations/ptengine/proxy.ts");
    const r = await callProfileJson(ctx, p, { kind: "rest", method: "POST", path: "/api/v1/data-query/catalog", body: { profile_id: p.row.sid, kind: "goals", params: {} } });
    const j = r.json as { status?: unknown; goals?: unknown; error?: { code?: unknown } } | null;
    if (r.status >= 300 || j?.status !== "success" || !Array.isArray(j.goals)) return { goals: [], unavailable: String(j?.error?.code ?? `http_${r.status}`).slice(0, 64) };
    return { goals: (j.goals as { goal_id?: unknown; id?: unknown; name?: unknown }[]).map((g) => ({ id: String(g?.goal_id ?? g?.id ?? ""), name: String(g?.name ?? "") })).filter((g) => GOAL_RE.test(g.id)) };
  } catch (e) {
    return { goals: [], unavailable: (e instanceof ApiError ? String(e.code ?? e.status) : "error").slice(0, 64) };
  }
}

/**
 * 这一页算转化率用的目标（与界面 usePageGoal 同一套 defaultGoal）：页面设置里存的还在档案目标里就用它，否则档案的 kumi_form_submit；
 * 看不到档案或取不到目标列表时退回存着的那个（Ptengine 认不出会回 invalid_goal）。
 */
export async function pageGoalFor(ctx: Context, pageId: string, saved: string | null): Promise<string | null> {
  const r = await resolve(ctx, pageId);
  if (!r.profile) return saved;
  const g = await profileGoalList(ctx, r.profile);
  return g.unavailable ? saved : defaultGoal(g.goals, saved);
}

async function freezeGoals(ctx: Context, p: LoadedProfile): Promise<{ goals: string[]; unavailable?: string }> {
  {
    const got = await profileGoalList(ctx, p);
    if (got.unavailable) return { goals: [], unavailable: got.unavailable };
    const list = [...got.goals];
    list.sort((a, b) => Number(b.name === KUMI_FORM_SUBMIT) - Number(a.name === KUMI_FORM_SUBMIT));
    return { goals: list.slice(0, FREEZE_GOALS_MAX).map((g) => g.id) };
  }
}

/**
 * 把 cfg（写进 Ptengine 的那一版）的区块数据冻结到那一版的 blockMetricsSha：PC、手机各取一次 page_block_metrics（带档案的转化目标），存原始计数，
 * 块名按那份配置快照对回块 id。日期是那一版这段在线的日子（liveSpan）。按「版本 + 这段在线的起点（publishedAt）」认：已冻结的同一段不再取；
 * 同一版回滚后再上线（起点变了）重新冻结、覆盖旧的。
 * - 档案要重新连接（库里已标、或取数时凭证被拒）：记 unavailable: "reconnect"、不抛（调用方的写入也会停在 reconnect、不覆盖）；这个原因不算定论，连上后再冻结。
 * - 调用方（blocks.ts runBlockConfig）按 writtenVersion / writtenConfigSha 认「Ptengine 里放着的上一版」再调；可以带 attempt = 任务的连续失败次数，
 *   不带时按第一次算（INTERNAL_ERROR 也会抛，由调用方的次数上限放行）。
 * - 可重试的错误（连不上、超时、限流、Ptengine UPSTREAM_ERROR / TIMEOUT / LLM_ERROR，或信封 retryable: true；INTERNAL_ERROR 只重试一次）：
 *   没到上限（attempt + 1 < MEASURE_FAILS_MAX）抛 FreezeTransient；到了记 unavailable: "transient_exhausted" 并返回。
 * - 取不了的（未开通新版分析、参数错误等）：记 unavailable 原因并返回。调用方据此放行写入。
 */
export async function freezeVersionMetrics(workspaceId: string, cfg: Pick<LandingPageBlockConfigRow, "pageId" | "version" | "profileAssetId" | "sid" | "url" | "configSha">, o: { attempt?: number } = {}): Promise<void> {
  const v = await repo(LandingPageVersions).findOneBy({ pageId: cfg.pageId, version: cfg.version, workspaceId });
  if (!v || v.publishedAt == null) return;
  const since = Number(v.publishedAt);
  const old = await readJson<FrozenBlockMetrics>(workspaceId, v.blockMetricsSha);
  // 同一段已冻结过就不再取；只有「当时档案要重新连接」不算定论（配置也没被覆盖），连上后再冻结
  if (old && old.since === since && old.unavailable !== "reconnect") return;
  const sys = sysCtx(workspaceId);
  const p = await loadProfile(sys, cfg.profileAssetId, "view").catch(() => null);
  const tz = p?.row.timeZone || "UTC";
  const versions = await liveVersions(workspaceId, cfg.pageId);
  const next = versions.find((x) => Number(x.publishedAt) > since && x.version !== v.version);
  const span = liveSpan(since, next ? Number(next.publishedAt) : null, now(), tz);
  const base = { v: 1 as const, version: v.version, sid: cfg.sid, url: cfg.url, since, ...span, frozenAt: now(), goals: [] as string[] };
  const store = async (f: FrozenBlockMetrics) => {
    const { sha } = await putBlob(workspaceId, JSON.stringify(f));
    // 条件写：期间别的节点已经写过同一段就不覆盖
    const q = repo(LandingPageVersions).createQueryBuilder().update().set({ blockMetricsSha: sha }).where(`"pageId" = :p AND version = :v`, { p: cfg.pageId, v: v.version });
    if (v.blockMetricsSha) q.andWhere(`"blockMetricsSha" = :old`, { old: v.blockMetricsSha });
    else q.andWhere(`"blockMetricsSha" IS NULL`);
    await q.execute();
  };
  // 档案要重新连接：记下原因、不抛（调用方的写入也会停在 reconnect、不覆盖；连上后再冻结，见上）
  if (p && (p.row.status !== "connected" || !p.row.secret)) return store({ ...base, unavailable: "reconnect" });
  const snap = await readJson<BlockConfigSnapshot>(workspaceId, cfg.configSha);
  if (!p || p.row.sid !== cfg.sid || !snap?.devices) return store({ ...base, unavailable: !p || p.row.sid !== cfg.sid ? "profile_gone" : "no_geometry" });
  const attempt = Math.max(0, Math.floor(o.attempt ?? 0));
  try {
    const goals = await freezeGoals(sys, p);
    const devices = {} as NonNullable<FrozenBlockMetrics["devices"]>;
    for (const device of ["pc", "phone"] as const) {
      const r = await profileQuery(sys, p, "page_block_metrics", { pageUrls: [cfg.url], deviceType: [device], timeRange: timeRange(span.from, span.to), ...(goals.goals.length ? { conversions: goals.goals } : {}) });
      const idByName = new Map(snap.devices[SNAPSHOT_DEVICE[device]].blocks.map((b) => [b.name, b.id]));
      devices[device] = {
        configured: [...configuredNames(r, device)].filter((n) => idByName.has(n)),
        rows: [...frozenRowsByName(r, goals.goals)].filter(([n]) => idByName.has(n)).map(([n, f]) => ({ id: idByName.get(n)!, ...f })),
      };
    }
    await store({ ...base, goals: goals.goals, ...(goals.unavailable ? { goalsUnavailable: goals.unavailable } : {}), devices });
  } catch (e) {
    if (e instanceof ApiError && e.code === "ptengine_reconnect") return store({ ...base, unavailable: "reconnect" });
    const retry = retryOf(e);
    if ((retry === "yes" && attempt + 1 < MEASURE_FAILS_MAX) || (retry === "once" && attempt === 0)) throw new FreezeTransient(e);
    const upstream = e instanceof ApiError ? String((e.details as { upstream?: unknown } | undefined)?.upstream ?? "") : "";
    const code = retry !== "no" ? "transient_exhausted" : e instanceof ApiError ? upstream || String(e.code ?? e.status) : "error";
    if (e instanceof ApiError && e.code === "ptengine_v5_off") await noteV5Status(workspaceId, p.row, "not_enabled");
    log.warn("[landing-pages] 上一版的区块数据没能冻结", { pageId: cfg.pageId, version: v.version, code, attempt });
    await store({ ...base, unavailable: code.slice(0, 64) });
  }
}

// ── 重新写区块配置（发布人没有档案权限 / 写失败 / 开关打开后补一次） ─────────────────────────────────

/**
 * 以调用者的身份重新排一次区块配置（POST /api/landing-pages/:id/block-config/retry）：要登录（不收 API Key）、编辑者以上、对页面与档案都有 edit；
 * 只在 blocks_denied / blocks_failed / 需要触发的 blocks_pending 时排，其余原样返回状态。写入本身仍由后台任务做（并审计）。
 */
export async function retryBlockConfig(ctx: Context, pageId: string): Promise<AnalysisState> {
  if (ctx.apiKeyId) fail(403, "写 Ptengine 档案需要登录使用，不接受 API Key");
  requireEdit(ctx);
  await getAsset(asUser(ctx), String(pageId ?? ""), { need: "edit", kinds: ["landing_page"], withData: false });
  const r = await resolve(ctx, pageId);
  const s = r.state;
  if (!(s.state === "blocks_denied" || s.state === "blocks_failed" || (s.state === "blocks_pending" && !s.pending))) return s;
  await loadProfile(ctx, r.profile!.asset.id, "edit");
  await queueBlockConfig(ctx, pageId);
  const { kickScheduler } = await import("../engine/scheduler.ts");
  kickScheduler();
  return (await resolve(ctx, pageId)).state;
}

// ── A/B 测试：区块成绩按版本切（计划 Task 23；设计 §4.3「区块成绩」）─────────────────────────────────

/**
 * 两个版本各自的区块成绩：page_block_metrics 带 experienceId + versionIds（backend data-query README「page_block_metrics … 可选 experienceId(+versionIds) 按实验版本拆分，
 * 每个版本读自己的 page_config_index.engage_version 配置桶、只统计该版本曝光过的 PV」；composite-query landing-page-analysis/experience-version-scope.ts：
 * 对照组读页面本身的配置桶 ''，INLINE 的版本 B 读以它的版本编号为键的配置桶），行前置 versionId。
 * 对照组的块名按页面这一版写进去的配置快照（landing_page_block_configs.writtenConfigSha）对回 data-pt-block，版本 B 的按 Kumi 写进版本 B 配置桶的快照（ab_tests.variantBlocksSha，
 * blocks.ts syncVariantBlockConfig）。两台设备都取（同一份 5 分钟缓存），给曝光多的那台；差最大的、两边曝光都够 100 的那块当标题。
 * 只是解释层：没接上 / 版本 B 还没有配置 / 没取到都只返回状态，不伪造数字。
 */
export async function variantBlockMetrics(
  ctx: Context,
  row: { id: string; pageId: string; variantBlocksSha?: string | null },
  detail: { id: string; versions: { id: string; control: boolean }[] },
  range: { start: string; end: string },
): Promise<import("../../shared/abtests/report.ts").AbBlockExplain> {
  type Explain = import("../../shared/abtests/report.ts").AbBlockExplain;
  const none = (state: Explain["state"]): Explain => ({ state, device: null, rows: [], headline: null });
  const r = await resolve(ctx, row.pageId);
  if (r.state.level !== "blocks" || !r.profile || !r.config?.writtenConfigSha || !r.page.publishedUrl) return none("not_tracked");
  const control = detail.versions.find((v) => v.control);
  const b = detail.versions.find((v) => !v.control);
  if (!control || !b) return none("unavailable");
  if (!row.variantBlocksSha) return none("no_variant_config");
  const ws = ctx.workspaceId;
  const cSnap = await readJson<BlockConfigSnapshot>(ws, r.config.writtenConfigSha);
  const bSnap = await readJson<BlockConfigSnapshot>(ws, row.variantBlocksSha);
  if (!cSnap?.devices || !bSnap?.devices) return none("no_variant_config");
  const geometry = `${r.config.writtenConfigSha}|${row.variantBlocksSha}`;
  const list = r.version ? ((await versionBlocks(r.version))?.blocks ?? []) : [];
  const nameOfId = new Map([...list.map((x) => [x.id, x.name] as const), ...bSnap.blocks.map((x) => [x.id, x.name] as const)]);
  const order = [...list.map((x) => x.id), ...bSnap.blocks.map((x) => x.id).filter((id) => !list.some((x) => x.id === id))];
  const perDevice = await Promise.all(
    (["pc", "phone"] as const).map(async (device) => {
      const { value } = await cachedQuery(ctx, r.profile!, row.pageId, "page_block_metrics", { pageUrls: [r.page.publishedUrl!], deviceType: [device], timeRange: timeRange(range.start, range.end), experienceId: detail.id, versionIds: [control.id, b.id] }, geometry);
      const iVer = value.columns.indexOf("versionId");
      const split = (versionId: string): ProfileQueryResult => ({ ...value, rows: value.rows.filter((x) => Array.isArray(x) && String(x[iVer]) === versionId) });
      const idsOf = (snap: BlockConfigSnapshot) => new Map((snap.devices?.[SNAPSHOT_DEVICE[device]]?.blocks ?? []).map((x) => [x.name, x.id]));
      const toIds = (byName: Map<string, BlockMetricValues>, ids: Map<string, string>) => new Map([...byName].filter(([n]) => ids.has(n)).map(([n, m]) => [ids.get(n)!, m]));
      const c = iVer < 0 ? new Map<string, BlockMetricValues>() : toIds(blockRowsByName(split(control.id), null), idsOf(cSnap));
      const v = iVer < 0 ? new Map<string, BlockMetricValues>() : toIds(blockRowsByName(split(b.id), null), idsOf(bSnap));
      const total = [...c.values()].reduce((n, m) => n + m.impressions, 0);
      return { device, c, v, total };
    }),
  );
  const pick = perDevice.reduce((a, x) => (x.total > a.total ? x : a));
  if (!pick.c.size && !pick.v.size) return { ...none("ready"), device: pick.device };
  const rows: Explain["rows"] = order
    .filter((id) => pick.c.has(id) || pick.v.has(id))
    .map((id) => {
      const c = pick.c.get(id);
      const v = pick.v.get(id);
      return {
        blockId: id,
        name: nameOfId.get(id) ?? id,
        control: c ? { impressions: c.impressions, exitRate: c.exitRate } : null,
        b: v ? { impressions: v.impressions, exitRate: v.exitRate } : null,
        exitDelta: c && v && c.impressions > 0 && v.impressions > 0 ? Math.round((v.exitRate - c.exitRate) * 1000) / 10 : null,
      };
    });
  const strong = rows.filter((x) => x.exitDelta !== null && x.control!.impressions >= BLOCK_LOW_SAMPLE && x.b!.impressions >= BLOCK_LOW_SAMPLE);
  const top = strong.reduce<(typeof strong)[number] | null>((a, x) => (!a || Math.abs(x.exitDelta!) > Math.abs(a.exitDelta!) ? x : a), null);
  return { state: "ready", device: pick.device, rows, headline: top && top.exitDelta !== 0 ? { blockId: top.blockId, name: top.name, delta: top.exitDelta! } : null };
}
