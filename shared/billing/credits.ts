// 积分折算的纯函数（计划 §A、B0；设计 2.2）。一律整数：成本是微美元，积分是毫积分。
import { CREDIT_MARKUP, CREDIT_MILLI, MICROS_PER_CREDIT, OVERDRAFT_MIN_MILLI, OVERDRAFT_RATIO } from "./types.ts";

/**
 * 成本（微美元）→ 毫积分，向上取整：积分 = 成本 × 1.3 ÷ 5000 微美元。
 * 先放大成整数再除（1.3 = 13 / 10），避免 0.1 + 0.2 式的浮点误差把恰好整除的值抬高 1。负数按 0。
 */
export function creditsMilliFromCost(costMicros: number): number {
  const c = Math.max(0, Math.round(costMicros));
  const num = c * Math.round(CREDIT_MARKUP * 10) * CREDIT_MILLI; // × 13 × 1000
  const den = MICROS_PER_CREDIT * 10;
  return Math.ceil(num / den);
}

/** 毫积分 → 界面显示的积分（向上取整；透支时是负数，向零取整） */
export function displayCredits(milli: number): number {
  return Math.ceil(milli / CREDIT_MILLI) || 0;
}

/** 本周期最多能透支多少毫积分：每月积分的 10%，至少 200 积分；不限（null）或没有每月积分时为 0 */
export function overdraftLimitMilli(monthlyCredits: number | null): number {
  if (monthlyCredits == null || monthlyCredits <= 0) return 0;
  return Math.max(Math.ceil(monthlyCredits * CREDIT_MILLI * OVERDRAFT_RATIO), OVERDRAFT_MIN_MILLI);
}

/**
 * 合计 tokens（走查 12 N14：全站一个口径）= 没命中缓存的输入 + 缓存命中 + 缓存写入 + 输出，等于 pi-ai 每条回复的 usage.totalTokens。
 * Anthropic 的 input_tokens 不含缓存，长会话里绝大部分输入是缓存命中：只加 input + output 会把 28.7k 写成几十。
 * 用于 runs（会话页页头）、「用量」表的行；缺的列按 0（pg / mysql 的数值可能是字符串）。
 */
export function totalTokens(u: { inputTokens?: number | string | null; cacheReadTokens?: number | string | null; cacheWriteTokens?: number | string | null; outputTokens?: number | string | null }): number {
  return (Number(u.inputTokens) || 0) + (Number(u.cacheReadTokens) || 0) + (Number(u.cacheWriteTokens) || 0) + (Number(u.outputTokens) || 0);
}
