/**
 * 站内触达的人群与投放规则（计划 2026-11-22-ptengine-native Task 28；设计 §9.7、§9.8；规则写法与翻译见 shared/onsite/rules.ts）。
 *
 * - 改人群 / 规则 / 客户站网址（setOnsiteTargeting）：只在草稿与已停止时直接改（不影响访客）；投放中的改动走「更新投放」确认卡（Task 29 复用 checkTargeting + writeTargeting）。
 *   规则过 schema 与 rulesProblem；Kumi 页要看得到；人群核对（本体人群是「人群」且属于这条的档案、画像在企划里、条件只收那几种）。
 *   pageRefs 与规则里的 Kumi 页同步；客户站网址换了检测结论回到「未检测」。条件写（状态 + 读到时的 updatedAt）。返回与正在投放的几条的冲突。
 * - Kumi 页的规则只记页面 id：翻译时按页面现在的地址生成完全匹配（onsiteEngageTargeting），页面换地址后下一次发布 / 更新自动跟着走；
 *   投放中的那几条由 Task 29 在页面换地址后排「更新投放」（liveOnsiteForPage 列出它们）。
 * - 冲突（onsiteConflictsFor）：拿同一档案里正在投放（发布中 / 已排期 / 投放中 / 更新中）的几条比——同页同人群的弹窗提醒，同页同位置的悬浮条阻止。
 * - 企划里批量建（createForPersonas）：一个画像一条（CP-20：版本级人群 Ptengine 还不下发），共用投到哪、形式与出现时机，各自的人群是画像（已关联的人群一起带上）。
 */
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, LandingPages, OnsiteMessages, PtengineProfiles, type OnsiteMessageRow } from "../db/entities.ts";
import { audit, fail, now, transaction, type Context } from "../store";
import type { Locale } from "../../shared/i18n/index.ts";
import { ONSITE_LIVE, jsonOfRow, parseAudience, type OnsiteAudience, type OnsiteForm, type OnsiteStatus } from "../../shared/onsite/schema.ts";
import {
  engageTargeting,
  kumiPagesOf,
  onsiteConflicts,
  parseRules,
  rulesProblem,
  type ConflictItem,
  type OnsiteConflict,
  type OnsitePlacement,
  type OnsiteRules,
  type TranslateResult,
} from "../../shared/onsite/rules.ts";
import type { OnsitePersonaBatchInput, OnsiteTargetingInput, OnsiteTargetingResult, OnsiteView } from "../../shared/onsite/api.ts";
import { createOnsiteDraft, loadOnsite, normalizeSiteUrl, onsiteView } from "./service.ts";
import { audienceKey, checkSegmentRef, resolveAudience } from "./audience.ts";

/** 能直接改人群 / 规则的状态（不影响访客） */
const EDITABLE: OnsiteStatus[] = ["draft", "stopped"];

function rulesFail(code: string, params?: Record<string, string | number>): never {
  switch (code) {
    case "onsite_rules_mixed_pages":
      fail(400, "一条站内触达只投一种页面：全是 Kumi 落地页，或全是客户站地址", undefined, { code: "onsite_rules_mixed_pages" });
    case "onsite_rules_exclude_kumi":
      fail(400, "排除地址只用于客户站；Kumi 落地页按页面精确投放", undefined, { code: "onsite_rules_exclude_kumi" });
    case "onsite_rules_page_event_site":
      fail(400, "「页面里发生某件事」只能用在 Kumi 落地页上（要往页面里加触发代码）", undefined, { code: "onsite_rules_page_event_site" });
    case "onsite_rules_duplicate_page":
      fail(400, "同一个页面规则写了两次", undefined, { code: "onsite_rules_duplicate_page" });
    case "onsite_rules_bad_url":
      fail(400, "地址「{value}」不对：「等于」「开头是」要写完整地址（以 https:// 开头）", params, { code: "onsite_rules_bad_url" });
    case "onsite_rules_placement":
      fail(400, "这个位置和形式对不上：弹窗在中间或右下角，悬浮条在顶部或底部", undefined, { code: "onsite_rules_placement" });
    case "onsite_rules_bad_time":
      fail(400, "时间「{value}」不对", params, { code: "onsite_rules_bad_time" });
    default:
      fail(400, "结束时间要晚于开始时间", undefined, { code: "onsite_rules_end_before_start" });
  }
}

/** 规则 + 人群的核对（改草稿、Task 29 改投放中的都用）：返回要写的行字段 */
export async function checkTargeting(ctx: Context, row: OnsiteMessageRow, input: Omit<OnsiteTargetingInput, "baseUpdatedAt">): Promise<Partial<OnsiteMessageRow>> {
  const patch: Partial<OnsiteMessageRow> = {};
  const form = row.form as OnsiteForm;
  if (input.rules) {
    const bad = rulesProblem(input.rules, form);
    if (bad) rulesFail(bad.code, bad.params);
    const pages = kumiPagesOf(input.rules);
    if (pages.length) {
      const { loadPage } = await import("../landing-pages/service.ts");
      for (const id of pages) await loadPage(ctx, id, "view");
    }
    patch.rules = JSON.stringify(input.rules);
    patch.pageRefs = JSON.stringify(pages);
    // 从客户站换成 Kumi 页：不再有客户站网址与检测结论
    if (pages.length) Object.assign(patch, { siteUrl: null, siteCheck: null, siteCheckedAt: null });
  }
  const kumi = input.rules ? kumiPagesOf(input.rules).length > 0 : jsonOfRow<string[]>(row.pageRefs, []).length > 0;
  if (input.siteUrl !== undefined) {
    if (kumi) fail(400, "投在 Kumi 落地页上的站内触达不用填客户站网址", undefined, { code: "onsite_site_not_url" });
    const s = normalizeSiteUrl(input.siteUrl);
    if (s.url !== row.siteUrl) Object.assign(patch, { siteUrl: s.url, siteCheck: null, siteCheckedAt: null });
  } else if (!kumi && !row.siteUrl) fail(400, "投到客户站要填一个用来检测追踪代码的页面网址", undefined, { code: "onsite_site_url_required" });
  if (input.audience) {
    const a: OnsiteAudience = input.audience;
    if (a.source === "segment") await checkSegmentRef(ctx, a.segment, row.sid);
    if (a.source === "persona") {
      const { loadPlan } = await import("../plans/service.ts");
      const plan = await loadPlan(ctx, a.persona.planId, "view");
      if (!plan.draft.messaging.personas.some((p) => p.name === a.persona.name)) fail(404, "企划里没有画像「{name}」：可能已被改名或删除，刷新后再选", { name: a.persona.name }, { code: "onsite_persona_not_found" });
      if (a.segment) await checkSegmentRef(ctx, a.segment, row.sid);
      patch.personaRef = JSON.stringify(a.persona);
    }
    patch.audience = JSON.stringify(a);
  }
  return patch;
}

/** 条件写：状态还在 from 里、（给了时）updatedAt 还是读到的那个 */
export async function writeTargeting(workspaceId: string, id: string, from: OnsiteStatus[], patch: Partial<OnsiteMessageRow>, baseUpdatedAt?: number): Promise<boolean> {
  const where: Record<string, unknown> = { id, workspaceId, status: In(from) };
  if (baseUpdatedAt !== undefined) where.updatedAt = baseUpdatedAt;
  const r = await repo(OnsiteMessages).update(where as never, { ...patch, updatedAt: now() });
  return !!r.affected;
}

/** PUT /onsite-messages/:id/targeting：草稿 / 已停止时改人群、规则、客户站网址（编辑者以上 + edit） */
export async function setOnsiteTargeting(ctx: Context, id: string, input: OnsiteTargetingInput, ui: Locale): Promise<OnsiteTargetingResult> {
  const { row } = await loadOnsite(ctx, id, "edit");
  if (!EDITABLE.includes(row.status as OnsiteStatus)) fail(409, "这条正在投放：改人群、页面或规则要走「更新投放」并确认", undefined, { code: "onsite_live_edit", details: { status: row.status } });
  const { baseUpdatedAt, ...rest } = input;
  const patch = await checkTargeting(ctx, row, rest);
  if (Object.keys(patch).length && !(await writeTargeting(ctx.workspaceId, row.id, EDITABLE, patch, baseUpdatedAt))) {
    fail(409, "这条站内触达刚被改过（或已开始发布）：刷新后再改", undefined, { code: "onsite_stale" });
  }
  await audit(ctx, "onsite_message.targeting", row.id, { fields: Object.keys(rest) }).catch(() => undefined);
  const fresh = (await repo(OnsiteMessages).findOneBy({ id: row.id, workspaceId: ctx.workspaceId }))!;
  return { view: await onsiteView(ctx, row.id, ui), conflicts: await onsiteConflictsFor(ctx.workspaceId, fresh) };
}

// ── 翻译（发布编排用）─────────────────────────────────────────────

/** Kumi 页现在的地址：发布在客户域名上才算（Kumi 地址 /s/ 上的页面不能投，前提检查给原因） */
export async function kumiPageUrls(workspaceId: string, pageIds: string[]): Promise<Record<string, string | null>> {
  if (!pageIds.length) return {};
  const rows = await repo(LandingPages).find({ where: { workspaceId, id: In(pageIds) }, select: { id: true, publishedVersion: true, publishedUrl: true, domainId: true } });
  return Object.fromEntries(pageIds.map((id) => {
    const r = rows.find((x) => x.id === id);
    return [id, r?.publishedVersion && r.domainId && r.publishedUrl ? r.publishedUrl : null];
  }));
}

/**
 * 这条现在的规则 + 人群翻成 Ptengine 体验记录字段（Task 29 发布 / 更新投放、回读比对用；纯翻译在 shared/onsite/rules.ts engageTargeting）。
 * Kumi 页按现在的地址（页面换地址后跟着走）；时区按档案；人群读坏 / 规则读坏 / 人群对象没了给原因码。
 */
export async function onsiteEngageTargeting(workspaceId: string, row: OnsiteMessageRow, at: number = Date.now()): Promise<TranslateResult> {
  const rules = parseRules(row.rules);
  if (!rules) return { ok: false, problem: { code: "onsite_rules_invalid" } };
  const audience = parseAudience(row.audience);
  if (!audience) return { ok: false, problem: { code: "onsite_audience_invalid" } };
  const ra = await resolveAudience(workspaceId, audience, row.sid);
  if (!ra.ok) return { ok: false, problem: { code: ra.code } };
  const prof = await repo(PtengineProfiles).findOne({ where: { id: row.profileAssetId, workspaceId }, select: { id: true, timeZone: true } });
  return engageTargeting(rules, row.form as OnsiteForm, ra.audience, { pageUrls: await kumiPageUrls(workspaceId, kumiPagesOf(rules)), timeZone: prof?.timeZone || "Asia/Tokyo", now: at });
}

/** 正在投放、规则里有这一页的几条（页面换地址 / 下线时 Task 29 排更新投放用） */
export async function liveOnsiteForPage(workspaceId: string, pageId: string): Promise<string[]> {
  const rows = await repo(OnsiteMessages).find({ where: { workspaceId, status: In([...ONSITE_LIVE]) }, select: { id: true, pageRefs: true } });
  return rows.filter((r) => jsonOfRow<string[]>(r.pageRefs, []).includes(pageId)).map((r) => r.id);
}

// ── 冲突 ─────────────────────────────────────────────────────────

async function conflictItem(workspaceId: string, row: OnsiteMessageRow, rules: OnsiteRules, name: string): Promise<ConflictItem> {
  const a = parseAudience(row.audience);
  const ra = a ? await resolveAudience(workspaceId, a, row.sid) : null;
  return {
    id: row.id,
    name,
    form: row.form as OnsiteForm,
    placement: rules.placement as OnsitePlacement,
    pages: rules.pages,
    exclude: rules.exclude,
    pageUrls: await kumiPageUrls(workspaceId, kumiPagesOf(rules)),
    audienceKey: ra?.ok ? audienceKey(ra.audience) : `invalid:${row.id}`,
  };
}

/** 这条与同一档案里正在投放的几条的冲突（规则读坏时没有可比的，空） */
export async function onsiteConflictsFor(workspaceId: string, row: OnsiteMessageRow): Promise<OnsiteConflict[]> {
  const rules = parseRules(row.rules);
  if (!rules) return [];
  const others = await repo(OnsiteMessages).find({ where: { workspaceId, profileAssetId: row.profileAssetId, status: In([...ONSITE_LIVE]) } });
  const rest = others.filter((o) => o.id !== row.id);
  if (!rest.length) return [];
  const names = new Map((await repo(Assets).find({ where: { workspaceId, id: In(rest.map((o) => o.id)) }, select: { id: true, name: true } })).map((a) => [a.id, a.name]));
  const items: ConflictItem[] = [];
  for (const o of rest) {
    const r = parseRules(o.rules);
    if (r) items.push(await conflictItem(workspaceId, o, r, names.get(o.id) ?? ""));
  }
  return onsiteConflicts(await conflictItem(workspaceId, row, rules, ""), items);
}

// ── 企划里批量建（CP-20）─────────────────────────────────────────

/**
 * POST /onsite-messages/personas：给企划里选中的画像各建一条草稿（一个画像一条；Ptengine 的版本级人群还不下发，CP-20）。
 * 共用投到哪、形式、出现时机（给了 start 时每条都换成它）；人群各自是画像（画像已关联、且属于这个档案的人群一起带上）。整批在一个事务里：有一个建不了就都不建。
 */
export async function createForPersonas(ctx: Context, input: OnsitePersonaBatchInput, ui: Locale): Promise<{ items: OnsiteView[] }> {
  const names = [...new Set(input.personas)];
  if (names.length !== input.personas.length) fail(400, "同一个画像选了两次", undefined, { code: "onsite_persona_duplicate" });
  const ids: string[] = [];
  await transaction(async () => {
    for (const name of names) {
      const v = await createOnsiteDraft(ctx, { start: "persona", ref: { planId: input.planId, name }, target: input.target, ...(input.profileId ? { profileId: input.profileId } : {}), ...(input.form ? { form: input.form } : {}) }, ui);
      if (input.start) {
        const row = (await repo(OnsiteMessages).findOneBy({ id: v.id, workspaceId: ctx.workspaceId }))!;
        const rules = { ...parseRules(row.rules)!, start: input.start };
        const bad = rulesProblem(rules, row.form as OnsiteForm);
        if (bad) rulesFail(bad.code, bad.params);
        await repo(OnsiteMessages).update({ id: v.id, workspaceId: ctx.workspaceId }, { rules: JSON.stringify(rules) });
      }
      ids.push(v.id);
    }
  });
  await audit(ctx, "onsite_message.create_for_personas", input.planId, { n: ids.length }).catch(() => undefined);
  return { items: await Promise.all(ids.map((id) => onsiteView(ctx, id, ui))) };
}

/**
 * POST /onsite-messages/persona-link：采用推荐的人群——画像记下关联（一笔可撤回的企划修订）；给了 onsiteId 时这条的人群一起改成「画像 + 这个人群」
 * （这条要在草稿 / 已停止）。segment null = 取消画像的关联（这条不动）。
 */
export async function linkPersonaSegment(
  ctx: Context,
  input: { planId: string; persona: string; segment: { ontologyId: string; oid: string } | null; onsiteId?: string },
  ui: Locale,
): Promise<{ planRev: number; changed: boolean; view: OnsiteView | null }> {
  const { linkPersonaAudience } = await import("../plans/context.ts");
  let row: OnsiteMessageRow | null = null;
  if (input.onsiteId) {
    row = (await loadOnsite(ctx, input.onsiteId, "edit")).row;
    if (!EDITABLE.includes(row.status as OnsiteStatus)) fail(409, "这条正在投放：改人群、页面或规则要走「更新投放」并确认", undefined, { code: "onsite_live_edit", details: { status: row.status } });
  }
  let name = "";
  if (input.segment) {
    // 人群的站点：给了这条时按这条的档案核对；只关联画像时核对对象是「人群」
    const sid = row?.sid ?? (await segmentSite(ctx.workspaceId, input.segment.oid));
    name = (await checkSegmentRef(ctx, input.segment, sid)).name;
  }
  const r = await linkPersonaAudience(ctx, input.planId, { persona: input.persona, segment: input.segment, name }, ui);
  if (row && input.segment) {
    const patch = await checkTargeting(ctx, row, { audience: { source: "persona", persona: { planId: input.planId, name: input.persona }, segment: input.segment } });
    if (!(await writeTargeting(ctx.workspaceId, row.id, EDITABLE, patch))) fail(409, "这条站内触达刚被改过（或已开始发布）：刷新后再改", undefined, { code: "onsite_stale" });
  }
  return { planRev: r.rev, changed: r.changed, view: row ? await onsiteView(ctx, row.id, ui) : null };
}

/** 人群对象的站点（只关联画像、不带站内触达时核对用；不是人群 / 不在时给空串，交给 checkSegmentRef 报错） */
async function segmentSite(workspaceId: string, oid: string): Promise<string> {
  const { OntoObjects } = await import("../db/entities.ts");
  const o = await repo(OntoObjects).findOne({ where: { id: oid, workspaceId }, select: { id: true, value: true } });
  try {
    return String((JSON.parse(o?.value ?? "{}") as { site?: unknown }).site ?? "");
  } catch {
    return "";
  }
}
