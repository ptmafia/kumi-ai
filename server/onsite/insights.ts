/**
 * 站内触达的 AI 解读（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 31；设计 §9.11「AI 解读」）：读这条的数据给 1–2 条建议，每条 = 一处可撤回的草稿改动，
 * 上线仍走「更新投放」确认卡。做法同生成草稿（server/onsite/generate.ts）：一次模型调用只交 JSON，服务端逐项核对，不合格把问题告诉模型重来一次，仍不合格 502 onsite_ai_invalid。
 *
 * - 素材（只读，按调用者权限）：与数据页签同一份数（server/onsite/report.ts：合计、PC / 手机、最近 14 天、点击率连续下降、目标）、创意里的文字（data-pt-id → 文字）、
 *   现在的出现时机与频次、人群、档案里能选的人群（本体「人群」对象，真实的对象 id）、以前对同一人群 / 画像 / 页面记过的结论（find_context 的 onsite.conclusion）。
 * - 数据少（曝光不到 100 人）不调模型：返回空、smallSample = true（页签写「数据还少，先不下结论」）。每条每分钟最多解读一次（跨节点计数，429 onsite_insights_throttled）。
 * - 三种建议：copy（按 data-pt-id 换文字，id 必须是创意里有文字的元素）/ timing（出现时机整项或频次，按规则 schema 与形式核对）/ audience（换成档案里的一个人群对象）。
 *   依据：模型只交「哪个指标 / 哪个对象」（metric:clickRate、object:<id>），数字由服务端从报告里填，不让模型写数。
 * - 存：onsite_messages.insights（最近一次；采用时从这里取，不收客户端给的改动）。
 * - 采用：copy = 一笔创意修订（source ai、标签「数据建议：…」、origin onsite-insight:<key>，可撤回：POST …/insights/:key/undo 恢复那一笔之前的创意，之后又改过就拒绝）；
 *   timing / audience：草稿 / 已停止时直接改规则（同 PUT targeting，记下改前的那一份，撤回换回去）；投放中 / 已排期 409 onsite_insight_live，界面用视图里的 input
 *   打开「更新投放」确认卡（服务端照常核对），确认之后界面再调一次 adopt：行上的规则 / 人群已经是建议的那一份时记成已采用。不自动发布。
 *   采用时先条件写占住这条建议（两个人同时点只有一个成），再写修订 / 规则；写失败把状态退回。
 */
import { randomUUID } from "node:crypto";
import { IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { OnsiteMessages, OntoObjects, type OnsiteMessageRow } from "../db/entities.ts";
import { ApiError, audit, fail, now, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { jsonOfRow, onsiteAudienceSchema, type OnsiteAudience } from "../../shared/onsite/schema.ts";
import { ONSITE_FREQUENCIES, parseRules, rulesProblem, startSchema, type OnsiteRules } from "../../shared/onsite/rules.ts";
import { pctText, type OnsiteInsight, type OnsiteInsightChange, type OnsiteInsightEvidence, type OnsiteInsights, type OnsiteInsightsView, type OnsiteReport } from "../../shared/onsite/report.ts";
import type { OnsiteUpdateInput } from "../../shared/onsite/api.ts";
import { AUDIENCE_TYPE } from "../ontology/packs/ptengine.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const T = {
  notReady: msg("这条站内触达还没有数据，AI 解读要等投放后有了曝光"),
  notFound: msg("找不到这条建议：可能已经换成新的解读了，刷新后再看"),
  stale: msg("这处文字在建议之后改过了，不能直接采用：让 AI 按现在的内容重新解读"),
  live: msg("这条正在投放：改出现时机或人群要走「更新投放」并确认"),
  undoBlocked: msg("撤回不了：这一笔之后又有改动。请直接修改"),
  label: msg("数据建议：{title}"),
  throttled: msg("刚刚解读过，{n} 秒后再试"),
};
/** 模型可见的指标（依据）：服务端按报告填数 */
const METRICS = ["views", "clickRate", "closeRate", "submitRate", "goalRate", "pcClickRate", "mobileClickRate", "ctrDownDays"] as const;
type Metric = (typeof METRICS)[number];
const METRIC_LABEL: Record<Metric, string> = {
  views: msg("曝光人数"),
  clickRate: msg("点击率"),
  closeRate: msg("关闭率"),
  submitRate: msg("提交率"),
  goalRate: msg("目标达成率"),
  pcClickRate: msg("电脑上的点击率"),
  mobileClickRate: msg("手机上的点击率"),
  ctrDownDays: msg("点击率连续下降天数"),
};

function metricValue(r: OnsiteReport, m: Metric): string | null {
  const t = r.totals;
  if (!t) return null;
  switch (m) {
    case "views":
      return String(t.views);
    case "clickRate":
      return pctText(t.clickRate);
    case "closeRate":
      return pctText(t.closeRate);
    case "submitRate":
      return t.views ? pctText(t.submits / t.views) : null;
    case "goalRate":
      return r.goal ? pctText(r.goal.rate) : null;
    case "pcClickRate":
      return r.devices ? pctText(r.devices.pc.clickRate) : null;
    case "mobileClickRate":
      return r.devices ? pctText(r.devices.mobile.clickRate) : null;
    case "ctrDownDays":
      return String(r.ctrDownDays);
  }
}

/** 创意里有文字、没有子元素的块（data-pt-id → 文字）；建议只能换这些 */
async function creativeTexts(source: string): Promise<{ id: string; text: string }[]> {
  const { core } = await import("../landing-pages/core.ts");
  const doc = core.parse(source);
  const out: { id: string; text: string }[] = [];
  for (const el of Array.from(doc.querySelectorAll("[data-pt-id]")) as Element[]) {
    if (el.children.length) continue;
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    const id = el.getAttribute("data-pt-id") ?? "";
    if (text && id && text !== "×" && out.length < 16) out.push({ id, text: text.slice(0, 200) });
  }
  return out;
}

/** 这条现在的创意（对象存储；调用方已按权限读过这一行） */
async function loadCreativeDoc(row: OnsiteMessageRow): Promise<{ source: string }> {
  if (!row.creativeSha) return { source: "" };
  const { getBlobText } = await import("../blobs/store.ts");
  const { decodeCreative } = await import("../../shared/onsite/creative.ts");
  return { source: decodeCreative(await getBlobText(row.workspaceId, row.creativeSha), row.form as "popup")?.source ?? "" };
}

/** 给模型看的人群 / 页面 / 出现时机，与检索以前结论用的对象名 */
async function describeForModel(row: OnsiteMessageRow, ui: Locale): Promise<{ audience: string; pages: string; start: string; objects: string[] }> {
  const { subjectsOfRow } = await import("./learning.ts");
  const s = await subjectsOfRow(row);
  const rules = parseRules(row.rules);
  const { startText } = await import("../../shared/onsite/describe.ts");
  const audience = s.segment ? `segment "${s.segment.name}"` : s.persona ? `persona "${s.persona.name}"` : s.audience === "condition" ? "condition audience" : "all visitors";
  return { audience, pages: s.pages.map((p) => p.name).join(", ") || "-", start: rules ? startText(ui, rules) : "-", objects: [s.segment?.name, s.persona?.name, ...s.pages.map((p) => p.name)].filter((x): x is string => !!x) };
}

type Candidate = { ontologyId: string; oid: string; name: string; rule: string | null };
async function candidateSegments(row: OnsiteMessageRow): Promise<Candidate[]> {
  const rows = await repo(OntoObjects).find({ where: { workspaceId: row.workspaceId, type: AUDIENCE_TYPE, deletedAt: IsNull() }, select: { id: true, ontologyId: true, value: true }, take: 500 });
  return rows
    .map((o) => ({ o, v: jsonOfRow<Record<string, unknown>>(o.value, {}) }))
    .filter((x) => x.v.site === row.sid && x.v.name)
    .slice(0, 12)
    .map((x) => ({ ontologyId: x.o.ontologyId, oid: x.o.id, name: String(x.v.name), rule: x.v.rule ? String(x.v.rule) : null }));
}

// i18n-ignore：给模型看的系统提示（输出 JSON，语言随调用方指定）
const SYSTEM = [
  "You review the results of ONE on-site message (a popup or sticky bar on a web page) for a DTC marketing team and propose at most 2 concrete, small changes.",
  'Return ONLY one JSON object: {"items":[{"title":string,"why":string,"evidence":[string],"change":{...}}]} with 1 or 2 items.',
  'change is ONE of: {"kind":"copy","texts":[{"id":"<data-pt-id>","after":"<new text>"}]} (only ids from the creative texts list; keep the same role: headline stays short, button = action + benefit)',
  '| {"kind":"timing","start":{...}} (start rule: {"kind":"delay","seconds":n} | {"kind":"scroll","percent":10..100 step 10} | {"kind":"exit_intent","mobileSeconds":n} | {"kind":"idle","seconds":n})',
  '| {"kind":"timing","frequency":"per_visit"|"per_visitor"|"every_view"} | {"kind":"audience","segment":"<object id from the segments list>"}.',
  "title: the change in a few words. why: ONE sentence that ties the change to the numbers (do not write any number yourself; the numbers are shown next to it).",
  'evidence: 1-3 refs: "metric:<views|clickRate|closeRate|submitRate|goalRate|pcClickRate|mobileClickRate|ctrDownDays>" or "object:<id>" (a segment id or a past conclusion id from the materials).',
  "Prefer the change with the clearest signal: high close rate → softer copy or later timing; low click rate → clearer button / benefit; mobile much worse than PC → timing for phones; click rate falling for days → refresh copy.",
  "Never invent facts, scarcity or discounts that are not already in the creative or materials. Do not propose publishing.",
].join("\n");

type RawItem = { title: string; why: string; evidence: string[]; change: Record<string, unknown> };
const LANG: Record<Locale, string> = { zh: "Simplified Chinese", ja: "Japanese", en: "English" };

function parseItems(text: string): RawItem[] | null {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return null;
  try {
    const v = JSON.parse(m[0]) as { items?: unknown };
    if (!Array.isArray(v.items)) return null;
    return v.items.map((x) => {
      const o = (x ?? {}) as Record<string, unknown>;
      return { title: typeof o.title === "string" ? o.title.trim() : "", why: typeof o.why === "string" ? o.why.trim() : "", evidence: Array.isArray(o.evidence) ? o.evidence.filter((e): e is string => typeof e === "string") : [], change: (o.change ?? {}) as Record<string, unknown> };
    });
  } catch {
    return null;
  }
}

type Ctx = { texts: { id: string; text: string }[]; segments: Candidate[]; learningIds: Set<string>; rules: OnsiteRules; form: "popup" | "sticky_bar" };

/** 模型交的这一份哪里不合格（给模型看的英文说明）；合格时给出核对后的改动 */
export function insightProblems(items: RawItem[] | null, c: Ctx): { problems: string[]; changes: (OnsiteInsightChange | null)[] } {
  if (!items) return { problems: ["The reply was not a JSON object with an items array."], changes: [] };
  const problems: string[] = [];
  if (!items.length || items.length > 2) problems.push("items must have 1 or 2 entries.");
  const changes: (OnsiteInsightChange | null)[] = [];
  items.slice(0, 2).forEach((it, i) => {
    const at = `items[${i}]`;
    if (!it.title || it.title.length > 60) problems.push(`${at}.title must be 1-60 characters.`);
    if (!it.why || it.why.length > 240) problems.push(`${at}.why must be 1-240 characters.`);
    if (/\d/.test(it.why)) problems.push(`${at}.why must not contain digits (numbers are shown from the data).`);
    if (!it.evidence.length || it.evidence.length > 3) problems.push(`${at}.evidence must have 1-3 refs.`);
    for (const e of it.evidence) {
      if (e.startsWith("metric:")) {
        if (!(METRICS as readonly string[]).includes(e.slice(7))) problems.push(`${at}.evidence "${e}" is not a known metric.`);
      } else if (e.startsWith("object:")) {
        const id = e.slice(7);
        if (!c.segments.some((s) => s.oid === id) && !c.learningIds.has(id)) problems.push(`${at}.evidence "${e}" is not an id from the materials.`);
      } else problems.push(`${at}.evidence "${e}" must start with metric: or object:.`);
    }
    const ch = it.change;
    if (ch.kind === "copy") {
      const texts = Array.isArray(ch.texts) ? (ch.texts as { id?: unknown; after?: unknown }[]) : [];
      if (!texts.length || texts.length > 3) problems.push(`${at}.change.texts must have 1-3 entries.`);
      const out: { id: string; before: string; after: string }[] = [];
      for (const x of texts) {
        const cur = c.texts.find((t) => t.id === x.id);
        const after = typeof x.after === "string" ? x.after.trim() : "";
        if (!cur) problems.push(`${at}.change.texts id "${String(x.id)}" is not in the creative texts list.`);
        else if (!after || after.length > 160) problems.push(`${at}.change.texts "${cur.id}" after must be 1-160 characters.`);
        else if (after === cur.text) problems.push(`${at}.change.texts "${cur.id}" is unchanged.`);
        else out.push({ id: cur.id, before: cur.text, after });
      }
      changes.push(out.length === texts.length && out.length ? { kind: "copy", texts: out } : null);
    } else if (ch.kind === "timing") {
      const hasStart = ch.start !== undefined;
      const hasFreq = ch.frequency !== undefined;
      if (hasStart === hasFreq) {
        problems.push(`${at}.change timing must have exactly one of start or frequency.`);
        changes.push(null);
      } else if (hasStart) {
        const s = startSchema.safeParse(ch.start);
        const next = s.success ? { ...c.rules, start: s.data } : null;
        if (!s.success || s.data.kind === "page_event") problems.push(`${at}.change.start is not a valid start rule.`);
        else if (rulesProblem(next!, c.form)) problems.push(`${at}.change.start does not fit this message's pages.`);
        else if (JSON.stringify(s.data) === JSON.stringify(c.rules.start)) problems.push(`${at}.change.start is the same as now.`);
        changes.push(s.success && s.data.kind !== "page_event" ? { kind: "timing", start: s.data } : null);
      } else {
        const f = String(ch.frequency);
        if (!(ONSITE_FREQUENCIES as readonly string[]).includes(f)) problems.push(`${at}.change.frequency must be per_visit, per_visitor or every_view.`);
        else if (f === c.rules.frequency) problems.push(`${at}.change.frequency is the same as now.`);
        changes.push((ONSITE_FREQUENCIES as readonly string[]).includes(f) ? { kind: "timing", frequency: f } : null);
      }
    } else if (ch.kind === "audience") {
      const seg = c.segments.find((s) => s.oid === ch.segment);
      if (!seg) problems.push(`${at}.change.segment must be an id from the segments list.`);
      changes.push(seg ? { kind: "audience", segment: { ontologyId: seg.ontologyId, oid: seg.oid, name: seg.name } } : null);
    } else {
      problems.push(`${at}.change.kind must be copy, timing or audience.`);
      changes.push(null);
    }
  });
  return { problems, changes };
}

/** 这条建议要改成的投放设置（timing / audience；界面打开「更新投放」卡、草稿时直接写） */
function inputOf(row: OnsiteMessageRow, change: OnsiteInsightChange): OnsiteUpdateInput | null {
  const rules = parseRules(row.rules);
  if (!rules) return null;
  if (change.kind === "timing") return { rules: { ...rules, ...(change.start ? { start: change.start as OnsiteRules["start"] } : {}), ...(change.frequency ? { frequency: change.frequency as OnsiteRules["frequency"] } : {}) } };
  if (change.kind === "audience") {
    const cur = jsonOfRow<OnsiteAudience | null>(row.audience, null);
    const segment = { ontologyId: change.segment.ontologyId, oid: change.segment.oid };
    const a: OnsiteAudience = cur?.source === "persona" ? { ...cur, segment } : { source: "segment", segment };
    return { audience: onsiteAudienceSchema.parse(a) as OnsiteAudience };
  }
  return null;
}

type Stored = Omit<OnsiteInsights, "items"> & { items: (OnsiteInsight & { prev?: { rules?: string; audience?: string } | null })[] };
const storedOf = (row: Pick<OnsiteMessageRow, "insights">): Stored | null => {
  const v = jsonOfRow<Stored | null>(row.insights, null);
  return v && Array.isArray(v.items) ? v : null;
};

/** 视图：每条的状态（文案建议：建议之后那处文字又改过 → stale） */
async function viewOf(row: OnsiteMessageRow, st: Stored | null): Promise<OnsiteInsightsView | null> {
  if (!st) return null;
  let texts: { id: string; text: string }[] | null = null;
  if (st.items.some((x) => x.change.kind === "copy" && x.status === "open")) {
    texts = await creativeTexts((await loadCreativeDoc(row)).source).catch(() => []);
  }
  return {
    ...st,
    items: st.items.map(({ prev: _prev, ...x }) => {
      let status = x.status;
      if (status === "open" && x.change.kind === "copy" && texts && !x.change.texts.every((t) => texts!.find((c) => c.id === t.id)?.text === t.before)) status = "stale";
      return { ...x, status, input: x.change.kind === "copy" ? null : inputOf(row, x.change) };
    }),
  };
}

export async function insightsView(ctx: Context, id: string): Promise<OnsiteInsightsView | null> {
  const { loadOnsite } = await import("./service.ts");
  const { row } = await loadOnsite(ctx, id, "view");
  return viewOf(row, storedOf(row));
}

/** AI 解读（POST /onsite-messages/:id/insights）：编辑者以上 + 这条 edit */
export async function generateInsights(ctx: Context, id: string, ui: Locale): Promise<OnsiteInsightsView> {
  const { loadOnsite } = await import("./service.ts");
  const { row } = await loadOnsite(ctx, id, "edit");
  const { rateLimit } = await import("../cluster/ratelimit.ts");
  const rl = await rateLimit(`onsite-insights:${row.id}`, 1, 60_000);
  if (!rl.ok) throw new ApiError(429, T.throttled, { params: { n: rl.retryAfter }, code: "onsite_insights_throttled", retryAfter: rl.retryAfter });
  const R = await import("./report.ts");
  const r = await R.onsiteReport(ctx, id, ui, { period: "all" });
  if (r.state === "not_started" || (r.state === "ready" && !r.totals)) fail(409, T.notReady, undefined, { code: "onsite_insight_not_ready" });
  if (r.state !== "ready") fail(409, "这次没能取到这条的数据（{reason}），AI 解读要等数据取到后再做", { reason: r.problem?.message ?? r.state }, { code: "onsite_insight_unavailable", details: { state: r.state } });
  const save = async (st: Stored) => {
    await repo(OnsiteMessages).update({ id: row.id, workspaceId: row.workspaceId }, { insights: JSON.stringify(st) });
    return (await viewOf({ ...row, insights: JSON.stringify(st) }, st))!;
  };
  if (r.smallSample) return save({ at: now(), creativeRev: row.creativeRev, items: [], smallSample: true });
  const rules = parseRules(row.rules);
  if (!rules) fail(409, "这条的投放规则读不出来，先在「投放」里改好再让 AI 解读", undefined, { code: "onsite_rules_invalid" });
  const texts = await creativeTexts((await loadCreativeDoc(row)).source);
  const segments = await candidateSegments(row);
  // 以前对同一人群 / 画像 / 页面记过的结论
  const { findOnsiteLearnings } = await import("./learning.ts");
  const about = await describeForModel(row, ui);
  const learned = (await findOnsiteLearnings(asUser(ctx), { objects: about.objects, types: ["onsite.conclusion"] }).catch(() => [])).slice(0, 5);
  const t = r.totals!;
  const nums = {
    views: t.views,
    clickRate: pctText(t.clickRate),
    closeRate: pctText(t.closeRate),
    submits: t.submits,
    submitRate: t.views ? pctText(t.submits / t.views) : null,
    ...(r.goal ? { goal: r.goal.label, goalRate: pctText(r.goal.rate) } : {}),
    ...(r.devices ? { pc: { views: r.devices.pc.views, clickRate: pctText(r.devices.pc.clickRate) }, mobile: { views: r.devices.mobile.views, clickRate: pctText(r.devices.mobile.clickRate) } } : {}),
    ctrDownDays: r.ctrDownDays,
    last14: r.days.slice(-14).map((d) => `${d.day} views ${d.views} ctr ${pctText(d.clickRate)}`),
  };
  // i18n-ignore：给模型看的用户提示（结构化素材）
  const user = [
    `Write title and why in ${LANG[ui]}; new copy texts in the same language as the current creative.`,
    `Form: ${row.form === "sticky_bar" ? "sticky bar" : "popup"}. Audience: ${about.audience}. Pages: ${about.pages}. Shows: ${about.start}. Frequency: ${rules!.frequency}.`,
    `Numbers (de-duplicated people): ${JSON.stringify(nums)}`,
    `Creative texts (id: text):\n${texts.map((x) => `- ${x.id}: ${x.text}`).join("\n") || "(none)"}`,
    `Segments you may narrow to (id: name · rule):\n${segments.map((s) => `- ${s.oid}: ${s.name}${s.rule ? ` · ${s.rule}` : ""}`).join("\n") || "(none)"}`,
    `Past conclusions for the same audience / persona / pages (id: sentence):\n${learned.map((e) => `- ${e.id}: ${e.title}`).join("\n") || "(none)"}`,
  ].join("\n");
  const c: Ctx = { texts, segments, learningIds: new Set(learned.map((e) => e.id)), rules: rules!, form: row.form === "sticky_bar" ? "sticky_bar" : "popup" };
  const { completeOnce } = await import("../engine/complete.ts");
  let items: RawItem[] | null = null;
  let checked: ReturnType<typeof insightProblems> = { problems: [], changes: [] };
  for (let attempt = 0; attempt < 2; attempt++) {
    // i18n-ignore：给模型看的重试说明
    const prompt = attempt === 0 ? user : `${user}\n\nYour previous reply had these problems, fix them and reply with the JSON only:\n- ${checked.problems.join("\n- ")}`;
    let text: string;
    try {
      text = (await completeOnce(asUser(ctx), { system: SYSTEM, user: prompt }, { source: "builder", sourceRef: id, maxTokens: 1200, timeoutMs: 60_000, temperature: 0.4 })) as string;
    } catch (e) {
      if ((e as { skip?: boolean }).skip) fail(409, "工作空间还没有能用的模型连接：先在设置里连一个模型", undefined, { code: "onsite_ai_no_model" });
      fail(502, "AI 这次没回答（{reason}），可以重试", { reason: String(e instanceof Error ? e.message : e).slice(0, 120) }, { code: "onsite_ai_failed" });
    }
    items = parseItems(text!);
    checked = insightProblems(items, c);
    if (!checked.problems.length) break;
  }
  if (checked.problems.length || !items) fail(502, "AI 给的建议不合格（{reason}），可以重试", { reason: checked.problems.join(" ").slice(0, 200) }, { code: "onsite_ai_invalid", details: { problems: checked.problems } });
  const evidenceOf = (refs: string[]): OnsiteInsightEvidence[] =>
    refs.flatMap((e): OnsiteInsightEvidence[] => {
      if (e.startsWith("metric:")) {
        const m = e.slice(7) as Metric;
        const v = metricValue(r, m);
        return v === null ? [] : [{ kind: "metric", metric: m, label: translate(ui, METRIC_LABEL[m]), value: v }];
      }
      const oid = e.slice(7);
      const seg = segments.find((s) => s.oid === oid);
      const l = learned.find((x) => x.id === oid);
      return seg ? [{ kind: "object", id: oid, label: seg.name }] : l ? [{ kind: "object", id: oid, label: l.title.slice(0, 120) }] : [];
    });
  const st: Stored = {
    at: now(),
    creativeRev: row.creativeRev,
    smallSample: false,
    items: items!.slice(0, 2).map((it, i) => ({ key: randomUUID().slice(0, 8), title: it.title, why: it.why, evidence: evidenceOf(it.evidence), change: checked.changes[i]!, status: "open", rev: null })),
  };
  await audit(ctx, "onsite_message.insights", row.id, { items: st.items.map((x) => x.change.kind) }).catch(() => undefined);
  return save(st);
}

/** 改一条建议的状态（条件写：insights 还是读到的那一份 old）；返回写进去的那一份（之后再改按它条件写） */
async function setItem(row: Pick<OnsiteMessageRow, "id" | "workspaceId">, old: string | null, st: Stored, key: string, patch: Partial<Stored["items"][number]>): Promise<{ raw: string; st: Stored }> {
  const next: Stored = { ...st, items: st.items.map((x) => (x.key === key ? { ...x, ...patch } : x)) };
  const raw = JSON.stringify(next);
  const r = await repo(OnsiteMessages).createQueryBuilder().update().set({ insights: raw }).where(`id = :id AND "workspaceId" = :ws AND insights = :old`, { id: row.id, ws: row.workspaceId, old }).execute();
  if (!r.affected) fail(409, "这条站内触达刚被改过，刷新后再试", undefined, { code: "onsite_stale" });
  return { raw, st: next };
}

/**
 * 先占住这条建议（条件写成 adopted），再做改动；改动失败把状态退回原样（条件写：还是占住的那一份）。
 * 两个人同时点「采用」只有一个占得到，另一个 409，不会写出两笔修订。done 返回占住之后要补的字段（修订号、改前的那一份）。
 */
async function claimThen<T>(row: OnsiteMessageRow, st: Stored, key: string, work: () => Promise<{ value: T; patch: Partial<Stored["items"][number]> }>): Promise<T> {
  const claimed = await setItem(row, row.insights, st, key, { status: "adopted", rev: null });
  let out: { value: T; patch: Partial<Stored["items"][number]> };
  try {
    out = await work();
  } catch (e) {
    const orig = st.items.find((x) => x.key === key)!;
    await setItem(row, claimed.raw, claimed.st, key, { status: orig.status, rev: orig.rev }).catch(() => undefined);
    throw e;
  }
  if (Object.keys(out.patch).length) await setItem(row, claimed.raw, claimed.st, key, out.patch).catch(() => undefined);
  return out.value;
}

/** 投放中采用时机 / 人群建议：更新投放确认之后（行上的规则 / 人群已经是建议的那一份）才算采用 */
function reflected(row: OnsiteMessageRow, change: OnsiteInsightChange): boolean {
  if (change.kind === "timing") {
    const rules = parseRules(row.rules);
    if (!rules) return false;
    return change.start !== undefined ? JSON.stringify(rules.start) === JSON.stringify(change.start) : rules.frequency === change.frequency;
  }
  if (change.kind === "audience") {
    const a = jsonOfRow<OnsiteAudience | null>(row.audience, null);
    return (a?.source === "segment" || a?.source === "persona") && !!a.segment && a.segment.oid === change.segment.oid;
  }
  return false;
}

/** 采用一条建议（POST …/insights/:key/adopt { baseRev }）：文案 = 一笔可撤回的创意修订；时机 / 人群 = 草稿时直接改规则，投放中 409 onsite_insight_live（走更新投放卡） */
export async function adoptInsight(ctx: Context, id: string, key: string, baseRev: number, ui: Locale): Promise<{ rev: number | null; label: string; view: OnsiteInsightsView | null }> {
  const { loadOnsite } = await import("./service.ts");
  const { row } = await loadOnsite(ctx, id, "edit");
  const st = storedOf(row);
  const it = st?.items.find((x) => x.key === key);
  if (!st || !it) fail(404, T.notFound, undefined, { code: "onsite_insight_not_found" });
  if (it!.status === "adopted") fail(409, "这条建议已经采用了", undefined, { code: "onsite_insight_adopted" });
  const label = translate(ui, T.label, { title: it!.title });
  if (it!.change.kind === "copy") {
    const { loadCreative, writeCreative } = await import("./creative.ts");
    const cur = await loadCreative(ctx, id, "edit", ui);
    const rev = baseRev >= 0 ? baseRev : cur.rev;
    const { core } = await import("../landing-pages/core.ts");
    const doc = core.parse(cur.doc.source);
    for (const t of it!.change.texts) {
      const el = doc.querySelector(`[data-pt-id="${t.id.replace(/"/g, "")}"]`);
      if (!el || el.children.length || (el.textContent ?? "").replace(/\s+/g, " ").trim() !== t.before) fail(409, T.stale, undefined, { code: "onsite_insight_stale" });
      el!.textContent = t.after;
    }
    const source = core.serialize(doc);
    const w = await claimThen(row, st!, key, async () => {
      const r = await writeCreative(ctx, id, rev, { ...cur.doc, source }, { label, source: "ai", origin: `onsite-insight:${key}` });
      return { value: r, patch: { rev: r.rev } };
    });
    await audit(ctx, "onsite_message.insight_adopt", row.id, { key, kind: "copy", rev: w.rev }).catch(() => undefined);
    return { rev: w.rev, label, view: await insightsView(ctx, id) };
  }
  const input = inputOf(row, it!.change);
  if (!input) fail(409, "这条的投放规则读不出来，先在「投放」里改好", undefined, { code: "onsite_rules_invalid" });
  if (row.status !== "draft" && row.status !== "stopped") {
    // 投放中：要走「更新投放」确认卡；确认之后（行上已经是建议的那一份）界面再调一次，这里只记「已采用」（撤回也要走更新投放，不留改前的那一份）
    if (!reflected(row, it!.change)) fail(409, T.live, undefined, { code: "onsite_insight_live", details: { input } });
    await claimThen(row, st!, key, async () => ({ value: null, patch: {} }));
    await audit(ctx, "onsite_message.insight_adopt", row.id, { key, kind: it!.change.kind, via: "update" }).catch(() => undefined);
    return { rev: null, label, view: await insightsView(ctx, id) };
  }
  const { setOnsiteTargeting } = await import("./rules.ts");
  await claimThen(row, st!, key, async () => {
    await setOnsiteTargeting(ctx, id, { ...input!, baseUpdatedAt: Number(row.updatedAt) }, ui);
    return { value: null, patch: { prev: { ...(input!.rules ? { rules: row.rules } : {}), ...(input!.audience ? { audience: row.audience } : {}) } } };
  });
  await audit(ctx, "onsite_message.insight_adopt", row.id, { key, kind: it!.change.kind }).catch(() => undefined);
  return { rev: null, label, view: await insightsView(ctx, id) };
}

/** 撤回采用（POST …/insights/:key/undo）：文案 = 恢复那一笔之前的创意（之后又改过拒绝）；时机 / 人群 = 换回改前的那一份（草稿 / 已停止时） */
export async function undoInsight(ctx: Context, id: string, key: string, ui: Locale): Promise<{ rev: number | null; view: OnsiteInsightsView | null }> {
  const { loadOnsite } = await import("./service.ts");
  const { row } = await loadOnsite(ctx, id, "edit");
  const st = storedOf(row);
  const it = st?.items.find((x) => x.key === key);
  if (!st || !it || it.status !== "adopted") fail(404, T.notFound, undefined, { code: "onsite_insight_not_found" });
  if (it!.change.kind === "copy") {
    if (it!.rev == null || row.creativeRev !== it!.rev) fail(409, T.undoBlocked, undefined, { code: "undo_blocked", details: { currentRev: row.creativeRev } });
    const { ModuleRevisions } = await import("../db/entities.ts");
    const rec = await repo(ModuleRevisions).findOne({ where: { workspaceId: row.workspaceId, assetId: row.id, rev: it!.rev! } });
    if (!rec || rec.origin !== `onsite-insight:${key}`) fail(409, T.undoBlocked, undefined, { code: "undo_blocked" });
    const { revisionSnapshot, UNDO_LABEL_PREFIX } = await import("../modules/revisions.ts");
    const { decodeCreative } = await import("../../shared/onsite/creative.ts");
    const before = decodeCreative(await revisionSnapshot(rec!), row.form as "popup");
    if (!before) fail(409, T.undoBlocked, undefined, { code: "undo_blocked" });
    const { writeCreative } = await import("./creative.ts");
    const w = await writeCreative(ctx, id, row.creativeRev, before!, { label: UNDO_LABEL_PREFIX + rec!.label, source: "ai", origin: `onsite-insight:${key}` });
    await setItem(row, row.insights, st!, key, { status: "undone", rev: null });
    return { rev: w.rev, view: await insightsView(ctx, id) };
  }
  const prev = it!.prev;
  if (!prev) fail(409, T.undoBlocked, undefined, { code: "undo_blocked" });
  if (row.status !== "draft" && row.status !== "stopped") fail(409, T.live, undefined, { code: "onsite_insight_live" });
  const { setOnsiteTargeting } = await import("./rules.ts");
  await setOnsiteTargeting(ctx, id, { ...(prev!.rules ? { rules: JSON.parse(prev!.rules) } : {}), ...(prev!.audience ? { audience: JSON.parse(prev!.audience) } : {}), baseUpdatedAt: Number(row.updatedAt) }, ui);
  await setItem(row, row.insights, st!, key, { status: "undone", prev: null });
  return { rev: null, view: await insightsView(ctx, id) };
}
