/**
 * 系统集成界面用到的请求与浏览器侧的小工具：批量连接状态、OAuth 授权窗口、交给 Kumi 接入数据。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { openKumiBuild } from "@/features/home/openKumi";
import type { BuildTarget } from "@/features/home/kumiBuild";
import { safeExternalUrl } from "@/lib/url";
import { t } from "@/lib/i18n";
import { mergeConnections, type Connection, type ConnectionMap, type CredentialScope } from "./model";

/** OAuth 回调页与本站页面之间的通知频道（同源才收得到；回调页见 server/oauth-page.ts，频道名两边一致） */
export const OAUTH_CHANNEL = "kumi-integration-oauth";
/** 回调页发来的消息：done = 授权成功，failed = 没成功（拒绝、失效、出错）；kind / id 是哪个连接（失效时 id 为空） */
export type OAuthMessage = { type: "done" | "failed"; kind?: "mcp" | "integration"; id?: string };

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
 * 发起过授权的页面才回应回调页（回「ack」= 这个窗口是 Kumi 打开的：成功页倒计时后自己关掉，「回到 Kumi」直接关窗口）。
 * pending 是模块级的：列表、抽屉、会话卡片、MCP 连接页谁发起都算。成功（done）用掉一次；失败（failed）也回 ack 但不用掉——
 * 用户多半会在同一个窗口里点「重新连接」，接下来的成功还要回 ack。
 */
let pendingAuth = 0;
const listeners = new Set<(m: OAuthMessage) => void>();
let channel: BroadcastChannel | null = null;
function ensureChannel() {
  if (channel || typeof BroadcastChannel === "undefined") return;
  channel = new BroadcastChannel(OAUTH_CHANNEL);
  channel.onmessage = (e: MessageEvent) => {
    const m = e.data as OAuthMessage | null;
    if (m?.type !== "done" && m?.type !== "failed") return;
    if (pendingAuth > 0) {
      if (m.type === "done") pendingAuth--;
      channel?.postMessage({ type: "ack" });
    }
    if (m.type === "done") for (const l of listeners) l(m);
  };
}

/** 本页面要打开一个授权窗口：回调页发消息时回 ack（在 window.open 之前调用） */
export function expectOAuthWindow() {
  ensureChannel();
  pendingAuth++;
}

/** OAuth 回调页通知授权完成时调用（m：哪个连接；只关心某一个的自己按 kind / id 过滤） */
export function useOAuthDone(onDone: (m: OAuthMessage) => void) {
  const ref = useRef(onDone);
  ref.current = onDone;
  useEffect(() => {
    ensureChannel();
    const l = (m: OAuthMessage) => ref.current(m);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
}

/**
 * 发起 OAuth 授权：POST /integrations/:id/oauth/start 拿授权地址（同时下发绑定这个浏览器的 state Cookie），新窗口打开。
 * 用 noopener：授权页拿不到本页面；完成后回调页经同源的 BroadcastChannel 通知。返回授权地址（弹窗被拦时给用户一个链接）。
 */
export async function startOAuth(id: string, scope: CredentialScope, win?: Window | null): Promise<string | null> {
  // returnTo：授权完成后回调页的「回到 Kumi」回到这里（会话、连接页）
  let r: { authorizeUrl: string };
  try {
    r = await post<{ authorizeUrl: string }>(`/integrations/${id}/oauth/start`, { scope, returnTo: location.hash || undefined });
  } catch (e) {
    win?.close();
    throw e;
  }
  const url = safeExternalUrl(r.authorizeUrl);
  if (!url) {
    win?.close();
    toast.error(t("授权服务器返回的跳转地址无效"));
    return null;
  }
  expectOAuthWindow();
  // 点击时已经开好的空窗口（托管授权「一点就到同意页」，src/features/connections/integrations/hosted.ts）：直接跳过去，不会被当成弹窗拦下
  if (win && !win.closed) win.location.href = url;
  else window.open(url, "_blank", "noopener,noreferrer");
  return url;
}

/**
 * 接入数据（「接入数据」「让 Kumi 接着完善」，设计 §4.6）：打开 Kumi 的搭建模式（integration），输入框预填；
 * 第一条消息发出时才建会话（不留空会话，见 src/features/home/openKumi.ts）。target：在已有的集成上接着做。
 */
export const buildIntegration = (prefill?: string, target?: BuildTarget) => openKumiBuild("integration", { ...(prefill ? { prefill } : {}), ...(target ? { target } : {}) });

/** 请工作空间所有者完成集成的设置（K-02）：所有者收到站内通知；还有未读的同一提醒时不重复发 */
export async function requestIntegrationSetup(id: string): Promise<void> {
  await post(`/integrations/${id}/setup-request`, {});
  toast.success(t("已通知工作空间所有者"));
}
