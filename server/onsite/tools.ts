/**
 * Agent 的站内触达工具（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 29；设计 §9.10 确认卡分级、§9.14）：
 *   onsite_draft    建草稿 / 改草稿（人群、投放规则、名称）——不影响访客，直接执行、可撤回；只给 id 时返回这条现在的样子
 *   onsite_publish  发布（一条或企划里的 N 条）：forced 确认卡（tc.forced：Solo、免确认名单都不放行），卡与界面的发布对话框同一份（server/onsite/publish.ts publishPlan）
 *   onsite_update   更新投放（投放中改人群 / 页面 / 出现时机 / 频次 / 排期，或把在 Ptengine 里被改过的盖回）：forced 确认卡，只列改动、人群 / 页面变了高亮
 *   onsite_stop     停止投放（投放中 / 已排期，或发布 / 更新停在某一步失败时接替它）：forced 确认卡
 *   onsite_job      发布 / 更新 / 停止停在某一步失败后：retry 从那一步接着做 / discard 放弃（发布回到草稿，更新恢复成上一次生效的）——forced 确认卡
 *   onsite_delete   删除（只草稿 / 已停止；移到回收站）：forced 确认卡
 *   onsite_report   只读：这条的数据（曝光、点击率、关闭率、Kumi 表单提交、目标达成率、按天、PC / 手机）与记过的结论（Task 31；与数据页签同一份）；
 *                   开着可选 A/B 时多给 A/B 的判胜（Task 32；与数据页签顶上的面板同一份）
 *   onsite_ab_end   结束可选 A/B、留下一版继续投放（「保留胜出版本继续投放」= 停测；Task 32）：forced 确认卡，与数据页签的对话框同一份（server/onsite/publish.ts endAbPlan）。
 *                   开 / 改 / 关 A/B 本身是投放规则 rules.ab 的一项：草稿用 onsite_draft、投放中用 onsite_update；两版创意的版本 B 用 module_edit { variant: "b" } 改。
 * 有阻止项时不出卡、原因交给模型；确认后执行前核对卡上的指纹（期间内容变了 → 不做，让模型重新出卡）；之后最多等 10 秒给结果。
 * 什么时候有：站内触达的技能 onsite-messaging 绑定在这次运行里（站内触达的搭建会话）时编译，跟着这个技能按需激活（DeferredGroup family "skill"）：
 * 首轮不进、系统提示词不变；用户用芯片 / 斜杠选了这个技能、或模型 load_skill / read_skill_file 它时激活。用法写在技能 SKILL.md。
 * Agent 在「今天」只出方案卡，人点「生成草稿」才建（设计 Q10，Task 33）；这里的 onsite_draft 是会话里人让它建 / 改时用的。
 * 一律以运行用户本人的权限操作（去掉运行内部的 trusted）：编辑者以上、对这条 edit；发布 / 更新 / 停止还要对档案 edit、登录使用。
 */
import { Type } from "typebox";
import type { KumiTool, ChordContext, AgentToolResult } from "../engine/agent-types.ts";
import type { ToolContext } from "../engine/tools.ts";
import type { PreviewView } from "../../shared/cards/types.ts";
import { CallRefused } from "../engine/approval.ts";
import { ApiError, type Context } from "../store";
import { translate, type Locale } from "../../shared/i18n/index.ts";
import { ONSITE_MESSAGING_NAME } from "../../shared/builtin-skills.ts";
import { onsiteAudienceSchema } from "../../shared/onsite/schema.ts";
import { rulesSchema } from "../../shared/onsite/rules.ts";
import { stopFingerprint, type OnsitePlan } from "../../shared/onsite/publish.ts";

/** 服务端步骤名（审批、事件用；会话里的步骤名由前端 conversation/labels.ts 生成） */
export const ONSITE_TOOL_LABELS = {
  onsite_draft: "建 / 改站内触达草稿",
  onsite_publish: "发布站内触达",
  onsite_update: "更新投放",
  onsite_stop: "停止站内触达",
  onsite_job: "接着做 / 放弃站内触达的发布",
  onsite_delete: "删除站内触达",
  onsite_report: "看站内触达的数据",
  onsite_ab_end: "结束站内触达的 A/B 测试",
} as const;
/** 影响真实访客 / 删除：一律人确认（Solo、免确认名单都不放行） */
const FORCED = new Set<string>(["onsite_publish", "onsite_update", "onsite_stop", "onsite_job", "onsite_delete", "onsite_ab_end"]);
type Name = keyof typeof ONSITE_TOOL_LABELS;

type Kit = {
  check(tc: ToolContext, context: ChordContext): Promise<void>;
  markIdempotent(tc: ToolContext, name: string, value: boolean): void;
  textResult(value: unknown): AgentToolResult<Record<string, never>>;
};

class Refusal extends Error {
  constructor(
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const zh = (e: ApiError) => translate("zh", e.source, e.params as never);
const userUi = async (ctx: Context): Promise<Locale> => (await import("../forms/service.ts")).userLocale(ctx.userId);

/** 给模型看的这条（短）：状态、人群、规则、进度、「在 Ptengine 里被改过」 */
async function onsiteForModel(ctx: Context, id: string) {
  const { onsiteView } = await import("./service.ts");
  const v = await onsiteView(asUser(ctx), id, "zh");
  return {
    id: v.id,
    name: v.name,
    form: v.form,
    status: v.status,
    profile: v.profile.name,
    audience: v.audience,
    rules: v.rules,
    ...(v.siteUrl ? { siteUrl: v.siteUrl } : {}),
    creativeRev: v.creativeRev,
    publishedRev: v.publishedRev,
    ...(v.progress ? { progress: { action: v.progress.action, stage: v.progress.stage, running: v.progress.running, ...(v.progress.failed ? { failed: v.progress.failed.message, canDiscard: v.progress.canDiscard, canStop: v.progress.canStop } : {}) } } : {}),
    ...(v.drift ? { editedInPtengine: v.drift.fields } : {}),
    ...(v.error && !v.progress ? { lastNote: v.error.message } : {}),
  };
}

const pct1 = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 10);
/** 给模型看的数据（短）：合计、目标、设备、最近 14 天、提醒、结论；数据少时 next 写「先不下结论」 */
function reportForModel(r: import("../../shared/onsite/report.ts").OnsiteReport) {
  // i18n-ignore：给模型看的说明
  if (r.state !== "ready") return { state: r.state, ...(r.problem ? { problem: r.problem.message } : {}), learnings: r.learnings.map((l) => l.sentence), next: r.state === "not_started" ? "还没投放过，没有数据。" : "这次没取到数据：照 problem 告诉用户，可以稍后再看。" };
  const t = r.totals!;
  return {
    state: r.state,
    range: r.range,
    totals: { views: t.views, clicks: t.clicks, clickRatePct: pct1(t.clickRate), closeRatePct: pct1(t.closeRate), kumiFormSubmits: t.submits, submitRatePct: t.views ? pct1(t.submits / t.views) : null },
    ...(r.goal ? { goal: { label: r.goal.label, source: r.goal.source, conversions: r.goal.conversions, ratePct: pct1(r.goal.rate) } } : {}),
    ...(r.devices ? { devices: { pc: { views: r.devices.pc.views, clickRatePct: pct1(r.devices.pc.clickRate), submits: r.devices.pc.submits }, mobile: { views: r.devices.mobile.views, clickRatePct: pct1(r.devices.mobile.clickRate), submits: r.devices.mobile.submits } } } : {}),
    last14: r.days.slice(-14).map((d) => ({ day: d.day, views: d.views, clickRatePct: pct1(d.clickRate), submits: d.submits })),
    ...(r.changes.length ? { changedOn: r.changes } : {}),
    ctrDownDays: r.ctrDownDays,
    ...(r.quiet ? { quiet: true } : {}),
    learnings: r.learnings.map((l) => l.sentence),
    // i18n-ignore：给模型看的说明
    next: r.quiet
      ? "投放 24 小时以上还没有曝光：多半是页面上没装上 Ptengine 追踪代码，或人群 / 页面规则对不上。先说这个，不评价文案。"
      : r.smallSample
        ? "曝光不到 100 人，数据还少：只报数，不下结论、不比较、不建议改。"
        : "报数时带上人群、页面和出现时机；给建议最多 1–2 条、说依据的数。改文案用 module_edit（草稿改动，投放中的要 onsite_update 才上线），改时机 / 人群：草稿用 onsite_draft、投放中用 onsite_update。",
  };
}

/** 给模型看的 A/B（短）：哪种、两个版本的数、判胜条件、结论与下一步；没开 A/B 为 null */
function abForModel(r: import("../../shared/onsite/ab.ts").OnsiteAbReport, ui: Locale, L: Record<string, Record<"control" | "b", string>>) {
  if (!r.kind) return null;
  const j = r.judgement;
  // 版本叫法按用户的界面语言（与他在数据页签上看到的同一个词，shared/onsite/ab.ts ONSITE_AB_VARIANT_LABEL）
  const names = { control: translate(ui, L[r.kind]!.control), b: translate(ui, L[r.kind]!.b) };
  // i18n-ignore：给模型看的说明
  if (r.state !== "ready" || !j) return { kind: r.kind, names, state: r.state, ...(r.problem ? { problem: r.problem.message } : {}), next: r.state === "not_started" ? "A/B 测试还没开始（开着 A/B 的规则还没投放出去）。" : "这次没取到 A/B 的数，稍后再看。" };
  const winnerName = j.winner ? names[j.winner] : null;
  // i18n-ignore：给模型看的说明（收尾的路）
  const next =
    j.status !== "winner"
      ? "还没判出胜者：只报数和还差什么，不下结论。用户坚持现在收尾时，onsite_ab_end 留下他选的那一版（卡上会写明还没判出）。"
      : r.kind === "holdout" && j.winner === "control"
        ? `「${names.control}」（对照组，不显示这条）胜出：这条站内触达没有帮上忙。建议停止它（onsite_stop，用户要记下来时带 conclusion: true）；不要建议留下「${names.control}」。`
        : `「${winnerName}」胜出：建议用 onsite_ab_end { keep: "${j.winner}" } 结束测试、留下它继续投放（会出确认卡，结论自动写进本体）。`;
  return {
    kind: r.kind,
    names,
    state: r.state,
    range: r.range,
    goal: r.goal?.name ?? r.goal?.id ?? null,
    traffic: r.traffic,
    status: j.status,
    winner: j.winner,
    versions: j.versions.map((v) => ({ key: v.key, name: names[v.key], visitors: v.visitors, conversions: v.conversions, ratePct: pct1(v.rate), upliftPct: v.key === "b" ? pct1(v.uplift) : null, winRatePct: pct1(v.winRate), short: v.visitorsShort || v.conversionsShort ? { visitors: v.visitorsShort, conversions: v.conversionsShort } : undefined })),
    conditions: j.conditions.map((c) => ({ kind: c.kind, current: c.current, target: c.target, met: c.met })),
    ...(j.estimateDays !== null && j.status !== "winner" ? { estimateDays: j.estimateDays } : {}),
    next,
  };
}

const planForModel = (p: OnsitePlan) => ({
  canConfirm: !p.blocking.length,
  blocking: p.blocking.map((b) => ({ ...(b.id ? { id: b.id } : {}), code: b.code, text: b.text })),
  warnings: p.warnings,
  ...(p.changes.length ? { changes: p.changes.map((c) => ({ field: c.field, before: c.before, after: c.after })) } : {}),
});

// i18n-ignore：给模型看的参数说明
const idParam = Type.String({ maxLength: 80, description: "站内触达的资产 id" });
// i18n-ignore：给模型看的参数说明
const stopParams = Type.Object({ id: idParam, conclusion: Type.Optional(Type.Boolean({ description: "true = 停止时把效果记成一条结论（默认不记；只在用户明确要记下来时带）" })), note: Type.Optional(Type.String({ maxLength: 500, description: "结论的备注（用户说了原因时写）" })) });

export async function compileOnsiteTools(tc: ToolContext, kit: Kit): Promise<KumiTool<ToolContext>[]> {
  for (const name of Object.keys(ONSITE_TOOL_LABELS) as Name[]) {
    tc.labels.set(name, ONSITE_TOOL_LABELS[name]);
    tc.approvalPolicy.set(name, () => FORCED.has(name));
    kit.markIdempotent(tc, name, name === "onsite_report");
  }
  // i18n-ignore：给模型看的说明（确认卡上的原因）
  (tc.forced ??= new Map()).set("onsite_publish", async () => "发布站内触达会让真实访客看到弹窗 / 悬浮条，要用户先确认");
  // i18n-ignore：给模型看的说明（确认卡上的原因）
  tc.forced.set("onsite_update", async () => "更新投放会改变真实访客看到的内容、人群或时机，要用户先确认");
  // i18n-ignore：给模型看的说明（确认卡上的原因）
  tc.forced.set("onsite_stop", async () => "停止会让访客不再看到这条站内触达，要用户先确认");
  // i18n-ignore：给模型看的说明（确认卡上的原因）
  tc.forced.set("onsite_job", async () => "接着做 / 放弃这次发布会改变 Ptengine 里的投放，要用户先确认");
  // i18n-ignore：给模型看的说明（确认卡上的原因）
  tc.forced.set("onsite_delete", async () => "删除站内触达要用户先确认");
  // i18n-ignore：给模型看的说明（确认卡上的原因）
  tc.forced.set("onsite_ab_end", async () => "结束 A/B 测试会改变真实访客看到的内容（只留一版继续投放），要用户先确认");

  /** 确认卡（与界面的对话框同一份）；有阻止项不出卡、原因交给模型。edit：卡上能改的参数（停止卡的「记一条结论」勾选与备注） */
  const preview = (component: "onsite_publish" | "onsite_update" | "onsite_stop" | "onsite_job" | "onsite_delete" | "onsite_ab_end", plan: (raw: Record<string, unknown>, ui: Locale) => Promise<OnsitePlan>, edit?: { editable: string[]; schema: Record<string, unknown> }) => async (raw: unknown): Promise<PreviewView> => {
    const p = (raw ?? {}) as Record<string, unknown>;
    let card: OnsitePlan;
    try {
      card = await plan(p, await userUi(tc.ctx));
    } catch (e) {
      if (e instanceof ApiError) throw new CallRefused(JSON.stringify({ ok: false, ...(e.code ? { error: e.code } : {}), message: zh(e) }));
      throw e;
    }
    if (card.blocking.length) {
      const zhCard = await plan(p, "zh");
      // i18n-ignore：给模型看的拒绝原因
      throw new CallRefused(JSON.stringify({ ok: false, error: "onsite_blocked", ...planForModel(zhCard), message: "现在做不了（没有出确认卡）：按 blocking 逐条处理——能用 onsite_draft / module_edit 改的直接改，要用户在 Ptengine 或界面里做的（套餐、追踪代码、档案权限、把页面发布到域名）照原因告诉用户，处理完再调。" }));
    }
    return { component, data: card as unknown as Record<string, unknown>, impact: [], editable: edit?.editable ?? [], schema: edit?.schema ?? {}, fields: {}, warnings: [] };
  };
  const P = () => import("./publish.ts");
  const ids = (p: Record<string, unknown>) => (Array.isArray(p.ids) ? p.ids.map(String) : []);
  const updateInput = (p: Record<string, unknown>) => ({ ...(p.audience ? { audience: onsiteAudienceSchema.parse(p.audience) } : {}), ...(p.rules ? { rules: rulesSchema.parse(p.rules) } : {}), ...(p.resync === true ? { resync: true } : {}) });
  (tc.previews ??= new Map()).set("onsite_publish", preview("onsite_publish", async (p, ui) => (await P()).publishPlan(asUser(tc.ctx), ids(p), ui)));
  tc.previews.set("onsite_update", preview("onsite_update", async (p, ui) => {
    const { patch: _p, row: _r, name: _n, ...card } = await (await P()).updatePlan(asUser(tc.ctx), String(p.id ?? ""), updateInput(p), ui);
    return card;
  }));
  // 停止卡上写明停止时记不记结论（默认不记，用户明确要记才带 conclusion: true）；卡上能改勾选与备注（editable），记不记进指纹
  tc.previews.set(
    "onsite_stop",
    preview("onsite_stop", async (p, ui) => (await P()).stopPlan(asUser(tc.ctx), String(p.id ?? ""), ui, { record: p.conclusion === true, note: typeof p.note === "string" ? p.note : null }), { editable: ["/conclusion", "/note"], schema: stopParams as unknown as Record<string, unknown> }),
  );
  const opOf = (p: Record<string, unknown>): "retry" | "discard" => (p.op === "discard" ? "discard" : "retry");
  tc.previews.set("onsite_job", preview("onsite_job", async (p, ui) => (await P()).jobPlan(asUser(tc.ctx), String(p.id ?? ""), opOf(p), ui)));
  tc.previews.set("onsite_delete", preview("onsite_delete", async (p, ui) => (await P()).deletePlan(asUser(tc.ctx), String(p.id ?? ""), ui)));
  const keepOf = (p: Record<string, unknown>): "control" | "b" => (p.keep === "control" ? "control" : "b");
  tc.previews.set("onsite_ab_end", preview("onsite_ab_end", async (p, ui) => (await P()).endAbPlan(asUser(tc.ctx), String(p.id ?? ""), keepOf(p), ui)));

  const ok = (v: unknown) => kit.textResult({ ok: true, ...(v as object) });
  const refused = (message: string, extra: Record<string, unknown> = {}) => ({ ...kit.textResult({ ok: false, ...extra, message }), isError: true }) as AgentToolResult<Record<string, never>>;
  const guarded =
    <Q,>(fn: (p: Q, t: ToolContext, callId: string) => Promise<AgentToolResult<Record<string, never>>>) =>
    async (callId: string, p: Q, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) => {
      await kit.check(t, context);
      try {
        return await fn(p, t, callId);
      } catch (e) {
        if (e instanceof Refusal) return refused(e.message, e.extra);
        if (e instanceof ApiError) return refused(zh(e), { ...(e.code ? { error: e.code } : {}), ...(e.details && !("plan" in e.details) ? e.details : {}) });
        throw e;
      }
    };
  /** 确认卡上的指纹（这次调用的确认记录）：没经过确认卡就不做 */
  const confirmedFingerprint = async (t: ToolContext, callId: string): Promise<string> => {
    const { repo } = await import("../db/data-source.ts");
    const { Actions } = await import("../db/entities.ts");
    const act = await repo(Actions).findOne({ where: { workspaceId: t.ctx.workspaceId, runId: t.runId, toolCallId: callId }, select: { id: true, preview: true } });
    try {
      return String((JSON.parse(act?.preview ?? "null") as { data?: { fingerprint?: unknown } } | null)?.data?.fingerprint ?? "");
    } catch {
      return "";
    }
  };
  const changed = (e: unknown): never => {
    // i18n-ignore：给模型看的拒绝原因
    if (e instanceof ApiError && e.code === "onsite_plan_changed") throw new Refusal("用户确认之后这条站内触达变了（创意、人群、规则或名称刚被改过），确认卡上写的已经不对，这次没有做。告诉用户这个变化，再调一次出新的确认卡。", { error: "onsite_plan_changed" });
    throw e;
  };
  /** 等后台走到头（投放中 / 已停止 / 停在某一步）或超时 */
  const settle = async (ctx: Context, id: string, ms = 10_000) => {
    const { repo } = await import("../db/data-source.ts");
    const { OnsiteMessages } = await import("../db/entities.ts");
    const until = Date.now() + ms;
    for (;;) {
      const r = await repo(OnsiteMessages).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, status: true, error: true, stage: true } });
      if (!r || r.error || !r.stage) return;
      if (Date.now() >= until) return;
      await new Promise((res) => setTimeout(res, 400));
    }
  };
  // i18n-ignore：给模型看的说明（按这条现在实际能走的路给提示）
  const nextOf = (m: Awaited<ReturnType<typeof onsiteForModel>>): string => {
    const pg = m.progress;
    if (pg?.failed) {
      const seen = pg.action === "publish" ? "访客还看不到它" : pg.action === "stop" ? "访客可能还看得到它（还没停下来）" : "访客看到的还是上一次生效的那一份";
      const ways = ["onsite_job { op: retry } 从这一步接着做"];
      if (pg.canDiscard) ways.push(pg.action === "publish" ? "onsite_job { op: discard } 放弃这次发布（回到草稿 / 已停止）" : "onsite_job { op: discard } 放弃这次改动（恢复成上一次生效的）");
      if (pg.canStop) ways.push("onsite_stop 直接停止投放");
      return `停在「${pg.stage}」这一步：${pg.failed}。${seen}。告诉用户原因，问他怎么处理：${ways.join("；")}（都会出确认卡）。`;
    }
    if (pg) return "还在后台做（访客看到的还没变）。告诉用户正在进行、通常一分钟内完成，可以在编辑页看进度。";
    if (m.status === "live") return "已经在投放：符合条件的访客通常几分钟内就会看到。告诉用户结果。之后要改用 onsite_update，要停用 onsite_stop。";
    if (m.status === "scheduled") return "已排期：到开始时间 Ptengine 自动开始投放。告诉用户结果。";
    if (m.status === "stopped") return "已停止：访客不会再看到它，数据保留；要再投放就用 onsite_publish，不要了用 onsite_delete（都会出确认卡）。";
    if (m.status === "draft") return "回到了草稿（访客看不到）：可以改好后再 onsite_publish，或 onsite_delete 删掉。";
    return "告诉用户结果。";
  };

  // ── 草稿（直接执行）─────────────────────────────

  // i18n-ignore：给模型看的参数说明
  const draftParams = Type.Object({
    id: Type.Optional(Type.String({ maxLength: 80, description: "改已有的这条（草稿或已停止）；不写是新建" })),
    start: Type.Optional(Type.Union([Type.Literal("segment"), Type.Literal("persona"), Type.Literal("sentence")], { description: "新建的起点：本体人群 / 企划画像 / 一句话" })),
    ref: Type.Optional(Type.Unknown({ description: "segment：{ ontologyId, oid }；persona：{ planId, name }" })),
    brief: Type.Optional(Type.String({ maxLength: 1000, description: "想对谁、在什么时候、说什么（一句话起点必填）" })),
    target: Type.Optional(Type.Unknown({ description: "投到哪：{ pageId }（Kumi 落地页）或 { url }（客户站页面）" })),
    profileId: Type.Optional(Type.String({ maxLength: 80, description: "推不出档案时选的 Ptengine 档案" })),
    form: Type.Optional(Type.Union([Type.Literal("popup"), Type.Literal("sticky_bar")], { description: "弹窗 / 悬浮条（新建时）" })),
    name: Type.Optional(Type.String({ maxLength: 200 })),
    audience: Type.Optional(Type.Unknown({ description: "人群（改已有的）：{ source: all } | { source: segment, segment } | { source: condition, conditions }" })),
    rules: Type.Optional(Type.Unknown({ description: "投放规则整份（改已有的；先看现在的再改）" })),
  });
  const draft = {
    name: "onsite_draft",
    label: ONSITE_TOOL_LABELS.onsite_draft,
    // i18n-ignore：给模型看的工具说明
    description: "建或改站内触达的草稿（不影响访客，直接执行）：不写 id 是新建；写 id 改人群 / 投放规则 / 名称（只在草稿或已停止时；投放中的用 onsite_update）；只写 id 返回现在的样子。创意用 module_edit 改。",
    parameters: draftParams,
    executionMode: "sequential",
    execute: guarded<Record<string, unknown>>(async (p, t) => {
      const ui = await userUi(t.ctx);
      if (!p.id) {
        const { createOnsiteDraft } = await import("./service.ts");
        const { createOnsiteSchema } = await import("../../shared/onsite/schema.ts");
        const input = createOnsiteSchema.parse({ start: p.start ?? "sentence", ...(p.ref ? { ref: p.ref } : {}), ...(p.brief ? { brief: p.brief } : {}), target: p.target, ...(p.profileId ? { profileId: p.profileId } : {}), ...(p.form ? { form: p.form } : {}), ...(p.name ? { name: p.name } : {}) });
        const v = await createOnsiteDraft(asUser(t.ctx), input, ui);
        // i18n-ignore：给模型看的说明
        return ok({ onsite: await onsiteForModel(t.ctx, v.id), next: "草稿建好了（访客看不到）。可以用 module_edit 写创意（或在编辑页让 AI 生成草稿），准备好后 onsite_publish（会出确认卡）。" });
      }
      const id = String(p.id);
      if (p.audience || p.rules) {
        const { setOnsiteTargeting } = await import("./rules.ts");
        await setOnsiteTargeting(asUser(t.ctx), id, { ...(p.audience ? { audience: onsiteAudienceSchema.parse(p.audience) } : {}), ...(p.rules ? { rules: rulesSchema.parse(p.rules) } : {}) }, ui);
      }
      if (typeof p.name === "string" && p.name.trim()) {
        const { patchAsset } = await import("../assets/repo.ts");
        const { loadOnsite } = await import("./service.ts");
        await loadOnsite(asUser(t.ctx), id, "edit");
        await patchAsset(asUser(t.ctx), id, { name: p.name.trim() });
      }
      const m = await onsiteForModel(t.ctx, id);
      // 停在某一步 / 还在做：一并给出能走的路（模型常先 onsite_draft { id } 看现状）
      return ok({ onsite: m, ...(m.progress ? { next: nextOf(m) } : {}) });
    }),
  };

  // ── 发布 / 更新投放 / 停止（forced 确认卡）───────────────────

  // i18n-ignore：给模型看的参数说明
  const publishParams = Type.Object({ ids: Type.Array(idParam, { minItems: 1, maxItems: 10, description: "要发布的站内触达（企划里给几个画像各建了一条时一起列上，一张确认卡）" }) });
  const publish = {
    name: "onsite_publish",
    label: ONSITE_TOOL_LABELS.onsite_publish,
    // i18n-ignore：给模型看的工具说明
    description: "发布站内触达（开始投放或按排期）：出确认卡，用户确认后后台发布。停在某一步失败时再调一次 = 从那一步接着做。",
    parameters: publishParams,
    executionMode: "sequential",
    execute: guarded<{ ids: string[] }>(async (p, t, callId) => {
      const fingerprint = await confirmedFingerprint(t, callId);
      // i18n-ignore：给模型看的拒绝原因
      if (!fingerprint) throw new Refusal("这次发布没有经过确认卡，没有发布。再调一次 onsite_publish，等用户在确认卡上确认。", { error: "not_confirmed" });
      await (await P()).startPublish(asUser(t.ctx), p.ids, fingerprint, await userUi(t.ctx)).catch(changed);
      const items = [];
      for (const id of p.ids) {
        await settle(t.ctx, id);
        const m = await onsiteForModel(t.ctx, id);
        items.push({ ...m, next: nextOf(m) });
      }
      return ok({ items });
    }),
  };
  // i18n-ignore：给模型看的参数说明
  const updateParams = Type.Object({
    id: idParam,
    audience: Type.Optional(Type.Unknown({ description: "新的人群（不改就不写）" })),
    rules: Type.Optional(Type.Unknown({ description: "新的投放规则整份（不改就不写；先看现在的再改）" })),
    resync: Type.Optional(Type.Boolean({ description: "在 Ptengine 里被改过时，用 Kumi 的设置盖回去" })),
  });
  const update = {
    name: "onsite_update",
    label: ONSITE_TOOL_LABELS.onsite_update,
    // i18n-ignore：给模型看的工具说明
    description: "更新投放中的站内触达：改人群、页面、出现时机、频次、排期，或把创意的改动投出去；在 Ptengine 里被改过时 resync 用 Kumi 的设置盖回。出确认卡（只列改动）。",
    parameters: updateParams,
    executionMode: "sequential",
    execute: guarded<Record<string, unknown>>(async (p, t, callId) => {
      const fingerprint = await confirmedFingerprint(t, callId);
      // i18n-ignore：给模型看的拒绝原因
      if (!fingerprint) throw new Refusal("这次更新没有经过确认卡，没有做。再调一次 onsite_update，等用户在确认卡上确认。", { error: "not_confirmed" });
      const id = String(p.id ?? "");
      await (await P()).startUpdate(asUser(t.ctx), id, updateInput(p), fingerprint, await userUi(t.ctx)).catch(changed);
      await settle(t.ctx, id);
      const m = await onsiteForModel(t.ctx, id);
      return ok({ onsite: m, next: nextOf(m) });
    }),
  };
  const stop = {
    name: "onsite_stop",
    label: ONSITE_TOOL_LABELS.onsite_stop,
    // i18n-ignore：给模型看的工具说明
    description: "停止投放这条站内触达（数据保留，之后可以再发布）。用户明确说要把效果记下来时带 conclusion: true（默认不记；曝光不到 100 人时勾了也不记），note 是用户说的原因。出确认卡，用户可以在卡上改记不记。",
    // i18n-ignore：给模型看的参数说明
    parameters: stopParams,
    executionMode: "sequential",
    execute: guarded<{ id: string; conclusion?: boolean; note?: string }>(async (p, t, callId) => {
      const confirmed = await confirmedFingerprint(t, callId);
      // i18n-ignore：给模型看的拒绝原因
      if (!confirmed) throw new Refusal("这次停止没有经过确认卡，没有做。再调一次 onsite_stop，等用户在确认卡上确认。", { error: "not_confirmed" });
      // 用户在卡上改了「记一条结论」（p 是改后的参数）：确认的就是改后的那一种
      const record = p.conclusion === true;
      const r = await (await P()).startStop(asUser(t.ctx), p.id, stopFingerprint(confirmed, record), await userUi(t.ctx), { conclusion: record, note: p.note ?? null }).catch(changed);
      await settle(t.ctx, p.id);
      const m = await onsiteForModel(t.ctx, p.id);
      // i18n-ignore：给模型看的说明
      const learned =
        r.learning === "recorded"
          ? "效果已记成一条结论（以后企划、提方案时 find_context 查得到）。"
          : r.learning === "no_data"
            ? "还没有曝光，没有记结论。"
            : r.learning === "small_sample"
              ? "曝光不到 100 人，数据太少，没有记结论（样本太少的结论会带偏以后的企划）。"
              : r.learning === "unavailable"
                ? "数据这次没取到，结论没记上：用户可以之后在数据页签「记一条结论」。"
                : "";
      return ok({ onsite: m, learning: r.learning, next: `${nextOf(m)}${learned}` });
    }),
  };

  // i18n-ignore：给模型看的参数说明
  const jobParams = Type.Object({ id: idParam, op: Type.Union([Type.Literal("retry"), Type.Literal("discard")], { description: "retry 从停下的那一步接着做；discard 放弃（发布回到草稿 / 已停止，更新恢复成上一次生效的）" }) });
  const job = {
    name: "onsite_job",
    label: ONSITE_TOOL_LABELS.onsite_job,
    // i18n-ignore：给模型看的工具说明
    description: "发布 / 更新投放 / 停止停在某一步失败之后用：retry 接着做，discard 放弃（progress.canDiscard 为 true 时才行）。出确认卡。",
    parameters: jobParams,
    executionMode: "sequential",
    execute: guarded<{ id: string; op: "retry" | "discard" }>(async (p, t, callId) => {
      const fingerprint = await confirmedFingerprint(t, callId);
      // i18n-ignore：给模型看的拒绝原因
      if (!fingerprint) throw new Refusal("这次没有经过确认卡，没有做。再调一次 onsite_job，等用户在确认卡上确认。", { error: "not_confirmed" });
      await (await P()).startJob(asUser(t.ctx), p.id, p.op === "discard" ? "discard" : "retry", fingerprint, await userUi(t.ctx)).catch(changed);
      await settle(t.ctx, p.id);
      const m = await onsiteForModel(t.ctx, p.id);
      return ok({ onsite: m, next: nextOf(m) });
    }),
  };
  const del = {
    name: "onsite_delete",
    label: ONSITE_TOOL_LABELS.onsite_delete,
    // i18n-ignore：给模型看的工具说明
    description: "删除站内触达（只草稿或已停止的；移到回收站，30 天内可恢复）。投放中的先 onsite_stop。出确认卡。",
    parameters: Type.Object({ id: idParam }),
    executionMode: "sequential",
    execute: guarded<{ id: string }>(async (p, t, callId) => {
      const fingerprint = await confirmedFingerprint(t, callId);
      // i18n-ignore：给模型看的拒绝原因
      if (!fingerprint) throw new Refusal("这次删除没有经过确认卡，没有做。再调一次 onsite_delete，等用户在确认卡上确认。", { error: "not_confirmed" });
      await (await P()).startDelete(asUser(t.ctx), p.id, fingerprint, await userUi(t.ctx)).catch(changed);
      // i18n-ignore：给模型看的说明
      return ok({ id: p.id, next: "已移到回收站（访客本来就看不到）：30 天内可以在回收站恢复。告诉用户结果。" });
    }),
  };

  // ── 数据（只读，Task 31）─────────────────────────────
  const report = {
    name: "onsite_report",
    label: ONSITE_TOOL_LABELS.onsite_report,
    // i18n-ignore：给模型看的工具说明
    description: "看这条站内触达投放以来的数据（曝光人数、点击率、关闭率、Kumi 表单提交、目标达成率、按天、PC / 手机）与以前记的结论。数据少时不下结论。",
    // i18n-ignore：给模型看的参数说明
    parameters: Type.Object({ id: idParam, period: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("30d"), Type.Literal("7d")], { description: "all（默认，投放以来）/ 最近 30 天 / 最近 7 天" })) }),
    executionMode: "parallel",
    execute: guarded<{ id: string; period?: "all" | "30d" | "7d" }>(async (p, t) => {
      const r = await (await import("./report.ts")).onsiteReport(asUser(t.ctx), p.id, "zh", { period: p.period ?? "all" });
      const ui = await userUi(t.ctx);
      const { ONSITE_AB_VARIANT_LABEL } = await import("../../shared/onsite/ab.ts");
      const ab = abForModel(await (await import("./abtest.ts")).onsiteAbReport(asUser(t.ctx), p.id, ui), ui, ONSITE_AB_VARIANT_LABEL);
      return ok({ ...reportForModel(r), ...(ab ? { abTest: ab } : {}) });
    }),
  };

  // ── 结束可选 A/B（forced 确认卡，Task 32）─────────────────────────────
  // i18n-ignore：给模型看的参数说明
  const abEndParams = Type.Object({ id: idParam, keep: Type.Union([Type.Literal("b"), Type.Literal("control")], { description: "留下哪一版继续投放：\"b\" = 显示（显示 vs 不显示）/ 版本 B（两版创意）；\"control\" = 原版（只用于两版创意；「不显示」不能留下，要不再显示就 onsite_stop）" }) });
  const abEnd = {
    name: "onsite_ab_end",
    label: ONSITE_TOOL_LABELS.onsite_ab_end,
    // i18n-ignore：给模型看的工具说明
    description: "结束站内触达的 A/B 测试、只留一版继续投放（Ptengine 里关掉 A/B、记录照常投放；两版创意留下版本 B 时它成为这条的创意；样本够时结论自动写进本体）。先用 onsite_report 看 abTest 判出谁胜出。出确认卡。",
    parameters: abEndParams,
    executionMode: "sequential",
    execute: guarded<{ id: string; keep: "control" | "b" }>(async (p, t, callId) => {
      const fingerprint = await confirmedFingerprint(t, callId);
      // i18n-ignore：给模型看的拒绝原因
      if (!fingerprint) throw new Refusal("这次没有经过确认卡，没有做。再调一次 onsite_ab_end，等用户在确认卡上确认。", { error: "not_confirmed" });
      await (await P()).startEndAb(asUser(t.ctx), p.id, p.keep === "control" ? "control" : "b", fingerprint, await userUi(t.ctx)).catch(changed);
      await settle(t.ctx, p.id);
      const m = await onsiteForModel(t.ctx, p.id);
      // i18n-ignore：给模型看的说明
      return ok({ onsite: m, next: m.progress ? nextOf(m) : "A/B 测试已结束，留下的这一版继续投放；样本够时结论已写进本体（以后企划、提方案时 find_context 查得到）。告诉用户结果。" });
    }),
  };

  const tools = [draft, publish, update, stop, job, del, report, abEnd];
  // 按需：跟着技能 onsite-messaging 来（用芯片 / 斜杠选了这个技能时首轮就有）
  if (tc.invokedSkill !== ONSITE_MESSAGING_NAME) {
    const meta = tools.map((x) => ({ name: x.name, title: x.label, description: x.description }));
    tc.deferred = [...(tc.deferred ?? []).filter((g) => !(g.family === "skill" && g.key === ONSITE_MESSAGING_NAME)), { family: "skill", key: ONSITE_MESSAGING_NAME, name: ONSITE_MESSAGING_NAME, description: "", tools: meta }];
  }
  return tools as unknown as KumiTool<ToolContext>[];
}
