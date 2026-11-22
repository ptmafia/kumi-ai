// 对话里复用首页「今天」（乔布斯评审 P0-1 / P0-5 / P1-1，fix/jobs-today）。
//
// 工具 today_brief（Kumi 自己的顶层对话才有，只读）：首页「今天」已经算好的那一份（server/today/brief.ts）——同样的句子、同样的数字、
// 规则命中对象的编号与这次的数、这次没取到的数据。问「今天有什么要注意的」或从首页点进来时用它，不从头重算。
//
// 三种进来的方式，头一两轮由系统代答（与单指标快速通道同一套 provider 层的 prefill，server/engine/fast-answer.ts）：
//   - overview      用户问「今天有什么要注意 / 今天怎么样」（shared/today.ts todayIntent）：第 1 轮 today_brief()；之后交给模型照结果写；
//   - look          首页「看看」（这句话对得上这个人「今天」里某条的按钮句子，server/today/brief.ts todayAskOf）：today_brief(key) →
//                   规则提醒：show_card（对象名 + 这次的数，数字 $ref 引用结果）；回答下面给「准备暂停」的下一步按钮；
//                   已达成的目标：只代答 today_brief，模型照首页同一份进度写一两句（不重算、不查背景；r14 曾要 78 秒）；
//   - prepare_pause 首页「准备暂停」：today_brief(key) → 对这些对象编号调一次暂停动作（objects，批量：只出一张确认卡「暂停 13 个」，
//                   已经暂停的自动跳过并写明）；不再让人贴编号。
// 目录模式（场景多于一个）下本体动作按需激活：today_brief 在 look / prepare_pause 时把那套本体（和公共本体）的动作激活，第 2 轮才调得到。
// 关掉：KUMI_TODAY_ANSWER=off（问法照常交给模型，工具照常在）。
import { createHash } from "node:crypto";
import { Type } from "typebox";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { KumiTool, ChordContext } from "./agent-types.ts";
import type { RunRecord } from "./run-context.ts";
import { runOf } from "./run-context.ts";
import { onRunFinished } from "./run-hooks.ts";
import { emit } from "../runtime.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { FAST_ANSWER_EVENT, type FastAnswerInfo, type FastNextStep } from "../../shared/fast-answer.ts";
import { todayIntent, todayView, type TodayItem } from "../../shared/today.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import type { ToolContext } from "./tools.ts";
import type { OntologyToolKit } from "../ontology/tools.ts";

export const TODAY_TOOL = "today_brief";
export const TODAY_TOOL_LABEL = "看今天的提醒";

const warn = (what: string, e: unknown) => console.warn(`[today-answer] ${what}：` + (e instanceof Error ? e.message : String(e)));

export type TodayIntent = "overview" | "look" | "prepare_pause";
export type TodayPlan = {
  runId: string;
  input: string;
  intent: TodayIntent;
  key?: string;
  /** 首页那一条是什么（look / prepare_pause 才有）：规则提醒出名单表，目标只交回进度 */
  kind?: TodayItem["kind"];
  locale: Locale;
  ids: { brief: string; card: string; act: string };
  /** prepare_pause：要调的动作工具名（本体里作用在这类对象上的暂停动作） */
  actionTool?: string;
  /** look：回答下面的下一步（准备暂停） */
  nextSteps: FastNextStep[];
  startedAt: number;
  /** today_brief 的结果（工具执行完记下） */
  result?: Record<string, unknown>;
  cardShownAt?: number;
  stopped?: string;
};

const plans = new Map<string, TodayPlan>();
export const todayPlanOf = (runId: string): TodayPlan | undefined => plans.get(runId);
/** 测试用 */
export const _todayPlans = plans;

const callId = (runId: string, k: "b" | "c" | "a") => `call_kt${createHash("sha256").update(runId).digest("hex").slice(0, 16)}${k}`;

const textOf = (content: unknown): string | null => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  if (content.length !== 1 || content[0]?.type !== "text") return null;
  return String(content[0].text ?? "");
};

/** 本体里作用在这类对象上的暂停动作（pause_campaign；场景里的同名动作也认），先找类型对得上的 */
export function pauseActionFor(tc: Pick<ToolContext, "ontology">, typeName: string | undefined): string | null {
  const rt = tc.ontology;
  if (!rt) return null;
  const cands = [...rt.actions.values()].filter((a) => a.name === "pause_campaign" || a.name.endsWith(".pause_campaign"));
  if (!cands.length) return null;
  const on = (a: (typeof cands)[number]) => a.on ?? "";
  const hit = (typeName && cands.find((a) => on(a) === typeName || on(a).endsWith(`.${typeName}`) || typeName.endsWith(`.${on(a)}`))) || cands[0];
  return hit.name;
}

/** 一条「今天」里的对象是哪类（准备暂停找这类的暂停动作）：规则提醒按规则的类型，广告落地页是广告活动；别的没有对象 */
export function todayObjectType(d: TodayItem["data"]): string | null {
  if (d.kind === "rule") return d.typeName ?? null;
  if (d.kind === "site") return "campaign";
  return null;
}

/** 这次运行要不要走「今天」：返回计划（并登记），不走返回 null。只读、不写库；出错一律按不走处理 */
export async function planTodayAnswer(rec: RunRecord, content: unknown, tools: ReadonlySet<string>): Promise<TodayPlan | null> {
  try {
    if (process.env.KUMI_TODAY_ANSWER === "off") return null;
    const tc = rec.tc;
    if (rec.parentRunId || tc.ontologyEval || !tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg) || rec.mention?.role === "mentioned") return null;
    if (!tools.has(TODAY_TOOL) || !tc.ctx.userId) return null;
    const { activeBuild } = await import("./build-modes.ts");
    if (activeBuild(tc.build)) return null;
    const text = textOf(content);
    if (text === null || !text.trim()) return null;
    const locale: Locale = rec.locale ?? "zh";
    const { todayAskOf } = await import("../today/brief.ts");
    const ask = await todayAskOf(tc.ctx, text);
    let plan: TodayPlan | null = null;
    const base = { runId: rec.runId, input: text, locale, ids: { brief: callId(rec.runId, "b"), card: callId(rec.runId, "c"), act: callId(rec.runId, "a") }, nextSteps: [] as FastNextStep[], startedAt: rec.startedAt ?? Date.now() };
    if (ask) {
      const d = ask.item.data;
      const actionTool = ask.intent === "prepare_pause" ? pauseActionFor(tc, todayObjectType(d) ?? undefined) : null;
      const { actionToolName } = await import("../ontology/action-tools.ts");
      plan = { ...base, intent: ask.intent, key: ask.key, kind: ask.item.kind, ...(actionTool ? { actionTool: actionToolName(actionTool) } : {}), nextSteps: ask.intent === "look" ? lookNextSteps(ask.item, locale) : [] };
    } else if (todayIntent(text)) plan = { ...base, intent: "overview" };
    if (plan) plans.set(rec.runId, plan);
    return plan;
  } catch (e) {
    warn("判断「今天」失败，照常交给模型", e);
    return null;
  }
}

/** 「看看」之后的下一步：广告活动给「准备暂停」（同一句按钮话，点了走 prepare_pause） */
function lookNextSteps(item: TodayItem, locale: Locale): FastNextStep[] {
  const v = todayView(item, { tr: (s, p) => translate(locale, s, p), locale, now: Date.now() });
  return v.actions.filter((a) => a.id === "prepare_pause" && "prompt" in a).map((a) => ({ label: (a as { label: string }).label, prompt: (a as { prompt: string }).prompt }));
}

type Msg = { role?: string; content?: unknown; toolCallId?: string; isError?: boolean };
const msgText = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("") : "");
const callsOf = (m: Msg): { id?: string; name?: string }[] => (m.role === "assistant" && Array.isArray(m.content) ? (m.content as { type?: string; id?: string; name?: string }[]).filter((b) => b?.type === "toolCall") : []);

/**
 * provider 层代答（generation-params.ts 的 prefill）：只看请求里的消息，同一状态总给同一个答案（崩溃重放一致）。
 *   - 这次的输入之后还没有助手消息：today_brief；
 *   - 紧跟着就是 today_brief 的结果：look 给 show_card、prepare_pause 给批量暂停；overview 交给模型；
 *   - 其余：null，照常发给模型。
 */
export function todayPrefill(plan: TodayPlan): (context: unknown) => { id: string; name: string; arguments: Record<string, unknown> }[] | null {
  return (context) => {
    try {
      const c = context as { messages?: Msg[]; tools?: { name?: string }[] };
      const messages = c?.messages;
      if (!Array.isArray(messages)) return null;
      const names = new Set([...(c.tools ?? []), ...getCurrentTools(messages as never)].map((t) => t?.name));
      if (!names.has(TODAY_TOOL)) return null;
      let at = -1;
      const input = plan.input.trim();
      for (let i = messages.length - 1; i >= 0; i--)
        if (messages[i]?.role === "user" && msgText(messages[i].content).trim().startsWith(input)) {
          at = i;
          break;
        }
      if (at < 0) return null;
      const after = messages.slice(at + 1).filter((m) => m?.role === "assistant" || m?.role === "toolResult");
      if (!after.length) return [{ id: plan.ids.brief, name: TODAY_TOOL, arguments: plan.key ? { key: plan.key } : {} }];
      const [a, t, ...rest] = after;
      if (rest.length || !a || !t || callsOf(a).length !== 1 || callsOf(a)[0].id !== plan.ids.brief || t.role !== "toolResult" || t.toolCallId !== plan.ids.brief) return null;
      if (t.isError) return stop(plan, "brief_error");
      // 问今天、看目标：today_brief 之后交给模型照结果写（目标没有名单表）
      if (plan.intent === "overview" || plan.kind === "goal") return null;
      const item = (plan.result?.items as Record<string, unknown>[] | undefined)?.[0];
      if (!item) return stop(plan, "no_item");
      if (plan.intent === "prepare_pause") {
        const oids = ((item.objects as { oid?: string }[] | undefined) ?? []).map((x) => x.oid).filter((x): x is string => typeof x === "string" && !!x);
        if (!oids.length) return stop(plan, "no_objects");
        if (!plan.actionTool || !names.has(plan.actionTool)) return stop(plan, "no_action_tool");
        return [{ id: plan.ids.act, name: plan.actionTool, arguments: { objects: oids } }];
      }
      const card = lookCard(plan, item);
      return card ? [{ id: plan.ids.card, name: "show_card", arguments: card }] : stop(plan, "no_card");
    } catch (e) {
      warn("代答判断出错，照常交给模型", e);
      return null;
    }
  };
}

const stop = (plan: TodayPlan, why: string) => {
  plan.stopped ??= why;
  return null;
};

/** 「看看」的表：对象名 + 这次的数（$ref 引用 today_brief 的结果，卡片照常核对） */
export function lookCard(plan: TodayPlan, item: Record<string, unknown>): Record<string, unknown> | null {
  const objects = (item.objects as { title?: string }[] | undefined) ?? [];
  if (!objects.length) return null;
  // 广告落地页的没到站要 5 列（花费、点击、到站、昨天与平时的到站率）；其余照旧最多 4 列
  const columns = ((item.columns as { key: string; label: string; format: string }[] | undefined) ?? []).slice(0, item.kind === "site" ? 5 : 4);
  const typeTitle = String(item.typeTitle ?? "") || translate(plan.locale, "today::对象");
  const rows = objects.slice(0, 50).map((o, i) => {
    const row: Record<string, unknown> = { name: String(o.title ?? "") };
    for (const c of columns) row[c.key] = (o as Record<string, unknown>)[c.key] === null ? null : { $ref: `${plan.ids.brief}#/items/0/objects/${i}/${c.key}` };
    return row;
  });
  const ruleTitle = String((item.data as { ruleTitle?: string } | undefined)?.ruleTitle ?? "");
  const currency = String((item.data as { currency?: string } | undefined)?.currency ?? "");
  const signal = (item.data as { signal?: string } | undefined)?.signal;
  const keyColumn = item.kind === "site" ? (signal === "bounce" ? "v2" : "v4") : null;
  // 广告落地页不是「你的提醒」：副标题写对比的是哪两段
  const n = Number(item.count ?? objects.length);
  const subtitle = item.kind === "site" ? (n === 1 ? msg("today::这个广告活动 · 昨天与前 7 天比") : msg("today::{n} 个广告活动 · 昨天与前 7 天比")) : msg("today::{n} 个{type} · 来自你的提醒");
  return {
    type: "table",
    // 卡片标题最多 80 字（英文的首页句子会超）：超了截短，完整的句子首页与回答里都有
    title: clipTitle(ruleTitle || String(item.sentence ?? "")),
    subtitle: translate(plan.locale, subtitle, { n, type: typeTitle }),
    data: {
      columns: [
        { key: "name", label: typeTitle.slice(0, 40), type: "text", priority: 1 },
        // 金额列带币种（广告落地页的「昨天花费」）；不知道币种的按数字
        ...columns.map((c) => ({
          ...(c.format === "currency" && currency ? { key: c.key, label: c.label.slice(0, 40), type: "currency", unit: currency } : { key: c.key, label: c.label.slice(0, 40), type: c.format === "percent" ? "percent" : "number" }),
          // 窄屏留下说明问题的那一列（广告落地页：跳出率飙升看昨天跳出率，没到站看昨天到站访问）
          ...(c.key === keyColumn ? { priority: 1 } : {}),
        })),
      ],
      rows,
    },
    sources: [{ stepId: plan.ids.brief }],
  };
}

/** 截到 80 字以内：在词边界截（不把数字截成半个），没有空格的（中日文）按字截 */
const clipTitle = (s: string) => {
  if (s.length <= 80) return s;
  const cut = s.slice(0, 79);
  const sp = cut.lastIndexOf(" ");
  return (sp > 40 ? cut.slice(0, sp) : cut).replace(/[\s,，、·]+$/, "") + "…";
};

/** today_brief 执行完记下结果（只记这次计划里的那一次） */
export function noteTodayResult(runId: string, toolCallId: string, result: unknown): void {
  const plan = plans.get(runId);
  if (plan && toolCallId === plan.ids.brief && result && typeof result === "object") plan.result = result as Record<string, unknown>;
}

/** 卡片显示出来时（deliver 看到这张卡片的结果）发 fast_answer：首张卡片的时间与回答下面的下一步（「准备暂停」） */
export function noteTodayOutput(workspaceId: string, runId: string, ev: { type: string; data: Record<string, unknown> }): void {
  try {
    const plan = plans.get(runId);
    if (!plan || plan.cardShownAt || ev.type !== "message_saved" || ev.data.role !== "toolResult") return;
    const d = ev.data.data as { toolName?: string; toolCallId?: string; isError?: boolean; details?: { kind?: string } } | undefined;
    if (d?.toolName !== "show_card" || d.isError || d.toolCallId !== plan.ids.card || d.details?.kind !== "card") return;
    plan.cardShownAt = Date.now();
    if (!plan.nextSteps.length) return;
    const info: FastAnswerInfo = { v: 1, firstCardMs: Math.max(0, plan.cardShownAt - plan.startedAt), nextSteps: plan.nextSteps };
    emit({ workspaceId } as never, runId, FAST_ANSWER_EVENT, info);
  } catch (e) {
    warn("记「今天」卡片失败", e);
  }
}

onRunFinished(async (e) => {
  plans.delete(e.runId);
});

/** 隐藏提示（server/engine/intent-hints.ts）：系统先做了什么、接着怎么写。这时不再给别的问数提示（场景、口径），以免先问 */
export function todayHint(plan: TodayPlan): string {
  // i18n-ignore：给模型看的提示
  const common =
    "回答的规矩：数字照 today_brief 的结果写，不重算、不换写法，和首页说法一致（sentence 是首页上的原句）；结果里没有的数不要编；missing 里列的数据这次没取全，不能拿来下结论，最多在末尾用一句话说明哪项没取到；不要拿今天到现在的数和昨天全天比（当天归因还没回传完），要比就和前 7 天同一时段比，或者不比；不要提「本体」「检测」「today_brief」这些词。";
  if (plan.intent === "overview")
    // i18n-ignore：给模型看的提示
    return `用户问的是今天有什么要注意的。系统已经先替你调了 today_brief（下面紧跟着的那次调用和结果是系统按这句话做的），这就是首页「今天」上同一份结果。直接用两三句话回答：先按重要性说 items 里的一两件（照 sentence 说），再说下一步可以做什么；items 为空就说今天取到的数据里没有需要注意的变化。用户要深入某一条时再调别的工具。不要为了这句话再去从头取数。${common}`;
  if (plan.intent === "look" && plan.kind === "goal")
    // i18n-ignore：给模型看的提示
    return `用户从首页「今天」点了一个目标的「看看」。系统已经先替你调了 today_brief（下面紧跟着的那次调用和结果是系统按这句话做的），这一条的 sentence 与 data（actual 现在的值、target 目标、status、daysLeft 还剩几天、projected 按现在节奏期末的值）就是首页上同一份进度。直接用一两句话回答：先照 sentence 说进度（数字照抄，和首页一致），再用一句话说还剩几天、按现在的节奏期末大概多少；不要再调 compute_metric 重算同样的数，也不要为这句话去查背景；用户追问原因、要拆开看时再调别的工具。${common}`;
  if (plan.intent === "look")
    // i18n-ignore：给模型看的提示
    return `用户从首页「今天」点了「看看」。系统已经先替你调了 today_brief（拿到这一条的对象名单与这次的数），并用 show_card 把名单表格展示给用户了。接着只用一两句话说结论（几个、哪几个最值得先看，数字照结果写），不要逐条复述表格，不要再出同样的表，也不要再调 compute_metric 重算同样的数；回答下面已经有「准备暂停」的按钮，用户要暂停时直接对这些对象编号调用暂停动作（用 objects 一次调），不要问编号。${common}`;
  // i18n-ignore：给模型看的提示
  return `用户从首页「今天」点了「准备暂停」。系统已经先替你调了 today_brief（拿到这一条的对象编号），并对这些编号调用了暂停动作（objects 一次调，确认卡上已经列出要暂停的、跳过了已经暂停的）。用户确认以后：用一句话说清暂停成了几个、跳过 / 没成的几个和原因。用户拒绝时：一句话说明没有暂停，问要不要只暂停其中几个。不要让用户提供编号，不要再查一遍名单。${common}`;
}

// ---------------------------------------------------------------- 工具

/**
 * 这句话是不是「今天」的快路：中英日的固定问法（todayIntent），或首页「今天」按钮发的那句话（todayAskOf）。
 * 快路没命中时 today_brief 照样提供，只在首轮工具已经满了（KUMI_FIRST_ROUND_TOOLS）时让位（server/engine/tools.ts compileTools）
 */
export async function todayRelevant(tc: Pick<ToolContext, "ctx" | "userText">): Promise<boolean> {
  const text = String(tc.userText ?? "").trim();
  if (!text) return false;
  if (todayIntent(text)) return true;
  try {
    const { todayAskOf } = await import("../today/brief.ts");
    return !!(await todayAskOf(tc.ctx as never, text));
  } catch {
    return false;
  }
}

// i18n-ignore：给模型看的固定句子
const DECISIONS_NOTE = "decisions 是「等你处理」里同一份清单，你的回答下面会显示成能直接拍板的卡片：回答用一两句说有几件卡着、最急的是哪件和为什么（照 blocking 里的写法），不急的只说件数；不要逐条重列，不要替用户拍板。";

/** 「等你处理」给模型看的那份：卡着的逐条（标题、卡在哪、在花钱、推荐与理由），不急的只给件数；什么都没有时 null */
export async function decisionsBrief(ctx: ToolContext["ctx"], locale: Locale): Promise<{ blocking: { title: string; blocker: string; hot?: string; recommend?: string; reason?: string }[]; later: number; partial?: true } | null> {
  const { listDecisions } = await import("../decisions/service.ts");
  const { decisionText, blockingDecisions, laterDecisions } = await import("../../shared/decisions.ts");
  const desk = await listDecisions(ctx);
  if (!desk.items.length && !desk.gaps.length) return null;
  const say = (x: Parameters<typeof decisionText>[1]) => decisionText(locale, x);
  return {
    blocking: blockingDecisions(desk).map((x) => ({ title: say(x.title), blocker: say(x.blocker), ...(x.hot ? { hot: say(x.hot) } : {}), ...(x.recommendation ? { recommend: say(x.recommendation.text), reason: say(x.recommendation.reason) } : {}) })),
    later: laterDecisions(desk).length,
    ...(desk.gaps.length ? { partial: true as const } : {}),
  };
}

/** today_brief 是不是这次的「可让位」工具（快路没命中）：首轮工具满了时先撤它 */
export const TODAY_OPTIONAL = Symbol("today_optional");

const params = Type.Object({ key: Type.Optional(Type.String({ maxLength: 400, description: "只看「今天」的某一条（首页点进来时系统会给）；不给就是首页显示的那几条" })) });

/**
 * Kumi 自己的顶层对话里的 today_brief（只读、幂等）。一直提供（WP13，审计 #89）：问「今天有什么要注意」可以是任何语言（「¿Qué debo vigilar hoy?」），
 * 按原话认不全；工具一直在，模型按整句话自己决定用不用，答出来的和首页同一口径。系统先代答的快路（todayIntent 的中英日固定问法、首页按钮的那句话）照旧。
 * 例外：首轮工具数有上限（单一主助手设计：≤ 40），已经满了而快路又没命中时这一次不给（标 TODAY_OPTIONAL，compileTools 最后撤）
 */
export async function compileTodayTool(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext> | null> {
  if (!tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg) || tc.ontologyEval || !tc.ctx.userId || tc.ctx.apiKeyId || tc.ctx.role === "viewer") return null;
  if (process.env.KUMI_TODAY_ANSWER === "off") return null;
  const optional = !(await todayRelevant(tc));
  tc.labels.set(TODAY_TOOL, TODAY_TOOL_LABEL);
  tc.approvalPolicy.set(TODAY_TOOL, () => false);
  kit.markIdempotent(tc, TODAY_TOOL, true);
  kit.markReadOnly(tc, TODAY_TOOL, "local");
  const tool = {
    name: TODAY_TOOL,
    label: TODAY_TOOL_LABEL,
    description:
      "看首页「今天」已经算好的结果（和首页同一份：同样的句子、同一口径、同一数字）：最多 3 条值得注意的事（sentence 是首页上的原句），规则提醒的对象名单（对象编号 oid 与这次的数），这次没取到的数据（missing）。" +
      "用户问今天有什么要注意、今天怎么样，或者从首页「今天」点进来时先用它，不要从头重算；要暂停名单里的对象时直接用这里的 oid（动作的 objects 参数一次调），不要让用户提供编号。" +
      "用户问现在有什么要他决定、有什么在等他处理时也用它：decisions 是「等你处理」里同一份清单。",
    parameters: params,
    executionMode: "sequential",
    async execute(toolCallId: string, p: { key?: string }, _u: unknown, toolContext: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(toolContext, context);
      const rec = runOf(toolContext.runId);
      const locale: Locale = rec?.locale ?? "zh";
      const rt = toolContext.ontology;
      const metric = (name: string) => {
        const m = rt?.metrics.get(name) ?? (rt ? [...rt.metrics.values()].find((x) => x.name.endsWith(`.${name}`)) : undefined);
        return m ? { title: m.def.title, ...(m.def.format ? { format: m.def.format } : {}), ...(rt && metricTimeless(m.def, runtimeTimeLookup(rt)) ? { timeless: true } : {}) } : null;
      };
      const { todayBrief } = await import("../today/brief.ts");
      const { metricTimeless, runtimeTimeLookup } = await import("../../shared/ontology/metric-time.ts");
      const brief = await todayBrief(toolContext.ctx, { ...(p.key ? { key: p.key } : {}), locale, metric, ...(rec?.timeZone ? { timeZone: rec.timeZone } : {}), ...(context?.abortSignal ? { signal: context.abortSignal } : {}) });
      // 看某一条（首页点进来的）：那套本体的动作要能用（目录模式下按需激活）
      if (p.key && brief.items.length && rt) {
        const ids = [...new Set([String((brief.items[0].data as { ontologyId?: string }).ontologyId ?? ""), ...(rt.core ? [rt.core.id] : [])].filter(Boolean))];
        const { activateOntologyActions } = await import("../ontology/kumi-scope.ts");
        await activateOntologyActions(toolContext, context, ids).catch((e) => warn("激活本体动作失败", e));
      }
      // 「等你处理」（server/decisions/）：同一份清单，按会话语言写好；回答下面界面画成能直接拍板的卡片
      const decisions = p.key ? null : await decisionsBrief(toolContext.ctx, locale).catch((e) => (warn("等你处理没取到", e), null));
      const out = {
        ...brief,
        ...(decisions ? { decisions } : {}),
        // i18n-ignore：给模型看的工具结果
        note: brief.notFound ? "这一条已经处理过或更新了，首页上已经没有它：如实告诉用户，问要不要看今天现在的情况。" : "这是首页「今天」上同一份结果；照 sentence 说、数字照抄，不重算。" + (decisions ? DECISIONS_NOTE : ""),
      };
      noteTodayResult(toolContext.runId, toolCallId, out);
      const r = kit.textResult(out);
      return decisions ? ({ ...r, details: { kind: "decisions", v: 1 } } as unknown as typeof r) : r;
    },
  } as unknown as KumiTool<ToolContext>;
  // 让位前再问：有卡着的事（「等你处理」）时不让位——问「现在有什么要我决定」要用它（按数据判断，不按问法猜；只在首轮真的满了时才查，server/engine/tools.ts）
  if (optional) (tool as unknown as Record<symbol, unknown>)[TODAY_OPTIONAL] = () => import("../decisions/service.ts").then((m) => m.hasBlockingDecisions(tc.ctx)).catch(() => false);
  return tool;
}
