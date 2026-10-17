import { t } from "@/lib/i18n";

export type ComposerMode = "readonly" | "archived" | "idle" | "sending" | "stop" | "steer";

export const MAX_SEND = 30000;
export const MAX_STEER = 4000;

/** attachments：输入框里的附件个数——运行中只加了附件、没写字也能插话（走查 11 S7） */
export function composerMode(s: { draft: string; running: boolean; sending: boolean; archived: boolean; canEdit: boolean; attachments?: number }): ComposerMode {
  if (!s.canEdit) return "readonly";
  if (s.archived) return "archived";
  if (s.sending) return "sending";
  if (s.running) return s.draft.trim() || (s.attachments ?? 0) > 0 ? "steer" : "stop";
  return "idle";
}

/**
 * 超长提示（M10）：不用 textarea 的 maxLength（浏览器会静默截掉粘贴进来的内容），
 * 而是照常收下，超过上限时禁用发送 / 插话并提示当前字数。null 表示没有超限。
 */
export function composerLimitHint(mode: ComposerMode, value: string): string | null {
  if (mode === "idle" && value.length > MAX_SEND) return t("消息最多 {max} 字（当前 {n} 字）", { max: MAX_SEND, n: value.length });
  if (mode === "steer" && value.length > MAX_STEER) return t("插话最多 {max} 字（当前 {n} 字）", { max: MAX_STEER, n: value.length });
  return null;
}

/** 输入框的提示语（没有回答者时的兜底）：与首页同一句（一致性审查附录 A-2、A.3 统一叫法表） */
export const COMPOSER_PLACEHOLDER = t("问 Kumi…");

/** 底栏的提示（空闲时不常驻「Enter 发送 · Shift+Enter 换行」：发送键在发送按钮的悬停提示与「这条消息的设置」里，乔布斯评审） */
export const COMPOSER_HINT: Partial<Record<ComposerMode, string>> = {
  stop: t("输入内容后可以插话或排队"),
  steer: t("插话：当前这一步做完就会读到"),
};

/**
 * 发送键（日文评审 #41）：enter = Enter 发送、Shift+Enter 换行（默认）；
 * mod-enter = ⌘/Ctrl+Enter 发送、Enter 换行（习惯用 Enter 换行写长文的人）。存在本机（localStorage），所有输入框共用。
 */
export type SendKey = "enter" | "mod-enter";
export const SEND_KEY_STORAGE = "kumi.composer.sendKey";
export const parseSendKey = (raw: string | null | undefined): SendKey => (raw === "mod-enter" ? "mod-enter" : "enter");

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
/** 修饰键的写法：Mac 上 ⌘，其余 Ctrl */
export const modKeyLabel = (mac = isMac()) => (mac ? "⌘" : "Ctrl");

/** 空闲时的提示：写明当前的发送键（点它可以切换） */
export function sendHint(key: SendKey, mac = isMac()): string {
  return key === "enter" ? t("Enter 发送 · Shift+Enter 换行") : t("{mod}+Enter 发送 · Enter 换行", { mod: modKeyLabel(mac) });
}

/**
 * 这次按键要不要提交。输入法组字中按 Enter 是在选词，不能提交（isComposing；Safari 在组字时 keyCode 为 229）。
 * enter：Enter 提交、Shift+Enter 换行；mod-enter：⌘/Ctrl+Enter 提交，其余 Enter 换行。
 */
export function shouldSubmitOnKey(
  e: { key: string; shiftKey: boolean; metaKey?: boolean; ctrlKey?: boolean; isComposing?: boolean; keyCode?: number },
  sendKey: SendKey = "enter",
): boolean {
  if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return false;
  if (sendKey === "mod-enter") return !!(e.metaKey || e.ctrlKey);
  return !e.shiftKey;
}

/**
 * 粘贴时按文字还是附件处理。Excel、Word、飞书、网页等复制时剪贴板里同时有文字和一张截图——
 * 这时用户要的是文字；只有文件（截图、从访达复制的文件，text/plain 只是文件名）或只有一张图的富文本才当附件。
 */
export function pasteIntent(c: { files: { name: string }[]; text: string; html: string }): "text" | "files" {
  if (!c.files.length) return "text";
  const htmlText = c.html.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim();
  if (htmlText) return "text";
  const text = c.text.trim();
  if (!text) return "files";
  const names = new Set(c.files.map((f) => f.name));
  return text.split(/\r?\n/).every((line) => names.has(line.trim())) ? "files" : "text";
}

/**
 * 输入框旁边弹出的选择器（@ 引用资产）放在上面还是下面、最高多少：首页输入框靠近窗口顶部时上方放不下，
 * 原来固定往上弹会被窗口顶部截掉搜索框与筛选。上方够放（或比下方宽裕）就往上，否则往下；高度不超过那一侧的可用空间。
 */
export function pickerPlacement(
  r: { top: number; bottom: number; viewportHeight: number },
  o: { ideal?: number; min?: number; gap?: number; margin?: number } = {},
): { side: "above" | "below"; maxHeight: number } {
  const ideal = o.ideal ?? 420;
  const min = o.min ?? 160;
  const gap = o.gap ?? 8;
  const margin = o.margin ?? 12;
  const above = r.top - gap - margin;
  const below = r.viewportHeight - r.bottom - gap - margin;
  const side = above >= Math.min(ideal, 280) || above >= below ? "above" : "below";
  return { side, maxHeight: Math.max(min, Math.min(ideal, side === "above" ? above : below)) };
}
