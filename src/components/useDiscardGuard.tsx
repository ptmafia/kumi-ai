import { useEffect, useRef, useState, type ReactNode } from "react";
import { createLeavePass, setLeaveGuard } from "@/app/leaveGuard";
import { ConfirmDialog } from "./ConfirmDialog";
import { leaveBlocked, requestCloseAction, resolveConfirm, type Pending } from "./discardGuardState";
import { t } from "@/lib/i18n";

/**
 * 有还没保存（或不能再找回）的内容时，关掉之前先确认（裁定 M3-9、M3-10）。拦三类离开：
 * - 调用方自己的关闭：✕、Esc、点遮罩、「取消」都走 requestClose——active 时弹确认框，确认后调用 onDiscard，
 *   这就是关闭动作本身；
 * - 路由跳转，包括浏览器后退：active 时注册 M2 的 leaveGuard（useRoute 的 hashchange 与 go() 都经过它）。
 *   确认后用 `createLeavePass()` 放行这一次，不先丢草稿（M2 终审 Minor 4 定的新约定，参考实现
 *   `src/features/agents/editor/useLeaveConfirm.tsx`）：`isBlocking` 先问 `pass.consume()`（纯函数 `leaveBlocked`）；leave() 失败时用户
 *   留在原页，草稿还在；成功时路由跳转会让这个组件卸载，草稿自然就没了——不需要、也不调用 onDiscard；
 * - 刷新或关闭标签页：active 时挂 beforeunload。
 * 上面两类"确认后做什么"的判断抽成了纯函数 `requestCloseAction`/`resolveConfirm`（修复第 1 轮 F2），行为不变，
 * 方便脱离 React 直接测。
 * leaveGuard 只有一个注册位置，后注册的覆盖先注册的（裁定 M3-24）：这里只在 active 期间注册、关掉就注销；
 * 不要在自己常驻注册了守卫的页面（Agent 编辑器）里用它，否则抽屉关掉后编辑器的守卫不会回来。
 * release()：离开已成定局（这一页的资源刚被删除，马上跳走），之后的路由离开不再拦——与 Agent 编辑器 useLeaveConfirm 的
 * release 同一个用法。一直有效到卸载：go() 自己问一次、随后的 hashchange 再问一次，中间可能重新渲染，只管一次的放行不够用。
 */
export function useDiscardGuard({
  active,
  onDiscard,
  title = t("放弃未保存的更改？"),
  description = t("关闭后，这次填写的内容不会保存。"),
  confirmLabel = t("放弃更改"),
}: {
  active: boolean;
  onDiscard: () => void;
  title?: string;
  description?: ReactNode;
  confirmLabel?: string;
}): { requestClose: () => void; release: () => void; dialog: ReactNode } {
  const activeRef = useRef(active);
  activeRef.current = active;
  const released = useRef(false);
  const [pass] = useState(createLeavePass);
  const [pending, setPending] = useState<Pending | null>(null);

  useEffect(() => {
    if (!active) return;
    const off = setLeaveGuard({ isBlocking: () => leaveBlocked(pass, activeRef.current && !released.current), ask: (leave) => setPending({ kind: "route", leave }) });
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      off();
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [active, pass]);

  const requestClose = () => {
    const action = requestCloseAction(activeRef.current);
    if (action === "discard-now") onDiscard();
    else setPending(action);
  };

  const dialog = (
    <ConfirmDialog
      open={!!pending}
      onClose={() => setPending(null)}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      onConfirm={async () => {
        if (!pending) return;
        resolveConfirm(pending, { pass, onDiscard });
      }}
    />
  );
  return { requestClose, release: () => void (released.current = true), dialog };
}
