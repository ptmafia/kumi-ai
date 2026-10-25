import { useEffect, useState } from "react";
import { DatabaseZap } from "lucide-react";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import type { SyncView } from "../../../shared/ontology/sync";
import { loadSyncs } from "./api";
import { syncFollowText } from "./syncModel";

const POLL_MS = 5000;

/**
 * 对话里的回填状态条（S 按需同步）：这一轮确认过同步、还在回填时挂在回答下面——「订单回填中 · 已回填 80 / 366 天 · 预计还要约 1 分钟 · 查看」，
 * 每隔几秒重读；都回填完就不显示（完整答案会在对话里接着出来）。「查看」打开本体页的同步抽屉。
 */
export function SyncFollowLine({ types }: { types: string[] }) {
  const [views, setViews] = useState<SyncView[] | null>(null);
  const key = types.join(",");
  const text = views ? syncFollowText(views, types) : null;
  const done = !!views && !text;
  useEffect(() => {
    if (done) return;
    let stop = false;
    const load = () =>
      loadSyncs().then(
        (d) => !stop && setViews(d.syncs),
        () => {},
      );
    void load();
    const id = setInterval(() => void load(), POLL_MS);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [key, done]);
  if (!text) return null;
  return (
    <div role="status" data-sync-follow className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border-soft bg-surface px-3 py-2 text-caption text-ink-2">
      <DatabaseZap aria-hidden className="size-3.5 shrink-0 text-ink-3" />
      <span className="min-w-0 flex-1 break-words">{text}</span>
      <button type="button" className="relative hit-area shrink-0 rounded-xs text-accent-ink underline-offset-2 outline-none hover:underline focus-visible:shadow-focus" onClick={() => go({ name: "ontologyCore", open: "sync" })} data-sync-follow-open>
        {t("查看")}
      </button>
    </div>
  );
}
