// Stripe 渠道的选择（B5）：没配 STRIPE_SECRET_KEY 用打桩，配了 test / live 密钥用真实现（live 的启动条件见 ../stripe-config.ts）。
import { assertStripeConfig, stripeMode, stripeSecretKey } from "../stripe-config.ts";
import type { StripeChannel } from "./types.ts";
import { fakeStripeChannel } from "./stripe-fake.ts";
import { realStripeChannel } from "./stripe.ts";

export function stripeChannel(): StripeChannel {
  const mode = stripeMode();
  if (mode === "fake") return fakeStripeChannel;
  assertStripeConfig();
  return realStripeChannel(stripeSecretKey(), mode);
}
