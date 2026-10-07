/**
 * 用户消息里图片的可显示地址（spec Phase 8）。
 * 详情接口把 image 块的 base64 脱掉了，原图走 GET /sessions/:id/entries/:entryId/images/:index；
 * 这条接口要带 x-workspace-id 头，<img src> 带不了，所以用 fetch 取回 blob 再生成 blob: URL。
 * 每张图只取一次；组件卸载时统一 revoke。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { workspaceId } from "@/api";
import type { Turn } from "./types";

const keyOf = (entryId: string, index: number) => `${entryId}:${index}`;

export function useEntryImages(sessionId: string, turns: Turn[]): (entryId: string, index: number) => string | undefined {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const requested = useRef(new Set<string>());
  const created = useRef<string[]>([]);

  useEffect(() => {
    const wanted: { entryId: string; index: number }[] = [];
    for (const t of turns) for (const img of t.user?.images ?? []) wanted.push({ entryId: t.user!.id, index: img.index });
    for (const w of wanted) {
      const k = keyOf(w.entryId, w.index);
      if (requested.current.has(k)) continue;
      requested.current.add(k);
      void fetch(`/api/sessions/${sessionId}/entries/${encodeURIComponent(w.entryId)}/images/${w.index}`, {
        headers: { "x-workspace-id": workspaceId },
      })
        .then(async (r) => {
          if (!r.ok) throw new Error(String(r.status));
          const url = URL.createObjectURL(await r.blob());
          created.current.push(url);
          setUrls((m) => ({ ...m, [k]: url }));
        })
        .catch(() => {
          // 取图失败就一直显示占位；允许下次 turns 变化时重试
          requested.current.delete(k);
        });
    }
  }, [sessionId, turns]);

  useEffect(
    () => () => {
      for (const u of created.current) URL.revokeObjectURL(u);
    },
    [],
  );

  // 引用只随取到的图片变化（F6：会话的 TurnView 是 memo 的）
  return useCallback((entryId: string, index: number) => urls[keyOf(entryId, index)], [urls]);
}
