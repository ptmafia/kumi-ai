import { useState } from "react";
import { toast } from "sonner";
import { LayoutPanelTop } from "lucide-react";
import { post } from "@/api";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { markHandoffArrival } from "@/features/modules/moduleEvents";
import { adoptCandidate, getPlan, type PlanRecord } from "../api";

type HandoffResult = { pageId: string; name: string; kind: "created" | "updated" | "same" | "kickoff"; created: boolean; changed: boolean; act: string; rev: number; revision: number | null; specUnavailable: boolean; plan: PlanRecord };
type ApiErr = Error & { status?: number; code?: string };

export type HandoffAsk = "candidate" | "partial" | "again";
/** 「做成页面」该先问什么：线框有没采用的提案（先采用）、做过页面（更新那页还是再做一页）、线框画了一半（会做成空白页）；都不是时直接做 */
export function handoffAsk(r: Pick<PlanRecord, "leave" | "draft" | "handoffPages" | "candidates">): HandoffAsk | null {
  const c = r.candidates.wireframe;
  if (c && !c.stale) return "candidate";
  if (r.handoffPages.length) return "again";
  if (!r.leave.wireframe && r.draft.wireframe.sections.length > 0) return "partial";
  return null;
}

/**
 * 企划外壳的主操作「做成页面」（设计 §5.4-3；照 Ptengine「エディターを開く」）：服务端把定稿线框整页转成可编辑的落地页（没有线框 = 空白页 + 开场指令），
 * 做好后和其它建页入口一样直接进这页的编辑器（开场指令在编辑器里预填进 AI 输入框，不自动发送）；企划留在原处，编辑器上「来自企划」能回来。
 *   - 第一次做、线框画完了：点了就做，不弹窗；
 *   - 线框只画了一部分：先问（先画完 / 仍然做成空白页）；
 *   - 做过页面：问「更新已做的那页」（往那页写一笔可撤回的修订；企划没变时不写）还是「再做一页」；那页删了 / 看不到时只能再做一页。
 */
export function useHandoff(planId: string, record: PlanRecord | null, run: <T>(fn: () => Promise<T>) => Promise<T>, adopt: (r: PlanRecord) => void) {
  const [busy, setBusy] = useState<"new" | "update" | null>(null);
  const [ask, setAsk] = useState<HandoffAsk | null>(null);
  const start = async (mode: "new" | "update", pageId?: string, adoptHash?: string) => {
    if (busy) return;
    setBusy(mode);
    try {
      // 排在企划没写完的改动后面（用最新的定稿做）；「采用全部并做成页面」先采用线框提案（一笔可撤回的修订）
      const r = await run(async () => {
        if (adoptHash) await adoptCandidate(planId, "wireframe", adoptHash);
        return post<HandoffResult>(`/plans/${encodeURIComponent(planId)}/handoff`, { mode, ...(pageId ? { pageId } : {}) });
      });
      adopt(r.plan);
      setAsk(null);
      if (r.specUnavailable) toast.warning(t("企划选的设计规范读不到了（可能删了或没有权限），这页没套用，可以在编辑器里「套用设计规范」"));
      markHandoffArrival(r.pageId, r.kind === "updated" ? { kind: "updated", revision: r.revision } : { kind: r.kind });
      go({ name: "landingPageEdit", id: r.pageId });
    } catch (e) {
      const err = e as ApiErr;
      if (err.code === "handoff_page_missing") toast.error(t("之前做的那页已删除或你看不到了，可以再做一页"));
      else if (err.code === "candidate_pending") (toast.error(t("线框还有没采用的提案：先对照采用，再做成页面")), setAsk("candidate"));
      else if (err.code === "candidate_stale") toast.error(t("线框提案已作废，请重新生成后再做成页面"));
      else if (err.code === "plan_step_locked") toast.error(t("构成还不到 3 块：先把构成写好、采用，再做成页面"));
      else toast.error(t("没能做成页面：{error}", { error: err.message }), { action: { label: t("重试"), onClick: () => void start(mode, pageId) } });
    } finally {
      setBusy(null);
    }
  };
  /** 「采用全部并做成页面」：先采用线框提案；做过页面时接着问更新还是再做一页，否则直接做 */
  const adoptAndGo = async (hash: string) => {
    if (busy) return;
    setBusy("new");
    let fresh: PlanRecord | null = null;
    try {
      fresh = await run(async () => (await adoptCandidate(planId, "wireframe", hash), getPlan(planId)));
      adopt(fresh);
    } catch (e) {
      toast.error(t("没能采用提案：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(null);
    }
    if (!fresh) return;
    // 采用后再判断一次（做过页面 → 问更新还是再做一页；线框仍没画完 → 问；都不是才直接做）
    const next = handoffAsk(fresh);
    if (next && next !== "candidate") setAsk(next);
    else {
      setAsk(null);
      await start("new");
    }
  };
  const open = () => {
    if (!record) return;
    const a = handoffAsk(record);
    if (a) setAsk(a);
    else void start("new");
  };
  return { busy, ask, setAsk, start, open, adoptAndGo };
}

export function HandoffDialog({ record, h, onDrawWireframe, onReview }: { record: PlanRecord; h: ReturnType<typeof useHandoff>; onDrawWireframe: () => void; onReview: () => void }) {
  const latest = record.handoffPages[0];
  const again = h.ask === "again";
  const cand = h.ask === "candidate" ? record.candidates.wireframe : undefined;
  if (h.ask === "candidate")
    return (
      <Dialog open onOpenChange={(v) => !h.busy && !v && h.setAsk(null)}>
        <DialogContent size="sm" data-plan-handoff-dialog="candidate">
          <DialogHeader>
            <DialogTitle>{t("线框还有没采用的提案")}</DialogTitle>
            <DialogDescription>{t("做成页面用的是采用过的线框。可以采用全部提案后直接做成页面（采用可撤回），或者先回去逐块对照。")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button disabled={!!h.busy || !cand} onClick={() => cand && void h.adoptAndGo(cand.hash)} data-plan-handoff-adopt>
              {h.busy && <Spinner className="size-3.5" />}
              {t("采用全部并做成页面")}
            </Button>
            <Button variant="secondary" disabled={!!h.busy} onClick={() => (h.setAsk(null), onReview())} data-plan-handoff-review>
              {t("去对照")}
            </Button>
            <Button variant="ghost" disabled={!!h.busy} onClick={() => h.setAsk(null)}>
              {t("取消")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  const canUpdate = !!latest && !latest.missing && latest.canEdit;
  return (
    <Dialog open={!!h.ask} onOpenChange={(v) => !h.busy && !v && h.setAsk(null)}>
      <DialogContent size="sm" data-plan-handoff-dialog={h.ask ?? ""}>
        <DialogHeader>
          <DialogTitle>{again ? t("这份企划做过页面了") : t("线框还没画完")}</DialogTitle>
          <DialogDescription>
            {again
              ? latest && !latest.missing && !latest.canEdit
                ? t("你只能查看之前做的「{name}」，不能更新它；可以再做一页。", { name: latest.name })
                : latest && !latest.missing
                ? latest.changed
                  ? t("企划在做成「{name}」之后又改过。可以更新到那一页（那页没人改过就整页换成新线框，可撤回；改过就不覆盖，把企划的改动放进它的 AI 输入框），或者再做一页。", { name: latest.name })
                  : t("企划和做成「{name}」时一样，更新不会改那一页。也可以再做一页。", { name: latest.name })
                : t("之前做的那页已删除或你看不到了，可以再做一页。")
              : t("现在做成页面会是一张空白页，AI 输入框里预填构成全文和确认过的文案。要整页按线框生成，先把每一块都画完。")}
          </DialogDescription>
        </DialogHeader>
        {again && latest && !latest.missing && (
          <DialogBody>
            <p className="m-0 flex min-w-0 items-center gap-2 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">
              <LayoutPanelTop aria-hidden className="size-3.5 shrink-0 text-ink-3" />
              <span className="min-w-0 flex-1 truncate">{latest.name}</span>
              <span className="shrink-0 text-ink-3 tabular-nums">{formatListTime(latest.at)}</span>
            </p>
          </DialogBody>
        )}
        <DialogFooter>
          {again ? (
            <>
              {canUpdate && (
                <Button disabled={!!h.busy} onClick={() => void h.start("update", latest!.pageId)} data-plan-handoff-update>
                  {h.busy === "update" && <Spinner className="size-3.5" />}
                  {t("更新已做的那页")}
                </Button>
              )}
              <Button variant={canUpdate ? "secondary" : "primary"} disabled={!!h.busy} onClick={() => void h.start("new")} data-plan-handoff-new>
                {h.busy === "new" && <Spinner className="size-3.5" />}
                {t("再做一页")}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={() => (h.setAsk(null), onDrawWireframe())} disabled={!!h.busy} data-plan-handoff-draw>
                {t("先画完线框")}
              </Button>
              <Button variant="secondary" disabled={!!h.busy} onClick={() => void h.start("new")} data-plan-handoff-new>
                {h.busy === "new" && <Spinner className="size-3.5" />}
                {t("仍然做成页面")}
              </Button>
            </>
          )}
          <Button variant="ghost" disabled={!!h.busy} onClick={() => h.setAsk(null)}>
            {t("取消")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
