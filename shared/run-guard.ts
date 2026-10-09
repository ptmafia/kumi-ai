// 运行保护（server/engine/loop-guard.ts）里前后端共用的约定。

/** 工具结果 details 里的复用标记：{ kumiReused: { step: N } } = 这次调用与第 N 步完全相同，直接复用了那次的结果 */
export const REUSED_DETAILS_KEY = "kumiReused";

/** details 里的复用标记 → 复用的是第几步；不是复用的返回 undefined */
export function reusedStepOf(details: unknown): number | undefined {
  const r = (details as Record<string, unknown> | null | undefined)?.[REUSED_DETAILS_KEY] as { step?: unknown } | undefined;
  return r && typeof r.step === "number" ? r.step : undefined;
}

// i18n-ignore：收尾轮里被拦下的工具调用的结果（给模型看；界面据此把这一步显示成「未完成」而不是「失败」）
export const FINAL_BLOCK_TEXT = {
  zh: "已达到运行上限，工具不再执行。请根据已有结果写出总结，不要再调用工具。",
  en: "The run limit has been reached and tools are no longer executed. Write a summary from the results you have; do not call tools.",
  ja: "実行の上限に達したため、ツールはもう実行されません。今ある結果でまとめを書き、ツールは呼ばないでください。",
} as const;

export const isFinalBlockText = (text: string | undefined): boolean => !!text && Object.values(FINAL_BLOCK_TEXT).some((s) => text.includes(s));

// 停止文案（runs.error，前端 serverText 翻译）：达到最大轮数 / 运行时间上限；收尾轮里仍在重复调用
export const MAX_TURNS_REASON = "已达到最大轮数";
export const TIME_LIMIT_REASON = "已达到运行时间上限";
export const LOOP_STOP_REASON = "Agent 一直在重复同样的调用，已停止";

// 运行级提示（run_notice 的原文，简体中文落库，前端 serverText 翻译）
export const NOTICE_REMIND = "已提醒收尾：Agent 在重复同样的调用";
export const NOTICE_FINAL_LOOP = "已要求收尾：Agent 仍在重复调用，最后一轮不再提供工具";
export const NOTICE_FINAL_TURNS = "已达到最大轮数，最后一轮请 Agent 写出总结";
export const NOTICE_FINAL_TIME = "已达到运行时间上限，最后一轮请 Agent 写出总结";

/** runs.guard → 这次运行该有的提示（按发生顺序）；重新打开会话时据此补上（运行中的提示是事件流里来的） */
export function guardNotices(guard: { reminded?: boolean; wrapUp?: string } | null | undefined): string[] {
  if (!guard) return [];
  const out: string[] = [];
  if (guard.reminded) out.push(NOTICE_REMIND);
  if (guard.wrapUp === "loop") out.push(NOTICE_FINAL_LOOP);
  else if (guard.wrapUp === "max_turns") out.push(NOTICE_FINAL_TURNS);
  else if (guard.wrapUp === "timeout") out.push(NOTICE_FINAL_TIME);
  return out;
}

/** 达到上限后收尾轮给出了总结：署名后写「已达到上限 · 已给出总结 · 用时 N」 */
export const limitedSummary = (g: { wrapUp?: string; summarized?: boolean } | null | undefined): boolean =>
  !!g?.summarized && (g.wrapUp === "max_turns" || g.wrapUp === "timeout");

// i18n-ignore：给模型看的提醒。写成「（提醒：……）」的形式，与回复语言提醒同一种外形（测试与走查的假模型统一剥掉）
type Texts = Record<"zh" | "en" | "ja", string>;
export const LOOP_REMINDERS: { remind: Texts; finalLimit: Texts; finalLoop: Texts } = {
  remind: {
    zh: "（提醒：你在重复同样的调用。现在根据已有结果直接给出最终回答；如果缺信息，说明缺什么。）",
    en: "(Reminder: you are repeating the same calls. Give your final answer now from the results you already have; if information is missing, say what is missing.)",
    ja: "（リマインダー：同じ呼び出しを繰り返しています。今ある結果をもとに最終回答をしてください。情報が足りない場合は、何が足りないかを書いてください。）",
  },
  finalLimit: {
    zh: "（提醒：已达到运行上限：请根据目前已有的结果写出总结和下一步建议，不要再调用工具。）",
    en: "(Reminder: the run limit has been reached. Write a summary of the results so far and suggest next steps. Do not call any more tools.)",
    ja: "（リマインダー：実行の上限に達しました。ここまでの結果をもとにまとめと次の一手を書いてください。ツールはもう呼ばないでください。）",
  },
  finalLoop: {
    zh: "（提醒：你仍在重复同样的调用，这一轮不再提供工具。根据已有结果直接给出最终回答；如果缺信息，说明缺什么。）",
    en: "(Reminder: you are still repeating the same calls, so no tools are available in this turn. Give your final answer from the results you already have; if information is missing, say what is missing.)",
    ja: "（リマインダー：まだ同じ呼び出しを繰り返しているため、このターンではツールを使えません。今ある結果をもとに最終回答をしてください。情報が足りない場合は、何が足りないかを書いてください。）",
  },
};
