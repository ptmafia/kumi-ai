import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ClipboardList, Lock, Sparkles, TriangleAlert } from "lucide-react";
import { createNote, createWelcome, type QuestionType } from "../../../../shared/forms/form.ts";
import type { Bootstrap } from "../../../../shared/types";
import type { FormTab } from "@/app/routes";
import { go, replaceRoute } from "@/app/useRoute";
import { canRun } from "@/app/permissions";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AiPanel } from "@/features/modules/AiPanel";
import { addQuestion, insertPoint, questionTree } from "../model";
import { addEnding, addStep, findItem, insertItem, updateForm } from "./ops";
import { EditorTopBar } from "./EditorTopBar";
import { FormPreview, type PreviewTarget } from "./FormPreview";
import { LanguagesPanel } from "./LanguagesPanel";
import { LogicPanel } from "./LogicPanel";
import { QuestionProps } from "./QuestionProps";
import { QuestionTree } from "./QuestionTree";
import { ThemePanel } from "./ThemePanel";
import { useFormEditor, type Selection } from "./useFormEditor";
import { VersionsDialog } from "./VersionsDialog";
import { ExportDialog } from "./ExportDialog";
import { LogicMapContext, type LogicMapState, type MapSelection } from "../logicmap/selection";
import { MapSidePanel } from "../logicmap/SidePanel";
import { getForm } from "../api";
import { PublishPage } from "../publish/PublishPage";

/** 分析页按需加载（图表、报告只在打开分析时才下载） */
const AnalyticsPage = lazy(() => import("../analytics/AnalyticsPage").then((m) => ({ default: m.AnalyticsPage })));

/** 逻辑图按需加载：@xyflow/react 只在打开逻辑图时才下载 */
const LogicMapCanvas = lazy(() => import("../logicmap/LogicMapCanvas"));

/** 编辑器宽度的两个分界：窄于 WIDE 时 AI 面板改成盖在预览上的抽屉；窄于 COMPACT 时顶栏按钮只留图标 */
const WIDE = 1180;
const COMPACT = 1100;

/** 按选中项决定预览跳到哪：题目描边，说明 / 步骤跳到那一步，结束页、开始页直接显示 */
function previewTarget(form: NonNullable<ReturnType<typeof useFormEditor>["value"]>, sel: Selection): PreviewTarget {
  if (!sel) return null;
  if (sel.kind === "question") return { kind: "question", id: sel.id };
  if (sel.kind === "form") return { kind: "question", id: "__form" };
  if (sel.kind === "note") {
    const step = form.steps.find((s) => s.items.some((i) => i.id === sel.id));
    return step ? { kind: "goto", id: step.id } : null;
  }
  if (sel.kind === "welcome") return { kind: "goto", id: "__welcome" };
  return { kind: "goto", id: sel.id };
}

/**
 * 表单编辑器（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.4、§7，静态稿 03）：
 * 左：编辑（题目树 + 选中项属性）/ 逻辑 / 外观 / 语言；中：填写端真实渲染的预览（点题目即选中）；右：这份表单的 AI 会话。
 * 草稿自动保存、⌘Z 撤销（含 AI 应用的那一步）；AI 一轮进行中编辑器只读（面板里能停止）；别处改过（409）提示重新载入。
 */
export function FormEditorPage({ id, tab = "edit", section, data, refresh }: { id: string; tab?: FormTab; section?: string; data: Bootstrap; refresh: () => Promise<void> }) {
  const editor = useFormEditor(id, data.workspace.role);
  const form = editor.value;
  const [selection, setSelection] = useState<Selection>(null);
  const [logicStep, setLogicStep] = useState<string | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [mapSelection, setMapSelection] = useState<MapSelection>({ kind: "none" });
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1440);
  const [aiOpen, setAiOpen] = useState(false);

  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [form === null, tab === "publish" || tab === "analytics"]); // eslint-disable-line react-hooks/exhaustive-deps
  const wide = width >= WIDE;
  const compact = width < COMPACT;

  // 打开时选中第一道题
  useEffect(() => {
    if (!form || selection) return;
    const first = form.steps.flatMap((s) => s.items)[0];
    if (first) setSelection({ kind: first.kind, id: first.id });
  }, [form, selection]);
  // 选中的东西被删了（撤销、AI 改了）：清掉
  const selValid = !selection || !form || selection.kind === "welcome" || selection.kind === "form" || (selection.kind === "step" ? form.steps.some((s) => s.id === selection.id) : selection.kind === "ending" ? form.endings.some((e) => e.id === selection.id) : !!findItem(form, selection.id));
  useEffect(() => {
    if (!selValid) setSelection(null);
  }, [selValid]);

  const target = useMemo(() => (form ? previewTarget(form, selection) : null), [selection?.kind, selection?.id, form === null]); // eslint-disable-line react-hooks/exhaustive-deps
  const tree = useMemo(() => (form ? questionTree(form, editor.locale) : null), [form, editor.locale]);
  // 进出发布 / 分析页记进浏览器历史（返回键回到原处）；编辑器里几个页签之间切换只替换地址
  const setTab = useCallback(
    (next: FormTab) => {
      const to = { name: "formEdit" as const, id, ...(next === "edit" ? {} : { tab: next }) };
      const away = (x: FormTab) => x === "publish" || x === "analytics";
      if (away(next) !== away(tab)) go(to);
      else replaceRoute(to);
    },
    [id, tab],
  );

  // ⌘Z / ⇧⌘Z：编辑器自己的撤销栈（AI 面板输入框里照常是输入框自己的撤销）
  const { undo, redo } = editor;
  const away = tab === "publish" || tab === "analytics";
  const { setRecord } = editor;
  const reloadRecord = useCallback(async () => setRecord(await getForm(id)), [id, setRecord]);
  useEffect(() => {
    if (away) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("[data-composer-root], [role='dialog']")) return;
      const done = e.shiftKey ? redo() : undo();
      if (done) e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [undo, redo, away]);

  if (editor.loadError)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6">
        <EmptyState
          icon={ClipboardList}
          title={editor.loadError.status === 404 || editor.loadError.status === 403 ? t("找不到这份表单") : t("表单没打开")}
          description={editor.loadError.status === 404 || editor.loadError.status === 403 ? t("它可能已被删除，或者没有分享给你。") : editor.loadError.message}
          action={<Button onClick={() => go({ name: "forms" })}>{t("返回表单列表")}</Button>}
        />
      </div>
    );
  if (!form || !tree || !editor.record)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner label={t("正在加载…")} />
      </div>
    );

  const record = editor.record;
  if (away) {
    return (
      <div ref={root} data-form-editor={id} className="relative flex min-h-0 flex-1 flex-col">
        <EditorTopBar
          name={record.name}
          tab={tab}
          onTab={setTab}
          status={editor.draft.status}
          saveError={editor.draft.error}
          showSave={false}
          locales={form.locales}
          locale={editor.locale}
          onLocale={(l) => editor.setEditLocale(l)}
          canUndo={false}
          canRedo={false}
          onUndo={() => {}}
          onRedo={() => {}}
          onVersions={() => setVersionsOpen(true)}
          onExport={() => setExportOpen(true)}
          onBack={() => go({ name: "forms" })}
          compact={compact}
          canPublish={editor.canEdit}
        />
        {tab === "publish" ? (
          <PublishPage
            record={record}
            def={form}
            canEdit={editor.canEdit}
            section={section}
            flush={editor.draft.flush}
            refresh={reloadRecord}
            onRecord={editor.setRecord}
            onDraftReplaced={editor.reload}
          />
        ) : (
          <Suspense
            fallback={
              <div className="flex min-h-0 flex-1 items-center justify-center">
                <Spinner label={t("正在加载…")} />
              </div>
            }
          >
            <AnalyticsPage record={record} def={form} canEdit={editor.canEdit} canRun={canRun(data.workspace.role)} tab={section} />
          </Suspense>
        )}
      </div>
    );
  }
  const preview = tab === "preview";
  const pane = tab === "logic" || tab === "theme" || tab === "languages" ? tab : "edit";
  const showMap = mapOpen && pane === "logic" && !preview;
  const mapState: LogicMapState = {
    selection: mapSelection,
    select: setMapSelection,
    close: () => setMapOpen(false),
    openInEditor: (to) => {
      setMapOpen(false);
      setTab("edit");
      if (to.questionId) setSelection({ kind: "question", id: to.questionId });
      else if (to.stepId) setSelection({ kind: "step", id: to.stepId });
      else if (to.endingId) setSelection({ kind: "ending", id: to.endingId });
    },
  };
  const select = (s: Selection) => setSelection(s);
  const canAdd = !editor.readOnly && !editor.translating;
  const at = () => insertPoint(form, selection);
  const add = (type: QuestionType) => {
    let made: string | null = null;
    editor.update((f) => {
      const r = addQuestion(f, type, at());
      made = r.id;
      return r.form;
    });
    if (made) select({ kind: "question", id: made });
  };
  const showAi = editor.canEdit && !preview;
  const aiPanel = showAi ? (
    <AiPanel
      assetId={id}
      assetName={record.name}
      module="form"
      data={data}
      refresh={refresh}
      onBeforeSend={editor.beforeSend}
      onEdited={editor.onEdited}
      onRunStateChange={editor.setAiRunning}
      onSendFailed={editor.sendFailed}
    />
  ) : null;

  return (
    <div ref={root} data-form-editor={id} className="relative flex min-h-0 flex-1 flex-col">
      <EditorTopBar
        name={record.name}
        tab={tab}
        onTab={setTab}
        status={editor.draft.status}
        saveError={editor.draft.error}
        showSave={editor.canEdit}
        locales={form.locales}
        locale={editor.locale}
        onLocale={(l) => editor.setEditLocale(l)}
        canUndo={editor.canUndo && !editor.readOnly}
        canRedo={editor.canRedo && !editor.readOnly}
        onUndo={() => void editor.undo()}
        onRedo={() => void editor.redo()}
        onVersions={() => setVersionsOpen(true)}
        onExport={() => setExportOpen(true)}
        onBack={() => go({ name: "forms" })}
        compact={compact}
        canPublish={editor.canEdit}
        aiToggle={showAi && !wide ? { open: aiOpen, onToggle: () => setAiOpen((v) => !v) } : undefined}
      />
      <Banner editor={editor} />
      <div className="relative flex min-h-0 flex-1">
        {!preview && (
          <div className={cn("flex min-h-0 shrink-0 flex-col border-r border-divider bg-surface", compact ? "w-[260px]" : "w-[288px]")} data-editor-left={pane}>
            {pane === "edit" ? (
              <>
                <div className="flex h-10 shrink-0 items-center gap-2 border-b border-divider px-3">
                  <span className="text-ui font-medium text-ink">{t("题目")}</span>
                  <span className="ml-auto text-micro text-ink-3 tabular-nums">{t("{q} 题 · {s} 步", { q: tree.questionCount, s: tree.steps.length })}</span>
                </div>
                <div className="min-h-0 flex-[1_1_45%] overflow-y-auto px-2 py-2">
                  <QuestionTree
                    tree={tree}
                    selected={selection}
                    onSelect={select}
                    onAddQuestion={add}
                    onAddNote={() => {
                      const n = createNote();
                      const p = at();
                      editor.update((f) => insertItem(f, p.stepIndex, p.afterId, n));
                      select({ kind: "note", id: n.id });
                    }}
                    onAddStep={() => {
                      let made: string | null = null;
                      editor.update((f) => {
                        const r = addStep(f, at().stepIndex);
                        made = r.id;
                        return r.form;
                      });
                      if (made) select({ kind: "step", id: made });
                    }}
                    onAddEnding={() => {
                      let made: string | null = null;
                      editor.update((f) => {
                        const r = addEnding(f);
                        made = r.id;
                        return r.form;
                      });
                      if (made) select({ kind: "ending", id: made });
                    }}
                    onAddWelcome={
                      form.welcome?.enabled
                        ? undefined
                        : () => {
                            editor.update((f) => updateForm(f, (d) => void (d.welcome = { ...(d.welcome ?? createWelcome()), enabled: true })));
                            select({ kind: "welcome", id: "welcome" });
                          }
                    }
                    canAdd={canAdd}
                  />
                </div>
                <div className="min-h-0 flex-[1_1_55%] overflow-y-auto border-t border-divider px-3 py-3" data-editor-props>
                  <QuestionProps editor={editor} selection={selection} onSelect={select} />
                </div>
              </>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
                {pane === "logic" &&
                  (showMap ? (
                    <LogicMapContext.Provider value={mapState}>
                      <MapSidePanel editor={editor} fallbackStepId={logicStep} />
                    </LogicMapContext.Provider>
                  ) : (
                    <LogicPanel
                      editor={editor}
                      stepId={logicStep ?? (selection?.kind === "step" ? selection.id : selection ? (form.steps.find((s) => s.items.some((i) => i.id === selection.id))?.id ?? null) : null)}
                      onStepChange={setLogicStep}
                      onOpenMap={() => {
                        setMapSelection({ kind: "none" });
                        setMapOpen(true);
                      }}
                    />
                  ))}
                {pane === "theme" && <ThemePanel editor={editor} />}
                {pane === "languages" && <LanguagesPanel editor={editor} formId={id} />}
              </div>
            )}
          </div>
        )}
        {showMap && (
          <LogicMapContext.Provider value={mapState}>
            <Suspense
              fallback={
                <div className="flex min-w-0 flex-1 items-center justify-center">
                  <Spinner label={t("正在打开逻辑图…")} />
                </div>
              }
            >
              <LogicMapCanvas editor={editor} formId={id} />
            </Suspense>
          </LogicMapContext.Provider>
        )}
        {/* 逻辑图盖住预览时预览照样挂着（不重新加载），只是不显示 */}
        <div className={cn("flex min-h-0 min-w-0 flex-1", showMap && "hidden")}>
        <FormPreview formId={id} savedRev={editor.draft.status === "saved" ? editor.draft.rev : null} def={form} locale={editor.locale} target={target} onSelect={(qid) => select(qid === "__form" ? { kind: "form", id: "form" } : { kind: "question", id: qid })} onKey={(k) => void (k === "undo" ? editor.undo() : editor.redo())} />
        </div>
        {aiPanel &&
          (wide ? (
            // 逻辑图打开时让出宽度给图（AI 面板不卸载：会话、输入、运行状态都留着）
            <div className={cn("flex min-h-0 w-[380px] shrink-0 border-l border-divider", showMap && "hidden")}>{aiPanel}</div>
          ) : (
            // 窄时盖在预览上（不卸载：会话、输入、运行状态都留着），顶栏「AI」开关
            <div className={cn("absolute inset-y-0 right-0 z-20 flex w-[min(380px,100%)] border-l border-divider shadow-pop", !aiOpen && "hidden")} data-editor-ai-drawer>
              {aiPanel}
            </div>
          ))}
      </div>
      <VersionsDialog formId={id} open={versionsOpen} onOpenChange={setVersionsOpen} />
      <ExportDialog formId={id} name={record.name} open={exportOpen} onOpenChange={setExportOpen} />
    </div>
  );
}

/** 只读的原因：别处改过（给「重新载入」）、AI 正在改、没有编辑权限 */
function Banner({ editor }: { editor: ReturnType<typeof useFormEditor> }) {
  if (editor.draft.status === "conflict")
    return (
      <div role="alert" data-editor-banner="conflict" className="flex shrink-0 items-center gap-2 border-b border-warn-border bg-warn-surface px-4 py-2 text-caption text-warn-fg">
        <TriangleAlert aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{t("这份表单在别处改过了（另一个窗口或别人）。重新载入后接着改；这里没存的改动会丢掉。")}</span>
        <Button size="sm" variant="secondary" onClick={() => void editor.reload()}>
          {t("重新载入")}
        </Button>
      </div>
    );
  if (editor.aiRunning)
    return (
      <div role="status" data-editor-banner="ai" className="flex shrink-0 items-center gap-2 border-b border-divider bg-surface-2 px-4 py-2 text-caption text-ink-2">
        <Sparkles aria-hidden className="size-4 shrink-0 text-accent-ink" />
        <span className="min-w-0 flex-1">{t("AI 正在改这份表单，改完之前只能看。要停下在右边点停止。")}</span>
      </div>
    );
  if (!editor.canEdit)
    return (
      <div role="status" data-editor-banner="readonly" className="flex shrink-0 items-center gap-2 border-b border-divider bg-surface-2 px-4 py-2 text-caption text-ink-2">
        <Lock aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{t("你只能查看这份表单；要改请找它的所有者或工作空间所有者。")}</span>
      </div>
    );
  return null;
}
