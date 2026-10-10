/**
 * 系统集成界面用到的请求与浏览器侧的小工具：批量连接状态、OAuth 授权窗口、打开集成构建助手的新会话。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, post, workspaceId } from "@/api";
import { go } from "@/app/useRoute";
import { saveDraft } from "@/features/conversation/drafts";
import { safeExternalUrl } from "@/lib/url";
import { t } from "@/lib/i18n";
import { mergeConnections, type Connection, type ConnectionMap, type CredentialScope } from "./model";
import { assistantLanding, refreshAgentList } from "./assistantEntry";

/** OAuth 回调落地页与本站页面之间的通知频道（同源才收得到；落地页见 server/api.ts 的 oauthPage） */
export const OAUTH_CHANNEL = "kumi-integration-oauth";

/**
 * 当前用户对本空间看得到的集成的连接状态（GET /integrations/connections，一次取齐）。
 * 窗口回到前台、OAuth 落地页通知完成时重新取；ids 变了（新建、删除）也重新取。
 */
export function useIntegrationConnections(ids: string[]) {
  const [map, setMap] = useState<ConnectionMap>({});
  const [loaded, setLoaded] = useState(false);
  const key = [...ids].sort().join(",");
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const next = await api<ConnectionMap>("/integrations/connections");
      if (n === seq.current) setMap((m) => mergeConnections(m, next));
    } catch {
      // 取不到就保持原样：标签不显示连接状态，详情里按单个接口再取
    } finally {
      if (n === seq.current) setLoaded(true);
    }
  }, []);
  useEffect(() => {
    if (!key) return;
    void reload();
  }, [key, reload]);
  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === "visible") void reload();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [reload]);
  useOAuthDone(() => void reload());
  const setOne = useCallback((id: string, c: Connection) => setMap((m) => mergeConnections(m, { [id]: c })), []);
  return { map, loaded, reload, setOne };
}

/**
 * 发起过授权的页面才回应落地页（回「ack」后落地页自己关掉）：只有这个页面打开的窗口才会被自动关闭。
 * pending 是模块级的：列表、抽屉、会话卡片谁发起都算。
 */
let pendingAuth = 0;
const listeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;
function ensureChannel() {
  if (channel || typeof BroadcastChannel === "undefined") return;
  channel = new BroadcastChannel(OAUTH_CHANNEL);
  channel.onmessage = (e: MessageEvent) => {
    if ((e.data as { type?: string } | null)?.type !== "done") return;
    if (pendingAuth > 0) {
      pendingAuth--;
      channel?.postMessage({ type: "ack" });
    }
    for (const l of listeners) l();
  };
}

/** OAuth 落地页通知授权完成时调用 */
export function useOAuthDone(onDone: () => void) {
  const ref = useRef(onDone);
  ref.current = onDone;
  useEffect(() => {
    ensureChannel();
    const l = () => ref.current();
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
}

/**
 * 发起 OAuth 授权：POST /integrations/:id/oauth/start 拿授权地址（同时下发绑定这个浏览器的 state Cookie），新窗口打开。
 * 用 noopener：授权页拿不到本页面；完成后落地页经同源的 BroadcastChannel 通知。返回授权地址（弹窗被拦时给用户一个链接）。
 */
export async function startOAuth(id: string, scope: CredentialScope): Promise<string | null> {
  const r = await post<{ authorizeUrl: string }>(`/integrations/${id}/oauth/start`, { scope });
  const url = safeExternalUrl(r.authorizeUrl);
  if (!url) {
    toast.error(t("授权服务器返回的跳转地址无效"));
    return null;
  }
  ensureChannel();
  pendingAuth++;
  window.open(url, "_blank", "noopener,noreferrer");
  return url;
}

/**
 * 打开集成构建助手（「用 AI 新建集成」「让 AI 接着完善」）：POST /integrations/assistant 拿（必要时新建）助手 Agent，
 * 回首页选中它，有 prefill 时放进首页输入框；第一条消息发出时才建会话（走查 K-17，见 assistantEntry.ts）。
 */
export async function openIntegrationAssistant(refresh: () => Promise<void>, prefill?: string): Promise<void> {
  try {
    const { agentId } = await post<{ agentId: string }>("/integrations/assistant", {});
    const landing = assistantLanding(workspaceId, agentId, prefill);
    if (landing.draft) saveDraft(landing.draft.key, landing.draft.text);
    refreshAgentList();
    await refresh().catch(() => {});
    go(landing.route);
  } catch (e) {
    toast.error(t("没能打开集成构建助手：{error}", { error: (e as Error).message }));
  }
}

/** 请工作空间所有者完成集成的设置（K-02）：所有者收到站内通知；还有未读的同一提醒时不重复发 */
export async function requestIntegrationSetup(id: string): Promise<void> {
  await post(`/integrations/${id}/setup-request`, {});
  toast.success(t("已通知工作空间所有者"));
}
