export type ComposerMode = "readonly" | "archived" | "idle" | "sending" | "stop" | "steer";

export const MAX_SEND = 30000;
export const MAX_STEER = 4000;

export function composerMode(s: { draft: string; running: boolean; sending: boolean; archived: boolean; canEdit: boolean }): ComposerMode {
  if (!s.canEdit) return "readonly";
  if (s.archived) return "archived";
  if (s.sending) return "sending";
  if (s.running) return s.draft.trim() ? "steer" : "stop";
  return "idle";
}

/**
 * 超长提示（M10）：不用 textarea 的 maxLength（浏览器会静默截掉粘贴进来的内容），
 * 而是照常收下，超过上限时禁用发送 / 插话并提示当前字数。null 表示没有超限。
 */
export function composerLimitHint(mode: ComposerMode, value: string): string | null {
  if (mode === "idle" && value.length > MAX_SEND) return `消息最多 ${MAX_SEND} 字（当前 ${value.length} 字）`;
  if (mode === "steer" && value.length > MAX_STEER) return `插话最多 ${MAX_STEER} 字（当前 ${value.length} 字）`;
  return null;
}

export const COMPOSER_HINT: Partial<Record<ComposerMode, string>> = {
  idle: "Enter 发送 · Shift+Enter 换行",
  stop: "输入内容后可以插话或排队",
  steer: "插话：Agent 在当前步骤结束后读到",
};

/** 输入法组字中按 Enter 是在选词，不能提交（isComposing；Safari 在组字时 keyCode 为 229）。 */
export function shouldSubmitOnKey(e: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number }): boolean {
  return e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;
}
