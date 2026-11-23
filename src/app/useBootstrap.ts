import { adoptAccountLocale, locale } from "@/lib/i18n";
import { setHelpBase } from "@/lib/help";
import { adoptAccountTheme } from "@/lib/theme";
import { setMcpAppsAvailable } from "@/features/ui-host/platform";
import { localizeExamples } from "../../shared/example-content.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, patch, setWorkspace, workspaceId } from "@/api";
import type { Bootstrap, SessionPage } from "../../shared/types";
import { pollActivity, RECENT_PATH, type Activity } from "./activity";
import { createBootstrapLoader, type AppState } from "./bootstrapLoader";
import { REFRESH_EVENT } from "./AccountDialog";
import { shouldPoll } from "./sessions";
import { previewHostsFrom, setPreviewHosts } from "@/components/PreviewFrame";
import { activityKey, announceActivity, applyRead, onPeerActivity, onSessionRead } from "./unread";

export type { AppState } from "./bootstrapLoader";

const POLL_MS = 5000;

/**
 * bootstrapLoader 的 React 薄封装。加载与刷新的语义都在 bootstrapLoader.ts 里。
 * - refresh()：前台刷新，写操作之后调用；`await refresh()` 返回时 data 一定已是最新；
 * - 条件轮询：只有别的会话有运行时，才每 5 秒拉一次轻量的运行状态（GET /sessions/active，spec §5.4、规模化审查 S-82），
 *   有变化时再取一次「最近」；不再整份重拉 bootstrap。标签页在后台时跳过；
 * - 窗口重新获得焦点时做一次后台刷新。
 */
export function useBootstrap(currentSessionId: string | null) {
  const [state, setState] = useState<AppState>({ status: "loading" });
  const loaderRef = useRef<ReturnType<typeof createBootstrapLoader> | null>(null);
  if (!loaderRef.current)
    loaderRef.current = createBootstrapLoader({
      // 示例内容（新工作空间自带的 Agent、工具、技能）按看的人的界面语言显示（走查 K-50）
      fetchBootstrap: () => api<Bootstrap>("/bootstrap").then((b) => ({ ...b, resources: localizeExamples(b.resources ?? [], locale()) })),
      fetchAuthStatus: () => api<{ setupRequired: boolean; user: unknown }>("/auth/status"),
      getWorkspaceId: () => workspaceId,
      setWorkspace,
      onState: (st) => {
        // 预览 / 已发布应用的可信主机随工作空间配置变化（PreviewFrame 只嵌入这些主机）
        if (st.status === "ready") setPreviewHosts(previewHostsFrom(st.data.settings));
        if (st.status === "ready") setHelpBase(st.data.settings.helpUrl);
        if (st.status === "ready") setMcpAppsAvailable(!!(st.data.settings as { mcpApps?: { available?: boolean } }).mcpApps?.available);
        // 账号上存的界面语言优先于本机（换设备也一致）；不一致时记下并整页刷新一次
        // 外观同理（不刷新，直接换）：每个账号每次加载只采用一次
        if (st.status === "ready") adoptAccountTheme(st.data.user.theme, st.data.user.id);
        if (st.status === "ready") adoptAccountLocale(st.data.user.locale, (l) => patch("/auth/locale", { locale: l }));
        setState(st);
      },
    });
  const loader = loaderRef.current;

  const init = useCallback((opts?: { quiet?: boolean }) => loader.init(opts), [loader]);
  const refresh = useCallback(() => loader.refresh(), [loader]);

  useEffect(() => {
    void init();
  }, [init]);
  // 外壳之外的地方（账号设置改了名字）请求刷新一次全局数据
  useEffect(() => {
    const onRefresh = () => void loader.refresh();
    window.addEventListener(REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(REFRESH_EVENT, onRefresh);
  }, [loader]);

  // 某个会话已读（本标签页或同一浏览器的其他标签页）：侧栏的未读点立即清掉
  useEffect(() => onSessionRead((id) => loader.patch((b) => applyRead(b, id))), [loader]);
  // 跨标签页：本页看到运行开始 / 结束、未读变化时告诉其他标签页；其他标签页的变化到了就后台刷新一次
  const lastKey = useRef<string | null>(null);
  const fromPeer = useRef(false);
  const key = state.status === "ready" ? activityKey(state.data) : null;
  useEffect(() => {
    if (key === null) return;
    const changed = lastKey.current !== null && lastKey.current !== key;
    lastKey.current = key;
    if (changed && !fromPeer.current) announceActivity();
    fromPeer.current = false;
  }, [key]);
  useEffect(
    () =>
      onPeerActivity(() => {
        fromPeer.current = true;
        void loader
          .refresh({ background: true })
          .catch(() => {})
          .finally(() => setTimeout(() => (fromPeer.current = false), 100));
      }),
    [loader],
  );

  const polling = state.status === "ready" && shouldPoll(state.data.activeSessions, currentSessionId);
  useEffect(() => {
    if (!polling) return;
    let busy = false;
    const t = setInterval(() => {
      if (document.visibilityState === "hidden" || busy) return;
      busy = true;
      pollActivity({
        current: loader.data,
        fetchActive: () => api<Activity>("/sessions/active"),
        fetchRecent: () => api<SessionPage>(RECENT_PATH),
        patch: loader.patch,
      })
        .catch((e) => console.warn("运行状态轮询失败：", e)) // i18n-ignore：开发者日志
        .finally(() => (busy = false));
    }, POLL_MS);
    return () => clearInterval(t);
  }, [polling, loader]);

  const ready = state.status === "ready";
  useEffect(() => {
    if (!ready) return;
    const onFocus = () => void loader.refresh({ background: true });
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [ready, loader]);

  return { state, init, refresh };
}
