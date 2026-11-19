/** 逻辑图里当前选中的东西（决定左栏「逻辑」页显示什么），以及节点、连线、左栏要用的回调（由编辑器提供）。照 survey-form logicmap/selection.ts */
import { createContext, useContext } from "react";

export type MapSelection =
  | { kind: "none" }
  /** ruleId：点的是某条跳转线；fallback：点的是「否则」线 */
  | { kind: "step"; stepId: string; ruleId?: string; fallback?: boolean }
  | { kind: "question"; questionId: string; conditionIndex?: number }
  | { kind: "ending"; endingId: string };

export interface LogicMapState {
  selection: MapSelection;
  /** 选中一个东西：左栏显示它的设置 */
  select(s: MapSelection): void;
  /** 关掉逻辑图，回到预览 */
  close(): void;
  /** 关掉逻辑图，并在编辑页定位到这一步 / 这道题 / 这个结束页 */
  openInEditor(target: { stepId?: string; questionId?: string; endingId?: string }): void;
}

export const LogicMapContext = createContext<LogicMapState | null>(null);

export function useLogicMap(): LogicMapState {
  const s = useContext(LogicMapContext);
  if (!s) throw new Error("useLogicMap must be used inside the logic map");
  return s;
}
