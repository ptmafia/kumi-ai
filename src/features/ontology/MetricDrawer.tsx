import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Calculator, Info } from "lucide-react";
import { Drawer } from "@/components/Drawer";
import { StatusPill } from "@/components/StatusPill";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatFullTime, formatListTime } from "@/lib/format";
import { joinList, locale, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Grain, MetricDef, OntologyDef } from "../../../shared/ontology/types.ts";
import { loadVersions, tryMetric } from "./api";
import { PERSPECTIVE_LABEL, VERSION_KIND_LABEL } from "./model";
import {
  FORMAT_LABEL,
  GRAIN_LABEL,
  METRIC_TYPE_LABEL,
  PERIOD_OPTIONS,
  coverageNote,
  dimensionLabel,
  formatChange,
  formatMetricValue,
  formatNumber,
  groupDisplay,
  metricHistory,
  measureOf,
  metricDefOf,
  metricMeasures,
  problemOf,
  resultCaption,
  sourceProblems,
  tryOptionsOf,
  type MetricVersionEntry,
  type Problem,
} from "./metricsModel";
import { Code, Say, TechDetails, UserText } from "./parts";
import { measureSentence, metricFormula, metricGroupBy, metricSources } from "./readable";
import { msg } from "../../../shared/i18n/index.ts";
import { triggersPhrase } from "../../../shared/ontology/guidance-sentence.ts";
import { ProblemNote } from "./ProblemNote";
import type { MetricResult, Person, VersionEntry } from "./types";

const NONE = "__none";
const CUSTOM = "custom";

export type OpenedMetric = {
  /** 定义里的名字（场景里复用的是公共指标名） */
  name: string;
  def: MetricDef;
  /** 场景复用的公共指标 */
  reused: boolean;
  /** 已发布版本里的定义（没发布过为 null） */
  published: MetricDef | null;
  /** 草稿和已发布不一样 */
  changed: boolean;
};

/**
 * 指标抽屉（设计 §5.1 第 5 条，计划 M1-10）：口径的结构化展示（度量、过滤、维度、粒度、时区、币种、归因、对照指标）、
 * 版本历史（口径变了的那几次发布）、「试算」（选期间、分组、粒度、对比，结果表下写口径说明：来源、期间、时区）。
 * 暂不可算时写原因，有对照指标的给「改用对照指标」；缺集成 / 没连接时给下一步入口。试算用你自己的凭据。
 */
export function MetricDrawer({
  opened,
  ontologyRef,
  ontologyName,
  def,
  core,
  people,
  onClose,
  onOpenMetric,
  readOnly = false,
  footerStart,
  notice,
}: {
  opened: OpenedMetric;
  ontologyRef: string;
  ontologyName: string;
  /** 本体的草稿定义（找度量、类型的标题） */
  def: OntologyDef;
  /** 场景页：公共本体的已发布定义 */
  core: OntologyDef | null;
  people: Person[];
  onClose: () => void;
  /** 打开对照指标；不传时对照指标只写名字 */
  onOpenMetric?: (name: string) => void;
  /** 只读（会话卡片「来源：」点开）：只看口径和版本历史，不试算 */
  readOnly?: boolean;
  footerStart?: ReactNode;
  /** 抽屉顶上的提示（卡片打开时：这是哪个版本的口径、当前已是 vN） */
  notice?: ReactNode;
}) {
  const m = opened.def;
  const shown = opened.published ?? m;
  const avail = opened.published?.availability;
  const unavailable = avail && !avail.live;
  const measures = useMemo(() => metricMeasures(def, core, m), [def, core, m]);
  const opts = tryOptionsOf(m);
  const [period, setPeriod] = useState<string>("last_7_days");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [groupBy, setGroupBy] = useState<string>(opts.dims.includes("platform") ? "platform" : NONE);
  const [grain, setGrain] = useState<string>(NONE);
  const [compare, setCompare] = useState<string>(NONE);
  // 分群（P1 N1）：本体里圈的类型能按它分组的分群，试算时可以只算分群里的对象；没有就不出现
  const segments = (def.segments ?? []).filter((s) => (m.dimensions ?? []).includes(s.on));
  const [segment, setSegment] = useState<string>(NONE);
  const [source, setSource] = useState<"published" | "draft">(opened.published ? "published" : "draft");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MetricResult | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [history, setHistory] = useState<MetricVersionEntry[] | null>(null);
  useEffect(() => {
    loadVersions(ontologyRef).then(
      (vs: VersionEntry[]) => setHistory(metricHistory(vs, opened.name)),
      () => setHistory([]),
    );
  }, [ontologyRef, opened.name]);

  const customBad = period === CUSTOM && (!from || !to || from > to);
  const run = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await tryMetric(opened.name, {
        ontology: ontologyRef,
        period: period === CUSTOM ? { from, to } : period,
        ...(groupBy !== NONE ? { groupBy: [groupBy] } : {}),
        ...(grain !== NONE ? { grain } : {}),
        ...(compare !== NONE ? { compare: compare as "previous_period" | "counterpart" } : {}),
        ...(segment !== NONE ? { filters: { segment } } : {}),
        ...(source === "draft" ? { draft: true } : {}),
      });
      setResult(r);
    } catch (e) {
      setResult(null);
      setProblem(problemOf(e as never));
    } finally {
      setBusy(false);
    }
  };
  const nameOf = (id: string) => (id === "system" ? t("系统") : (people.find((p) => p.id === id)?.name ?? ""));
  const dimLabel = (d: string) => dimensionLabel(def, core, m, d);
  const guidance = (def.guidance ?? []).filter((g) => g.metric && (g.metric === opened.name || g.metric === m.name));
  const counterpartTitle = m.counterpart ? metricDefOf(def, core, m.counterpart)?.def.title || m.counterpart : "";
  const cur = result?.currency ?? m.currency;
  const fmt = (v: number | null | undefined, currency?: string) => formatMetricValue(v, result?.metric.format ?? m.format, currency ?? cur);

  return (
    <Drawer
      open
      onClose={onClose}
      width={720}
      eyebrow={opened.reused ? <UserText source={msg("{name} · 复用公共本体的指标")} params={{ name: ontologyName }} /> : t("指标")}
      title={
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span data-user-content>{m.title || opened.name}</span>
          {shown.version ? <span className="font-mono text-ui text-ink-3">v{shown.version}</span> : null}
        </span>
      }
      description={<span data-user-content>{m.description}</span>}
      footerStart={footerStart}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t("关闭")}
        </Button>
      }
    >
      <div data-ontology-metric-drawer={opened.name} className="flex flex-col gap-6">
        {notice}
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusPill tone="neutral" icon={null}>
            {PERSPECTIVE_LABEL[m.perspective] ?? m.perspective}
          </StatusPill>
          {opened.reused && (
            <StatusPill tone="neutral" icon={null}>
              {t("复用公共本体")}
            </StatusPill>
          )}
          {m.overrides && (
            <StatusPill tone="info" icon={null} title={m.reason}>
              {t("场景口径")}
            </StatusPill>
          )}
          {!opened.published && (
            <StatusPill tone="warn" icon={null}>
              {t("还没发布")}
            </StatusPill>
          )}
          {unavailable ? <StatusPill tone="warn">{t("暂不可算")}</StatusPill> : opened.published ? <StatusPill tone="ok">{t("可以计算")}</StatusPill> : null}
        </div>

        {m.overrides && m.reason && (
          <p data-user-content className="m-0 text-caption text-ink-3">
            {t("覆盖公共指标 {name}：{reason}", {
              name: m.overrides,
              reason: m.reason,
            })}
          </p>
        )}

        {/* 口径：公式句、数据从哪来、可以怎么分组；标识、度量、过滤表达式在底部的技术细节里 */}
        <section className="flex flex-col gap-3" data-ontology-metric-definition>
          <h3 className="m-0 text-ui font-semibold text-ink">{t("怎么算")}</h3>
          <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-body text-ink" data-ontology-metric-formula>
            <Say p={metricFormula(m, def, core)} />
          </p>
          {m.type === "ratio" && measures.length > 0 && (
            <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-caption text-ink-2">
              {measures.map((r) => {
                const ms = measureOf(def, core, r.name);
                return (
                  <li key={r.role + r.name}>
                    {ms ? <Say p={{ source: msg("{title}：{how}"), params: { title: r.title, how: measureSentence(ms, def, core) } }} /> : <span className="text-err-fg">{t("找不到这个指标用的计算方式")}</span>}
                  </li>
                );
              })}
            </ul>
          )}
          <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-ui">
            <dt className="text-ink-3">{t("数据来源")}</dt>
            <dd className="m-0 min-w-0">
              <Say p={metricSources(m, def, core)} />
            </dd>
            <dt className="text-ink-3">{t("分组")}</dt>
            <dd className="m-0 min-w-0">
              <Say p={metricGroupBy(m, def, core)} />
            </dd>
            {(m.dimensions ?? []).includes("date") && (m.grains ?? []).length > 0 && (
              <>
                <dt className="text-ink-3">{t("按时间看")}</dt>
                <dd className="m-0">{t("可以{grains}看，日期按 {tz} 时区算", { grains: joinList(m.grains.map((g) => GRAIN_LABEL[g])), tz: m.timezone })}</dd>
              </>
            )}
            <dt className="text-ink-3">{t("口径")}</dt>
            <dd className="m-0">{m.perspective === "platform" ? t("平台口径：用各平台自己报的数，不同平台的归因方式不同，只做参考") : t("自有口径：按我们自己的数据算")}</dd>
            {m.currency && (
              <>
                <dt className="text-ink-3">{t("币种")}</dt>
                <dd className="m-0">{m.currency}</dd>
              </>
            )}
            {m.attribution && (
              <>
                <dt className="text-ink-3">{t("归因")}</dt>
                <dd className="m-0">{t("需要按订单归因到活动，等数据可以存下来后才能算")}</dd>
              </>
            )}
            {m.counterpart && (
              <>
                <dt className="text-ink-3">{t("对照指标")}</dt>
                <dd className="m-0">
                  {onOpenMetric ? (
                    <Button variant="link" size="sm" className="h-auto p-0" onClick={() => onOpenMetric(m.counterpart!)}>
                      <span data-user-content>{counterpartTitle}</span>
                    </Button>
                  ) : (
                    <span data-user-content>{counterpartTitle}</span>
                  )}
                </dd>
              </>
            )}
            {/* 挂在这个指标上的说明（P1 E3）：取数时随结果给 Agent；有触发词的写明问到什么时提醒 */}
            {guidance.length > 0 && (
              <>
                <dt className="text-ink-3">{t("AI 指令")}</dt>
                <dd className="m-0 flex min-w-0 flex-col gap-0.5" data-ontology-metric-guidance>
                  {guidance.map((g) => {
                    const tp = triggersPhrase(g.triggers, locale());
                    return (
                      <span key={g.name}>
                        <span data-user-content>{g.text}</span>
                        {tp && (
                          <span className="text-caption text-ink-3">
                            {" · "}
                            <Say p={tp} />
                          </span>
                        )}
                      </span>
                    );
                  })}
                </dd>
              </>
            )}
          </dl>
        </section>

        {/* 试算（只读时不显示） */}
        {!readOnly && (
          <section className="flex flex-col gap-3" data-ontology-try>
            <div>
              <h3 className="m-0 text-ui font-semibold text-ink">{t("试算")}</h3>
              <p className="m-0 mt-0.5 text-caption text-ink-3">{t("按这个口径实时算一次，用你自己的集成凭据；结果不保存。")}</p>
            </div>
            {unavailable ? (
              <Alert variant="warning">
                <Info />
                <AlertDescription className="flex flex-col items-start gap-2">
                  <span>
                    {t("暂不可算：{reason}", {
                      reason: avail?.reason ? t(avail.reason) : "",
                    })}
                  </span>
                  {m.counterpart && onOpenMetric && (
                    <Button size="sm" variant="secondary" onClick={() => onOpenMetric(m.counterpart!)}>
                      {t("改用对照指标")}
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            ) : (
              <>
                <div className="flex flex-wrap items-end gap-2">
                  {opened.published && opened.changed && (
                    <label className="flex flex-col gap-1 text-caption text-ink-3">
                      {t("按哪个版本")}
                      <Segmented
                        aria-label={t("按哪个版本")}
                        value={source}
                        onChange={setSource}
                        options={[
                          { value: "published", label: t("已发布") },
                          { value: "draft", label: t("草稿") },
                        ]}
                      />
                    </label>
                  )}
                  <Pick label={t("期间")} value={period} onChange={setPeriod} options={[...PERIOD_OPTIONS, { value: CUSTOM, label: t("period::自定义") }]} />
                  {period === CUSTOM && (
                    <>
                      <label className="flex flex-col gap-1 text-caption text-ink-3">
                        {t("开始")}
                        <Input type="date" className="h-8 w-38" value={from} onChange={(e) => setFrom(e.target.value)} />
                      </label>
                      <label className="flex flex-col gap-1 text-caption text-ink-3">
                        {t("结束")}
                        <Input type="date" className="h-8 w-38" value={to} onChange={(e) => setTo(e.target.value)} />
                      </label>
                    </>
                  )}
                  {segments.length > 0 && (
                    <Pick
                      label={t("分群")}
                      value={segment}
                      onChange={setSegment}
                      options={[{ value: NONE, label: t("不限") }, ...segments.map((s) => ({ value: s.name, label: <span data-user-content>{s.title}</span> }))]}
                    />
                  )}
                  {opts.dims.length > 0 && (
                    <Pick
                      label={t("分组")}
                      value={groupBy}
                      onChange={setGroupBy}
                      options={[
                        { value: NONE, label: t("不分组") },
                        ...opts.dims.map((d) => ({
                          value: d,
                          label: <span data-user-content>{dimLabel(d)}</span>,
                        })),
                      ]}
                    />
                  )}
                  {opts.grains.length > 0 && (
                    <Pick
                      label={t("按日期")}
                      value={grain}
                      onChange={setGrain}
                      options={[
                        { value: NONE, label: t("不按日期") },
                        ...opts.grains.map((g: Grain) => ({
                          value: g,
                          label: GRAIN_LABEL[g],
                        })),
                      ]}
                    />
                  )}
                  <Pick
                    label={t("对比")}
                    value={compare}
                    onChange={setCompare}
                    options={[{ value: NONE, label: t("不对比") }, { value: "previous_period", label: t("和上一期比") }, ...(m.counterpart ? [{ value: "counterpart", label: t("和对照指标比") }] : [])]}
                  />
                  <Button onClick={() => void run()} disabled={busy || customBad} data-ontology-try-run>
                    {busy ? <Spinner aria-hidden className="size-3.5" /> : <Calculator />}
                    {busy ? t("正在实时查询…") : t("试算")}
                  </Button>
                </div>
                {!opened.published && <p className="m-0 text-caption text-ink-3">{t("这个指标还没发布：按草稿试算，Agent 发布后才用得到它。")}</p>}
                {problem && (
                  <ProblemNote
                    tone="error"
                    problems={[problem]}
                    def={def}
                    core={core}
                    onRetry={() => void run()}
                    extra={
                      problem.counterpart && onOpenMetric ? (
                        <Button size="sm" variant="secondary" className="self-start" onClick={() => onOpenMetric(problem.counterpart!.name)}>
                          {t("改用对照指标：{title}", {
                            title: problem.counterpart.title,
                          })}
                        </Button>
                      ) : undefined
                    }
                  />
                )}
                {result && <TryResult result={result} dimLabel={dimLabel} fmt={fmt} def={def} core={core} onRetry={() => void run()} />}
              </>
            )}
          </section>
        )}

        {/* 版本历史 */}
        <section className="flex flex-col gap-2">
          <h3 className="m-0 text-ui font-semibold text-ink">{t("版本历史")}</h3>
          <p className="m-0 text-caption text-ink-3">{t("怎么算变了（用的数据、过滤条件、分组、时区、币种），发布时版本号加 1；只改名字、说明、同义词不加。")}</p>
          {history === null ? null : !history.length ? (
            <p className="m-0 text-ui text-ink-3">{t("还没发布过。")}</p>
          ) : (
            <ol className="m-0 flex list-none flex-col p-0">
              {history.map((h) => (
                <li key={h.v} className="flex flex-wrap items-center gap-x-2 border-b border-divider py-2 text-ui last:border-b-0">
                  <span className="font-mono font-semibold text-ink">v{h.version}</span>
                  <span className="text-caption text-ink-3">
                    {[t("本体 v{v}", { v: h.v }), VERSION_KIND_LABEL[h.kind], nameOf(h.by)].filter(Boolean).join(" · ")} · <span title={formatFullTime(h.at)}>{formatListTime(h.at)}</span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
        <TechDetails
          rows={[
            { label: t("标识"), value: opened.name },
            { label: t("类型"), value: <span>{METRIC_TYPE_LABEL[m.type] ?? m.type}</span> },
            { label: t("公式"), value: m.type === "derived" ? (m.expr ?? "") : "" },
            { label: t("维度"), value: (m.dimensions ?? []).join(", ") },
            { label: t("显示为"), value: <span>{FORMAT_LABEL[m.format] ?? m.format}</span> },
            { label: t("归因"), value: m.attribution ? JSON.stringify(m.attribution) : "" },
          ]}
        >
          {measures.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1 p-0 text-caption" data-ontology-tech-measures>
              {measures.map((r) => (
                <li key={r.role + r.name} className="flex flex-wrap items-center gap-1">
                  <span className="text-ink-3">{r.role}</span>
                  <Code>{r.name}</Code>
                  {r.agg && <span className="text-ink-2">{r.agg}{r.property ? ` · ${r.property}` : ""} · {r.on}</span>}
                  {r.filter && <Code>{r.filter}</Code>}
                </li>
              ))}
            </ul>
          )}
        </TechDetails>
      </div>
    </Drawer>
  );
}

function Pick({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: ReactNode }[] }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-caption text-ink-3">
      {label}
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger size="sm" className="w-36" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}

/** 试算结果：口径说明行、截断 / 币种 / 部分来源出错的提示、结果表（分组、值、分子分母、上一期与变化）、合计 */
function TryResult({
  result: r,
  dimLabel,
  fmt,
  def,
  core,
  onRetry,
}: {
  result: MetricResult;
  dimLabel: (d: string) => string;
  fmt: (v: number | null | undefined, currency?: string) => string;
  def: OntologyDef;
  core: OntologyDef | null;
  onRetry: () => void;
}) {
  const ratio = r.metric.type === "ratio";
  const dims = r.groupBy;
  const hasPrev = r.rows.some((x) => x.previous !== undefined) || !!r.previous;
  const note = coverageNote(r);
  const multiCurrency = !!r.totals?.length;
  const warnings = r.warnings.filter((w, i) => !(note && i === 0 && r.truncated));
  return (
    <div className="flex flex-col gap-2" data-ontology-try-result>
      <p className="m-0 text-caption text-ink-3" data-ontology-try-caption>
        {resultCaption(r)}
      </p>
      {note && (
        <Alert variant="warning" data-ontology-truncated>
          <Info />
          <AlertDescription>{note}</AlertDescription>
        </Alert>
      )}
      {r.currencyWarning && (
        <Alert variant="warning">
          <Info />
          <AlertDescription>{t(r.currencyWarning.message, r.currencyWarning.params)}</AlertDescription>
        </Alert>
      )}
      <ProblemNote problems={sourceProblems(r.sourceErrors)} def={def} core={core} onRetry={onRetry} />
      {warnings.length > 0 && !r.sourceErrors?.length && (
        <ul className="m-0 list-disc pl-5 text-caption text-ink-3">
          {warnings.map((w, i) => (
            <li key={i}>{t(w.message, w.params)}</li>
          ))}
        </ul>
      )}
      <Table aria-label={t("试算结果")} containerClassName="rounded-lg border border-border-soft">
        <TableHeader className="sticky top-0 z-10 bg-surface-2">
          <TableRow>
            {dims.map((d) => (
              <TableHead key={d} data-user-content>
                {dimLabel(d)}
              </TableHead>
            ))}
            {multiCurrency && <TableHead>{t("币种")}</TableHead>}
            <TableHead className="text-right" data-user-content>
              {r.metric.title}
            </TableHead>
            {ratio && <TableHead className="text-right">{t("分子")}</TableHead>}
            {ratio && <TableHead className="text-right">{t("分母")}</TableHead>}
            {hasPrev && <TableHead className="text-right">{t("上一期")}</TableHead>}
            {hasPrev && <TableHead className="text-right">{t("变化")}</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {dims.length > 0 &&
            r.rows.map((row, i) => (
              <TableRow key={i}>
                {dims.map((d) => (
                  <TableCell key={d} data-user-content className="max-w-60 truncate">
                    {groupDisplay(d, row.group[d])}
                  </TableCell>
                ))}
                {multiCurrency && <TableCell>{row.currency ?? ""}</TableCell>}
                <TableCell className="text-right tabular-nums">{fmt(row.value, row.currency)}</TableCell>
                {ratio && <TableCell className="text-right tabular-nums text-ink-2">{formatNumber(row.numerator)}</TableCell>}
                {ratio && <TableCell className="text-right tabular-nums text-ink-2">{formatNumber(row.denominator)}</TableCell>}
                {hasPrev && <TableCell className="text-right tabular-nums text-ink-2">{fmt(row.previous, row.currency)}</TableCell>}
                {hasPrev && <TableCell className={cn("text-right tabular-nums", (row.change ?? 0) < 0 ? "text-err-fg" : "text-ink-2")}>{formatChange(row.change)}</TableCell>}
              </TableRow>
            ))}
          {dims.length > 0 && !r.rows.length && (
            <TableRow>
              <TableCell colSpan={dims.length + 5} className="text-ink-3">
                {t("这段期间没有数据。")}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
        <TableFooter>
          {(multiCurrency ? r.totals! : [r.total]).map((tot, i) => (
            <TableRow key={i} className="hover:bg-transparent">
              {dims.length > 0 && (
                <TableCell colSpan={dims.length} className="font-medium">
                  {t("合计")}
                </TableCell>
              )}
              {multiCurrency && <TableCell>{tot.currency ?? ""}</TableCell>}
              <TableCell className="text-right font-medium tabular-nums" data-ontology-try-total>
                {dims.length === 0 && <span className="mr-2 font-normal text-ink-3">{t("合计")}</span>}
                {fmt(tot.value, tot.currency)}
              </TableCell>
              {ratio && <TableCell className="text-right tabular-nums text-ink-2">{formatNumber(tot.numerator)}</TableCell>}
              {ratio && <TableCell className="text-right tabular-nums text-ink-2">{formatNumber(tot.denominator)}</TableCell>}
              {hasPrev && (
                <TableCell className="text-right tabular-nums text-ink-2">{r.previous ? fmt((multiCurrency ? r.previous.totals?.[i] : r.previous.total)?.value, tot.currency) : "—"}</TableCell>
              )}
              {hasPrev && (
                <TableCell className="text-right tabular-nums text-ink-2">
                  {r.previous ? formatChange(changeOf(tot.value, (multiCurrency ? r.previous.totals?.[i] : r.previous.total)?.value)) : "—"}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableFooter>
      </Table>
      {r.counterpart && (
        <p className="m-0 text-caption text-ink-2" data-ontology-counterpart>
          {r.counterpart.unavailable
            ? t("对照指标 {title}：{reason}", {
                title: r.counterpart.title,
                reason: t(r.counterpart.unavailable.message, r.counterpart.unavailable.params),
              })
            : t("对照指标 {title}（{perspective} v{version}）合计：{value}", {
                title: r.counterpart.title,
                perspective: PERSPECTIVE_LABEL[r.counterpart.perspective] ?? r.counterpart.perspective,
                version: r.counterpart.version,
                value: fmt(r.counterpart.total?.value),
              })}
        </p>
      )}
    </div>
  );
}

const changeOf = (now: number | null | undefined, prev: number | null | undefined) => (now === null || now === undefined || !prev ? null : (now - prev) / prev);
