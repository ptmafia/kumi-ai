import { useRef, useState } from "react";
import { CheckCircle2, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { post } from "@/api";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import { safeExternalUrl } from "@/lib/url";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { expectOAuthWindow, useOAuthDone } from "@/features/connections/integrations/api";

/** save_mcp / list_mcp_tools 的结果里要授权、要密钥的那一段（server/engine/mcp-build-tools.ts accessNeeded） */
export type McpAccessNeed = { kind: "authorize" | "secret"; id: string; name: string };

/** 工具结果 → 要不要挂授权卡（纯函数，node 测试直接加载）；结果不是这个形状时 undefined */
export function parseMcpAccessNeed(resultText: string | undefined): McpAccessNeed | undefined {
  if (!resultText) return undefined;
  try {
    const v = JSON.parse(resultText.replace(/^\[step:[^\]]*\]\n/, ""));
    const m = v?.mcp;
    if (!m || typeof m.id !== "string" || !m.id) return undefined;
    const kind = v.needsAuthorization === true ? "authorize" : v.needsSecret === true ? "secret" : null;
    return kind ? { kind, id: m.id, name: typeof m.name === "string" && m.name ? m.name : m.id } : undefined;
  } catch {
    return undefined;
  }
}

const openMcpPage = () => go({ name: "connections", tab: "mcp" });

/**
 * 发起 MCP 的 OAuth 授权（与连接页「授权」同一个接口 POST /mcp/:id/authorize）：已经授权过返回 "authorized"；
 * 否则新窗口打开授权页并返回地址（noopener 看不出弹窗有没有被拦，调用方再给一个可点的链接）；出错已提示，返回 null。
 * 会话里的授权卡与「用到时连不上」的提醒（McpNoticeLine）共用。
 */
export async function startMcpAuthorization(id: string): Promise<"authorized" | string | null> {
  try {
    const r = await post<{ authorized: boolean; authorizationUrl: string | null }>(`/mcp/${id}/authorize`, { returnTo: location.hash || undefined }, { timeoutMs: LONG_TIMEOUT_MS });
    if (r.authorized) return "authorized";
    const url = safeExternalUrl(r.authorizationUrl);
    if (!url) {
      toast.error(t("授权服务器返回的跳转地址无效"));
      return null;
    }
    expectOAuthWindow();
    window.open(url, "_blank", "noopener,noreferrer");
    return url;
  } catch (e) {
    toast.error((e as Error).message);
    return null;
  }
}

/**
 * 会话里的 MCP 授权卡（Kumi 的「接入 MCP」搭建）：
 * - 要 OAuth：「去授权」与连接页的「授权」按钮同一个接口（POST /mcp/:id/authorize，下发绑定浏览器的 state Cookie），
 *   在新窗口打开授权页；noopener 的 window.open 看不出有没有被拦下，所以打开后再给一个可点的链接。用户授权完回到会话说「好了」。
 * - 要密钥：密钥只在 MCP 连接页面里填，卡片只给「去填写」。
 */
export function McpAuthorizeCard({ need, onAuthorized }: { need: McpAccessNeed; /** 授权完成时替用户接着说（最后一轮、能发消息时给） */ onAuthorized?: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const [authorized, setAuthorized] = useState(false);
  const told = useRef(false);
  // 回调页通知这个连接授权成功：卡片直接变成「已经授权过了」，并替用户接着做（先答后建：人只做授权这一步，不用回来说「好了」）
  useOAuthDone((m) => {
    if (m.kind !== "mcp" || m.id !== need.id) return;
    setAuthorized(true);
    if (onAuthorized && !told.current) {
      told.current = true;
      onAuthorized(t("「{name}」授权好了，请接着做完刚才的事。", { name: need.name }));
    }
  });
  const authorize = async () => {
    setBusy(true);
    const r = await startMcpAuthorization(need.id);
    setBusy(false);
    if (r === "authorized") setAuthorized(true);
    else if (r) setOpened(r);
  };
  const secret = need.kind === "secret";
  const title = authorized
    ? t("「{name}」已经授权过了", { name: need.name })
    : secret
      ? t("「{name}」需要密钥", { name: need.name })
      : t("「{name}」需要授权", { name: need.name });
  const description = authorized
    ? told.current
      ? t("已经告诉 Kumi 接着做。")
      : t("回到对话里说「好了」，继续接入。")
    : secret
      ? t("密钥只在 MCP 连接页面里填，不要发在对话里。填好后回到这里说「好了」。")
      : opened
        ? t("在新打开的窗口里登录并同意，完成后回到这里说「好了」。")
        : t("点「去授权」，在新窗口里登录并同意，完成后回到这里说「好了」。");
  return (
    <section
      aria-label={title}
      className={
        authorized
          ? "flex max-w-md flex-wrap items-center gap-3 rounded-lg border border-border-soft bg-surface px-3 py-2.5"
          : "flex max-w-md flex-wrap items-center gap-3 rounded-lg border border-warn-border bg-warn-surface px-3 py-2.5"
      }
    >
      <span aria-hidden className={authorized ? "text-ok-fg" : "text-warn-fg"}>
        {authorized ? <CheckCircle2 className="size-4" /> : <KeyRound className="size-4" />}
      </span>
      <div className="min-w-48 flex-1">
        <p className="m-0 text-ui font-medium text-ink">{title}</p>
        <p className="m-0 text-caption text-ink-2">{description}</p>
        {opened && (
          <a className="text-caption" href={opened} target="_blank" rel="noopener noreferrer">
            {t("没有弹出窗口？点这里打开授权页面")}
          </a>
        )}
      </div>
      {!authorized && (
        <div data-actions="true" className="ml-auto flex flex-wrap items-center gap-2">
          {secret ? (
            <Button size="sm" onClick={openMcpPage}>
              {t("去填写")}
            </Button>
          ) : (
            <Button size="sm" disabled={busy} onClick={() => void authorize()}>
              {opened ? t("重新打开授权") : t("去授权")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
