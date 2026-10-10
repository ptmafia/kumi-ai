import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Download, History, Sparkles, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { openIntegrationAssistant } from "@/features/connections/integrations/api";
import { Skeleton } from "@/components/ui/skeleton";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { Issue } from "../../../shared/ontology/issues.ts";
import { downloadDefinition, errorCode, loadVersions, rollbackOntology } from "./api";
import { COUNT, VERSION_KIND_LABEL, detailStatus, integrationIssues, integrationPrefill, issueText, rollbackCopy } from "./model";
import { LoadFailed } from "./parts";
import type { OntologyDetail, Person, VersionEntry } from "./types";


/**
 * 版本历史（计划 M1-9）：每个已发布版本（新的在前）——怎么来的（发布 / 自动应用 / 回滚）、谁、什么时候、几处变更；
 * 每个版本可以导出；能发布的人可以回滚到旧版本。回滚 = 把旧版本复制成草稿再发布（版本号继续递增），会替换未发布的草稿，所以先确认。
 */
export function VersionsDrawer({ detail, people, onClose, onRolledBack }: { detail: OntologyDetail; people: Person[]; onClose: () => void; onRolledBack: (d: OntologyDetail) => void }) {
  const ref = detail.data.layer === "core" ? "core" : detail.id;
  const [list, setList] = useState<VersionEntry[] | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<VersionEntry | null>(null);
  /** 回滚被发布检查拦下：完整的问题清单（不只是 toast 里的前几条） */
  const [blocked, setBlocked] = useState<{ v: number; problems: Issue[] } | null>(null);
  const blockedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    blockedRef.current?.scrollIntoView({ block: "nearest" });
  }, [blocked]);
  const load = () => {
    setError("");
    loadVersions(ref).then(setList, (e) => setError((e as Error).message));
  };
  useEffect(load, [ref]);
  const nameOf = (id: string) => (id === "system" ? t("系统") : (people.find((p) => p.id === id)?.name ?? ""));
  const current = detail.data.v;
  const dirty = detailStatus(detail).key === "dirty";
  const copy = pending ? rollbackCopy({ from: pending.v, next: current + 1, dirty }) : null;
  const ints = blocked ? integrationIssues(blocked.problems, detail.data.published ?? detail.data.draft) : null;
  return (
    <Drawer open onClose={onClose} eyebrow={detail.name} title={t("版本历史")} description={t("每次发布生成一个版本，Agent 用最新的版本回答。回滚会把旧版本发布成新的版本号，之前的版本都还在。")}>
      {blocked && (
        <Alert ref={blockedRef} variant="destructive" className="mb-4" data-ontology-rollback-blocked>
          <AlertTriangle />
          <AlertDescription className="flex flex-col gap-2">
            <span className="font-medium">{t("不能回滚到 v{v}：这个版本的定义现在过不了发布检查", { v: blocked.v })}</span>
            <ul className="m-0 list-disc pl-5">
              {blocked.problems.map((p, i) => (
                <li key={i}>{issueText(p)}</li>
              ))}
            </ul>
            {ints && ints.missing.length > 0 && (
              <Button size="sm" variant="secondary" className="self-start" onClick={() => void openIntegrationAssistant(async () => {}, integrationPrefill(ints.missing))}>
                <Sparkles />
                {t("用集成构建助手接入缺的集成")}
              </Button>
            )}
            <Button size="sm" variant="ghost" className="self-start" onClick={() => setBlocked(null)}>
              {t("知道了")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {error ? (
        <LoadFailed message={error} onRetry={load} />
      ) : !list ? (
        <Skeleton className="h-32" />
      ) : !list.length ? (
        <EmptyState compact icon={History} title={t("还没有发布过")} description={t("草稿发布后，这里会出现第一个版本。")} />
      ) : (
        <ol aria-label={t("版本历史")} className="m-0 flex list-none flex-col p-0">
          {list.map((x) => (
            <li key={x.v} data-ontology-version={x.v} className="flex flex-col gap-1 border-b border-divider py-3 last:border-b-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-ui font-semibold text-ink">v{x.v}</span>
                <StatusPill tone="neutral" icon={null}>
                  {VERSION_KIND_LABEL[x.kind]}
                </StatusPill>
                {x.v === current && (
                  <StatusPill tone="ok" icon={null}>
                    {t("当前")}
                  </StatusPill>
                )}
              </div>
              <p className="m-0 text-caption text-ink-3">
                {[nameOf(x.publishedBy), <span key="t" title={formatFullTime(x.publishedAt)}>{formatListTime(x.publishedAt)}</span>, COUNT.changes(x.changes)]
                  .filter(Boolean)
                  .flatMap((p, i) => (i ? [" · ", p] : [p]))}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="ghost" size="sm" onClick={() => void downloadDefinition(ref, detail.name, t("草稿"), x.v).catch((e) => toast.error(t("导出失败：{error}", { error: (e as Error).message })))}>
                  <Download />
                  {t("导出")}
                </Button>
                {detail.canPublish && x.v !== current && (
                  <Button variant="ghost" size="sm" onClick={() => setPending(x)} data-ontology-rollback={x.v}>
                    <Undo2 />
                    {t("回滚到这个版本…")}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      {pending && copy && (
        <ConfirmDialog
          open
          onClose={() => setPending(null)}
          title={copy.title}
          description={copy.description}
          confirmLabel={copy.confirmLabel}
          tone={dirty ? "danger" : "primary"}
          errorPrefix={t("回滚失败：")}
          onConfirm={async () => {
            try {
              const next = await rollbackOntology(ref, pending.v);
              toast.success(t("已回滚：v{from} 的定义发布为 v{v}", { from: pending.v, v: next.v }));
              onRolledBack(next);
              load();
            } catch (e) {
              if (errorCode(e) === "publish_blocked") {
                const problems = ((e as { details?: { problems?: Issue[] } }).details?.problems ?? []) as Issue[];
                if (!problems.length) throw e;
                // 问题可能很多：关掉确认框，在抽屉顶上列出完整清单
                setBlocked({ v: pending.v, problems });
                return;
              }
              throw e;
            }
          }}
        />
      )}
    </Drawer>
  );
}
