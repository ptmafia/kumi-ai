/**
 * 站内触达的人群（计划 2026-11-22-ptengine-native Task 28；设计 §9.7）。四种来源 → Ptengine 体验记录的人群：
 *   本体人群（「人群」对象 = 档案里的一个 Ptengine 分群）→ USER_GROUP（分群编号）；
 *   企划画像 → 画像关联的人群（同上）；没关联时 AI 从这个档案的人群里推荐最接近的 1–3 个（附依据），或按画像给一组条件人群；人选一个，采用后画像记下关联（回写企划，一笔可撤回的修订）；
 *   条件人群 → CONDITION（只收 shared/onsite/rules.ts 的几种条件）；全部访客 → 不限。
 *
 * 本体里的「人群」（Ptengine 数据包 v5 的 Kumi 原生类型 audience_segment，server/ontology/packs/ptengine.ts）：
 *   - 从档案的分群列表同步（listProfileAudiences：以调用者身份经内部只读读 getUserGroupListByProfileId，按 [站点, 分群编号] 写对象；Ptengine 里删掉的分群对象软删）；
 *     同一个档案一分钟最多读一次 Ptengine（跨节点限流），其余时候直接读本体里已有的对象。
 *   - 类型还没在公共本体里：先升级 Ptengine 数据包（能改本体的人直接发布，否则系统身份放进草稿等人发布；与 A/B 测试的类型同一做法）。
 *   - 每个对象带「站点」（档案 sid）：属于哪个档案就只能投在那个档案上（C1 多站点的 site.site_id 可以直接外键连）。
 * 人群规模（近 7 天访客）本体里还没有对应指标：不显示数字（设计：没有就不显示）。
 */
import { IsNull } from "typeorm";
import { z } from "zod";
import { repo } from "../db/data-source.ts";
import { OntoObjects } from "../db/entities.ts";
import { ApiError, fail, type Context } from "../store";
import { log } from "../log";
import { rateLimit } from "../cluster/ratelimit.ts";
import { msg, type Locale } from "../../shared/i18n/index.ts";
import { AUDIENCE_TYPE } from "../ontology/packs/ptengine.ts";
import { conditionsSchema, type OnsiteCondition, type ResolvedAudience } from "../../shared/onsite/rules.ts";
import type { OnsiteAudience, OnsiteSegmentRef } from "../../shared/onsite/schema.ts";
import type { OnsiteAudienceItem, OnsiteAudienceList, OnsitePersonaSuggestions } from "../../shared/onsite/api.ts";
import type { LoadedProfile } from "../integrations/ptengine/profiles.ts";

const sysCtx = (workspaceId: string): Context => ({ workspaceId, userId: "", role: "owner", system: true });
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const SYNC_WINDOW_MS = 60_000;
/** 画像推荐人群：每人每份企划 10 分钟最多 20 次 */
const SUGGEST_LIMIT = { n: 20, windowMs: 10 * 60_000 };

type AudienceValue = { name?: string; rule?: string | null; site?: string; site_name?: string | null; segment_id?: string };
const valueOf = (raw: string | null | undefined): AudienceValue => {
  try {
    const v = JSON.parse(raw || "{}");
    return v && typeof v === "object" ? (v as AudienceValue) : {};
  } catch {
    return {};
  }
};

/** 公共本体里已发布的「人群」类型（在哪个本体）；没有时 null */
async function publishedAudienceType(workspaceId: string): Promise<{ ontologyId: string } | null> {
  const { loadInstanceRuntime, catalogOf } = await import("../ontology/catalog.ts");
  const t = catalogOf(await loadInstanceRuntime(workspaceId)).types.get(AUDIENCE_TYPE);
  return t && t.def.origin === "native" ? { ontologyId: t.ontologyId } : null;
}

/**
 * 确保公共本体里有「人群」类型（幂等，失败只记日志）：没有就升级 Ptengine 数据包——调用者能改本体时直接生效，否则系统身份放进草稿（只增不删，人确认过的本体等人发布）。
 * 返回类型现在是否可用。
 */
export async function ensureAudienceType(actor: Context, ui: Locale): Promise<boolean> {
  if (await publishedAudienceType(actor.workspaceId)) return true;
  const { upgradePlatformPack } = await import("../ontology/default-core.ts");
  const err = (e: unknown) => (e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e));
  await upgradePlatformPack(actor, "ptengine", ui).catch((e) => log.warn("[onsite] Ptengine 数据包升级失败", { err: err(e) }));
  if (await publishedAudienceType(actor.workspaceId)) return true;
  await upgradePlatformPack(sysCtx(actor.workspaceId), "ptengine", ui).catch((e) => log.warn("[onsite] Ptengine 数据包升级（系统身份）失败", { err: err(e) }));
  return !!(await publishedAudienceType(actor.workspaceId));
}

/** 本体里某个档案（sid）的人群对象 */
async function audienceObjects(workspaceId: string, ontologyId: string, sid: string): Promise<{ oid: string; v: AudienceValue }[]> {
  const rows = await repo(OntoObjects).find({ where: { workspaceId, ontologyId, type: AUDIENCE_TYPE, deletedAt: IsNull() }, select: { id: true, value: true } });
  return rows.map((r) => ({ oid: r.id, v: valueOf(r.value) })).filter((x) => x.v.site === sid);
}

/** 把读到的分群写进本体（按主键 [site, segment_id] 定对象编号、只改变了的属性），Ptengine 里没有了的软删 */
async function syncAudiences(p: LoadedProfile, ontologyId: string, segments: { id: string; name: string; rule: string | null }[]): Promise<void> {
  const ws = p.row.workspaceId;
  const { upsertNativeObjects } = await import("../landing-pages/ontology.ts");
  await upsertNativeObjects(
    ws,
    segments.map((s) => ({ type: AUDIENCE_TYPE, value: { name: s.name, rule: s.rule, site: p.row.sid, site_name: p.asset.name, segment_id: s.id } })),
  );
  const keep = new Set(segments.map((s) => s.id));
  const gone = (await audienceObjects(ws, ontologyId, p.row.sid)).filter((x) => !keep.has(String(x.v.segment_id ?? "")));
  if (!gone.length) return;
  const { loadInstanceRuntime } = await import("../ontology/catalog.ts");
  const { deleteObject } = await import("../ontology/objects.ts");
  const rt = await loadInstanceRuntime(ws);
  for (const g of gone) await deleteObject(sysCtx(ws), rt, g.oid, "source_removed");
}

const itemOf = (ontologyId: string, x: { oid: string; v: AudienceValue }): OnsiteAudienceItem => ({
  ref: { ontologyId, oid: x.oid },
  name: String(x.v.name ?? ""),
  rule: x.v.rule ?? null,
  segmentId: String(x.v.segment_id ?? ""),
});

/**
 * 这个档案的人群（GET /onsite-messages/audiences?profileId=…；新建对话框、换人群、Agent 共用）：档案 view 即可。
 * 先确保本体里有「人群」类型；同一档案一分钟内读过就直接用本体里的（没有绕过的办法），否则以调用者身份读 Ptengine 的分群列表并同步。
 * 读 Ptengine 没成功时照样列出本体里已有的，并带上原因（stale）。
 */
export async function listProfileAudiences(ctx: Context, profileId: string, ui: Locale): Promise<OnsiteAudienceList> {
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  const p = await loadProfile(ctx, profileId, "view");
  const profile = { id: p.asset.id, name: p.asset.name, sid: p.row.sid };
  if (!(await ensureAudienceType(ctx, ui))) return { profile, ontology: "pending", items: [], stale: null };
  const t = (await publishedAudienceType(ctx.workspaceId))!;
  let stale: string | null = null;
  const rl = await rateLimit(`onsite-audiences:${p.asset.id}`, 1, SYNC_WINDOW_MS);
  if (rl.ok) {
    if (p.row.status !== "connected" || !p.row.secret) stale = "ptengine_reconnect";
    else
      try {
        const { readProfileSegments } = await import("../integrations/ptengine/profiles.ts");
        await syncAudiences(p, t.ontologyId, await readProfileSegments(ctx, p));
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        stale = e.code ?? `HTTP_${e.status}`;
        log.warn("[onsite] 读档案分群没成功", { profileId: p.asset.id, err: stale });
      }
  }
  const items = (await audienceObjects(ctx.workspaceId, t.ontologyId, p.row.sid)).map((x) => itemOf(t.ontologyId, x)).sort((a, b) => a.name.localeCompare(b.name));
  return { profile, ontology: "ready", items, stale };
}

export type SegmentResolution = { ok: true; groupId: string; name: string; site: string } | { ok: false; code: "onsite_segment_missing" | "onsite_segment_not_audience" | "onsite_segment_other_profile" };

/**
 * 本体人群引用 → Ptengine 分群编号（建草稿、改人群、前提检查、发布共用）：对象要在、是「人群」类型、属于这条的档案（站点 = 档案 sid）。
 * 本体看不看得到由调用方按场景核对（建草稿 / 改人群要求看得到本体）。
 */
export async function resolveSegment(workspaceId: string, ref: OnsiteSegmentRef, sid: string): Promise<SegmentResolution> {
  const o = await repo(OntoObjects).findOne({ where: { id: ref.oid, workspaceId, ontologyId: ref.ontologyId }, select: { id: true, type: true, value: true, deletedAt: true } });
  if (!o || o.deletedAt) return { ok: false, code: "onsite_segment_missing" };
  if (o.type !== AUDIENCE_TYPE) return { ok: false, code: "onsite_segment_not_audience" };
  const v = valueOf(o.value);
  if (!v.segment_id) return { ok: false, code: "onsite_segment_missing" };
  if (v.site !== sid) return { ok: false, code: "onsite_segment_other_profile" };
  return { ok: true, groupId: String(v.segment_id), name: String(v.name ?? ""), site: sid };
}

/** 引用核对不过时的报错（建草稿、改人群） */
export function failSegment(code: Exclude<SegmentResolution, { ok: true }>["code"]): never {
  if (code === "onsite_segment_missing") fail(404, "找不到这个人群：可能已被删除，刷新后再选", undefined, { code: "onsite_segment_not_found" });
  if (code === "onsite_segment_not_audience") fail(400, "选的不是人群：站内触达只能投给本体里的「人群」（Ptengine 分群）", undefined, { code });
  fail(400, "这个人群属于别的 Ptengine 档案：访客身份按档案算，只能选这条所属档案的人群", undefined, { code });
}

/** 改人群 / 建草稿时核对：本体看得到 + 是这个档案的人群 */
export async function checkSegmentRef(ctx: Context, ref: OnsiteSegmentRef, sid: string): Promise<{ groupId: string; name: string }> {
  const { getAsset } = await import("../assets/repo.ts");
  await getAsset(asUser(ctx), ref.ontologyId, { need: "view", kinds: ["ontology"], withData: false });
  const r = await resolveSegment(ctx.workspaceId, ref, sid);
  if (!r.ok) failSegment(r.code);
  return { groupId: r.groupId, name: r.name };
}

/**
 * 这条的人群 → 投放用的人群（前提检查、发布）：全部访客 / 分群编号 / 条件。画像没关联人群、人群对象没了、属于别的档案时给原因码。
 */
export async function resolveAudience(workspaceId: string, a: OnsiteAudience, sid: string): Promise<{ ok: true; audience: ResolvedAudience } | { ok: false; code: string }> {
  if (a.source === "all") return { ok: true, audience: { kind: "all" } };
  if (a.source === "condition") return { ok: true, audience: { kind: "conditions", conditions: a.conditions } };
  // 画像来源：画像要还在企划里（企划在回收站 / 不在了、画像被改名或删除 → 原因码，不按旧画像投）
  if (a.source === "persona" && !(await personaExists(workspaceId, a.persona.planId, a.persona.name))) return { ok: false, code: "onsite_persona_missing" };
  const ref = a.segment;
  if (!ref) return { ok: false, code: "onsite_persona_unlinked" };
  const r = await resolveSegment(workspaceId, ref, sid);
  return r.ok ? { ok: true, audience: { kind: "group", groupId: r.groupId } } : { ok: false, code: r.code };
}

/** 企划（不在回收站）里还有没有这个画像（按库读，不按调用者权限——前提检查与发布都要判断这条本身还成不成立） */
async function personaExists(workspaceId: string, planId: string, name: string): Promise<boolean> {
  const { Assets, Plans } = await import("../db/entities.ts");
  const a = await repo(Assets).findOne({ where: { id: planId, workspaceId }, select: { id: true, deletedAt: true } });
  if (!a || a.deletedAt) return false;
  const row = await repo(Plans).findOne({ where: { id: planId, workspaceId }, select: { id: true, draftSha: true } });
  if (!row?.draftSha) return false;
  const { getBlobText } = await import("../blobs/store.ts");
  const { parseDraft } = await import("../../shared/plans/schema.ts");
  return parseDraft(await getBlobText(workspaceId, row.draftSha)).messaging.personas.some((p) => p.name === name);
}

/** 冲突检查用的人群比较键（同一人群 = 同一个分群，或同一组条件，或都是全部访客） */
export function audienceKey(a: ResolvedAudience | null): string {
  if (!a) return "invalid";
  if (a.kind === "all") return "all";
  if (a.kind === "group") return `group:${a.groupId}`;
  return `cond:${JSON.stringify(a.conditions)}`;
}

// ── 企划画像 → 人群（AI 推荐、采用后回写画像关联）──────────────────────

const suggestionSchema = z.object({
  segments: z.array(z.object({ id: z.string(), reason: z.string().min(1).max(400) })).max(3),
  conditions: z.object({ conditions: z.unknown(), reason: z.string().min(1).max(400) }).nullable().optional(),
});

/**
 * 画像还没关联人群时的推荐（POST /onsite-messages/persona-suggestions）：读这个档案的人群，让模型按画像的 JTBD / 分析对照每个人群的条件，
 * 挑最接近的 1–3 个并写一句依据；人群对不上时可以给一组条件人群（只收能准确翻译的几种条件）。只出建议，不写任何东西。
 * 理解画像与人群的意思交给模型；程序只核对模型给的编号在列表里、条件过 schema。
 */
export async function suggestPersonaAudiences(ctx: Context, input: { planId: string; persona: string; profileId: string }, ui: Locale): Promise<OnsitePersonaSuggestions> {
  const { loadPlan } = await import("../plans/service.ts");
  const plan = await loadPlan(ctx, input.planId, "view");
  // 每次都调一次模型：按人 + 企划限流（10 分钟 20 次，跨节点）
  const rl = await rateLimit(`onsite-suggest:${ctx.userId || ctx.apiKeyId || "anon"}:${plan.asset.id}`, SUGGEST_LIMIT.n, SUGGEST_LIMIT.windowMs);
  if (!rl.ok) fail(429, "推荐得太频繁了，{n} 秒后再试", { n: rl.retryAfter }, { code: "onsite_suggest_throttled", details: { retryAfter: rl.retryAfter } });
  const persona = plan.draft.messaging.personas.find((p) => p.name === input.persona);
  if (!persona) fail(404, "企划里没有画像「{name}」：可能已被改名或删除，刷新后再选", { name: input.persona }, { code: "onsite_persona_not_found" });
  const list = await listProfileAudiences(ctx, input.profileId, ui);
  const linked = (plan.draft.personaAudiences ?? []).find((x) => x.persona === input.persona) ?? null;
  // 档案里一个人群都没有时照样问：模型可以按画像给一组条件人群
  const { completeOnce } = await import("../engine/complete.ts");
  const { system, user } = personaSuggestPrompt(persona!, list.items, ui);
  let text = "";
  try {
    text = await completeOnce(ctx, { system, user }, { source: "plan_ai", sourceRef: `plan:${plan.asset.id}`, maxTokens: 800 });
  } catch (e) {
    if ((e as { skip?: boolean })?.skip) fail(409, "工作空间还没有可用的模型，没法推荐人群：直接从列表里选一个", undefined, { code: "onsite_suggest_unavailable" });
    throw new ApiError(502, msg("推荐人群没成功，稍后重试，或直接从列表里选一个"), { code: "onsite_suggest_failed" });
  }
  const parsed = parsePersonaSuggestion(text, list.items);
  if (!parsed) throw new ApiError(502, msg("推荐人群没成功，稍后重试，或直接从列表里选一个"), { code: "onsite_suggest_failed" });
  // 最多两个候选（多了反而难选）；条件人群总给一组，界面上「按画像建条件人群」
  const segments = parsed.segments.slice(0, 2);
  return {
    profile: list.profile,
    linked,
    segments,
    conditions: parsed.conditions,
    ontology: list.ontology,
    stale: list.stale,
  };
}

/** 画像推荐人群的提示词（真实模型小对照与线上同一份） */
export function personaSuggestPrompt(persona: { name: string; analysis: { bullet: string; point?: string; details: string }[] }, items: OnsiteAudienceItem[], ui: Locale): { system: string; user: string } {
  const lines = items.map((s, i) => `${i + 1}. id=${s.ref.oid} | ${s.name}${s.rule ? ` | ${s.rule}` : ""}`).join("\n");
  const analysis = persona.analysis.map((a) => `- ${a.bullet}${a.point ? `: ${a.point}` : ""}${a.details ? ` — ${a.details.slice(0, 300)}` : ""}`).join("\n");
  // i18n-ignore：给模型的指令（英文结构；回答语言跟用户界面）
  const system = [
    "You match a marketing persona to the website visitor segments of one site. A segment is a group of visitors the analytics tool picks from their visit behaviour; the rule text says how.",
    "Pick at most 2 segments whose visitors are most likely this persona: compare the persona's job-to-be-done and situation with each segment's name and rule. Only pick a segment when its name or rule clearly relates to the persona; pick none if nothing fits — an empty list is a good answer. Each reason must explain exactly why THAT segment's name or rule matches THIS persona — never reuse one reason for two segments, never describe a segment you did not pick.",
    'Always also propose visit conditions that describe the persona (the user may prefer them over a segment). Use only these fields, all ANDed: {"field":"visitor","is":"new"|"returning"}, {"field":"source","op":"is"|"is_not","values":["ad"|"referral"|"search"|"social"|"ai_search"|"direct"]}, {"field":"utm_source"|"utm_medium"|"utm_campaign","op":"is"|"is_not"|"contains"|"not_contains","values":[...]}, {"field":"landing_page","op":"is"|"contains"|"starts_with"|"not_contains","values":["full https URL or path fragment"]}, {"field":"device","values":["pc"|"mobile"|"tablet"]}, {"field":"country","op":"is"|"is_not","values":["English country name as the analytics tool stores it, e.g. Japan, United Kingdom"]}. Only use conditions the persona text supports; do not invent UTM values or URLs that are not in the persona.',
    `Write each reason as one short sentence in ${ui === "ja" ? "Japanese" : ui === "en" ? "English" : "Simplified Chinese"} that cites the persona's job and the segment's name or rule (or, for conditions, why they describe the persona). Never invent segment ids; copy them exactly.`,
    'Reply with JSON only: {"segments":[{"id":"<segment id>","reason":"..."}],"conditions":{"conditions":[...],"reason":"..."}}',
  ].join("\n");
  return { system, user: `Persona: ${persona.name}\n${analysis}\n\nSegments:\n${lines}` };
}

/** 读模型的回答：只收列表里的编号（去重、最多 3 个）、过 schema 的条件；读不出 null */
export function parsePersonaSuggestion(text: string, items: OnsiteAudienceItem[]): { segments: (OnsiteAudienceItem & { reason: string })[]; conditions: { conditions: OnsiteCondition[]; reason: string } | null } | null {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  let parsed: z.infer<typeof suggestionSchema>;
  try {
    const r = suggestionSchema.safeParse(JSON.parse(text.slice(a, b + 1)));
    if (!r.success) return null;
    parsed = r.data;
  } catch {
    return null;
  }
  const byOid = new Map(items.map((s) => [s.ref.oid, s]));
  const seen = new Set<string>();
  const segments = parsed.segments.flatMap((x) => {
    const s = byOid.get(x.id);
    if (!s || seen.has(x.id)) return [];
    seen.add(x.id);
    return [{ ...s, reason: x.reason }];
  });
  const cond = parsed.conditions ? conditionsSchema.safeParse(parsed.conditions.conditions) : null;
  return { segments, conditions: cond?.success ? { conditions: cond.data as OnsiteCondition[], reason: parsed.conditions!.reason } : null };
}

// ── 画像关联变了：跟着走的站内触达草稿一起改 ─────────────────────────────

type Ref = { ontologyId: string; oid: string };
const sameRef = (a: Ref | null | undefined, b: Ref | null | undefined) => (a ?? null) === (b ?? null) || (!!a && !!b && a.oid === b.oid && a.ontologyId === b.ontologyId);

/**
 * 画像 persona 的关联从 from 变成 to：这份企划、这个画像出发、还在草稿 / 已停止、而且人群正是「跟着画像关联」的（现在的人群 = from，或还没选）那几条，
 * 人群改成 to（to 不属于这条的档案时回到还没选）。自己另选过人群的不动；投放中的不动（改投放中的人群要走更新投放卡）。返回改了的几条。
 */
export async function syncPersonaRows(workspaceId: string, planId: string, persona: string, from: Ref | null, to: Ref | null, o: { except?: string } = {}): Promise<string[]> {
  const { OnsiteMessages } = await import("../db/entities.ts");
  const { In } = await import("typeorm");
  const { parseAudience } = await import("../../shared/onsite/schema.ts");
  const rows = await repo(OnsiteMessages).find({ where: { workspaceId, status: In(["draft", "stopped"]) }, select: { id: true, sid: true, audience: true, updatedAt: true } });
  const out: string[] = [];
  for (const r of rows) {
    if (r.id === o.except) continue;
    const a = parseAudience(r.audience);
    if (!a || a.source !== "persona" || a.persona.planId !== planId || a.persona.name !== persona) continue;
    if (a.segment && !sameRef(a.segment, from)) continue;
    const next = to && (await resolveSegment(workspaceId, to, r.sid)).ok ? to : null;
    if (sameRef(a.segment, next)) continue;
    const w = await repo(OnsiteMessages).update({ id: r.id, workspaceId, updatedAt: r.updatedAt, status: In(["draft", "stopped"]) } as never, { audience: JSON.stringify({ ...a, segment: next }), updatedAt: Date.now() });
    if (w.affected) out.push(r.id);
  }
  return out;
}

/** 企划的画像关联整体从 before 变成 after（撤回企划修订时）：逐个变了的画像同步 */
export async function syncPersonaLinks(workspaceId: string, planId: string, before: { persona: string; segment: Ref }[], after: { persona: string; segment: Ref }[]): Promise<void> {
  const names = new Set([...before, ...after].map((x) => x.persona));
  for (const name of names) {
    const a = before.find((x) => x.persona === name)?.segment ?? null;
    const b = after.find((x) => x.persona === name)?.segment ?? null;
    if (!sameRef(a, b)) await syncPersonaRows(workspaceId, planId, name, a, b);
  }
}
