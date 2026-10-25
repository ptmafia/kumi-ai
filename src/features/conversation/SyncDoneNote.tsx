import { DatabaseZap } from "lucide-react";
import { joinList, t } from "@/lib/i18n";
import type { SyncDoneInfo } from "../../../shared/sync-done";

/**
 * 回填完以后 Kumi 在原对话里接着回答（S 按需同步）：那条消息是以提问人的身份发给模型的说明，界面上不画成用户气泡，
 * 画成居中的一行系统提示——「订单、每日广告花费已同步完 · Kumi 按完整数据接着回答」。给模型的原话不显示。
 */
export function SyncDoneNote({ info }: { info: SyncDoneInfo }) {
  return (
    <div role="note" data-sync-done className="flex justify-center">
      <span className="inline-flex max-w-full flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 rounded-full border border-border-soft bg-surface px-3 py-1 text-caption text-ink-3">
        <DatabaseZap aria-hidden className="size-3.5 shrink-0" />
        <span className="break-words">{t("{types}已同步完 · Kumi 按完整数据接着回答", { types: joinList(info.types) })}</span>
      </span>
    </div>
  );
}
