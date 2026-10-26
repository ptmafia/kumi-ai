/**
 * 「刚长出来」（孵化你的 Kumi）：侧栏进度与首页格子共用。格子从等待变亮时短暂高亮一次（复用界面配置的 markNew，标识 hatch:<格子>），
 * 并在本次浏览器会话里一直标「刚长出来」（sessionStorage，关掉标签页就没了）。
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { HATCH_CELLS, type HatchCell, type HatchView } from "../../../shared/hatch.ts";
import { markNew } from "@/features/ui-config/live";
import { go } from "@/app/useRoute";
import { closingText, grownText, markPlayed, rememberCells, shouldPlay } from "./model";

const store = () => {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
};

export function useHatchFresh(ws: string, view: HatchView | null | undefined): HatchCell[] {
  const [fresh, setFresh] = useState<HatchCell[]>([]);
  const sig = view ? JSON.stringify(view.cells) : "";
  useEffect(() => {
    if (!view) return;
    const r = rememberCells(store(), ws, view.cells);
    setFresh(r.fresh);
    markNew(r.changed.map((c) => `hatch:${c}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 格子变了才重算
  }, [ws, sig]);
  return fresh;
}

// ---------------------------------------------------------------- 合上那一刻（2026-10-26 孵化闭环）

const local = () => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};
export const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** 合环的节奏（毫秒）：960 换字、1200 定格 */
export const CLOSING_SWAP_MS = 960;
export const CLOSING_MS = 1200;

export type ClosingState = { closing: boolean; swapped: boolean; announce: string };
type Timer = (fn: () => void, ms: number) => unknown;

/**
 * 一次合环（1.2 秒）：start 进入动画（合上前的文字）→ 960ms 换字并播报 → 1200ms 定格。cancel（组件卸载、严格模式重挂、
 * 1.2 秒内又变了）时直接收尾成定格并照常播报——不卡在动画中途（「孵化中 · 3 / 4」、没有链接，本地却已记成播过）。
 * 计时器注入，node 测试直接跑。
 */
export class ClosingRun {
  private timers: unknown[] = [];
  private text = "";
  private done = false;
  constructor(
    private emit: (s: ClosingState) => void,
    private set: Timer = (fn, ms) => setTimeout(fn, ms),
    private clear: (t: unknown) => void = (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  ) {}
  start(text: string) {
    this.text = text;
    this.emit({ closing: true, swapped: false, announce: "" });
    this.timers.push(this.set(() => this.emit({ closing: true, swapped: true, announce: text }), CLOSING_SWAP_MS));
    this.timers.push(
      this.set(() => {
        this.done = true;
        this.emit({ closing: false, swapped: true, announce: text });
      }, CLOSING_MS),
    );
  }
  cancel() {
    this.timers.forEach(this.clear);
    this.timers = [];
    if (!this.done && this.text) this.emit({ closing: false, swapped: true, announce: this.text });
    this.done = true;
  }
}

// 合环换字前（前 960ms）：会话列表里「开始使用 Kumi」的标签也还写「孵化中」，和环同一刻换（手机抽屉里补播时）
let swapPending = false;
const pendingSubs = new Set<() => void>();
const setSwapPending = (v: boolean) => {
  if (swapPending === v) return;
  swapPending = v;
  pendingSubs.forEach((f) => f());
};
export const useHatchSwapPending = () =>
  useSyncExternalStore(
    (f) => (pendingSubs.add(f), () => void pendingSubs.delete(f)),
    () => swapPending,
    () => false,
  );

/**
 * 合上那一刻：第一次在侧栏看到「已孵化」时播一次（本地记 kumi-hatch-closed:{工作空间}，刷新、换标签页不再播）。侧栏只在展开时挂着这一行，
 * 所以手机上抽屉关着时不播，下一次打开抽屉时补播。closing：正在播（1.2 秒）；swapped：960ms 后换字（之前写合上前的样子）；
 * announce：给礼貌播报区的话（合上时一次；一格刚长出来时一次）。减少动态效果：不播动画，当场换好、照常播报。
 */
export function useHatchClosing(ws: string, view: HatchView): ClosingState {
  const [state, setState] = useState<ClosingState>({ closing: false, swapped: true, announce: "" });
  const prev = useRef<HatchView | null>(null);
  const sig = `${view.phase}:${JSON.stringify(view.cells)}`;
  // 画之前决定播不播：否则刚变成「已孵化」的那一帧先画出合上的环、再从缺口开始播
  useLayoutEffect(() => {
    const before = prev.current;
    prev.current = view;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const say = (text: string, ms: number) => timers.push(setTimeout(() => setState((s) => ({ ...s, announce: text })), ms));
    let run: ClosingRun | null = null;
    if (shouldPlay(local(), ws, view)) {
      markPlayed(local(), ws);
      if (reducedMotion()) say(closingText(view), 150);
      else {
        run = new ClosingRun((s) => {
          setState(s);
          setSwapPending(!s.swapped);
        });
        run.start(closingText(view));
      }
    } else if (before && view.phase !== "hatched") {
      // 挂着的时候一格刚长出来：读屏播一次（第一次挂上不算）
      const grown = HATCH_CELLS.find((c) => before.cells[c] !== "lit" && view.cells[c] === "lit");
      if (grown) say(grownText(grown, view), 150);
    }
    return () => {
      timers.forEach(clearTimeout);
      run?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 阶段或格子变了才重算
  }, [ws, sig]);
  return state;
}

/**
 * 去诞生记录（侧栏「看看它是怎么长出来的」、已孵化时点整行、悬停卡底部）：打开「开始使用 Kumi」，等最新那张诞生记录渲染出来，
 * 滚过去、焦点放上去、外框亮一下（2 秒）。减少动态效果时直接跳、静态高亮。最多等 8 秒（会话还在加载、诞生记录还在写）。
 */
export function openBirth(sessionId: string) {
  go({ name: "chat", sessionId });
  let n = 0;
  const tick = () => {
    const el = [...document.querySelectorAll<HTMLElement>("[data-hatch-birth]")].at(-1);
    if (!el) {
      if (n++ < 80) setTimeout(tick, 100);
      return;
    }
    el.tabIndex = -1;
    el.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
    el.focus({ preventScroll: true });
    el.setAttribute("data-birth-flash", "");
    setTimeout(() => el.removeAttribute("data-birth-flash"), 2000);
  };
  setTimeout(tick, 50);
}
