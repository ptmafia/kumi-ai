import { useEffect, useState } from "react";
import { CircleCheck, MessageSquareText, Network } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { joinList, t } from "@/lib/i18n";
import { go } from "@/app/useRoute";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import type { OntologyPublishedData } from "../../../shared/ontology/build/published.ts";
import { loadOntology, loadPublishCheck } from "./api";
import { benchmarkLine, loadBenchmark, type BenchmarkStatus } from "./benchmark";
import { useCompare } from "./CompareLine";
import { IssueList, PublishSummary } from "./PublishDialog";
import { LoadFailed } from "./parts";
import type { OntologyDetail, PublishCheck } from "./types";

/** publish_ontology 确认卡的数据（server/ontology/checks.ts OntologyPublishPreviewData） */
export type OntologyPublishPreviewData = { ontologyId: string; ref: string; name: string; layer: "core" | "scenario"; v: number; draftHash: string; comparePending: boolean };

/**
 * 会话里的发布确认卡正文（效果图 05：用户说「发布吧」或点确认卡上的「发布」）：和本体页的发布对话框同一套检查——
 * 现取发布检查、基准问题、变更前后，按 PublishSummary 写版本、改了什么、口径变化、暂不可算的指标；
 * 还不能发布时列出问题（确认后服务端会再查一次，不会发出去）。主按钮「发布」在确认卡的按钮栏（approvalSummary）。
 */
export function OntologyPublishPreview({ data }: { data: OntologyPublishPreviewData }) {
  const ref = data.ref;
  const [detail, setDetail] = useState<OntologyDetail | null>(null);
  const [core, setCore] = useState<OntologyDef | null>(null);
  const [check, setCheck] = useState<PublishCheck | null>(null);
  const [bench, setBench] = useState<BenchmarkStatus | null>(null);
  const [error, setError] = useState("");
  const [n, setN] = useState(0);
  const [compare] = useCompare(ref, [n], 10_000);
  useEffect(() => {
    let live = true;
    setError("");
    Promise.all([loadOntology(ref), loadPublishCheck(ref), data.layer === "scenario" ? loadOntology("core").then((c) => c.data.published, () => null) : Promise.resolve(null)]).then(
      ([d, c, coreDef]) => {
        if (!live) return;
        setDetail(d);
        setCheck(c);
        setCore(coreDef);
      },
      (e) => live && setError((e as Error).message),
    );
    loadBenchmark(ref, true).then((b) => live && setBench(b), () => live && setBench(null));
    return () => {
      live = false;
    };
  }, [ref, data.layer, n]);
  if (error) return <LoadFailed message={error} onRetry={() => setN((x) => x + 1)} />;
  if (!detail || !check) return <Spinner label={t("正在检查…")} />;
  const problems = check.problems.filter((p) => p.code !== "compare_pending");
  const pending = check.problems.some((p) => p.code === "compare_pending");
  return (
    <div data-ontology-publish-preview className="flex min-w-0 flex-col gap-3 rounded-md border border-border-soft bg-surface p-3">
      {problems.length ? (
        <>
          <p className="m-0 text-ui font-medium text-ink">{t("还不能发布")}</p>
          {benchmarkLine(bench) && <p className="m-0 text-ui text-ink-2">{benchmarkLine(bench)!.text}</p>}
          <IssueList issues={problems} tone="err" />
        </>
      ) : (
        <PublishSummary check={check} def={detail.data.draft} before={detail.data.published} core={core} bench={bench} compare={compare} />
      )}
      {pending && !problems.length && (
        <p data-ontology-publish-pending className="m-0 flex items-center gap-2 text-caption text-ink-3">
          <Spinner aria-hidden />
          {t("正在做变更前后的对比（约 {n} 分钟）：点「发布」后做完就发", { n: compare?.etaMinutes ?? 1 })}
        </p>
      )}
    </div>
  );
}

/**
 * 「已发布，现在就可以问」卡（效果图 05；单一主助手设计 §4.4）：会话里发布成功（publish_ontology 的结果），
 * 或从本体页发布后服务端写进搭建会话的那条说明，都是这一张。3 个建议问题能直接点（作为下一条消息发出）；
 * onAsk 没有（查看者、正在运行、已归档）时问题按钮不可点，旁边写为什么。
 */
export function OntologyPublishedCard({ data, onAsk, askBlocked }: { data: OntologyPublishedData; onAsk?: (text: string) => void; askBlocked?: string }) {
  const parts = [
    t("{name} v{v}", { name: data.name, v: data.v }),
    data.types ? t("{n} 个对象类型", { n: data.types }) : "",
    data.metrics ? t("{n} 个指标", { n: data.metrics }) : "",
    data.sources.length ? t("数据来自 {sources}", { sources: joinList(data.sources) }) : "",
  ].filter(Boolean);
  const open = () => go(data.layer === "core" ? { name: "ontologyCore" } : { name: "ontologyScene", id: data.ontologyId });
  return (
    <section data-ontology-published={data.ontologyId} aria-label={t("已发布，现在就可以问")} className="flex w-full min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface px-4 py-3">
      <header className="flex min-w-0 items-start gap-2.5">
        <span aria-hidden className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-ok-bg">
          <CircleCheck className="size-4 text-ok-fg" />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="m-0 text-heading font-medium break-words text-ink">{t("已发布，现在就可以问")}</h3>
          <p data-user-content className="m-0 text-caption break-words text-ink-3">
            {parts.join(" · ")}
          </p>
        </div>
      </header>
      {data.questions.length > 0 ? (
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          <p className="m-0 text-caption text-ink-3">{t("试着问")}</p>
          {data.questions.map((q) => (
            <Button
              key={q}
              variant="secondary"
              size="sm"
              data-published-question={q}
              disabled={!onAsk}
              title={!onAsk ? askBlocked : undefined}
              onClick={() => onAsk?.(q)}
              className="h-auto max-w-full justify-start py-1.5 text-left whitespace-normal"
            >
              <MessageSquareText aria-hidden className="shrink-0" />
              <span data-user-content className="min-w-0 break-words">
                {q}
              </span>
            </Button>
          ))}
          {!onAsk && askBlocked && <p className="m-0 text-caption text-ink-3">{askBlocked}</p>}
        </div>
      ) : (
        <p className="m-0 text-ui text-ink-2">{t("直接在下面输入你想问的，Kumi 按这套本体回答。")}</p>
      )}
      <footer className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-divider pt-3">
        <Button variant="secondary" size="sm" onClick={open} data-published-open>
          <Network aria-hidden />
          {t("查看本体")}
        </Button>
        <span className="min-w-0 flex-1 text-caption text-ink-3">{t("之后在任何会话里问，Kumi 都按这套本体回答。")}</span>
      </footer>
    </section>
  );
}
