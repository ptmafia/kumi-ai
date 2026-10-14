import { useCallback, useState } from "react";
import { Clock, CornerDownLeft, ListEnd, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { QueuedItem, QueuedKind } from "./types";
import { t } from "@/lib/i18n";
import { splitUserContent } from "../../../shared/references";

/** 排队项的一行字：剥掉附件块，附件写成文件名（走查 11 S7：运行中插话可以带附件） */
export function queueText(text: string): string {
  const { text: body, files } = splitUserContent(text);
  const names = files.map((f) => f.name).join("、");
  if (!names) return body;
  return body.trim() ? t("{text} · 附件：{files}", { text: body.trim(), files: names }) : t("附件：{files}", { files: names });
}

const KIND: Record<QueuedKind, { label: string; Icon: typeof Clock }> = {
  steer: { label: t("插话"), Icon: CornerDownLeft },
  followUp: { label: t("排队"), Icon: ListEnd },
  nextRun: { label: t("下一轮"), Icon: Clock },
};

/**
 * 输入框上方的排队列表：运行中已入队、还没被读到的插话，每项可取消（spec Phase 2）。
 * waitingOnYou：运行正停在等你确认 / 回答上（恢复批 V2）——排队的消息要等你处理完才会被读到，在列表上方说一句。
 * 点叉号当场进入「正在取消」（按钮禁用 + 转圈），有结果后这一项由上层从列表去掉；失败时按钮恢复，可以再点。
 */
export function QueuePanel({ items, onCancel, waitingOnYou = false }: { items: QueuedItem[]; onCancel: (entryId: string) => void | Promise<void>; waitingOnYou?: boolean }) {
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const cancel = useCallback(
    async (entryId: string) => {
      setPending((p) => new Set(p).add(entryId));
      try {
        await onCancel(entryId);
      } finally {
        setPending((p) => {
          const next = new Set(p);
          next.delete(entryId);
          return next;
        });
      }
    },
    [onCancel],
  );
  // 插话 / 排队成功不再弹提示（会盖住窄屏上正在进行的内容）：这里一直挂着读屏的播报区，新的一条出现时播报
  return (
    <div aria-live="polite" aria-relevant="additions" data-queue-panel>
      <QueueList items={items} pending={pending} onCancel={cancel} waitingOnYou={waitingOnYou} />
    </div>
  );
}

/** 排队列表的展示：pending 里的项正在取消 */
export function QueueList({ items, pending, onCancel, waitingOnYou = false }: { items: QueuedItem[]; pending: ReadonlySet<string>; onCancel: (entryId: string) => void | Promise<void>; waitingOnYou?: boolean }) {
  if (!items.length) return null;
  return (
    <ul className="mb-2 flex flex-col gap-1" aria-label={t("排队中的插话")}>
      {waitingOnYou && <li className="px-1 text-caption text-ink-3">{t("等你处理完上面的确认，再接着处理排队的消息")}</li>}
      {items.map((q) => {
        const k = KIND[q.kind] ?? KIND.followUp;
        const busy = pending.has(q.entryId);
        return (
          <li key={q.entryId} aria-busy={busy || undefined} className={`flex items-center gap-2 rounded-md bg-surface-2 px-3 py-1.5 text-caption text-ink-2 transition-opacity duration-fast motion-reduce:transition-none ${busy ? "opacity-60" : ""}`}>
            <k.Icon className="size-3.5 shrink-0 text-ink-3" />
            <span className="shrink-0 rounded-xs bg-surface px-1.5 py-0.5 text-micro text-ink-3">{k.label}</span>
            <span className="min-w-0 flex-1 truncate">{queueText(q.text)}</span>
            <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={busy ? t("正在取消") : t("取消排队")} title={busy ? t("正在取消") : t("取消这条插话")} onClick={() => void onCancel(q.entryId)}>
              {busy ? <Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> : <X className="size-3.5" />}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
