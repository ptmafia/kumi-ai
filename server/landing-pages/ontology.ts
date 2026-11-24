/**
 * 落地页进本体（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「本体」、§14-4 同一套做法）。
 *
 * - 类型：发布时（发布人是登录的编辑者）确保公共本体里有原生类型「落地页」(landing_page) 与「落地页每日数据」(landing_page_daily_stats，
 *   按页面关联「落地页」)，照 server/forms/ontology.ts：已发布就不动；发布人能发布公共本体就直接发布这一项，否则写进草稿等能发布的人发布。
 *   本体里已有同键的原生类型就复用（写入时只填它有的属性）。每日数据不用 landing_page_daily 这个键：GA4 数据包已经用它表示「每日落地页访问」（数据源类型，不能写）。
 * - 写对象：发布 / 下线 / 改地址后写「落地页」（名称、地址、当前版本、发布时间、是否在线、托管方式、域名、所属站点、转化目标）；
 *   写法区分「不动」（undefined）与「清空」（null）：下线、离开客户域名后托管方式 / 域名 / 站点等清掉，不留旧值。
 *   所属站点存 Ptengine 档案的 sid（site，与本体多站点设计 2026-11-22-ontology-multi-site.md 的站点实体 site.site_id 同一个键，将来直接按外键关系连上），
 *   档案名只用于显示（site_name）；域名换档案、档案改名后由后台任务 lp_onto_rewrite 重写受影响页面的对象（可恢复，scheduleRewrite）。
 *   信标按节流把当天的打开 / 点击 / 提交写成「落地页每日数据」（类型已发布、是原生类型才写；幂等：对象 id 由页面 + 日期定）。
 * - 广告落地页匹配（adMatchFor）：本体里已存的对象有「链接」属性与已发布地址同主机同路径时，算对上了；没有就不返回（界面不显示这一行）。
 */
import { randomUUID } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { Assets, LandingPages, LandingPageStats, OntoObjects, PtengineProfiles } from "../db/entities.ts";
import { log } from "../log";
import { ExpiringMap } from "../rate-window.ts";
import { onInvalidate } from "../cluster/invalidate.ts";
import type { Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import type { LinkDef, ObjectTypeDef, OntologyDef, PropertyDef } from "../../shared/ontology/types.ts";
import { keyOf, objectId } from "../../shared/ontology/ids.ts";
import type { LandingPageAdMatch } from "../../shared/landing-pages/api.ts";
import { settingsOf } from "./service.ts";
import { AB_PAGE_LINK, AB_TEST_TYPE, abTestPageLink, BLOCK_PAGE_LINK, BLOCK_TYPE, blockPageLink, ONSITE_PAGE_LINK, ONSITE_TYPE, onsitePageLink } from "../ontology/packs/ptengine.ts";

export const PAGE_TYPE = "landing_page";
export const DAILY_TYPE = "landing_page_daily_stats";
const DAILY_LINK = "landing_page_daily_stats_page";

const sysCtx = (workspaceId: string): Context => ({ workspaceId, userId: "", role: "owner", system: true });

const p = (locale: Locale, name: string, type: PropertyDef["type"], title: string, description: string, extra: Partial<PropertyDef> = {}): PropertyDef => ({ name, title: translate(locale, title), description: translate(locale, description), type, ...extra });

export function pageType(locale: Locale = "zh"): ObjectTypeDef {
  const T = (s: string) => translate(locale, s);
  return {
    name: PAGE_TYPE,
    title: T(msg("落地页")),
    synonyms: [T(msg("落地页")), "landing page", "ランディングページ", "LP"],
    description: T(msg("用 Kumi 做的落地页：叫什么、发布在哪个地址（客户自己的域名或 Kumi 地址）、访问数据计入哪个站点（Ptengine 档案）、线上是第几版、什么时候发布的、转化目标是什么。")),
    kind: "entity",
    origin: "native",
    storage: "stored",
    primaryKey: ["page_id"],
    titleProperty: "name",
    properties: [
      p(locale, "page_id", "identifier", msg("落地页编号"), msg("落地页在 Kumi 资产库里的编号。"), { required: true }),
      p(locale, "name", "text", msg("名称"), msg("落地页的名字。"), { required: true, index: true }),
      p(locale, "url", "link", msg("url::地址"), msg("落地页发布后的网址。")),
      p(locale, "version", "number", msg("当前版本"), msg("线上的是第几版。"), { min: 0 }),
      p(locale, "published_at", "datetime", msg("发布时间"), msg("最近一次发布的时间。")),
      p(locale, "online", "boolean", msg("是否在线"), msg("页面现在能不能打开（下线后为否）。")),
      p(locale, "host", "text", msg("托管方式"), msg("页面发在哪：客户自己的域名（domain）、Kumi 托管（kumi），或工作空间的应用发布地址（edge）。")),
      p(locale, "domain", "text", msg("域名"), msg("页面发布所在的客户域名（例如 lp.brand.com）；发在 Kumi 地址时为空。"), { index: true }),
      p(locale, "site_name", "text", msg("所属站点"), msg("页面所在域名归属的站点（Ptengine 档案）的名字：这个页面的访问数据计入这个站点。发在 Kumi 地址或已下线时为空。")),
      p(locale, "site", "identifier", msg("站点编号"), msg("所属站点在 Ptengine 里的档案编号（技术细节，按站点筛选、关联时用）。"), { index: true }),
      p(locale, "goal", "text", msg("转化目标"), msg("这个落地页希望访客做什么（例如领取试用装、预约）。")),
    ],
  };
}

export function dailyType(locale: Locale = "zh"): ObjectTypeDef {
  const T = (s: string) => translate(locale, s);
  return {
    name: DAILY_TYPE,
    title: T(msg("落地页每日数据")),
    synonyms: [T(msg("落地页每日数据")), T(msg("落地页数据")), "landing page stats", "LP データ"],
    description: T(msg("Kumi 落地页每天的打开、CTA 点击与表单提交次数（页面里的数据信标记的数）。")),
    kind: "event",
    origin: "native",
    storage: "stored",
    primaryKey: ["page_id", "day"],
    titleProperty: "page_name",
    timeProperty: "day",
    properties: [
      p(locale, "page_id", "identifier", msg("落地页编号"), msg("落地页在 Kumi 资产库里的编号。"), { required: true, index: true }),
      p(locale, "page_name", "text", msg("落地页"), msg("落地页的名字。"), { required: true, index: true }),
      p(locale, "day", "date", msg("日期"), msg("哪一天（工作空间时区）。"), { required: true }),
      p(locale, "views", "number", msg("打开"), msg("这一天页面被打开的次数。"), { min: 0 }),
      p(locale, "clicks", "number", msg("CTA 点击"), msg("这一天带埋点名的按钮 / 链接被点击的次数。"), { min: 0 }),
      p(locale, "submits", "number", msg("表单提交"), msg("这一天页面里的 Kumi 表单被提交的次数。"), { min: 0 }),
    ],
  };
}

function dailyLink(locale: Locale): LinkDef {
  return { name: DAILY_LINK, from: DAILY_TYPE, to: PAGE_TYPE, title: translate(locale, msg("落地页")), inverseTitle: translate(locale, msg("每日数据")), cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["page_id"], to: ["page_id"] } };
}

const withType = (def: OntologyDef, type: ObjectTypeDef, link?: LinkDef, locale: Locale = "zh"): OntologyDef => {
  const types = def.types.some((t) => t.name === type.name) ? def.types : [...def.types, type];
  let links = !link || def.links.some((l) => l.name === link.name) || !def.types.concat(type).some((t) => t.name === link.to) ? def.links : [...def.links, link];
  // 本体里已有 Ptengine 数据包的「落地页区块」：连上「落地页」（区块按落地页编号对应到它所在的页面）
  if (types.some((t) => t.name === PAGE_TYPE) && types.some((t) => t.name === BLOCK_TYPE) && !links.some((l) => l.name === BLOCK_PAGE_LINK)) links = [...links, blockPageLink((s) => translate(locale, s))];
  // Ptengine 数据包 v4 的「A/B 测试」：同样连上「落地页」
  if (types.some((t) => t.name === PAGE_TYPE) && types.some((t) => t.name === AB_TEST_TYPE) && !links.some((l) => l.name === AB_PAGE_LINK)) links = [...links, abTestPageLink((s) => translate(locale, s))];
  // Ptengine 数据包 v6 的「站内触达」：同样连上「落地页」
  if (types.some((t) => t.name === PAGE_TYPE) && types.some((t) => t.name === ONSITE_TYPE) && !links.some((l) => l.name === ONSITE_PAGE_LINK)) links = [...links, onsitePageLink((s) => translate(locale, s))];
  return { ...def, types, links };
};

/** 公共本体里确保两个类型；published = 都已发布（能写对象了）。没有编辑权限时什么都不改 */
export async function ensureLandingPageTypes(ctx: Context, locale: Locale = "zh"): Promise<{ published: boolean; reason?: string }> {
  const { ensureCore, getOntology, ontologyData, canPublishOf } = await import("../ontology/defs.ts");
  const { publishDefinition } = await import("../ontology/publish.ts");
  const { updateDraft } = await import("../ontology/auto-apply.ts");
  const { ApiError } = await import("../store");
  let reason: string | undefined;
  for (const [type, link] of [[pageType(locale)], [dailyType(locale), dailyLink(locale)]] as [ObjectTypeDef, LinkDef?][]) {
    let a: Awaited<ReturnType<typeof getOntology>>;
    try {
      await ensureCore(ctx, locale);
      a = await getOntology(ctx, "core", { need: "edit" });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return { published: false, reason: "cannot_edit" };
      throw e;
    }
    const data = ontologyData(a);
    if (data.published?.types.some((t) => t.name === type.name && !t.retired)) continue;
    const toDraft = async (r: string) => {
      await updateDraft(ctx, a.id, (d) => withType(d, type, link, locale));
      reason ??= r;
    };
    if (!data.published || !data.v) await toDraft("not_published");
    else if (!canPublishOf("core", a.permission)) await toDraft("cannot_publish");
    else
      try {
        await publishDefinition(ctx, a.id, { definition: { ...withType(data.published, type, link, locale), build: data.draft?.build }, keepDraft: (cur) => withType(cur, type, link, locale), kind: "auto_apply", expectV: data.v });
      } catch (e) {
        if (e instanceof ApiError && (e.code === "publish_blocked" || e.code === "conflict")) await toDraft("blocked");
        else throw e;
      }
  }
  return reason ? { published: false, reason } : { published: true };
}

// ── 写对象 ─────────────────────────────────────────────────────────────

type Env = { ctx: Context; rt: Awaited<ReturnType<typeof import("../ontology/catalog.ts").loadInstanceRuntime>>; types: Map<string, ObjectTypeDef> };

/** 现在能写的原生类型（已发布）；都没有时 null */
async function envOf(workspaceId: string): Promise<Env | null> {
  const { loadInstanceRuntime, catalogOf } = await import("../ontology/catalog.ts");
  const rt = await loadInstanceRuntime(workspaceId);
  const cat = catalogOf(rt);
  const types = new Map<string, ObjectTypeDef>();
  for (const name of [PAGE_TYPE, DAILY_TYPE]) {
    const t = cat.types.get(name);
    if (t && t.def.origin === "native") types.set(name, t.def);
  }
  return types.size ? { ctx: sysCtx(workspaceId), rt, types } : null;
}

/**
 * 只留类型里有的属性；undefined = 不动（不写这一项），null / 空串 = 清空（写成 null，updateObject 按 patch 删掉这一项）
 */
function fit(t: ObjectTypeDef, value: Record<string, unknown>): Record<string, unknown> {
  const names = new Set(t.properties.filter((x) => !x.retired).map((x) => x.name));
  return Object.fromEntries(Object.entries(value).filter(([k, v]) => names.has(k) && v !== undefined).map(([k, v]) => [k, v === "" ? null : v]));
}

const filled = (v: Record<string, unknown>) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null));

/**
 * 写一个对象：没有就建（清空的项不写），有就只改变了的属性（清空 = 现在有值、要变成没有）。
 * onlyExisting：只改已有的对象，没有不建（后台重写用：页面从没进过本体的不因为换档案而多出一个对象）
 */
async function upsert(env: Env, typeName: string, value: Record<string, unknown>, o: { onlyExisting?: boolean } = {}): Promise<void> {
  const def = env.types.get(typeName);
  if (!def) return;
  const v = fit(def, value);
  const key = keyOf(def, filled(v));
  if (key === null) return;
  const workspaceId = env.ctx.workspaceId;
  const oid = objectId(workspaceId, typeName, key);
  const { insertObject, updateObject } = await import("../ontology/objects.ts");
  const row = await repo(OntoObjects).findOne({ where: { workspaceId, id: oid }, select: { id: true, value: true, deletedAt: true } });
  if (!row || (row.deletedAt !== null && row.deletedAt !== undefined)) {
    if (!o.onlyExisting) await insertObject(env.ctx, env.rt, typeName, filled(v));
    return;
  }
  let cur: Record<string, unknown> = {};
  try {
    cur = JSON.parse(row.value) as Record<string, unknown>;
  } catch {
    /* 坏数据按全改 */
  }
  const changed = Object.fromEntries(Object.entries(v).filter(([k, x]) => (x === null ? cur[k] !== undefined && cur[k] !== null : cur[k] !== x)));
  if (Object.keys(changed).length) await updateObject(env.ctx, env.rt, oid, changed);
}

/**
 * 写一批 Kumi 原生类型的对象（与「落地页每日数据」同一种写法：对象编号由主键定、只改变了的属性、类型还没发布或不是原生类型就跳过）。
 * A/B 测试的「A/B 测试」「测试版本」「测试日成绩」（server/abtests/ontology.ts）也走这里。返回写了的类型。
 */
export async function upsertNativeObjects(workspaceId: string, items: { type: string; value: Record<string, unknown> }[]): Promise<Set<string>> {
  const { loadInstanceRuntime, catalogOf } = await import("../ontology/catalog.ts");
  const rt = await loadInstanceRuntime(workspaceId);
  const cat = catalogOf(rt);
  const types = new Map<string, ObjectTypeDef>();
  for (const { type } of items) {
    const t = cat.types.get(type);
    if (t && t.def.origin === "native" && t.def.storage === "stored") types.set(type, t.def);
  }
  const env: Env = { ctx: sysCtx(workspaceId), rt, types };
  for (const it of items) if (types.has(it.type)) await upsert(env, it.type, it.value);
  return new Set(types.keys());
}

/**
 * 「落地页」对象（发布、下线、改地址后；域名换档案 / 档案改名后由 lp_onto_rewrite 带 onlyExisting 重写）。
 * 每一项都给值：不在线、不在客户域名上时托管方式 / 域名 / 站点写 null（清空旧值）。
 */
export async function writePageObject(workspaceId: string, pageId: string, o: { onlyExisting?: boolean } = {}): Promise<void> {
  const env = await envOf(workspaceId);
  if (!env?.types.has(PAGE_TYPE)) return;
  const row = await repo(LandingPages).findOneBy({ id: pageId, workspaceId });
  const asset = await repo(Assets).findOne({ where: { id: pageId }, select: { id: true, name: true } });
  if (!row || !asset) return;
  // 发在客户域名上：域名与它所属的站点（Ptengine 档案：存 sid；名字只用于显示，档案在回收站里时不显示名字）
  const { domainPlacementOf } = await import("./service.ts");
  const place = row.publishedVersion ? await domainPlacementOf(row) : null;
  let site: string | null = null;
  let siteName: string | null = null;
  if (place?.profileAssetId) {
    const pr = await repo(PtengineProfiles).findOne({ where: { id: place.profileAssetId, workspaceId }, select: { id: true, sid: true } });
    const pa = pr ? await repo(Assets).findOne({ where: { id: pr.id, workspaceId }, select: { id: true, name: true, deletedAt: true } }) : null;
    site = pr?.sid ?? null;
    siteName = pa && !pa.deletedAt ? pa.name : null;
  }
  const { hostToUnicode } = await import("../../shared/domains/host.ts");
  await upsert(
    env,
    PAGE_TYPE,
    {
      page_id: row.id,
      name: asset.name,
      url: row.publishedUrl,
      version: row.publishedVersion,
      published_at: row.publishedVersion ? new Date(row.updatedAt).toISOString() : null,
      online: !!row.publishedVersion,
      host: row.publishedVersion ? (place ? "domain" : row.host === "edge" ? "edge" : "kumi") : null,
      domain: place ? hostToUnicode(place.host) : null,
      site,
      site_name: siteName,
      goal: settingsOf(row).goal,
    },
    o,
  );
}

// ── 域名换档案 / 档案改名后重写（可恢复） ─────────────────────────────────
// 定时任务 lp_onto_rewrite（键 = domain:<域名 id> 或 profile:<档案 id>）：在改档案的同一个事务里排（scheduleRewrite），崩溃 / 重启后由任意 worker 接着做；
// 每次排带新的序号（payload.seq），跑的过程中又被要求就放回空闲、稍后再跑一次（rerunDelayMs），不漏最后一次改动。

const REWRITE_JOB = "lp_onto_rewrite";

/** 排一次重写：域名换了档案（domainId）或档案改了名（profileId）。可以在事务里调 */
export async function scheduleRewrite(workspaceId: string, target: { domainId: string } | { profileId: string }): Promise<void> {
  const { ensureJob, schedulerNow } = await import("../engine/scheduler.ts");
  const key = "domainId" in target ? `domain:${target.domainId}` : `profile:${target.profileId}`;
  await ensureJob(workspaceId, REWRITE_JOB, key, schedulerNow(), { seq: randomUUID() });
  (await import("../db/data-source.ts")).afterCommit((await import("../engine/scheduler.ts")).kickScheduler);
}

/** 这个键下受影响的页面：域名上的页面 / 档案下所有域名上的页面 */
async function pagesFor(workspaceId: string, key: string): Promise<string[]> {
  const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  let domainIds: string[] = [];
  if (kind === "domain") domainIds = [id];
  else if (kind === "profile") {
    const { Domains } = await import("../db/entities.ts");
    domainIds = (await repo(Domains).find({ where: { workspaceId, profileAssetId: id }, select: { id: true } })).map((d) => d.id);
  }
  if (!domainIds.length) return [];
  const { In } = await import("typeorm");
  return (await repo(LandingPages).find({ where: { workspaceId, domainId: In(domainIds) }, select: { id: true } })).map((r) => r.id);
}

/** 登记定时任务种类 lp_onto_rewrite（server/index.ts 启动时调用；只有 worker 节点认领） */
export async function registerRewriteJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(REWRITE_JOB, {
    timeoutMs: 120_000,
    rerunDelayMs: 1_000,
    async handler(ctx, job) {
      for (const id of await pagesFor(ctx.workspaceId, job.key)) await writePageObject(ctx.workspaceId, id, { onlyExisting: true });
      return { nextRunAt: null };
    },
  });
}

/** 某一天的「落地页每日数据」对象 */
export async function writeDailyObject(workspaceId: string, pageId: string, day: string): Promise<void> {
  const env = await envOf(workspaceId);
  if (!env?.types.has(DAILY_TYPE)) return;
  const asset = await repo(Assets).findOne({ where: { id: pageId }, select: { id: true, name: true } });
  if (!asset) return;
  const rows = await repo(LandingPageStats).find({ where: { workspaceId, pageId, day } });
  const sum = (k: string) => rows.filter((r) => r.kind === k).reduce((n, r) => n + Number(r.count), 0);
  await upsert(env, DAILY_TYPE, { page_id: pageId, page_name: asset.name, day, views: sum("view"), clicks: sum("click"), submits: sum("submit") });
}

/** 发布后：确保类型（Ptengine 数据包旧了顺带升级）、写「落地页」，补写最近 30 天的每日数据。失败只记日志 */
export async function onPagePublished(ctx: Context, pageId: string, locale: Locale): Promise<void> {
  try {
    await ensureLandingPageTypes(ctx, locale);
  } catch (e) {
    log.warn("[landing-pages] 确保本体类型失败", { err: e instanceof Error ? e.message : String(e) });
  }
  // 本体里的 Ptengine 数据包是旧版本：顺带升级（v3 带「落地页区块」；只增不删，已有指标不动，default-core.ts upgradePlatformPack）
  await (await import("../ontology/default-core.ts")).upgradePlatformPack(ctx, "ptengine", locale);
  await writePageObject(ctx.workspaceId, pageId);
  await backfillDaily(ctx.workspaceId, pageId);
}

/** 补写最近 30 天（有数据的日子）的「落地页每日数据」 */
async function backfillDaily(workspaceId: string, pageId: string): Promise<void> {
  const days = await repo(LandingPageStats).createQueryBuilder("s").select("DISTINCT s.day", "day").where(`s."workspaceId" = :ws AND s."pageId" = :p`, { ws: workspaceId, p: pageId }).orderBy("day", "DESC").limit(30).getRawMany<{ day: string }>();
  for (const d of days) await writeDailyObject(workspaceId, pageId, d.day);
}

// ── 打开时补写（类型发布晚于页面发布） ─────────────────────────────────

/** 已确认对象在的页面：1 分钟内不再查；同一页面同时只跑一次 */
const present = new ExpiringMap<{ until: number }>((v) => v.until);
const running = new Map<string, Promise<boolean>>();
const ensured = new ExpiringMap<{ until: number }>((v) => v.until);

/**
 * 页面在线、类型现在能写、本体里还没有这页的「落地页」对象时：写对象并补最近 30 天的每日数据（幂等：对象 id 由页面定）。
 * 打开落地页（GET /api/landing-pages/:id，编辑器、发布页、数据页都会读）时在后台调；类型还在本体草稿里时什么都不做，下次打开再看；
 * 本体里根本没有类型、打开的是编辑者时先替他确保类型（opener）。
 * 返回这次有没有补写（测试用）。
 */
export function catchUpOntology(workspaceId: string, pageId: string, opener?: Context): Promise<boolean> {
  const key = `${workspaceId}\n${pageId}`;
  if (present.get(key)) return Promise.resolve(false);
  const cur = running.get(key);
  if (cur) return cur;
  const job = (async () => {
    const row = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId }, select: { id: true, publishedVersion: true } });
    if (!row?.publishedVersion) return false;
    let env = await envOf(workspaceId);
    // 类型还不能写、打开的人是编辑者：替他确保类型（能发布本体就直接发布，否则进本体草稿；同一页面 10 分钟内只做一次）
    if (!env?.types.has(PAGE_TYPE) && opener && !opener.system && (opener.role === "owner" || opener.role === "editor") && !ensured.get(key)) {
      ensured.set(key, { until: Date.now() + 10 * 60_000 });
      if ((await ensureLandingPageTypes(opener).catch(() => ({ published: false }))).published) env = await envOf(workspaceId);
    }
    const def = env?.types.get(PAGE_TYPE);
    if (!env || !def) return false;
    const k = keyOf(def, { page_id: pageId });
    if (k === null) return false;
    const o = await repo(OntoObjects).findOne({ where: { workspaceId, id: objectId(workspaceId, PAGE_TYPE, k) }, select: { id: true, deletedAt: true } });
    if (o && (o.deletedAt === null || o.deletedAt === undefined)) {
      present.set(key, { until: Date.now() + 60_000 });
      return false;
    }
    await writePageObject(workspaceId, pageId);
    await backfillDaily(workspaceId, pageId);
    present.set(key, { until: Date.now() + 60_000 });
    return true;
  })().finally(() => running.delete(key));
  running.set(key, job);
  return job;
}

// ── 信标后的节流写入 ───────────────────────────────────────────────────
// 可恢复（设计 §13 原则 ⑤）：不再用进程内定时器，而是一条定时任务（scheduled_jobs，种类 lp_daily，键 = 页面 + 日期）：
// 第一次信标排在 30 秒后，之后的信标不再改时间（ensureJob 只会提前不会推后）；节点重启、被杀都不丢，由任意 worker 节点认领执行。
// 每次排都带一个新的随机序号（payload.seq）：执行过程中又来了信标，定时任务收尾时按 payload 条件删除删不掉，
// 就放回空闲、30 秒后再跑一次（server/engine/scheduler.ts 的 rerunDelayMs），不漏最后几次信标。

const DAILY_SYNC_DELAY_MS = (() => {
  const v = Number(process.env.LP_DAILY_SYNC_DELAY_MS);
  return Number.isFinite(v) && v >= 0 ? v : 30_000;
})();
const DAILY_JOB = "lp_daily";
/** 本节点排过、还没到点的（键 → 到点时刻）：没到点前再来的信标不用再写库，到点后的那次执行会读到它们 */
const scheduled = new ExpiringMap<{ until: number }>((v) => v.until);
/** 认领方的时钟可能比本节点快一点：离到点不到这么久就照常写库再排一次 */
const CLOCK_MARGIN_MS = 5_000;

/** 信标记了一次：30 秒内同一页面同一天只写一次本体 */
export async function scheduleDailySync(workspaceId: string, pageId: string, day: string): Promise<void> {
  const key = `${pageId}:${day}`;
  const now = Date.now();
  if (scheduled.get(`${workspaceId}\n${key}`)) return;
  const { ensureJob, getJob } = await import("../engine/scheduler.ts");
  await ensureJob(workspaceId, DAILY_JOB, key, now + DAILY_SYNC_DELAY_MS, { pageId, day, seq: randomUUID() });
  // 记下实际的到点时刻（别的节点可能排得更早；正在跑的不记——它可能已经读过计数）
  const job = await getJob(workspaceId, DAILY_JOB, key);
  if (job?.status === "idle" && job.nextRunAt - CLOCK_MARGIN_MS > now) scheduled.set(`${workspaceId}\n${key}`, { until: job.nextRunAt - CLOCK_MARGIN_MS });
}

/** 登记定时任务种类 lp_daily（server/index.ts 启动时调用；只有 worker 节点认领） */
export async function registerDailySyncJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(DAILY_JOB, {
    timeoutMs: 60_000,
    rerunDelayMs: DAILY_SYNC_DELAY_MS,
    async handler(ctx, job) {
      let p: { pageId?: string; day?: string } = {};
      try {
        p = JSON.parse(job.payload) as typeof p;
      } catch {
        /* 坏数据：丢掉 */
      }
      if (!p.pageId || !p.day) return { nextRunAt: null };
      await writeDailyObject(ctx.workspaceId, p.pageId, p.day).catch((e) => {
        log.warn("[landing-pages] 每日数据写进本体失败", { err: e instanceof Error ? e.message : String(e) });
        throw e;
      });
      return { nextRunAt: null };
    },
  });
}

/** 测试用：马上写完所有排着的（不等到点、不经认领） */
export async function flushDailySyncs(): Promise<void> {
  const { ScheduledJobs } = await import("../db/entities.ts");
  for (const j of await repo(ScheduledJobs).find({ where: { kind: DAILY_JOB } })) {
    const p = JSON.parse(j.payload) as { pageId: string; day: string };
    await writeDailyObject(j.workspaceId, p.pageId, p.day).catch((e) => log.warn("[landing-pages] 每日数据写进本体失败", { err: e instanceof Error ? e.message : String(e) }));
    await repo(ScheduledJobs).delete({ id: j.id });
  }
  scheduled.clear();
}

// ── 落地页区块（本体的实时类型「落地页区块」，Ptengine 数据包 v3 的读动作 List-Page-Blocks）───────────

/** 一次最多看多少个页面（区块数据接上了的在线页面，按最近更新排；超出时结果带说明「只看了最近 N 页」）：默认 50，KUMI_BLOCK_PAGES_MAX 可调 */
export function blockPagesMax(): number {
  const v = Number(process.env.KUMI_BLOCK_PAGES_MAX);
  return Number.isFinite(v) && v >= 1 ? Math.floor(v) : 50;
}
/**
 * 同时取几个页面的区块数据。每页两种设备、各 1–3 次 Ptengine 查询（都有 5 分钟缓存，跨节点失效）；冷缓存时的总量另受 Ptengine 代理的共享限流约束
 * （proxy.ts：每个工作空间每分钟 PTENGINE_PROXY_WORKSPACE_PER_MIN、每个档案 PTENGINE_PROXY_PROFILE_PER_MIN、同时在途 PTENGINE_PROXY_WORKSPACE_INFLIGHT，跨节点计数），
 * 超了的页面算「这次没取到」，结果里说明
 */
const BLOCK_PAGES_CONCURRENCY = 4;

const pct1 = (x: number | null | undefined) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 1000) / 10 : null);
const r1 = (x: number | null | undefined) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 10) / 10 : null);

export type BlockRecordsResult = { records: Record<string, unknown>[]; truncated: boolean; pages: number; failed: number };

/**
 * 区块对象：调用者看得到、区块数据已经接上（Ptengine 里放着线上这一版的区块配置）的在线 Kumi 落地页 × 设备（PC / 手机）× 线上这一版的顶层区块一行
 * （类型定义 server/ontology/packs/ptengine.ts blockType）。区块属性（区块名、第几块、选择器、对应企划段落）来自版本的区块清单（blocks.ts versionBlocks）；
 * 区块数据按页面所在域名的档案经服务端内部调用取（block-metrics.ts blockMetrics，「这一版上线以来」、与编辑器数据层同一份数），权限按调用者（看不到页面 / 档案的不出）。
 * 区块数据还没接上的页面不出行（「落地页区块」是看区块数据用的；页面接到哪一步在落地页「数据」页签「Ptengine 分析」）；这次取数出错的页面也不出行，记进 failed。
 * pageIds：只看这几页（本体按落地页筛选时下推）。每行带站点（档案 sid）：一个本体接多个档案时按站点分。
 */
export async function blockRecords(ctx: Context, o: { pageIds?: string[]; signal?: AbortSignal } = {}): Promise<BlockRecordsResult> {
  const { In, IsNull, Not } = await import("typeorm");
  const { LandingPageBlockConfigs } = await import("../db/entities.ts");
  const want = o.pageIds?.length ? o.pageIds.slice(0, 200) : null;
  const configs = await repo(LandingPageBlockConfigs).find({ where: { workspaceId: ctx.workspaceId, writtenConfigSha: Not(IsNull()), ...(want ? { pageId: In(want) } : {}) } as never, select: { pageId: true } });
  if (!configs.length) return { records: [], truncated: false, pages: 0, failed: 0 };
  const rows = await repo(LandingPages).find({
    where: { workspaceId: ctx.workspaceId, id: In(configs.map((c) => c.pageId)), publishedVersion: Not(IsNull()) } as never,
    select: { id: true, updatedAt: true },
    order: { updatedAt: "DESC" },
    take: blockPagesMax() + 1,
  });
  const truncated = rows.length > blockPagesMax();
  const pages = rows.slice(0, blockPagesMax());
  const out: Record<string, unknown>[][] = new Array(pages.length);
  let failed = 0;
  let next = 0;
  // 标题里写设备（同一块 PC、手机各一行，名单里要分得开）：按调用者的界面语言
  const { Users } = await import("../db/entities.ts");
  const { normalizeLocale } = await import("../../shared/i18n/index.ts");
  const loc = normalizeLocale((await repo(Users).findOne({ where: { id: ctx.userId }, select: { id: true, locale: true } }).catch(() => null))?.locale ?? "") ?? "zh";
  const phoneWord = translate(loc, msg("手机"));
  const worker = async () => {
    while (next < pages.length) {
      if (o.signal?.aborted) return;
      const i = next++;
      out[i] = await pageBlockRecords(ctx, pages[i].id, phoneWord).catch((e) => {
        log.warn("[landing-pages] 区块对象没取到", { pageId: pages[i].id, err: e instanceof Error ? e.message : String(e) });
        failed++;
        return [];
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(BLOCK_PAGES_CONCURRENCY, pages.length) }, worker));
  return { records: out.flat(), truncated, pages: pages.length, failed };
}

/** 一页的区块行；看不到、区块数据没接上时空数组；Ptengine 这次没回答时抛（调用方记进 failed） */
async function pageBlockRecords(ctx: Context, pageId: string, phoneWord: string): Promise<Record<string, unknown>[]> {
  const BM = await import("./block-metrics.ts");
  const { ApiError } = await import("../store");
  let state: Awaited<ReturnType<typeof BM.analysisState>>;
  try {
    state = await BM.analysisState(ctx, pageId);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return [];
    throw e;
  }
  if (!state.version || state.level !== "blocks") return [];
  const { LandingPageVersions } = await import("../db/entities.ts");
  const { versionBlocks } = await import("./blocks.ts");
  const v = await repo(LandingPageVersions).findOne({ where: { workspaceId: ctx.workspaceId, pageId, version: state.version }, select: { pageId: true, workspaceId: true, blocksSha: true } });
  const list = v ? ((await versionBlocks(v))?.blocks ?? []) : [];
  if (!list.length) return [];
  const asset = await repo(Assets).findOne({ where: { id: pageId, workspaceId: ctx.workspaceId }, select: { id: true, name: true } });
  const pageName = asset?.name ?? "";
  const common = { page_id: pageId, page_name: pageName, version: state.version, site: state.profile?.sid ?? null, site_name: state.profile?.name ?? null };
  const out: Record<string, unknown>[] = [];
  for (const device of ["pc", "phone"] as const) {
    const res = await BM.blockMetrics(ctx, pageId, { device });
    // 这台设备退到了整页数据（Ptengine 里这个设备没有区块配置 / 块名对不上）：这台设备不出行
    if (res.level !== "blocks") continue;
    const byId = new Map(res.blocks.map((b) => [b.id, b]));
    list.forEach((b, i) => {
      const pos = i + 1;
      const m = byId.get(b.id);
      if (!m) return;
      const cur = m.metrics;
      const prev = m.previous;
      out.push({
        ...common,
        device,
        block_id: b.id,
        position: pos,
        block_name: b.name,
        label: `${pageName} · #${pos}${b.name && b.name !== `#${pos}` ? ` ${b.name}` : ""} · ${device === "phone" ? phoneWord : "PC"}`,
        selector: b.selector,
        section: b.section,
        status: m.status,
        is_new: m.isNew,
        since: res.range?.from ?? null,
        impressions: cur?.impressions ?? null,
        device_pv: cur && cur.impressionRate > 0 ? Math.round(cur.impressions / cur.impressionRate) : null,
        exits: cur?.exits ?? null,
        stay_seconds: cur ? r1(cur.avgStaySec * cur.impressions) : null,
        impression_rate: pct1(cur?.impressionRate),
        avg_stay_seconds: r1(cur?.avgStaySec),
        exit_rate: pct1(cur?.exitRate),
        prev_impressions: prev?.impressions ?? null,
        prev_exits: prev?.exits ?? null,
        prev_impression_rate: pct1(prev?.impressionRate),
        prev_avg_stay_seconds: r1(prev?.avgStaySec),
        prev_exit_rate: pct1(prev?.exitRate),
        exit_rate_change: cur && prev && prev.impressions > 0 && cur.impressions > 0 ? Math.round((cur.exitRate - prev.exitRate) * 1000) / 10 : null,
      });
    });
  }
  return out;
}

// ── 广告落地页匹配 ─────────────────────────────────────────────────────

/** 主机（去 www.、小写）+ 路径（去掉结尾的 /）；不是网址时 null */
function hostPath(u: string): string | null {
  try {
    const x = new URL(u.trim());
    if (x.protocol !== "https:" && x.protocol !== "http:") return null;
    return `${x.hostname.toLowerCase().replace(/^www\./, "")}${x.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/** 广告类型：来源绑定到广告平台数据包（Meta、Google Ads）的已存类型 */
const AD_PLATFORMS = new Set(["meta", "google_ads"]);
export function isAdType(def: ObjectTypeDef): boolean {
  return def.storage === "stored" && (def.sources ?? []).some((b) => !!b.pack && AD_PLATFORMS.has(b.pack.platform));
}

/** 一个链接属性值和落地页地址是不是同一页（同主机、同路径；大小写、www、结尾斜杠、查询参数不论） */
export const sameLanding = (a: string, b: string) => {
  const x = hostPath(a);
  return !!x && x === hostPath(b);
};

const adCache = new ExpiringMap<{ v: LandingPageAdMatch | null; until: number }>((v) => v.until);
// 工作空间的数据变了（写动作前后、平台推送，与实时取数缓存同一个通道）：各节点清掉这个工作空间的匹配结果；另有 10 分钟 TTL 兜底
onInvalidate("live", (ws) => (ws === null ? adCache.clear() : adCache.deleteIf((k) => k.startsWith(`${ws}\n`))));

/** 测试用：清掉广告匹配的缓存 */
export function resetAdMatchCache(): void {
  adCache.clear();
}

/**
 * 广告对象里有「链接」属性指向这个地址的：几个、哪些类型；没有广告类型或一个都没对上时 null（界面不显示这一行）。
 * 只看广告平台数据包的已存类型（实时类型不在打开页面时去调平台），结果按工作空间 + 地址缓存 10 分钟（不拖慢 GET）。
 */
export async function adMatchFor(workspaceId: string, url: string): Promise<LandingPageAdMatch | null> {
  const ck = `${workspaceId}\n${url}`;
  const hit = adCache.get(ck);
  if (hit) return hit.v;
  const target = hostPath(url);
  let result: LandingPageAdMatch | null = null;
  if (target) {
    const { loadInstanceRuntime, catalogOf } = await import("../ontology/catalog.ts");
    const cat = catalogOf(await loadInstanceRuntime(workspaceId));
    let count = 0;
    const types: string[] = [];
    for (const t of cat.types.values()) {
      if (!isAdType(t.def)) continue;
      const props = t.def.properties.filter((x) => x.type === "link" && !x.retired).map((x) => x.name);
      if (!props.length) continue;
      const rows = await repo(OntoObjects).find({ where: { workspaceId, type: t.name }, select: { id: true, value: true, deletedAt: true }, take: 5000 });
      let n = 0;
      for (const r of rows) {
        if (r.deletedAt !== null && r.deletedAt !== undefined) continue;
        let v: Record<string, unknown> = {};
        try {
          v = JSON.parse(r.value) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (props.some((k) => typeof v[k] === "string" && hostPath(v[k] as string) === target)) n++;
      }
      if (n) {
        count += n;
        types.push(t.def.title);
      }
    }
    result = count ? { count, types } : null;
  }
  adCache.set(ck, { v: result, until: Date.now() + 10 * 60_000 });
  return result;
}
