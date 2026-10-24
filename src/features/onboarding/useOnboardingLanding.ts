/**
 * 首页打开时（对话式上手，server/onboarding/service.ts startOnboarding）：第一次进这个工作空间、还没有自己发起过会话 → 服务端建好「开始使用 Kumi」，
 * 这里直接换到那段会话（不留历史记录，后退不会回到一闪而过的首页）。每个工作空间每次打开页面只问一次；问的这一下首页先不画（不闪）。
 * 问不到（网络、旧服务）就照常显示首页。
 */
import { useEffect, useState } from "react";
import { post } from "@/api";
import { replaceRoute } from "@/app/useRoute";
import { loadOnboarding } from "./OnboardingContext";

const asked = new Map<string, "stay">();

/** 带着问题来的（#/?ask=，帮助站「问 Kumi」）：这次打开不自动换到「开始使用 Kumi」，先让人把问题问了；下次打开页面照常 */
export function skipOnboardingLanding(workspaceId: string): void {
  asked.set(workspaceId, "stay");
}

export function useOnboardingLanding(workspaceId: string, onCreated: () => void): "checking" | "stay" {
  const [status, setStatus] = useState<"checking" | "stay">(asked.has(workspaceId) ? "stay" : "checking");
  useEffect(() => {
    if (asked.has(workspaceId)) return setStatus("stay");
    let alive = true;
    void post<{ sessionId: string | null; created: boolean }>("/onboarding/start", {})
      .then((r) => {
        asked.set(workspaceId, "stay");
        if (!alive) return;
        if (r.created && r.sessionId) {
          // 会话页接着读上手状态：先取新的（之前缓存的是「没有」）
          void loadOnboarding(workspaceId, true);
          replaceRoute({ name: "chat", sessionId: r.sessionId });
          onCreated();
          return;
        }
        setStatus("stay");
      })
      .catch(() => {
        asked.set(workspaceId, "stay");
        if (alive) setStatus("stay");
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 每个工作空间问一次
  }, [workspaceId]);
  return status;
}
