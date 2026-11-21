import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { ArrowUpRight, ClipboardList } from "lucide-react";
import { post } from "@/api";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { clearHandoffArrival, peekHandoffArrival, type HandoffArrival } from "@/features/modules/moduleEvents";
import { undoLandingRevisions } from "../api";
import type { LpEditor } from "./useLpEditor";

const enc = encodeURIComponent;
/** 读到开场指令时编辑器正好卸载了（重新挂载）：先放这里，下一次挂载接着用（服务端已经清掉，不能再读一次） */
const stashed = new Map<string, { text: string; send: boolean }>();
/** 这次到达已经提示过（按标记对象认，编辑器重新挂载不重复弹） */
const toastedArrivals = new WeakSet<HandoffArrival>();

/**
 * 编辑器 AI 面板顶上的「来自企划」一行（设计 2026-11-19 §5.4-3、§5.4-6；概念 §5 第 21–23 条）：
 *   - 这页是从企划「做成页面」的：「来自企划「X」」+ 打开企划；企划之后又改过时说一句「企划之后改过」（从企划「更新已做的那页」）；企划删了 / 看不到时如实说。
 *   - 开场指令：做成页面的那个人第一次打开编辑器时读走（服务端读一次即清），预填进 AI 输入框，不自动发送；窄屏同时打开 AI 抽屉。
 *   - 刚从企划做成 / 更新过来：提示一句「已按企划做成页面」。
 * 不是从企划来的页面这一行不出现（AI 面板原样）。AI 面板停靠在右边时这一行在面板顶上；面板收在抽屉里（窄）或没有 AI 面板（只读）时在顶栏下面。
 * 开场指令与「刚做成」的提示在 usePlanArrival（编辑器页挂一次，不随这一行换位置重复执行）。
 */
export function usePlanArrival(pageId: string, ed: LpEditor, onKickoff: (text: string, send: boolean) => void, ready: boolean, onOpenCheck?: () => void): void {
  const plan = ed.record?.plan ?? null;
  // 导入网页建的页（server/landing-pages/import.ts）：开场指令同一个接口兑付，刚导入过来时直接发出
  const imported = ed.record?.import ?? null;
  // 刚从企划做成 / 更新过来（本标签页）：只认一次，先记下——开场指令是否直接发出要看它
  const arrival = useRef<HandoffArrival | null | undefined>(undefined);
  if (arrival.current === undefined) arrival.current = peekHandoffArrival(pageId);
  const taken = useRef(false);
  const kick = useRef(onKickoff);
  kick.current = onKickoff;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  // 「AI 现在用不了」的提示一直留着直到处理；离开这页的编辑器时收起（不跟着去别的页面）
  useEffect(() => () => void toast.dismiss(`kickoff-blocked-${pageId}`), [pageId]);
  // 画布接上之后再取（打开编辑器那一下可能重新挂载一次；取到时已卸载就先存着）
  const pending = !!(plan?.kickoffPending || imported?.kickoffPending) && ed.canEdit && ready && !!ed.handle;
  useEffect(() => {
    const s = stashed.get(pageId);
    if (!s || !ready || !ed.handle) return;
    stashed.delete(pageId);
    kick.current(s.text, s.send);
  }, [pageId, ready, ed.handle]);
  useEffect(() => {
    if (!pending || taken.current) return;
    taken.current = true;
    // 开场指令来自导入（不是企划）：提示换成导入的说法
    const fromImport = !plan?.kickoffPending && !!imported?.kickoffPending;
    void post<{ text: string | null; send: boolean; blocked: { code: "no_model" | "no_credits"; message: string } | null }>(`/landing-pages/${enc(pageId)}/plan-kickoff`)
      .then((r) => {
        if (!r.text) return;
        // 新建的页、本标签页刚做成过来：直接发出，跑首轮正式设计（用户 11-21 确认）；之后才打开、或更新已做的那页：只预填
        const send = r.send && arrival.current?.kind === "created" && !r.blocked;
        // 开场指令兑付了：到达标记用完（重新挂载期间要靠它判断「刚做成过来」，所以在这里才清）
        clearHandoffArrival(pageId);
        if (mounted.current) kick.current(r.text, send);
        else stashed.set(pageId, { text: r.text, send });
        if (r.blocked)
          toast.warning(r.blocked.code === "no_model" ? (fromImport ? t("AI 现在用不了，还没开始对照原页补齐") : t("AI 现在用不了，正式设计没有开始")) : fromImport ? t("积分不够，还没开始对照原页补齐") : t("积分不够，正式设计没有开始"), {
            description: fromImport ? t("开场指令留在 AI 输入框里，配好后按发送就行。") : t("{reason} 开场指令留在 AI 输入框里，配好后按发送就行。", { reason: r.blocked.message }),
            duration: Infinity,
            id: `kickoff-blocked-${pageId}`,
            action: { label: r.blocked.code === "no_model" ? t("去配模型") : t("看积分"), onClick: () => go({ name: "settings", tab: r.blocked!.code === "no_model" ? "models" : "billing" }) },
          });
      })
      .catch(() => {
        // 没取到（网络）：下次打开再取，指令还在服务端
        taken.current = false;
      });
  }, [pending, pageId]);
  useEffect(() => {
    const a = arrival.current;
    if (!plan && imported && a && !toastedArrivals.has(a)) {
      toastedArrivals.add(a);
      if (!imported.kickoffPending) clearHandoffArrival(pageId);
      const n = imported.risks.length;
      toast.success(t("已导入「{source}」", { source: imported.source.url ?? imported.source.name }), {
        description: n ? t("有 {n} 处没能还原，列在「页面检查」里", { n }) : t("AI 正在对照原页补齐细节"),
        ...(n && onOpenCheck ? { action: { label: t("页面检查"), onClick: onOpenCheck }, duration: 10_000 } : {}),
      });
      return;
    }
    if (!plan || plan.missing || !a || toastedArrivals.has(a)) return;
    toastedArrivals.add(a);
    // 没有开场指令要兑付（更新、已经一致）：提示弹过就清；有的话等读走开场指令后再清
    if (!plan.kickoffPending) clearHandoffArrival(pageId);
    if (a.kind === "created") toast.success(t("已按企划「{name}」做成页面", { name: plan.name }));
    else if (a.kind === "same") toast.info(t("这页已经和企划「{name}」一致，没有要更新的", { name: plan.name }));
    else if (a.kind === "kickoff") toast.info(t("这页在做成之后改过，没有整页覆盖：已把企划的改动放进 AI 输入框，看过再发送"));
    else {
      const rev = a.revision;
      toast.success(t("已按企划「{name}」更新这页", { name: plan.name }), {
        description: t("页面里原来的内容被替换了，可以撤回"),
        // 带撤回：留久一点
        duration: 12_000,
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
  }, [pageId, plan, imported]); // eslint-disable-line react-hooks/exhaustive-deps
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
