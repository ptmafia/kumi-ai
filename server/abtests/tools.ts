/**
 * Agent 的 A/B 测试工具（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 22；设计 §4.6 确认卡分级）：
 *   abtest_status   查看（读，免确认）：页面上的测试、版本 B 改了哪些块、设置、能不能发布（阻止项与提醒）、发布进度
 *   abtest_create   新建（不影响访客，直接执行、可撤回）：复制线上版本当作版本 B；之后 module_edit 带 variant: "b" 改版本 B
 *   abtest_update   改草稿设置（不影响访客，直接执行）：名称、假设、流量、转化目标、判胜条件、防闪烁
 *   abtest_publish  发布（对真实访客生效）：forced 确认卡（tc.forced：Solo、免确认名单都不放行），卡上数据与界面的发布对话框同一份（server/abtests/publish.ts publishPlan）；
 *                   有阻止项时不出卡、原因交给模型；确认后执行前核对卡上的指纹（期间版本 B / 设置 / 档案 / 目标变了 → 不发布，让模型重新出卡）；
 *                   发布失败停在某一步时再调一次 = 从那一步接着做（同样要确认）
 *   abtest_discard  放弃一次失败的发布（forced 确认卡，Solo 也要人确认）：删掉 Ptengine 里的草稿、页面恢复只有原版、测试回到草稿
 *   abtest_traffic  测试中改流量（forced 确认卡；卡与界面的改流量对话框同一份，server/abtests/running.ts trafficPlan；Task 23）
 *   abtest_stop     停止测试（forced 确认卡：停掉 Ptengine 里的投放、页面恢复只有原版、可选记结论「未判出胜者」；stopPlan；Task 23）
 * abtest_status 在测试中 / 结束后多给报告摘要（每个版本的曝光、达成、达成率、提升、胜率与判胜进度，server/abtests/report.ts）；abtest_update 写假设前先看 changeSummary（改了哪几块的人话）。
 * 什么时候有：落地页搭建里（compileModuleTools 的 lpTools），跟着技能 landing-page-analysis 按需激活（family "skill"）：首轮不进，落地页搭建的首轮工具数与系统提示词不变；
 * 用户用芯片 / 斜杠选了这个技能时首轮就有。用法写在技能的 references/abtests.md，工具说明只一句话。
 * 一律以运行用户本人的权限操作（去掉运行内部的 trusted）：编辑者以上、对页面 edit；发布还要对档案 edit、登录使用。
 */
import { Type } from "typebox";
import type { KumiTool, ChordContext, AgentToolResult } from "../engine/agent-types.ts";
import type { ToolContext } from "../engine/tools.ts";
import type { PreviewView } from "../../shared/cards/types.ts";
import { CallRefused } from "../engine/approval.ts";
import { ApiError, type Context } from "../store";
import { translate, type Locale } from "../../shared/i18n/index.ts";
import { LP_ANALYSIS_NAME } from "../../shared/builtin-skills.ts";
import { abGoalSchema, abWinRuleSchema, type AbTestSettingsPatch } from "../../shared/abtests/schema.ts";
import type { AbPublishPlan } from "../../shared/abtests/publish.ts";

/** 服务端步骤名（审批、事件用；会话里的步骤名由前端 conversation/labels.ts 生成） */
export const ABTEST_TOOL_LABELS = { abtest_status: "查看 A/B 测试", abtest_create: "新建 A/B 测试", abtest_update: "改 A/B 测试设置", abtest_publish: "发布 A/B 测试", abtest_discard: "放弃发布 A/B 测试", abtest_traffic: "改 A/B 测试流量", abtest_stop: "停止 A/B 测试" } as const;
/** 对真实访客生效 / 删 Ptengine 记录：一律人确认（Solo、免确认名单都不放行） */
const FORCED = new Set<string>(["abtest_publish", "abtest_discard", "abtest_traffic", "abtest_stop"]);
type Name = keyof typeof ABTEST_TOOL_LABELS;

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

/** 测试 id，或落地页 id（取这一页没结束的测试）→ 测试 id；都不是 / 没有测试时 Refusal */
async function testIdOf(ctx: Context, ref: string): Promise<string> {
  const { repo } = await import("../db/data-source.ts");
  const { Assets, AbTests } = await import("../db/entities.ts");
  const a = await repo(Assets).findOne({ where: { id: ref, workspaceId: ctx.workspaceId }, select: { id: true, kind: true } });
  if (a?.kind === "ab_test") return a.id;
  if (a?.kind === "landing_page") {
    const { loadPage } = await import("../landing-pages/service.ts");
    await loadPage(asUser(ctx), a.id, "view");
    const t = await repo(AbTests).findOne({ where: { workspaceId: ctx.workspaceId, activePageId: a.id }, select: { id: true } });
    // i18n-ignore：给模型看的拒绝原因
    if (!t) throw new Refusal("这个落地页现在没有 A/B 测试：先用 abtest_create 新建。", { error: "no_test" });
    return t.id;
  }
  // i18n-ignore：给模型看的拒绝原因
  throw new Refusal(`找不到 ${ref}：id 写落地页的资产 id 或 A/B 测试的资产 id。`, { error: "not_found" });
}

/** 给模型看的测试状态（短）：设置、版本 B 改了哪些块、发布进度 */
async function testForModel(ctx: Context, id: string) {
  const S = await import("./service.ts");
  const v = await S.abTestView(asUser(ctx), id, "zh");
  const ch = await S.abTestChanges(asUser(ctx), id);
  // 改了哪几块的人话（「「首屏」限时 ¥99 → 敏感肌也安心」；写假设、测试名时照它写）：草稿时按现在的版本 B 现算，算不出（对照组过时、版本 B 有问题）就不给
  let changeSummary: string[] | null = null;
  try {
    const { abTestChangeList } = await import("./diff.ts");
    const { summaryLines } = await import("../../shared/abtests/diff.ts");
    const { loadAbTest } = await import("./service.ts");
    changeSummary = summaryLines((await abTestChangeList(asUser(ctx), (await loadAbTest(asUser(ctx), id, "view")).row)).entries, "zh");
  } catch {
    changeSummary = null;
  }
  let report: Record<string, unknown> | null = null;
  if (!["draft", "publishing"].includes(v.status)) {
    const { abTestReport } = await import("./report.ts");
    const r = await abTestReport(asUser(ctx), id, "zh").catch(() => null);
    if (r?.judgement)
      report = {
        days: r.judgement.days,
        verdict: r.judgement.status,
        winner: r.judgement.winner,
        leader: r.judgement.leader,
        versions: r.judgement.versions.map((x) => ({ version: x.key === "b" ? "版本 B" : "原版", visitors: x.visitors, conversions: x.conversions, rate: x.rate, uplift: x.uplift, winRate: r.judgement!.winRateAvailable ? x.winRate : null, visitorsShort: x.visitorsShort, conversionsShort: x.conversionsShort })),
        conditions: r.judgement.conditions,
        estimateDays: r.judgement.estimateDays,
        ...(r.blocks?.headline ? { blockHeadline: r.blocks.headline } : {}),
        goal: r.goal?.name ?? null,
      };
    else if (r) report = { state: r.state, problem: r.problem?.message ?? null };
  }
  return {
    id: v.id,
    name: v.name,
    pageId: v.pageId,
    status: v.status,
    profile: v.profile.name,
    settings: v.settings,
    variantRev: v.variantRev,
    changedBlocks: ch.blocks.map((b) => ({ id: b.id, name: b.name, change: b.change })),
    ...(changeSummary ? { changeSummary } : {}),
    ...(v.baseOutdated ? { baseOutdated: true } : {}),
    ...(v.publish ? { publish: v.publish } : {}),
    ...(v.running ? { running: v.running } : {}),
    ...(v.conclusion ? { conclusion: v.conclusion } : {}),
    ...(report ? { report } : {}),
    ...(v.error && !v.publish && !v.running ? { lastError: v.error } : {}),
  };
}

const planForModel = (p: AbPublishPlan) => ({
  canPublish: !p.blocking.length,
  blocking: p.blocking.map((b) => ({ code: b.code, text: b.text, ...(b.details?.goals ? { goals: b.details.goals } : {}) })),
  warnings: p.warnings,
  summary: p.summary,
  goal: p.goal ? { label: p.goal.label, ptengineGoal: p.goal.ptengine.name, via: p.goal.via } : null,
  ...(p.resumeFrom ? { resumeFrom: p.resumeFrom } : {}),
});

// i18n-ignore：给模型看的参数说明
const testRef = Type.String({ maxLength: 80, description: "A/B 测试的资产 id，或落地页的资产 id（取这一页现在的测试）" });
// i18n-ignore：给模型看的参数说明
const pageRef = Type.String({ maxLength: 80, description: "落地页的资产 id（搭建目标）" });

export async function compileAbTestTools(tc: ToolContext, kit: Kit): Promise<KumiTool<ToolContext>[]> {
  for (const name of Object.keys(ABTEST_TOOL_LABELS) as Name[]) {
    tc.labels.set(name, ABTEST_TOOL_LABELS[name]);
    tc.approvalPolicy.set(name, () => FORCED.has(name));
    kit.markIdempotent(tc, name, name === "abtest_status");
  }
  // 发布对真实访客生效：一律人确认（Solo、免确认名单都不放行）
  // i18n-ignore：给模型看的说明（确认卡上的原因）
  (tc.forced ??= new Map()).set("abtest_publish", async () => "发布 A/B 测试会把真实访客分到两个版本，要用户先确认");
  // 放弃发布要删 Ptengine 里的记录：同样一律人确认
  // i18n-ignore：给模型看的说明（确认卡上的原因）
  tc.forced.set("abtest_discard", async () => "放弃发布会删掉 Ptengine 里的 A/B 测试草稿，要用户先确认");
  // i18n-ignore：给模型看的说明（确认卡上的原因）
  tc.forced.set("abtest_traffic", async () => "改测试中的流量会改变真实访客分到两个版本的比例，要用户先确认");
  // i18n-ignore：给模型看的说明（确认卡上的原因）
  tc.forced.set("abtest_stop", async () => "停止测试会停掉 Ptengine 里的投放、页面恢复只有原版，要用户先确认");

  /** 确认卡（与界面的发布对话框同一份）；有阻止项不出卡、原因交给模型 */
  (tc.previews ??= new Map()).set("abtest_publish", async (raw: unknown): Promise<PreviewView> => {
    const p = (raw ?? {}) as { id?: unknown };
    let plan: AbPublishPlan;
    try {
      const id = await testIdOf(tc.ctx, String(p.id ?? ""));
      const { publishPlan } = await import("./publish.ts");
      plan = await publishPlan(asUser(tc.ctx), id, await userUi(tc.ctx));
    } catch (e) {
      if (e instanceof Refusal) throw new CallRefused(JSON.stringify({ ok: false, ...e.extra, message: e.message }));
      if (e instanceof ApiError) throw new CallRefused(JSON.stringify({ ok: false, ...(e.code ? { error: e.code } : {}), message: zh(e) }));
      throw e;
    }
    if (plan.blocking.length) {
      const { publishPlan } = await import("./publish.ts");
      const zhPlan = await publishPlan(asUser(tc.ctx), plan.testId, "zh");
      // i18n-ignore：给模型看的拒绝原因
      throw new CallRefused(JSON.stringify({ ok: false, error: "abtest_publish_blocked", ...planForModel(zhPlan), message: "还不能发布这个 A/B 测试（没有出确认卡）：按 blocking 逐条处理（能用 abtest_update / module_edit 改的直接改，要用户在 Ptengine 或界面里做的告诉用户），处理完再调 abtest_publish。" }));
    }
    return { component: "abtest_publish", data: plan as unknown as Record<string, unknown>, impact: [], editable: [], schema: {}, fields: {}, warnings: [] };
  });

  /** 改流量 / 停止的确认卡（与界面的对话框同一份）；有阻止项不出卡、原因交给模型 */
  const runningPreview = (component: "abtest_traffic" | "abtest_stop") => async (raw: unknown): Promise<PreviewView> => {
    const p = (raw ?? {}) as { id?: unknown; trafficB?: unknown; conclusion?: unknown };
    let plan: { blocking: { code: string; text: string }[]; testId: string; winner?: unknown };
    try {
      const id = await testIdOf(tc.ctx, String(p.id ?? ""));
      const R = await import("./running.ts");
      plan = component === "abtest_traffic" ? await R.trafficPlan(asUser(tc.ctx), id, Number(p.trafficB), await userUi(tc.ctx)) : await R.stopPlan(asUser(tc.ctx), id, await userUi(tc.ctx));
    } catch (e) {
      if (e instanceof Refusal) throw new CallRefused(JSON.stringify({ ok: false, ...e.extra, message: e.message }));
      if (e instanceof ApiError) throw new CallRefused(JSON.stringify({ ok: false, ...(e.code ? { error: e.code } : {}), message: zh(e) }));
      throw e;
    }
    if (plan.blocking.length) {
      const R = await import("./running.ts");
      const zhPlan = component === "abtest_traffic" ? await R.trafficPlan(asUser(tc.ctx), plan.testId, Number(p.trafficB), "zh") : await R.stopPlan(asUser(tc.ctx), plan.testId, "zh");
      // i18n-ignore：给模型看的拒绝原因
      throw new CallRefused(JSON.stringify({ ok: false, error: "abtest_running_blocked", blocking: zhPlan.blocking, message: "现在做不了（没有出确认卡）：按 blocking 告诉用户原因；要用户在 Ptengine 或界面里做的照原因说，不要换个写法硬试。" }));
    }
    if (component === "abtest_stop") {
      // 判出胜者时不收「未判出胜者」的结论（与 startStop 同一条）：不出卡，让模型改成不记结论，或引导用户推全 / 保留原版
      // i18n-ignore：给模型看的拒绝原因
      if (p.conclusion === true && plan.winner) throw new CallRefused(JSON.stringify({ ok: false, error: "abtest_stop_has_winner", winner: plan.winner, message: "这个测试已经判出胜者，不能记「未判出胜者」（没有出确认卡）。告诉用户判出了谁胜出、推全版本 B 或保留原版并结束更合适；用户仍要停止就再调 abtest_stop 不带 conclusion。" }));
      plan = { ...plan, conclusion: p.conclusion === true } as typeof plan;
    }
    return { component, data: plan as unknown as Record<string, unknown>, impact: [], editable: [], schema: {}, fields: {}, warnings: [] };
  };
  tc.previews.set("abtest_traffic", runningPreview("abtest_traffic"));
  tc.previews.set("abtest_stop", runningPreview("abtest_stop"));

  const ok = (v: unknown) => kit.textResult({ ok: true, ...(v as object) });
  const refused = (message: string, extra: Record<string, unknown> = {}) => ({ ...kit.textResult({ ok: false, ...extra, message }), isError: true }) as AgentToolResult<Record<string, never>>;
  const guarded =
    <P,>(fn: (p: P, t: ToolContext, callId: string) => Promise<AgentToolResult<Record<string, never>>>) =>
    async (callId: string, p: P, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) => {
      await kit.check(t, context);
      try {
        return await fn(p, t, callId);
      } catch (e) {
        if (e instanceof Refusal) return refused(e.message, e.extra);
        if (e instanceof ApiError) return refused(zh(e), { ...(e.code ? { error: e.code } : {}), ...(e.details && !("plan" in e.details) ? e.details : {}) });
        throw e;
      }
    };

  /** 等后台发布走到头（测试中 / 停在某一步）或超时（还在跑就带着进度返回） */
  const settle = async (ctx: Context, id: string, ms = 10_000) => {
    const { repo } = await import("../db/data-source.ts");
    const { AbTests } = await import("../db/entities.ts");
    const until = Date.now() + ms;
    for (;;) {
      const r = await repo(AbTests).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, status: true, error: true, stage: true } });
      const busy = r && !r.error && (r.status === "publishing" || (r.status === "draft" && r.stage === "discard_redeploy") || ["traffic_save", "traffic_publish", "stop_pause", "stop_redeploy"].includes(r.stage ?? ""));
      if (!busy || Date.now() > until) return;
      await new Promise((res) => setTimeout(res, 400));
    }
  };

  const status = {
    name: "abtest_status",
    label: ABTEST_TOOL_LABELS.abtest_status,
    // i18n-ignore：给模型看的工具说明
    description: "查看落地页的 A/B 测试：版本 B 改了哪些块、设置、能不能发布（阻止项与提醒）、发布进度。做法见 landing-page-analysis 的 references/abtests.md。",
    parameters: Type.Object({ id: testRef }),
    executionMode: "sequential",
    execute: guarded<{ id: string }>(async (p, t) => {
      const id = await testIdOf(t.ctx, String(p.id ?? ""));
      const test = await testForModel(t.ctx, id);
      let plan: ReturnType<typeof planForModel> | null = null;
      if (test.status === "draft" || (test.status === "publishing" && test.publish?.failed && test.publish.action === "publish")) {
        const { publishPlan } = await import("./publish.ts");
        plan = await publishPlan(asUser(t.ctx), id, "zh").then(planForModel).catch(() => null);
      }
      return ok({ test, ...(plan ? { publishCheck: plan } : {}) });
    }),
  };

  const create = {
    name: "abtest_create",
    label: ABTEST_TOOL_LABELS.abtest_create,
    // i18n-ignore：给模型看的工具说明
    description: "给落地页新建 A/B 测试：复制线上版本当作版本 B（原版不动、不影响访客、可撤回）。之后用 module_edit 带 variant: \"b\" 改版本 B。",
    parameters: Type.Object({ id: pageRef }),
    executionMode: "sequential",
    execute: guarded<{ id: string }>(async (p, t) => {
      const { createAbTest } = await import("./service.ts");
      const v = await createAbTest(asUser(t.ctx), String(p.id ?? ""), {}, await userUi(t.ctx)).catch((e) => {
        // i18n-ignore：给模型看的拒绝原因
        if (e instanceof ApiError && e.code === "abtest_prereq") throw new Refusal(`这个落地页现在还不能做 A/B 测试：${zh(e)}`, { error: "abtest_prereq", code: (e.details?.prereq as { code?: string } | undefined)?.code ?? null, reason: (e.details?.prereq as { reason?: string } | undefined)?.reason ?? null });
        throw e;
      });
      // i18n-ignore：给模型看的说明
      return ok({ test: await testForModel(t.ctx, v.id), next: "版本 B 现在和线上版本一样。用 module_edit { id: 落地页 id, variant: \"b\", … } 改要测的块；目标、假设、流量用 abtest_update；准备好后 abtest_publish（会出确认卡）。" });
    }),
  };

  const updateParams = Type.Object({
    id: testRef,
    // i18n-ignore：给模型看的参数说明
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "测试名" })),
    // i18n-ignore：给模型看的参数说明
    hypothesis: Type.Optional(Type.String({ maxLength: 2000, description: "假设：为什么觉得版本 B 会更好（用户的语言）" })),
    // i18n-ignore：给模型看的参数说明
    trafficB: Type.Optional(Type.Integer({ minimum: 1, maximum: 99, description: "版本 B 的流量百分比（原版 = 100 − 它）" })),
    // i18n-ignore：给模型看的参数说明
    goal: Type.Optional(Type.Unknown({ description: '转化目标：{ "kind": "form_submit" } / { "kind": "cta_click", "ptId": "按钮的 data-pt-id" } / { "kind": "ptengine_goal", "goalId": "档案里的目标 id" }' })),
    // i18n-ignore：给模型看的参数说明
    winRule: Type.Optional(Type.Unknown({ description: '判胜条件 { "minConversions": 每版至少达成次数, "minDays": 至少天数, "minWinRate": 胜率门槛（%） }；新版（engageVersion v5）测试的 minDays / minWinRate 由 Ptengine 固定为 7 / 95，只能改 minConversions' })),
    // i18n-ignore：给模型看的参数说明
    antiFlicker: Type.Optional(Type.Boolean({ description: "防闪烁（默认开）" })),
  });
  type UpdateP = { id: string; name?: string; hypothesis?: string; trafficB?: number; goal?: unknown; winRule?: unknown; antiFlicker?: boolean };
  const update = {
    name: "abtest_update",
    label: ABTEST_TOOL_LABELS.abtest_update,
    // i18n-ignore：给模型看的工具说明
    description: "改 A/B 测试草稿的设置（名称、假设、流量、转化目标、判胜条件、防闪烁）：不影响访客，直接生效。没有受众：A/B 测试面向全部访客。",
    parameters: updateParams,
    executionMode: "sequential",
    execute: guarded<UpdateP>(async (p, t) => {
      const id = await testIdOf(t.ctx, String(p.id ?? ""));
      const settings: AbTestSettingsPatch = {};
      if (p.hypothesis !== undefined) settings.hypothesis = p.hypothesis;
      if (p.trafficB !== undefined) settings.traffic = { control: 100 - p.trafficB, b: p.trafficB };
      if (p.antiFlicker !== undefined) settings.antiFlicker = p.antiFlicker;
      if (p.goal !== undefined) {
        const g = abGoalSchema.safeParse(p.goal);
        // i18n-ignore：给模型看的拒绝原因
        if (!g.success) throw new Refusal('goal 的形状不对：{ "kind": "form_submit" } / { "kind": "cta_click", "ptId": "…" } / { "kind": "ptengine_goal", "goalId": "…" }。', { error: "invalid_goal" });
        settings.goal = g.data;
      }
      if (p.winRule !== undefined) {
        const w = abWinRuleSchema.safeParse(p.winRule);
        // i18n-ignore：给模型看的拒绝原因
        if (!w.success) throw new Refusal("winRule 的范围不对：minConversions 30–1000000、minDays 1–365、minWinRate 50–99 的整数。", { error: "invalid_win_rule" });
        settings.winRule = w.data;
      }
      const { updateAbTest } = await import("./service.ts");
      await updateAbTest(asUser(t.ctx), id, { ...(p.name !== undefined ? { name: p.name } : {}), ...(Object.keys(settings).length ? { settings } : {}) });
      return ok({ test: await testForModel(t.ctx, id) });
    }),
  };

  const publish = {
    name: "abtest_publish",
    label: ABTEST_TOOL_LABELS.abtest_publish,
    // i18n-ignore：给模型看的工具说明
    description: "发布 A/B 测试（真实访客按比例分到两个版本）：出确认卡，用户确认后后台发布。发布停在某一步失败时再调一次 = 从那一步接着做。",
    parameters: Type.Object({ id: testRef }),
    executionMode: "sequential",
    execute: guarded<{ id: string }>(async (p, t, callId) => {
      const id = await testIdOf(t.ctx, String(p.id ?? ""));
      // 确认卡上的指纹（这次调用的确认记录，跨重启也在）：确认之后内容变了就不按旧卡发布
      const { repo } = await import("../db/data-source.ts");
      const { Actions } = await import("../db/entities.ts");
      const act = await repo(Actions).findOne({ where: { workspaceId: t.ctx.workspaceId, runId: t.runId, toolCallId: callId }, select: { id: true, preview: true } });
      let fingerprint = "";
      try {
        fingerprint = String((JSON.parse(act?.preview ?? "null") as { data?: { fingerprint?: unknown } } | null)?.data?.fingerprint ?? "");
      } catch {
        fingerprint = "";
      }
      // i18n-ignore：给模型看的拒绝原因
      if (!fingerprint) throw new Refusal("这次发布没有经过确认卡，没有发布。再调一次 abtest_publish，等用户在确认卡上确认。", { error: "not_confirmed" });
      const P = await import("./publish.ts");
      try {
        await P.startPublish(asUser(t.ctx), id, fingerprint, await userUi(t.ctx));
      } catch (e) {
        // i18n-ignore：给模型看的拒绝原因
        if (e instanceof ApiError && e.code === "abtest_plan_changed") throw new Refusal("用户确认之后，版本 B、测试设置、档案或转化目标变了，确认卡上写的已经不对，这次没有发布。告诉用户这个变化，再调一次 abtest_publish 出新的确认卡。", { error: "abtest_plan_changed" });
        throw e;
      }
      await settle(t.ctx, id);
      const test = await testForModel(t.ctx, id);
      // i18n-ignore：给模型看的说明
      const next =
        test.status === "running"
          ? "已发布：真实访客现在按设定比例分到两个版本，通常几分钟内生效。告诉用户结果；判胜要等样本够（判胜条件里的天数与达成次数）。"
          : test.publish?.failed?.liveInPtengine
            ? "发布那一步没收到 Ptengine 的回答，但 Ptengine 里这个测试其实已经在投放了。告诉用户这一点；用户确认后再调 abtest_publish（会跳过发布、直接进入测试中），不能 abtest_discard。"
            : test.publish?.failed
            ? `发布停在「${test.publish.stage}」这一步：${test.publish.failed.message}。页面照常显示原版。告诉用户原因；用户要重试就再调 abtest_publish（从这一步接着做），要放弃就 abtest_discard。`
            : "还在后台发布（页面照常显示原版）。告诉用户正在发布、通常一分钟内完成，可以在测试设置里看进度；过一会儿用 abtest_status 看结果。";
      return ok({ test, next });
    }),
  };

  const discard = {
    name: "abtest_discard",
    label: ABTEST_TOOL_LABELS.abtest_discard,
    // i18n-ignore：给模型看的工具说明
    description: "放弃一次失败的发布：删掉 Ptengine 里的草稿、页面恢复只有原版、测试回到草稿（版本 B 与设置都留着）。会出确认卡。",
    parameters: Type.Object({ id: testRef }),
    executionMode: "sequential",
    execute: guarded<{ id: string }>(async (p, t) => {
      const id = await testIdOf(t.ctx, String(p.id ?? ""));
      const { discardPublish } = await import("./publish.ts");
      await discardPublish(asUser(t.ctx), id, await userUi(t.ctx));
      await settle(t.ctx, id);
      return ok({ test: await testForModel(t.ctx, id) });
    }),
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
  const changed = (e: unknown) => {
    // i18n-ignore：给模型看的拒绝原因
    if (e instanceof ApiError && e.code === "abtest_plan_changed") throw new Refusal("用户确认之后测试变了（刚被改过或已经停了），确认卡上写的已经不对，这次没有做。告诉用户这个变化，需要的话再调一次出新的确认卡。", { error: "abtest_plan_changed" });
    throw e;
  };

  const traffic = {
    name: "abtest_traffic",
    label: ABTEST_TOOL_LABELS.abtest_traffic,
    // i18n-ignore：给模型看的工具说明
    description: "改测试中的 A/B 测试流量（真实访客分到版本 B 的比例）：出确认卡，用户确认后后台保存并让新比例生效。",
    parameters: Type.Object({
      id: testRef,
      // i18n-ignore：给模型看的参数说明
      trafficB: Type.Integer({ minimum: 1, maximum: 99, description: "版本 B 的新流量百分比（原版 = 100 − 它）" }),
    }),
    executionMode: "sequential",
    execute: guarded<{ id: string; trafficB: number }>(async (p, t, callId) => {
      const id = await testIdOf(t.ctx, String(p.id ?? ""));
      const fingerprint = await confirmedFingerprint(t, callId);
      // i18n-ignore：给模型看的拒绝原因
      if (!fingerprint) throw new Refusal("这次改流量没有经过确认卡，没有做。再调一次 abtest_traffic，等用户在确认卡上确认。", { error: "not_confirmed" });
      const R = await import("./running.ts");
      await R.startTraffic(asUser(t.ctx), id, Number(p.trafficB), fingerprint, await userUi(t.ctx)).catch(changed);
      await settle(t.ctx, id);
      const test = await testForModel(t.ctx, id);
      // i18n-ignore：给模型看的说明
      const next = test.running?.failed ? `改流量停在「${test.running.stage}」这一步：${test.running.failed.message}。告诉用户原因；用户可以在测试面板里重试。` : test.running ? "还在后台改（通常几秒内完成）：告诉用户正在生效。" : `已改：版本 B ${test.settings.traffic.b}%、原版 ${test.settings.traffic.control}%，之后进来的访客按新比例分。`;
      return ok({ test, next });
    }),
  };

  const stop = {
    name: "abtest_stop",
    label: ABTEST_TOOL_LABELS.abtest_stop,
    // i18n-ignore：给模型看的工具说明
    description: "停止测试中的 A/B 测试：停掉 Ptengine 里的投放、页面恢复只有原版；conclusion: true 时记一条结论「未判出胜者」（默认不记）。出确认卡。判出胜者时不要用它收尾（推全或保留原版另有做法），也不能记「未判出胜者」。",
    parameters: Type.Object({
      id: testRef,
      // i18n-ignore：给模型看的参数说明
      conclusion: Type.Optional(Type.Boolean({ description: "true = 记一条结论「未判出胜者」（默认不记；只在用户说了「没测出差别」之类时才带；判出胜者时不能带）" })),
    }),
    executionMode: "sequential",
    execute: guarded<{ id: string; conclusion?: boolean }>(async (p, t, callId) => {
      const id = await testIdOf(t.ctx, String(p.id ?? ""));
      const fingerprint = await confirmedFingerprint(t, callId);
      // i18n-ignore：给模型看的拒绝原因
      if (!fingerprint) throw new Refusal("这次停止没有经过确认卡，没有做。再调一次 abtest_stop，等用户在确认卡上确认。", { error: "not_confirmed" });
      const R = await import("./running.ts");
      await R.startStop(asUser(t.ctx), id, fingerprint, p.conclusion === true, await userUi(t.ctx)).catch(changed);
      await settle(t.ctx, id);
      const test = await testForModel(t.ctx, id);
      // i18n-ignore：给模型看的说明
      const next = test.running?.failed ? `停止停在「${test.running.stage}」这一步：${test.running.failed.message}。告诉用户原因；用户可以在测试面板里重试。` : test.status === "stopped" ? "已停止：Ptengine 里不再分流，页面恢复只有原版。" : "还在后台停（通常几秒内完成）。";
      return ok({ test, next });
    }),
  };

  const tools = [status, create, update, publish, discard, traffic, stop];
  // 按需：跟着技能 landing-page-analysis 来（与区块数据工具同一组；用芯片 / 斜杠选了这个技能时首轮就有）
  if (tc.invokedSkill !== LP_ANALYSIS_NAME) {
    const meta = tools.map((x) => ({ name: x.name, title: x.label, description: x.description }));
    const groups = tc.deferred ?? [];
    const g = groups.find((x) => x.family === "skill" && x.key === LP_ANALYSIS_NAME);
    if (g) g.tools = [...g.tools.filter((x) => !meta.some((m) => m.name === x.name)), ...meta];
    else tc.deferred = [...groups, { family: "skill", key: LP_ANALYSIS_NAME, name: LP_ANALYSIS_NAME, description: "", tools: meta }];
  }
  return tools as unknown as KumiTool<ToolContext>[];
}
