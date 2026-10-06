import { FileArchive, FileText } from "lucide-react";
import { formatBytes } from "../../../shared/attachments";
import { ASSET_KIND_LABEL, assetExtLabel, assetKind, type Asset, type AssetKind } from "./model";

/**
 * 文件资产（沙箱产出的 pdf / 图片 / 代码 / 项目 zip）在资产库里的展示。
 * 纯展示组件（不依赖 @/api，可静态渲染测试）；取文件与带状态的预览在 FileAssetPreview.tsx。
 */
/** 列表页缩略卡：扩展名大字 + 类型与大小，不挂 iframe。 */
export function FileAssetThumb({ asset }: { asset: Asset }) {
  const kind = assetKind(asset);
  const Icon = kind === "zip" ? FileArchive : FileText;
  return (
    <div className="relative flex aspect-[16/10] flex-col items-center justify-center gap-1.5 border-b border-divider bg-surface-2">
      <Icon aria-hidden className="size-8 text-ink-3" />
      <span className="font-mono text-ui font-semibold text-ink-2">{assetExtLabel(asset)}</span>
      <span className="text-caption text-ink-4">
        {ASSET_KIND_LABEL[kind]} · {formatBytes(asset.data.size ?? 0)}
        {kind === "zip" && asset.data.entries ? ` · ${asset.data.entries.length} 个文件` : ""}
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
        <p className="m-0 mb-2 text-caption text-ink-3">{entries?.length ?? 0} 个文件（已跳过依赖与缓存目录）。下载后解压即可得到完整项目。</p>
        <table className="w-full border-collapse text-caption">
          <tbody>
            {(entries ?? []).map((e) => (
              <tr key={e.path} className="border-b border-divider">
                <td className="py-1 pr-3 font-mono text-ink-2">{e.path}</td>
                <td className="py-1 text-right whitespace-nowrap text-ink-4">{formatBytes(e.size)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  if (kind === "other") return <p className="m-0 p-6 text-ui text-ink-2">「{name}」这类文件不能在页面里预览，请点右上角「下载」后用本地软件打开。</p>;
  if (loading || (kind === "text" ? text === undefined : !url)) return <p className="m-0 p-6 text-ui text-ink-3">正在载入…</p>;
  // PDF 用 <object>：浏览器内置的 PDF 查看器在独立进程里渲染；不用 iframe（设计规范规则 5：iframe 只给 AssetFrame，
  // 而带 sandbox 的 iframe 里 Chrome 会拒绝显示 PDF）。地址是 blob:，内容不以本站源内联执行。
  if (kind === "pdf")
    return (
      <object data={url} type="application/pdf" aria-label={name} className="size-full">
        <p className="m-0 p-6 text-ui text-ink-2">浏览器无法内嵌显示这个 PDF，请点右上角「下载」或「新窗口打开」。</p>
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

