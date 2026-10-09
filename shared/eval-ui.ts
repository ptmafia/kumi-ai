// 交互界面的评估（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §7）：评估集用例的 expectedUi、
// 从一次运行里认出实际出了哪些界面、两个确定性指标（ui_choice、card_grounding）、写明假设的预置标准。
// 服务端（打分、质量统计、报告）与前端（用例编辑、结果展示）共用。
import { CARD_TYPES } from "./cards/types.ts";
import { msg } from "./i18n/index.ts";

/** 期望界面的取值：card:<type>（应当出这种卡片）、ask_user（应当提问）、preview（应当触发带预览的写操作）、none（不该出卡片也不该提问） */
export const EXPECTED_UI_VALUES: readonly string[] = ["none", "ask_user", "preview", ...CARD_TYPES.map((t) => `card:${t}`)];
export const EXPECTED_UI_MAX = EXPECTED_UI_VALUES.length;

/** expectedUi 不合法时的原因（中文源文案，服务端 fail / 前端 t 翻译）；合法返回 null */
export function expectedUiError(list: string[]): string | null {
  if (list.some((v) => !EXPECTED_UI_VALUES.includes(v))) return msg("期望界面只能是 card:<卡片类型>、ask_user、preview 或 none");
  if (list.includes("none") && list.length > 1) return msg("「不出卡片也不提问」不能和其他期望界面一起选");
  return null;
}

/** 一次运行实际出的界面：signals 是去重的 card:<type> / ask_user / preview；cards 是展示成功的卡片数，verified / degraded 是带数字的卡片核对结果 */
export type UiObserved = { signals: string[]; cards: number; verified: number; degraded: number };

type MessageLike = { role: string; data?: any };

/**
 * 从一次运行的消息里认出卡片与提问：show_card 只算展示成功的（工具结果带 details.card），类型取核对后的卡片；
 * ask_user 只要调用了就算（评估运行里是记录模式，立即返回「没人回答」）。preview：这次运行有带预览的确认（actions.preview）。
 */
export function observeUi(messages: MessageLike[], o: { preview: boolean }): UiObserved {
  const signals = new Set<string>();
  let cards = 0;
  let verified = 0;
  let degraded = 0;
  for (const m of messages) {
    if (m.role !== "toolResult") continue;
    const d = m.data ?? {};
    if (d.toolName === "show_card" && !d.isError && d.details?.kind === "card" && typeof d.details.card?.type === "string") {
      cards++;
      signals.add(`card:${d.details.card.type}`);
      const status = d.details.verification?.status;
      if (status === "verified") verified++;
      else if (status === "degraded") degraded++;
    }
    if (d.toolName === "ask_user") signals.add("ask_user");
  }
  if (o.preview) signals.add("preview");
  return { signals: [...signals], cards, verified, degraded };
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
export function factsReason(key: string, facts: { expected?: string[]; actual?: string[]; precision?: number; recall?: number; verified?: number; checked?: number }, tr: Tr): string {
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
