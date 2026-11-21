import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, apiFetch, post } from "@/api";
import { LONG_TIMEOUT_MS, isTransientError } from "@/lib/apiClient";
import { nextPollDelay } from "./previewPoll";
import { FilePreviewBody, ProjectPreviewPanel, type ProjectPreviewState } from "./FileAsset";
import { TEXT_PREVIEW_MAX_BYTES, assetKind, type Asset, type AssetKind } from "./model";
import type { FontInfo } from "./FileAsset";
import { t } from "@/lib/i18n";

/**
 * 文件资产的取文件与预览。下载接口 GET /api/assets/:id/file 一律 attachment、要带工作空间头：
 * 预览统一 fetch 成 blob 再生成 blob: 地址，不在本站源下内联打开用户产出的内容。
 */
/** 相对 /api 的路径（apiFetch 自己加前缀） */
export const assetFilePath = (id: string, sha?: string) => `/assets/${encodeURIComponent(id)}/file${sha ? `?sha=${sha}` : ""}`;

export async function fetchAssetBlob(id: string, sha?: string): Promise<Blob> {
  const r = await apiFetch(assetFilePath(id, sha));
  if (!r.ok) throw new Error(r.status === 404 ? t("资产文件不存在") : t("读取资产文件失败（HTTP {status}）", { status: r.status }));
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
  const needsBlob = kind === "pdf" || kind === "image" || kind === "font" || (kind === "text" && (asset.data.size ?? 0) <= TEXT_PREVIEW_MAX_BYTES);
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
  return <FilePreviewBody kind={effectiveKind} name={asset.data.fileName ?? asset.name} url={state.url} text={state.text} entries={asset.data.entries} error={state.error} font={(asset.data as { font?: FontInfo }).font} />;
}

/**
 * 项目包的运行预览：启动 / 重启（POST /assets/:id/preview），启动中每 2 秒查一次状态，就绪后每 60 秒查一次
 * （服务端借此给预览沙箱续期，页面开着就不会被回收）。查询暂时失败（网络、超时、5xx）不判失败，按退避再查
 * （previewPoll.ts）；只有服务端明确的 4xx 才显示失败。
 */
export function useProjectPreview(assetId: string) {
  const [state, setState] = useState<ProjectPreviewState>({ status: "idle" });
  /** 连续暂时失败的次数；成功一次就清零 */
  const [failures, setFailures] = useState(0);
  useEffect(() => {
    let alive = true;
    api<ProjectPreviewState>(`/assets/${assetId}/preview`)
      .then((s) => alive && setState(s))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [assetId]);
  useEffect(() => {
    const delay = nextPollDelay(state.status, failures);
    if (delay === null) return;
    let alive = true;
    const timer = setTimeout(() => {
      api<ProjectPreviewState>(`/assets/${assetId}/preview`)
        .then((s) => {
          if (!alive) return;
          setFailures(0);
          setState(s);
        })
        .catch((e) => {
          if (!alive) return;
          if (isTransientError(e)) setFailures((n) => n + 1);
          else setState({ status: "failed", error: (e as Error).message, retryable: false });
        });
    }, delay);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [assetId, state, failures]);
  const start = (restart = false) => {
    setState({ status: "starting", log: [t("正在准备执行环境…")] });
    post<ProjectPreviewState>(`/assets/${assetId}/preview${restart ? "?restart=1" : ""}`, {}, { timeoutMs: LONG_TIMEOUT_MS })
      .then(setState)
      .catch((e) => setState({ status: "failed", error: (e as Error).message, retryable: isTransientError(e) }));
  };
  return { state, start };
}

export function ProjectPreview({ assetId, canStart }: { assetId: string; canStart: boolean }) {
  const { state, start } = useProjectPreview(assetId);
  return <ProjectPreviewPanel state={state} canStart={canStart} onStart={start} />;
}
