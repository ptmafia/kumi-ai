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
