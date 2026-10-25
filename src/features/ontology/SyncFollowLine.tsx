import { useEffect, useRef, useState } from "react";
import { AlertTriangle, DatabaseZap } from "lucide-react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { SyncView } from "../../../shared/ontology/sync";
import { loadSyncs } from "./api";
import { SyncDrawer } from "./SyncDrawer";
import { followAnnouncement, syncFollowText } from "./syncModel";

const POLL_MS = 5000;

/**
 * 对话里的回填状态条（S 按需同步）：这一轮确认过同步、还在回填时挂在回答下面——「订单回填中 · 已回填 80 / 366 天 · 预计还要约 1 分钟 · 查看」，
 * 每隔几秒重读。出错 / 暂停时提醒色写原因（不无声消失，复评 C1）；都回填完就不显示（完整答案会在对话里接着出来）。
 * 「查看」就在对话上打开同步抽屉，不离开这个对话（复评 I3）。看得见的文字不进读屏播报，读屏只在开始、出错、完成时说一句（复评 I7）。
 */
export function SyncFollowLine({ types, group }: { types: string[]; group?: string }) {
  const [views, setViews] = useState<SyncView[] | null>(null);
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState("");
  const phase = useRef<string | null>(null);
  const key = types.join(",");
  const state = views ? syncFollowText(views, { types, group }) : null;
  // 这一轮的问题在等接着回答过（回填完时读屏说「Kumi 会接着回答」，否则说「可以接着问了」）
  const asked = useRef(false);
  if (group && views?.some((v) => types.includes(v.type) && v.pending?.includes(group))) asked.current = true;
  const done = !!views && !state;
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
  const titles = (views ?? []).filter((v) => types.includes(v.type)).map((v) => v.title);
  // 阶段变了才播（开始回填 → 出错 / 暂停 → 回填完）
  const now = views ? (state?.phase ?? "done") : null;
  useEffect(() => {
    if (!now || now === phase.current) return;
    if (phase.current !== null || now !== "done") setSaid(followAnnouncement(state, titles.length ? titles : types, asked.current));
    phase.current = now;
  }, [now]);
  return (
    <>
      <span className="sr-only" role="status" aria-live="polite">
        {said}
      </span>
      {state && (
        <div data-sync-follow={state.phase} className={cn("flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1 rounded-md border px-3 py-2 text-caption", state.tone === "warn" ? "border-warn-border bg-warn-surface text-warn-fg" : "border-border-soft bg-surface text-ink-2")}>
          {state.tone === "warn" ? <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : <DatabaseZap aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-3" />}
          <span className="min-w-0 flex-1 break-words">{state.text}</span>
          <button type="button" className="relative hit-area shrink-0 rounded-xs text-accent-ink underline-offset-2 outline-none hover:underline focus-visible:shadow-focus" onClick={() => setOpen(true)} data-sync-follow-open>
            {state.phase === "filling" ? t("查看") : t("去处理")}
          </button>
        </div>
      )}
      {open && <SyncDrawer ontologyName={t("公共本体")} onClose={() => setOpen(false)} />}
    </>
  );
}
