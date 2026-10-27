/**
 * 「等你处理」前端仓：页面、侧栏数字、标签页标题、首页一行、对话里的卡片读同一份（GET /decisions），拍板后统一刷新。
 *   - 取的时候沿用上次的结果（侧栏数字不闪成 0）；窗口重新聚焦、运行状态变化、拍板后再取；
 *   - 平台操作（undo: delay）先等 5 秒：这段时间这一件从清单与数字里拿掉，底部提示条与行内都能撤销；到点才调用 decide；
 *   - 拍板后的回执留在本地（这一行收起成「✓ 已…」，带撤回 / 恢复原样），直到下次取到的清单里没有它。
 */
import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api, post, workspaceId } from "@/api";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { DECISION_DEFAULT_URGENCY, DECISION_DELAY_MS, DECISION_KINDS, type DecisionAction, type DecisionDesk, type DecisionItem, type DecisionKind, type DecisionReceipt } from "../../../shared/decisions.ts";
import { routeOf, tx, type Pending } from "./model";

export type DecisionsState = {
  desk: DecisionDesk | null;
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  /** 正在等 5 秒的 */
  pending: Pending[];
  /** 这次拍过的（按这件事的 id）：行收起后显示 */
  done: Record<string, DecisionReceipt>;
  /** 拍过的那件事本身（清单刷新后它已经不在了，这一行仍留在原位显示「✓ 已…」） */
  doneItems: Record<string, DecisionItem>;
  /** 正在提交的（按钮转圈、同一行其他按钮禁用） */
  busy: Record<string, string>;
  /** 拍板失败（行内红字） */
  failed: Record<string, string>;
  /** 最近一次播报（读屏 aria-live） */
  announce: string;
  /** 每一类上次取到的卡着件数：这次取不到的类在侧栏数字里沿用它（p2 打磨 5，model.ts badgeView） */
  carry: Partial<Record<DecisionKind, readonly string[]>>;
};

const EMPTY: DecisionsState = { desk: null, status: "idle", error: null, pending: [], done: {}, doneItems: {}, busy: {}, failed: {}, announce: "", carry: {} };
let state: DecisionsState = EMPTY;
/** 这份状态属于哪个工作空间：换了工作空间（不整页刷新）就清掉，别把 A 的事画在 B 里 */
let stateWs = "";
const listeners = new Set<() => void>();
const set = (patch: Partial<DecisionsState>) => {
  state = { ...state, ...patch };
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const decisionsState = () => state;

let inflight: Promise<void> | null = null;
let inflightWs = "";
/** 请求发出之后又拍过板：这次结果可能是拍板之前读的，回来后再取一次 */
let dirty = false;
let lastAt = 0;

/** 换了工作空间：清掉上一个空间的清单、回执与还在等 5 秒的（那几件不执行，提示一句） */
function ensureWorkspace() {
  if (stateWs === workspaceId) return;
  const hadPending = state.pending.length > 0;
  for (const x of timers.values()) clearTimeout(x);
  timers.clear();
  for (const x of ticks.values()) clearInterval(x);
  ticks.clear();
  for (const id of toastIds.values()) toast.dismiss(id);
  toastIds.clear();
  clearTimeout(again);
  stateWs = workspaceId;
  lastAt = 0;
  state = { ...EMPTY };
  for (const l of listeners) l();
  if (hadPending) toast(t("decisions::换了工作空间，刚才还在等 5 秒的没有执行"));
}

/** 取一次清单（同时只有一个请求；出错保留上次的结果） */
export function refreshDecisions(): Promise<void> {
  ensureWorkspace();
  if (inflight && inflightWs === workspaceId) {
    dirty = true;
    return inflight;
  }
  if (state.status === "idle") set({ status: "loading" });
  const ws = workspaceId;
  inflightWs = ws;
  dirty = false;
  const p: Promise<void> = api<DecisionDesk>("/decisions")
    .then((desk) => {
      if (ws !== workspaceId) return;
      lastAt = Date.now();
      // 回执留着（这一行显示「✓ 已…」）；只有在这次清单读出之后才拍 / 撤回的不算，清单里又有它、而且是在拍板（或撤回）之后读的，才说明撤回了
      const done = Object.fromEntries(Object.entries(state.done).filter(([id, r]) => !desk.items.some((x) => x.id === id) || desk.at <= (r.revertedAt ?? r.at)));
      const doneItems = Object.fromEntries(Object.entries(state.doneItems).filter(([id]) => id in done));
      set({ desk, status: "ready", error: null, done, doneItems, carry: carryOf(state.carry, desk) });
      // 有东西还在后台准备（评审的参考）：过一会儿再取一次（只排一次，下一次结果里没有 refreshIn 就停）
      if (desk.refreshIn && desk.refreshIn > 0) {
        clearTimeout(again);
        again = setTimeout(() => ws === workspaceId && void refreshDecisions(), Math.min(desk.refreshIn, 30_000));
      }
    })
    .catch((e) => {
      if (ws === workspaceId) set({ status: state.desk ? "ready" : "error", error: (e as Error).message });
    })
    .finally(() => {
      if (inflight === p) inflight = null;
      if (dirty && ws === workspaceId) {
        dirty = false;
        void refreshDecisions();
      }
    });
  inflight = p;
  return p;
}

let again: ReturnType<typeof setTimeout> | undefined;

/** 每一类卡着的那几件（编号）：这次取到的类按这次的，取不到的类留着上次的 */
export function carryOf(prev: Partial<Record<DecisionKind, readonly string[]>>, desk: Pick<DecisionDesk, "items" | "gaps">): Partial<Record<DecisionKind, readonly string[]>> {
  const gaps = new Set(desk.gaps.map((g) => g.kind));
  const out: Partial<Record<DecisionKind, readonly string[]>> = {};
  for (const k of DECISION_KINDS) {
    if (DECISION_DEFAULT_URGENCY[k] !== "blocking") continue;
    const ids = gaps.has(k) ? prev[k] : desk.items.filter((x) => x.kind === k && x.urgency === "blocking").map((x) => x.id);
    if (ids?.length) out[k] = ids;
  }
  return out;
}

/** 订阅；第一次用、或上次取到已经过了 maxAgeMs 时再取 */
export function useDecisions(maxAgeMs = 20_000): DecisionsState {
  const s = useSyncExternalStore(subscribe, decisionsState, decisionsState);
  useEffect(() => {
    if (Date.now() - lastAt > maxAgeMs) void refreshDecisions();
    const onFocus = () => Date.now() - lastAt > 5_000 && void refreshDecisions();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [maxAgeMs]);
  return s;
}

/** 要画的清单：服务端的 + 这次拍过、已经不在清单里的（留在原位显示结果） */
export const shownDesk = (s: DecisionsState): DecisionDesk | null => (s.desk ? { ...s.desk, items: [...s.desk.items, ...Object.values(s.doneItems).filter((x) => !s.desk!.items.some((y) => y.id === x.id))] } : null);

/** 现在从清单里拿掉的（等 5 秒的、刚拍过的） */
export const hiddenIds = (s: DecisionsState): Set<string> => new Set([...s.pending.map((p) => p.itemId), ...Object.keys(s.done)]);

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const ticks = new Map<string, ReturnType<typeof setInterval>>();
const toastIds = new Map<string, string | number>();
/** 倒计时那一句（「4 秒后暂停…」）：行内与底部提示条每秒一起变 */
export const countdownText = (action: string, seconds: number) => t("decisions::{n} 秒后{action}", { n: seconds, action });

function startDelay(p: Pending, run: () => Promise<void>) {
  const ws = workspaceId;
  // 同一件又点了一次（例如连点「恢复原样」）：先清掉上一个，不提前执行
  clearTimeout(timers.get(p.key));
  clearInterval(ticks.get(p.key));
  set({ pending: [...state.pending.filter((x) => x.key !== p.key), p], announce: countdownText(p.label, DECISION_DELAY_MS / 1000) });
  timers.set(
    p.key,
    setTimeout(() => {
      timers.delete(p.key);
      clearInterval(ticks.get(p.key));
      ticks.delete(p.key);
      if (!state.pending.some((x) => x.key === p.key)) return;
      set({ pending: state.pending.filter((x) => x.key !== p.key) });
      // 等的这 5 秒里换了工作空间：不在新空间里执行上一个空间的事
      if (ws !== workspaceId) return;
      toast.dismiss(toastIds.get(p.key));
      toastIds.delete(p.key);
      void run();
    }, DECISION_DELAY_MS),
  );
  // 触屏上不写键盘快捷键
  const touch = typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;
  const show = (n: number) => toast(countdownText(p.label, n), { id: toastIds.get(p.key), duration: DECISION_DELAY_MS + 1000, ...(touch ? {} : { description: t("decisions::⌘Z 或 Ctrl+Z 也能撤销") }), action: { label: t("decisions::撤销"), onClick: () => cancelPending(p.key) } });
  toastIds.set(p.key, show(DECISION_DELAY_MS / 1000));
  ticks.set(
    p.key,
    setInterval(() => {
      const n = Math.max(1, Math.ceil((p.until - Date.now()) / 1000));
      show(n);
    }, 1000),
  );
}

/** 撤销还在 5 秒里的（不给 key 时撤最近一次，⌘Z） */
export function cancelPending(key?: string): boolean {
  const p = key ? state.pending.find((x) => x.key === key) : state.pending.at(-1);
  if (!p) return false;
  clearTimeout(timers.get(p.key));
  timers.delete(p.key);
  clearInterval(ticks.get(p.key));
  ticks.delete(p.key);
  toast.dismiss(toastIds.get(p.key));
  toastIds.delete(p.key);
  set({ pending: state.pending.filter((x) => x.key !== p.key), announce: t("decisions::已撤销，没有执行") });
  return true;
}

async function runDecide(item: DecisionItem, action: DecisionAction, input?: string): Promise<DecisionReceipt | null> {
  const ws = workspaceId;
  set({ busy: { ...state.busy, [item.id]: action.id }, failed: omit(state.failed, item.id) });
  try {
    const r = await post<DecisionReceipt>("/decisions/decide", { itemId: item.id, actionId: action.id, ...(input ? { input } : {}) });
    // 结果回来时已经换了工作空间：不写进新空间的状态
    if (ws !== workspaceId) return null;
    set({ done: { ...state.done, [item.id]: r }, doneItems: { ...state.doneItems, [item.id]: item }, busy: omit(state.busy, item.id), announce: tx(r.done) });
    void refreshDecisions();
    // 拍板后要你在某个连接里接着做（「补上」一个有内置模板的平台）：当场打开那个连接
    if (r.link?.name === "connections" && r.link.integrationId) go(routeOf(r.link));
    return r;
  } catch (e) {
    const err = e as Error & { status?: number };
    // 服务端的话原样给（「这件事已经处理过了」「已过期，没有执行」……）；409 时过一会儿刷新清单
    const message = err.message || t("decisions::这件已经在别处处理了");
    set({ busy: omit(state.busy, item.id), failed: { ...state.failed, [item.id]: message }, announce: message });
    if (err.status === 409) setTimeout(() => void refreshDecisions(), 2000);
    return null;
  }
}

const omit = <T>(o: Record<string, T>, k: string) => Object.fromEntries(Object.entries(o).filter(([x]) => x !== k)) as Record<string, T>;

/**
 * 点了一个按钮：导航按钮直接去；平台操作先等 5 秒（label 是倒计时那一句）；其余马上拍板。
 * 返回 true = 这件事从清单里收起了（界面把焦点移到下一件）。
 */
export async function actOn(item: DecisionItem, action: DecisionAction, input?: string): Promise<boolean> {
  if (action.open) {
    go(routeOf(action.open));
    return false;
  }
  if (action.undo === "delay") {
    startDelay({ key: `d:${item.id}`, itemId: item.id, actionId: action.id, ...(input ? { input } : {}), label: tx(action.label), until: Date.now() + DECISION_DELAY_MS }, async () => {
      await runDecide(item, action, input);
    });
    return true;
  }
  return !!(await runDecide(item, action, input));
}

/** 撤回一次拍板（恢复原样也先等 5 秒） */
export async function revertReceipt(itemId: string, r: DecisionReceipt): Promise<void> {
  const run = async () => {
    set({ busy: { ...state.busy, [itemId]: "revert" }, failed: omit(state.failed, itemId) });
    try {
      const back = await post<DecisionReceipt>(`/decisions/receipts/${encodeURIComponent(r.id)}/revert`, {});
      set({ busy: omit(state.busy, itemId), done: { ...state.done, [itemId]: back }, announce: back.result ? tx(back.result.text) : t("decisions::已撤回") });
      void refreshDecisions();
    } catch (e) {
      set({ busy: omit(state.busy, itemId), failed: { ...state.failed, [itemId]: (e as Error).message }, announce: (e as Error).message });
    }
  };
  if (r.revertDelay) startDelay({ key: `r:${r.id}`, itemId: `__revert:${itemId}`, receiptId: r.id, label: tx(r.revertLabel), until: Date.now() + DECISION_DELAY_MS }, run);
  else await run();
}

/** 恢复原样之后又要再做一次（p2「重新暂停」）：平台操作同样先等 5 秒，到点才调用 */
export async function redoReceipt(itemId: string, r: DecisionReceipt): Promise<void> {
  const run = async () => {
    set({ busy: { ...state.busy, [itemId]: "redo" }, failed: omit(state.failed, itemId) });
    try {
      const back = await post<DecisionReceipt>(`/decisions/receipts/${encodeURIComponent(r.id)}/redo`, {});
      set({ busy: omit(state.busy, itemId), done: { ...state.done, [itemId]: back }, announce: tx(back.done) });
      void refreshDecisions();
    } catch (e) {
      set({ busy: omit(state.busy, itemId), failed: { ...state.failed, [itemId]: (e as Error).message }, announce: (e as Error).message });
    }
  };
  if (r.redoDelay) startDelay({ key: `x:${r.id}`, itemId: `__redo:${itemId}`, receiptId: r.id, label: tx(r.redoLabel), until: Date.now() + DECISION_DELAY_MS }, run);
  else await run();
}

/** 这一行（回执）正在等 5 秒的恢复原样 / 重新做 */
export const receiptPending = (s: DecisionsState, itemId: string): Pending | undefined => s.pending.find((x) => x.itemId === `__revert:${itemId}` || x.itemId === `__redo:${itemId}`);

/** 「先不」的撤销（toast 里）：回执撤回，马上回到清单 */
export function forgetDone(itemId: string) {
  set({ done: omit(state.done, itemId) });
}

/** 测试用：还在跑的计时器（倒计时、每秒刷新） */
export const _timersForTests = () => ({ timers: timers.size, ticks: ticks.size });

/** 测试用：重置 */
export function _resetDecisionsForTests() {
  for (const x of timers.values()) clearTimeout(x);
  timers.clear();
  for (const x of ticks.values()) clearInterval(x);
  ticks.clear();
  toastIds.clear();
  clearTimeout(again);
  lastAt = 0;
  stateWs = workspaceId;
  state = { ...EMPTY };
}
