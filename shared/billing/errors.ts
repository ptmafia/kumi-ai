// 402 错误码（计划 §A.6）：服务端 fail(402, "<中文>", params, { code, details })，前端统一交给 useUpgradePrompt()。
import type { Entitlements, PlanId } from "./types.ts";

export const BILLING_ERROR_CODES = ["plan_required", "credits_exhausted", "seat_required", "payment_overdue", "models_paused"] as const;
export type BillingErrorCode = (typeof BILLING_ERROR_CODES)[number];
/** fail(…, { code, details }) 的 details：哪个权益、上限、已用、建议的套餐 */
export type BillingErrorData = { code: BillingErrorCode; feature?: keyof Entitlements | "model_tier"; limit?: number; used?: number; plan?: PlanId };

export const isBillingErrorCode = (c: unknown): c is BillingErrorCode => typeof c === "string" && (BILLING_ERROR_CODES as readonly string[]).includes(c);
