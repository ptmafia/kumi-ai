// 计费的时钟（B5）：订阅、账单、webhook、billingTick 都读这里，测试注入时钟模拟到期 / 逾期（不用真的等 14 天）。
let clock: () => number = () => Date.now();

export const billingNow = (): number => clock();

/** 测试用：注入时钟；不传恢复真实时钟 */
export function _setBillingClock(fn: (() => number) | undefined): void {
  clock = fn ?? (() => Date.now());
}
