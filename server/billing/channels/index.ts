// Stripe 渠道的选择（B5）：没配 STRIPE_SECRET_KEY 用打桩，配了 test / live 密钥用真实现（live 的启动条件见 ../stripe-config.ts）。
import { assertStripeConfig, fakeBillingAllowed, stripeMode, stripeSecretKey } from "../stripe-config.ts";
import { fail } from "../../store.ts";
import type { StripeChannel } from "./types.ts";
import { fakeStripeChannel } from "./stripe-fake.ts";
import { realStripeChannel } from "./stripe.ts";

export function stripeChannel(): StripeChannel {
  const mode = stripeMode();
  if (mode === "fake") {
    // 生产环境没配 Stripe：不开放打桩付款（不然谁都能在模拟付款页给自己开套餐、加积分）
    if (!fakeBillingAllowed()) fail(503, "线上付款还没有开通，请联系平台管理员");
    return fakeStripeChannel;
  }
  assertStripeConfig();
  return realStripeChannel(stripeSecretKey(), mode);
}
