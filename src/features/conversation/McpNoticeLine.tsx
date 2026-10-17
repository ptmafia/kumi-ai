import { useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { go } from "@/app/useRoute";
import { joinList, locale, t } from "@/lib/i18n";
import { useOAuthDone } from "@/features/connections/integrations/api";
import { startMcpAuthorization } from "@/features/cards/McpAuthorizeCard";
import type { McpNoticeServer } from "../../../shared/mcp-health";
import { serverText } from "./serverText";

const quote = (name: string) => (locale() === "en" ? `"${name}"` : `「${name}」`);

/** 这一行的文字（纯函数，node 测试直接加载）：pending 是还没处理好的服务；canAuthorize = 当前用户能重新授权（工作空间所有者） */
export function mcpNoticeText(pending: McpNoticeServer[], canAuthorize: boolean): string {
  if (!pending.length) return "";
  const ownerTail = !canAuthorize && pending.some((s) => s.reauth) ? (locale() === "en" ? " " : "") + t("请工作空间所有者重新授权。") : "";
  if (pending.length > 1) return t("{names}连不上，这次没能用上它们。", { names: joinList(pending.map((s) => quote(s.name))) }) + ownerTail;
  const [s] = pending;
  if (s.reauth) return t("{name}的授权已过期，这次没能用上它。", { name: quote(s.name) }) + ownerTail;
  return s.reason ? t("{name}连不上，这次没能用上它（{reason}）。", { name: quote(s.name), reason: serverText(s.reason) }) : t("{name}连不上，这次没能用上它。", { name: quote(s.name) });
}

/**
 * MCP 服务用到时连不上（server/engine/mcp-notice.ts）：一行，能就地处理——
 * OAuth 型凭据过期给「重新授权「X」」（所有者），其余给「去检查连接」；同一运行几个服务合成这一行。
 * 授权完成（回调页经同源频道通知）后这一项算处理好了；全部处理好后变成「已重新授权「X」」+「重新回答」（能重新生成这一轮时）。
 */
export function McpNoticeLine({ servers, canAuthorize, onReanswer }: { servers: McpNoticeServer[]; canAuthorize: boolean; onReanswer?: () => void }) {
  const [done, setDone] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  useOAuthDone((m) => {
    if (m.kind !== "mcp" || !m.id || !servers.some((s) => s.id === m.id)) return;
    setDone((d) => (d.includes(m.id!) ? d : [...d, m.id!]));
    setOpened(null);
  });
  const pending = servers.filter((s) => !done.includes(s.id));
  const fixed = servers.filter((s) => done.includes(s.id));
  const authorize = async (s: McpNoticeServer) => {
    setBusy(s.id);
    const r = await startMcpAuthorization(s.id);
    setBusy(null);
    if (r === "authorized") setDone((d) => [...d, s.id]);
    else if (r) setOpened(r);
  };
  const reauthable = canAuthorize ? pending.filter((s) => s.reauth) : [];
  const needsCheck = pending.length > reauthable.length;
  const check = () => go({ name: "connections", tab: "mcp", ...(pending.length === 1 ? { id: pending[0].id } : {}), ...(location.hash.startsWith("#/") ? { back: location.hash } : {}) });

  if (!pending.length)
    return (
      <div role="status" data-mcp-notice="resolved" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border-soft bg-surface px-3 py-2 text-ui text-ink-2">
        <CheckCircle2 aria-hidden className="size-4 shrink-0 text-ok-fg" />
        <span className="min-w-0 flex-1 break-words">{t("已重新授权{names}。", { names: joinList(fixed.map((s) => quote(s.name))) })}</span>
        {onReanswer && (
          <Button size="sm" variant="secondary" onClick={onReanswer}>
            {t("重新回答")}
          </Button>
        )}
      </div>
    );
  return (
    <div role="note" data-mcp-notice="pending" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg">
      <AlertTriangle aria-hidden className="size-4 shrink-0" />
      <span className="min-w-48 flex-1 break-words">
        {mcpNoticeText(pending, canAuthorize)}
        {opened && (
          <>
            {" "}
            <a className="text-caption underline underline-offset-4" href={opened} target="_blank" rel="noopener noreferrer">
              {t("没有弹出窗口？点这里打开授权页面")}
            </a>
          </>
        )}
      </span>
      <span className="ml-auto flex flex-wrap items-center gap-2">
        {reauthable.map((s) => (
          <Button key={s.id} size="sm" disabled={busy === s.id} onClick={() => void authorize(s)}>
            {t("重新授权{name}", { name: quote(s.name) })}
          </Button>
        ))}
        {needsCheck && (
          <Button size="sm" variant={reauthable.length ? "ghost" : "secondary"} onClick={check}>
            {t("去检查连接")}
          </Button>
        )}
      </span>
    </div>
  );
}
