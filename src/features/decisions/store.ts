/**
 * 「等你处理」前端仓：页面、侧栏数字、标签页标题、首页一行、对话里的卡片读同一份（GET /decisions），拍板后统一刷新。
 *   - 取的时候沿用上次的结果（侧栏数字不闪成 0）；窗口重新聚焦、运行状态变化、拍板后再取；
 *   - 平台操作（undo: delay）先等 5 秒：这段时间这一件从清单与数字里拿掉，底部提示条与行内都能撤销；到点才调用 decide；
 *   - 拍板后的回执留在本地（这一行收起成「✓ 已…」，带撤回 / 恢复原样），直到下次取到的清单里没有它。
 */
import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { DECISION_DELAY_MS, type DecisionAction, type DecisionDesk, type DecisionItem, type DecisionReceipt } from "../../../shared/decisions.ts";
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
};

let state: DecisionsState = { desk: null, status: "idle", error: null, pending: [], done: {}, doneItems: {}, busy: {}, failed: {}, announce: "" };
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
let lastAt = 0;
/** 取一次清单（同时只有一个请求；出错保留上次的结果） */
export function refreshDecisions(): Promise<void> {
  if (inflight) return inflight;
  if (state.status === "idle") set({ status: "loading" });
  inflight = api<DecisionDesk>("/decisions")
    .then((desk) => {
      lastAt = Date.now();
      // 已经不在清单里的回执留着（这一行显示「✓ 已…」），还在清单里的说明撤回了，去掉
      const done = Object.fromEntries(Object.entries(state.done).filter(([id]) => !desk.items.some((x) => x.id === id)));
      const doneItems = Object.fromEntries(Object.entries(state.doneItems).filter(([id]) => id in done));
      set({ desk, status: "ready", error: null, done, doneItems });
    })
    .catch((e) => set({ status: state.desk ? "ready" : "error", error: (e as Error).message }))
    .finally(() => {
      inflight = null;
    });
  return inflight;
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
let toastIds = new Map<string, string | number>();

function startDelay(p: Pending, run: () => Promise<void>) {
  set({ pending: [...state.pending.filter((x) => x.key !== p.key), p], announce: p.label });
  timers.set(
    p.key,
    setTimeout(() => {
      timers.delete(p.key);
      if (!state.pending.some((x) => x.key === p.key)) return;
      set({ pending: state.pending.filter((x) => x.key !== p.key) });
      toast.dismiss(toastIds.get(p.key));
      toastIds.delete(p.key);
      void run();
    }, DECISION_DELAY_MS),
  );
  toastIds.set(p.key, toast(p.label, { duration: DECISION_DELAY_MS, action: { label: t("decisions::撤销"), onClick: () => cancelPending(p.key) } }));
}

/** 撤销还在 5 秒里的（不给 key 时撤最近一次，⌘Z） */
export function cancelPending(key?: string): boolean {
  const p = key ? state.pending.find((x) => x.key === key) : state.pending.at(-1);
  if (!p) return false;
  clearTimeout(timers.get(p.key));
  timers.delete(p.key);
  toast.dismiss(toastIds.get(p.key));
  toastIds.delete(p.key);
  set({ pending: state.pending.filter((x) => x.key !== p.key), announce: t("decisions::已撤销，没有执行") });
  return true;
}

async function runDecide(item: DecisionItem, action: DecisionAction, input?: string): Promise<DecisionReceipt | null> {
  set({ busy: { ...state.busy, [item.id]: action.id }, failed: omit(state.failed, item.id) });
  try {
    const r = await post<DecisionReceipt>("/decisions/decide", { itemId: item.id, actionId: action.id, ...(input ? { input } : {}) });
    set({ done: { ...state.done, [item.id]: r }, doneItems: { ...state.doneItems, [item.id]: item }, busy: omit(state.busy, item.id), announce: tx(r.done) });
    void refreshDecisions();
    return r;
  } catch (e) {
    const err = e as Error & { status?: number };
    // 别处已经处理了：说一句，刷新清单
    const message = err.status === 409 ? t("decisions::这件已经在别处处理了") : err.message;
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
    startDelay({ key: `d:${item.id}`, itemId: item.id, actionId: action.id, ...(input ? { input } : {}), label: t("decisions::5 秒后{action}", { action: tx(action.label) }), until: Date.now() + DECISION_DELAY_MS }, async () => {
      await runDecide(item, action, input);
    });
    return true;
  }
  return !!(await runDecide(item, action, input));
}

/** 撤回一次拍板（恢复原样也先等 5 秒） */
export async function revertReceipt(itemId: string, r: DecisionReceipt): Promise<void> {
  const run = async () => {
    set({ busy: { ...state.busy, [itemId]: "revert" } });
    try {
      const back = await post<DecisionReceipt>(`/decisions/receipts/${encodeURIComponent(r.id)}/revert`, {});
      set({ busy: omit(state.busy, itemId), done: { ...state.done, [itemId]: back }, announce: back.result ? tx(back.result.text) : t("decisions::已撤回") });
      void refreshDecisions();
    } catch (e) {
      set({ busy: omit(state.busy, itemId), failed: { ...state.failed, [itemId]: (e as Error).message }, announce: (e as Error).message });
    }
  };
  if (r.revertDelay) startDelay({ key: `r:${r.id}`, itemId: `__revert:${itemId}`, receiptId: r.id, label: t("decisions::5 秒后{action}", { action: tx(r.revertLabel) }), until: Date.now() + DECISION_DELAY_MS }, run);
  else await run();
}

/** 「先不」的撤销（toast 里）：回执撤回，马上回到清单 */
export function forgetDone(itemId: string) {
  set({ done: omit(state.done, itemId) });
}

/** 测试用：重置 */
export function _resetDecisionsForTests() {
  for (const x of timers.values()) clearTimeout(x);
  timers.clear();
  toastIds = new Map();
  lastAt = 0;
  state = { desk: null, status: "idle", error: null, pending: [], done: {}, doneItems: {}, busy: {}, failed: {}, announce: "" };
}
