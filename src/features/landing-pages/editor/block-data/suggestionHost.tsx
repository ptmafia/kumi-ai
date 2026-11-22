/**
 * 编辑器里建议卡的宿主（计划 2026-11-22-ptengine-native Task 16；设计 §3.4）：对话里的建议卡（BlockSuggestionsCard，挂在 AI 面板的会话里）
 * 经这个上下文找到打开着的编辑器——
 *   「看改动」在画布上面开一层只读的预览画布（previewCanvas.ts：用户的编辑器、草稿、撤销历史都不动），逐处强调、对照条逐处写现在 → 改后；
 *   「采用」写一笔可撤回修订并在用户画布上应用（进撤销栈），toast「已改 · 撤回」；
 *   看改动期间 AI 改好了一笔 / 发消息 / AI 开始改（useLpEditor 的 previewGuard）都先退出对照再继续，不会叠在旧的预览上。
 * 会话页里没有这个上下文：卡片只给「在编辑器里打开」。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { BlockSuggestion, BlockSuggestionsDetails } from "../../../../../shared/landing-pages/block-suggestions.ts";
import { LP_ANALYSIS_NAME } from "../../../../../shared/builtin-skills.ts";
import { t } from "@/lib/i18n";
import { adoptLandingSuggestion, undoLandingRevisions } from "../../api";
import type { LpEditor } from "../useLpEditor";
import { openPreviewCanvas, type PreviewCanvas, type PreviewOpener } from "./previewCanvas";

/** 正在看哪一条的改动、看到第几处 */
export type SuggestionPreview = { stepId: string; details: BlockSuggestionsDetails; suggestion: BlockSuggestion; index: number; at: number };

export type SuggestionHost = {
  pageId: string;
  /** 草稿修订号（变了卡片重取状态：碰到的块是不是被改过） */
  rev: number;
  /** 卡片动作做完（采用 / 撤回）自增：卡片重取状态 */
  tick: number;
  /** 现在能不能动（能编辑、AI 没在改、没有冲突）；不能时 blocked 是原因 */
  blocked: string | null;
  preview: SuggestionPreview | null;
  /** 正在打开预览层的那一条 */
  opening: string | null;
  startPreview(stepId: string, details: BlockSuggestionsDetails, key: string): Promise<void>;
  stepPreview(delta: number): void;
  endPreview(): void;
  adopt(stepId: string, details: BlockSuggestionsDetails, key: string): Promise<boolean>;
  undo(rev: number): Promise<void>;
  /** 用按数据改页的技能再问一次（卡上「按现在的内容重新给建议」） */
  askAgain(text: string): void;
  /** 卡片证据行悬停：在画布上描出这一块（null 清掉） */
  highlightBlock(id: string | null): void;
};

export const SuggestionHostContext = createContext<SuggestionHost | null>(null);
export const useSuggestionHost = () => useContext(SuggestionHostContext);

type ApiErr = { status?: number; code?: string; message: string; details?: { blocks?: string[] } };

/** 能指到的那几处（删掉的没有元素可指） */
export const pointable = (s: BlockSuggestion) => s.changes.filter((c) => !!c.id);
/** 对照条压住画布的高度（预览层把改动处带到它下面） */
const barInset = () => (document.querySelector("[data-lp-preview-bar]")?.getBoundingClientRect().height ?? 0) + 12;

/**
 * 编辑器页面调用一次：返回给上下文的值。onPreviewChange：看改动开始 / 结束（AI 是抽屉时编辑器据此收起 / 放回，让出画布）。
 * opener：打开预览层的函数（测试里换成替身）。
 */
export function useSuggestionHostValue(ed: LpEditor, onPreviewChange?: (on: boolean) => void, opener: PreviewOpener = openPreviewCanvas): SuggestionHost {
  const { id: pageId, handle } = ed;
  const [preview, setPreview] = useState<SuggestionPreview | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((n) => n + 1), []);
  /** 采用那一笔在画布上应用之后的历史版本号（按修订号记）：撤回时画布没再改过就本地撤掉那一步 */
  const applied = useRef(new Map<number, number>());
  const previewChange = useRef(onPreviewChange);
  previewChange.current = onPreviewChange;
  const canvas = useRef<PreviewCanvas | null>(null);
  /** 每次开 / 关预览自增：打开预览层是异步的，期间退出了就不再挂 */
  const gen = useRef(0);
  const showing = useRef(false);

  const blocked = !ed.canEdit
    ? t("你只能查看这个落地页")
    : ed.variant
      ? t("正在看版本 B：建议是给原版的，切回原版再看改动或采用")
    : ed.aiRunning
      ? t("AI 正在改，等这一轮结束")
      : ed.draft.status === "conflict"
        ? t("内容在别处改过了，重新载入后再试")
        : !handle
          ? t("编辑器还没打开")
          : null;

  /** 退出对照：销毁预览层（用户的画布从没动过） */
  const setPreviewingRef = useRef(ed.setPreviewing);
  setPreviewingRef.current = ed.setPreviewing;
  const endPreview = useCallback(() => {
    gen.current++;
    setOpening(null);
    canvas.current?.destroy();
    canvas.current = null;
    setPreview(null);
    if (showing.current) {
      showing.current = false;
      setPreviewingRef.current(false);
      previewChange.current?.(false);
    }
  }, []);

  // 看改动期间 AI 改好了一笔 / 发消息 / AI 开始改：先退出对照（useLpEditor 在应用之前调它）
  const { setPreviewGuard } = ed;
  useEffect(() => {
    setPreviewGuard(endPreview);
    return () => setPreviewGuard(null);
  }, [setPreviewGuard, endPreview]);
  // 编辑器卸载、换页面：预览层一起拆掉
  useEffect(() => () => endPreview(), [endPreview]);

  const focusAt = useCallback((p: SuggestionPreview) => canvas.current?.focusOn(pointable(p.suggestion)[p.at]?.id ?? null, barInset()), []);

  const startPreview = useCallback(
    async (stepId: string, details: BlockSuggestionsDetails, key: string) => {
      const s = details.suggestions.find((x) => x.key === key);
      if (!s || blocked || !handle) return;
      endPreview();
      const my = ++gen.current;
      setOpening(key);
      // 进入对照：清掉用户画布上的选中与检视面板（工具条不浮在预览层上）
      handle.clearSelection();
      if (handle.inspector().open) handle.closeInspector();
      const mount = document.querySelector<HTMLElement>("[data-lp-canvas-mount]");
      const host = mount?.parentElement ?? null;
      const c = host ? await opener({ host, main: handle, pageId, ops: s.ops, changed: pointable(s).map((x) => x.id!), label: t("改后"), focusOnly: mount?.getAttribute("data-lp-focus-only") ?? null }).catch(() => null) : null;
      if (my !== gen.current) return void c?.destroy();
      setOpening(null);
      if (!c) return void toast.error(t("这条建议放不到现在的画布上：页面在建议之后改过了"));
      canvas.current = c;
      const p: SuggestionPreview = { stepId, details, suggestion: s, index: details.suggestions.indexOf(s), at: 0 };
      setPreview(p);
      showing.current = true;
      setPreviewingRef.current(true);
      previewChange.current?.(true);
      requestAnimationFrame(() => focusAt(p));
    },
    [blocked, handle, endPreview, opener, pageId, focusAt],
  );

  const stepPreview = useCallback(
    (delta: number) => {
      setPreview((p) => {
        if (!p) return p;
        const n = pointable(p.suggestion).length;
        if (n < 2) return p;
        const next = { ...p, at: (p.at + delta + n) % n };
        requestAnimationFrame(() => focusAt(next));
        return next;
      });
    },
    [focusAt],
  );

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
      endPreview();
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
    [handle, endPreview, blocked, flush, pageId, ed, undo, bump],
  );

  const askAi = ed.askAi;
  const askAgain = useCallback((text: string) => askAi(text, true, LP_ANALYSIS_NAME), [askAi]);
  const highlightBlock = useCallback((id: string | null) => (canvas.current?.handle ?? handle)?.highlight(id), [handle]);

  return useMemo(
    () => ({ pageId, rev: ed.draft.rev, tick, blocked, preview, opening, startPreview, stepPreview, endPreview, adopt, undo, askAgain, highlightBlock }),
    [pageId, ed.draft.rev, tick, blocked, preview, opening, startPreview, stepPreview, endPreview, adopt, undo, askAgain, highlightBlock],
  );
}
