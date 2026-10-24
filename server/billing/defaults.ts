// 默认币种与默认套餐（计划 §0.2 第 7、8 条；设计 6.1、9.8）。读环境变量只在这里。
import type { Locale } from "../../shared/i18n/index.ts";
import type { Currency, DefaultPlanSetting } from "../../shared/billing/types.ts";

/** 默认币种：日文界面用日元，其余用美元 */
export function defaultCurrency(locale: Locale): Currency {
  return locale === "ja" ? "JPY" : "USD";
}

/**
 * 新建工作空间的默认套餐（KUMI_BILLING_DEFAULT_PLAN=trial|free|internal）。未设置（或认不出）时：生产环境 trial，其他 internal——
 * 测试与本地开发不受计费影响，计费自己的测试显式设置。
 */
export function defaultPlanSetting(): DefaultPlanSetting {
  const v = process.env.KUMI_BILLING_DEFAULT_PLAN;
  if (v === "trial" || v === "free" || v === "internal") return v;
  return process.env.NODE_ENV === "production" ? "trial" : "internal";
}
