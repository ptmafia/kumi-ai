/**
 * 站内触达资产（计划 2026-11-22-ptengine-native Task 26；设计 §9.3、§9.5、§9.13）。资产类型 onsite_message（类型名「站内触达」），明细 onsite_messages（id = 资产 id）。
 * 可见范围是它自己的（默认工作空间成员可编辑，可改可见范围、可分享），进回收站；属于且只属于一个档案。
 *
 * - 建草稿（createOnsiteDraft）：三个起点——本体人群（segment）/ 企划画像（persona）/ 一句话（sentence）；不调 Ptengine、不影响访客。
 *   档案由页面所在域名或客户站网址推出（profileFor：页面 → 域名 → 档案；网址 → 工作空间里绑了档案的同名域名 → 采集域名覆盖它的档案（coveredBy，与 Ptengine SDK 同口径）
 *   → 只有一个档案时就是它）；推不出或推出多个时要人选（409 onsite_profile_required，details.candidates），选了不一致的拒绝（400 onsite_profile_mismatch）。
 *   新建时规则按形式给默认值（shared/onsite/rules.ts defaultRules）；本体人群起点核对「是人群、属于推出的档案」，画像起点带上画像已关联的人群（Task 28）。
 * - 状态转移（transitionOnsite）一律条件写，只按 shared/onsite/schema.ts 的转移表放行；阶段与错误记在行上，资产摘要同步改写。
 * - 回收站：发布中 / 已排期 / 投放中 / 更新投放中的不能进回收站、不能彻底删除（409 onsite_live，先停止）；档案有这样的站内触达时也不能进回收站。
 */
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Domains, ModuleRevisions, OntoObjects, OnsiteMessages, PtengineProfiles, type OnsiteMessageRow } from "../db/entities.ts";
import { audit, authorize, fail, now, requireEdit, transaction, type Context } from "../store";
import { createAsset, getAsset } from "../assets/repo.ts";
import { lockTree } from "../assets/paths.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { coveredBy, isHostError, normalizeHost } from "../../shared/domains/host.ts";
import {
  ONSITE_KIND,
  ONSITE_LIVE,
  audienceForDisplay,
  canOnsiteTransition,
  createOnsiteSchema,
  jsonOfRow,
  personaRefSchema,
  segmentRefSchema,
  type CreateOnsiteInput,
  type OnsiteAudience,
  type OnsiteEngageVersion,
  type OnsiteForm,
  type OnsitePersonaRef,
  type OnsiteSiteCheck,
  type OnsiteStart,
  type OnsiteStatus,
  type OnsiteTarget,
} from "../../shared/onsite/schema.ts";
import { defaultRules, rulesProblem, type OnsiteRules } from "../../shared/onsite/rules.ts";
import type { OnsiteError, OnsiteProfileFor, OnsiteSummary, OnsiteView } from "../../shared/onsite/api.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

async function requireEditor(ctx: Context): Promise<void> {
  requireEdit(ctx.apiKeyId ? ctx : await authorize(ctx.userId, ctx.workspaceId));
}

/** 读一条（按它自己的可见范围：view / edit）；返回资产与行 */
export async function loadOnsite(ctx: Context, id: string, need: "view" | "edit" = "view"): Promise<{ asset: Awaited<ReturnType<typeof getAsset>>; row: OnsiteMessageRow }> {
  const asset = await getAsset(asUser(ctx), String(id ?? ""), { need, kinds: [ONSITE_KIND], withData: false });
  if (need !== "view") await requireEditor(ctx);
  const row = await repo(OnsiteMessages).findOneBy({ id: asset.id, workspaceId: ctx.workspaceId });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  return { asset, row: row! };
}

const summaryData = (r: Pick<OnsiteMessageRow, "form" | "status" | "profileAssetId">) => ({ form: r.form, status: r.status, profileAssetId: r.profileAssetId });

/** 资产列表里的摘要（状态变了重写） */
async function rewriteSummary(workspaceId: string, r: Pick<OnsiteMessageRow, "id" | "form" | "status" | "profileAssetId">): Promise<void> {
  const { summarize } = await import("../assets/codecs.ts");
  await repo(Assets).update({ id: r.id, workspaceId }, { summary: JSON.stringify(summarize(ONSITE_KIND, summaryData(r))), updatedAt: now() });
}

function summaryOf(name: string, r: OnsiteMessageRow): OnsiteSummary {
  return { id: r.id, name, form: r.form as OnsiteForm, status: r.status as OnsiteStatus, profileAssetId: r.profileAssetId, createdAt: Number(r.createdAt), updatedAt: Number(r.updatedAt) };
}

/** 行上记的错误（发布编排记的：错误码、源文案与参数、哪一步、时间）→ 按语言翻译 */
function errorView(raw: string | null, ui: Locale): OnsiteError | null {
  const e = jsonOfRow<{ code?: string; message?: string; params?: Record<string, string | number>; stage?: string | null; at?: number } | null>(raw, null);
  if (!e || typeof e.code !== "string") return null;
  return { stage: e.stage ?? null, code: e.code, message: e.message ? translate(ui, msg(e.message), e.params) : e.code, at: Number(e.at ?? 0) };
}

export async function onsiteView(ctx: Context, id: string, ui: Locale = "zh"): Promise<OnsiteView> {
  const { asset, row } = await loadOnsite(ctx, id, "view");
  // 档案名只给看得到档案的人（看不到、在回收站里、不在了都是 null）
  const prof = await getAsset(asUser(ctx), row.profileAssetId, { need: "view", kinds: ["ptengine_profile"], withData: false }).catch(() => null);
  return {
    ...summaryOf(asset.name, row),
    start: row.start as OnsiteStart,
    brief: row.brief,
    audience: audienceForDisplay(row.audience),
    personaRef: (() => {
      const r = personaRefSchema.safeParse(jsonOfRow(row.personaRef, null));
      return r.success ? r.data : null;
    })(),
    pageRefs: jsonOfRow<string[]>(row.pageRefs, []),
    siteUrl: row.siteUrl,
    siteCheck: (row.siteCheck as OnsiteSiteCheck | null) ?? null,
    siteCheckedAt: row.siteCheckedAt == null ? null : Number(row.siteCheckedAt),
    rules: jsonOfRow<unknown>(row.rules, {}),
    profile: { id: row.profileAssetId, sid: row.sid, name: prof?.name ?? null },
    engageId: row.engageId,
    engageVersion: (row.engageVersion as OnsiteEngageVersion | null) ?? null,
    creativeRev: row.creativeRev,
    publishedRev: row.publishedRev,
    stage: row.stage,
    error: errorView(row.error, ui),
    createdBy: row.createdBy,
    publishedAt: row.publishedAt == null ? null : Number(row.publishedAt),
    stoppedAt: row.stoppedAt == null ? null : Number(row.stoppedAt),
    permission: asset.permission === "none" ? "view" : (asset.permission as OnsiteView["permission"]),
    // 发布 / 更新投放 / 停止的进度与「在 Ptengine 里被改过」（Task 29）
    progress: (await import("./publish.ts")).progressOf(row, ui),
    drift: jsonOfRow<OnsiteView["drift"]>(row.drift, null),
    syncedAt: row.syncedAt == null ? null : Number(row.syncedAt),
    ab: await abViewOf(row),
  };
}

/** 现在在 Ptengine 里跑着的可选 A/B（Task 32；按上一次生效的规则） */
async function abViewOf(row: OnsiteMessageRow): Promise<OnsiteView["ab"]> {
  const P = await import("./publish.ts");
  const ab = (await import("../../shared/onsite/rules.ts")).abOf(P.parsePublished(row.publishedSpec)?.rules);
  if (!ab) return null;
  return { kind: ab.kind, startedAt: row.abStartedAt == null ? null : Number(row.abStartedAt), wonAt: row.abWonAt == null ? null : Number(row.abWonAt), ending: P.abEndOf(row.abEnd)?.keep ?? null };
}

// ── 档案归属 ───────────────────────────────────────────────

type ProfileBrief = { id: string; name: string; sid: string };
/** 推导结果 + 建草稿要用的目标细节 */
type Resolved = OnsiteProfileFor & {
  /** 推出来的档案调用者看不到（页面 / 网址所在域名绑的档案没分享给他） */
  hidden: boolean;
  pageId: string | null;
  siteUrl: string | null;
};

/** 客户站网址：只收 http(s)、公开主机名（不收 IP、localhost、带端口）；返回规范化的网址与主机名 */
export function normalizeSiteUrl(raw: string): { url: string; host: string } {
  const bad = () => fail(400, "网址不对：请填写以 https:// 开头的页面地址", undefined, { code: "onsite_invalid_url" });
  let u: URL;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    return bad();
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password || u.port) return bad();
  const h = normalizeHost(u.hostname);
  if (isHostError(h)) return bad();
  u.hash = "";
  return { url: u.toString(), host: h.ascii };
}

/**
 * 这个目标落到哪个档案（新建对话框预判与建草稿共用；只读库，不调 Ptengine）：
 *   页面 → 页面所在域名绑的档案；推不出（页面还没发布到域名 / 域名没绑档案）时只有一个能看到的档案就是它，否则让人选。
 *   网址 → 工作空间里同名域名绑的档案（在回收站里的不算）→ 采集域名覆盖这个主机名的档案（coveredBy；看不到的档案也算进来）：
 *   恰好一个能看到的档案覆盖 → 它；覆盖它的档案里有调用者看不到的 → hidden（不能替人猜）；推不出（第三方站点、谁都不覆盖、多个覆盖）→ profile: null + 候选，让人确认，
 *   **不用「工作空间里只有一个档案」兜底**——客户站网址可能根本不是这个档案的站点。
 */
export async function profileFor(ctx: Context, target: OnsiteTarget): Promise<Resolved> {
  const { visibleProfiles, domainsOf } = await import("../integrations/ptengine/profiles.ts");
  const visible = await visibleProfiles(ctx);
  const brief = (p: (typeof visible)[number]): ProfileBrief => ({ id: p.asset.id, name: p.asset.name, sid: p.row.sid });
  const visibleIds = new Set(visible.map((p) => p.asset.id));
  /** 档案在、不在回收站，调用者看不看得到 */
  const standing = async (id: string): Promise<"visible" | "hidden" | "gone"> => {
    if (visibleIds.has(id)) return "visible";
    const a = await repo(Assets).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, deletedAt: true } });
    return a && !a.deletedAt ? "hidden" : "gone";
  };
  if ("pageId" in target) {
    const { loadPage } = await import("../landing-pages/service.ts");
    const { row } = await loadPage(ctx, target.pageId, "view");
    const base = { pageId: row.id, siteUrl: null };
    const bound = row.domainId ? ((await repo(Domains).findOne({ where: { id: row.domainId, workspaceId: ctx.workspaceId }, select: { id: true, profileAssetId: true } }))?.profileAssetId ?? null) : null;
    if (bound) {
      const st = await standing(bound);
      if (st === "visible") {
        const p = brief(visible.find((x) => x.asset.id === bound)!);
        return { ...base, profile: p, via: "page_domain", candidates: [p], hidden: false };
      }
      if (st === "hidden") return { ...base, profile: null, via: "page_domain", candidates: [], hidden: true };
    }
    if (visible.length === 1) return { ...base, profile: brief(visible[0]), via: "only", candidates: [brief(visible[0])], hidden: false };
    return { ...base, profile: null, via: null, candidates: visible.map(brief), hidden: false };
  }
  const s = normalizeSiteUrl(target.url);
  const base = { pageId: null, siteUrl: s.url };
  const bound = (await repo(Domains).findOne({ where: { host: s.host, workspaceId: ctx.workspaceId }, select: { id: true, profileAssetId: true } }))?.profileAssetId ?? null;
  if (bound) {
    const st = await standing(bound);
    if (st === "visible") {
      const p = brief(visible.find((x) => x.asset.id === bound)!);
      return { ...base, profile: p, via: "site_domain", candidates: [p], hidden: false };
    }
    if (st === "hidden") return { ...base, profile: null, via: "site_domain", candidates: [], hidden: true };
  }
  // 采集域名覆盖：工作空间里所有不在回收站的档案都算（看不到的也算——命中了就不能替人猜）
  const all = await repo(PtengineProfiles).find({ where: { workspaceId: ctx.workspaceId }, select: { id: true, domains: true } });
  const live = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: "ptengine_profile", deletedAt: IsNull() }, select: { id: true } });
  const liveIds = new Set(live.map((a) => a.id));
  const covering = all.filter((r) => liveIds.has(r.id) && coveredBy(s.host, domainsOf(r)));
  if (covering.some((r) => !visibleIds.has(r.id))) return { ...base, profile: null, via: null, candidates: [], hidden: true };
  const seen = visible.filter((p) => covering.some((r) => r.id === p.asset.id));
  if (seen.length === 1) return { ...base, profile: brief(seen[0]), via: "covered", candidates: [brief(seen[0])], hidden: false };
  return { ...base, profile: null, via: null, candidates: (seen.length ? seen : visible).map(brief), hidden: false };
}

/** 新建对话框预判（GET /onsite-messages/profile-for） */
export async function onsiteProfileFor(ctx: Context, target: OnsiteTarget): Promise<OnsiteProfileFor> {
  const r = await profileFor(ctx, target);
  return { profile: r.profile, via: r.via, candidates: r.candidates };
}

// ── 建草稿 ───────────────────────────────────────────────

/** 起点的引用核对：本体人群对象存在、所在本体看得到；企划画像在企划里、企划看得到 */
async function checkedStart(ctx: Context, input: CreateOnsiteInput, cache: DraftCache = {}): Promise<{ audience: OnsiteAudience; personaRef: OnsitePersonaRef | null; label: string | null }> {
  if (input.start === "sentence") {
    if (!input.brief) fail(400, "一句话起点要写一句「想对谁、在什么时候、说什么」", undefined, { code: "onsite_brief_required" });
    if (input.ref) fail(400, "一句话起点不带人群或画像", undefined, { code: "onsite_ref_mismatch" });
    return { audience: { source: "all" }, personaRef: null, label: null };
  }
  if (input.start === "segment") {
    const r = segmentRefSchema.safeParse(input.ref);
    if (!r.success) fail(400, "从本体人群出发要选一个人群", undefined, { code: "onsite_ref_mismatch" });
    // 是不是「人群」、属于不属于推出的档案：推出档案后核对（checkStartAgainstProfile）
    await getAsset(asUser(ctx), r.data!.ontologyId, { need: "view", kinds: ["ontology"], withData: false });
    const o = await repo(OntoObjects).findOne({ where: { id: r.data!.oid, workspaceId: ctx.workspaceId, ontologyId: r.data!.ontologyId }, select: { id: true, deletedAt: true } });
    if (!o || o.deletedAt) fail(404, "找不到这个人群：可能已被删除，刷新后再选", undefined, { code: "onsite_segment_not_found" });
    return { audience: { source: "segment", segment: r.data! }, personaRef: null, label: null };
  }
  const r = personaRefSchema.safeParse(input.ref);
  if (!r.success) fail(400, "从企划画像出发要选一个画像", undefined, { code: "onsite_ref_mismatch" });
  const { loadPlan } = await import("../plans/service.ts");
  // 批量建时企划只读一次（cache.plan，事务外读好）
  const plan = cache.plan && cache.plan.asset.id === r.data!.planId ? cache.plan : await loadPlan(ctx, r.data!.planId, "view");
  if (!plan.draft.messaging.personas.some((p) => p.name === r.data!.name)) fail(404, "企划里没有画像「{name}」：可能已被改名或删除，刷新后再选", { name: r.data!.name }, { code: "onsite_persona_not_found" });
  const persona = { planId: plan.asset.id, name: r.data!.name };
  // 画像已经关联了人群：先带上（属于不属于这条的档案，推出档案后核对；不属于就当作还没关联）
  const linked = (plan.draft.personaAudiences ?? []).find((x) => x.persona === persona.name)?.segment ?? null;
  return { audience: { source: "persona", persona, segment: linked }, personaRef: persona, label: persona.name };
}

/** 起点里的人群核对档案（Task 26 评审 M4）：本体人群要是「人群」且属于这条的档案；画像关联的人群不属于这个档案时不带（发布前要选） */
async function audienceForProfile(workspaceId: string, a: OnsiteAudience, sid: string): Promise<OnsiteAudience> {
  const { resolveSegment, failSegment } = await import("./audience.ts");
  if (a.source === "segment") {
    const r = await resolveSegment(workspaceId, a.segment, sid);
    if (!r.ok) failSegment(r.code);
  }
  if (a.source === "persona" && a.segment && !(await resolveSegment(workspaceId, a.segment, sid)).ok) return { ...a, segment: null };
  return a;
}

/** 批量建时事务外先读好的：企划（只读一次）、档案归属（同一个目标只推一次） */
export type DraftCache = { plan?: import("../plans/service.ts").LoadedPlan; resolved?: Resolved };
/** 核对完、算好的一条草稿（只差写库） */
export type PreparedDraft = { name: string; summary: ReturnType<typeof summaryData>; row: Omit<OnsiteMessageRow, "id" | "workspaceId">; audit: Record<string, unknown> };

/**
 * 建草稿的全部核对与取值（读库 / 读对象存储都在这里，不写）：起点与引用核对 → 推档案（推不出要人选）→ 人群核对档案 → 默认规则（给了 start 时换成它）。
 */
export async function prepareOnsiteDraft(ctx: Context, raw: CreateOnsiteInput, ui: Locale, cache: DraftCache = {}, o: { start?: OnsiteRules["start"] } = {}): Promise<PreparedDraft> {
  await requireEditor(ctx);
  const input = createOnsiteSchema.parse(raw);
  const start = await checkedStart(ctx, input, cache);
  const r = cache.resolved ?? (await profileFor(ctx, input.target));
  if (r.hidden) {
    if (r.pageId) fail(409, "这个页面所在的域名属于一个你看不到的 Ptengine 档案：请向档案的所有者要查看权限", undefined, { code: "onsite_profile_hidden", details: { target: "page" } });
    fail(409, "这个网址属于一个你看不到的 Ptengine 档案（它的域名或采集范围包含这个网址）：请向档案的所有者要查看权限", undefined, { code: "onsite_profile_hidden", details: { target: "url" } });
  }
  let profile = r.profile;
  if (input.profileId) {
    // 推出来了：选的必须一致（属于且只属于一个档案）；推不出：必须是候选之一
    if (profile && profile.id !== input.profileId) fail(400, "这个页面属于档案「{name}」，站内触达只能投在它所属的档案上", { name: profile.name }, { code: "onsite_profile_mismatch", details: { profile } });
    if (!profile) {
      const pick = r.candidates.find((c) => c.id === input.profileId);
      if (!pick) fail(400, "选的档案不在可选范围里：请从列出的档案里选", undefined, { code: "onsite_profile_mismatch", details: { candidates: r.candidates } });
      profile = pick!;
    }
  }
  if (!profile) {
    if (!r.candidates.length) fail(409, "工作空间里还没有能用的 Ptengine 档案：先导入一个档案，再做站内触达", undefined, { code: "onsite_no_profile_available" });
    fail(409, "看不出这条要投在哪个档案上：请选一个档案", undefined, { code: "onsite_profile_required", details: { candidates: r.candidates } });
  }
  const audience = await audienceForProfile(ctx.workspaceId, start.audience, profile!.sid);
  const form: OnsiteForm = input.form ?? "popup";
  const base = defaultRules(form, r.pageId ? [{ kind: "kumi_page", pageId: r.pageId }] : [{ kind: "url", match: "equals", value: r.siteUrl! }]);
  const rules = o.start ? { ...base, start: o.start } : base;
  if (o.start) {
    const { rulesFail } = await import("./rules.ts");
    const bad = rulesProblem(rules, form);
    if (bad) rulesFail(bad.code, bad.params);
  }
  const name = (input.name ?? (start.label ? translate(ui, msg("「{name}」的站内触达"), { name: start.label }) : input.start === "sentence" ? input.brief! : translate(ui, msg("站内触达草稿")))).slice(0, 200);
  const t = now();
  return {
    name,
    summary: summaryData({ form, status: "draft", profileAssetId: profile!.id }),
    audit: { start: input.start, profileAssetId: profile!.id, ...(r.pageId ? { pageId: r.pageId } : { siteUrl: r.siteUrl }) },
    row: {
      profileAssetId: profile!.id,
      sid: profile!.sid,
      engageId: null,
      engageVersion: null,
      form,
      status: "draft",
      stage: null,
      error: null,
      start: input.start,
      brief: input.brief || null,
      audience: JSON.stringify(audience),
      personaRef: start.personaRef ? JSON.stringify(start.personaRef) : null,
      pageRefs: JSON.stringify(r.pageId ? [r.pageId] : []),
      siteUrl: r.siteUrl,
      siteCheck: null,
      siteCheckedAt: null,
      rules: JSON.stringify(rules),
      creativeSha: null,
      creativeRev: 0,
      publishedRev: null,
      idemKey: null,
      createdBy: ctx.userId || "system",
      createdAt: t,
      updatedAt: t,
      publishedAt: null,
      stoppedAt: null,
      publishedSpec: null,
      publishedInputSha: null,
      drift: null,
      syncedAt: null,
      learnings: null,
      quietAt: null,
      recentStats: null,
      insights: null,
      origin: null,
      abStartedAt: null,
      abWonAt: null,
      abEnd: null,
    } satisfies Omit<OnsiteMessageRow, "id" | "workspaceId">,
  };
}

/** 写一条核对好的草稿（只写库：资产 + 明细；调用方放进事务） */
export async function insertOnsiteDraft(ctx: Context, d: PreparedDraft): Promise<string> {
  const a = await createAsset(asUser(ctx), ONSITE_KIND, d.name, d.summary);
  await repo(OnsiteMessages).insert({ id: a.id, workspaceId: ctx.workspaceId, ...d.row });
  return a.id;
}

/**
 * 建站内触达草稿（编辑者以上；对页面 / 档案 view；不调 Ptengine）：核对与取值（prepareOnsiteDraft）→ 同一事务里建资产与明细 → 审计。
 * 新建时人群 = 起点给的（一句话起点先按全部访客，AI 生成草稿时再改，Task 27）；规则按形式给默认值；还没有创意（creativeRev 0）。
 */
export async function createOnsiteDraft(ctx: Context, raw: CreateOnsiteInput, ui: Locale): Promise<OnsiteView> {
  const d = await prepareOnsiteDraft(ctx, raw, ui);
  let id = "";
  await transaction(async () => {
    id = await insertOnsiteDraft(ctx, d);
  });
  await audit(ctx, "onsite_message.create", id, d.audit).catch(() => undefined);
  return onsiteView(ctx, id, ui);
}

// ── 状态 ───────────────────────────────────────────────

/**
 * 状态转移（Task 29 的发布、更新投放、停止、同步都经这里）：只按转移表放行，条件写 WHERE status = from；被别人抢先返回 false，什么都不写。
 * 从草稿 / 已停止出发（开始对外写）时在目录结构锁里核对这条与它的档案都不在回收站（与进回收站、恢复、彻底删除同一把锁，server/assets/paths.ts lockTree）。
 */
/**
 * 确认卡绑定的状态转换（Task 29）：卡上看到的创意修订号、人群、规则、名称都还是这一份才转——与写创意、改规则、改名同一条条件写，
 * 卡变了（期间被改过）返回 false，调用方给新卡。
 */
export type OnsiteExpect = { creativeRev: number; rules: string; audience: string; name: string };

export async function transitionOnsite(
  workspaceId: string,
  id: string,
  from: OnsiteStatus,
  to: OnsiteStatus,
  patch: Partial<Pick<OnsiteMessageRow, "stage" | "error" | "engageId" | "engageVersion" | "idemKey" | "publishedRev" | "publishedAt" | "stoppedAt" | "publishedSpec" | "publishedInputSha" | "drift" | "rules" | "audience" | "personaRef" | "pageRefs" | "abStartedAt" | "abWonAt" | "abEnd">> = {},
  expect: OnsiteExpect | null = null,
  /** stageNull：只在行上没有步骤在做时转（同步发现 Ptengine 里停了：别的编排正在做时不抢）；at：步骤与错误还是读到的那一份才转（放弃停在半路的发布） */
  o: { stageNull?: boolean; at?: { stage: string | null; error: string | null } } = {},
): Promise<boolean> {
  if (!canOnsiteTransition(from, to)) throw new Error(`站内触达不能从 ${from} 转到 ${to}`);
  const starting = from === "draft" || from === "stopped";
  const write = () =>
    repo(OnsiteMessages)
      .createQueryBuilder()
      .update()
      .set({ ...patch, status: to, updatedAt: now(), ...(to === "stopped" ? { stoppedAt: patch.stoppedAt ?? now() } : {}) })
      .where(`id = :id AND "workspaceId" = :ws AND status = :from`, { id, ws: workspaceId, from })
      .andWhere(
        starting
          ? `NOT EXISTS (SELECT 1 FROM "assets" oa WHERE oa.id = "onsite_messages".id AND oa."deletedAt" IS NOT NULL) AND EXISTS (SELECT 1 FROM "assets" pa WHERE pa.id = "onsite_messages"."profileAssetId" AND pa."deletedAt" IS NULL)`
          : "1 = 1",
      )
      .andWhere(
        expect
          ? `"creativeRev" = :xrev AND rules = :xrules AND audience = :xaud AND EXISTS (SELECT 1 FROM "assets" na WHERE na.id = "onsite_messages".id AND na.name = :xname)`
          : "1 = 1",
        expect ? { xrev: expect.creativeRev, xrules: expect.rules, xaud: expect.audience, xname: expect.name } : {},
      )
      .andWhere(o.stageNull ? "stage IS NULL" : "1 = 1")
      .andWhere(o.at ? `COALESCE(stage, '') = :atStage AND COALESCE(error, '') = :atError` : "1 = 1", o.at ? { atStage: o.at.stage ?? "", atError: o.at.error ?? "" } : {})
      .execute();
  const r = starting ? await transaction(async () => (await lockTree(workspaceId), await write())) : await write();
  if (!r.affected) return false;
  const row = await repo(OnsiteMessages).findOne({ where: { id, workspaceId }, select: { id: true, form: true, status: true, profileAssetId: true } });
  if (row) await rewriteSummary(workspaceId, row);
  return true;
}

/** 同一状态里记阶段 / 错误（条件写：状态还是 status 才写） */
export async function noteOnsiteStage(workspaceId: string, id: string, status: OnsiteStatus, stage: string | null, error: Record<string, unknown> | null): Promise<boolean> {
  const r = await repo(OnsiteMessages).update({ id, workspaceId, status }, { stage, error: error ? JSON.stringify(error) : null, updatedAt: now() });
  return !!r.affected;
}

// ── 回收站与彻底删除（server/assets/hooks.ts 登记）────────────

function live(status: string): never {
  fail(409, "这条站内触达还在投放（或正在发布 / 更新）：先停止，再删除", undefined, { code: "onsite_live", details: { status } });
}

/** 进回收站：投放中的拦下（条件读在目录结构锁里，与从草稿 / 已停止出发的转移串行） */
export async function beforeTrashOnsite(ctx: Context, id: string): Promise<void> {
  const row = await repo(OnsiteMessages).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, status: true } });
  if (row && ONSITE_LIVE.includes(row.status as OnsiteStatus)) live(row.status);
}

/**
 * 彻底删除：明细行与创意的修订（对象存储里的创意与快照由保留期回收）。投放中的拦下。
 * Ptengine 里 Kumi 建的记录（草稿 / 已停止的）：Kumi 这边照常删，Ptengine 那条交给可恢复的后台清理（server/onsite/remote-delete.ts，与 A/B 的 abtest_remote_delete 同一做法：
 * 失败退避、档案不在 / 开关关着时放弃并审计），不因为 Ptengine 暂时不可用就删不掉。清理任务与删行同一个事务里排（删成了任务一定在）。
 */
export async function purgeOnsiteRows(ctx: Context, id: string): Promise<void> {
  // 状态读与删除在目录结构锁的同一个事务里：与「从已停止重新开始」（transitionOnsite 也在这把锁里核对）串行，不会删掉刚转进发布的那条
  await transaction(async () => {
    await lockTree(ctx.workspaceId);
    const row = await repo(OnsiteMessages).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, status: true, engageId: true, sid: true, profileAssetId: true } });
    if (row && ONSITE_LIVE.includes(row.status as OnsiteStatus)) live(row.status);
    if (row?.engageId) await (await import("./remote-delete.ts")).queueOnsiteRemoteDelete(ctx.workspaceId, { onsiteId: row.id, sid: row.sid, engageId: row.engageId, profileAssetId: row.profileAssetId, by: ctx.userId || "system" });
    await repo(ModuleRevisions).delete({ workspaceId: ctx.workspaceId, assetId: id });
    await repo(OnsiteMessages).delete({ id, workspaceId: ctx.workspaceId });
  });
  // 这条的发布 / 同步任务（键 = 这条的 id）一起删
  const { removeJob } = await import("../engine/scheduler.ts");
  const { ONSITE_JOB, ONSITE_SYNC_JOB } = await import("./jobs.ts");
  await removeJob(ctx.workspaceId, ONSITE_JOB, id);
  await removeJob(ctx.workspaceId, ONSITE_SYNC_JOB, id);
}

/** 档案进回收站前：它下面还有投放中的站内触达就拦（进了回收站就停不掉了），草稿与已停止的不拦 */
export async function assertProfileHasNoLiveOnsite(ctx: Context, profileAssetId: string, name: string): Promise<void> {
  const rows = await repo(OnsiteMessages).find({ where: { workspaceId: ctx.workspaceId, profileAssetId, status: In([...ONSITE_LIVE]) }, select: { id: true } });
  if (!rows.length) return;
  fail(409, "Ptengine 档案「{name}」下还有 {n} 条站内触达在投放：先停止它们，再移到回收站", { name, n: rows.length }, { code: "profile_has_live_onsite", details: { ids: rows.map((r) => r.id).slice(0, 50) } });
}
