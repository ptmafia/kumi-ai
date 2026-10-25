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

/**
 * 公共本体现在的口径状态（GET /ontology/core，只读、不取数；同一页只取一次）：卡片上标着「默认口径」时查一次——
 * 已经确认过（在首页或别的卡片上，或者重开页面之前）就不再标；canConfirm = 还是默认口径、我能发布公共本体（「怎么算的」里给「确认为团队口径」）。
 */
let checked: Promise<{ canConfirm: boolean }> | null = null;
export function checkBasisOnce(): Promise<{ canConfirm: boolean }> {
  checked ??= import("@/api")
    .then(({ api }) => api<{ canPublish?: boolean; data?: { settings?: { defaultBasis?: { state?: string } } } }>("/ontology/core"))
    .then(
      (d) => {
        const state = d.data?.settings?.defaultBasis?.state;
        if (state === "confirmed") setBasisConfirmed(true);
        return { canConfirm: !!d.canPublish && state === "default" };
      },
      () => ({ canConfirm: false }),
    );
  return checked;
}
/** 确认之后（状态变了）下次重新查 */
export const resetBasisCheck = (): void => {
  checked = null;
};
