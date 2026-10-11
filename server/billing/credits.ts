// 积分池（计划 §A.7；B3）：用到时结转（ensurePeriod）、乐观锁扣减、开始前检查、发放 / 扣回。B0 只有桩：canStart 放行。
// 函数参数里的 milli 是毫积分；credits 是积分（grantCredits / clawbackCredits 的入参，与界面一致）。
import type { BalanceView, GrantKind, ModelTier, PlanId } from "../../shared/billing/types.ts";
import type { CreditBalanceRow } from "../db/entities.ts";
import type { Context } from "../store.ts";
import { notImplemented } from "./stub.ts";

export type BalanceRow = CreditBalanceRow;

/** 读余额；周期过了就结转（月积分清零重发、加购到期作废），条件更新，多实例安全 */
export async function ensurePeriod(_workspaceId: string, _now?: number): Promise<BalanceRow> {
  return notImplemented("ensurePeriod", "B3");
}

/** 在 meterModelUsage 的事务里扣毫积分：套餐包含 → 加购（先到期先扣）→ 透支；out = 透支用光 */
export async function deduct(_workspaceId: string, _milli: number, _o: { usageEventId: string; now?: number }): Promise<{ balanceAfter: number; out: boolean }> {
  return notImplemented("deduct", "B3");
}

/** 开始前检查（Kumi 模型 / 平台托管沙箱 / 档位）；不允许时 fail(402, …)。桩：放行 */
export async function canStart(_ctx: Context, _o: { managed: boolean; tier?: ModelTier; sandbox?: boolean }): Promise<void> {}

export async function grantCredits(_workspaceId: string, _g: { kind: GrantKind; credits: number; expiresAt: number | null; reason?: string; by?: string; invoiceId?: string }): Promise<void> {
  return notImplemented("grantCredits", "B3");
}

export async function clawbackCredits(_workspaceId: string, _credits: number, _o: { reason: string; by: string }): Promise<void> {
  return notImplemented("clawbackCredits", "B3");
}

export async function balanceView(_workspaceId: string): Promise<BalanceView> {
  return notImplemented("balanceView", "B3");
}

/** 升级补差额：按新套餐本周期剩余比例发 */
export async function applyPlanChangeCredits(_workspaceId: string, _from: PlanId, _to: PlanId, _now: number): Promise<void> {
  return notImplemented("applyPlanChangeCredits", "B3");
}
