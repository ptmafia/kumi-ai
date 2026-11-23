import { useEffect, useRef, useState } from "react";
import { Check, Eye, ExternalLink, RotateCcw, Sparkles, SquareSplitHorizontal, TriangleAlert } from "lucide-react";
import type { BlockSuggestionsDetails, SuggestionState } from "../../../../../shared/landing-pages/block-suggestions.ts";
import { LP_EDITOR_DATA_LAYER } from "@/app/routes";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { landingSuggestionStates } from "../../api";
import { useSuggestionHost } from "./suggestionHost";
import { useAbTestHost } from "@/features/abtests/host";
import { changesSummary, evidenceCompare, evidenceHead, evidenceLine, sourceLine } from "./suggestionText";

/**
 * 对话里的区块数据建议卡（lp_block_suggest 的结果，计划 2026-11-22-ptengine-native Task 16；静态稿 p2-03）：
 * 2–3 条诊断，每条带证据（区块、指标、与全页或上一版比——数字由服务端从区块数据里取）、改动摘要；三个动作——
 * 「看改动」在画布上面的只读预览层里逐处强调（不写草稿、不动撤销历史）、「采用」一笔可撤回修订（toast「已改 · 撤回」）；
 * 「做成 A/B 测试」（拿不准就先测）：新建测试，版本 B 预填这条建议的改动、名称与假设取自这条建议，建好切到版本 B（第 3 期，abtests/host.ts）。
 * 证据行悬停：在画布上描出那一块。
 * 状态从服务端取（刷新、换设备一样）：已采用（可撤回）/ 已撤回（可再采用）/ 碰到的块改过了（按现在的内容重新给建议）。不会自动发布。
 * 在会话页（没有打开的编辑器）只给「在编辑器里打开」。
 */
export function BlockSuggestionsCard({ stepId, details, onAsk, canEdit }: { stepId: string; details: BlockSuggestionsDetails; onAsk?: (text: string) => void; canEdit: boolean }) {
  const host = useSuggestionHost();
  const inEditor = !!host && host.pageId === details.pageId;
  const ab = useAbTestHost();
  const abHere = inEditor && !!ab && ab.pageId === details.pageId ? ab : null;
  const [states, setStates] = useState<Map<string, SuggestionState> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const rev = inEditor ? host.rev : 0;
  const tick = inEditor ? host.tick : 0;
  // 状态随草稿修订号变（自动保存很频繁）：停 600ms 再取，卡片动作（tick）立即取
  const lastTick = useRef(tick);
  useEffect(() => {
    let alive = true;
    const now = lastTick.current !== tick || states === null;
    lastTick.current = tick;
    const timer = setTimeout(
      () =>
        landingSuggestionStates(details.pageId, details.sessionId, stepId).then(
          (r) => alive && setStates(new Map(r.states.map((s) => [s.key, s]))),
          () => alive && setStates((cur) => cur ?? new Map()),
        ),
      now ? 0 : 600,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [details.pageId, details.sessionId, stepId, rev, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const previewing = inEditor && host.preview?.stepId === stepId ? host.preview.suggestion.key : null;
  const blocked = inEditor ? host.blocked : null;
  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section data-lp-suggestions={stepId} aria-label={t("区块数据建议")} className="flex w-full min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface px-4 py-3">
      <header className="flex min-w-0 items-start gap-2">
        <Sparkles aria-hidden className="mt-0.5 size-4 shrink-0 text-accent-ink" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="m-0 text-ui font-medium text-ink">{t("区块数据建议")}</h3>
          <p className="m-0 text-caption break-words text-ink-3">{sourceLine(details)}</p>
        </div>
      </header>
      <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
        {details.suggestions.map((s, i) => {
          const st = states?.get(s.key);
          const status = st?.status ?? "open";
          const isPreviewing = previewing === s.key;
          return (
            <li
              key={s.key}
              data-lp-suggestion={s.key}
              data-status={states ? status : "loading"}
              className={cn("flex min-w-0 flex-col gap-1.5 rounded-md border px-3 py-2.5", isPreviewing ? "border-accent-ink bg-accent-soft" : status === "adopted" ? "border-border-soft bg-ok-bg" : "border-border-soft bg-surface-2")}
            >
              <div className="flex min-w-0 items-start gap-2">
                <span aria-hidden className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-surface text-micro font-medium text-ink-2 tabular-nums">
                  {i + 1}
                </span>
                <p data-user-content className="m-0 min-w-0 flex-1 text-ui font-medium break-words text-ink">
                  {s.title}
                </p>
              </div>
              {s.evidence.length > 0 && (
                <ul className="m-0 flex list-none flex-col gap-0.5 pl-7" aria-label={t("证据")}>
                  {s.evidence.map((e, j) => {
                    const cmp = evidenceCompare(e);
                    return (
                      <li
                        key={j}
                        className={cn("rounded-xs text-caption break-words text-ink-2", inEditor && e.block && "-mx-1 px-1 hover:bg-hover")}
                        data-lp-evidence
                        onMouseEnter={inEditor && e.block ? () => host.highlightBlock(e.block!.id) : undefined}
                        onMouseLeave={inEditor && e.block ? () => host.highlightBlock(null) : undefined}
                      >
                        <span className="sr-only">{evidenceLine(e)}</span>
                        <span aria-hidden>
                          {j === 0 && <span className="text-ink-3">{t("证据：")}</span>}
                          <span className="tabular-nums">{evidenceHead(e)}</span>
                          {cmp && <span className="text-ink-3 tabular-nums">{t("，{compare}", { compare: cmp })}</span>}
                          {e.lowSample && <span className="text-warn-fg">{t("（样本少，仅供参考）")}</span>}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {s.why && (
                <p data-user-content className="m-0 pl-7 text-caption break-words text-ink-3">
                  {s.why}
                </p>
              )}
              <p className="m-0 pl-7 text-caption break-words text-ink-2" data-lp-suggestion-changes>
                {changesSummary(s.changes)}
              </p>
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 pt-0.5 pl-7">
                {!states ? (
                  <Spinner className="size-3.5" label={t("正在载入…")} />
                ) : abHere?.inB ? (
                  // 正在看版本 B：建议是给原版的，只写状态（评审 I6）
                  <p className="m-0 flex items-center gap-1 text-caption text-ink-3" data-lp-suggestion-inb>
                    <SquareSplitHorizontal aria-hidden className="size-3.5 shrink-0 text-accent-ink" />
                    {abHere.active?.origin === `lpbs:${stepId}:${s.key}` ? t("现在的版本 B 就是按这条建议做的") : status === "adopted" ? t("已采用到原版") : t("建议是给原版的：切回原版再看改动或采用")}
                  </p>
                ) : !inEditor ? (
                  status === "adopted" ? (
                    <AdoptedNote rev={st?.rev} />
                  ) : (
                    <Button size="sm" variant="secondary" onClick={() => go({ name: "landingPageEdit", id: details.pageId, section: LP_EDITOR_DATA_LAYER })} data-lp-suggestion-open>
                      <ExternalLink />
                      {t("在编辑器里打开")}
                    </Button>
                  )
                ) : status === "adopted" ? (
                  <>
                    <AdoptedNote rev={st?.rev} />
                    {canEdit && st?.rev !== undefined && (
                      <Button size="sm" variant="ghost" disabled={!!blocked || busy !== null} title={blocked ?? undefined} onClick={() => void act(s.key, () => host.undo(st.rev!))} data-lp-suggestion-undo>
                        <RotateCcw />
                        {t("undo::撤回")}
                      </Button>
                    )}
                  </>
                ) : status === "stale" ? (
                  <div className="flex min-w-0 flex-col items-start gap-1.5">
                    <p className="m-0 flex items-start gap-1 text-caption break-words text-warn-fg" data-lp-suggestion-stale>
                      <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                      {t("建议之后这些地方被改过了：{blocks}。这条是按旧内容写的。", { blocks: (st?.staleBlocks ?? []).join(t("、")) })}
                    </p>
                    {canEdit && (inEditor || onAsk) && (
                      <Button size="sm" variant="secondary" disabled={inEditor && !!blocked} onClick={() => (inEditor ? host.askAgain(t("按现在的内容重新给区块数据建议")) : onAsk!(t("按现在的内容重新给区块数据建议")))} data-lp-suggestion-redo>
                        {t("按现在的内容重新给建议")}
                      </Button>
                    )}
                  </div>
                ) : canEdit ? (
                  <>
                    {status === "undone" && <span className="text-caption text-ink-3">{t("已撤回，可以再采用")}</span>}
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-pressed={isPreviewing}
                      aria-busy={host.opening === s.key || undefined}
                      disabled={!!blocked || busy !== null}
                      title={blocked ?? undefined}
                      onClick={() => (isPreviewing ? host.endPreview() : void host.startPreview(stepId, details, s.key))}
                      data-lp-suggestion-preview
                    >
                      {host.opening !== s.key && <Eye />}
                      {host.opening === s.key ? <Spinner className="size-3" /> : null}
                      {isPreviewing ? t("退出对照") : t("看改动")}
                    </Button>
                    <Button size="sm" disabled={!!blocked || busy !== null} title={blocked ?? undefined} onClick={() => void act(s.key, () => host.adopt(stepId, details, s.key))} data-lp-suggestion-adopt>
                      {busy === s.key ? <Spinner className="size-3" /> : <Check />}
                      {t("采用")}
                    </Button>
                    {abHere && <MakeAbTest ab={abHere} origin={`lpbs:${stepId}:${s.key}`} onMake={() => abHere.makeFromSuggestion(details.sessionId, stepId, s.key)} />}
                  </>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      <p className="m-0 border-t border-divider pt-2 text-micro text-ink-3">{t("用 Kumi 的模型读 Ptengine 的原始数据，不消耗 Ptengine 的 AI 额度。采用后可以撤回，不会自动发布。")}</p>
    </section>
  );
}

function AdoptedNote({ rev }: { rev?: number }) {
  return (
    <span className="flex items-center gap-1 text-caption text-ok-fg" data-lp-suggestion-adopted>
      <Check aria-hidden className="size-3.5" />
      {rev !== undefined ? t("已采用 · 修订 r{rev}", { rev }) : t("已采用")}
    </span>
  );
}

/**
 * 「做成 A/B 测试」：这一页还没有没结束的测试时新建（前提不满足时由宿主弹出原因与同一个按钮）；已经由这条建议做成了——「打开版本 B」；
 * 已经有别的测试（同一页同时只能有一个）——给「打开现在的 A/B 测试」，不放点不了的按钮。
 */
function MakeAbTest({ ab, origin, onMake }: { ab: NonNullable<ReturnType<typeof useAbTestHost>>; origin: string; onMake: () => void }) {
  if (ab.active)
    return (
      <Button size="sm" variant="ghost" onClick={ab.openB} data-lp-suggestion-abtest-open={ab.active.origin === origin ? "this" : "other"}>
        <SquareSplitHorizontal />
        {ab.active.origin === origin ? t("已做成 A/B 测试 · 打开版本 B") : t("这页已有 A/B 测试 · 打开版本 B")}
      </Button>
    );
  // 不能做时按钮照样能聚焦（aria-disabled），原因写在旁边
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        aria-disabled={!!ab.blocked || undefined}
        disabled={ab.busy}
        className={cn(ab.blocked && "opacity-50")}
        title={ab.blocked ?? t("拿不准就先测：版本 B 预填这条建议的改动，原版不动")}
        onClick={() => !ab.blocked && onMake()}
        data-lp-suggestion-abtest
      >
        {ab.busy ? <Spinner className="size-3" /> : <SquareSplitHorizontal />}
        {t("做成 A/B 测试")}
      </Button>
      {ab.blocked && <span className="text-micro text-ink-3" data-lp-suggestion-abtest-why>{ab.blocked}</span>}
    </>
  );
}
