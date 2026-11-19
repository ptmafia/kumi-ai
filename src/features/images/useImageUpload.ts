/**
 * 一批图片的上传队列（照 Ptengine image-assets/useDirectImageUpload.ts）：先压缩（同时 2 张）、再上传（同时 4 张），
 * 每张的状态 queued → optimizing → uploading → registering → done / failed / cancelled；整批可以取消、失败的可以重试。
 * 上传走 POST /api/images（原始字节；?name= 原文件名、?originalBytes= 压缩前大小），同一用户同一张图服务端复用已有的资产（reused）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { workspaceId } from "@/api";
import { locale, t } from "@/lib/i18n";
import { prepareImage, type PreparedImage } from "./uploadPipeline";

export type UploadStatus = "queued" | "optimizing" | "uploading" | "registering" | "done" | "failed" | "cancelled";
/** POST /api/images 的回答（server/images/service.ts StoredImage） */
export type StoredImage = { assetId: string; url: string; sha: string; ext: string; mime: string; width: number; height: number; bytes: number; reused: boolean };
export type UploadItem = { id: string; file: File; prepared?: PreparedImage; status: UploadStatus; uploadedBytes: number; error?: string; image?: StoredImage };

export const STATUS_LABEL: Record<UploadStatus, string> = {
  queued: t("排队中"),
  optimizing: t("正在压缩"),
  uploading: t("正在上传"),
  registering: t("正在存入资产库"),
  done: t("完成"),
  failed: t("失败"),
  cancelled: t("已取消"),
};

async function runConcurrent<T>(items: T[], concurrency: number, work: (item: T) => Promise<void>) {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (cursor < items.length) await work(items[cursor++]!);
    }),
  );
}

const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

/** 传一份准备好的图；进度回调给已发出的字节数 */
export function postImage(p: PreparedImage, onProgress: (loaded: number) => void, signal?: AbortSignal): Promise<StoredImage> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const qs = new URLSearchParams({ name: p.filename, ...(p.sourceBytes !== p.blob.size ? { originalBytes: String(p.sourceBytes) } : {}) });
    const abort = () => xhr.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const done = () => signal?.removeEventListener("abort", abort);
    xhr.upload.onprogress = (e) => onProgress(Math.min(p.blob.size, e.loaded));
    xhr.onload = () => {
      done();
      let body: any = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.assetId) resolve(body as StoredImage);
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
    xhr.open("POST", `/api/images?${qs}`);
    xhr.setRequestHeader("Content-Type", p.contentType);
    xhr.setRequestHeader("x-workspace-id", workspaceId);
    xhr.setRequestHeader("x-locale", locale());
    xhr.send(p.blob);
  });
}

export function useImageUpload(onBatchDone?: (images: StoredImage[], items: UploadItem[]) => void) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const ref = useRef<UploadItem[]>([]);
  const runRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const doneRef = useRef(onBatchDone);
  doneRef.current = onBatchDone;
  // 卸载（关掉选图器、离开页面）时取消还在跑的压缩与上传，回调也不再触发
  useEffect(
    () => () => {
      ++runRef.current;
      abortRef.current?.abort();
    },
    [],
  );

  const update = useCallback((id: string, p: Partial<UploadItem>) => {
    ref.current = ref.current.map((it) => (it.id === id ? { ...it, ...p } : it));
    setItems(ref.current);
  }, []);
  const fail = useCallback((id: string, e: unknown) => update(id, { status: isAbort(e) ? "cancelled" : "failed", error: isAbort(e) ? undefined : (e as Error)?.message || t("上传失败") }), [update]);

  const execute = useCallback(
    async (targets: UploadItem[]) => {
      if (!targets.length) return;
      const run = ++runRef.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const live = () => run === runRef.current && !controller.signal.aborted;
      await runConcurrent(targets, 2, async (target) => {
        if (!live()) return;
        update(target.id, { status: "optimizing", error: undefined, uploadedBytes: 0 });
        try {
          const prepared = ref.current.find((i) => i.id === target.id)?.prepared ?? (await prepareImage(target.file, controller.signal));
          update(target.id, { prepared, status: "queued" });
        } catch (e) {
          fail(target.id, e);
        }
      });
      const ready = targets.filter((x) => {
        const cur = ref.current.find((i) => i.id === x.id);
        return cur?.prepared && cur.status === "queued";
      });
      await runConcurrent(ready, 4, async (target) => {
        if (!live()) return;
        const prepared = ref.current.find((i) => i.id === target.id)?.prepared;
        if (!prepared) return;
        try {
          update(target.id, { status: "uploading", uploadedBytes: 0 });
          const image = await postImage(
            prepared,
            (loaded) => {
              // 字节发完、服务端还在存：显示「正在存入资产库」
              update(target.id, loaded >= prepared.blob.size ? { uploadedBytes: loaded, status: "registering" } : { uploadedBytes: loaded });
            },
            controller.signal,
          );
          if (!live()) throw new DOMException("Cancelled", "AbortError");
          update(target.id, { status: "done", uploadedBytes: prepared.blob.size, image });
        } catch (e) {
          fail(target.id, e);
        }
      });
      if (run === runRef.current) {
        const ids = new Set(targets.map((x) => x.id));
        const finished = ref.current.filter((i) => ids.has(i.id));
        doneRef.current?.(finished.filter((i) => i.status === "done" && i.image).map((i) => i.image!), finished);
      }
    },
    [update, fail],
  );

  /** 开始一批（替换掉上一批已经结束的条目；还在跑的上一批会被取消） */
  const start = useCallback(
    (files: File[]) => {
      const stamp = Date.now();
      const batch: UploadItem[] = files.map((file, i) => ({ id: `${stamp}-${i}-${file.name}`, file, status: "queued", uploadedBytes: 0 }));
      ref.current = batch;
      setItems(batch);
      void execute(batch);
    },
    [execute],
  );

  const retryFailed = useCallback(() => {
    const ids = new Set(ref.current.filter((i) => i.status === "failed" || i.status === "cancelled").map((i) => i.id));
    if (!ids.size) return;
    ref.current = ref.current.map((i) => (ids.has(i.id) ? { ...i, status: "queued", error: undefined, uploadedBytes: 0 } : i));
    setItems(ref.current);
    void execute(ref.current.filter((i) => ids.has(i.id)));
  }, [execute]);

  const cancel = useCallback(() => {
    ++runRef.current;
    abortRef.current?.abort();
    ref.current = ref.current.map((i) => (i.status === "done" || i.status === "failed" ? i : { ...i, status: "cancelled" }));
    setItems(ref.current);
  }, []);

  const clear = useCallback(() => {
    if (ref.current.some((i) => !["done", "failed", "cancelled"].includes(i.status))) return;
    ref.current = [];
    setItems([]);
  }, []);

  const summary = useMemo(() => {
    const prepared = items.filter((i) => i.prepared);
    const totalBytes = prepared.reduce((s, i) => s + (i.prepared?.blob.size ?? 0), 0);
    const uploadedBytes = prepared.reduce((s, i) => s + Math.min(i.uploadedBytes, i.prepared?.blob.size ?? 0), 0);
    return {
      total: items.length,
      completed: items.filter((i) => i.status === "done").length,
      failed: items.filter((i) => i.status === "failed" || i.status === "cancelled").length,
      optimizing: items.filter((i) => i.status === "optimizing").length,
      active: items.some((i) => !["done", "failed", "cancelled"].includes(i.status)),
      reused: items.filter((i) => i.image?.reused).length,
      percent: totalBytes ? Math.round((uploadedBytes / totalBytes) * 100) : 0,
    };
  }, [items]);

  return { items, summary, start, retryFailed, cancel, clear };
}
export type ImageUploadState = ReturnType<typeof useImageUpload>;
