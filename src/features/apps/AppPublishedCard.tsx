import { useEffect, useState } from "react";
import { AppWindow, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { api, patch } from "@/api";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { prefillComposer } from "@/lib/composerBus";
import type { AppDetail } from "../../../shared/types";
import { ShareDialog } from "../assets/ShareDialog";
import { t } from "@/lib/i18n";
import { STAGE_LABEL, stageOf } from "./creation";

/**
 * 会话里 publish_app 之后的卡片（docs/superpowers/specs/2026-10-07-app-creation-design.md §4）：打开应用、固定到菜单（发布时已自动固定，可取消）、
 * 分享（作者）、继续迭代——就在这个会话里接着说要改什么，对话上下文都在。重新发布也显示，标出版本号。
 */
export function AppPublishedCard({ assetId, name, url, version, canEdit }: { assetId: string; name: string; url: string; version?: number; canEdit: boolean }) {
  const ref = `res:${assetId}` as const;
  const [detail, setDetail] = useState<AppDetail | null>(null);
  const [sharing, setSharing] = useState(false);
  // 分享对话框关掉后重新取一次：可见范围可能变了
  const [rev, setRev] = useState(0);
  useEffect(() => {
    // 只为几个按钮的状态（固定、作者、能否编辑）：加载失败就只给「打开应用」
    api<AppDetail>(`/apps/${encodeURIComponent(ref)}`)
      .then(setDetail)
      .catch(() => setDetail(null));
  }, [ref, rev]);
  const togglePin = async () => {
    if (!detail) return;
    const pinned = !detail.install.pinned;
    try {
      await patch(`/apps/${encodeURIComponent(ref)}/install`, { pinned });
      setDetail({ ...detail, install: { ...detail.install, pinned } });
      toast.success(pinned ? t("已固定到侧边栏") : t("已从侧边栏取消固定"));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <div className="flex max-w-xl flex-col gap-2 rounded-lg border border-border-soft bg-surface px-3 py-2.5">
      <div className="flex items-center gap-3">
        <span aria-hidden className="flex h-10 w-13 shrink-0 items-center justify-center rounded-md border border-border-strong bg-surface-2">
          <AppWindow className="size-4 text-ink-3" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="m-0 truncate text-ui font-medium text-ink">
            {t("已发布应用：{name}", { name })}
            {version !== undefined && <span className="ml-1.5 font-normal text-ink-3">v{version}</span>}
          </p>
          <p className="m-0 truncate font-mono text-caption text-ink-3">{url.replace(/^https:\/\//, "")}</p>
        </div>
        <Button variant="ghost" size="sm" asChild>
          <a href={url} target="_blank" rel="noopener noreferrer">
            <ExternalLink />
            {t("新窗口")}
          </a>
        </Button>
        <Button variant="secondary" size="sm" onClick={() => go({ name: "app", ref })}>
          {t("打开应用")}
        </Button>
      </div>
      {detail && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-divider pt-2">
          {detail.install.installed && (
            <Button variant="ghost" size="sm" onClick={() => void togglePin()}>
              {detail.install.pinned ? t("取消固定") : t("固定到侧边栏")}
            </Button>
          )}
          {detail.mine && (
            <Button variant="ghost" size="sm" onClick={() => setSharing(true)}>
              {t("分享…")}
            </Button>
          )}
          {canEdit && detail.canEdit && (
            <Button variant="ghost" size="sm" onClick={() => prefillComposer(t("接着改「{name}」：", { name: detail.name }))}>
              {t("接着改")}
            </Button>
          )}
          <span className="ml-auto text-caption text-ink-3">
            {/* 谁看得到（设置清晰度走查 P-07）：新发布的应用只有自己看得到，写出来，免得以为同事已经能用了 */}
            {stageOf(detail) === "private" ? (detail.mine ? t("目前只有你自己看得到，点「分享…」给工作空间成员") : STAGE_LABEL.private) : STAGE_LABEL[stageOf(detail)]}
            {" · "}
            {detail.install.pinned ? t("已固定在侧边栏") : t("没有固定在侧边栏")}
          </span>
        </div>
      )}
      {sharing && <ShareDialog assetId={assetId} name={name} kind="app" onClose={() => (setSharing(false), setRev((r) => r + 1))} />}
    </div>
  );
}
