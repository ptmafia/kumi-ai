// 默认口径（先答后建）与认证的现状（T 可信与可控）：
// - basisConfirmed：这个工作空间的默认口径是不是已经确认过（首页 AnswerFirst 取到 / 点了确认、「怎么算的」里点了认证、查 /ontology/basis 时写）；
// - basisStatusNow：GET /ontology/basis 的结果（确认人、确认时间、能不能认证、会一起认证几个、当前用户 id），卡片据此把确认前算的卡片也标成已认证。
// 确认只改口径状态、不改定义和版本，所以确认前算的卡片和确认后的数一样。卡片按 useBasisConfirmed 订阅：在一张卡片上认证后，页面上别的卡片一起变。
import { useSyncExternalStore } from "react";

export type BasisStatusView = {
  state: "none" | "default" | "confirmed";
  canConfirm: boolean;
  defaults: number;
  confirmed?: { by: string | null; left?: true; at: number; id?: string };
  me: string;
};

let confirmed = false;
let status: BasisStatusView | null = null;
let version = 0;
const listeners = new Set<() => void>();
const notify = () => {
  version++;
  for (const l of listeners) l();
};

export const setBasisConfirmed = (v: boolean): void => {
  if (confirmed === v) return;
  confirmed = v;
  notify();
};
export const basisConfirmed = (): boolean => confirmed;
export const basisStatusNow = (): BasisStatusView | null => status;

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const snapshot = () => version;
/** 订阅默认口径的现状（变了重新渲染） */
export const useBasisConfirmed = (): number => useSyncExternalStore(subscribe, snapshot, snapshot);

let checked: Promise<BasisStatusView | null> | null = null;
/** 查一次现状（GET /ontology/basis，只读、不取数；同一页只查一次） */
export function checkBasisOnce(): Promise<BasisStatusView | null> {
  checked ??= import("@/api")
    .then(({ api }) => api<BasisStatusView>("/ontology/basis"))
    .then(
      (s) => {
        status = s;
        if (s.state === "confirmed") confirmed = true;
        notify();
        return s;
      },
      () => null,
    );
  return checked;
}

/** 我刚在「怎么算的」里认证了：本页的卡片马上按「你 · 刚刚」显示，之后再查要重新取 */
let lastDefaults = 0;
export function markConfirmedByMe(at: number): void {
  const me = status?.me ?? "";
  lastDefaults = status?.defaults ?? lastDefaults;
  status = { state: "confirmed", canConfirm: false, defaults: 0, me, confirmed: { by: null, at, ...(me ? { id: me } : {}) } };
  confirmed = true;
  checked = Promise.resolve(status);
  notify();
}

/** 撤回了刚才的认证：回到默认口径（还能再认证） */
export function markUnconfirmed(): void {
  status = { state: "default", canConfirm: true, defaults: lastDefaults, me: status?.me ?? "" };
  confirmed = false;
  checked = Promise.resolve(status);
  notify();
}
