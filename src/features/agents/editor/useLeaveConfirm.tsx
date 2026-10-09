import { useEffect, useRef, useState } from "react";
import { createLeavePass, setLeaveGuard, type Leave } from "@/app/leaveGuard";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { t } from "@/lib/i18n";
import { leaveAfterSave, leavePrompt, type SaveOutcome } from "./saveFlow";
import type { AgentForm } from "./useAgentForm";

/** 离开确认框：保存进行中弹出时，saving 是这次保存 */
type PendingLeave = { leave: Leave; saving: Promise<SaveOutcome> | null };

/**
 * Agent 编辑器的离开保护（spec §9.4）：路由跳转、切换工作空间、退出登录走 leaveGuard；关闭或刷新标签页走 beforeunload。
 * - 有未保存的更改（blocking）时问"放弃未保存的更改？"；
 * - 保存进行中也拦（终审 I1），确认框换成"正在保存更改"：「保存完成后离开」等这次保存结束，成功才离开、失败就留下；
 *   保存期间又改了内容，改问要不要放弃（leaveAfterSave）。「留下」不影响那次保存；
 * - 保存正停在"覆盖别处的修改？"上时（复审 N1）：先把它按取消结算，再问普通的放弃确认（leavePrompt）。
 *   不能叠一个"正在保存更改"上去：选了「保存完成后离开」，上层等保存、保存等下层的回答，页面就卡死了；
 * - 确认离开后用一次性放行，不先丢草稿（终审 Minor 4）：离开的动作失败时用户留在原页，草稿还在；
 * - onDecided(leaving)：可选，确认框关掉时告诉调用方用户选的是离开还是留下。
 */
export function useLeaveConfirm({
  title,
  blocking,
  form,
  overwrite,
  onDecided,
  discard,
}: {
  /** 确认框正文里的 Agent 名称 */
  title: string;
  /** 换掉「放弃未保存的更改？」那一套文字（新建页：还没创建，说的是放弃这个新 Agent） */
  discard?: { title: string; description: string; confirmLabel: string };
  blocking: boolean;
  form: Pick<AgentForm, "saving" | "isSaving" | "pending" | "isDirtyNow">;
  /** "覆盖别处的修改？"（useOverwriteConfirm）：是否正在等回答、按取消结算 */
  overwrite: { isPending: () => boolean; cancelPending: () => void };
  onDecided?: (leaving: boolean) => void;
}) {
  const blockingRef = useRef(blocking);
  blockingRef.current = blocking;
  const [pass] = useState(createLeavePass);
  const [pending, setPending] = useState<PendingLeave | null>(null);
  // 关闭动画期间 pending 已经是 null，确认框要继续显示刚才那一套文字
  const last = useRef<PendingLeave | null>(null);
  if (pending) last.current = pending;
  const asking = useRef(false);
  useEffect(
    () =>
      setLeaveGuard({
        // 确认离开后的那一次检查放行，不先丢草稿
        isBlocking: () => !pass.consume() && (blockingRef.current || form.isSaving()),
        ask: (leave) => {
          asking.current = true;
          const prompt = leavePrompt({ overwritePending: overwrite.isPending(), saving: form.pending() });
          // 覆盖确认按取消结算后，保存随即结束（草稿与冲突标记都留着），这里按普通的未保存更改来问
          if (prompt.cancelOverwrite) overwrite.cancelPending();
          setPending({ leave, saving: prompt.saving });
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 注册一次；form 的 isSaving / pending、overwrite 的两个方法读的都是 ref
    [],
  );
  const unloadGuard = blocking || form.saving;
  useEffect(() => {
    if (!unloadGuard) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unloadGuard]);

  const close = (leaving: boolean) => {
    asking.current = false;
    setPending(null);
    onDecided?.(leaving);
  };
  // 两套文字显式逐个传：ConfirmDialog 被整份替换、少了哪个 prop（比如 cancelLabel）时 tsc 会报错（复审 N2），展开写法查不出来
  const whileSaving = !!last.current?.saving;
  const dialog = (
    <ConfirmDialog
      open={!!pending}
      onClose={() => asking.current && close(false)}
      title={whileSaving ? t("正在保存更改") : (discard?.title ?? t("放弃未保存的更改？"))}
      description={whileSaving ? t("保存完成后再离开，还是留在这里？") : (discard?.description ?? t("对「{name}」的修改还没有保存，离开后会丢失。", { name: title }))}
      confirmLabel={whileSaving ? t("保存完成后离开") : (discard?.confirmLabel ?? t("放弃更改"))}
      cancelLabel={whileSaving ? t("留下") : t("取消")}
      tone={whileSaving ? "primary" : "danger"}
      onConfirm={async () => {
        const p = pending;
        if (!p) return;
        if (p.saving) {
          const next = leaveAfterSave(await p.saving, form.isDirtyNow());
          if (next === "stay") return; // 没保存成功：留下（关框时走 onClose），原因保存时已经提示
          if (next === "confirmDiscard") {
            setPending({ leave: p.leave, saving: null });
            throw new Error(t("保存期间又改了内容，这部分还没有保存"));
          }
        }
        close(true);
        pass.leave(p.leave);
      }}
    />
  );
  return {
    dialog,
    /** 离开确认框正开着 */
    isAsking: () => asking.current,
    /** 不再拦截（Agent 刚被删除，马上要离开） */
    release: () => void (blockingRef.current = false),
  };
}
