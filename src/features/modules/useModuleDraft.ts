/**
 * 官方模块编辑器的草稿同步（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.4，状态机在 draftMachine.ts）：
 *   - setValue：本地改动，防抖 debounceMs 后自动保存（save(baseRev, value) → { rev }）；
 *   - flush()：在 AI 面板发消息前先把没存的改动存掉；冲突或保存失败时抛出（发送被拦下）；
 *   - 409（别处改过）进 conflict：不再自动保存，编辑器提示并 reload()；
 *   - adopt(rev, value)：AI 编辑层改好了一笔（module_edited）时换上新草稿；本地有没存的改动时进 conflict。
 */
import { useCallback, useEffect, useReducer, useRef } from "react";
import { t } from "@/lib/i18n";
import { draftReducer, initialDraft, shouldAutosave, type DraftEvent, type DraftState, type DraftStatus } from "./draftMachine";

export type ModuleDraft<T> = {
  value: T | null;
  rev: number;
  status: DraftStatus;
  loading: boolean;
  error: string | null;
  setValue: (value: T) => void;
  flush: () => Promise<void>;
  reload: () => Promise<void>;
  adopt: (rev: number, value: T) => void;
  /** 现在的修订号（flush 之后马上读：不等重新渲染） */
  currentRev: () => number;
};

export function useModuleDraft<T>(
  load: () => Promise<{ rev: number; value: T }>,
  save: (baseRev: number, value: T) => Promise<{ rev: number }>,
  { debounceMs = 800 }: { debounceMs?: number } = {},
): ModuleDraft<T> {
  // 状态放在 ref 里同步推进（flush 在 await 之后要马上读到最新状态，不等重新渲染），改了再触发一次渲染
  const latest = useRef<DraftState<T>>(initialDraft<T>());
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  const dispatch = useCallback((e: DraftEvent<T>) => {
    latest.current = draftReducer(latest.current, e);
    rerender();
  }, []);
  const state = latest.current;
  const fns = useRef({ load, save });
  fns.current = { load, save };
  const inflight = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = useCallback(async () => {
    const r = await fns.current.load();
    dispatch({ type: "loaded", rev: r.rev, value: r.value });
  }, [dispatch]);
  useEffect(() => {
    void reload().catch(() => {});
  }, [reload]);

  /** 存一次（正在存时等它存完再看要不要再存） */
  const saveNow = useCallback(async (): Promise<void> => {
    if (inflight.current) await inflight.current.catch(() => {});
    const s = latest.current;
    if (s.status !== "dirty" || s.value === null) return;
    const seq = s.seq;
    dispatch({ type: "saveStart" });
    const p = fns.current
      .save(s.rev, s.value)
      .then((r) => dispatch({ type: "saveOk", rev: r.rev, seq }))
      .catch((e: { status?: number; message?: string }) => {
        dispatch({ type: "saveFailed", status: e?.status, error: e?.message });
        throw e;
      })
      .finally(() => {
        inflight.current = null;
      });
    inflight.current = p;
    return p;
  }, [dispatch]);

  // 防抖自动保存：每次改动重新计时
  useEffect(() => {
    if (!shouldAutosave(state)) return;
    timer.current = setTimeout(() => void saveNow().catch(() => {}), debounceMs);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [state.seq, state.status, debounceMs, saveNow]); // eslint-disable-line react-hooks/exhaustive-deps

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    // 存到没有未保存的改动为止（存的途中又改了就再存一次）
    for (let i = 0; i < 3; i++) {
      if (inflight.current) await inflight.current;
      const s = latest.current;
      if (s.status === "conflict") throw Object.assign(new Error("conflict"), { status: 409 });
      if (s.status !== "dirty") return;
      await saveNow();
    }
    // 存了几轮还一直有新改动进来：不能让发送带着没存的改动走
    if (inflight.current) await inflight.current;
    const s = latest.current;
    if (s.status === "conflict") throw Object.assign(new Error("conflict"), { status: 409 });
    if (s.status !== "saved") throw new Error(t("还有改动没存好，稍后再发"));
  }, [saveNow]);

  const setValue = useCallback((value: T) => dispatch({ type: "edit", value }), [dispatch]);
  const adopt = useCallback((rev: number, value: T) => dispatch({ type: "remote", rev, value }), [dispatch]);
  const currentRev = useCallback(() => latest.current.rev, []);
  return { value: state.value, rev: state.rev, status: state.status, loading: state.loading, error: state.error, setValue, flush, reload, adopt, currentRev };
}
