// Stripe 的配置（计划 §0.2 第 9 条；B5）。不引用数据库与别的模块：server/config.ts 启动校验也用它。
//   STRIPE_SECRET_KEY 未设置   → 打桩（channels/stripe-fake.ts：Kumi 自己的假结账页 + 自签 webhook，走同一个 webhook 处理函数）；
//   sk_test_… / rk_test_…      → Stripe test mode（真实请求，不发生真实收款）；
//   sk_live_… / rk_live_…      → 只有 NODE_ENV=production 且 BILLING_LIVE=1 时接受，否则启动报错。
// 本期任何任务、走查都不配置 live 密钥。
import { randomBytes } from "node:crypto";

type Env = Record<string, string | undefined>;

/**
 * 打桩模式的 webhook 签名密钥（STRIPE_WEBHOOK_SECRET 没设时）：进程内随机值。打桩渠道在进程内自签（channels/stripe-fake.ts），
 * 不需要外部知道它；以前是公开常量 whsec_fake，任何人都能自签事件给任意工作空间加积分、开套餐（安全审计 2026-10-16）。
 */
const FAKE_WEBHOOK_SECRET = `whsec_fake_${randomBytes(32).toString("hex")}`;

/**
 * 能不能用打桩付款（模拟付款页 + 进程内自签 webhook）：生产环境（NODE_ENV=production）默认不能——没配 Stripe 时付款不开通，
 * webhook 接口与模拟付款页都 404；预发环境要演示时设 BILLING_FAKE_ALLOWED=1 显式打开。非生产（开发、测试、走查）照旧可用。
 */
export function fakeBillingAllowed(env: Env = process.env): boolean {
  return env.NODE_ENV !== "production" || env.BILLING_FAKE_ALLOWED === "1";
}

export const stripeSecretKey = (env: Env = process.env): string => (env.STRIPE_SECRET_KEY ?? "").trim();

export function stripeMode(env: Env = process.env): "fake" | "test" | "live" {
  const k = stripeSecretKey(env);
  if (!k) return "fake";
  return /^(sk|rk)_live_/.test(k) ? "live" : "test";
}

/** live 密钥只在生产且 BILLING_LIVE=1 时接受；认不出的密钥、真实模式没配 webhook 密钥都是错误（server/config.ts 启动时检查） */
export function stripeConfigErrors(env: Env = process.env): string[] {
  const k = stripeSecretKey(env);
  if (!k) return [];
  const errs: string[] = [];
  if (/^(sk|rk)_live_/.test(k)) {
    if (env.NODE_ENV !== "production" || env.BILLING_LIVE !== "1")
      errs.push("STRIPE_SECRET_KEY 是 live 密钥：只有生产环境（NODE_ENV=production）且 BILLING_LIVE=1 时才接受；开发与测试请用 sk_test_ 开头的密钥，或不设置（使用打桩）");
  } else if (!/^(sk|rk)_test_/.test(k)) errs.push("STRIPE_SECRET_KEY 要以 sk_test_ 或 sk_live_ 开头");
  if (!(env.STRIPE_WEBHOOK_SECRET ?? "").trim()) errs.push("配置了 STRIPE_SECRET_KEY 时必须同时配置 STRIPE_WEBHOOK_SECRET（Stripe 后台 webhook 端点的签名密钥）");
  return errs;
}

export function assertStripeConfig(env: Env = process.env): void {
  const errs = stripeConfigErrors(env);
  if (errs.length) throw new Error(errs.join("；"));
}

export function webhookSecret(env: Env = process.env): string {
  return (env.STRIPE_WEBHOOK_SECRET ?? "").trim() || (stripeMode(env) === "fake" ? FAKE_WEBHOOK_SECRET : "");
}
