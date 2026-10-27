/**
 * 「等你处理」里点「补上」开的会话（缺什么自己提，p2 打磨 2）：页头下一条系统横幅写来源——
 * 「来自「等你处理」的建议补上：补上 Meta 广告 数据 · Nathan 10/27 同意」+「打开「等你处理」」（撤回、看结果都在那里）。
 * 替代原来 Kumi 代发的第一句「（来自「等你处理」的建议补上）帮我接入…」；模型从第一轮的隐藏提示里知道来源（server/suggestions/fill.ts fillHintFor）。
 * 样子与「由自动规则建立」那一行（AutomationLine）一致。
 */
import { Inbox } from "lucide-react";
import { Button } from "@/components/ui/button";
import { go } from "@/app/useRoute";
import { formatDay } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { FillOrigin } from "../../../shared/suggestions";

/** 横幅的文字（纯函数，可测） */
export function fillOriginText(o: FillOrigin, now = Date.now()): string {
  const head = t("suggestions::来自「等你处理」的建议补上：{title}", { title: t(o.title.m, o.title.p) });
  return o.by ? t("suggestions::{head} · {by} {date} 同意", { head, by: o.by, date: formatDay(o.at, now) }) : head;
}

export function FillOriginLine({ origin }: { origin: FillOrigin }) {
  return (
    <div data-fill-origin className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-divider bg-surface-2 px-4 py-1.5 text-caption text-ink-2 md:px-8">
      <Inbox aria-hidden className="size-3.5 shrink-0 text-ink-3" />
      <span data-user-content className="min-w-0 flex-1 break-words">
        {fillOriginText(origin)}
      </span>
      <Button variant="link" size="sm" onClick={() => go({ name: "decisions" })}>
        {t("suggestions::打开「等你处理」")}
      </Button>
    </div>
  );
}
