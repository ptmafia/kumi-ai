import { useEffect, useState } from "react";
import { toast } from "sonner";
import { go } from "@/app/useRoute";
import { onAppEvent } from "@/lib/appEvents";
import { t } from "@/lib/i18n";
import type { PlanId } from "../../../shared/billing/types";
import { emitBillingChanged } from "./billingEvents";
import { SeatDialog } from "./SeatDialog";
import { UpgradeDialog, type UpgradeTab } from "./UpgradeDialog";
import { promptUnclaimed, setUpgradeListener, type UpgradeRequest } from "./useUpgradePrompt";

/** 外壳要做什么（纯函数，组件测试直接调）：按角色与 402 的原因分流 */
export type UpgradeOutcome =
  | { kind: "dialog"; tab: UpgradeTab; reason: string; suggested?: PlanId }
  | { kind: "seats"; seats: number; current: number; retry?: () => Promise<void> }
  | { kind: "billing_page"; toast: string | null }
  | { kind: "toast"; message: string; description?: string; info?: true }
  | { kind: "none" };
export function upgradeOutcome(r: UpgradeRequest, owner: boolean): UpgradeOutcome {
  if (!owner) {
    // 服务端已给所有者发了通知；调用方没认领时它多半已经提示过原因，这里只补一句
    return r.claimed ? { kind: "toast", message: r.message, description: t("已通知工作空间所有者") } : { kind: "toast", message: t("已通知工作空间所有者"), info: true };
  }
  switch (r.code) {
    case "payment_overdue":
      return { kind: "billing_page", toast: r.claimed ? r.message : null };
    case "models_paused":
      // 风控暂停：升级解决不了，只说原因（请联系我们恢复）
      return r.claimed ? { kind: "toast", message: r.message } : { kind: "none" };
    case "seat_required": {
      const limit = Number(r.details.limit) || 0;
      if (r.details.previewable) return { kind: "seats", seats: limit + 1, current: limit, ...(r.retry ? { retry: r.retry } : {}) };
      return r.claimed ? { kind: "toast", message: r.message } : { kind: "none" };
    }
    case "credits_exhausted":
      return { kind: "dialog", tab: "credits", reason: r.message };
    default:
      return { kind: "dialog", tab: "plans", reason: r.message, ...(r.details.plan ? { suggested: r.details.plan } : {}) };
  }
}

/**
 * 升级处理的外壳（挂在 App 里一次）：接 useUpgradePrompt 交来的、以及 src/api.ts 兜底来的计费 402，
 * 所有者弹升级对话框 / 席位确认框 / 去「套餐与账单」，其他角色提示「已通知工作空间所有者」。
 */
export function UpgradeHost({ owner }: { owner: boolean }) {
  const [dialog, setDialog] = useState<Extract<UpgradeOutcome, { kind: "dialog" }> | null>(null);
  const [seats, setSeats] = useState<Extract<UpgradeOutcome, { kind: "seats" }> | null>(null);
  useEffect(
    () =>
      setUpgradeListener((r) => {
        const o = upgradeOutcome(r, owner);
        if (o.kind === "dialog") setDialog(o);
        else if (o.kind === "seats") setSeats(o);
        else if (o.kind === "billing_page") {
          if (o.toast) toast.error(o.toast);
          go({ name: "settings", tab: "billing" });
        } else if (o.kind === "toast") {
          if (o.info) toast.info(o.message, { id: "billing-notified" });
          else toast.error(o.message, o.description ? { description: o.description } : {});
        }
      }),
    [owner],
  );
  useEffect(() => onAppEvent("billingRequired", promptUnclaimed), []);
  return (
    <>
      <UpgradeDialog
        open={!!dialog}
        onClose={() => setDialog(null)}
        initialTab={dialog?.tab ?? "plans"}
        reason={dialog?.reason}
        suggested={dialog?.suggested}
        onChanged={emitBillingChanged}
      />
      {seats && <SeatDialog seats={seats.seats} current={seats.current} retry={seats.retry} onClose={() => setSeats(null)} />}
    </>
  );
}
