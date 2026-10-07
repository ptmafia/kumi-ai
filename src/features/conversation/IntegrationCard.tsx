import { useCallback, useEffect, useState } from "react";
import { Cable } from "lucide-react";
import { api } from "@/api";
import { go } from "@/app/useRoute";
import { useOAuthDone } from "@/features/connections/integrations/api";
import { connectionState, type Connection } from "@/features/connections/integrations/model";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import type { IntegrationRef } from "./types";

/**
 * 会话里 save_integration / test_integration 之后的集成卡片（docs/superpowers/specs/2026-10-07-integrations-design.md §4）：
 * 名称、状态（草稿 / 可用）、连接状态；「去连接」（还没连接时）与「打开集成」都去「连接与能力 → 系统集成」里这个集成的详情。
 * 凭据只在那里填，对话里不出现。
 * 连接状态以 GET /integrations/:id/connection 为准（显示时取一次、回到页面或授权完成时再取）：工具结果只是当时的状态，
 * 用户可能已经去连接过了；取不到（集成被删、没有权限）时退回工具结果里的。
 */
export function IntegrationCard({ integration }: { integration: IntegrationRef }) {
  const open = () => go({ name: "connections", tab: "integrations", id: integration.id });
  const state = integration.status === "ready" ? t("可用") : t("草稿");
  const [live, setLive] = useState<Connection | null>(null);
  const load = useCallback(() => {
    api<Connection>(`/integrations/${integration.id}/connection`)
      .then(setLive)
      .catch(() => {});
  }, [integration.id]);
  useEffect(() => {
    load();
    const onVisible = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);
  useOAuthDone(load);
  const status = live ? connectionState(live) : integration.connected === true ? "connected" : integration.connected === false ? "disconnected" : "unknown";
  const connection = status === "connected" ? t("已连接") : status === "disconnected" ? t("未连接") : status === "reauth" ? t("需要重新授权") : null;
  return (
    <div className="flex max-w-md items-center gap-3 rounded-lg border border-border-soft bg-surface px-3 py-2.5">
      <span aria-hidden className="flex h-10 w-13 shrink-0 items-center justify-center rounded-sm border border-border-strong bg-surface-2">
        <Cable className="size-4 text-ink-3" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-ui font-medium text-ink">{integration.name}</p>
        <p className="m-0 text-caption text-ink-3">
          {t("系统集成")} · {state}
          {connection && ` · ${connection}`}
        </p>
      </div>
      {status !== "connected" && (
        <Button variant="ghost" size="sm" onClick={open}>
          {t("去连接")}
        </Button>
      )}
      <Button variant="secondary" size="sm" onClick={open}>
        {t("打开集成")}
      </Button>
    </div>
  );
}
