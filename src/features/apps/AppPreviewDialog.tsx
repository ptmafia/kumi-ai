import { useEffect, useState } from "react";
import { api } from "@/api";
import type { AppDetail, AppSummary } from "../../../shared/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { AppIcon } from "./AppIcon";
import { t } from "@/lib/i18n";

/**
 * 探索应用里的「详情」（K-39）：安装前先看看——说明、作者、版本、在用人数、需要的权限、给 Agent 用的工具。
 * 权限说明取应用详情（与安装确认页同一份）。
 */
export function AppPreviewDialog({ app, onClose, onOpen }: { app: AppSummary; onClose: () => void; onOpen: () => void }) {
  const [detail, setDetail] = useState<AppDetail | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<AppDetail>(`/apps/${encodeURIComponent(app.ref)}`)
      .then(setDetail)
      .catch((e) => setError((e as Error).message));
  }, [app.ref]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <AppIcon name={app.name} iconUrl={app.iconUrl} className="size-10 rounded-lg text-body" />
            <div className="min-w-0">
              <DialogTitle>{app.name}</DialogTitle>
              <DialogDescription>
                {app.ownerName || t("未知作者")} · v{app.version} · {app.installs === 1 ? t("1 人在用") : t("{n} 人在用", { n: app.installs })}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogBody>
          <p className="m-0 text-ui whitespace-pre-wrap text-ink-2">{app.description || t("没有简介")}</p>
          <section className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface-2 p-3">
            <p className="m-0 text-ui font-medium text-ink">{t("需要的权限")}</p>
            {error ? (
              <p role="alert" className="m-0 text-caption text-err-fg">
                {t("加载失败：{error}", { error })}
              </p>
            ) : !detail ? (
              <Skeleton className="h-10 w-full" />
            ) : detail.permissions.length === 0 ? (
              <p className="m-0 text-caption text-ink-3">{t("不需要任何权限，只是一个页面。")}</p>
            ) : (
              <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-caption text-ink-2">
                {detail.permissions.map((p) => (
                  <li key={p.scope}>{p.label}</li>
                ))}
              </ul>
            )}
            {detail && detail.manifest.tools.length > 0 && (
              <p className="m-0 text-caption text-ink-2">
                {detail.manifest.tools.length === 1 ? t("还给 Agent 提供 1 个工具。") : t("还给 Agent 提供 {n} 个工具。", { n: detail.manifest.tools.length })}
              </p>
            )}
          </section>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {t("关闭")}
          </Button>
          {app.available && (
            <Button
              onClick={() => {
                onClose();
                onOpen();
              }}
            >
              {app.installed ? t("打开") : t("安装")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
