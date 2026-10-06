import type { AppSummary } from "../../../shared/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AppIcon } from "./AppIcon";

/** 探索应用页的卡片（spec 2026-10-06 §6）。作者自己的卡片多一个分享开关。 */
export function AppCard({ app, onOpen, onToggleShare, onUninstall }: { app: AppSummary; onOpen: () => void; onToggleShare?: () => void; onUninstall?: () => void }) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4">
      <div className="flex items-start gap-3">
        <AppIcon name={app.name} iconUrl={app.iconUrl} className="size-10 rounded-lg text-body" />
        <div className="min-w-0 flex-1">
          <p className="m-0 truncate text-ui font-semibold text-ink">{app.name}</p>
          <p className="m-0 truncate text-caption text-ink-3">
            {app.ownerName || "未知作者"} · v{app.version} · {app.installs} 人在用
          </p>
        </div>
        {app.source === "store" && <Badge variant="info">商店</Badge>}
        {app.mine && <Badge variant={app.visibility === "workspace" ? "ok" : "neutral"}>{app.visibility === "workspace" ? "已分享" : "仅自己可见"}</Badge>}
      </div>
      <p className="m-0 line-clamp-2 min-h-[2.6em] text-caption text-ink-2">{app.description || "没有简介"}</p>
      {!app.available && <p className="m-0 text-caption text-warn-fg">{app.unavailableReason}</p>}
      <div className="flex items-center gap-2">
        {app.available && (
          <Button size="sm" variant={app.installed ? "secondary" : "primary"} onClick={onOpen}>
            {app.installed ? "打开" : "安装"}
          </Button>
        )}
        {!app.available && app.installed && onUninstall && (
          <Button size="sm" variant="secondary" onClick={onUninstall}>
            卸载
          </Button>
        )}
        {onToggleShare && (
          <Button size="sm" variant="ghost" onClick={onToggleShare}>
            {app.visibility === "workspace" ? "取消分享" : "分享到空间"}
          </Button>
        )}
      </div>
    </div>
  );
}
