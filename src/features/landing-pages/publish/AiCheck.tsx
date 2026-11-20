import { useState } from "react";
import { toast } from "sonner";
import { CircleAlert, CircleCheck, RefreshCw, Sparkles, Wand2 } from "lucide-react";
import type { LandingPageRecord } from "../../../../shared/landing-pages/api.ts";
import { isStale, scoreBand, type AiCheckKind } from "../../../../shared/landing-pages/seo.ts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { getLandingPage, optimizeLandingSeo, runLandingAiCheck } from "../api";
import { undoAiChange } from "./SeoSection";

const BAND_LABEL = { good: () => t("ai-check::好"), mid: () => t("ai-check::中"), low: () => t("ai-check::差") };
const BAND_TONE = { good: "text-ok-fg bg-ok-bg", mid: "text-warn-fg bg-warn-bg", low: "text-err-fg bg-err-bg" };
const KIND_LABEL: Record<AiCheckKind, () => string> = { seo: () => t("搜索引擎（SEO）"), geo: () => t("AI 搜索（GEO）") };

/**
 * AI 体检（设计 §2）：SEO 与 AI 搜索（GEO）两项，各自的分数（≥80 好 / ≥50 中）、问题与建议；结果按草稿哈希判断过时（页面改过了），
 * 「重新体检」只重跑过时的那项；两项各自在跑、各自出错、各自重试。「一键优化」= 发布时注入的修补（替代文字、结构化数据、viewport、语言标记，不改看得到的内容）
 * + 可选的在页面末尾插入常见问题区块；都是可撤回的 AI 改动。关闭收录时整块不显示（调用方判断）。
 */
export function AiCheck({ record, canEdit, onRecord }: { record: LandingPageRecord; canEdit: boolean; onRecord: (r: LandingPageRecord) => void }) {
  const results = record.settings.aiCheck;
  const [running, setRunning] = useState<Record<AiCheckKind, boolean>>({ seo: false, geo: false });
  const [errors, setErrors] = useState<Record<AiCheckKind, string>>({ seo: "", geo: "" });
  const [optimizing, setOptimizing] = useState(false);
  const stale = { seo: isStale(results.seo, record.draftHash), geo: isStale(results.geo, record.draftHash) };
  const anyRunning = running.seo || running.geo;
  const run = async (kinds: AiCheckKind[]) => {
    if (!kinds.length) return;
    setRunning((r) => ({ ...r, ...Object.fromEntries(kinds.map((k) => [k, true])) }));
    setErrors((e) => ({ ...e, ...Object.fromEntries(kinds.map((k) => [k, ""])) }));
    // 两项分开发：一项出错不影响另一项
    await Promise.all(
      kinds.map(async (k) => {
        try {
          await runLandingAiCheck(record.id, [k]);
          // 跑的这半分钟里设置可能改过：取一次最新的记录（不拿发起时的旧记录去盖）
          onRecord(await getLandingPage(record.id));
        } catch (e) {
          setErrors((x) => ({ ...x, [k]: (e as Error).message }));
        } finally {
          setRunning((r) => ({ ...r, [k]: false }));
        }
      }),
    );
  };
  const never = !results.seo && !results.geo;
  const staleKinds = (["seo", "geo"] as AiCheckKind[]).filter((k) => stale[k] || !results[k]);
  const fixes = record.settings.seoFixes;
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4" data-lp-ai-check aria-label={t("AI 体检")}>
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-[14rem] flex-1">
          <h3 className="m-0 text-ui font-medium text-ink">{t("AI 体检")}</h3>
          <p className="m-0 mt-0.5 text-caption text-ink-3">{t("搜索引擎与 AI 搜索（SEO / GEO）各看一遍，给出可以一键优化的问题。")}</p>
        </div>
        {canEdit && !never && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {staleKinds.length > 0 && (
              <Button variant="secondary" size="sm" disabled={anyRunning} onClick={() => void run(staleKinds)} data-lp-ai-check-rerun>
                <RefreshCw />
                {t("重新体检")}
              </Button>
            )}
            <Button size="sm" disabled={anyRunning || optimizing} onClick={() => setOptimizing(true)} data-lp-ai-optimize>
              <Wand2 />
              {t("一键优化")}
            </Button>
          </div>
        )}
      </div>
      {never && !anyRunning ? (
        <div className="flex flex-col items-start gap-2 rounded-md bg-surface-2 px-3 py-3" data-lp-ai-check-empty>
          <p className="m-0 text-caption text-ink-2">{t("AI 读一遍现在的草稿：标题层级、图片替代文字、结构化数据，以及 AI 搜索能不能直接引用这页。大约半分钟。")}</p>
          {canEdit ? (
            <Button size="sm" onClick={() => void run(["seo", "geo"])} data-lp-ai-check-start>
              <Sparkles />
              {t("开始体检")}
            </Button>
          ) : (
            <p className="m-0 text-caption text-ink-3">{t("要编辑权限才能体检。")}</p>
          )}
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-3">
          {(["seo", "geo"] as AiCheckKind[]).map((k) => (
            <KindBlock key={k} kind={k} record={record} running={running[k]} error={errors[k]} stale={stale[k]} canEdit={canEdit} onRun={() => void run([k])} />
          ))}
        </div>
      )}
      {fixes && (
        <p className="m-0 flex items-start gap-1.5 border-t border-divider pt-3 text-caption text-ink-2" data-lp-ai-fixes>
          <CircleCheck aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ok-fg" />
          {t("已做一键优化，发布时补上：{items}。", { items: fixItems(fixes).join(t("list-sep::、")) || t("没有需要补的") })}
        </p>
      )}
      <OptimizeDialog open={optimizing} onOpenChange={setOptimizing} record={record} onRecord={onRecord} />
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

function KindBlock({ kind, record, running, error, stale, canEdit, onRun }: { kind: AiCheckKind; record: LandingPageRecord; running: boolean; error: string; stale: boolean; canEdit: boolean; onRun: () => void }) {
  const r = record.settings.aiCheck[kind];
  const band = r ? scoreBand(r.score) : null;
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t border-divider pt-3 first:border-t-0 first:pt-0" data-lp-ai-kind={kind} data-stale={stale || undefined}>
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
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-caption text-err-fg">
          <span className="min-w-0 flex-1">{t("这一项没做完：{error}", { error })}</span>
          {canEdit && (
            <Button size="sm" variant="secondary" onClick={onRun}>
              {t("重试")}
            </Button>
          )}
        </div>
      ) : running && !r ? (
        <Skeleton className="h-12" />
      ) : !r ? (
        <p className="m-0 text-caption text-ink-3">{t("还没体检这一项。")}</p>
      ) : (
        <>
          {stale && (
            <div className="flex flex-wrap items-center gap-2 rounded-md bg-warn-bg px-2.5 py-1.5 text-caption text-warn-fg" data-lp-ai-stale>
              <span className="min-w-0 flex-1">{t("页面改过了，这是对之前那版的体检结果。")}</span>
              {canEdit && (
                <Button size="sm" variant="ghost" disabled={running} onClick={onRun}>
                  {t("只重跑这项")}
                </Button>
              )}
            </div>
          )}
          {kind === "seo" && record.settings.aiCheck.seo && <SeoFindings r={record.settings.aiCheck.seo} />}
          {kind === "geo" && record.settings.aiCheck.geo && <GeoFindings r={record.settings.aiCheck.geo} />}
        </>
      )}
    </div>
  );
}

const SEV_ICON = { high: "text-err-fg", medium: "text-warn-fg", low: "text-ink-4" } as const;

function SeoFindings({ r }: { r: NonNullable<LandingPageRecord["settings"]["aiCheck"]["seo"]> }) {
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

function GeoFindings({ r }: { r: NonNullable<LandingPageRecord["settings"]["aiCheck"]["geo"]> }) {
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

/** 一键优化：说清会做什么（不改看得到的内容），常见问题区块是可选的（会改页面，默认不勾） */
function OptimizeDialog({ open, onOpenChange, record, onRecord }: { open: boolean; onOpenChange: (v: boolean) => void; record: LandingPageRecord; onRecord: (r: LandingPageRecord) => void }) {
  const [faq, setFaq] = useState(false);
  const [busy, setBusy] = useState(false);
  const geo = record.settings.aiCheck.geo;
  const faqReady = !!geo && !isStale(geo, record.draftHash) && geo.faq.length > 0;
  const submit = async () => {
    setBusy(true);
    try {
      const r = await optimizeLandingSeo(record.id, faq && faqReady);
      onRecord(r.record);
      onOpenChange(false);
      setFaq(false);
      toast.success(r.revisions.length > 1 ? t("优化好了：发布时补上修补，页面末尾加了常见问题") : t("优化好了：发布时补上修补"), {
        action: { label: t("撤回"), onClick: () => void undoAiChange(r.record, r.revisions.map((x) => x.rev), onRecord) },
        duration: 10_000,
      });
    } catch (e) {
      toast.error((e as Error).message);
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
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("取消")}
          </Button>
          <Button disabled={busy} onClick={() => void submit()} data-lp-ai-optimize-confirm>
            {busy && <Spinner className="size-3.5" />}
            {busy ? t("AI 正在优化…") : t("开始优化")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
