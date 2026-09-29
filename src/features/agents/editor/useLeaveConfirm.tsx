import { useEffect, useRef, useState } from "react";
import { createLeavePass, setLeaveGuard, type Leave } from "@/app/leaveGuard";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { leaveAfterSave, type SaveOutcome } from "./saveFlow";
import type { AgentForm } from "./useAgentForm";

/** 离开确认框：保存进行中弹出时，saving 是这次保存 */
type PendingLeave = { leave: Leave; saving: Promise<SaveOutcome> | null };

/**
 * Agent 编辑器的离开保护（spec §9.4）：路由跳转、切换工作空间、退出登录走 leaveGuard；关闭或刷新标签页走 beforeunload。
 * - 有未保存的更改（blocking）时问"放弃未保存的更改？"；
 * - 保存进行中也拦（终审 I1），确认框换成"正在保存更改"：「保存完成后离开」等这次保存结束，成功才离开、失败就留下；
 *   保存期间又改了内容，改问要不要放弃（leaveAfterSave）。「留下」不影响那次保存；
 * - 确认离开后用一次性放行，不先丢草稿（终审 Minor 4）：离开的动作失败时用户留在原页，草稿还在；
 * - onDecided(leaving)：确认框关掉时告诉页面用户选的是离开还是留下——新建保存的收尾要等这个（见 AgentEditorPage）。
 */
export function useLeaveConfirm({
  title,
  blocking,
  form,
  onDecided,
}: {
  /** 确认框正文里的 Agent 名称 */
  title: string;
  blocking: boolean;
  form: Pick<AgentForm, "saving" | "isSaving" | "pending" | "isDirtyNow">;
  onDecided: (leaving: boolean) => void;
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
          setPending({ leave, saving: form.pending() });
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 注册一次；form 的 isSaving / pending 读的是 ref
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
    onDecided(leaving);
  };
  const dialog = (
    <ConfirmDialog
      open={!!pending}
      onClose={() => asking.current && close(false)}
      {...(last.current?.saving
        ? { title: "正在保存更改", description: "保存完成后再离开，还是留在这里？", confirmLabel: "保存完成后离开", cancelLabel: "留下", tone: "primary" as const }
        : { title: "放弃未保存的更改？", description: `对「${title}」的修改还没有保存，离开后会丢失。`, confirmLabel: "放弃更改" })}
      onConfirm={async () => {
        const p = pending;
        if (!p) return;
        if (p.saving) {
          const next = leaveAfterSave(await p.saving, form.isDirtyNow());
          if (next === "stay") return; // 没保存成功：留下（关框时走 onClose），原因保存时已经提示
          if (next === "confirmDiscard") {
            setPending({ leave: p.leave, saving: null });
            throw new Error("保存期间又改了内容，这部分还没有保存");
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
