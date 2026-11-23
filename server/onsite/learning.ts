/**
 * 站内触达的结论回流（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 31；设计 §9.11「结论」）。做法同 A/B 测试结论（server/abtests/learning.ts）：
 *
 * - 写：停止时（停止卡上勾了「记一条结论」：对话框默认勾、Agent 的 onsite_stop 用户明确要记才带）或数据页签手动「记一条结论」时（曝光满 100 人才记），把那一刻的数冻结成一条记录（OnsiteLearning），存在 onsite_messages.learnings：
 *   人群（本体人群对象）、企划画像、页面、形式、文案、何时出现、曝光 / 点击率 / 关闭率 / 表单提交 / 目标达成率、投放天数，加一句按记的人语言写好的话——
 *   「对「回访的换季敏感」人群，在「CICA 页」，想离开时弹出「试用装只剩 300 份」：14 天曝光 3,400 人，点击率 12%，表单提交 214 条（提交率 6.3%）」。
 *   可以带一句人写的备注；记错了可以删掉（DELETE …/learnings/:lid）。一条站内触达最多 20 条，多了丢最早的。
 * - 读：复用背景信息的检索接口（server/ontology/context/retrieve.ts registerContextProvider）：find_context 按人群 / 画像 / 企划 / 页面 / 这条的名字（objects）、
 *   关键词与原话（只排序）、条目 id（onsite:<资产 id>:<结论 id>）找到——企划诉求设计（plan-messaging 技能定诉求轴前查同一画像 / 人群）、Agent 提方案时都走它。
 *   只给调用者看得到的站内触达（可见范围跟随这条资产）；彻底删除这条时结论随之消失（就在这一行上，不留孤儿）。
 * 类别名 onsite.conclusion（ONSITE_LEARNING_TYPE）。不另建本体类型：理由同 A/B 测试（权限跟随资产、不涨类型数）；「站内触达」对象上已有合计与状态。
 */
import { randomUUID } from "node:crypto";
import { In, IsNull, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, OnsiteMessages, OntoObjects, Users, type OnsiteMessageRow } from "../db/entities.ts";
import { ApiError, audit, fail, now, type Context } from "../store";
import { log } from "../log";
import { LOCALE_TAG, msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { audienceForDisplay, jsonOfRow, type OnsitePersonaRef } from "../../shared/onsite/schema.ts";
import { parseRules } from "../../shared/onsite/rules.ts";
import { learningSentence, ONSITE_LEARNINGS_MAX, ONSITE_MIN_SAMPLE, pctText, type OnsiteLearning, type OnsiteLearningView, type OnsiteReport } from "../../shared/onsite/report.ts";
import { overlaps, type ContextEntry, type ContextQuery } from "../../shared/ontology/context.ts";
import { abLearningClause, type OnsiteAbKeep, type OnsiteAbLearning } from "../../shared/onsite/ab.ts";
import { fold } from "../../shared/text/fold.ts";

export const ONSITE_LEARNING_TYPE = "onsite.conclusion";

const T = {
  noData: msg("这条站内触达还没有数据，先不记结论：等有了曝光再记"),
  smallSample: msg("曝光不到 {n} 人，数据还少，先不记结论：结论会被企划和以后的方案当依据，样本太少容易带偏"),
  notPublished: msg("这条站内触达还没投放过，没有可以记的结论"),
  notFound: msg("找不到这条结论，可能已经删掉了"),
  unavailable: msg("这次没能从 Ptengine 取到数据，结论没记上：稍后在数据页签里「记一条结论」"),
};

export const learningsOf = (row: Pick<OnsiteMessageRow, "learnings">): OnsiteLearning[] => {
  const v = jsonOfRow<OnsiteLearning[]>(row.learnings, []);
  return Array.isArray(v) ? v.filter((x) => x && typeof x.id === "string" && typeof x.sentence === "string") : [];
};

/** 页签上的结论（新的在前，带记的人的名字） */
export async function learningsView(row: Pick<OnsiteMessageRow, "learnings">): Promise<OnsiteLearningView[]> {
  const list = learningsOf(row);
  if (!list.length) return [];
  const users = new Map((await repo(Users).find({ where: { id: In([...new Set(list.map((l) => l.by))]) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return [...list].reverse().map((l) => ({ ...l, byName: users.get(l.by) ?? null }));
}

/** 结论里挂的人群、画像、页面（名字给检索与那一句用） */
export async function subjectsOfRow(row: OnsiteMessageRow): Promise<Pick<OnsiteLearning, "segment" | "persona" | "pages"> & { audience: "all" | "segment" | "persona" | "condition" }> {
  const ws = row.workspaceId;
  const a = audienceForDisplay(row.audience);
  const seg = a.source === "segment" ? a.segment : a.source === "persona" ? a.segment : null;
  let segment: OnsiteLearning["segment"] = null;
  if (seg) {
    const o = await repo(OntoObjects).findOne({ where: { id: seg.oid, workspaceId: ws }, select: { id: true, value: true, deletedAt: true } });
    const name = o && !o.deletedAt ? String(jsonOfRow<Record<string, unknown>>(o.value, {}).name ?? "") : "";
    if (name) segment = { oid: seg.oid, name };
  }
  const pref = jsonOfRow<OnsitePersonaRef | null>(row.personaRef, null);
  const rules = parseRules(row.rules);
  const pageIds = (rules?.pages ?? []).flatMap((x) => (x.kind === "kumi_page" ? [x.pageId] : []));
  const urls = (rules?.pages ?? []).flatMap((x) => (x.kind === "url" ? [x.value] : []));
  const names = new Map((await repo(Assets).find({ where: { id: In([...pageIds, ...(pref ? [pref.planId] : [])]), workspaceId: ws }, select: { id: true, name: true } })).map((x) => [x.id, x.name]));
  return {
    audience: a.source,
    segment,
    persona: pref ? { planId: pref.planId, name: pref.name, plan: names.get(pref.planId) ?? null } : null,
    pages: [...pageIds.map((id) => ({ id, name: names.get(id) ?? id })), ...urls.map((u) => ({ id: null, name: u }))],
  };
}

/** 那一刻的数（数据页签同一份：report.ts） → 冻结成一条结论 */
export async function learningOf(ctx: Context, row: OnsiteMessageRow, c: Pick<OnsiteReport, "totals" | "goal" | "range" | "days">, o: { trigger: OnsiteLearning["trigger"]; note: string | null; ab?: OnsiteAbLearning | null }, ui: Locale): Promise<OnsiteLearning> {
  const t = c.totals!;
  const subjects = await subjectsOfRow(row);
  const rules = parseRules(row.rules);
  const ps = jsonOfRow<{ copy?: string | null; rules?: unknown } | null>(row.publishedSpec, null);
  const { startText } = await import("../../shared/onsite/describe.ts");
  const numberText = (n: number) => new Intl.NumberFormat(LOCALE_TAG[ui]).format(n);
  const l: Omit<OnsiteLearning, "sentence"> = {
    id: randomUUID().slice(0, 12),
    trigger: o.trigger,
    at: now(),
    by: ctx.userId,
    note: o.note?.trim() ? o.note.trim().slice(0, 500) : null,
    form: row.form === "sticky_bar" ? "sticky_bar" : "popup",
    copy: ps?.copy ?? null,
    ...subjects,
    start: rules ? startText(ui, rules) : null,
    numbers: {
      views: t.views,
      clickRate: t.clickRate,
      closeRate: t.closeRate,
      submits: t.submits,
      submitRate: t.views > 0 ? t.submits / t.views : null,
      goal: c.goal && c.goal.source === "ptengine" ? { label: c.goal.label, rate: c.goal.rate } : null,
      days: c.days.length,
    },
    from: c.range?.start ?? null,
    to: c.range?.end ?? null,
    ab: o.ab ?? null,
  };
  const sentence = learningSentence({ ...l, audience: subjects.audience, startText: l.start ?? "" }, (s, p) => translate(ui, s, p), numberText);
  return { ...l, sentence };
}

/** 追加一条（条件写：读到的那一份没变才写，并发时重读再来，最多 3 次；超过上限丢最早的） */
async function appendLearning(row: OnsiteMessageRow, l: OnsiteLearning): Promise<void> {
  let cur = row;
  for (let i = 0; i < 3; i++) {
    const next = [...learningsOf(cur), l].slice(-ONSITE_LEARNINGS_MAX);
    const q = repo(OnsiteMessages).createQueryBuilder().update().set({ learnings: JSON.stringify(next) });
    const r = await (cur.learnings == null ? q.where(`id = :id AND "workspaceId" = :ws AND learnings IS NULL`, { id: cur.id, ws: cur.workspaceId }) : q.where(`id = :id AND "workspaceId" = :ws AND learnings = :old`, { id: cur.id, ws: cur.workspaceId, old: cur.learnings })).execute();
    if (r.affected) return;
    const again = await repo(OnsiteMessages).findOneBy({ id: row.id, workspaceId: row.workspaceId });
    if (!again) fail(404, "找不到资产，或资产不属于当前工作空间");
    cur = again!;
  }
  fail(409, "这条站内触达正在被别人修改，稍后重试", undefined, { code: "onsite_busy" });
}

/** 追加一条已经冻结好的结论（结束 A/B 做完时；同一条重做不重复记） */
export async function appendLearningOnce(row: OnsiteMessageRow, l: OnsiteLearning): Promise<void> {
  const cur = (await repo(OnsiteMessages).findOneBy({ id: row.id, workspaceId: row.workspaceId })) ?? row;
  if (learningsOf(cur).some((x) => x.id === l.id)) return;
  await appendLearning(cur, l);
}

/** 取那一刻的数（与数据页签同一份）；取不到抛 */
async function currentNumbers(ctx: Context, row: OnsiteMessageRow, ui: Locale, kept: OnsiteAbKeep | null = null) {
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  const p = await loadProfile(ctx, row.profileAssetId, "view");
  const tz = p.row.timeZone || "UTC";
  const R = await import("./report.ts");
  const range = (await R.reportRange(row, tz))!;
  const raw = await R.rawDelivery(ctx, row, range, R.boundGoals(row));
  // 这一轮开着 A/B（Task 32）：同一刻的判胜也冻结进来（样本不够时不带）
  const A = await import("./abtest.ts");
  const j = A.liveAbOf(row) && row.abStartedAt != null ? await A.abJudge(ctx, row, tz, { goalName: true }) : null;
  const ab = j ? A.abLearningOf(j.judgement, j.live, j.goal.name, kept) : null;
  return { ...(await R.composeReport(row, raw, range, tz, ui)), range: { ...range, timeZone: tz }, ab, abJudged: !!j };
}

/**
 * 结束 A/B 时的结论（确认卡与确认时算；那一刻的数冻结，做完时才写进 learnings）：A/B 样本不够（每版曝光不到 100 人、达成不到门槛）时不记（null）。
 * 取数出错抛（确认卡上写「数这次没取到」，结论不记、结束照常）。
 */
export async function abEndLearning(ctx: Context, row: OnsiteMessageRow, keep: OnsiteAbKeep, ui: Locale): Promise<OnsiteLearning | null> {
  const c = await currentNumbers(ctx, row, ui, keep);
  // 小样本按 A/B 的口径（judgeAbTest insufficient：有版本曝光不到 100 人或达成不到门槛 → abLearningOf 给 null），不再看整条的曝光
  if (!c.ab) return null;
  return learningOf(ctx, row, c, { trigger: "ab_end", note: null, ab: c.ab }, ui);
}

/**
 * 手动「记一条结论」（POST /onsite-messages/:id/learnings）：编辑者以上 + 这条 edit；投放过、曝光满 ONSITE_MIN_SAMPLE 人才记（与 A/B 测试判胜同一个门槛：
 * 结论会被企划与以后的方案当依据，样本太少容易带偏；没有曝光 409 onsite_learning_no_data，不到 100 人 409 onsite_learning_small_sample）。
 */
export async function recordLearning(ctx: Context, id: string, input: { note?: string | null }, ui: Locale): Promise<OnsiteLearningView> {
  const { loadOnsite } = await import("./service.ts");
  const { row } = await loadOnsite(ctx, id, "edit");
  if (!row.engageId || row.publishedAt == null) fail(409, T.notPublished, undefined, { code: "onsite_learning_not_published" });
  let c: Awaited<ReturnType<typeof currentNumbers>>;
  try {
    c = await currentNumbers(ctx, row, ui);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 403 || e.code === "ptengine_reconnect")) throw e;
    fail(502, T.unavailable, undefined, { code: "onsite_learning_unavailable" });
  }
  if (!c!.totals || c!.totals.views <= 0) fail(409, T.noData, undefined, { code: "onsite_learning_no_data" });
  if (c!.totals!.views < ONSITE_MIN_SAMPLE) fail(409, T.smallSample, { n: ONSITE_MIN_SAMPLE }, { code: "onsite_learning_small_sample" });
  const l = await learningOf(ctx, row, c!, { trigger: "manual", note: input.note ?? null, ab: c!.ab }, ui);
  await appendLearning(row, l);
  await audit(ctx, "onsite_message.learning", row.id, { learning: l.id, trigger: "manual" }).catch(() => undefined);
  return (await learningsView({ learnings: JSON.stringify([l]) }))[0]!;
}

/**
 * 停止时记的结论（startStop 确认之后调；勾了才记）：尽力而为——没有曝光（no_data）、曝光不到 ONSITE_MIN_SAMPLE 人（small_sample）、数取不到（unavailable）
 * 都不记（返回原因，停止照常），之后可以在数据页签手动记。
 */
export async function recordStopLearning(ctx: Context, row: OnsiteMessageRow, note: string | null, ui: Locale): Promise<{ learning: OnsiteLearning | null; skipped: "no_data" | "small_sample" | "unavailable" | null }> {
  try {
    const c = await currentNumbers(ctx, row, ui);
    if (!c.totals || c.totals.views <= 0) return { learning: null, skipped: "no_data" };
    if (c.totals.views < ONSITE_MIN_SAMPLE) return { learning: null, skipped: "small_sample" };
    const l = await learningOf(ctx, row, c, { trigger: "stop", note, ab: c.ab }, ui);
    await appendLearning(row, l);
    await audit(ctx, "onsite_message.learning", row.id, { learning: l.id, trigger: "stop" }).catch(() => undefined);
    return { learning: l, skipped: null };
  } catch (e) {
    log.warn("[onsite] 停止时的结论没记上", { id: row.id, err: e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e) });
    return { learning: null, skipped: "unavailable" };
  }
}

/** 删掉一条结论（DELETE /onsite-messages/:id/learnings/:lid）：编辑者以上 + 这条 edit */
export async function deleteLearning(ctx: Context, id: string, lid: string): Promise<void> {
  const { loadOnsite } = await import("./service.ts");
  for (let i = 0; i < 3; i++) {
    const { row } = await loadOnsite(ctx, id, "edit");
    const list = learningsOf(row);
    if (!list.some((l) => l.id === lid)) fail(404, T.notFound, undefined, { code: "onsite_learning_not_found" });
    const next = list.filter((l) => l.id !== lid);
    const r = await repo(OnsiteMessages)
      .createQueryBuilder()
      .update()
      .set({ learnings: next.length ? JSON.stringify(next) : null })
      .where(`id = :id AND "workspaceId" = :ws AND learnings = :old`, { id: row.id, ws: row.workspaceId, old: row.learnings })
      .execute();
    if (r.affected) {
      await audit(ctx, "onsite_message.learning_delete", row.id, { learning: lid }).catch(() => undefined);
      return;
    }
  }
  fail(409, "这条站内触达正在被别人修改，稍后重试", undefined, { code: "onsite_busy" });
}

// ── 检索（find_context 的一个来源）─────────────────────────────

const TYPE_TITLE = msg("onsite-learning::站内触达结论");
const USAGE = msg("onsite-learning::做企划的诉求设计、给某个人群 / 画像 / 页面提站内触达方案前，先看以前对同一人群、画像、页面说过什么、在什么时机、效果如何：沿着效果好的说法和时机提，不重复已经证明没用的。");
const F = {
  onsite: msg("onsite-learning::站内触达"),
  segment: msg("onsite-learning::人群"),
  persona: msg("onsite-learning::企划画像"),
  plan: msg("onsite-learning::企划"),
  pages: msg("onsite-learning::页面"),
  form: msg("onsite-learning::形式"),
  copy: msg("onsite-learning::文案"),
  start: msg("onsite-learning::何时出现"),
  views: msg("onsite-learning::曝光人数"),
  ctr: msg("onsite-learning::点击率"),
  close: msg("onsite-learning::关闭率"),
  submits: msg("onsite-learning::表单提交"),
  submitRate: msg("onsite-learning::提交率"),
  goal: msg("onsite-learning::目标达成率"),
  days: msg("onsite-learning::投放天数"),
  note: msg("onsite-learning::备注"),
  ab: msg("onsite-learning::A/B 测试"),
  popup: msg("弹窗"),
  sticky: msg("悬浮条"),
  label: msg("onsite-learning::站内触达「{name}」"),
  cite: msg("onsite-learning::「{sentence}」（{type}{when}；来源：{label}）"),
};
/** 一次最多看多少条站内触达（新的在前） */
const SCAN_MAX = 300;

type Hit = { row: OnsiteMessageRow; l: OnsiteLearning; name: string };

async function visibleLearnings(ctx: Context): Promise<Hit[]> {
  const rows = await repo(OnsiteMessages).find({ where: { workspaceId: ctx.workspaceId, learnings: Not(IsNull()) }, order: { updatedAt: "DESC" }, take: SCAN_MAX });
  if (!rows.length) return [];
  const assets = await repo(Assets).find({ where: { id: In(rows.map((r) => r.id)), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, kind: true, ownerId: true, visibility: true, summary: true, name: true } });
  const { permissionsOf, atLeast } = await import("../assets/acl.ts");
  const perms = await permissionsOf({ ...ctx, trusted: false }, assets as never);
  const ok = new Map(assets.filter((a) => atLeast(perms.get(a.id) ?? "none", "view")).map((a) => [a.id, a.name]));
  const out: Hit[] = [];
  for (const r of rows) {
    if (!ok.has(r.id)) continue;
    for (const l of [...learningsOf(r)].reverse()) out.push({ row: r, l, name: ok.get(r.id)! });
  }
  return out;
}

const fmt = (d: string | null) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : "");

function entryOf(h: Hit, why: ContextEntry["why"], ui: Locale): ContextEntry {
  const l = h.l;
  const n = l.numbers;
  const k = (s: string) => translate(ui, s);
  const sep = translate(ui, msg("、"));
  const fields: Record<string, unknown> = {
    [k(F.onsite)]: h.name,
    ...(l.segment ? { [k(F.segment)]: l.segment.name } : {}),
    ...(l.persona ? { [k(F.persona)]: l.persona.name, ...(l.persona.plan ? { [k(F.plan)]: l.persona.plan } : {}) } : {}),
    ...(l.pages.length ? { [k(F.pages)]: l.pages.map((p) => p.name).join(sep) } : {}),
    [k(F.form)]: k(l.form === "sticky_bar" ? F.sticky : F.popup),
    ...(l.copy ? { [k(F.copy)]: l.copy } : {}),
    ...(l.start ? { [k(F.start)]: l.start } : {}),
    [k(F.views)]: n.views,
    [k(F.ctr)]: pctText(n.clickRate),
    ...(n.closeRate !== null ? { [k(F.close)]: pctText(n.closeRate) } : {}),
    ...(n.submits ? { [k(F.submits)]: n.submits, [k(F.submitRate)]: pctText(n.submitRate) } : {}),
    ...(n.goal ? { [k(F.goal)]: `${n.goal.label} ${pctText(n.goal.rate)}` } : {}),
    [k(F.days)]: n.days,
    ...(l.ab ? { [k(F.ab)]: abLearningClause(l.ab, (s, p) => translate(ui, s, p)) } : {}),
    ...(l.note ? { [k(F.note)]: l.note } : {}),
  };
  const relates = [
    ...(l.segment ? [{ type: k(F.segment), title: l.segment.name }] : []),
    ...(l.persona ? [{ type: k(F.persona), title: l.persona.name }] : []),
    ...(l.persona?.plan ? [{ type: k(F.plan), title: l.persona.plan }] : []),
    ...l.pages.map((p) => ({ type: k(F.pages), title: p.name })),
  ];
  const when = l.from ? `${translate(ui, msg("，"))}${fmt(l.from)}–${fmt(l.to)}` : "";
  const label = translate(ui, F.label, { name: h.name });
  return {
    type: ONSITE_LEARNING_TYPE,
    typeTitle: k(TYPE_TITLE),
    kind: "fact",
    id: `onsite:${h.row.id}:${l.id}`,
    title: l.sentence,
    fields,
    time: { from: l.from, to: l.to },
    relates,
    source: { label, at: l.at },
    why,
    cite: translate(ui, F.cite, { sentence: l.sentence, type: k(TYPE_TITLE), when, label }),
  };
}

/** 检索：objects 对人群 / 画像 / 企划 / 页面 / 这条的名字（双向包含，不分大小写与全半角）；ids 点名；关键词与原话只决定是否标 keyword（排序），不过滤 */
export async function findOnsiteLearnings(ctx: Context, q: ContextQuery): Promise<ContextEntry[]> {
  const ui = await readerLocale(ctx);
  if (q.types?.length && !q.types.some((n) => n === ONSITE_LEARNING_TYPE || n === translate(ui, TYPE_TITLE) || n === translate("zh", TYPE_TITLE))) return [];
  const explicit = !!q.types?.length;
  const hits = await visibleLearnings(ctx);
  const ids = new Set((q.ids ?? []).filter((x) => x.startsWith("onsite:")));
  const objs = (q.objects ?? []).map((x) => fold(x).trim()).filter((x) => x.length >= 2);
  const keys = [...(q.keywords ?? []), ...(q.about ? [q.about] : [])].map((x) => fold(x).trim()).filter((x) => x.length >= 2);
  const out: ContextEntry[] = [];
  for (const h of hits) {
    const l = h.l;
    const why: ContextEntry["why"] = [];
    const id = `onsite:${h.row.id}:${l.id}`;
    if (ids.has(id) || ids.has(`onsite:${h.row.id}`)) why.push("id");
    const subjects = [l.segment?.name ?? "", l.persona?.name ?? "", l.persona?.plan ?? "", ...l.pages.map((p) => p.name), h.name].map((x) => fold(x).trim()).filter((x) => x.length >= 2);
    if (objs.some((o) => subjects.some((s) => s.includes(o) || o.includes(s)))) why.push("object");
    const text = fold([l.sentence, l.copy ?? "", l.note ?? "", h.name].join(" "));
    if (keys.some((k) => text.includes(k) || subjects.some((s) => k.includes(s)))) why.push("keyword");
    if (objs.length && !why.includes("object") && !why.includes("id")) continue;
    if (!objs.length && !why.length && q.period && !explicit) {
      if (!overlaps({ from: l.from, to: l.to }, q.period)) continue;
      why.push("time");
    }
    if (!why.length) why.push("standing");
    out.push(entryOf(h, why, ui));
  }
  return out;
}

/** 登记成 find_context 的一个来源（server/index.ts 启动时调一次） */
export async function registerOnsiteLearningProvider(): Promise<void> {
  const { registerContextProvider } = await import("../ontology/context/retrieve.ts");
  registerContextProvider({
    id: ONSITE_LEARNING_TYPE,
    title: (ui) => translate(ui, TYPE_TITLE),
    usage: (ui) => translate(ui, USAGE),
    locale: readerLocale,
    find: (ctx, _rt, q) => findOnsiteLearnings(ctx, q),
  });
}

async function readerLocale(ctx: Context): Promise<Locale> {
  if (!ctx.userId || ctx.userId === "system") return "zh";
  return (await import("../forms/service.ts")).userLocale(ctx.userId).catch(() => "zh" as Locale);
}
