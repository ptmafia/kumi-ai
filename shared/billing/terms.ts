// 计费术语（计划 §D；设计 7.1）：三语译名在 shared/i18n/locales/{en,ja}/billing.ts，出处见计划 §D 与 docs/copy-style.md 术语表。
// 界面用 t(BILLING_TERMS.x)；不要另写同义的说法。界面不出现：毫积分、目录价、微美元、系数、webhook、渠道、internal。
// 套餐名在 plans.ts 的 PLAN_LABEL，模型档位在 models.ts 的 TIER_LABEL，设置分区名在 src/features/settings/nav.ts。
import { msg } from "../i18n/index.ts";

export const BILLING_TERMS = {
  plan: msg("套餐"),
  currentPlan: msg("当前套餐"),
  upgrade: msg("升级"),
  changePlan: msg("更改套餐"),
  cancelPlan: msg("取消订阅"),
  renewPlan: msg("恢复订阅"),
  nextPayment: msg("下次付款"),
  /** {n} = 剩余天数 */
  trialDaysLeft: msg("专业版试用 · 还剩 {n} 天"),
  editorSeats: msg("编辑者席位"),
  credits: msg("积分"),
  creditBalance: msg("积分余额"),
  included: msg("套餐包含"),
  purchased: msg("加购"),
  buyCredits: msg("购买积分"),
  paymentMethod: msg("付款方式"),
  invoices: msg("账单"),
  billingDetails: msg("开票信息"),
  bankTransfer: msg("对公转账"),
  paymentInstructions: msg("付款通知书"),
  awaitingPayment: msg("等待到账"),
  markAsPaid: msg("确认到账"),
  grantCredits: msg("发放积分"),
  revokeCredits: msg("扣回积分"),
  kumiModels: msg("Kumi 模型"),
  kumiModelsHint: msg("由 Kumi 提供，用积分计费，不用填 API Key"),
  ownKey: msg("自带 API Key"),
  sandboxMinutes: msg("执行服务（分钟）"),
  creditsOut: msg("本月积分已用完"),
} as const;
