import { useState, type ReactNode } from "react";
import { MessageSquareText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { locale, t } from "@/lib/i18n";
import { isMetricReuse, type OntologyDef } from "../../../shared/ontology/types.ts";
import { askKumi } from "@/features/home/openKumi";
import { Say } from "./parts";
import { ontologySummary, sampleQuestions, summaryHiddenTypes, SUMMARY_NAMES } from "./readable";

/**
 * 总览与公共本体页概览开头的业务摘要（计划 §F.1）：几句话讲清覆盖哪些业务对象、数据从哪来、团队维护哪些、有哪些指标；
 * 下面 3–5 个「可以问的问题」，点了打开 Kumi 新会话并预填（单一主助手 S1-4：发布后 Kumi 就能用）。
 * def 用已发布的定义（问题只问能算的指标）；还没发布时用草稿，问题不可点。
 * 公共本体页 / 场景页的概览把它当主行动区（计划 M2-9）：status 写现在能不能用，actions 是按状态给的主按钮与次要按钮，放在摘要和问题之间。
 * questionsOnly（本体总览页）：只有「可以这样问（点一下问 Kumi）」一张卡；还没发布或没有问题时不显示。
 */
export function BusinessSummary({
  def,
  core = null,
  published,
  benchmarks,
  status,
  actions,
  questionsOnly = false,
  synced,
}: {
  def: OntologyDef;
  core?: OntologyDef | null;
  published: boolean;
  benchmarks?: string[];
  status?: ReactNode;
  actions?: ReactNode;
  questionsOnly?: boolean;
  /** 已同步到 Kumi 的类型显示名（S 按需同步） */
  synced?: string[];
}) {
  // 类型多时（40+）摘要只列前几个，「显示全部」再展开：「可以这样问」保持在首屏（稳定性 I12）
  const [full, setFull] = useState(false);
  const hidden = summaryHiddenTypes(def, core);
  const lines = ontologySummary(def, core, { full, synced });
  const availability = new Map(def.metrics.flatMap((m) => (isMetricReuse(m) ? [] : [[m.name, m.availability] as const])));
  const questions = sampleQuestions(def, { benchmarks, core, available: (n) => availability.get(n)?.live !== false });
  const canAsk = published;
  const chips = (
    <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
      {questions.map((q) => (
        <li key={q} className="min-w-0">
          {canAsk ? (
            <Button variant="secondary" size="sm" className="h-auto max-w-full py-1.5 text-left whitespace-normal" onClick={() => askKumi(q)} data-ontology-question>
              <MessageSquareText />
              <span data-user-content>{q}</span>
            </Button>
          ) : (
            <span data-ontology-question className="inline-flex items-center gap-1.5 rounded-md bg-surface-2 px-2.5 py-1.5 text-ui text-ink-2">
              <MessageSquareText aria-hidden className="size-3.5 shrink-0 text-ink-3" />
              <span data-user-content>{q}</span>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
  if (questionsOnly)
    return canAsk && questions.length ? (
      <section className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4" data-ontology-summary data-ontology-questions aria-labelledby="ontology-ask-kumi">
        <h2 id="ontology-ask-kumi" className="m-0 text-ui font-semibold text-ink">
          {t("可以这样问（点一下问 Kumi）")}
        </h2>
        {chips}
      </section>
    ) : null;
  if (!lines.length && !actions) return null;
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4" data-ontology-summary aria-label={t("这套本体讲的是什么")}>
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-ui font-semibold text-ink">{t("这套本体讲的是什么")}</h2>
        <p className="m-0 text-ui text-ink-2" data-ontology-summary-text>
          {lines.map((l, i) => (
            <span key={i}>
              {i > 0 && locale() === "en" && " "}
              <Say p={l} />
            </span>
          ))}
          {hidden > 0 && (
            <>
              {" "}
              <Button variant="link" size="sm" className="h-auto p-0 align-baseline" aria-expanded={full} onClick={() => setFull(!full)} data-ontology-summary-more>
                {full ? t("收起") : t("显示全部 {n} 类", { n: hidden + SUMMARY_NAMES })}
              </Button>
            </>
          )}
        </p>
        {status && (
          <p className="m-0 mt-1 text-ui text-ink" data-ontology-readiness>
            {status}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      {questions.length > 0 && (
        <div className="flex flex-col gap-2" data-ontology-questions>
          <h3 className="m-0 text-caption font-medium text-ink-3">
            {canAsk && !actions ? t("可以这样问（点一下问 Kumi）") : t("可以这样问")}
          </h3>
          {chips}
          {!published && <p className="m-0 text-caption text-ink-3">{t("发布后，Kumi 就能回答这些问题。")}</p>}
        </div>
      )}
    </section>
  );
}
