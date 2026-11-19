/**
 * 工作空间里 Kumi 自带模块的开关与数量（GET /api/modules）：一个很小的外部 store，菜单、全部应用、输入框「+」、⌘K、设置共用一份。
 * 按工作空间取一次；打开工作空间菜单、改了开关、回到页面时再取（数量随新建 / 删除变）。还没取到时是 null，入口先不出现。
 */
import { useEffect, useSyncExternalStore } from "react";
import { api } from "@/api";
import type { ModuleState } from "./entries";

let ws = "";
let modules: ModuleState[] | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const snapshot = () => modules;

/** 用服务端返回的整份清单换掉（PUT /modules/:id 的返回也是它） */
export function setModules(workspaceId: string, list: ModuleState[]): void {
  ws = workspaceId;
  modules = list;
  notify();
}

/** 重新取一次（同一时刻只取一次）；失败不打扰，保留上一次的 */
export function refreshModules(workspaceId: string): Promise<void> {
  if (ws !== workspaceId) {
    ws = workspaceId;
    modules = null;
    inflight = null;
    notify();
  }
  if (inflight) return inflight;
  const p = api<{ modules: ModuleState[] }>("/modules")
    .then((r) => {
      if (ws === workspaceId) setModules(workspaceId, r.modules);
    })
    .catch(() => {})
    .finally(() => {
      if (inflight === p) inflight = null;
    });
  inflight = p;
  return p;
}

/** 当前工作空间的模块清单；第一次用到（或换了工作空间）时去取 */
export function useModules(workspaceId: string): ModuleState[] | null {
  const list = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (workspaceId && (ws !== workspaceId || modules === null)) void refreshModules(workspaceId);
  }, [workspaceId]);
  return ws === workspaceId ? list : null;
}
