import { useEffect, useState } from "react";
import { toast } from "sonner";
import { workspaceId } from "@/api";
import { FilePreviewBody } from "./FileAsset";
import { TEXT_PREVIEW_MAX_BYTES, assetKind, type Asset, type AssetKind } from "./model";

/**
 * 文件资产的取文件与预览。下载接口 GET /api/assets/:id/file 一律 attachment、要带工作空间头：
 * 预览统一 fetch 成 blob 再生成 blob: 地址，不在本站源下内联打开用户产出的内容。
 */
export const assetFileUrl = (id: string, sha?: string) => `/api/assets/${encodeURIComponent(id)}/file${sha ? `?sha=${sha}` : ""}`;

export async function fetchAssetBlob(id: string, sha?: string): Promise<Blob> {
  const r = await fetch(assetFileUrl(id, sha), { headers: { "x-workspace-id": workspaceId } });
  if (!r.ok) throw new Error(r.status === 404 ? "资产文件不存在" : `读取资产文件失败（HTTP ${r.status}）`);
  return r.blob();
}

export function downloadFileAsset(id: string, name: string, sha?: string) {
  void fetchAssetBlob(id, sha)
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    })
    .catch((e) => toast.error((e as Error).message));
}

export function openFileAssetWindow(id: string, sha?: string) {
  // 先同步开窗口（避免被拦截），拿到 blob 后再导航过去
  const w = window.open("", "_blank");
  void fetchAssetBlob(id, sha)
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      if (w) w.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    })
    .catch((e) => {
      w?.close();
      toast.error((e as Error).message);
    });
}

/** 详情页的预览：按类型拉 blob（文本读成字符串），卸载时回收 blob: 地址。 */
export function FileAssetPreview({ asset, sha }: { asset: Asset; sha?: string }) {
  const kind = assetKind(asset);
  const needsBlob = kind === "pdf" || kind === "image" || (kind === "text" && (asset.data.size ?? 0) <= TEXT_PREVIEW_MAX_BYTES);
  const [state, setState] = useState<{ url?: string; text?: string; error?: string | null }>({});
  useEffect(() => {
    if (!needsBlob) return;
    let url: string | undefined;
    let alive = true;
    setState({});
    fetchAssetBlob(asset.id, sha)
      .then(async (blob) => {
        if (!alive) return;
        if (kind === "text") setState({ text: await blob.text() });
        else {
          url = URL.createObjectURL(blob);
          setState({ url });
        }
      })
      .catch((e) => alive && setState({ error: (e as Error).message }));
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [asset.id, sha, kind, needsBlob]);
  const effectiveKind: AssetKind = kind === "text" && !needsBlob ? "other" : kind;
  return <FilePreviewBody kind={effectiveKind} name={asset.data.fileName ?? asset.name} url={state.url} text={state.text} entries={asset.data.entries} error={state.error} />;
}
