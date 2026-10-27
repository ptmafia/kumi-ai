import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, CircleCheck, Inbox } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { go } from "@/app/useRoute";
import { nextPendingSession } from "@/app/sessions";
import type { Bootstrap } from "../../../shared/types";
import { useViewport } from "@/lib/useViewport";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { DECISION_KIND_LABEL, type DecisionDesk, type DecisionItem, type DecisionKind } from "../../../shared/decisions.ts";
import { DoneLine } from "./DecisionRow";
import { focusAfter, GapLines, Rows } from "./Lists";
import { badgeView, deskView, tx, waitedText } from "./model";
import { cancelPending, hiddenIds, receiptPending, refreshDecisions, shownDesk, useDecisions, type DecisionsState } from "./store";

/** 「Kumi 在替你盯」：空着也让人放心 */
function Watching({ w }: { w: DecisionDesk["watching"] }) {
  if (!w) return null;
  const parts = [w.rules ? t("decisions::自动规则 {n} 条", { n: w.rules }) : "", w.automations ? t("decisions::自动化 {n} 个", { n: w.automations }) : "", w.connections ? t("decisions::连接 {n} 个", { n: w.connections }) : ""].filter(Boolean);
  if (!parts.length) return null;
  return <p data-decisions-watching className="m-0 px-1 text-caption text-ink-3">{t("decisions::Kumi 在替你盯：{what}", { what: parts.join(" · ") })}</p>;
}

/**
 * 「等你处理」#/decisions（设计 docs/superpowers/specs/2026-10-26-d-design.md §3.1）：卡着事情在上（急的在前），有空再看在下（更轻，窄屏默认收起）；
 * 每件三层、主按钮是推荐的做法；平台操作 5 秒内能撤销（底部提示条、行内、⌘Z）；今天处理过的能撤回。
 */
export function DecisionsPage({ data }: { data: Bootstrap }) {
  const s = useDecisions(0);
  const narrow = useViewport() === "narrow";
  const root = useRef<HTMLDivElement>(null);
  const [showHandled, setShowHandled] = useState(false);
  const [laterOpen, setLaterOpen] = useState<boolean | null>(null);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const h = setTimeout(() => setSlow(true), 300);
    return () => clearTimeout(h);
  }, []);
  // ⌘Z / Ctrl+Z：撤销最近一次还在 5 秒里的（输入框里不拦）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.isContentEditable)) return;
      if (cancelPending()) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const hidden = hiddenIds(s);
  const shown = shownDesk(s);
  const v = shown ? deskView(shown, new Set()) : null;
  const badge = badgeView(s.desk, hidden);
  const visibleBlocking = v ? v.blocking.filter((x) => !hidden.has(x.id) || s.pending.some((p) => p.itemId === x.id) || !!s.done[x.id]) : [];
  const liveBlocking = v ? v.blocking.filter((x) => !hidden.has(x.id)).length : 0;
  const liveLater = v ? v.later.filter((x) => !hidden.has(x.id)).length : 0;
  const visibleLater = v ? v.later.filter((x) => !hidden.has(x.id) || !!s.done[x.id] || s.pending.some((p) => p.itemId === x.id)) : [];
  const anything = !!v && (visibleBlocking.length > 0 || v.blockingGaps.length > 0 || visibleLater.length > 0 || v.laterGaps.length > 0);
  const handled = s.desk?.handled ?? [];
  const onSettled = (id: string) => focusAfter(root.current, id);
  const isViewer = data.workspace.role === "viewer";
  const laterExpanded = laterOpen ?? !narrow;
  const waitingSession = nextPendingSession(data.activeSessions);

  const title = narrow && badge.text ? t("decisions::等你处理 {n}", { n: badge.text }) : t("decisions::等你处理");
  return (
    <div ref={root} data-decisions-page className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        width="standard"
        title={
          <span data-decisions-title tabIndex={-1} className="outline-none">
            {title}
          </span>
        }
        description={isViewer ? undefined : t("decisions::要你拍板的事都在这里。Kumi 写好了推荐和理由，你点一下就定。")}
        titleActions={
          handled.length ? (
            <Button size="sm" variant="ghost" aria-expanded={showHandled} aria-controls="decisions-handled" onClick={() => setShowHandled((x) => !x)}>
              {t("decisions::今天处理过 {n} 件", { n: handled.length })}
              {showHandled ? <ChevronDown /> : <ChevronRight />}
            </Button>
          ) : undefined
        }
      />
      {/* 底部多留白：倒计时的提示条不盖住最后一件 */}
      <div className="mx-4 mt-1 mb-24 flex flex-col gap-6 md:mx-8">
        <p aria-live="polite" className="sr-only">
          {s.announce}
        </p>

        {showHandled && handled.length > 0 && (
          <section id="decisions-handled" aria-label={t("decisions::今天处理过")} className="flex flex-col gap-2">
            <ul role="list" className="m-0 flex list-none flex-col gap-2 p-0">
              {handled.map((r) => (
                <li key={r.id}>
                  <DoneLine r={s.done[r.itemId]?.id === r.id ? s.done[r.itemId] : r} itemId={r.itemId} busy={!!s.busy[r.itemId]} pending={receiptPending(s, r.itemId)} failed={s.failed[r.itemId]} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {!s.desk && s.status !== "error" && slow && (
          <div aria-busy="true" aria-label={t("decisions::正在加载「等你处理」")} className="flex flex-col gap-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-24 rounded-lg motion-reduce:animate-none" />
            ))}
          </div>
        )}

        {!s.desk && s.status === "error" && (
          <div role="alert" data-decisions-error className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface px-4 py-4">
            <p className="m-0 text-ui font-medium text-ink">{t("decisions::「等你处理」暂时打不开")}</p>
            <p className="m-0 text-caption text-ink-3">{t("decisions::要你确认的操作都还在各自的会话里，过期前在那里处理也一样。")}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => void refreshDecisions()}>
                {t("重试")}
              </Button>
              {waitingSession && (
                <Button size="sm" variant="secondary" onClick={() => go({ name: "chat", sessionId: waitingSession.id })}>
                  {t("decisions::去最近一个在等的会话")}
                </Button>
              )}
            </div>
          </div>
        )}

        {v && !anything && (
          <div data-decisions-empty className="flex flex-col items-start gap-1.5 rounded-lg border border-border-soft bg-surface px-4 py-4">
            <p className="m-0 flex items-center gap-2 text-ui font-medium text-ink">
              <CircleCheck aria-hidden className="size-4 text-ok-fg" />
              {isViewer ? t("decisions::你现在是查看者，没有要你拍板的事") : t("decisions::现在没有要你拍板的事")}
            </p>
            {isViewer && <p className="m-0 text-caption text-ink-3">{t("decisions::有人请你评审时会出现在这里。")}</p>}
          </div>
        )}

        {v && anything && (
          <section aria-labelledby="decisions-blocking" data-decisions-group="blocking" className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-baseline gap-x-2 px-1">
              <h2 id="decisions-blocking" className="m-0 text-ui font-semibold text-ink">
                {v.blockingGaps.length ? (liveBlocking ? t("decisions::卡着事情 · 至少 {n} 件", { n: liveBlocking }) : t("decisions::卡着事情")) : t("decisions::卡着事情 · {n} 件", { n: liveBlocking })}
              </h2>
              <span className="text-caption text-ink-3">{t("decisions::有人或有钱在等，急的在前")}</span>
            </div>
            {visibleBlocking.length === 0 && !v.blockingGaps.length && <p className="m-0 px-1 text-caption text-ink-3">{t("decisions::现在没有卡着的事")}</p>}
            <GapLines kinds={v.blockingGaps} />
            <Rows items={visibleBlocking} s={s} collapsed={narrow ? "rest" : false} onSettled={onSettled} />
          </section>
        )}

        {v && (visibleLater.length > 0 || v.laterGaps.length > 0) && (
          <section aria-labelledby="decisions-later" data-decisions-group="later" className="flex flex-col gap-2.5">
            <button
              type="button"
              aria-expanded={laterExpanded}
              aria-controls="decisions-later-list"
              onClick={() => setLaterOpen(!laterExpanded)}
              className="relative hit-area flex flex-wrap items-baseline gap-x-2 rounded-md px-1 text-left outline-none focus-visible:shadow-focus"
            >
              <h2 id="decisions-later" className="m-0 flex items-center gap-1 text-ui font-semibold text-ink-2">
                {laterExpanded ? <ChevronDown aria-hidden className="size-3.5" /> : <ChevronRight aria-hidden className="size-3.5" />}
                {v.laterGaps.length ? (liveLater ? t("decisions::有空再看 · 至少 {n} 件", { n: liveLater }) : t("decisions::有空再看")) : t("decisions::有空再看 · {n} 件", { n: liveLater })}
              </h2>
              <span className="text-caption text-ink-3">{t("decisions::没人在等，做完手上的事再看")}</span>
            </button>
            {laterExpanded && (
              <div id="decisions-later-list" className="flex flex-col gap-2">
                <GapLines kinds={v.laterGaps} />
                <Rows items={visibleLater} s={s} collapsed onSettled={onSettled} />
              </div>
            )}
          </section>
        )}

        {!!s.desk?.waiting?.length && (
          <section aria-labelledby="decisions-waiting" data-decisions-waiting className="flex flex-col gap-1.5">
            <h2 id="decisions-waiting" className="m-0 px-1 text-ui font-semibold text-ink-2">
              {t("decisions::你在等别人的")}
            </h2>
            <ul role="list" className="m-0 flex list-none flex-col gap-1 p-0">
              {s.desk.waiting.map((w, i) => (
                <li key={i} className="flex flex-wrap items-baseline gap-x-2 rounded-lg bg-surface-2 px-3 py-2 text-caption text-ink-2">
                  {tx(w.text)}
                  <span className="whitespace-nowrap text-ink-3">· {waitedText(w.since, Date.now())}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {s.desk && <Watching w={s.desk.watching} />}
      </div>
    </div>
  );
}

