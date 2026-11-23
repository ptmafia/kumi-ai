/**
 * A/B 测试结论回流（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 24；设计 §4.4「结论写进本体」、§4.5「结论回流」）。
 *
 * - 写：测试收尾（推全 / 保留原版 / 停止并记结论）时把结论写成一条背景记录，存在 ab_tests.conclusion 的 record 里（AbLearning：那一刻的数冻结，
 *   页面、企划、企划里引用的商品、改了哪几块、改了什么、假设、胜率与提升、测试起止日期，加一句按发起人语言写好的话——
 *   「「CICA 试用装」首屏：价格诉求换成信赖诉求——版本 B 胜出，胜率 97%，达成率 +12%」）。本体「A/B 测试」对象的「结论」随之更新（ontology.ts）。
 * - 读：复用背景信息的检索接口（server/ontology/context/retrieve.ts registerContextProvider，与外部事件同一套）：find_context 按页面 / 商品 / 企划 / 改了哪几块
 *   （objects）、关键词与用户原话（只排序）、条目 id 找到这些结论——新的企划会话（诉求设计前查同一商品 / 页面以前测过什么）、落地页 AI 会话、Agent 提假设时都走它。
 *   只给调用者看得到的测试（可见范围跟随页面，server/assets/acl.ts）；彻底删除测试时结论随之消失（记录就在测试行上，不留孤儿）。
 * 类别名 abtest.conclusion（shared/abtests/promote.ts AB_LEARNING_TYPE）；条目 id = abtest:<测试 id>。
 */
import { In, IsNull, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AbTests, Assets, PtengineProfiles, type AbTestRow } from "../db/entities.ts";
import type { Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { AB_TEST_ENDED, settingsOfRow, type AbTestStatus } from "../../shared/abtests/schema.ts";
import { AB_LEARNING_TYPE, type AbLearning, type AbResultNumbers } from "../../shared/abtests/promote.ts";
import type { AbConclusion } from "../../shared/abtests/report.ts";
import { overlaps, type ContextEntry, type ContextQuery } from "../../shared/ontology/context.ts";
import { fold } from "../../shared/text/fold.ts";

const L = {
  bWon: msg("「{page}」{name}{where}——版本 B 胜出{numbers}"),
  controlWon: msg("「{page}」{name}{where}——原版胜出{numbers}"),
  noWinner: msg("「{page}」{name}{where}——未判出胜者{numbers}"),
  where: msg("（改了{blocks}）"),
  numbersWin: msg("，胜率 {rate}，达成率 {uplift}"),
  numbersRate: msg("，胜率 {rate}"),
  numbersUplift: msg("，达成率 {uplift}"),
  numbersDays: msg("（测了 {days} 天）"),
  formGoal: msg("Kumi 表单提交"),
  ctaGoal: msg("点击按钮「{name}」"),
};

const pct = (x: number) => `${Math.round(x * 100)}%`;
const signed = (x: number) => {
  const n = Math.round(x * 100);
  return n > 0 ? `+${n}%` : n < 0 ? `−${Math.abs(n)}%` : "±0%";
};

/** 结论的种类：数据给的结果（胜出的是谁）；收尾方式看测试状态 */
export const conclusionKindOf = (n: AbResultNumbers): AbConclusion["kind"] => (n.winner === "b" ? "b_won" : n.winner === "control" ? "control_won" : "no_winner");

/** 一句话（按 ui 语言）：页面、改了哪几块、测试名、结果与数 */
export function sentenceOf(l: Pick<AbLearning, "page" | "blocks" | "result"> & { name: string }, ui: Locale): string {
  const r = l.result;
  const blocks = l.blocks.slice(0, 3).join(translate(ui, msg("、")));
  const where = blocks ? translate(ui, L.where, { blocks }) : "";
  let numbers = "";
  if (r.winner) {
    if (r.winRate != null && r.uplift != null) numbers = translate(ui, L.numbersWin, { rate: pct(r.winRate), uplift: signed(r.uplift) });
    else if (r.winRate != null) numbers = translate(ui, L.numbersRate, { rate: pct(r.winRate) });
    else if (r.uplift != null) numbers = translate(ui, L.numbersUplift, { uplift: signed(r.uplift) });
  } else if (r.days != null) numbers = translate(ui, L.numbersDays, { days: r.days });
  const src = r.winner === "b" ? L.bWon : r.winner === "control" ? L.controlWon : L.noWinner;
  return translate(ui, src, { page: l.page.name, where, name: l.name, numbers });
}

/** 写进本体的那条记录（收尾那一刻的数冻结）。row 是测试行（结束前后都行）；numbers 是确认卡上 / 收尾时的判胜数 */
export async function learningOf(row: AbTestRow, numbers: AbResultNumbers, action: AbLearning["action"], ui: Locale): Promise<AbLearning> {
  const ws = row.workspaceId;
  const names = new Map((await repo(Assets).find({ where: [{ id: row.id }, { id: row.pageId }, ...(row.planId ? [{ id: row.planId }] : [])], select: { id: true, name: true, workspaceId: true, deletedAt: true } })).filter((a) => a.workspaceId === ws).map((a) => [a.id, a]));
  const name = names.get(row.id)?.name ?? row.id;
  const page = { id: row.pageId, name: names.get(row.pageId)?.name ?? row.pageId };
  // 企划：名字与「商品」槽引用的对象（企划素材里用户选的商品）
  let plan: AbLearning["plan"] = null;
  let products: string[] = [];
  const planAsset = row.planId ? names.get(row.planId) : undefined;
  if (row.planId && planAsset && !planAsset.deletedAt) {
    plan = { id: row.planId, name: planAsset.name };
    try {
      const { loadPlan } = await import("../plans/service.ts");
      const p = await loadPlan({ workspaceId: ws, userId: row.createdBy, role: "owner", system: true } as Context, row.planId, "view");
      products = [...new Set(p.draft.intake.refs.filter((r) => r.slot === "product" && r.title.trim()).map((r) => r.title.trim()))].slice(0, 6);
    } catch (e) {
      log.warn("[abtests] 结论没读到企划的商品", { id: row.id, err: e instanceof Error ? e.message : String(e) });
    }
  }
  // 改了哪几块（块名）与改了什么（「「首屏」旧 → 新」）
  const { baseSourceOf } = await import("./service.ts");
  const { changedBlocks, composeVariant, variantStored } = await import("./variant.ts");
  const base = await baseSourceOf(row);
  const blocks = changedBlocks(base, composeVariant(base, await variantStored(row))).map((b) => b.name).filter(Boolean);
  let changes: string[] = [];
  try {
    const { abTestChangeList } = await import("./diff.ts");
    const { summaryLines } = await import("../../shared/abtests/diff.ts");
    changes = summaryLines((await abTestChangeList({ workspaceId: ws, userId: row.createdBy, role: "owner", system: true } as Context, row)).entries, ui).slice(0, 8);
  } catch {
    changes = [];
  }
  const settings = settingsOfRow(row.settings, row.engageVersion);
  const g = settings.goal;
  const goal = !g ? null : g.kind === "form_submit" ? translate(ui, L.formGoal) : g.kind === "cta_click" ? translate(ui, L.ctaGoal, { name: g.ptId }) : null;
  const tz = (await repo(PtengineProfiles).findOne({ where: { id: row.profileAssetId, workspaceId: ws }, select: { id: true, timeZone: true } }))?.timeZone || "UTC";
  const { dayIn } = await import("../landing-pages/block-metrics.ts");
  const day = (ms: number | null | undefined) => (ms == null ? null : dayIn(Number(ms), tz));
  const l: Omit<AbLearning, "sentence"> = { action, page, plan, products, blocks, changes, hypothesis: settings.hypothesis, goal, result: numbers, from: day(row.publishedAt), to: day(row.endedAt ?? Date.now()) };
  return { ...l, sentence: sentenceOf({ ...l, name }, ui) };
}

// ── 检索（find_context 的一个来源）─────────────────────────────

const RESULT_TEXT: Record<AbConclusion["kind"], string> = { b_won: "版本 B 胜出", control_won: "原版胜出", no_winner: "未判出胜者" };
const ACTION_TEXT: Record<AbLearning["action"], string> = { promoted: "已推全版本 B", kept: "保留了原版", stopped: "停止（没有推全）" };
const TYPE_TITLE = "A/B 测试结论";
const USAGE = "做企划的诉求设计、改落地页、提新的 A/B 测试假设前，先看同一页面 / 商品 / 区块以前测过什么、谁赢了：不重复测已经有结论的改法，沿着赢的方向提。";
/** 一次最多看多少条结束的测试（新的在前） */
const SCAN_MAX = 300;

type Hit = { row: AbTestRow; c: AbConclusion & { record: AbLearning }; name: string };

/** 调用者看得到的、记了结论的结束测试（新的在前） */
async function visibleLearnings(ctx: Context): Promise<Hit[]> {
  const rows = await repo(AbTests).find({ where: { workspaceId: ctx.workspaceId, status: In([...AB_TEST_ENDED]), conclusion: Not(IsNull()) }, order: { endedAt: "DESC" }, take: SCAN_MAX });
  if (!rows.length) return [];
  const assets = await repo(Assets).find({ where: { id: In(rows.map((r) => r.id)), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, kind: true, ownerId: true, visibility: true, summary: true, name: true } });
  const { permissionsOf, atLeast } = await import("../assets/acl.ts");
  const perms = await permissionsOf({ ...ctx, trusted: false }, assets as never);
  const ok = new Map(assets.filter((a) => atLeast(perms.get(a.id) ?? "none", "view")).map((a) => [a.id, a.name]));
  const { conclusionOf } = await import("./report.ts");
  const out: Hit[] = [];
  for (const r of rows) {
    if (!ok.has(r.id) || !AB_TEST_ENDED.includes(r.status as AbTestStatus)) continue;
    const c = conclusionOf(r.conclusion);
    if (c?.record) out.push({ row: r, c: c as Hit["c"], name: ok.get(r.id)! });
  }
  return out;
}

const fmt = (d: string | null) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : "");

function entryOf(h: Hit, why: ContextEntry["why"]): ContextEntry {
  const l = h.c.record;
  const r = l.result;
  const fields: Record<string, unknown> = {
    页面: l.page.name,
    ...(l.plan ? { 企划: l.plan.name } : {}),
    ...(l.products.length ? { 商品: l.products.join("、") } : {}),
    ...(l.blocks.length ? { 改了哪几块: l.blocks.join("、") } : {}),
    ...(l.changes.length ? { 改了什么: l.changes } : {}),
    ...(l.hypothesis ? { 假设: l.hypothesis } : {}),
    结果: RESULT_TEXT[h.c.kind],
    收尾: ACTION_TEXT[l.action],
    ...(r.winRate != null ? { 胜率: pct(r.winRate) } : {}),
    ...(r.uplift != null ? { 版本B相对原版的达成率: signed(r.uplift) } : {}),
    ...(r.days != null ? { 测了几天: r.days } : {}),
    ...(l.goal ? { 转化目标: l.goal } : {}),
    ...(h.c.note ? { 备注: h.c.note } : {}),
  };
  const relates = [{ type: "落地页", title: l.page.name }, ...(l.plan ? [{ type: "企划", title: l.plan.name }] : []), ...l.products.map((p) => ({ type: "商品", title: p }))];
  const when = l.from ? `${fmt(l.from)}–${fmt(l.to)}` : "";
  const label = `A/B 测试「${h.name}」`;
  return {
    type: AB_LEARNING_TYPE,
    typeTitle: TYPE_TITLE,
    kind: "fact",
    id: `abtest:${h.row.id}`,
    title: l.sentence,
    fields,
    time: { from: l.from, to: l.to },
    relates,
    source: { label, at: Number(h.c.at) || null },
    why,
    cite: `「${l.sentence}」（${TYPE_TITLE}${when ? `，${when}` : ""}；来源：${label}）`,
  };
}

/** 检索：objects 对页面 / 企划 / 商品 / 区块名（双向包含，不分大小写与全半角）；ids 点名；keywords 与原话只决定是否标 keyword（排序），不过滤 */
export async function findLearnings(ctx: Context, q: ContextQuery): Promise<ContextEntry[]> {
  if (q.types?.length && !q.types.some((n) => n === AB_LEARNING_TYPE || n === TYPE_TITLE)) return [];
  const explicit = !!q.types?.length;
  const hits = await visibleLearnings(ctx);
  const ids = new Set((q.ids ?? []).filter((x) => x.startsWith("abtest:")));
  const objs = (q.objects ?? []).map((x) => fold(x).trim()).filter((x) => x.length >= 2);
  const keys = [...(q.keywords ?? []), ...(q.about ? [q.about] : [])].map((x) => fold(x).trim()).filter((x) => x.length >= 2);
  const out: ContextEntry[] = [];
  for (const h of hits) {
    const l = h.c.record;
    const why: ContextEntry["why"] = [];
    if (ids.has(`abtest:${h.row.id}`)) why.push("id");
    const subjects = [l.page.name, l.plan?.name ?? "", ...l.products, ...l.blocks].map((x) => fold(x).trim()).filter((x) => x.length >= 2);
    if (objs.some((o) => subjects.some((s) => s.includes(o) || o.includes(s)))) why.push("object");
    const text = fold([l.sentence, l.hypothesis, ...l.changes, h.name].join(" "));
    if (keys.some((k) => text.includes(k) || subjects.some((s) => k.includes(s)))) why.push("keyword");
    // 问到了具体对象：只给对得上的（与团队记的背景条目同一口径）；点名的总给
    if (objs.length && !why.includes("object") && !why.includes("id")) continue;
    // 没问具体对象、给了期间（「上周为什么转化低」）：只给和这段时间重叠的测试，明确要这一类时全给
    if (!objs.length && !why.length && q.period && !explicit) {
      if (!overlaps({ from: l.from, to: l.to }, q.period)) continue;
      why.push("time");
    }
    if (!why.length) why.push("standing");
    out.push(entryOf(h, why));
  }
  return out;
}

/** 登记成 find_context 的一个来源（server/index.ts 启动时调一次） */
export async function registerAbLearningProvider(): Promise<void> {
  const { registerContextProvider } = await import("../ontology/context/retrieve.ts");
  registerContextProvider({
    id: AB_LEARNING_TYPE,
    title: TYPE_TITLE,
    usage: USAGE,
    find: (ctx, _rt, q) => findLearnings(ctx, q),
    count: async (ctx) => (await visibleLearnings(ctx)).length,
  });
}

/** 一个测试有没有写进本体的结论（删除确认卡说明「结论随测试一起删除」） */
export const hasLearning = (row: Pick<AbTestRow, "conclusion">): boolean => {
  try {
    return !!(JSON.parse(row.conclusion ?? "null") as AbConclusion | null)?.record;
  } catch {
    return false;
  }
};
