/**
 * 官方模块编辑器的草稿同步状态机（纯函数，设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.4）：
 * 服务端草稿是唯一真相，rev 是它的修订号。手动改动防抖后 PUT …/draft { baseRev }；409（别处改过）进 conflict，
 * 不再自动保存，等编辑器提示并重载。AI 改了（module_edited）且本地没有未保存的改动时直接换上新草稿。
 * React 接线在 useModuleDraft.ts。
 */

export type DraftStatus = "saved" | "saving" | "dirty" | "conflict";

export type DraftState<T> = {
  value: T | null;
  rev: number;
  status: DraftStatus;
  /** 还没从服务端取到 */
  loading: boolean;
  /** 本地改动的序号：每改一次 +1；保存成功时只有存的就是最新那次才算 saved */
  seq: number;
  /** 正在保存的那次对应的序号 */
  savingSeq: number | null;
  /** 最近一次保存失败的原因（非冲突；下次成功清掉） */
  error: string | null;
};

export type DraftEvent<T> =
  | { type: "loaded"; rev: number; value: T }
  | { type: "edit"; value: T }
  | { type: "saveStart" }
  | { type: "saveOk"; rev: number; seq: number }
  | { type: "saveFailed"; status?: number; error?: string }
  /** 别处（AI 编辑层）改了草稿：rev 是新的修订号 */
  | { type: "remote"; rev: number; value: T };

export const initialDraft = <T>(): DraftState<T> => ({ value: null, rev: 0, status: "saved", loading: true, seq: 0, savingSeq: null, error: null });

export function draftReducer<T>(s: DraftState<T>, e: DraftEvent<T>): DraftState<T> {
  switch (e.type) {
    case "loaded":
      return { ...s, value: e.value, rev: e.rev, status: "saved", loading: false, savingSeq: null, error: null };
    case "edit":
      // 冲突后的改动不再进自动保存（会覆盖别处的修改），等重载
      return { ...s, value: e.value, seq: s.seq + 1, status: s.status === "conflict" ? "conflict" : s.status === "saving" ? "saving" : "dirty" };
    case "saveStart":
      return s.status === "conflict" ? s : { ...s, status: "saving", savingSeq: s.seq };
    case "saveOk": {
      if (s.status === "conflict") return s;
      const latest = e.seq === s.seq;
      return { ...s, rev: e.rev, status: latest ? "saved" : "dirty", savingSeq: null, error: null };
    }
    case "saveFailed":
      if (e.status === 409) return { ...s, status: "conflict", savingSeq: null };
      return { ...s, status: "dirty", savingSeq: null, error: e.error ?? null };
    case "remote":
      // 本地有没存的改动、或正在存：两边都改了，不去合并，交给冲突处理（编辑器提示并重载）
      if (s.status === "dirty" || s.status === "saving") return e.rev > s.rev ? { ...s, status: "conflict", savingSeq: null } : s;
      // 已经冲突：等用户重载（不悄悄丢掉本地改动）；旧的或重复的事件不管
      if (s.status === "conflict" || e.rev <= s.rev) return s;
      return { ...s, value: e.value, rev: e.rev, status: "saved", loading: false, error: null };
  }
}

/** 现在该不该（防抖到点后）自动保存 */
export const shouldAutosave = (s: DraftState<unknown>): boolean => s.status === "dirty" && !s.loading;
