// 统一的「需要升级」处理（设计 5.4、计划 §0.2 第 14 条）。B0 是桩：只把 402 的原因用错误提示显示出来；
// B7 换成「所有者弹升级对话框 / 其他角色提示已通知所有者」。调用方写法不变：catch 里先交给它，返回 true 就不再自己提示。
import { useCallback } from "react";
import { toast } from "sonner";
import { isBillingErrorCode, type BillingErrorCode } from "../../../shared/billing/errors.ts";

/** 接口错误是不是计费的 402（apiClient 的 ApiError 带 status 与 code） */
export function billingErrorOf(e: unknown): { code: BillingErrorCode; message: string } | null {
  const err = e as { status?: unknown; code?: unknown; message?: unknown } | null;
  if (!err || err.status !== 402 || !isBillingErrorCode(err.code)) return null;
  return { code: err.code, message: typeof err.message === "string" ? err.message : "" };
}

export function useUpgradePrompt(): (e: unknown) => boolean {
  return useCallback((e: unknown) => {
    const b = billingErrorOf(e);
    if (!b) return false;
    toast.error(b.message);
    return true;
  }, []);
}
