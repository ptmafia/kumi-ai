/**
 * 输入框草稿持久化（F5）：刷新页面、发布后重新加载、登录过期重登，都不丢写到一半的输入。
 * 按 `${workspaceId}:${sessionId}` 存（首页用 "home"），防抖写入安全 localStorage；发送成功草稿清空时删除。
 * 附件（大体积 dataURL）不持久化。
 */
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { readStorage, removeStorage, writeStorage } from "@/lib/storage";

export const DRAFT_SAVE_DELAY_MS = 400;

export const draftKey = (workspaceId: string, sessionId: string) => `kumi-draft:${workspaceId}:${sessionId}`;

export const loadDraft = (key: string): string => readStorage(key) ?? "";

export function saveDraft(key: string, text: string): void {
  if (text.trim()) writeStorage(key, text);
  else removeStorage(key);
}

/** 防抖写入：schedule 记下最新值，停顿 DRAFT_SAVE_DELAY_MS 后写一次；flush 立即写；cancel 丢弃 */
export function createDraftSaver(key: string, delay = DRAFT_SAVE_DELAY_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: string | null = null;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (pending === null) return;
    saveDraft(key, pending);
    pending = null;
  };
  return {
    schedule(text: string) {
      pending = text;
      clearTimeout(timer);
      timer = setTimeout(flush, delay);
    },
    flush,
    cancel() {
      clearTimeout(timer);
      timer = undefined;
      pending = null;
    },
    /** 清空：立即删除存储并丢掉没写的那次（发送后清空草稿时用，见 usePersistentDraft） */
    clear() {
      clearTimeout(timer);
      timer = undefined;
      pending = null;
      removeStorage(key);
    },
  };
}

/** 替代 useState("") 的草稿状态：初值从存储恢复，之后每次变化防抖保存；卸载、离开页面时立即写入 */
export function usePersistentDraft(key: string): [string, Dispatch<SetStateAction<string>>] {
  const [state, setState] = useState(() => ({ key, text: loadDraft(key) }));
  // 换了会话（key 变了）：换成那个会话自己的草稿
  const current = state.key === key ? state : { key, text: loadDraft(key) };
  if (current !== state) setState(current);
  const saver = useRef<ReturnType<typeof createDraftSaver> | null>(null);
  useEffect(() => {
    const s = createDraftSaver(key);
    saver.current = s;
    const onHide = () => s.flush();
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      s.flush();
      saver.current = null;
    };
  }, [key]);
  const first = useRef(true);
  useEffect(() => {
    // 刚恢复出来的值不用再写一遍
    if (first.current) {
      first.current = false;
      return;
    }
    saver.current?.schedule(current.text);
  }, [current.text]);
  const setText = useCallback<Dispatch<SetStateAction<string>>>((v) => {
    // 清空（发送成功）时立即删掉存储：首页发送后马上跳到会话页、组件卸载，清空后的那次渲染可能根本不会发生，
    // 卸载时的 flush 会把上一句写回去——回首页时输入框里还留着它
    if (typeof v === "string" && !v.trim()) saver.current?.clear();
    setState((s) => ({ key: s.key, text: typeof v === "function" ? v(s.text) : v }));
  }, []);
  return [current.text, setText];
}
