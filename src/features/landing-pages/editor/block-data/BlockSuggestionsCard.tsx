import { useEffect, useState } from "react";
import { Check, Eye, FlaskConical, ExternalLink, RotateCcw, Sparkles, TriangleAlert } from "lucide-react";
import type { BlockSuggestionsDetails, SuggestionState } from "../../../../../shared/landing-pages/block-suggestions.ts";
import { AB_TEST_FROM_SUGGESTION } from "../../../../../shared/landing-pages/block-suggestions.ts";
import { LP_EDITOR_DATA_LAYER } from "@/app/routes";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { landingSuggestionStates } from "../../api";
import { useSuggestionHost } from "./suggestionHost";
import { changesSummary, evidenceCompare, evidenceHead, evidenceLine, sourceLine } from "./suggestionText";

/**
 * 对话里的区块数据建议卡（lp_block_suggest 的结果，计划 2026-11-22-ptengine-native Task 16；静态稿 p2-03）：
 * 2–3 条诊断，每条带证据（区块、指标、与全页或上一版比——数字由服务端从区块数据里取）、改动摘要；三个动作——
 * 「看改动」画布上临时应用并逐处高亮（不写草稿）、「采用」一笔可撤回修订（toast「已改 · 撤回」）、「做成 A/B 测试」（能力标志 AB_TEST_FROM_SUGGESTION，第 3 期前不渲染）。
 * 状态从服务端取（刷新、换设备一样）：已采用（可撤回）/ 已撤回（可再采用）/ 碰到的块改过了（按现在的内容重新给建议）。不会自动发布。
 * 在会话页（没有打开的编辑器）只给「在编辑器里打开」。
 */
export function BlockSuggestionsCard({ stepId, details, onAsk, canEdit }: { stepId: string; details: BlockSuggestionsDetails; onAsk?: (text: string) => void; canEdit: boolean }) {
  const host = useSuggestionHost();
  const inEditor = !!host && host.pageId === details.pageId;
  const [states, setStates] = useState<Map<string, SuggestionState> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const rev = inEditor ? host.rev : 0;
  const tick = inEditor ? host.tick : 0;
  useEffect(() => {
    let alive = true;
    landingSuggestionStates(details.pageId, details.sessionId, stepId).then(
      (r) => alive && setStates(new Map(r.states.map((s) => [s.key, s]))),
      () => alive && setStates(new Map()),
    );
    return () => {
      alive = false;
    };
  }, [details.pageId, details.sessionId, stepId, rev, tick]);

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
                      <li key={j} className="text-caption break-words text-ink-2" data-lp-evidence>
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
                      disabled={!!blocked || busy !== null}
                      title={blocked ?? undefined}
                      onClick={() => (isPreviewing ? host.endPreview() : void host.startPreview(stepId, details, s.key))}
                      data-lp-suggestion-preview
                    >
                      <Eye />
                      {isPreviewing ? t("退出对照") : t("看改动")}
                    </Button>
                    <Button size="sm" disabled={!!blocked || busy !== null} title={blocked ?? undefined} onClick={() => void act(s.key, () => host.adopt(stepId, details, s.key))} data-lp-suggestion-adopt>
                      {busy === s.key ? <Spinner className="size-3" /> : <Check />}
                      {t("采用")}
                    </Button>
                    {AB_TEST_FROM_SUGGESTION && (
                      <Button size="sm" variant="ghost" disabled={!!blocked} data-lp-suggestion-abtest>
                        <FlaskConical />
                        {t("做成 A/B 测试")}
                      </Button>
                    )}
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
