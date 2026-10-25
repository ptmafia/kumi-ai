// 先答后建：这个工作空间的默认口径是不是已经确认过（首页 AnswerFirst 取到 / 点了确认、「怎么算的」里点了确认时写）。
// 确认只改口径状态、不改定义和版本，所以确认前算的卡片和确认后的数一样：出处里的「默认口径」确认后不再标（sources.ts trustMark）。
// 卡片按 useBasisConfirmed 订阅：在一张卡片的「怎么算的」里确认后，页面上别的卡片的标记一起变。
import { useSyncExternalStore } from "react";

let confirmed = false;
const listeners = new Set<() => void>();

export const setBasisConfirmed = (v: boolean): void => {
  if (confirmed === v) return;
  confirmed = v;
  for (const l of listeners) l();
};
export const basisConfirmed = (): boolean => confirmed;

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
/** 订阅默认口径确认状态（变了重新渲染） */
export const useBasisConfirmed = (): boolean => useSyncExternalStore(subscribe, basisConfirmed, basisConfirmed);
