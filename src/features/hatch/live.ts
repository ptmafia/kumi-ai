/**
 * 「刚长出来」（孵化你的 Kumi）：侧栏进度与首页格子共用。格子从等待变亮时短暂高亮一次（复用界面配置的 markNew，标识 hatch:<格子>），
 * 并在本次浏览器会话里一直标「刚长出来」（sessionStorage，关掉标签页就没了）。
 */
import { useEffect, useState } from "react";
import type { HatchCell, HatchView } from "../../../shared/hatch.ts";
import { markNew } from "@/features/ui-config/live";
import { rememberCells } from "./model";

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
