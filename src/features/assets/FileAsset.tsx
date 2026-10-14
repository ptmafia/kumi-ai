import { formatBytes } from "../../../shared/attachments";
import { isVendorHostedUrl } from "../../../shared/hosted-url";
import { PreviewFrame } from "@/components/PreviewFrame";
import { Button } from "@/components/ui/button";
import { AppIcon } from "@/features/apps/AppIcon";
import { FILE_ICON, fileIconKind } from "./assetIcon";
import { ASSET_KIND_LABEL, assetExtLabel, assetKind, type Asset, type AssetKind } from "./model";
import { t } from "@/lib/i18n";

/**
 * 文件资产（沙箱产出的 pdf / 图片 / 代码 / 项目 zip）在资产库里的展示。
 * 纯展示组件（不依赖 @/api，可静态渲染测试）；取文件与带状态的预览在 FileAssetPreview.tsx。
 */
/** 列表页缩略卡：扩展名大字 + 类型与大小，不挂 iframe。 */
export function FileAssetThumb({ asset }: { asset: Asset }) {
  const kind = assetKind(asset);
  // 与资产库列表同一套文件图标（assetIcon.ts），按 MIME 与扩展名细分
  const Icon = FILE_ICON[fileIconKind(asset.data?.fileName ?? asset.name, asset.data?.mimeType)];
  return (
    <div className="relative flex aspect-[16/10] flex-col items-center justify-center gap-1.5 border-b border-divider bg-surface-2">
      <Icon aria-hidden className="size-8 text-ink-3" />
      <span className="font-mono text-ui font-semibold text-ink-2">{assetExtLabel(asset)}</span>
      <span className="text-caption text-ink-3">
        {ASSET_KIND_LABEL[kind]} · {formatBytes(asset.data.size ?? 0)}
        {kind === "zip" && asset.data.entries ? " · " + (asset.data.entries.length === 1 ? t("1 个文件") : t("{n} 个文件", { n: asset.data.entries.length })) : ""}
      </span>
    </div>
  );
}

/** 预览主体（纯展示，可静态渲染测试）。url = blob: 地址；text = 文本内容；entries = zip 清单。 */
export function FilePreviewBody({
  kind,
  name,
  url,
  text,
  entries,
  loading,
  error,
}: {
  kind: AssetKind;
  name: string;
  url?: string;
  text?: string;
  entries?: { path: string; size: number }[];
  loading?: boolean;
  error?: string | null;
}) {
  if (error) return <p role="alert" className="m-0 p-6 text-ui text-err-fg">{error}</p>;
  if (kind === "zip")
    return (
      <div className="size-full overflow-auto p-4">
        <p className="m-0 mb-2 text-caption text-ink-3">{entries?.length === 1
            ? t("1 个文件（已跳过依赖与缓存目录）。下载后解压即可得到完整项目。")
            : t("{n} 个文件（已跳过依赖与缓存目录）。下载后解压即可得到完整项目。", { n: entries?.length ?? 0 })}</p>
        <table className="w-full border-collapse text-caption">
          <tbody>
            {(entries ?? []).map((e) => (
              <tr key={e.path} className="border-b border-divider">
                <td className="py-1 pr-3 font-mono text-ink-2">{e.path}</td>
                <td className="py-1 text-right whitespace-nowrap text-ink-3">{formatBytes(e.size)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  if (kind === "other") return <p className="m-0 p-6 text-ui text-ink-2">{t("「{name}」这类文件不能在页面里预览，请点右上角「下载」后用本地软件打开。", { name })}</p>;
  if (loading || (kind === "text" ? text === undefined : !url)) return <p className="m-0 p-6 text-ui text-ink-3">{t("正在载入…")}</p>;
  // PDF 用 <object>：浏览器内置的 PDF 查看器在独立进程里渲染；不用 iframe（设计规范规则 5：iframe 只给 AssetFrame，
  // 而带 sandbox 的 iframe 里 Chrome 会拒绝显示 PDF）。地址是 blob:，内容不以本站源内联执行。
  if (kind === "pdf")
    return (
      <object data={url} type="application/pdf" aria-label={name} className="size-full">
        <p className="m-0 p-6 text-ui text-ink-2">{t("浏览器无法内嵌显示这个 PDF，请点右上角「下载」或「新窗口打开」。")}</p>
      </object>
    );
  if (kind === "image")
    return (
      <div className="flex size-full items-center justify-center overflow-auto bg-surface-2 p-4">
        <img src={url} alt={name} className="max-h-full max-w-full object-contain" />
      </div>
    );
  return <pre className="m-0 size-full overflow-auto bg-surface-2 p-4 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{text}</pre>;
}


export type ProjectPreviewState = {
  status: "idle" | "starting" | "ready" | "failed";
  url?: string;
  error?: string;
  log?: string[];
  /** 前端判断：false = 重试也不会好（平台没开通执行服务、没有权限等 4xx），不给「重试」 */
  retryable?: boolean;
};

/**
 * 项目包的运行预览面板（纯展示）：未启动 → 「启动预览」；启动中 → 阶段日志；就绪 → 嵌入预览；失败 → 原因与重试。
 * 预览在执行环境里真正跑起来（静态服务 / npm build / npm start），约 30 分钟没人看会自动关闭。
 */
export function ProjectPreviewPanel({ state, canStart, onStart }: { state: ProjectPreviewState; canStart: boolean; onStart: (restart?: boolean) => void }) {
  if (state.status === "ready" && state.url)
    return (
      <div className="flex size-full flex-col">
        <div className="flex items-center gap-2 border-b border-divider px-3 py-1.5 text-caption text-ink-3">
          <span className="min-w-0 truncate font-mono">{state.url}</span>
          <span className="ml-auto" />
          <a href={state.url} target="_blank" rel="noopener noreferrer" className="text-ink-2">
            {t("新窗口打开")}
          </a>
          {canStart && (
            <Button variant="ghost" size="sm" onClick={() => onStart(true)}>
              {t("重新启动")}
            </Button>
          )}
        </div>
        <div className="min-h-0 flex-1">
          <PreviewFrame url={state.url} title={t("项目预览")} />
        </div>
      </div>
    );
  return (
    <div className="flex size-full flex-col items-center justify-center gap-3 p-6 text-center">
      {state.status === "starting" ? (
        <>
          <p className="m-0 text-ui text-ink-2">{t("正在执行环境里启动项目…")}</p>
          <ol className="m-0 list-none p-0 text-caption text-ink-3">
            {(state.log ?? []).map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ol>
        </>
      ) : state.status === "failed" ? (
        <>
          <p role="alert" className="m-0 max-w-xl text-ui whitespace-pre-wrap text-err-fg">{state.error}</p>
          {canStart && state.retryable !== false && (
            <Button variant="secondary" size="sm" onClick={() => onStart(true)}>
              {t("重试")}
            </Button>
          )}
        </>
      ) : (
        <>
          <p className="m-0 max-w-md text-ui text-ink-2">
            {t("在执行环境里运行这个项目并预览，约 30 分钟没人查看会自动关闭。")}
          </p>
          {canStart ? (
            <Button onClick={() => onStart(false)}>{t("启动预览")}</Button>
          ) : (
            <p className="m-0 text-caption text-ink-3">{t("启动预览需要所有者或编辑者权限。")}</p>
          )}
        </>
      )}
    </div>
  );
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** 已发布应用的缩略卡：访问主机（供应商默认域名时写「Kumi 托管」，shared/hosted-url.ts）+ 状态 */
export function AppAssetThumb({ asset }: { asset: Asset }) {
  const down = !!asset.data.unpublishedAt;
  const url = asset.data.url ?? "";
  return (
    <div className="relative flex aspect-[16/10] flex-col items-center justify-center gap-1.5 border-b border-divider bg-surface-2 px-3">
      <AppIcon name={asset.name} iconUrl={asset.data.iconData} className="size-10 rounded-lg text-body" />
      {isVendorHostedUrl(url) ? <span className="max-w-full truncate text-caption text-ink-2">{t("Kumi 托管")}</span> : <span className="max-w-full truncate font-mono text-caption text-ink-2">{hostOf(url)}</span>}
      <span className={down ? "text-caption text-err-fg" : "text-caption text-ink-3"}>{down ? t("已停用") : t("已发布 · v{n}", { n: asset.data.version ?? 1 })}</span>
    </div>
  );
}
