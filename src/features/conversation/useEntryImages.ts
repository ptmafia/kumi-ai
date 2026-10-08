/**
 * 用户消息里图片的可显示地址（spec Phase 8）。
 * 详情接口把 image 块的 base64 脱掉了，原图走 GET /sessions/:id/entries/:entryId/images/:index；
 * 这条接口要带 x-workspace-id 头，<img src> 带不了，所以用 apiFetch 取回 blob 再生成 blob: URL。
 * 每张图只取一次；组件卸载时统一 revoke。
 * 取图失败（F7）：4xx（图不在了、没权限）不重试，一直显示占位；网络错误与 5xx 按退避重试，最多 IMAGE_MAX_RETRIES 次。
 * 以前是"下次 turns 变化时重试"——流式输出时每个 token 都会重试一次。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { isPreviewImage } from "../../../shared/attachments";
import { apiFetch } from "@/api";
import { backoffDelay } from "@/lib/backoff";
import type { Turn } from "./types";

const keyOf = (entryId: string, index: number) => `${entryId}:${index}`;

export const IMAGE_MAX_RETRIES = 3;

/** 第 attempt 次（从 0 起）失败后多久重试；null = 不再重试 */
export function imageRetryDelay(status: number | undefined, attempt: number, random: () => number = Math.random): number | null {
  if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) return null;
  if (attempt >= IMAGE_MAX_RETRIES) return null;
  return backoffDelay(attempt, random, 1000, 10_000);
}

export function useEntryImages(sessionId: string, turns: Turn[]): (entryId: string, index: number) => string | undefined {
  const [urls, setUrls] = useState<Record<string, string>>({});
  /** 重试到点时 +1，让下面的 effect 重新跑一遍 */
  const [retryTick, setRetryTick] = useState(0);
  const requested = useRef(new Set<string>());
  const attempts = useRef(new Map<string, number>());
  const created = useRef<string[]>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const wanted: { entryId: string; index: number }[] = [];
    for (const t of turns) for (const img of t.user?.images ?? []) wanted.push({ entryId: t.user!.id, index: img.index });
    for (const w of wanted) {
      const k = keyOf(w.entryId, w.index);
      if (requested.current.has(k)) continue;
      requested.current.add(k);
      void apiFetch(`/sessions/${sessionId}/entries/${encodeURIComponent(w.entryId)}/images/${w.index}`)
        .then(async (r) => {
          if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
          const url = URL.createObjectURL(await r.blob());
          created.current.push(url);
          setUrls((m) => ({ ...m, [k]: url }));
        })
        .catch((e) => {
          const n = attempts.current.get(k) ?? 0;
          const delay = imageRetryDelay((e as { status?: number }).status, n);
          // 不再重试：留在 requested 里，一直显示占位
          if (delay === null) return;
          attempts.current.set(k, n + 1);
          const timer = setTimeout(() => {
            timers.current.delete(timer);
            requested.current.delete(k);
            setRetryTick((x) => x + 1);
          }, delay);
          timers.current.add(timer);
        });
    }
  }, [sessionId, turns, retryTick]);

  useEffect(
    () => () => {
      for (const t of timers.current) clearTimeout(t);
      for (const u of created.current) URL.revokeObjectURL(u);
    },
    [],
  );

  // 引用只随取到的图片变化（F6：会话的 TurnView 是 memo 的）
  return useCallback((entryId: string, index: number) => urls[keyOf(entryId, index)], [urls]);
}

/**
 * 用户消息里图片附件的可显示地址（按 upload id）。刚发出的消息先用本地预览（local，选文件时生成的 blob:），
 * 没有本地预览的（刷新后的历史消息、别人发的）按 GET /sessions/:id/uploads/:uploadId/preview 取回生成 blob:。
 * 重试规则同上面的图片块。
 */
export function useUploadPreviews(sessionId: string, turns: Turn[], local: ReadonlyMap<string, string>): (uploadId: string) => string | undefined {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [retryTick, setRetryTick] = useState(0);
  const requested = useRef(new Set<string>());
  const attempts = useRef(new Map<string, number>());
  const created = useRef<string[]>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    for (const t of turns)
      for (const f of t.user?.files ?? []) {
        if (!isPreviewImage(f.mimeType) || local.has(f.id) || requested.current.has(f.id)) continue;
        const k = f.id;
        requested.current.add(k);
        void apiFetch(`/sessions/${sessionId}/uploads/${encodeURIComponent(k)}/preview`)
          .then(async (r) => {
            if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
            const url = URL.createObjectURL(await r.blob());
            created.current.push(url);
            setUrls((m) => ({ ...m, [k]: url }));
          })
          .catch((e) => {
            const n = attempts.current.get(k) ?? 0;
            const delay = imageRetryDelay((e as { status?: number }).status, n);
            if (delay === null) return;
            attempts.current.set(k, n + 1);
            const timer = setTimeout(() => {
              timers.current.delete(timer);
              requested.current.delete(k);
              setRetryTick((x) => x + 1);
            }, delay);
            timers.current.add(timer);
          });
      }
  }, [sessionId, turns, local, retryTick]);

  useEffect(
    () => () => {
      for (const t of timers.current) clearTimeout(t);
      for (const u of created.current) URL.revokeObjectURL(u);
    },
    [],
  );

  return useCallback((uploadId: string) => local.get(uploadId) ?? urls[uploadId], [urls, local]);
}
