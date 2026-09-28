import { useCallback, useEffect, useRef, useState } from "react";
import { api, setWorkspace, workspaceId } from "@/api";
import type { Bootstrap } from "../../shared/types";
import { createLatestGate } from "./gate";
import { shouldPoll } from "./sessions";

export type AppState =
  | { status: "loading" }
  | { status: "offline"; error: string }
  | { status: "auth"; setupRequired: boolean }
  | { status: "ready"; data: Bootstrap };

const POLL_MS = 5000;

/**
 * 登录状态与 bootstrap 数据（从旧 App.tsx 的 init/refresh 逻辑平移过来，行为保持一致）：
 * - /bootstrap 返回 401 → 回到登录页；
 * - 返回 403 且本地记着一个工作空间 → 清掉它，再重试一次；
 * - 条件轮询：只有别的会话有运行时，才每 5 秒刷新（spec §5.4）；
 * - 窗口重新获得焦点时刷新一次；
 * - 每次请求都经过 latestGate，切换工作空间后旧请求晚到的响应会被丢弃。
 */
export function useBootstrap(currentSessionId: string | null) {
  const [state, setState] = useState<AppState>({ status: "loading" });
  const gate = useRef(createLatestGate()).current;

  const fetchBootstrap = useCallback(async () => {
    const token = gate.begin();
    try {
      const data = await api<Bootstrap>("/bootstrap");
      if (!gate.isLatest(token)) return;
      setWorkspace(data.workspace.id);
      setState({ status: "ready", data });
    } catch (e: any) {
      if (!gate.isLatest(token)) return;
      if (e.status === 403 && workspaceId) {
        setWorkspace("");
        const data = await api<Bootstrap>("/bootstrap");
        if (!gate.isLatest(token)) return;
        setWorkspace(data.workspace.id);
        setState({ status: "ready", data });
      } else if (e.status === 401) {
        const s = await api<{ setupRequired: boolean }>("/auth/status");
        if (!gate.isLatest(token)) return;
        setState({ status: "auth", setupRequired: !!s.setupRequired });
      } else throw e;
    }
  }, [gate]);

  const init = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const s = await api<{ setupRequired: boolean; user: unknown }>("/auth/status");
      if (!s.user) setState({ status: "auth", setupRequired: !!s.setupRequired });
      else await fetchBootstrap();
    } catch (e) {
      setState({ status: "offline", error: (e as Error).message });
    }
  }, [fetchBootstrap]);

  useEffect(() => {
    void init();
  }, [init]);

  const polling = state.status === "ready" && shouldPoll(state.data.sessions, currentSessionId);
  useEffect(() => {
    if (!polling) return;
    const t = setInterval(() => void fetchBootstrap().catch(() => {}), POLL_MS);
    return () => clearInterval(t);
  }, [polling, fetchBootstrap]);

  const ready = state.status === "ready";
  useEffect(() => {
    if (!ready) return;
    const onFocus = () => void fetchBootstrap().catch(() => {});
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [ready, fetchBootstrap]);

  return { state, init, refresh: fetchBootstrap };
}
