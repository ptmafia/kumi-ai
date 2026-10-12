// 金额与积分的显示（计划 §C 第 3 条）：金额是最小货币单位整数（分 / 円 / cent），积分是毫积分整数。全站只走这里。
import type { Locale } from "../../../shared/i18n/index.ts";
import type { Currency } from "../../../shared/billing/types.ts";
import { displayCredits } from "../../../shared/billing/credits.ts";

const TAG: Record<Locale, string> = { zh: "zh-CN", en: "en-US", ja: "ja-JP" };
/** 每种货币 1 元 = 多少最小单位 */
const MINOR: Record<Currency, number> = { CNY: 100, JPY: 1, USD: 100 };
/** 界面语言自己的货币用窄符号（¥ / ￥ / $）；别的货币写代码（「CNY 799」「JPY 24,800」）：人民币和日元都是 ¥，日文界面里的「￥799」会被当成日元（B11 通读） */
const HOME: Record<Locale, Currency> = { zh: "CNY", ja: "JPY", en: "USD" };

/** 299900 CNY → ¥2,999；19950 CNY → ¥199.50；79800 JPY → ￥79,800（日文）；15900 USD → $159。整数金额不带小数 */
export function formatMoney(amount: number, currency: Currency, locale: Locale): string {
  const minor = MINOR[currency];
  const whole = amount % minor === 0;
  return new Intl.NumberFormat(TAG[locale], {
    style: "currency",
    currency,
    currencyDisplay: currency === HOME[locale] || currency === "USD" ? "narrowSymbol" : "code",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(amount / minor);
}

/**
 * 「用量」页的积分：不取整，按实际（100 以下保留一位小数，以上四舍五入），已用、还剩、各行与合计才对得上
 * （B11 通读：各行向上取整后「已用 3 · 还剩 1,998 · 合计 4」三个数对不上）
 */
export function formatUsageCredits(milli: number, locale: Locale): string {
  const n = milli / 1000;
  return new Intl.NumberFormat(TAG[locale], { maximumFractionDigits: Math.abs(n) < 100 ? 1 : 0 }).format(Math.abs(n) < 100 ? Math.round(n * 10) / 10 : Math.round(n));
}

/** 毫积分 → 「40,000」：向上取整到 1 积分，带千分位 */
export function formatCredits(milli: number, locale: Locale): string {
  return new Intl.NumberFormat(TAG[locale], { maximumFractionDigits: 0 }).format(displayCredits(milli));
}
