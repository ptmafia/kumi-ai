import { useEffect, useMemo, useRef, useState } from "react";
import type { AppDetail, AppRef } from "../../../shared/types";
import { createUiHost } from "../ui-host/host";
import { useUiPrompts } from "../ui-host/UiPrompts";
import { uiToolCall } from "../ui-host/calls";
import { invokeApp } from "./api";
import type { PendingApproval } from "./AppBarView";
import { needsConsent, type DeniedScope } from "./model";
import { localeTag, t } from "@/lib/i18n";
import { onThemeChange, resolvedTheme } from "@/lib/theme";

/**
 * 已发布应用的宿主（MCP Apps，src/features/ui-host）：应用页与资产详情里的内嵌预览共用（走查 s4d：资产详情只嵌了地址、没有宿主，
 * 应用显示「没有连上 Kumi」）。只认这个 iframe、这个应用的源，把应用的调用转给 /api/apps/:ref/invoke；
 * 应用触发的需确认操作进 approvals（由页面显示「允许执行 / 拒绝」），缺权限进 denied（MissingPermissionBar）。
 * detail 为 null、应用不可用或还要过授权页时不起宿主（frameReady = false）。
 */
export function useAppHost(appRef: AppRef, detail: AppDetail | null) {
  const frame = useRef<HTMLIFrameElement>(null);
  const { prompts, confirmTool, confirmLink } = useUiPrompts();
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [denied, setDenied] = useState<DeniedScope | null>(null);
  const [frameKey, setFrameKey] = useState(0);
  useEffect(() => {
    setApprovals([]);
    setDenied(null);
  }, [appRef]);

  const frameReady = !!detail && detail.available && !needsConsent(detail);
  const url = detail?.url ?? "";
  const version = detail?.version ?? 0;
  const scopesKey = (detail?.install.grantedScopes ?? []).join(" ");
  const scopes = useMemo(() => (scopesKey ? scopesKey.split(" ") : []), [scopesKey]);
  useEffect(() => {
    if (!frameReady) return;
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return;
    }
    // 应用页的宿主（交互卡片 §5.4）：displayMode 是 page；能力 = ai.kumi/app 扩展 + tools/call（本应用的工具）+ ui/open-link；
    // 应用页不在会话里，没有 ui/message / update-model-context
    const host = createUiHost({
      win: window as unknown as Parameters<typeof createUiHost>[0]["win"],
      frameWindow: () => frame.current?.contentWindow,
      origin,
      view: "page",
      context: () => ({ theme: resolvedTheme(), locale: localeTag(), containerDimensions: { width: frame.current?.clientWidth ?? 0, height: frame.current?.clientHeight ?? 0 } }),
      app: { appRef, appVersion: version, scopes },
      handlers: {
        invoke: (capability, args, onChunk, signal) =>
          invokeApp(
            appRef,
            capability,
            args,
            (chunk) => {
              const c = chunk as { kind?: string; actionId?: string; name?: string };
              // 应用触发的需确认操作在 Kumi 这边由用户批准或拒绝；应用只收到这两个事件
              if (c?.kind === "approval_pending" && c.actionId) setApprovals((list) => (list.some((a) => a.actionId === c.actionId) ? list : [...list, { actionId: c.actionId!, name: c.name ?? "" }]));
              if (c?.kind === "approval_decided") setApprovals((list) => list.filter((a) => a.actionId !== c.actionId));
              onChunk(chunk);
            },
            signal,
            // 系统集成的写动作：与 tools/call 同一张确认卡，使用者允许后才执行
            confirmTool,
          ).catch((e: unknown) => {
            // 缺权限：应用照常收到 KumiError，Kumi 这边同时给出一键的下一步
            const err = e as { code?: string; details?: { scope?: unknown; label?: unknown; declared?: unknown } };
            if (err?.code === "permission_denied" && typeof err.details?.scope === "string")
              setDenied({ scope: err.details.scope, label: typeof err.details.label === "string" ? err.details.label : err.details.scope, declared: err.details.declared === true });
            throw e;
          }),
        callTool: (name, args) => uiToolCall({ appRef }, name, args, confirmTool),
        openLink: async (link) => {
          let u: URL;
          try {
            u = new URL(link);
          } catch {
            throw Object.assign(new Error(t("链接地址不对")), { status: 400 });
          }
          if (u.protocol !== "https:" && u.protocol !== "http:") throw Object.assign(new Error(t("只能打开 http / https 链接")), { status: 400 });
          if (!(await confirmLink(u.toString()))) throw Object.assign(new Error(t("你没有打开这个链接")), { status: 403, code: "rejected" });
          window.open(u.toString(), "_blank", "noopener,noreferrer");
        },
      },
    });
    // Kumi 换了外观：告诉应用（模板跟随时会跟着换）
    const offTheme = onThemeChange((t) => host.setContext({ theme: t }));
    return () => {
      offTheme();
      host.dispose();
    };
  }, [frameReady, url, version, appRef, scopes, confirmTool, confirmLink]);

  return {
    frame,
    prompts,
    frameReady,
    /** 运行窗口的地址（manifest 的入口） */
    entryUrl: entryUrlOf(detail),
    /** AppFrame 的 key：换版本或补好权限后重新加载 */
    frameKey: `${appRef}@${version}#${frameKey}`,
    reloadFrame: () => setFrameKey((k) => k + 1),
    approvals,
    dropApproval: (actionId: string) => setApprovals((list) => list.filter((a) => a.actionId !== actionId)),
    denied,
    setDenied,
  };
}

/** 运行窗口的地址：发布地址 + manifest 的入口；地址不合法时空串（AppFrame 显示「应用地址不可用」） */
function entryUrlOf(detail: AppDetail | null): string {
  if (!detail?.url) return "";
  try {
    return new URL(detail.manifest.entry.replace(/^\//, ""), detail.url).toString();
  } catch {
    return "";
  }
}
