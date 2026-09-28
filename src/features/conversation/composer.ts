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

export const COMPOSER_HINT: Partial<Record<ComposerMode, string>> = {
  idle: "Enter 发送 · Shift+Enter 换行",
  stop: "输入内容后可以插话或排队",
  steer: "插话：Agent 在当前步骤结束后读到",
};

/** 输入法组字中按 Enter 是在选词，不能提交（isComposing；Safari 在组字时 keyCode 为 229）。 */
export function shouldSubmitOnKey(e: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number }): boolean {
  return e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;
}
