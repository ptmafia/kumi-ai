import { AppWindow, Download, ExternalLink } from "lucide-react";
import { AttachmentIcon } from "./AttachmentIcon";
import { formatBytes } from "../../../shared/attachments";
import { Button } from "@/components/ui/button";
import { formatKB } from "@/lib/format";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/** 会话里的资产卡片（spec §7.5）。缩略图是占位，不渲染 iframe。正在查看时用墨色描边，不用强调色。 */
export function ArtifactCard({
  title,
  bytes,
  saved,
  active = false,
  onOpen,
}: {
  title: string;
  bytes: number;
  saved: boolean;
  active?: boolean;
  onOpen: () => void;
}) {
  return (
    <div className={cn("flex max-w-md items-center gap-3 rounded-lg border bg-surface px-3 py-2.5", active ? "border-ink" : "border-border-soft")}>
      <span aria-hidden className="flex h-10 w-13 shrink-0 flex-col overflow-hidden rounded-md border border-border-strong bg-surface-2">
        <span className="h-2.5 bg-selected" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-ui font-medium text-ink">{title}</p>
        <p className="m-0 text-caption text-ink-3">
          {t("HTML 页面")} · {formatKB(bytes)} · {active ? t("正在查看") : saved ? t("已保存到资产库") : t("未保存")}
        </p>
      </div>
      <Button variant="secondary" size="sm" onClick={onOpen}>
        {t("打开")}
      </Button>
    </div>
  );
}

/** 沙箱产出保存到资产库的文件（save_asset）：名称、类型、大小，「查看」去资产详情，「下载」直接下载。 */
export function FileArtifactCard({
  name,
  mimeType = "",
  kindLabel,
  size,
  onOpen,
  onDownload,
}: {
  name: string;
  /** 用来挑文件图标（压缩包、PDF、表格、图片、代码…，与资产库同一套） */
  mimeType?: string;
  kindLabel: string;
  size: number;
  onOpen: () => void;
  onDownload: () => void;
}) {
  return (
    <div className="flex max-w-md items-center gap-3 rounded-lg border border-border-soft bg-surface px-3 py-2.5">
      <span aria-hidden className="flex h-10 w-13 shrink-0 items-center justify-center rounded-md border border-border-strong bg-surface-2">
        <AttachmentIcon name={name} mimeType={mimeType} className="size-4 text-ink-3" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-ui font-medium text-ink">{name}</p>
        <p className="m-0 text-caption text-ink-3">
          {kindLabel} · {formatBytes(size)} · {t("已保存到资产库")}
        </p>
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={t("下载 {name}", { name })} onClick={onDownload}>
        <Download />
      </Button>
      <Button variant="secondary" size="sm" onClick={onOpen}>
        {t("查看")}
      </Button>
    </div>
  );
}

/**
 * 沙箱里运行的应用的预览卡（preview_app）：「打开预览」在分栏里嵌入（宽屏在右、窄屏在上），「新窗口」直接打开。
 * 不显示预览地址（内部地址，UX 审查 #22）；预览已经打开时按钮换成「已在上方 / 右侧打开」+「关闭预览」（#21）。
 */
export function PreviewCard({ title, url, active, onOpen, onClose, openLabel = t("打开预览") }: { title: string; url: string; active: boolean; onOpen: () => void; onClose?: () => void; openLabel?: string }) {
  // 窄屏（420 宽、或右侧分栏打开后会话栏变窄）：按钮组整体换到第二行，不被挤出卡片；图标框在窄时隐藏
  return (
    <div className={cn("flex max-w-md flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-surface px-3 py-2.5", active ? "border-ink" : "border-border-soft")} data-preview-card>
      <span aria-hidden className="hidden h-10 w-13 shrink-0 items-center justify-center rounded-md border border-border-strong bg-surface-2 sm:flex">
        <AppWindow className="size-4 text-ink-3" />
      </span>
      <div className="min-w-[10rem] flex-1">
        <p className="m-0 truncate text-ui font-medium text-ink" title={title}>
          {title}
        </p>
        <p className="m-0 truncate text-caption text-ink-3" data-preview-state>
          {active ? (
            <>
              <span className="md:hidden">{t("已在上方打开")}</span>
              <span className="hidden md:inline">{t("已在右侧打开")}</span>
            </>
          ) : (
            t("应用预览")
          )}
        </p>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Button variant="ghost" size="sm" asChild>
          <a href={url} target="_blank" rel="noopener noreferrer">
            <ExternalLink />
            {t("新窗口")}
          </a>
        </Button>
        {active && onClose ? (
          <Button variant="secondary" size="sm" onClick={onClose} data-preview-close>
            {t("关闭预览")}
          </Button>
        ) : (
          <Button variant="secondary" size="sm" onClick={onOpen} data-preview-open>
            {openLabel}
          </Button>
        )}
      </div>
    </div>
  );
}
