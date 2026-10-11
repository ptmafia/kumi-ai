import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { t } from "@/lib/i18n";
import { billingApi, type SeatPreview } from "./api";
import { seatCopy } from "./billingCopy";
import { emitBillingChanged } from "./billingEvents";

/**
 * 席位确认框（设计 6.4；计划 B7）：成员页改角色 / 邀请编辑者遇到 402 seat_required（能自助加席位，previewable）时由升级处理弹出。
 * 外观就是通用的 ConfirmDialog：先取按比例的金额（GET /billing/seats/preview），写清「本期按剩余天数收 ¥X，之后每月 ¥Y」；
 * 确认后 POST /billing/seats，再重试原来的操作（retry）。金额取不到时确认按钮禁用并写原因。
 */
export function SeatDialog({
  seats,
  current,
  onClose,
  retry,
  title,
  lead,
  doneMessage,
}: {
  seats: number;
  current: number;
  onClose: () => void;
  retry?: () => Promise<void>;
  /** 成员页改角色时直接弹（不经 402）：标题写这次要做的事（「把「周敏」改为编辑者，并增加 1 个席位？」） */
  title?: string;
  /** 写在金额前面的一句（改角色后对方能做什么） */
  lead?: string;
  /** 成功后的提示（不传按「刚才的操作已完成」） */
  doneMessage?: string;
}) {
  const [preview, setPreview] = useState<SeatPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    billingApi
      .seatPreview(seats)
      .then((p) => live && setPreview(p))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [seats]);
  const copy = preview ? seatCopy(preview, current) : null;
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={title ?? copy?.title ?? t("增加 {n} 个编辑者席位？", { n: Math.max(1, seats - current) })}
      description={[lead, copy?.description ?? (error ? "" : t("正在计算金额…"))].filter(Boolean).join(" ")}
      blockedReason={error}
      confirmDisabled={!preview}
      confirmLabel={t("确认并付款")}
      tone="primary"
      errorPrefix={t("增加席位失败：")}
      onConfirm={async () => {
        await billingApi.setSeats(seats);
        emitBillingChanged();
        if (retry) {
          try {
            await retry();
          } catch (e) {
            toast.error(t("席位已增加，但刚才的操作没有完成：{message}", { message: (e as Error).message }));
            return;
          }
        }
        toast.success(doneMessage ?? (retry ? t("已增加编辑者席位，刚才的操作已完成") : t("已增加编辑者席位，请再操作一次")));
      }}
    />
  );
}
