/**
 * 编辑器 AI 面板绑定的会话（GET /api/modules/:module/session?assetId=，server/modules/session.ts）：
 * 打开时只读——接着这份资产最近的搭建会话，没有就是 null（打开编辑器不建会话，免得会话列表堆满空会话）；
 * 第一次发送时 ensure() 走 POST /sessions 带 build { kind, target: { id } } 新建（同一个面板并发发送 / StrictMode 也只建一个）。
 * 「历史」列出这个人在这份资产上的搭建会话，可以切换；「新开对话」只是回到没有会话的状态（下一条发送时再建），不会失败。
 * 查看者 / 成员（403）不能让 AI 改：status = forbidden，面板说明原因。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, post } from "@/api";
import type { Session } from "../../../shared/types";
import type { ModuleId } from "../../../shared/modules/registry.ts";

export type ModuleSessionItem = { id: string; name: string; updatedAt: number };
type View = { session: ModuleSessionItem | null; sessions: ModuleSessionItem[] };
export type ModuleSessionState =
  | { status: "loading" }
  | { status: "ready"; sessionId: string | null; sessions: ModuleSessionItem[] }
  | { status: "forbidden"; message: string }
  | { status: "error"; message: string };

export function useModuleSession(module: ModuleId, assetId: string) {
  const [state, setStateRaw] = useState<ModuleSessionState>({ status: "loading" });
  // ensure() 要同步读到当前会话（不等重新渲染）
  const current = useRef<ModuleSessionState>(state);
  const setState = useCallback((next: ModuleSessionState | ((s: ModuleSessionState) => ModuleSessionState)) => {
    current.current = typeof next === "function" ? next(current.current) : next;
    setStateRaw(current.current);
  }, []);
  const seq = useRef(0);
  const creating = useRef<Promise<string> | null>(null);

  const load = useCallback(async () => {
    const my = ++seq.current;
    setState({ status: "loading" });
    try {
      const v = await api<View>(`/modules/${module}/session?${new URLSearchParams({ assetId })}`);
      if (my === seq.current) setState({ status: "ready", sessionId: v.session?.id ?? null, sessions: v.sessions });
    } catch (e) {
      if (my !== seq.current) return;
      const err = e as { status?: number; message?: string };
      setState(err.status === 403 ? { status: "forbidden", message: err.message ?? "" } : { status: "error", message: err.message ?? "" });
    }
  }, [module, assetId, setState]);
  useEffect(() => void load(), [load]);

  /** 切到历史里的另一段对话 */
  const switchTo = useCallback((id: string) => setState((s) => (s.status === "ready" ? { ...s, sessionId: id } : s)), [setState]);
  /** 新开一段对话：回到没有会话的状态，下一条发送时再建（不发请求，不会失败、不会丢掉当前会话以外的东西） */
  const startNew = useCallback(() => setState((s) => (s.status === "ready" ? { ...s, sessionId: null } : s)), [setState]);
  /** 发送前拿到会话：有就用，没有就建一个（同一时间只建一个）；失败抛出，状态不变 */
  const ensure = useCallback(
    (name: string): Promise<string> => {
      const s = current.current;
      if (s.status === "ready" && s.sessionId) return Promise.resolve(s.sessionId);
      if (creating.current) return creating.current;
      const p = post<Session>("/sessions", { name: name.slice(0, 120), build: { kind: module, target: { id: assetId } } })
        .then((created) => {
          setState((cur) => {
            const sessions = cur.status === "ready" ? cur.sessions : [];
            return { status: "ready", sessionId: created.id, sessions: [{ id: created.id, name: created.name, updatedAt: Date.now() }, ...sessions] };
          });
          return created.id;
        })
        .finally(() => {
          creating.current = null;
        });
      creating.current = p;
      return p;
    },
    [module, assetId, setState],
  );
  return { state, switchTo, startNew, ensure, reload: load };
}
