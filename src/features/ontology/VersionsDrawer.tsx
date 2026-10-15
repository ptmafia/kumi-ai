import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, ClipboardCheck, Download, Eye, History, Sparkles, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { buildIntegration } from "@/features/connections/integrations/api";
import { Skeleton } from "@/components/ui/skeleton";
import { formatFullTime, formatListTime } from "@/lib/format";
import { locale, t } from "@/lib/i18n";
import type { Issue } from "../../../shared/ontology/issues.ts";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import { downloadDefinition, errorCode, exportOntology, loadVersions, rollbackOntology } from "./api";
import { DraftDiff } from "./DraftDiff";
import { ontologySummary } from "./readable";
import { COUNT, VERSION_KIND_LABEL, defCountsLine, detailStatus, integrationIssues, integrationPrefill, issueText, rollbackCopy, versionCompare } from "./model";
import { LoadFailed, Say } from "./parts";
import { versionReviewLine } from "./reviewLogModel";
import type { OntologyDetail, Person, VersionEntry } from "./types";


/**
 * 版本历史（计划 M1-9）：每个已发布版本（新的在前）——怎么来的（发布 / 自动应用 / 回滚）、谁、什么时候、几处变更；
 * 每个版本可以查看（这个版本里有什么 + 和当前版本比改了什么，稳定性 M22）、导出；能发布的人可以回滚到旧版本。
 * 回滚 = 把旧版本复制成草稿再发布（版本号继续递增），会替换未发布的草稿，所以先确认。
 */
export function VersionsDrawer({ detail, people, core = null, onClose, onRolledBack }: { detail: OntologyDetail; people: Person[]; /** 场景引用的公共本体（摘要与差异里写公共类型的标题） */ core?: OntologyDef | null; onClose: () => void; onRolledBack: (d: OntologyDetail) => void }) {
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
  /** 正在查看的版本（null = 版本列表）；返回列表时焦点回到那个版本的「查看」 */
  const [viewing, setViewing] = useState<VersionEntry | null>(null);
  const backTo = useRef<number | null>(null);
  useEffect(() => {
    if (viewing || backTo.current === null) return;
    document.querySelector<HTMLButtonElement>(`[data-ontology-version-view="${backTo.current}"]`)?.focus();
    backTo.current = null;
  }, [viewing, list]);
  const exportVersion = (v: number) => void downloadDefinition(ref, detail.name, t("草稿"), v).catch((e) => toast.error(t("导出失败：{error}", { error: (e as Error).message })));
  const nameOf = (id: string) => (id === "system" ? t("系统") : (people.find((p) => p.id === id)?.name ?? ""));
  const current = detail.data.v;
  const dirty = detailStatus(detail).key === "dirty";
  const copy = pending ? rollbackCopy({ from: pending.v, next: current + 1, dirty }) : null;
  const ints = blocked ? integrationIssues(blocked.problems, detail.data.published ?? detail.data.draft) : null;
  return (
    <Drawer open onClose={onClose} eyebrow={detail.name} title={t("版本历史")} description={t("每次发布生成一个版本，Kumi 用最新的版本回答。回滚会把旧版本发布成新的版本号，之前的版本都还在。")}>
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
              <Button size="sm" variant="secondary" className="self-start" onClick={() => buildIntegration(integrationPrefill(ints.missing))}>
                <Sparkles />
                {t("接入缺的集成")}
              </Button>
            )}
            <Button size="sm" variant="ghost" className="self-start" onClick={() => setBlocked(null)}>
              {t("知道了")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {viewing ? (
        <VersionView
          refId={ref}
          entry={viewing}
          current={current}
          currentDef={detail.data.published}
          core={core}
          who={nameOf(viewing.publishedBy)}
          nameOf={nameOf}
          canRollback={detail.canPublish && viewing.v !== current}
          onBack={() => {
            backTo.current = viewing.v;
            setViewing(null);
          }}
          onExport={() => exportVersion(viewing.v)}
          onRollback={() => setPending(viewing)}
        />
      ) : error ? (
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
              <ReviewedLine entry={x} nameOf={nameOf} />
              <div className="flex flex-wrap gap-2">
                <Button variant="ghost" size="sm" onClick={() => setViewing(x)} data-ontology-version-view={x.v} aria-label={t("查看 v{v}", { v: x.v })}>
                  <Eye />
                  {t("查看")}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => exportVersion(x.v)}>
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
              setViewing(null);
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

/** 这一版里的改动由谁评审 / 确认（一行；没有要评审的改动时不显示） */
function ReviewedLine({ entry, nameOf }: { entry: VersionEntry; nameOf: (id: string) => string }) {
  const line = versionReviewLine(entry.reviews, nameOf);
  if (!line) return null;
  return (
    <p className="m-0 flex items-start gap-1.5 text-caption text-ink-2" data-ontology-version-reviews={entry.v}>
      <ClipboardCheck className="mt-0.5 size-3.5 shrink-0 text-ink-3" aria-hidden />
      <span className="min-w-0 break-words">{line}</span>
    </p>
  );
}

/**
 * 查看一个已发布版本（稳定性 M22）：这个版本里有什么（几类东西 + 业务摘要），和当前生效的版本比改了什么
 * （复用草稿差异：按对象类型 / 关系 / 指标 / 验证规则分组，写业务名，技术标识不出现）。定义从导出接口取（GET /ontology/:id/export?v=）。
 */
function VersionView({ refId, entry, current, currentDef, core, who, nameOf, canRollback, onBack, onExport, onRollback }: { refId: string; entry: VersionEntry; current: number; currentDef: OntologyDef | null; core: OntologyDef | null; who: string; nameOf: (id: string) => string; canRollback: boolean; onBack: () => void; onExport: () => void; onRollback: () => void }) {
  const [def, setDef] = useState<OntologyDef | null>(null);
  const [error, setError] = useState("");
  const load = () => {
    setError("");
    setDef(null);
    exportOntology(refId, entry.v).then((f) => setDef(f.definition), (e) => setError((e as Error).message));
  };
  useEffect(load, [refId, entry.v]);
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => backRef.current?.focus(), []);
  const isCurrent = entry.v === current;
  const cmp = def && currentDef && !isCurrent ? versionCompare(def, currentDef) : null;
  const lines = def ? ontologySummary(def, core) : [];
  return (
    <div className="flex flex-col gap-4" data-ontology-version-detail={entry.v}>
      <Button ref={backRef} variant="ghost" size="sm" className="-ml-2 self-start" onClick={onBack}>
        <ArrowLeft />
        {t("返回版本列表")}
      </Button>
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 font-mono text-ui font-semibold text-ink">v{entry.v}</h3>
          <StatusPill tone="neutral" icon={null}>
            {VERSION_KIND_LABEL[entry.kind]}
          </StatusPill>
          {isCurrent && (
            <StatusPill tone="ok" icon={null}>
              {t("当前")}
            </StatusPill>
          )}
        </div>
        <p className="m-0 text-caption text-ink-3">
          {[who, <span key="t" title={formatFullTime(entry.publishedAt)}>{formatListTime(entry.publishedAt)}</span>].filter(Boolean).flatMap((p, i) => (i ? [" · ", p] : [p]))}
        </p>
        <ReviewedLine entry={entry} nameOf={nameOf} />
      </div>
      {error ? (
        <LoadFailed message={error} onRetry={load} />
      ) : !def ? (
        <Skeleton className="h-32" />
      ) : (
        <>
          <section className="flex flex-col gap-1" aria-labelledby="ontology-version-content">
            <h4 id="ontology-version-content" className="m-0 text-caption font-medium text-ink-3">
              {t("这个版本里有什么")}
            </h4>
            <p className="m-0 text-ui text-ink" data-ontology-version-counts>
              {defCountsLine(def)}
            </p>
            {lines.length > 0 && (
              <p className="m-0 text-ui text-ink-2">
                {lines.map((l, i) => (
                  <span key={i}>
                    {i > 0 && locale() === "en" && " "}
                    <Say p={l} />
                  </span>
                ))}
              </p>
            )}
          </section>
          {isCurrent ? (
            <p className="m-0 text-ui text-ink-2">{t("这就是当前生效的版本，Kumi 用它回答。")}</p>
          ) : (
            <section className="flex flex-col gap-2" aria-labelledby="ontology-version-compare" data-ontology-version-compare>
              <h4 id="ontology-version-compare" className="m-0 text-caption font-medium text-ink-3">
                {t("从 v{from} 到当前的 v{to} 改了什么", { from: entry.v, to: current })}
              </h4>
              {!cmp ? (
                <p className="m-0 text-ui text-ink-2">{t("还没有生效的版本可以对比。")}</p>
              ) : cmp.same ? (
                <p className="m-0 text-ui text-ink-2">{t("内容和当前版本一样。")}</p>
              ) : (
                <>
                  <p className="m-0 text-ui text-ink-2">{cmp.summary}</p>
                  <DraftDiff changes={cmp.changes} def={currentDef} before={def} core={core} hideSummary />
                </>
              )}
            </section>
          )}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" size="sm" onClick={onExport}>
          <Download />
          {t("导出")}
        </Button>
        {canRollback && (
          <Button variant="ghost" size="sm" onClick={onRollback} data-ontology-rollback={entry.v}>
            <Undo2 />
            {t("回滚到这个版本…")}
          </Button>
        )}
      </div>
    </div>
  );
}
