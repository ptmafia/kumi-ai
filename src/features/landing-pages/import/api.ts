/**
 * 导入网页的接口（server/landing-pages/import.ts；契约 shared/landing-pages/import.ts）。
 * 上传用 XMLHttpRequest 拿进度（大 ZIP 上传要几十秒）；其余是普通 JSON 接口。
 */
import { api, del, post, workspaceId } from "@/api";
import { locale, t } from "@/lib/i18n";
import type { ImportCommitBody, ImportView } from "../../../../shared/landing-pages/import.ts";

const enc = encodeURIComponent;
export const listImports = () => api<{ imports: ImportView[] }>("/landing-pages/imports").then((r) => r.imports);
export const getImport = (id: string) => api<ImportView>(`/landing-pages/imports/${enc(id)}`);
export const startUrlImport = (url: string) => post<ImportView>("/landing-pages/imports", { url });
export const retryImport = (id: string) => post<ImportView>(`/landing-pages/imports/${enc(id)}/retry`);
export const deleteImport = (id: string) => del(`/landing-pages/imports/${enc(id)}`);
export const importPreview = (id: string) => api<{ html: string }>(`/landing-pages/imports/${enc(id)}/preview`, { timeoutMs: 60_000 });
export const commitImport = (id: string, body: ImportCommitBody) => post<{ pageId: string }>(`/landing-pages/imports/${enc(id)}/commit`, body, { timeoutMs: 120_000 });
export const dismissImportRisks = (pageId: string) => post(`/landing-pages/${enc(pageId)}/import-risks/dismiss`);

/** 上传 HTML / ZIP；onProgress 给已发出的字节数；signal 取消（AbortError） */
export function uploadImport(file: Blob, kind: "html" | "zip", name: string, onProgress: (loaded: number) => void, signal?: AbortSignal): Promise<ImportView> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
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
      if (xhr.status >= 200 && xhr.status < 300 && body?.id) resolve(body as ImportView);
      else reject(Object.assign(new Error(body?.error || t("上传失败（{status}）", { status: xhr.status })), { status: xhr.status, code: body?.code }));
    };
    xhr.onerror = () => {
      done();
      reject(new Error(t("上传失败，请检查网络后重试")));
    };
    xhr.onabort = () => {
      done();
      reject(new DOMException("Cancelled", "AbortError"));
    };
    xhr.open("POST", `/api/landing-pages/imports?${new URLSearchParams({ kind, name })}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("x-workspace-id", workspaceId);
    xhr.setRequestHeader("x-locale", locale());
    xhr.send(file);
  });
}
