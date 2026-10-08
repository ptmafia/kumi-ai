import type { AppSummary } from "../../../shared/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AppIcon } from "./AppIcon";
import { STAGE_LABEL, stageOf } from "./creation";
import { t } from "@/lib/i18n";

/**
 * 探索应用页的卡片（spec 2026-10-06 §6）。作者自己的卡片多一个「分享…」（打开通用分享对话框）并标出阶段
 * （仅自己可见 → 已分享到空间 → 已上架商店）；能编辑的应用多一个「继续迭代」（docs/superpowers/specs/2026-10-07-app-creation-design.md §2.5）。
 */
export function AppCard({
  app,
  onOpen,
  onShare,
  onUninstall,
  onIterate,
  onPreview,
}: {
  app: AppSummary;
  onOpen: () => void;
  onShare?: () => void;
  onUninstall?: () => void;
  onIterate?: () => void;
  /** K-39：安装前先看看（说明、作者、版本、需要的权限） */
  onPreview?: () => void;
}) {
  const stage = stageOf(app);
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4">
      <div className="flex items-start gap-3">
        <AppIcon name={app.name} iconUrl={app.iconUrl} className="size-10 rounded-lg text-body" />
        <div className="min-w-0 flex-1">
          <p className="m-0 truncate text-ui font-semibold text-ink">{app.name}</p>
          <p className="m-0 truncate text-caption text-ink-3">
            {app.ownerName || t("未知作者")} · v{app.version} · {app.installs === 1 ? t("1 人在用") : t("{n} 人在用", { n: app.installs })}
          </p>
        </div>
        {app.source === "store" && <Badge variant="info">{t("商店")}</Badge>}
        {app.mine && (
          // 英文 / 日文更长：标签可以收缩截断（悬停看全文），不把应用名挤没
          <Badge variant={stage === "private" ? "neutral" : stage === "listed" ? "info" : "ok"} className="min-w-0 shrink" title={STAGE_LABEL[stage]}>
            <span className="truncate">{STAGE_LABEL[stage]}</span>
          </Badge>
        )}
      </div>
      <p className="m-0 line-clamp-2 min-h-[2.6em] text-caption text-ink-2">{app.description || t("没有简介")}</p>
      {!app.available && <p className="m-0 text-caption text-warn-fg">{app.unavailableReason ? t(app.unavailableReason) : null}</p>}
      <div className="flex items-center gap-2">
        {app.available && (
          <Button size="sm" variant={app.installed ? "secondary" : "primary"} onClick={onOpen}>
            {app.installed ? t("打开") : t("安装")}
          </Button>
        )}
        {!app.available && app.installed && onUninstall && (
          <Button size="sm" variant="secondary" onClick={onUninstall}>
            {t("卸载")}
          </Button>
        )}
        {onPreview && (
          <Button size="sm" variant="ghost" onClick={onPreview}>
            {t("详情")}
          </Button>
        )}
        {onIterate && (
          <Button size="sm" variant="ghost" onClick={onIterate}>
            {t("接着改")}
          </Button>
        )}
        {onShare && (
          <Button size="sm" variant="ghost" onClick={onShare}>
            {t("分享…")}
          </Button>
        )}
      </div>
    </div>
  );
}
