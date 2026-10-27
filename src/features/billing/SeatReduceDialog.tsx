import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import type { SubscriptionView } from "../../../shared/billing/types";
import { billingApi } from "./api";
import { formatBillingDate, seatReduce, seatReduceFacts } from "./billingCopy";
import { emitBillingChanged } from "./billingEvents";
import { Facts } from "./Facts";

/**
 * 减少确认框的正文（B2）：步进器「下个周期起的席位数」、最少多少（为什么）、四问。纯展示（测试直接渲染）。
 * 步进器是两个按钮夹着一个数：到边界时按钮 aria-disabled（不用 disabled：键盘按到边界时焦点留在按钮上）；数字变化读屏会读（aria-live）。
 */
export function SeatReduceBody({ sub, n, setN, onManageMembers }: { sub: SubscriptionView; n: number; setN: (n: number) => void; onManageMembers: () => void }) {
  const s = seatReduce(sub);
  const min = s.kind === "can" ? s.min : n;
  const max = s.kind === "can" ? s.max : n;
  const f = seatReduceFacts(sub, n);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span id="seat-reduce-label" className="text-ui font-medium text-ink">
            {t("下个周期起的席位数")}
          </span>
          <div role="group" aria-labelledby="seat-reduce-label" className="flex items-center gap-1.5">
            <Button type="button" variant="secondary" size="icon-sm" aria-label={t("减少一个")} aria-disabled={n <= min} className="aria-disabled:pointer-events-none aria-disabled:opacity-40" onClick={() => n > min && setN(n - 1)}>
              <Minus />
            </Button>
            <output aria-live="polite" data-seat-reduce-value className="min-w-[2.5rem] text-center font-serif text-title-sm font-semibold text-ink tabular-nums">
              {n}
            </output>
            <Button type="button" variant="secondary" size="icon-sm" aria-label={t("增加一个")} aria-disabled={n >= max} className="aria-disabled:pointer-events-none aria-disabled:opacity-40" onClick={() => n < max && setN(n + 1)}>
              <Plus />
            </Button>
          </div>
          <span className="text-caption text-ink-3">{t("现在 {n} 个席位", { n: sub.seats })}</span>
        </div>
        <p className="m-0 text-caption text-ink-3" data-seat-reduce-min>
          {f.min}{" "}
          {sub.editors > (s.kind === "can" ? s.included : 0) && (
            <button type="button" className="relative hit-area rounded-xs text-ink-2 underline underline-offset-2 outline-none focus-visible:shadow-focus" onClick={onManageMembers}>
              {t("管理成员")}
            </button>
          )}
        </p>
      </div>
      <Facts rows={f.rows} />
    </div>
  );
}

/** 「减少席位」确认框（B2）：确认后 POST /billing/seats/reduce，下个周期生效；成功后刷新「套餐与账单」 */
export function SeatReduceDialog({ sub, onClose, onManageMembers }: { sub: SubscriptionView; onClose: () => void; onManageMembers: () => void }) {
  const s = seatReduce(sub);
  const [n, setN] = useState(s.kind === "can" ? s.min : sub.seats - 1);
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={t("减少编辑者席位")}
      description={<SeatReduceBody sub={sub} n={n} setN={setN} onManageMembers={onManageMembers} />}
      confirmLabel={t("减少席位")}
      tone="primary"
      errorPrefix={t("减少席位失败：")}
      successMessage={t("已安排：{date} 起减到 {n} 个席位", { date: sub.periodEnd ? formatBillingDate(sub.periodEnd) : "—", n })}
      onConfirm={async () => {
        await billingApi.reduceSeats(n);
        emitBillingChanged();
      }}
    />
  );
}
