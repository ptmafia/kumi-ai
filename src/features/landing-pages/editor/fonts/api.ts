/**
 * 字体资产的接口（server/fonts/api.ts）：字体库列表、上传一个字体文件（原始字节，带用户确认过的家族名 / 字重 / 样式）。
 */
import { api, workspaceId } from "@/api";
import { locale, t } from "@/lib/i18n";
import type { FontKind } from "../../../../../shared/fonts/sfnt.ts";

/** 字体库里的一个字体文件（server/fonts/service.ts FontItem） */
export type FontItem = { assetId: string; name: string; url: string; sha: string; bytes: number; family: string; weight: number; style: "normal" | "italic"; glyphs: number; kind: FontKind; ownerId: string; updatedAt: number; mine: boolean };
export type StoredFont = Omit<FontItem, "ownerId" | "updatedAt" | "mine"> & { reused: boolean };

export const listFonts = () => api<{ items: FontItem[] }>("/fonts").then((r) => r.items);

/** 传一个字体文件；进度回调给已发出的字节数 */
export function uploadFont(file: File, meta: { family: string; weight: number; style: "normal" | "italic" }, onProgress: (loaded: number) => void = () => undefined, signal?: AbortSignal): Promise<StoredFont> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const qs = new URLSearchParams({ name: file.name, family: meta.family, weight: String(meta.weight), style: meta.style });
    const abort = () => xhr.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const done = () => signal?.removeEventListener("abort", abort);
    xhr.upload.onprogress = (e) => onProgress(Math.min(file.size, e.loaded));
    xhr.onload = () => {
      done();
      let body: any = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.assetId) resolve(body as StoredFont);
      else reject(new Error(body?.error || t("上传失败（{status}）", { status: xhr.status })));
    };
    xhr.onerror = () => {
      done();
      reject(new Error(t("上传失败，请检查网络后重试")));
    };
    xhr.onabort = () => {
      done();
      reject(new DOMException("Cancelled", "AbortError"));
    };
    xhr.open("POST", `/api/fonts?${qs}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("x-workspace-id", workspaceId);
    xhr.setRequestHeader("x-locale", locale());
    xhr.send(file);
  });
}
