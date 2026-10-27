/**
 * 外观（暗色主题，docs/superpowers/specs/2026-10-26-dk-design.md §五）：跟随系统 / 浅色 / 深色。
 *
 * - 结果只是 <html data-theme="light|dark">：颜色全在 CSS 变量里（tokens.css + tokens-dark.css），换主题不刷新、不丢草稿。
 * - 选择存三处：账号（users.theme，换设备一致，PATCH /auth/theme）、本机（localStorage「kumi-theme」，index.html 的首帧脚本读它，不闪白）、
 *   cookie「kumi-theme」（服务端渲染的 OAuth 回调页读它）。
 * - 「跟随系统」时监听 prefers-color-scheme，系统切换立即跟随；别的标签页换了（storage 事件）也跟着换。
 * - 切换的那一帧临时关掉全站过渡（data-theme-switching，base.css），不出现「颜色慢慢变」。
 * node 测试里没有 document / matchMedia：按浅色、什么都不写；测试用 _setThemeEnvForTests 注入假的。
 */
import { useSyncExternalStore } from "react";
import { normalizeThemePref, THEME_KEY, type ResolvedTheme, type ThemePref } from "../../shared/theme.ts";
import { readStorage, writeStorage } from "./storage";

export { THEME_KEY, type ThemePref, type ResolvedTheme };

type MediaQuery = { matches: boolean; addEventListener?(t: "change", fn: () => void): void; removeEventListener?(t: "change", fn: () => void): void };
type DocLike = {
  documentElement: { setAttribute(n: string, v: string): void; removeAttribute(n: string): void; getAttribute?(n: string): string | null };
  cookie: string;
  querySelector?(s: string): { setAttribute(n: string, v: string): void } | null;
};
type ThemeEnv = {
  doc?: DocLike | null;
  media?: MediaQuery | null;
  /** 跨标签页：window 的 storage 事件 */
  win?: { addEventListener(t: "storage", fn: (e: { key: string | null; newValue: string | null }) => void): void } | null;
  /** 切换时关过渡用：下两帧再恢复 */
  raf?: (fn: () => void) => void;
  /** 当前主题下 --canvas 的计算值（写进 theme-color） */
  canvasColor?: () => string;
};

let env: ThemeEnv = {};
let pref: ThemePref = "system";
let resolved: ResolvedTheme = "light";
const listeners = new Set<(t: ResolvedTheme, p: ThemePref) => void>();
let detach: (() => void) | null = null;

const systemDark = () => !!env.media?.matches;
const resolve = (p: ThemePref): ResolvedTheme => (p === "dark" || (p === "system" && systemDark()) ? "dark" : "light");

function paint(next: ResolvedTheme) {
  const doc = env.doc;
  if (!doc) return;
  const root = doc.documentElement;
  const changed = root.getAttribute?.("data-theme") !== next;
  if (changed && env.raf) root.setAttribute("data-theme-switching", "");
  root.setAttribute("data-theme", next);
  // 浏览器标签栏 / 状态栏的颜色 = 当前主题的 --canvas（首帧由 index.html 的脚本写，这里在样式生效后按计算值更新）
  const color = env.canvasColor?.().trim();
  if (color) doc.querySelector?.('meta[name="theme-color"]')?.setAttribute("content", color);
  if (changed && env.raf) {
    const raf = env.raf;
    raf(() => raf(() => root.removeAttribute("data-theme-switching")));
  }
}

function apply(p: ThemePref) {
  const next = resolve(p);
  const changed = next !== resolved || p !== pref;
  pref = p;
  resolved = next;
  paint(next);
  if (changed) listeners.forEach((cb) => cb(resolved, pref));
}

function writeCookie(p: ThemePref) {
  if (!env.doc) return;
  try {
    env.doc.cookie = `${THEME_KEY}=${p}; path=/; max-age=31536000; samesite=lax`;
  } catch {
    // cookie 被禁用：服务端页面按系统
  }
}

/** 读本机记住的选择、挂上系统与跨标签页的监听，按结果写 data-theme。浏览器里模块加载时调用一次。 */
function init(e: ThemeEnv) {
  detach?.();
  env = e;
  resolved = "light";
  const onSystem = () => pref === "system" && apply("system");
  env.media?.addEventListener?.("change", onSystem);
  const onStorage = (ev: { key: string | null; newValue: string | null }) => {
    if (ev.key !== THEME_KEY) return;
    const p = normalizeThemePref(ev.newValue);
    if (p && p !== pref) apply(p);
  };
  env.win?.addEventListener("storage", onStorage);
  detach = () => {
    env.media?.removeEventListener?.("change", onSystem);
    (env.win as { removeEventListener?(t: string, fn: unknown): void } | null | undefined)?.removeEventListener?.("storage", onStorage);
  };
  const saved = normalizeThemePref(readStorage(THEME_KEY));
  apply(saved ?? "system");
  // 本机记着明确的浅 / 深色时补写 cookie：cookie 被清掉或过期后，服务端渲染的页面仍和这里一致
  if (saved && saved !== "system") writeCookie(saved);
}

export const themePref = (): ThemePref => pref;
export const resolvedTheme = (): ResolvedTheme => resolved;

/** 应用一个选择，并记在本机与 cookie（账号由调用方保存，见 chooseTheme） */
export function setThemePref(p: ThemePref): void {
  writeStorage(THEME_KEY, p);
  writeCookie(p);
  apply(p);
}

/**
 * 拿到 bootstrap 时调用：账号上有选择、且与本机不同，就以账号为准（换设备一致）；账号上没有（老账号）不动本机的。
 * 不认识的值当作没有。
 */
let adoptedFor: string | null = null;
export function adoptAccountTheme(v: unknown, userId: string): void {
  // 每个账号每次加载只采用一次：之后的后台刷新可能带回保存前的旧值，不能把刚选的外观改回去
  if (adoptedFor === userId) return;
  adoptedFor = userId;
  const p = normalizeThemePref(v);
  if (!p) return;
  confirmed = p;
  if (p !== pref) setThemePref(p);
  else writeCookie(p);
}

/**
 * 账号菜单里选外观：先应用（即时反馈），再存到账号；存失败就退回原来的并提示。
 * save / notify 由调用方给（AccountMenu 里是 PATCH /auth/theme 与 toast.error）。
 */
let chooseSeq = 0;
/** 最近一次存到账号上的选择（失败时退回它，而不是退回「点之前」的值——连着选两次时后者可能已经过时） */
let confirmed: ThemePref | null = null;
export async function chooseTheme(next: ThemePref, o: { save: (p: ThemePref) => Promise<unknown>; notify: (e: Error) => void; apply?: (p: ThemePref) => void }): Promise<boolean> {
  const set = o.apply ?? setThemePref;
  if (confirmed === null) confirmed = pref;
  if (next === pref) return true;
  const seq = ++chooseSeq;
  set(next);
  try {
    await o.save(next);
    if (seq === chooseSeq) confirmed = next;
    return true;
  } catch (e) {
    // 只有最后一次选择失败才退回、才提示：之后又选过的，以之后那次为准
    if (seq === chooseSeq) {
      set(confirmed);
      o.notify(e as Error);
    }
    return false;
  }
}

/** 外观变化（含系统切换、别的标签页切换）时回调；返回取消订阅 */
export function onThemeChange(cb: (t: ResolvedTheme, p: ThemePref) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

const subscribe = (cb: () => void) => onThemeChange(cb);
/** 当前实际生效的浅 / 深（Sonner、嵌入应用的宿主用） */
export const useResolvedTheme = (): ResolvedTheme => useSyncExternalStore(subscribe, resolvedTheme, () => "light");
/** 当前的选择（账号菜单打勾用） */
export const useThemePref = (): ThemePref => useSyncExternalStore(subscribe, themePref, () => "system");

/** 测试用：注入假的 document / matchMedia / window，重新初始化 */
export function _setThemeEnvForTests(e: ThemeEnv): void {
  adoptedFor = null;
  confirmed = null;
  init(e);
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  init({
    doc: document,
    media: typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null,
    win: window,
    raf: (fn) => window.requestAnimationFrame(fn),
    canvasColor: () => getComputedStyle(document.documentElement).getPropertyValue("--canvas"),
  });
}
