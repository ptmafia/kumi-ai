import { useEffect, useState } from "react";
import { Download, ExternalLink, X } from "lucide-react";
import { AssetFrame, downloadAsset, openAssetWindow } from "@/components/AssetFrame";
import { Button } from "@/components/ui/button";
import { PreviewFrame } from "@/components/PreviewFrame";
import { Segmented } from "@/components/ui/segmented";
import { isImeComposing } from "@/lib/ime";
import { t } from "@/lib/i18n";
import { SideAppPanel } from "../ui-host/SideAppPanel";
import { PreviewAppView } from "../ui-host/PreviewAppView";
import { PreviewLive } from "../ui-host/PreviewLive";
import type { SideAppView } from "../ui-host/AppViewEnv";

/** 右侧分栏打开的东西：HTML 资产（content）、沙箱里运行的应用预览（url，content 为空）、或应用工具的界面（app，交互卡片 §5.5） */
export type OpenArtifact = {
  title: string;
  content: string;
  url?: string;
  app?: SideAppView;
  /** Kumi 应用预览的凭据（有就起宿主，预览里能调 Kumi） */
  appPreview?: string;
  /** 预览的状态凭据（preview_app 的 details.previewStatus）：心跳保活、预览没了时换成 Kumi 的说明页 */
  previewStatus?: string;
  /** 请 Kumi 重新启动预览（在会话里发一条消息；restored = 源码已从快照恢复）；不能发时不给 */
  reopenPreview?: (restored: boolean) => void;
};

/** 资产分栏（spec §7.5）：右侧打开（窄屏在会话上方），对话区收窄但仍可滚动、确认和输入。Esc 关闭。 */
export function ArtifactSplit({ artifact, onClose, onSave }: { artifact: OpenArtifact; onClose: () => void; onSave?: () => void }) {
  const [view, setView] = useState<"preview" | "code">("preview");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Radix 弹层（保存弹窗、Pick 下拉、菜单）只 preventDefault()，不 stopPropagation()：
      // 冒泡到这里时事件已经被它们标记为"已处理"。不检查这个会导致一次 Esc 同时关掉弹层和分栏。
      if (e.key === "Escape" && !e.defaultPrevented && !isImeComposing(e)) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (artifact.app) return <SideAppPanel view={artifact.app} onClose={onClose} />;
  return (
    <aside aria-label={t("资产：{title}", { title: artifact.title })} className="flex h-full min-w-0 flex-col border-b border-border-soft bg-surface md:border-b-0 md:border-l">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-divider px-3">
        <h2 className="m-0 min-w-0 truncate text-ui font-semibold text-ink">{artifact.title}</h2>
        {artifact.url ? (
          <>
            <span className="ml-auto" />
            <Button variant="ghost" size="sm" asChild>
              <a href={artifact.url} target="_blank" rel="noopener noreferrer">
                <ExternalLink />
                {t("新窗口")}
              </a>
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={t("关闭预览")} onClick={onClose}>
              <X />
            </Button>
          </>
        ) : (
          <>
        <Segmented
          aria-label={t("查看方式")}
          value={view}
          onChange={setView}
          options={[
            { value: "preview", label: t("预览") },
            { value: "code", label: t("代码") },
          ]}
        />
        <span className="ml-auto" />
        {/* 下载、新窗口只放图标：英文 / 日文的按钮字更长，会把标题挤没 */}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("下载")}
          title={t("下载")}
          onClick={() => downloadAsset(artifact.title, artifact.content)}
        >
          <Download />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("新窗口")}
          title={t("新窗口")}
          onClick={() => openAssetWindow(artifact.title, artifact.content)}
        >
          <ExternalLink />
        </Button>
        {onSave && (
          <Button size="sm" onClick={onSave}>
            {t("保存到资产库")}
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" aria-label={t("关闭资产")} onClick={onClose}>
          <X />
        </Button>
          </>
        )}
      </header>
      <div className="min-h-0 flex-1">
        {artifact.url && artifact.previewStatus ? (
          <PreviewLive handle={artifact.previewStatus} onReopen={artifact.reopenPreview}>
            {artifact.appPreview ? <PreviewAppView url={artifact.url} handle={artifact.appPreview} title={artifact.title} /> : <PreviewFrame url={artifact.url} title={artifact.title} />}
          </PreviewLive>
        ) : artifact.url && artifact.appPreview ? (
          <PreviewAppView url={artifact.url} handle={artifact.appPreview} title={artifact.title} />
        ) : artifact.url ? (
          <PreviewFrame url={artifact.url} title={artifact.title} />
        ) : view === "preview" ? (
          <AssetFrame title={artifact.title} content={artifact.content} />
        ) : (
          <pre className="m-0 size-full overflow-auto bg-surface-2 p-4 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{artifact.content}</pre>
        )}
      </div>
    </aside>
  );
}
