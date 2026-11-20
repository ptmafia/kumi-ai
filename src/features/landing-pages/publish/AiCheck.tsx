import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CircleAlert, CircleCheck, RefreshCw, Sparkles, Undo2, Wand2 } from "lucide-react";
import type { LandingPageAiCheck, LandingPageRecord } from "../../../../shared/landing-pages/api.ts";
import { scoreBand, type AiCheckGeo, type AiCheckKind, type AiCheckSeo, type AiTask, type AiTaskOp } from "../../../../shared/landing-pages/seo.ts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { getLandingPage, landingAiCheck, landingSeoAiWrite, optimizeLandingSeo, runLandingAiCheck, undoLandingRevisions } from "../api";

const BAND_LABEL = { good: () => t("ai-check::好"), mid: () => t("ai-check::中"), low: () => t("ai-check::差") };
const BAND_TONE = { good: "text-ok-fg bg-ok-bg", mid: "text-warn-fg bg-warn-bg", low: "text-err-fg bg-err-bg" };
const KIND_LABEL: Record<AiCheckKind, () => string> = { seo: () => t("搜索引擎（SEO）"), geo: () => t("AI 搜索（GEO）") };
const POLL_MS = 1500;

/** 撤回 AI 改动（几笔一起撤，服务端从后往前逐笔换回）；中途被别处的改动打断时如实说撤了几笔，并换上最新记录 */
export async function undoAiChange(record: LandingPageRecord, revs: number[], onRecord: (r: LandingPageRecord) => void): Promise<void> {
  try {
    onRecord(await undoLandingRevisions(record.id, revs));
    toast.success(t("已撤回"));
  } catch (e) {
    toast.error((e as Error).message);
    // 撤了一部分（undo_partial）或被拒：页面以服务端为准
    onRecord(await getLandingPage(record.id).catch(() => record));
  }
}

/** 这笔任务做成的改动现在还能不能撤（没撤过、之后没有别的改动） */
export const undoableRevs = (task: AiTask | undefined, record: LandingPageRecord): number[] | null => {
  if (!task || task.status !== "done" || task.undone || !task.revisions?.length) return null;
  const revs = task.revisions.map((r) => r.rev);
  return Math.max(...revs) === record.draftRev ? revs : null;
};

export type SeoAi = {
  state: LandingPageAiCheck | null;
  running: (op: AiTaskOp) => boolean;
  start: (op: AiTaskOp, o?: { kinds?: AiCheckKind[]; faq?: boolean }) => Promise<void>;
};

const DONE_TEXT: Record<AiTaskOp, () => string> = {
  write: () => t("AI 写好了标题、描述和关键词"),
  check: () => t("AI 体检做完了"),
  optimize: () => t("优化好了：发布时补上修补"),
};

/**
 * 发布页 SEO 页签里 AI 后台任务的状态（AI 写、AI 体检、一键优化）：取 GET …/ai-check，有任务在跑时每 1.5 秒再取一次；
 * 看着某个任务从「进行中」变成做完 / 失败时提示（做成了改动的带「撤回」），并取一次最新的记录。离开再回来，状态与「撤回」都还在（存在服务端）。
 */
export function useSeoAi(record: LandingPageRecord, onRecord: (r: LandingPageRecord) => void): SeoAi {
  const [state, setState] = useState<LandingPageAiCheck | null>(null);
  const seen = useRef<Partial<Record<AiTaskOp, string>>>({});
  const recordRef = useRef(record);
  recordRef.current = record;
  const gen = useRef(0);
  const load = useCallback(async () => {
    const mine = ++gen.current;
    const s = await landingAiCheck(record.id).catch(() => null);
    if (!s || mine !== gen.current) return;
    setState(s);
    // 刚刚看着在跑、现在结束了的：提示并换上最新记录
    let changed = false;
    for (const op of ["write", "check", "optimize"] as AiTaskOp[]) {
      const tk = s.tasks[op];
      const was = seen.current[op];
      seen.current[op] = tk ? `${tk.id}:${tk.status}` : undefined;
      if (!tk || !was || was !== `${tk.id}:running` || tk.status === "running") continue;
      changed = true;
      if (tk.status === "failed") toast.error(tk.error || t("AI 没做完，请重试"));
      else {
        const revs = tk.revisions?.map((r) => r.rev) ?? [];
        const desc = tk.notes?.join(" ") || undefined;
        if (revs.length)
          toast.success(op === "optimize" && revs.length > 1 ? t("优化好了：发布时补上修补，页面末尾加了常见问题") : DONE_TEXT[op](), {
            description: desc,
            duration: 10_000,
            action: { label: t("撤回"), onClick: () => void undoAiChange(recordRef.current, revs, onRecord) },
          });
        else toast.success(DONE_TEXT[op](), { description: desc });
      }
    }
    if (changed) onRecord(await getLandingPage(record.id).catch(() => recordRef.current));
  }, [record.id, onRecord]);
  useEffect(() => void load(), [load, record.draftHash, record.updatedAt]);
  const anyRunning = !!state && Object.values(state.tasks).some((x) => x?.status === "running");
  useEffect(() => {
    if (!anyRunning) return;
    const h = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(h);
  }, [anyRunning, load]);
  const start = useCallback(
    async (op: AiTaskOp, o: { kinds?: AiCheckKind[]; faq?: boolean } = {}) => {
      try {
        const r = op === "write" ? await landingSeoAiWrite(record.id) : op === "check" ? await runLandingAiCheck(record.id, o.kinds) : await optimizeLandingSeo(record.id, !!o.faq);
        seen.current[op] = `${r.task.id}:running`;
        setState((s) => (s ? { ...s, tasks: { ...s.tasks, [op]: r.task } } : s));
        await load();
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [record.id, load],
  );
  return { state, running: (op) => state?.tasks[op]?.status === "running", start };
}

/**
 * AI 体检（设计 §2）：SEO 与 AI 搜索（GEO）两项，各自的分数（≥80 好 / ≥50 中）、问题与建议；结果按草稿哈希判断过时（页面改过了），
 * 「重新体检」只重跑过时的那项。都在后台跑：发起后显示进行中，离开再回来能看到结果。「一键优化」= 发布时注入的修补（替代文字、结构化数据、viewport、语言标记，不改看得到的内容）
 * + 可选的在页面末尾插入常见问题区块；都是可撤回的 AI 改动（做完后这里留着「撤回」，直到之后有别的改动）。关闭收录时整块不显示（调用方判断）。
 */
export function AiCheck({ record, canEdit, onRecord, ai }: { record: LandingPageRecord; canEdit: boolean; onRecord: (r: LandingPageRecord) => void; ai: SeoAi }) {
  const [optimizing, setOptimizing] = useState(false);
  const st = ai.state;
  const check = st?.tasks.check;
  const checking = check?.status === "running";
  const runningKinds = new Set<AiCheckKind>(checking ? (check?.kinds ?? ["seo", "geo"]) : []);
  const results = st?.results ?? {};
  const stale = st?.stale ?? { seo: false, geo: false };
  const optimizeTask = st?.tasks.optimize;
  const optimizeRunning = optimizeTask?.status === "running";
  const never = !!st && !results.seo && !results.geo;
  const staleKinds = (["seo", "geo"] as AiCheckKind[]).filter((k) => stale[k] || !results[k]);
  const fixes = record.settings.seoFixes;
  const optRevs = undoableRevs(optimizeTask, record);
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4" data-lp-ai-check aria-label={t("AI 体检")} aria-busy={checking || optimizeRunning || undefined}>
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-[14rem] flex-1">
          <h3 className="m-0 text-ui font-medium text-ink">{t("AI 体检")}</h3>
          <p className="m-0 mt-0.5 text-caption text-ink-3">{t("搜索引擎与 AI 搜索（SEO / GEO）各看一遍，给出可以一键优化的问题。")}</p>
        </div>
        {canEdit && st && !never && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {staleKinds.length > 0 && (
              <Button variant="secondary" size="sm" disabled={checking} onClick={() => void ai.start("check", { kinds: staleKinds })} data-lp-ai-check-rerun>
                <RefreshCw />
                {t("重新体检")}
              </Button>
            )}
            <Button size="sm" disabled={checking || optimizeRunning} onClick={() => setOptimizing(true)} data-lp-ai-optimize>
              {optimizeRunning ? <Spinner className="size-3.5" /> : <Wand2 />}
              {optimizeRunning ? t("AI 正在优化…") : t("一键优化")}
            </Button>
          </div>
        )}
      </div>
      {!st ? (
        <Skeleton className="h-16" />
      ) : never && !checking ? (
        <div className="flex flex-col items-start gap-2 rounded-md bg-surface-2 px-3 py-3" data-lp-ai-check-empty>
          <p className="m-0 text-caption text-ink-2">{t("AI 读一遍现在的草稿：标题层级、图片替代文字、结构化数据，以及 AI 搜索能不能直接引用这页。大约半分钟。")}</p>
          {check?.status === "failed" && (
            <p role="alert" className="m-0 text-caption text-err-fg">
              {t("上次体检没做完：{error}", { error: check.error ?? "" })}
            </p>
          )}
          {canEdit ? (
            <Button size="sm" onClick={() => void ai.start("check", { kinds: ["seo", "geo"] })} data-lp-ai-check-start>
              <Sparkles />
              {t("开始体检")}
            </Button>
          ) : (
            <p className="m-0 text-caption text-ink-3">{t("要编辑权限才能体检。")}</p>
          )}
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-3">
          {check?.status === "failed" && (
            <p role="alert" className="m-0 text-caption text-err-fg">
              {t("上次体检没做完：{error}", { error: check.error ?? "" })}
            </p>
          )}
          {check?.status === "done" && !!check.notes?.length && <p className="m-0 text-caption text-warn-fg">{check.notes.join(" ")}</p>}
          {(["seo", "geo"] as AiCheckKind[]).map((k) => (
            <KindBlock key={k} kind={k} seo={results.seo} geo={results.geo} running={runningKinds.has(k)} stale={stale[k]} canEdit={canEdit} onRun={() => void ai.start("check", { kinds: [k] })} />
          ))}
        </div>
      )}
      {(fixes || optimizeTask?.status === "failed" || (optimizeTask?.status === "done" && !!optimizeTask.notes?.length)) && (
        <div className="flex flex-col gap-1.5 border-t border-divider pt-3" data-lp-ai-fixes>
          {fixes && (
            <div className="flex items-start gap-1.5 text-caption text-ink-2">
              <CircleCheck aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ok-fg" />
              <span className="min-w-0 flex-1">{t("已做一键优化，发布时补上：{items}。", { items: fixItems(fixes).join(t("list-sep::、")) || t("没有需要补的") })}</span>
              {canEdit && optRevs && (
                <Button variant="ghost" size="sm" onClick={() => void undoAiChange(record, optRevs, onRecord)} data-lp-ai-optimize-undo>
                  <Undo2 />
                  {t("撤回")}
                </Button>
              )}
            </div>
          )}
          {optimizeTask?.status === "done" && !!optimizeTask.notes?.length && <p className="m-0 text-caption text-warn-fg">{optimizeTask.notes.join(" ")}</p>}
          {optimizeTask?.status === "failed" && (
            <p role="alert" className="m-0 text-caption text-err-fg">
              {t("一键优化没做完：{error}", { error: optimizeTask.error ?? "" })}
            </p>
          )}
        </div>
      )}
      <OptimizeDialog open={optimizing} onOpenChange={setOptimizing} geo={results.geo && !stale.geo ? results.geo : undefined} onStart={(faq) => ai.start("optimize", { faq })} />
    </section>
  );
}

/** 一键优化补了哪些（只列有的） */
function fixItems(f: NonNullable<LandingPageRecord["settings"]["seoFixes"]>): string[] {
  const alts = f.altFixes.filter((x) => x.alt).length;
  return [
    alts ? t("{n} 处替代文字", { n: alts }) : "",
    f.jsonLd.length ? t("{n} 段结构化数据", { n: f.jsonLd.length }) : "",
    f.addViewport ? t("移动端适配标记") : "",
    f.htmlLang ? t("页面语言标记") : "",
  ].filter(Boolean);
}

function KindBlock({ kind, seo, geo, running, stale, canEdit, onRun }: { kind: AiCheckKind; seo?: AiCheckSeo; geo?: AiCheckGeo; running: boolean; stale: boolean; canEdit: boolean; onRun: () => void }) {
  const r = kind === "seo" ? seo : geo;
  const band = r ? scoreBand(r.score) : null;
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t border-divider pt-3 first:border-t-0 first:pt-0" data-lp-ai-kind={kind} data-stale={(stale && !running) || undefined} data-running={running || undefined}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 text-ui font-medium text-ink">{KIND_LABEL[kind]()}</span>
        {running ? (
          <span className="flex items-center gap-1.5 text-caption text-ink-3">
            <Spinner className="size-3.5" />
            {t("体检中…")}
          </span>
        ) : (
          r &&
          band && (
            <span className={cn("rounded-full px-2 py-0.5 text-caption font-medium tabular-nums", BAND_TONE[band])} data-lp-ai-score={r.score}>
              {r.score} · {BAND_LABEL[band]()}
            </span>
          )
        )}
      </div>
      {running && !r ? (
        <Skeleton className="h-12" />
      ) : !r ? (
        <p className="m-0 text-caption text-ink-3">{t("还没体检这一项。")}</p>
      ) : (
        <>
          {stale && !running && (
            <div className="flex flex-wrap items-center gap-2 rounded-md bg-warn-bg px-2.5 py-1.5 text-caption text-warn-fg" data-lp-ai-stale>
              <span className="min-w-0 flex-1">{t("页面改过了，这是对之前那版的体检结果。")}</span>
              {canEdit && (
                <Button size="sm" variant="ghost" onClick={onRun}>
                  {t("只重跑这项")}
                </Button>
              )}
            </div>
          )}
          {kind === "seo" && seo && <SeoFindings r={seo} />}
          {kind === "geo" && geo && <GeoFindings r={geo} />}
        </>
      )}
    </div>
  );
}

const SEV_ICON = { high: "text-err-fg", medium: "text-warn-fg", low: "text-ink-4" } as const;

function SeoFindings({ r }: { r: AiCheckSeo }) {
  if (!r.issues.length)
    return (
      <p className="m-0 flex items-center gap-1.5 text-caption text-ink-2">
        <CircleCheck aria-hidden className="size-3.5 text-ok-fg" />
        {t("没有发现明显问题。")}
      </p>
    );
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {r.issues.map((i, n) => (
        <li key={n} className="flex min-w-0 items-start gap-2">
          <CircleAlert aria-hidden className={cn("mt-0.5 size-4 shrink-0", SEV_ICON[i.severity])} />
          <div className="min-w-0 flex-1">
            <div className="text-ui text-ink">{i.message}</div>
            {i.suggestion && <div className="text-caption text-ink-3">{i.suggestion}</div>}
          </div>
        </li>
      ))}
    </ul>
  );
}

function GeoFindings({ r }: { r: AiCheckGeo }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {r.pageSummary && (
        <p className="m-0 border-l-2 border-border-strong pl-3 text-caption text-ink-2">
          <span className="text-ink-3">{t("AI 搜索会这样概括这页：")}</span>
          {r.pageSummary}
        </p>
      )}
      {r.recommendations.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {r.recommendations.map((i, n) => (
            <li key={n} className="flex min-w-0 items-start gap-2">
              <CircleAlert aria-hidden className={cn("mt-0.5 size-4 shrink-0", i.priority === "high" ? "text-err-fg" : "text-warn-fg")} />
              <div className="min-w-0 flex-1">
                <div className="text-ui text-ink">{i.title}</div>
                {i.description && <div className="text-caption text-ink-3">{i.description}</div>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="m-0 text-caption text-ink-3">{t("已准备好 {faq} 组常见问题、{ld} 段结构化数据，「一键优化」时用上。", { faq: r.faq.length, ld: r.jsonLd.length })}</p>
    </div>
  );
}

/** 一键优化：说清会做什么（不改看得到的内容），常见问题区块是可选的（会改页面，默认不勾）；确认即在后台开始，对话框关掉 */
function OptimizeDialog({ open, onOpenChange, geo, onStart }: { open: boolean; onOpenChange: (v: boolean) => void; geo?: AiCheckGeo; onStart: (faq: boolean) => Promise<void> }) {
  const [faq, setFaq] = useState(false);
  const [busy, setBusy] = useState(false);
  const faqReady = !!geo && geo.faq.length > 0;
  const submit = async () => {
    setBusy(true);
    try {
      await onStart(faq && faqReady);
      onOpenChange(false);
      setFaq(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{t("一键优化")}</DialogTitle>
          <DialogDescription>{t("AI 按页面内容生成修补，发布时加进页面头部，不改访客看得到的内容；做完可以撤回。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-ui text-ink-2">
            <li>{t("给缺替代文字的图片补上替代文字（你写过的不动）")}</li>
            <li>{t("结构化数据：商品 / 服务等主体信息{faq}", { faq: geo?.faq.length ? t("、常见问题") : "" })}</li>
            <li>{t("缺了的话补上移动端适配标记与页面语言标记")}</li>
          </ul>
          <div className="flex items-start gap-2 rounded-md border border-border-soft px-3 py-2">
            <Checkbox id="lp-opt-faq" checked={faq && faqReady} disabled={!faqReady || busy} onCheckedChange={(v) => setFaq(v === true)} className="mt-0.5" />
            <div className="min-w-0">
              <Label htmlFor="lp-opt-faq" className={cn("text-ui", faqReady ? "text-ink" : "text-ink-3")}>
                {t("在页面末尾插入常见问题区块")}
              </Label>
              <p className="m-0 text-caption text-ink-3">
                {faqReady ? t("用 AI 体检整理的 {n} 组问答；会改页面内容，可以在编辑器里再调。", { n: geo!.faq.length }) : t("先做 AI 体检（AI 搜索这项），有整理好的问答时才能插入。")}
              </p>
            </div>
          </div>
          <p className="m-0 text-caption text-ink-3">{t("在后台进行，大约半分钟；可以先离开，回来在这里看结果。")}</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("取消")}
          </Button>
          <Button disabled={busy} onClick={() => void submit()} data-lp-ai-optimize-confirm>
            {busy && <Spinner className="size-3.5" />}
            {t("开始优化")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
