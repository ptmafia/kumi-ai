// 统一的「需要升级」处理（设计 5.4、计划 §0.2 第 14 条、B7）。全站只有这一个处理：
// - 所有者：弹同一个升级对话框（UpgradeDialog）——积分用完停在「购买积分」，其余停在套餐；付款逾期直接去「套餐与账单」；
//   席位用完且能自助加席位（seat_required + previewable）弹席位确认框（SeatDialog），确认后重试原来的操作；
//   Kumi 模型被暂停（风控）升级也解决不了，只提示原因（请联系我们）。
// - 其他角色：一句原因 +「已通知工作空间所有者」（服务端在 402 时已给所有者发通知，24 小时同一原因一次）。
// 调用方写法：catch 里先交给 prompt(e, { retry })，返回 true 就不再自己提示。没交给它的写操作 402 由 src/api.ts 兜底
// （同一个错误对象没被认领时在下一个宏任务里交给外壳），所以不在各功能页单独放「升级」按钮。
import { useCallback } from "react";
import { toast } from "sonner";
import { isBillingErrorCode, type BillingErrorCode, type BillingErrorData } from "../../../shared/billing/errors.ts";

export type UpgradeRequest = {
  code: BillingErrorCode;
  message: string;
  details: Omit<BillingErrorData, "code">;
  /** 席位加好之后重试原来的操作（改角色、邀请编辑者） */
  retry?: () => Promise<void>;
  /** 调用方认领了（不会自己再提示原因）；false = api.ts 兜底来的，调用方多半已经提示过原因 */
  claimed: boolean;
};

/** 接口错误是不是计费的 402（apiClient 的 ApiError 带 status、code 与 details） */
export function billingErrorOf(e: unknown): { code: BillingErrorCode; message: string; details: Omit<BillingErrorData, "code"> } | null {
  const err = e as { status?: unknown; code?: unknown; message?: unknown; details?: unknown } | null;
  if (!err || err.status !== 402 || !isBillingErrorCode(err.code)) return null;
  const details = err.details && typeof err.details === "object" ? (err.details as Omit<BillingErrorData, "code">) : {};
  return { code: err.code, message: typeof err.message === "string" ? err.message : "", details };
}

let listener: ((r: UpgradeRequest) => void) | null = null;
/** 已被调用方认领的错误对象（写成别名：设计检查只许 PreviewFrame / FileAsset 用 object 标签，泛型写法会被误认） */
type Claimed = object;
const claimed = new WeakSet<Claimed>();

/** 外壳（UpgradeHost）登记处理函数；返回取消登记 */
export function setUpgradeListener(fn: (r: UpgradeRequest) => void): () => void {
  listener = fn;
  return () => {
    if (listener === fn) listener = null;
  };
}

/** 交给统一处理：是计费 402 返回 true（调用方不要再提示），否则 false */
export function promptUpgrade(e: unknown, o: { retry?: () => Promise<void> } = {}): boolean {
  const b = billingErrorOf(e);
  if (!b) return false;
  if (e && typeof e === "object") claimed.add(e);
  if (listener) listener({ ...b, ...(o.retry ? { retry: o.retry } : {}), claimed: true });
  else toast.error(b.message);
  return true;
}

/** 调用方自己就地说明了这次 402（例如会话页积分用完的提示条）：认领下来，src/api.ts 的兜底不再弹升级对话框 */
export function markBillingHandled(e: unknown): void {
  if (e && typeof e === "object") claimed.add(e);
}

/** src/api.ts 的兜底：写操作的计费 402 没被调用方认领时（下一个宏任务里检查），交给外壳 */
export function promptUnclaimed(e: unknown): void {
  if (!billingErrorOf(e) || !e || typeof e !== "object") return;
  setTimeout(() => {
    const b = billingErrorOf(e);
    if (!b || claimed.has(e)) return;
    claimed.add(e);
    listener?.({ ...b, claimed: false });
  }, 0);
}

export function useUpgradePrompt(): (e: unknown, o?: { retry?: () => Promise<void> }) => boolean {
  return useCallback((e: unknown, o?: { retry?: () => Promise<void> }) => promptUpgrade(e, o), []);
}
