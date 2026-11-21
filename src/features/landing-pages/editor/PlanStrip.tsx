import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { ArrowUpRight, ClipboardList } from "lucide-react";
import { post } from "@/api";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { takeHandoffArrival } from "@/features/modules/moduleEvents";
import { undoLandingRevisions } from "../api";
import type { LpEditor } from "./useLpEditor";

const enc = encodeURIComponent;

/**
 * 编辑器 AI 面板顶上的「来自企划」一行（设计 2026-11-19 §5.4-3、§5.4-6；概念 §5 第 21–23 条）：
 *   - 这页是从企划「做成页面」的：「来自企划「X」」+ 打开企划；企划之后又改过时说一句「企划之后改过」（从企划「更新已做的那页」）；企划删了 / 看不到时如实说。
 *   - 开场指令：做成页面的那个人第一次打开编辑器时读走（服务端读一次即清），预填进 AI 输入框，不自动发送；窄屏同时打开 AI 抽屉。
 *   - 刚从企划做成 / 更新过来：提示一句「已按企划做成页面」。
 * 不是从企划来的页面这一行不出现（AI 面板原样）。AI 面板停靠在右边时这一行在面板顶上；面板收在抽屉里（窄）或没有 AI 面板（只读）时在顶栏下面。
 * 开场指令与「刚做成」的提示在 usePlanArrival（编辑器页挂一次，不随这一行换位置重复执行）。
 */
export function usePlanArrival(pageId: string, ed: LpEditor, onKickoff: (text: string) => void): void {
  const plan = ed.record?.plan ?? null;
  const taken = useRef(false);
  const kick = useRef(onKickoff);
  kick.current = onKickoff;
  const pending = !!plan?.kickoffPending && ed.canEdit;
  useEffect(() => {
    if (!pending || taken.current) return;
    taken.current = true;
    void post<{ text: string | null }>(`/landing-pages/${enc(pageId)}/plan-kickoff`)
      .then((r) => r.text && kick.current(r.text))
      .catch(() => {
        // 没取到（网络）：下次打开再取，指令还在服务端
        taken.current = false;
      });
  }, [pending, pageId]);
  useEffect(() => {
    if (!plan || plan.missing) return;
    const a = takeHandoffArrival(pageId);
    if (!a) return;
    if (a.kind === "created") toast.success(t("已按企划「{name}」做成页面", { name: plan.name }));
    else if (a.kind === "same") toast.info(t("这页已经和企划「{name}」一致，没有要更新的", { name: plan.name }));
    else {
      const rev = a.revision;
      toast.success(t("已按企划「{name}」更新这页", { name: plan.name }), {
        description: t("页面里原来的改动被替换了，可以撤回"),
        ...(rev
          ? {
              action: {
                label: t("撤回"),
                onClick: () =>
                  void undoLandingRevisions(pageId, [rev]).then(
                    () => (void ed.reload(), toast.success(t("已撤回这次更新"))),
                    (e: Error) => toast.error(t("撤回不了：{error}", { error: e.message })),
                  ),
              },
            }
          : {}),
      });
    }
  }, [pageId, plan]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function PlanStrip({ ed }: { ed: LpEditor }) {
  const plan = ed.record?.plan ?? null;
  if (!plan) return null;
  return (
    <div className="flex min-h-9 shrink-0 items-center gap-2 border-b border-divider px-4 py-1.5" data-lp-plan={plan.missing ? "missing" : plan.changed ? "changed" : "on"}>
      <ClipboardList aria-hidden className="size-3.5 shrink-0 text-ink-3" />
      <span className="min-w-0 flex-1 truncate text-caption text-ink-2" title={plan.name}>
        {plan.missing ? t("来自一份企划（已删除或你看不到了）") : plan.changed ? t("来自企划「{name}」· 企划之后改过", { name: plan.name }) : t("来自企划「{name}」", { name: plan.name })}
      </span>
      {!plan.missing && (
        <Button size="sm" variant="ghost" onClick={() => void ed.draft.flush().catch(() => {}).then(() => go({ name: "planEdit", id: plan.planAssetId, ...(plan.act === "wireframe" ? { step: "wireframe" as const } : {}) }))} data-lp-plan-open>
          <ArrowUpRight />
          {t("打开企划")}
        </Button>
      )}
    </div>
  );
}
