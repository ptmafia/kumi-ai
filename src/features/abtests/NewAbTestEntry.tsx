import { useCallback, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { AbTestPrereq, AbTestView } from "../../../shared/abtests/api.ts";
import type { ApiError } from "@/lib/apiClient";
import { t } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { abTestPrereq, createAbTest, purgeAbTest, type AbFromSuggestion } from "./api";
import { PrereqDialog, type PrereqPage } from "./PrereqDialog";
import { notifyAbTestsChanged } from "./useAbTests";

/**
 * 新建 A/B 测试的同一条路（三处入口共用：落地页「优化」页签的「A/B 测试」、编辑器顶栏「⋯ → 新建 A/B 测试」、AI 建议卡「做成 A/B 测试」；设计 §4.1，静态稿 p3-01）：
 *   先查前提——不满足就弹 PrereqDialog 说明原因、给同一个按钮（做完那一步、前提满足了接着新建，不用再点一次入口）；
 *   满足就新建（版本 B 从线上版复制；from = AI 建议时预填那条建议的改动、名称与假设），不弹对话框，toast「已新建 · 撤回」——撤回 = 彻底删掉（刚建的不留回收站条目）。
 *   原版有还没发布的改动时先问一句（评审 I7）：「先发布原版再建」（交给宿主去发布）/「按线上版本建」——测试的原版是线上版本，草稿里的改动不进测试。
 * 这一页已经有没结束的测试（别处刚建的）：交给 onBusy（宿主切到那个测试）。
 */
export function useNewAbTest({
  page,
  onCreated,
  onUndone,
  onBusy,
  onPublish,
  onPickDomain,
}: {
  /** unpublished：已经发布过、草稿里有还没发布的改动；liveVersion：线上第几版 */
  page: PrereqPage & { unpublished?: boolean; liveVersion?: number | null };
  onCreated: (test: AbTestView) => void;
  /** 撤回（测试进了回收站）之后：宿主回到原版、刷新小节 */
  onUndone: (id: string) => void;
  onBusy: (id: string) => void;
  onPublish: () => void;
  onPickDomain: () => void;
}): { start: (from?: AbFromSuggestion) => Promise<void>; busy: boolean; dialog: ReactNode } {
  const [busy, setBusy] = useState(false);
  const [prereq, setPrereq] = useState<AbTestPrereq | null>(null);
  const pendingFrom = useRef<AbFromSuggestion | undefined>(undefined);
  /** 原版有没发布的改动：先问「先发布原版再建」还是「按线上版本建」（值是待建的 from） */
  const [askDraft, setAskDraft] = useState<{ from?: AbFromSuggestion } | null>(null);
  const cb = useRef({ onCreated, onUndone, onBusy });
  cb.current = { onCreated, onUndone, onBusy };

  const create = useCallback(
    async (from?: AbFromSuggestion) => {
      setBusy(true);
      try {
        const test = await createAbTest(page.id, from);
        cb.current.onCreated(test);
        toast.success(from ? t("已按这条建议做成 A/B 测试：版本 B 预填了它的改动") : t("已新建 A/B 测试：版本 B 是线上版本的一份副本"), {
          description: t("改版本 B 不影响访客；发布前访客只看到原版。"),
          duration: 10_000,
          action: {
            label: t("undo::撤回"),
            onClick: () =>
              void purgeAbTest(test.id).then(
                () => {
                  cb.current.onUndone(test.id);
                  notifyAbTestsChanged(page.id);
                  toast.success(t("已撤回：这个 A/B 测试删掉了"));
                },
                (e: Error) => toast.error(t("没能撤回：{error}", { error: e.message })),
              ),
          },
        });
      } catch (e) {
        const err = e as ApiError;
        if (err.code === "abtest_prereq" && err.details?.prereq) {
          pendingFrom.current = from;
          setPrereq(err.details.prereq as AbTestPrereq);
        } else if (err.code === "abtest_page_busy" && typeof err.details?.id === "string") {
          toast.info(t("这个页面已经有一个没结束的 A/B 测试，已切到它"));
          cb.current.onBusy(err.details.id);
        } else if (err.code === "suggestion_stale") toast.error(t("建议之后这些地方被改过了，没能做成 A/B 测试：按现在的内容重新给建议"));
        else toast.error(t("没能新建 A/B 测试：{error}", { error: err.message }));
      } finally {
        setBusy(false);
      }
    },
    [page.id],
  );

  /** 原版有没发布的改动时先问一句，其余直接建 */
  const unpublished = !!page.unpublished;
  const createOrAsk = useCallback(
    async (from?: AbFromSuggestion) => {
      if (unpublished) return setAskDraft({ ...(from ? { from } : {}) });
      await create(from);
    },
    [unpublished, create],
  );

  const start = useCallback(
    async (from?: AbFromSuggestion) => {
      if (busy) return;
      setBusy(true);
      let p: AbTestPrereq;
      try {
        p = await abTestPrereq(page.id);
      } catch (e) {
        setBusy(false);
        return void toast.error(t("没能检查能不能做 A/B 测试：{error}", { error: (e as Error).message }));
      }
      setBusy(false);
      if (!p.ok) {
        pendingFrom.current = from;
        return setPrereq(p);
      }
      await createOrAsk(from);
    },
    [busy, page.id, createOrAsk],
  );

  const dialog = (
    <PrereqDialog
      prereq={prereq}
      page={page}
      onClose={() => setPrereq(null)}
      onResolved={(p) => {
        if (!p.ok) return setPrereq(p);
        setPrereq(null);
        void createOrAsk(pendingFrom.current);
      }}
      onPublish={onPublish}
      onPickDomain={onPickDomain}
    />
  );
  const draftDialog = (
    <Dialog open={!!askDraft} onOpenChange={(v) => !v && setAskDraft(null)}>
      <DialogContent size="md" data-abtest-ask-draft>
        <DialogHeader>
          <DialogTitle>{t("原版有还没发布的改动")}</DialogTitle>
          <DialogDescription>
            {page.liveVersion
              ? t("A/B 测试比的是线上第 {v} 版和版本 B，版本 B 也从这一版复制；草稿里没发布的改动不会进测试。想把它们一起测，先发布原版再建。", { v: page.liveVersion })
              : t("A/B 测试比的是线上版本和版本 B，版本 B 也从线上版本复制；草稿里没发布的改动不会进测试。想把它们一起测，先发布原版再建。")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="secondary" onClick={() => setAskDraft(null)}>
            {t("取消")}
          </Button>
          <Button variant="secondary" onClick={() => (setAskDraft(null), onPublish())} data-abtest-ask-publish>
            {t("先发布原版再建")}
          </Button>
          <Button
            onClick={() => {
              const from = askDraft?.from;
              setAskDraft(null);
              void create(from);
            }}
            data-abtest-ask-live
          >
            {t("按线上版本建")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return {
    start,
    busy,
    dialog: (
      <>
        {dialog}
        {draftDialog}
      </>
    ),
  };
}
