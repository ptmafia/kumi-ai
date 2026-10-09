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
