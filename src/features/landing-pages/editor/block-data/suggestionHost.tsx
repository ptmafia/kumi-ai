/**
 * 编辑器里建议卡的宿主（计划 2026-11-22-ptengine-native Task 16；设计 §3.4）：对话里的建议卡（BlockSuggestionsCard，挂在 AI 面板的会话里）
 * 经这个上下文找到打开着的编辑器——「看改动」在画布上临时应用并逐处高亮、「采用」写一笔可撤回修订并在画布上应用、toast「已改 · 撤回」。
 * 会话页里没有这个上下文：卡片只给「在编辑器里打开」。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { BlockSuggestion, BlockSuggestionsDetails } from "../../../../../shared/landing-pages/block-suggestions.ts";
import { t } from "@/lib/i18n";
import { adoptLandingSuggestion, undoLandingRevisions } from "../../api";
import type { LpEditor } from "../useLpEditor";
import { LP_ANALYSIS_NAME } from "../../../../../shared/builtin-skills.ts";

/** 正在看哪一条的改动、看到第几处 */
export type SuggestionPreview = { stepId: string; details: BlockSuggestionsDetails; suggestion: BlockSuggestion; index: number; at: number };

export type SuggestionHost = {
  pageId: string;
  /** 草稿修订号（变了卡片重取状态：碰到的块是不是被改过） */
  rev: number;
  /** 卡片动作做完（采用 / 撤回）自增：卡片重取状态 */
  tick: number;
  /** 现在能不能动（能编辑、AI 没在改、没在看别的改动、没有冲突）；不能时 blocked 是原因 */
  blocked: string | null;
  preview: SuggestionPreview | null;
  startPreview(stepId: string, details: BlockSuggestionsDetails, key: string): Promise<void>;
  stepPreview(delta: number): void;
  endPreview(): void;
  adopt(stepId: string, details: BlockSuggestionsDetails, key: string): Promise<boolean>;
  undo(rev: number): Promise<void>;
  /** 用按数据改页的技能再问一次（卡上「按现在的内容重新给建议」） */
  askAgain(text: string): void;
};

export const SuggestionHostContext = createContext<SuggestionHost | null>(null);
export const useSuggestionHost = () => useContext(SuggestionHostContext);

type ApiErr = { status?: number; code?: string; message: string; details?: { blocks?: string[] } };

/** 能高亮的那几处（删掉的没有元素可指） */
const pointable = (s: BlockSuggestion) => s.changes.filter((c) => !!c.id);

/**
 * 编辑器页面调用一次：返回给上下文的值。onPreviewChange：看改动开始 / 结束（窄屏时编辑器据此收起 / 放回 AI 抽屉，让出画布）。
 */
export function useSuggestionHostValue(ed: LpEditor, onPreviewChange?: (on: boolean) => void): SuggestionHost {
  const { id: pageId, handle } = ed;
  const [preview, setPreview] = useState<SuggestionPreview | null>(null);
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((n) => n + 1), []);
  /** 采用那一笔在画布上应用之后的历史版本号（按修订号记）：撤回时画布没再改过就本地撤掉那一步 */
  const applied = useRef(new Map<number, number>());
  const previewChange = useRef(onPreviewChange);
  previewChange.current = onPreviewChange;

  const blocked = !ed.canEdit
    ? t("你只能查看这个落地页")
    : ed.aiRunning
      ? t("AI 正在改，等这一轮结束")
      : ed.draft.status === "conflict"
        ? t("内容在别处改过了，重新载入后再试")
        : !handle
          ? t("编辑器还没打开")
          : null;

  // 高亮当前这一处：描边并把它移进画布可视区
  const highlightAt = useCallback(
    (p: SuggestionPreview | null) => {
      if (!handle) return;
      const c = p ? pointable(p.suggestion)[p.at] : null;
      handle.highlight(c?.id ?? null);
      if (c?.id) handle.reveal(c.id);
    },
    [handle],
  );

  const endPreview = useCallback(() => {
    if (!preview) return;
    ed.endPreview();
    handle?.highlight(null);
    setPreview(null);
    previewChange.current?.(false);
  }, [preview, ed, handle]);

  const flush = useCallback(async (): Promise<boolean> => {
    try {
      await ed.draft.flush();
      return true;
    } catch (e) {
      const conflict = (e as ApiErr).status === 409;
      toast.error(conflict ? t("内容在别处改过了，重新载入后再试") : t("你的修改还没存好：{error}", { error: (e as Error).message }));
      return false;
    }
  }, [ed.draft]);

  const startPreview = useCallback(
    async (stepId: string, details: BlockSuggestionsDetails, key: string) => {
      const s = details.suggestions.find((x) => x.key === key);
      if (!s || blocked) return;
      // 换一条看：先退出上一条（画布回到原样）
      if (preview) {
        ed.endPreview();
        setPreview(null);
      }
      if (!(await flush())) return;
      if (!ed.beginPreview(s.ops)) {
        toast.error(t("这条建议放不到现在的画布上：页面在建议之后改过了"));
        return;
      }
      const p: SuggestionPreview = { stepId, details, suggestion: s, index: details.suggestions.indexOf(s), at: 0 };
      setPreview(p);
      previewChange.current?.(true);
      requestAnimationFrame(() => highlightAt(p));
    },
    [blocked, preview, ed, flush, highlightAt],
  );

  const stepPreview = useCallback(
    (delta: number) => {
      setPreview((p) => {
        if (!p) return p;
        const n = pointable(p.suggestion).length;
        if (n < 2) return p;
        const next = { ...p, at: (p.at + delta + n) % n };
        requestAnimationFrame(() => highlightAt(next));
        return next;
      });
    },
    [highlightAt],
  );

  const undo = useCallback(
    async (rev: number) => {
      try {
        const rec = await undoLandingRevisions(pageId, [rev]);
        const after = applied.current.get(rev);
        applied.current.delete(rev);
        if (after !== undefined) ed.revertApplied(rec.draftRev, after);
        else void ed.reload().catch(() => {});
        toast.success(t("已撤回"));
      } catch (e) {
        const err = e as ApiErr;
        if (err.code === "undo_blocked") toast.info(t("之后又改过了，用 ⌘Z 一步步撤回"));
        else toast.error(t("撤回不了：{error}", { error: err.message }));
      } finally {
        bump();
      }
    },
    [pageId, ed, bump],
  );

  const adopt = useCallback(
    async (stepId: string, details: BlockSuggestionsDetails, key: string): Promise<boolean> => {
      const s = details.suggestions.find((x) => x.key === key);
      if (!s || !handle) return false;
      // 正在看这条（或别的）改动：先回到原样，再按服务端的结果应用（与看到的是同一组 op）
      if (preview) {
        ed.endPreview();
        handle.highlight(null);
        setPreview(null);
        previewChange.current?.(false);
      }
      if (blocked) return false;
      if (!(await flush())) return false;
      try {
        const r = await adoptLandingSuggestion(pageId, { sessionId: details.sessionId, stepId, key });
        ed.onEdited({ assetId: pageId, module: "landing_page", rev: r.rev, baseRev: r.baseRev, label: r.label, ops: r.ops as never });
        applied.current.set(r.rev, handle.history().version);
        toast.success(t("已改：{title}", { title: s.title }), {
          description: t("不会自动发布；发布后访客才看得到"),
          duration: 10_000,
          action: { label: t("undo::撤回"), onClick: () => void undo(r.rev) },
        });
        return true;
      } catch (e) {
        const err = e as ApiErr;
        if (err.code === "suggestion_stale") toast.error(t("建议之后这些地方被改过了：{blocks}。这条是按旧内容写的，没有采用", { blocks: (err.details?.blocks ?? []).join(t("、")) }));
        else if (err.code === "stale_rev") toast.error(t("页面刚刚在别处改过，再点一次采用"));
        else toast.error(t("没能采用：{error}", { error: err.message }));
        return false;
      } finally {
        bump();
      }
    },
    [handle, preview, ed, blocked, flush, pageId, undo, bump],
  );

  // 编辑器卸载、换页面：看改动中途离开也回到原样
  const endRef = useRef(endPreview);
  endRef.current = endPreview;
  useEffect(() => () => endRef.current(), []);

  const askAi = ed.askAi;
  const askAgain = useCallback((text: string) => askAi(text, true, LP_ANALYSIS_NAME), [askAi]);

  return useMemo(
    () => ({ pageId, rev: ed.draft.rev, tick, blocked, preview, startPreview, stepPreview, endPreview, adopt, undo, askAgain }),
    [pageId, ed.draft.rev, tick, blocked, preview, startPreview, stepPreview, endPreview, adopt, undo, askAgain],
  );
}
