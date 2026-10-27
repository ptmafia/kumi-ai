/**
 * 输入框里的附件（会话页与首页共用）：选好 / 粘贴 / 拖入就开始上传（显示进度），可以移除、失败重试；
 * 单个 20 MB、一条 8 个的上限先在这里提示（服务端同样校验）。
 *   - 会话页：传到 /sessions/:id/uploads，发消息时按 id 认领；
 *   - 首页：传到 /uploads（只属于自己、24 小时有效），建会话时认领进新会话（server/engine/uploads.ts）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { del } from "@/api";
import { t } from "@/lib/i18n";
import { isPreviewImage } from "../../../shared/attachments";
import type { ComposerAttachment } from "./Composer";
import { uploadAttachment } from "./uploads";

/** 附件上限（与 server/engine/uploads.ts 的 FILE_MAX_COUNT / FILE_MAX_BYTES 同值，这里只是先一步提示） */
export const FILE_MAX_COUNT = 8;
export const FILE_MAX_BYTES = 20 * 1024 * 1024;

/**
 * base：上传接口（"/sessions/<id>/uploads" 或 "/uploads"）；移除是 DELETE <base>/<uploadId>。
 * onPrefill：上传结果带了预填的一句（上手时选了「上传表格」，按表格结构配的问题）时交给输入框
 */
export function useComposerAttachments(base: string, onPrefill?: (prefill: string) => void) {
  const prefillRef = useRef(onPrefill);
  prefillRef.current = onPrefill;
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  /** 本地附件 id → 文件（重试上传用）与进行中上传的中止函数 */
  const files = useRef(new Map<string, File>());
  const aborts = useRef(new Map<string, () => void>());
  const removeOnServer = useCallback((uploadId: string) => void del(`${base}/${encodeURIComponent(uploadId)}`).catch(() => {}), [base]);

  const patchAttachment = (id: string, change: Partial<ComposerAttachment>) => setAttachments((cur) => cur.map((a) => (a.id === id ? { ...a, ...change } : a)));
  const startUpload = useCallback(
    (id: string, file: File) => {
      patchAttachment(id, { status: "uploading", progress: 0, error: undefined });
      const h = uploadAttachment(base, file, (progress) => patchAttachment(id, { progress }));
      aborts.current.set(id, h.abort);
      h.promise
        .then(
          (ref) => {
            // 传完之前已经被移除：服务端那份待发送附件也删掉
            if (!files.current.has(id)) return removeOnServer(ref.id);
            patchAttachment(id, { status: "done", progress: 1, uploadId: ref.id });
            if (ref.prefill) prefillRef.current?.(ref.prefill);
          },
          (e: Error & { aborted?: boolean }) => {
            if (!e.aborted) patchAttachment(id, { status: "error", error: e.message });
          },
        )
        .finally(() => aborts.current.delete(id));
    },
    [base, removeOnServer],
  );
  const attach = useCallback(
    (list: File[]) => {
      const next: ComposerAttachment[] = [];
      let count = attachmentsRef.current.length;
      for (const f of list) {
        if (f.size > FILE_MAX_BYTES) {
          toast.error(t("文件「{name}」超过 20 MB", { name: f.name }));
          continue;
        }
        if (count >= FILE_MAX_COUNT) {
          toast.error(t("一条消息最多带 {n} 个附件", { n: FILE_MAX_COUNT }));
          break;
        }
        count++;
        const mimeType = f.type || "application/octet-stream";
        next.push({
          id: Math.random().toString(36).slice(2),
          name: f.name || "file",
          mimeType,
          size: f.size,
          status: "uploading",
          ...(isPreviewImage(mimeType) ? { previewUrl: URL.createObjectURL(f) } : {}),
        });
        files.current.set(next.at(-1)!.id, f);
      }
      if (!next.length) return;
      setAttachments((cur) => [...cur, ...next]);
      for (const a of next) startUpload(a.id, files.current.get(a.id)!);
    },
    [startUpload],
  );
  const remove = useCallback(
    (id: string) => {
      const a = attachmentsRef.current.find((x) => x.id === id);
      files.current.delete(id);
      aborts.current.get(id)?.();
      if (a?.uploadId) removeOnServer(a.uploadId);
      if (a?.previewUrl) URL.revokeObjectURL(a.previewUrl);
      setAttachments((cur) => cur.filter((x) => x.id !== id));
    },
    [removeOnServer],
  );
  const retry = useCallback(
    (id: string) => {
      const f = files.current.get(id);
      if (f) startUpload(id, f);
    },
    [startUpload],
  );
  /** 已经上传好的附件放进输入框（首页带到会话页的、离开首页再回来时恢复的）；同一个 upload id 不重复放 */
  const seed = useCallback((list: ComposerAttachment[]) => {
    if (!list.length) return;
    setAttachments((cur) => {
      const have = new Set(cur.map((a) => a.uploadId).filter(Boolean));
      return [...cur, ...list.filter((a) => !a.uploadId || !have.has(a.uploadId))];
    });
  }, []);
  /** 这些附件已经交出去了（随消息发出、认领进新会话）：从输入框拿掉，不删服务端那份，本地预览交给调用方继续用 */
  const handOff = useCallback((ids: ReadonlySet<string>) => {
    for (const id of ids) files.current.delete(id);
    attachmentsRef.current = attachmentsRef.current.filter((a) => !ids.has(a.id));
    setAttachments((cur) => cur.filter((a) => !ids.has(a.id)));
  }, []);
  // 离开：中止还在传的附件，释放还在输入框里的本地预览（交出去的不在这里）
  useEffect(
    () => () => {
      for (const abort of aborts.current.values()) abort();
      for (const a of attachmentsRef.current) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
    },
    [],
  );
  return { attachments, attach, remove, retry, seed, handOff };
}
