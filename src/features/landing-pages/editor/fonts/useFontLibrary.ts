/**
 * 字体库（调用人看得到的字体资产）：编辑器里各处（字体面板、选择器、自动解析）共用一份，上传后刷新。
 */
import { useEffect, useSyncExternalStore } from "react";
import { libraryFamiliesOf, type LibraryFamily } from "../../../../../shared/fonts/usage.ts";
import { listFonts, type FontItem } from "./api";

type State = { items: FontItem[] | null; families: LibraryFamily[]; error: string | null };
let state: State = { items: null, families: [], error: null };
let inflight: Promise<FontItem[]> | null = null;
const subs = new Set<() => void>();
const set = (s: State) => {
  state = s;
  for (const f of subs) f();
};

/** 取一次（已在取的复用）；force 重取 */
export function loadFontLibrary(force = false): Promise<FontItem[]> {
  if (state.items && !force) return Promise.resolve(state.items);
  if (inflight && !force) return inflight;
  const run = listFonts()
    .then((items) => {
      set({ items, families: libraryFamiliesOf(items), error: null });
      return items;
    })
    .catch((e: Error) => {
      set({ ...state, error: e.message });
      return state.items ?? [];
    })
    .finally(() => {
      if (inflight === run) inflight = null;
    });
  inflight = run;
  return run;
}

export function useFontLibrary(): State & { reload: () => Promise<FontItem[]> } {
  const s = useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => state,
  );
  useEffect(() => {
    void loadFontLibrary();
  }, []);
  return { ...s, reload: () => loadFontLibrary(true) };
}
