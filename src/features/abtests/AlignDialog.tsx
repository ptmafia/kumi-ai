import { useState } from "react";
import { toast } from "sonner";
import { RefreshCw, TriangleAlert } from "lucide-react";
import type { AbAlignConflict } from "../../../shared/abtests/api.ts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import type { ApiError } from "@/lib/apiClient";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { alignAbTest, undoVariantRevision } from "./api";
import { variantProblemLines, type AbVariantHealth } from "./model";

type Choice = "keep_b" | "take_live";

function conflictText(c: AbAlignConflict): string {
  if (c.kind === "removed_live") return t("新的线上版本里删掉了这块，版本 B 改过它");
  if (c.kind === "id_taken") return t("新的线上版本里已经有一块和版本 B 新增的这块同名");
  return t("线上版本和版本 B 都改了这块");
}

/**
 * 「对齐到新的线上版本」（Task 21 的 POST /ab-tests/:id/align）：草稿阶段原版发布了新版本时，把版本 B 的改动按块搬到新的线上版本上。
 * 先试一次——没有冲突就直接对齐（一笔可撤回的修订，撤回时对照组一起回到旧的）；有冲突时逐块选「用版本 B 的 / 用线上的」再对齐。
 * onDone：对齐或撤回之后（宿主重载版本 B 与「B 改了」）。
 */
export function useAlign({ testId, onDone }: { testId: string | null; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [conflicts, setConflicts] = useState<AbAlignConflict[] | null>(null);
  const [choice, setChoice] = useState<Record<string, Choice>>({});
  const run = async (resolutions: Record<string, Choice> = {}) => {
    if (!testId || busy) return;
    setBusy(true);
    try {
      const r = await alignAbTest(testId, resolutions);
      if (!r.aligned) {
        setChoice(Object.fromEntries(r.conflicts.map((c) => [c.id, resolutions[c.id] ?? "keep_b"])));
        return setConflicts(r.conflicts);
      }
      setConflicts(null);
      onDone();
      toast.success(t("版本 B 已对齐到线上第 {v} 版", { v: r.baseVersion }), {
        description: t("版本 B 的改动搬到了新的线上版本上；测试现在对着这一版比。"),
        duration: 10_000,
        action: {
          label: t("undo::撤回"),
          onClick: () =>
            void undoVariantRevision(testId, r.rev).then(
              () => (onDone(), toast.success(t("已撤回对齐：测试回到原来的对照组"))),
              (e: ApiError) => toast.error(e.code === "undo_blocked" ? t("对齐之后版本 B 又改过了，撤回不了") : t("撤回不了：{error}", { error: e.message })),
            ),
        },
      });
    } catch (e) {
      toast.error(t("没能对齐：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const dialog = (
    <Dialog open={!!conflicts} onOpenChange={(v) => !v && !busy && setConflicts(null)}>
      <DialogContent size="md" data-abtest-align>
        <DialogHeader>
          <DialogTitle>{t("有几块要你决定")}</DialogTitle>
          <DialogDescription>{t("这几块在新的线上版本里也变了。每块选用版本 B 的还是线上的，其余的改动照常搬过去。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-2">
          {conflicts?.map((c) => (
            <fieldset key={c.id} className="m-0 flex flex-col gap-1.5 rounded-md border border-border-soft p-2.5" data-abtest-align-conflict={c.id}>
              <legend className="px-1 text-caption font-medium text-ink">{c.name || c.id}</legend>
              <p className="m-0 text-micro text-ink-3">{conflictText(c)}</p>
              <div role="radiogroup" aria-label={c.name || c.id} className="flex flex-wrap gap-1.5">
                {(["keep_b", "take_live"] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={choice[c.id] === v}
                    onClick={() => setChoice((x) => ({ ...x, [c.id]: v }))}
                    data-abtest-align-choice={v}
                    className={cn("relative hit-area rounded-md border px-2.5 py-1 text-caption outline-none focus-visible:shadow-focus", choice[c.id] === v ? "border-ink bg-surface-2 font-medium text-ink" : "border-border-soft text-ink-2 hover:bg-hover")}
                  >
                    {v === "keep_b" ? (c.kind === "removed_live" ? t("留着版本 B 的这块") : t("用版本 B 的")) : c.kind === "removed_live" ? t("跟着线上删掉") : t("用线上的")}
                  </button>
                ))}
              </div>
            </fieldset>
          ))}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={() => setConflicts(null)}>
            {t("取消")}
          </Button>
          <Button disabled={busy} onClick={() => void run(choice)} data-abtest-align-confirm>
            {busy && <Spinner className="size-3.5" />}
            {t("按这样对齐")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return { run: () => void run(), busy, dialog };
}

/**
 * 版本 B 视图顶上的一行（版本 B 横幅下面）：对照组过时了 →「对齐到新的线上版本」；版本 B 有发布不了的问题 → 列出来（Task 21 的 problems / issues）。
 * 都没有时不出现。
 */
export function VariantHealthBar({ health, baseVersion, canAlign, aligning, onAlign, onOpenSettings }: { health: AbVariantHealth | null; baseVersion: number; canAlign: boolean; aligning: boolean; onAlign: () => void; onOpenSettings: () => void }) {
  if (!health) return null;
  if (health.baseOutdated)
    return (
      <div role="status" data-abtest-health="outdated" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-warn-border bg-warn-surface px-4 py-1.5 text-caption text-warn-fg">
        <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1">
          {health.publishedVersion
            ? t("原版发布了第 {now} 版，测试还对着第 {old} 版：把版本 B 对齐到新的线上版本，测试才比得上现在的页面。", { now: health.publishedVersion, old: baseVersion })
            : t("原版发布了新版本，测试还对着旧的：把版本 B 对齐到新的线上版本。")}
        </span>
        {canAlign && (
          <Button size="sm" variant="secondary" disabled={aligning} onClick={onAlign} data-abtest-align-open>
            {aligning ? <Spinner className="size-3.5" /> : <RefreshCw />}
            {t("对齐到新线上版本")}
          </Button>
        )}
      </div>
    );
  const lines = variantProblemLines(health);
  if (!lines.length) return null;
  return (
    <div role="status" data-abtest-health="problems" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-warn-border bg-warn-surface px-4 py-1.5 text-caption text-warn-fg">
      <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate" title={lines.map((l) => l.text).join("\n")}>
        {lines.length === 1 ? lines[0].text : t("版本 B 有 {n} 个问题，发布测试前要处理：{first} 等", { n: lines.length, first: lines[0].text })}
      </span>
      <button type="button" onClick={onOpenSettings} className="relative hit-area shrink-0 rounded-xs text-caption underline-offset-2 outline-none hover:underline focus-visible:shadow-focus" data-abtest-health-open>
        {t("在测试设置里看")}
      </button>
    </div>
  );
}
