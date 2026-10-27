/**
 * 附件预上传：输入框里选好 / 粘贴 / 拖入文件就开始传（会话页 POST /sessions/:id/uploads，首页 POST /uploads；请求体是文件原始字节），
 * 用 XMLHttpRequest 拿上传进度。服务端存成待发送：会话页发消息时按 id 认领，首页建会话时认领进新会话（server/engine/uploads.ts）。
 */
import type { AttachmentRef } from "../../../shared/attachments";
import { workspaceId } from "@/api";
import { API_MESSAGES, UPLOAD_TIMEOUT_MS, errorMessageFor } from "@/lib/apiClient";
import { emitAppEvent } from "@/lib/appEvents";
import { locale } from "@/lib/i18n";

/** prefill：上手时选了「上传表格」，服务端按这份表格配的一整句（shared/onboarding.ts adoptUploadPrefill） */
export type UploadedRef = AttachmentRef & { prefill?: string };
export type UploadHandle = { promise: Promise<UploadedRef>; abort: () => void };

/** 上传失败的说明：服务端给了原因就用它，否则按状态码 */
export function uploadErrorMessage(status: number, body: string): string {
  try {
    const j = JSON.parse(body) as { error?: unknown };
    if (j && typeof j.error === "string" && j.error) return j.error;
  } catch {
    // 落到按状态码
  }
  return errorMessageFor(status);
}

/** base：上传接口（"/sessions/<id>/uploads" 或 "/uploads"） */
export function uploadAttachment(base: string, file: File, onProgress: (fraction: number) => void): UploadHandle {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<UploadedRef>((resolve, reject) => {
    xhr.open("POST", `/api${base}?name=${encodeURIComponent(file.name || "file")}`);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.setRequestHeader("x-workspace-id", workspaceId);
    xhr.setRequestHeader("x-locale", locale());
    xhr.timeout = UPLOAD_TIMEOUT_MS;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status === 201 || xhr.status === 200) {
        try {
          resolve(JSON.parse(xhr.responseText) as UploadedRef);
        } catch {
          reject(new Error(API_MESSAGES.badResponse));
        }
        return;
      }
      if (xhr.status === 401) emitAppEvent("unauthorized");
      reject(new Error(uploadErrorMessage(xhr.status, xhr.responseText)));
    };
    xhr.onerror = () => reject(new Error(API_MESSAGES.network));
    xhr.ontimeout = () => reject(new Error(API_MESSAGES.timeout));
    xhr.onabort = () => reject(Object.assign(new Error("aborted"), { aborted: true }));
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}
