import { useEffect } from "react";

/**
 * 页面里别处（例如会话里的应用发布卡片「继续迭代」）把一段文字放进当前会话的输入框并聚焦，
 * 不需要把回调一路传过 Transcript：发一个窗口事件，会话页监听。
 */
const EVENT = "kumi:composer-prefill";

export function prefillComposer(text: string): void {
  window.dispatchEvent(new CustomEvent<string>(EVENT, { detail: text }));
}

export function useComposerPrefill(setDraft: (update: (draft: string) => string) => void): void {
  useEffect(() => {
    const on = (e: Event) => {
      const text = (e as CustomEvent<string>).detail;
      // 已经写了一半的内容不覆盖：接在后面另起一行
      setDraft((draft) => (draft.trim() ? `${draft.replace(/\s+$/, "")}\n${text}` : text));
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, [setDraft]);
}
