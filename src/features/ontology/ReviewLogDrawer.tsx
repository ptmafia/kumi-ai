import { useEffect, useState } from "react";
import { ClipboardCheck, ExternalLink, MessageSquare } from "lucide-react";
import { api } from "@/api";
import { go } from "@/app/useRoute";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { ReviewLogEntry } from "../../../shared/ontology/review-log.ts";
import { LoadFailed } from "./parts";
import { publishedLine, reviewItemTitle, reviewViaLabel, verdictLabel, whoLine } from "./reviewLogModel";
import type { Person } from "./types";

/** 一条记录里最多列几项改动（再多写「还有 N 项」） */
const SHOWN = 8;

/**
 * 评审记录（只读）：最近的评审通过与退回——改了什么、结论、谁、什么时候、怎么评审的（确认卡 → 会话、评审单、本页直接）、在哪个版本发布。
 * 能看这个本体的人都能看；会话链接只给能打开那个会话的人（GET /ontology/:id/changes/history，server/ontology/review-log.ts）。
 */
export function ReviewLogDrawer({ refId, name, people, onClose }: { refId: string; name: string; people: Person[]; onClose: () => void }) {
  const [list, setList] = useState<ReviewLogEntry[] | null>(null);
  const [error, setError] = useState("");
  const load = () => {
    setError("");
    api<{ entries: ReviewLogEntry[] }>(`/ontology/${encodeURIComponent(refId)}/changes/history`).then((r) => setList(r.entries), (e) => setError((e as Error).message));
  };
  useEffect(load, [refId]);
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? "";
  return (
    <Drawer open onClose={onClose} eyebrow={name} title={t("评审记录")} description={t("谁在什么时候认可或退回了哪些改动。在确认卡上确认、评审单、在本体页直接通过或退回的都记在这里，发布后也查得到。")}>
      {error ? (
        <LoadFailed message={error} onRetry={load} />
      ) : !list ? (
        <Skeleton className="h-32" />
      ) : !list.length ? (
        <EmptyState compact icon={ClipboardCheck} title={t("还没有评审记录")} description={t("助手提出的口径、动作等改动被确认、通过或退回后，会记在这里。")} />
      ) : (
        <ol aria-label={t("评审记录")} className="m-0 flex list-none flex-col p-0" data-ontology-review-log>
          {list.map((e) => {
            const published = publishedLine(e);
            return (
              <li key={e.id} data-ontology-review-entry={e.via} className="flex flex-col gap-1.5 border-b border-divider py-3 last:border-b-0">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill tone={e.verdict === "approve" ? "ok" : e.verdict === "reject" ? "warn" : "neutral"} icon={null}>
                    {verdictLabel(e.verdict)}
                  </StatusPill>
                  <span className="text-ui text-ink">{reviewViaLabel(e)}</span>
                </div>
                {e.items.length ? (
                  <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                    {e.items.slice(0, SHOWN).map((i) => (
                      <li key={i.id} className="text-ui break-words text-ink-2">
                        {reviewItemTitle(i)}
                      </li>
                    ))}
                    {e.items.length > SHOWN && <li className="text-caption text-ink-3">{t("还有 {n} 项", { n: e.items.length - SHOWN })}</li>}
                  </ul>
                ) : (
                  <p className="m-0 text-ui text-ink-2">{e.count === 1 ? t("1 项改动（这条记录没有写具体是哪一项）") : t("{n} 项改动（这条记录没有写具体是哪几项）", { n: e.count })}</p>
                )}
                {e.comment && <p className="m-0 text-caption break-words whitespace-pre-line text-ink-2">{t("意见：{comment}", { comment: e.comment })}</p>}
                <p className="m-0 text-caption text-ink-3">
                  {[whoLine(e.by, nameOf), <span key="t" title={formatFullTime(e.at)}>{formatListTime(e.at)}</span>, published]
                    .filter(Boolean)
                    .flatMap((p, k) => (k ? [" · ", p] : [p]))}
                </p>
                {(e.sessionId || e.reviewId) && (
                  <div className="-ml-2 flex flex-wrap gap-1">
                    {e.sessionId && (
                      <Button variant="ghost" size="sm" onClick={() => go({ name: "chat", sessionId: e.sessionId! })} data-ontology-review-session>
                        <MessageSquare />
                        {t("打开确认时的会话")}
                      </Button>
                    )}
                    {e.reviewId && (
                      <Button variant="ghost" size="sm" onClick={() => go({ name: "review", reviewId: e.reviewId! })} data-ontology-review-ticket>
                        <ExternalLink />
                        {t("查看评审单")}
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </Drawer>
  );
}
