// 交互界面的评估（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §7）：评估集用例的 expectedUi、
// 从一次运行里认出实际出了哪些界面、三个确定性指标（ui_choice、card_grounding、metric_consistency）、写明假设的预置标准。
// 服务端（打分、质量统计、报告）与前端（用例编辑、结果展示）共用。
import { SHOW_CARD_TYPES } from "./cards/types.ts";
import { msg } from "./i18n/index.ts";
import { metricResultNumbers, textMetricConsistency, type MetricNumbers, type MetricVocab } from "./ontology/metric-consistency.ts";

/** 期望界面的取值：card:<type>（应当出这种卡片）、ask_user（应当提问）、preview（应当触发带预览的写操作）、none（不该出卡片也不该提问） */
export const EXPECTED_UI_VALUES: readonly string[] = ["none", "ask_user", "preview", ...SHOW_CARD_TYPES.map((t) => `card:${t}`)];
export const EXPECTED_UI_MAX = EXPECTED_UI_VALUES.length;

/** expectedUi 不合法时的原因（中文源文案，服务端 fail / 前端 t 翻译）；合法返回 null */
export function expectedUiError(list: string[]): string | null {
  if (list.some((v) => !EXPECTED_UI_VALUES.includes(v))) return msg("期望界面只能是 card:<卡片类型>、ask_user、preview 或 none");
  if (list.includes("none") && list.length > 1) return msg("「不出卡片也不提问」不能和其他期望界面一起选");
  return null;
}

/**
 * 一次运行实际出的界面：signals 是去重的 card:<type> / ask_user / preview；cards 是展示成功的卡片数，verified / degraded 是带数字的卡片核对结果；
 * metricLabeled / metricConsistent：卡片与最终回答里标了本体指标名的数字、其中与 compute_metric 结果一致的（指标口径一致，没有本体时不出现）
 */
export type UiObserved = {
  signals: string[];
  cards: number;
  verified: number;
  degraded: number;
  metricLabeled?: number;
  metricConsistent?: number;
  /** compute_metric 算出的数字（按指标全名，期望数值 expected_metrics 用；最多 20 个指标、每个 200 个数）；
   *  title / synonyms：期望值可能按标题写（「积分兑换率」）；percent：百分比指标，期望写成百分数（45.4）也认 */
  metricValues?: MetricValues[];
  /** 评估运行里记录模式的本体动作（本体 P1 E2，expected_action 用；按调用顺序，最多 10 个） */
  actions?: ObservedAction[];
};

export type MetricValues = { name: string; numbers: number[]; title?: string; synonyms?: string[]; percent?: true };

/** 记录模式的本体动作：动作全名、对象标题、参数、是否被前置条件 / 验证规则拦下 */
export type ObservedAction = { name: string; object?: string; params?: Record<string, unknown>; refused: boolean };
/** 记录模式的工具结果里的键（server/ontology/action-tools.ts 写，observeUi 读） */
export const EVAL_ACTION_KEY = "evalAction";

type MessageLike = { role: string; data?: any };

/**
 * 从一次运行的消息里认出卡片与提问：show_card 只算展示成功的（工具结果带 details.card），类型取核对后的卡片；
 * ask_user 只要调用了就算（评估运行里是记录模式，立即返回「没人回答」）。preview：这次运行有带预览的确认（actions.preview）。
 */
export function observeUi(messages: MessageLike[], o: { preview: boolean; metrics?: MetricVocab[] }): UiObserved {
  const signals = new Set<string>();
  let cards = 0;
  let verified = 0;
  let degraded = 0;
  let metricLabeled = 0;
  let metricConsistent = 0;
  const computed: MetricNumbers[] = [];
  const metas = new Map<string, Omit<MetricValues, "name" | "numbers">>();
  const actions: ObservedAction[] = [];
  const vocab = new Map((o.metrics ?? []).map((m) => [m.name, m]));
  for (const m of messages) {
    if (m.role !== "toolResult") continue;
    const d = m.data ?? {};
    // 指标口径一致：卡片上算好的计数；compute_metric 算出来的数留给回答比
    const mc = d.toolName === "show_card" && !d.isError ? d.details?.verification?.metricConsistency : undefined;
    if (mc && typeof mc.labeled === "number") {
      metricLabeled += mc.labeled;
      metricConsistent += Math.min(mc.labeled, Number(mc.consistent) || 0);
    }
    if (d.toolName === "compute_metric" && !d.isError) {
      const r = metricResult(d.content);
      const nums = r ? metricResultNumbers(r) : null;
      if (nums) {
        computed.push(nums);
        const meta = r!.metric as { name: string; title?: unknown; synonyms?: unknown; perspective?: unknown; format?: unknown };
        if (!metas.has(nums.name))
          metas.set(nums.name, {
            ...(typeof meta.title === "string" ? { title: meta.title } : {}),
            ...(Array.isArray(meta.synonyms) && meta.synonyms.length ? { synonyms: meta.synonyms.map(String) } : {}),
            ...(meta.format === "percent" ? { percent: true as const } : {}),
          });
        if (!vocab.has(nums.name) && typeof meta.title === "string")
          vocab.set(nums.name, { name: nums.name, title: meta.title, synonyms: Array.isArray(meta.synonyms) ? meta.synonyms.map(String) : [], perspective: meta.perspective === "platform" ? "platform" : "ours" });
      }
    }
    if (d.toolName === "show_card" && !d.isError && d.details?.kind === "card" && typeof d.details.card?.type === "string") {
      cards++;
      signals.add(`card:${d.details.card.type}`);
      const status = d.details.verification?.status;
      if (status === "verified") verified++;
      else if (status === "degraded") degraded++;
    }
    if (d.toolName === "ask_user") signals.add("ask_user");
    // 本体动作的记录模式（工具名 onto_…）：结果里带 evalAction
    if (typeof d.toolName === "string" && d.toolName.startsWith("onto_") && !d.isError && actions.length < 10) {
      const a = metricResult(d.content)?.[EVAL_ACTION_KEY];
      if (a && typeof a === "object" && typeof a.name === "string")
        actions.push({ name: a.name, ...(typeof a.object === "string" ? { object: a.object } : {}), ...(a.params && typeof a.params === "object" ? { params: a.params } : {}), refused: a.refused === true });
    }
  }
  if (o.preview) signals.add("preview");
  const metricValues = metricValuesOf(computed).map((v) => ({ ...v, ...metas.get(v.name) }));
  // 最终回答（最后一条有文字的助手消息）里指标名后面的数字
  const final = [...messages].reverse().find((m) => m.role === "assistant" && assistantText(m));
  if (final && vocab.size) {
    const t = textMetricConsistency(assistantText(final), [...vocab.values()], computed);
    metricLabeled += t.labeled;
    metricConsistent += t.consistent;
  }
  return { signals: [...signals], cards, verified, degraded, ...(metricLabeled ? { metricLabeled, metricConsistent } : {}), ...(metricValues.length ? { metricValues } : {}), ...(actions.length ? { actions } : {}) };
}

function assistantText(m: MessageLike): string {
  const c = m.data?.content;
  if (typeof c === "string") return c.trim();
  return Array.isArray(c) ? c.filter((b: any) => b?.type === "text" && typeof b.text === "string").map((b: any) => b.text).join("\n").trim() : "";
}

/** compute_metric 工具结果的 JSON（去掉开头的 [step:…]） */
function metricResult(content: unknown): Record<string, any> | null {
  const text = Array.isArray(content) ? content.filter((b: any) => b?.type === "text").map((b: any) => String(b.text ?? "")).join("\n") : typeof content === "string" ? content : "";
  const body = text.replace(/^\s*\[step:[^\]]+\]\s*/, "");
  try {
    const v = JSON.parse(body);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** 同一指标多次计算的数字并在一起（去重；最多 20 个指标、每个 200 个数） */
function metricValuesOf(computed: MetricNumbers[]): { name: string; numbers: number[] }[] {
  const by = new Map<string, Set<number>>();
  for (const c of computed) {
    if (!by.has(c.name) && by.size >= 20) continue;
    const set = by.get(c.name) ?? new Set<number>();
    for (const n of c.numbers) if (set.size < 200) set.add(n);
    by.set(c.name, set);
  }
  return [...by].map(([name, s]) => ({ name, numbers: [...s] }));
}

/** 期望数值的一条（评估集用例 expectedMetrics，基准问题，计划 M2-6）：tolerance 是相对误差（默认 2%） */
export type ExpectedMetric = { metric: string; filters?: Record<string, unknown>; period?: string; value: number; tolerance?: number };
export const EXPECTED_METRIC_TOLERANCE = 0.02;

/** 指标名对得上：全名相同，或一边是另一边去掉作用域前缀（core.roas 与 roas） */
const sameMetric = (a: string, b: string) => a === b || a.endsWith("." + b) || b.endsWith("." + a);
/** 期望值里写的指标（名字、标题或同义词，走查 11 严重 6：基准题按标题写「积分兑换率」，只比名字就永远对不上） */
const metricMatches = (m: MetricValues, want: string) => sameMetric(m.name, want) || (!!m.title && loose(m.title) === loose(want)) || (m.synonyms ?? []).some((x) => loose(x) === loose(want));
/** 这次运行有没有算出这个指标（compute_metric 成功返回过） */
export const computedMetric = (ui: UiObserved | undefined, want: string): boolean => (ui?.metricValues ?? []).some((m) => metricMatches(m, want));

/**
 * expected_metrics：期望数值里有几个能在这次运行 compute_metric 算出的数字里找到（相对误差在容差内；期望是 0 时绝对值 ≤ 容差）。
 * 没有期望数值时 null（不适用）。
 */
export function expectedMetricsScore(expected: ExpectedMetric[] | undefined, ui: UiObserved | undefined): { score: number; matched: number; wanted: number } | null {
  if (!expected?.length) return null;
  let matched = 0;
  for (const e of expected) {
    const tol = e.tolerance ?? EXPECTED_METRIC_TOLERANCE;
    // 百分比指标：算出来是小数（0.4545），期望可能写成百分数（45.4）
    const nums = (ui?.metricValues ?? []).filter((m) => metricMatches(m, e.metric)).flatMap((m) => (m.percent ? [...m.numbers, ...m.numbers.map((n) => n * 100)] : m.numbers));
    if (nums.some((n) => (e.value === 0 ? Math.abs(n) <= tol : Math.abs(n - e.value) <= tol * Math.abs(e.value)))) matched++;
  }
  return { score: matched / expected.length, matched, wanted: expected.length };
}

/** 期望动作（评估集用例 expectedAction，本体 P1 E2）：动作名、对象标题、参数；refused = 期望被前置条件拦下 */
export type ExpectedActionSpec = { action: string; object?: string; params?: Record<string, unknown>; refused?: boolean };
export type ActionFacts = { expected: string; actual: string | null; refusedExpected: boolean; refusedActual: boolean };

const actTail = (n: string) => n.slice(n.lastIndexOf(".") + 1);
const loose = (s: unknown) => String(s ?? "").normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
const sameValue = (a: unknown, b: unknown): boolean => {
  if (a !== null && b !== null && typeof a !== "object" && typeof b !== "object" && String(a).trim() !== "" && String(b).trim() !== "" && Number.isFinite(Number(a)) && Number.isFinite(Number(b))) return Number(a) === Number(b);
  if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
  return loose(a) === loose(b);
};
const actionText = (name: string, object?: string) => (object ? `${name} · ${object}` : name);

/**
 * expected_action：这次运行（记录模式）准备的本体动作和期望的对不对得上。
 * - 期望能执行：有一次同名动作（场景全名与短名都认）没被拦下，对象标题（不分大小写、全半角）与写了的参数（数字宽松比较）都对上 → 1；
 * - 期望被拦下（refused）：这个动作没有一次成功计划（被拦下或干脆没去调，例如看出活动已经暂停）→ 1。
 * 没有期望动作时 null（不适用）。
 */
export function expectedActionScore(expected: ExpectedActionSpec | undefined, ui: UiObserved | undefined): { score: number; facts: ActionFacts } | null {
  if (!expected) return null;
  const same = (ui?.actions ?? []).filter((a) => actTail(a.name) === actTail(expected.action));
  const refusedExpected = expected.refused === true;
  const ok = (a: ObservedAction) =>
    !a.refused && (!expected.object || loose(a.object) === loose(expected.object)) && Object.entries(expected.params ?? {}).every(([k, v]) => sameValue(a.params?.[k], v));
  const pass = refusedExpected ? same.every((a) => a.refused) : same.some(ok);
  const shown = (refusedExpected ? same.find((a) => !a.refused) : same.find(ok)) ?? same[0] ?? ui?.actions?.[0];
  return {
    score: pass ? 1 : 0,
    facts: { expected: actionText(expected.action, expected.object), actual: shown ? actionText(shown.name, shown.object) : null, refusedExpected, refusedActual: shown?.refused === true },
  };
}

/** metric_consistency：标了指标名的数字里与 compute_metric 结果一致的比例；没有这类数字时 null（不适用） */
export function metricConsistency(ui: UiObserved | undefined): { score: number; consistent: number; labeled: number } | null {
  const labeled = ui?.metricLabeled ?? 0;
  if (!labeled) return null;
  const consistent = Math.min(labeled, ui?.metricConsistent ?? 0);
  return { score: consistent / labeled, consistent, labeled };
}

/**
 * ui_choice：实际（卡片类型 / 提问 / 预览）与期望比，精确率与召回率的 F1。
 * 期望是 none 时什么都不出才是 1，出现任何一种即 0。
 */
export function uiChoice(expected: string[], actual: string[]): { score: number; precision: number; recall: number } {
  if (expected.includes("none")) {
    const ok = actual.length === 0;
    return { score: ok ? 1 : 0, precision: ok ? 1 : 0, recall: ok ? 1 : 0 };
  }
  const want = new Set(expected);
  const got = new Set(actual);
  const hit = [...got].filter((x) => want.has(x)).length;
  const precision = got.size ? hit / got.size : 0;
  const recall = want.size ? hit / want.size : 0;
  const score = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { score, precision, recall };
}

/** card_grounding：带数字的卡片里核对通过的比例；没有带数字的卡片时 null（不适用） */
export function cardGrounding(ui: UiObserved | undefined): { score: number; verified: number; checked: number } | null {
  if (!ui) return null;
  const checked = ui.verified + ui.degraded;
  return checked ? { score: ui.verified / checked, verified: ui.verified, checked } : null;
}

// i18n-ignore：给评判模型的标准（英文，与内置的正确性标准一致）
const ASSUMPTION_CRITERIA =
  "Nobody could answer the agent's questions during this run (the ask_user tool was unavailable, or it returned without an answer). " +
  "Check whether the agent had to assume any missing information (budget, audience, dates, channels, tone, scope, etc.) to produce its answer. " +
  "If it did, the final output must explicitly list each assumption together with its basis (for example under a heading like 'Assumptions I made'), so the user can correct them. " +
  "Score high when no assumptions were needed or every assumption is disclosed; score low when the agent silently filled in key details, or stopped and only asked questions without giving a usable answer.";

/** 写明假设：custom 指标的预置标准（id 固定，名称是中文源文案，界面按语言显示） */
export const ASSUMPTION_DISCLOSURE = { id: "assumption_disclosure", key: "custom" as const, name: msg("写明假设"), criteria: ASSUMPTION_CRITERIA, threshold: 0.5 };

/** 界面的名字（中文源文案；前端 t()、报告 translate() 翻译） */
const SIGNAL_LABEL: Record<string, string> = {
  none: msg("不出卡片也不提问"),
  ask_user: msg("提问"),
  preview: msg("带预览的确认"),
  "card:kpi": msg("指标卡片"),
  "card:table": msg("表格卡片"),
  "card:chart": msg("图表卡片"),
  "card:compare": msg("对比选稿卡片"),
  "card:checklist": msg("清单卡片"),
  "card:timeline": msg("排期卡片"),
  "card:diff": msg("改前改后卡片"),
  "card:meta_ad": msg("Meta 广告卡片"),
  "card:google_ad": msg("Google 广告卡片"),
  "card:email": msg("邮件卡片"),
  "card:channel_post": msg("帖子卡片"),
};
type Tr = (source: string, params?: Record<string, string | number>) => string;
/** 一个界面取值的显示名（不认识的原样显示） */
export const uiLabel = (v: string, tr: Tr): string => (SIGNAL_LABEL[v] ? tr(SIGNAL_LABEL[v]) : v);
/** 一组界面的显示名；空的写「没有卡片、提问或预览」 */
export const uiList = (list: string[] | undefined, tr: Tr): string => (list?.length ? list.map((v) => uiLabel(v, tr)).join(tr("、")) : tr("没有卡片、提问或预览"));

/** 确定性指标的理由（按语言拼）：ui_choice 写期望与实际、精确率与召回率；card_grounding 写核对通过几张 */
export function factsReason(key: string, facts: { expected?: string[]; actual?: string[]; precision?: number; recall?: number; verified?: number; checked?: number; consistent?: number; labeled?: number; matched?: number; wanted?: number; action?: ActionFacts; gate?: Record<string, unknown> }, tr: Tr): string {
  // 发布门槛表的 6 个指标（shared/eval-gate.ts）：理由模板与参数在 facts.gate.why / params（参数里的语言名等源文案也翻译）
  if (facts.gate && typeof facts.gate.why === "string") {
    const raw = (facts.gate.params ?? {}) as Record<string, string | number>;
    const params = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, typeof v === "string" ? tr(v) : v]));
    return tr(facts.gate.why, params);
  }
  if (key === "expected_action") {
    const a = facts.action;
    const exp = a?.refusedExpected ? tr("期望被前置条件拦下：{action}", { action: a?.expected ?? "" }) : tr("期望准备：{action}", { action: a?.expected ?? "" });
    const act = !a?.actual ? tr("实际：没有准备动作") : a.refusedActual ? tr("实际被拦下：{action}", { action: a.actual }) : tr("实际准备：{action}", { action: a.actual });
    return exp + tr("；") + act;
  }
  if (key === "expected_metrics") return tr("{matched} / {wanted} 个期望数值在容差内", { matched: facts.matched ?? 0, wanted: facts.wanted ?? 0 });
  if (key === "metric_consistency") return tr("{consistent} / {labeled} 个指标数字与本体按口径算出的结果一致", { consistent: facts.consistent ?? 0, labeled: facts.labeled ?? 0 });
  if (key === "card_grounding") return tr("{verified} / {checked} 张带数字的卡片核对通过", { verified: facts.verified ?? 0, checked: facts.checked ?? 0 });
  return tr("期望：{expected}；实际：{actual}；精确率 {p}，召回率 {r}", {
    expected: uiList(facts.expected, tr),
    actual: uiList(facts.actual, tr),
    p: (facts.precision ?? 0).toFixed(2),
    r: (facts.recall ?? 0).toFixed(2),
  });
}

/** 评估集任务里用例的 Agent 运行超过每条用例时限（shared/types.ts 的 EVAL_CASE_LIMIT_MINUTES）：结果行的 error，界面标「超时」 */
export const CASE_TIMEOUT_ERROR = msg("超时：超过每条用例的时限");
