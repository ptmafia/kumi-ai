/**
 * 编辑器 AI 面板绑定的会话（GET /api/modules/:module/session?assetId=，server/modules/session.ts）：
 * 打开时接着这份资产最近的搭建会话，没有就新开一个；「历史」列出这个人在这份资产上的搭建会话，可以切换；「新开对话」带 new=1。
 * 查看者 / 成员（403）不能让 AI 改：status = forbidden，面板说明原因。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/api";
import type { ModuleId } from "../../../shared/modules/registry.ts";

export type ModuleSessionItem = { id: string; name: string; updatedAt: number };
type View = { sessionId: string; created: boolean; sessions: ModuleSessionItem[] };
export type ModuleSessionState =
  | { status: "loading" }
  | { status: "ready"; sessionId: string; sessions: ModuleSessionItem[] }
  | { status: "forbidden"; message: string }
  | { status: "error"; message: string };

const path = (module: ModuleId, assetId: string, fresh: boolean) => `/modules/${module}/session?${new URLSearchParams({ assetId, ...(fresh ? { new: "1" } : {}) })}`;

export function useModuleSession(module: ModuleId, assetId: string) {
  const [state, setState] = useState<ModuleSessionState>({ status: "loading" });
  const seq = useRef(0);
  const load = useCallback(
    async (fresh = false) => {
      const my = ++seq.current;
      if (!fresh) setState({ status: "loading" });
      try {
        const v = await api<View>(path(module, assetId, fresh));
        if (my === seq.current) setState({ status: "ready", sessionId: v.sessionId, sessions: v.sessions });
      } catch (e) {
        if (my !== seq.current) return;
        const err = e as { status?: number; message?: string };
        setState(err.status === 403 ? { status: "forbidden", message: err.message ?? "" } : { status: "error", message: err.message ?? "" });
        if (fresh) throw e;
      }
    },
    [module, assetId],
  );
  useEffect(() => void load(), [load]);
  /** 切到历史里的另一段对话 */
  const switchTo = useCallback((id: string) => setState((s) => (s.status === "ready" ? { ...s, sessionId: id } : s)), []);
  /** 新开一段对话（面板「新开对话」） */
  const startNew = useCallback(() => load(true), [load]);
  return { state, switchTo, startNew, reload: () => load() };
}
