import { useState } from "react";
import {
  CheckCheck,
  RotateCw,
  Sparkles,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { CandidateView } from "../api";
import { candidateItemLabel, gapText, OP_LABEL } from "../model";

/**
 * AI 交来的候选（设计 §5.4-1「提案→采用」）：这一幕里改了哪些（逐项可勾），全部采用 / 采用勾选的 / 丢弃；
 * 采用 = 一笔修订，可撤回。候选作废（审阅期间这些内容或输入在别处被改过）时说明原因，给「重新生成」与「丢弃」。
 * 浮在这一幕内容的顶上（sticky），往下看卡片时也一直在。
 */
export function CandidateBar({
  cand,
  picked,
  onPick,
  editable,
  onAdopt,
  onDiscard,
  onRegenerate,
}: {
  cand: CandidateView;
  picked: ReadonlySet<string>;
  onPick: (id: string, on: boolean) => void;
  editable: boolean;
  onAdopt: (items: string[] | null) => Promise<void>;
  onDiscard: () => Promise<void>;
  onRegenerate: () => void;
}) {
  const [busy, setBusy] = useState<"adopt" | "discard" | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // 丢弃不可逆（提案只有这一份，要回来只能让 AI 重新生成）：先确认
  const discardDialog = (
    <ConfirmDialog
      open={confirmDiscard}
      onClose={() => setConfirmDiscard(false)}
      title={t("丢弃这份 AI 提案？")}
      description={t(
        "丢弃后找不回来，要的话只能让 AI 重新生成。已经采用过的内容不受影响。",
      )}
      confirmLabel={t("丢弃")}
      onConfirm={onDiscard}
    />
  );
  const run = async (kind: "adopt" | "discard", fn: () => Promise<void>) => {
    setBusy(kind);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };
  const chosen = cand.items.filter((i) => picked.has(i.id)).map((i) => i.id);
  const all = chosen.length === cand.items.length;
  if (cand.stale)
    return (
      <div
        role="alert"
        data-candidate-bar="stale"
        className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-warn-border bg-warn-surface px-4 py-3 shadow-pop"
      >
        <TriangleAlert aria-hidden className="size-4 shrink-0 text-warn-fg" />
        <div className="min-w-0 flex-1">
          <p className="m-0 text-ui font-medium text-ink">
            {t("这份提案作废了")}
          </p>
          <p className="m-0 text-caption text-ink-2">
            {t(
              "审阅期间，它涉及的内容或企划的输入在别处被改过，直接采用会盖掉那些改动。按现在的内容重新生成一份。",
            )}
          </p>
        </div>
        {editable && (
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void run("discard", onDiscard)}
              disabled={!!busy}
            >
              {busy === "discard" ? (
                <Spinner className="size-3.5" />
              ) : (
                <Trash2 />
              )}
              {t("丢弃")}
            </Button>
            <Button
              size="sm"
              onClick={onRegenerate}
              disabled={!!busy}
              data-candidate-regenerate
            >
              <RotateCw />
              {t("重新生成")}
            </Button>
          </>
        )}
      </div>
    );
  return (
    <>
      {discardDialog}
      <section
        aria-label={t("AI 提案 · 待采用")}
        data-candidate-bar="live"
        className="sticky top-0 z-10 flex flex-col gap-2 rounded-lg border border-accent-ink/40 bg-surface px-4 py-3 shadow-pop"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles aria-hidden className="size-4 shrink-0 text-accent-ink" />
          <div className="min-w-0 flex-1">
            <p
              className="m-0 truncate text-ui font-medium text-ink"
              title={cand.label}
            >
              {t("AI 提案 · 待采用：{label}", { label: cand.label })}
            </p>
            <p className="m-0 text-caption text-ink-3">
              {editable
                ? t(
                    "下面标了新增 / 修改 / 删除的卡片是提案，对照后采用才会写进企划；采用后也能撤回。",
                  )
                : t("AI 提案要有编辑权限的人采用后才会写进企划。")}
            </p>
          </div>
          {editable && (
            <div className="flex shrink-0 items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setConfirmDiscard(true)}
                disabled={!!busy}
                data-candidate-discard
              >
                {busy === "discard" ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <Trash2 />
                )}
                {t("丢弃")}
              </Button>
              {!all && chosen.length > 0 && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void run("adopt", () => onAdopt(chosen))}
                  disabled={!!busy}
                  title={t("其余 {m} 项不采用，随这份提案一起丢掉", {
                    m: cand.items.length - chosen.length,
                  })}
                  data-candidate-adopt-picked
                >
                  {t("采用勾选的 {n} 项（其余 {m} 项不采用）", {
                    n: chosen.length,
                    m: cand.items.length - chosen.length,
                  })}
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => void run("adopt", () => onAdopt(null))}
                disabled={!!busy}
                data-candidate-adopt-all
              >
                {busy === "adopt" ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <CheckCheck />
                )}
                {t("全部采用")}
              </Button>
            </div>
          )}
        </div>
        {cand.items.length > 1 && (
          <ul
            className="m-0 flex list-none flex-wrap gap-1.5 p-0"
            aria-label={t("这份提案改了哪些")}
          >
            {cand.items.map((it) => (
              <li key={it.id}>
                <label
                  className={cn(
                    "flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-caption",
                    picked.has(it.id)
                      ? "border-accent-ink/40 bg-accent-soft text-ink"
                      : "border-border-strong text-ink-3",
                  )}
                >
                  {editable && (
                    <Checkbox
                      checked={picked.has(it.id)}
                      onCheckedChange={(v) => onPick(it.id, v === true)}
                      aria-label={candidateItemLabel(it)}
                    />
                  )}
                  <span className="text-micro text-ink-3">
                    {OP_LABEL[it.op]()}
                  </span>
                  {candidateItemLabel(it)}
                </label>
              </li>
            ))}
          </ul>
        )}
        {cand.gaps.length > 0 && (
          <p className="m-0 text-caption text-warn-fg" data-candidate-gaps>
            {t("AI 补写后仍缺：{items}", {
              items: cand.gaps.map(gapText).join(t("plan-sentence::、")),
            })}
          </p>
        )}
      </section>
    </>
  );
}
