// 质量把关第 3、4 组：正文和事实对不上（确定性核对）。口径 / 度量的数、金额币种、指标卡、卡片对象与合计、高低说法、
// 正文数字的出处、计数、合计。都只认确定写出来的数和说法：对不上才重写，认不出就不判断（不会因为用户的语言被强制重写）。
// WP7 把这里的正则核对器换成内联引用（{{ref:…}}），只在骨架不覆盖的自由文本上保留。
import { computedOfRun, computedPool, countMismatchOfRun, currencyMismatch, measureMismatch, multiBasisMismatch, samplesOfRun, totalMismatchOfRun, type RunSample } from "../../../ontology/grounding.ts";
import { kpiDisplay, kpiTextMismatches, textCardMismatch, topNMismatch, totalMismatch } from "../../../../shared/cards/card-text.ts";
import { cardFactsOfRun } from "../../cards/card-facts.ts";
import { humanText } from "../../../../shared/human-text.ts";
import { ungroundedNumbers, type UngroundedNumber } from "../../../../shared/cards/text-grounding.ts";
import { labelHint } from "../../../../shared/cards/label-pairing.ts";
import { claimProblems } from "../../../../shared/cards/compare-facts.ts";
import { hasToolMarkup } from "../../../../shared/tool-markup.ts";
import { cardValueReminder, claimReminder, countReminder, currencyReminder, groundReminder, sampleReminder, TOOL_REMINDERS, totalReminder } from "../../../../shared/run-guard.ts";
import type { LoopGuardState } from "../../loop-guard.ts";
import type { QualityCheck } from "../types.ts";
import { NOTE_LANG } from "./lang.ts";

// ---------------------------------------------------------------- 取数之后的核对用的函数（loop-guard 原样导出给别处）

/** 正文写到指标卡上的某项、数值或写法和卡片不一样（UX 北极星 ②）：逐项「卡片上是…，正文写的是…」 */
export function kpiProblemsOfRun(runId: string, text: string, lang: "zh" | "en" | "ja"): { label: string; card: string; text: string }[] {
  const cards = cardFactsOfRun(runId);
  if (!cards.some((c) => c.kpis?.length)) return [];
  return kpiTextMismatches(humanText(text), cards).map((x) => ({ label: x.label, card: kpiDisplay(x.card, x.unit, lang), text: x.text }));
}

/** 写法明确的高低 / 持平说法和这次卡片的逐行对比对不上的几句 */
export function claimProblemsOfRun(runId: string, text: string): { claim: string; fact: string }[] {
  const pairs = cardFactsOfRun(runId).flatMap((c) => (c.pairs ? [c.pairs] : []));
  return pairs.length ? claimProblems(humanText(text), pairs) : [];
}

/** 正文和这次运行的卡片对不上（对象的数、缺数的行、合计、问几个给几个）：shared/cards/card-text.ts */
export function cardTextProblem(runId: string, text: string, question?: string): boolean {
  const cards = cardFactsOfRun(runId);
  if (!cards.length) return false;
  return !!(textCardMismatch(text, cards) || totalMismatch(text, cards, computedPool(runId)) || (question && topNMismatch(question, cards)));
}

/** 正文里明显没有出处的数（带每个数的详情；配错了标签的写明那一行该是多少）；这次没取过数时不判断 */
export function ungroundedItems(st: LoopGuardState, answer: string): UngroundedNumber[] {
  const n = st.numbers;
  // 没取过数（上下文里没有一个工具结果）：回答的数来自别处（用户贴的、前面说过的），不判断
  if (!n?.tools || !n.pool.length) return [];
  return ungroundedNumbers(humanText(answer), n.pool, n.heads, { rows: n.rows ?? [], free: n.free ?? [] });
}

/** 正文数字的重写最多两次：第二次只在重写稿里冒出了上次没提醒过的数时（重写时又算错了一个差额，真实复测 r7 q7） */
export function groundAllowed(st: LoopGuardState, raws: string[]): boolean {
  if (!raws.length) return false;
  if (!st.groundNudged) return true;
  return st.groundNudged === 1 && raws.some((r) => !st.groundRaws?.includes(r));
}

/** 正文数字的重写提醒：配错了标签的另写一句那一行该是多少 */
export function groundReminderOf(items: UngroundedNumber[]): string {
  return groundReminder(NOTE_LANG, items.map((x) => x.raw), items.flatMap((x) => (x.label ? [labelHint(x.label, NOTE_LANG)] : [])));
}

// ---------------------------------------------------------------- 检查

/** 多口径回答里有数字不是 compute_metric 算出的那个口径的数（门槛 B08）、度量名后面的数不是算出的分子 / 分母（门槛 H01-2） */
export const basisCheck: QualityCheck = {
  id: "basis",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => (x.rec.tc.ontology && (multiBasisMismatch(x.rec.tc.ontology, x.text, computedOfRun(x.rec.runId)) || measureMismatch(x.rec.tc.ontology, x.text, x.rec.runId)) ? { kind: "grounding", content: TOOL_REMINDERS.grounding[NOTE_LANG] } : null),
};

/** 金额写法和这次取到的数据币种对不上（账户是 USD，回答写 ¥；演示主线缺陷 6）：和 grounding 同一种重写提醒，正文写明数据的币种 */
export const currencyCheck: QualityCheck = {
  id: "currency",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => {
    const money = currencyMismatch(humanText(x.answer), x.rec.runId);
    return money ? { kind: "grounding", content: currencyReminder(NOTE_LANG, money) } : null;
  },
};

/** 指标卡上的某项在正文里写成了另一个数或另一种写法（卡片 0.98%、正文 0.0098）：与卡片核对同一种重写，提醒里逐项写明 */
export const cardValueCheck: QualityCheck = {
  id: "card_value",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => {
    const bad = kpiProblemsOfRun(x.rec.runId, x.answer, NOTE_LANG);
    return bad.length ? { kind: "cardText", content: cardValueReminder(NOTE_LANG, bad) } : null;
  },
};

/** 卡片对象的数、合计、问几个给几个：看这次回答的整段文字（结论常写在出卡片之前） */
export const cardTextCheck: QualityCheck = {
  id: "card_text",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => (cardTextProblem(x.rec.runId, x.answer, x.question) ? { kind: "cardText", content: TOOL_REMINDERS.cardText[NOTE_LANG] } : null),
};

/** 这次排名排除了没有转化的分组、回答里却一句没提：要补说明的那一次；说了或没有排除时 null */
export function silentSampleOfRun(runId: string, text: string): RunSample | null {
  const s = samplesOfRun(runId).find((x) => x.zeroNumerator > 0);
  if (!s) return null;
  const t = humanText(text);
  // 写了排除的个数，或写了「没有 / 零 / 0 + 转化 / 分子名」「没放进 / 排除 / 没比 / 单独列」这类说法，算说了
  // i18n-ignore：认「没放进比较」（不是快路：没命中会强制重写，中英日以外的回答必被重写——WP15 删掉，排除说明由服务端渲染）
  const said = new RegExp(`(没有|没|零|0 ?个?)\\s*(${s.numerator.replace(/（.*?）|\(.*?\)/g, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|转化|成交)|没放进|没算进|排除|没比|未比|不比|单独列|excluded|left out|no (conversions?|revenue)|除外|含めて|比べていない`, "i").test(t) || new RegExp(`(^|[^\\d])${s.zeroNumerator}\\s*(个|件|个活动|items?)`).test(t);
  return said ? null : s;
}

/** 排名只比了有意义的样本、回答却没说排除了什么（懂你：排除之后不能静默） */
export const sampleCheck: QualityCheck = {
  id: "sample",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => {
    const s = silentSampleOfRun(x.rec.runId, x.answer);
    return s ? { kind: "cardText", content: sampleReminder(NOTE_LANG, s) } : null;
  },
};

/** 写法明确的高低 / 持平说法和卡片的逐行对比对不上（「周三、周四、周五都低于上周」其实本周五更高；feat/trust-period-facts） */
export const claimsCheck: QualityCheck = {
  id: "claims",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => {
    const bad = claimProblemsOfRun(x.rec.runId, x.answer);
    return bad.length ? { kind: "cardText", content: claimReminder(NOTE_LANG, bad) } : null;
  },
};

/** 正文里的数在这次（含之前几轮）的工具结果里找不到出处，也不是简单换算得到的（自己加总明细、估算、沿用往期对话里的数） */
export const ungroundedCheck: QualityCheck = {
  id: "ungrounded",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => {
    const items = ungroundedItems(x.st, x.answer);
    const raws = items.map((i) => i.raw);
    if (!groundAllowed(x.st, raws)) return null;
    x.st.groundRaws = [...new Set([...(x.st.groundRaws ?? []), ...raws])];
    return { kind: "ungrounded", content: groundReminderOf(items), detail: { numbers: raws.length } };
  },
};

/**
 * 别的提醒已经用过（每次运行一次）之后：正文数字的出处还能单独再提醒一次——这是最后一道核对（真实复测 r5 q4b：卡片核对的提醒用掉之后，
 * 重写的回答里仍是自己加总的数）。调用标记还写在文字里时不查（那一轮要的是重发调用）。
 */
export const ungroundedRetryCheck: QualityCheck = {
  ...ungroundedCheck,
  id: "ungrounded_retry",
  run: (x) => (hasToolMarkup(x.text) ? null : ungroundedCheck.run(x)),
};

/** 「N 个…在 X 以上 / 以下」数错了（门槛 H01-2）：按结果数出的个数写进提醒，请模型照结果重写 */
export const countCheck: QualityCheck = {
  id: "count",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => {
    const counted = countMismatchOfRun(x.answer, x.rec.runId);
    return counted ? { kind: "count", content: countReminder(NOTE_LANG, counted) } : null;
  },
};

/** 合计 / 平均写错了（稳定性审查 I2：读了表却自己把行加起来、加错）：按这次读表的全表统计重写，与计数核对同一套 */
export const totalCheck: QualityCheck = {
  id: "total",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => {
    const totals = totalMismatchOfRun(x.answer, x.rec.runId);
    return totals ? { kind: "total", content: totalReminder(NOTE_LANG, totals) } : null;
  },
};
