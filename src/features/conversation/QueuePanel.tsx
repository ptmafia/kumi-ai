import { Clock, CornerDownLeft, ListEnd, X } from "lucide-react";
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
 * 输入框上方的排队列表：运行中已入队、还没被 Agent 读到的插话，每项可取消（spec Phase 2）。
 * waitingOnYou：运行正停在等你确认 / 回答上（恢复批 V2）——排队的消息要等你处理完才会被读到，在列表上方说一句。
 */
export function QueuePanel({ items, onCancel, waitingOnYou = false }: { items: QueuedItem[]; onCancel: (entryId: string) => void | Promise<void>; waitingOnYou?: boolean }) {
  if (!items.length) return null;
  return (
    <ul className="mb-2 flex flex-col gap-1" aria-label={t("排队中的插话")}>
      {waitingOnYou && <li className="px-1 text-caption text-ink-3">{t("处理完上面的确认或提问后，才会读到排队的消息")}</li>}
      {items.map((q) => {
        const k = KIND[q.kind] ?? KIND.followUp;
        return (
          <li key={q.entryId} className="flex items-center gap-2 rounded-md bg-surface-2 px-3 py-1.5 text-caption text-ink-2">
            <k.Icon className="size-3.5 shrink-0 text-ink-3" />
            <span className="shrink-0 rounded-xs bg-surface px-1.5 py-0.5 text-micro text-ink-3">{k.label}</span>
            <span className="min-w-0 flex-1 truncate">{queueText(q.text)}</span>
            <Button variant="ghost" size="icon-sm" aria-label={t("取消排队")} title={t("取消这条插话")} onClick={() => void onCancel(q.entryId)}>
              <X className="size-3.5" />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
