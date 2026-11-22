import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Check, ChevronRight, CircleAlert, History, LayoutPanelTop, Lightbulb, MoreHorizontal, PanelRight, Redo2, Share2, Sparkles, Trash2, Undo2 } from "lucide-react";
import { del, patch } from "@/api";
import type { Bootstrap } from "../../../../shared/types";
import { canEdit as canEditRole } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { toHash, type PlanStep } from "@/app/routes";
import { usePageTitle } from "@/app/pageTitle";
import { EmptyState } from "@/components/EmptyState";
import { Drawer } from "@/components/Drawer";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AiPanel, type PanelRequest } from "@/features/modules/AiPanel";
import { ShareDialog } from "@/features/assets/ShareDialog";
import { publicLinksEnabled } from "@/features/assets/library";
import { toastTrashed } from "@/features/assets/assetUi";
import { PLAN_ACTS, type Messaging, type PlanAct } from "../../../../shared/plans/schema.ts";
import { adoptCandidate, discardCandidate, listRevisions, outdatedOf, saveToOntology, type PlanRevision, type RefineTarget } from "../api";
import { ACT_LABEL, pointerKeys, reduceCopy, setAt, type CopyAction } from "../model";
import { renameSectionPatch } from "../outlineModel";
import { usePlan } from "../usePlan";
import { usePlanAi, type AiEntry } from "../usePlanAi";
import { RefineDialog, RewriteDialog, SourceDialog } from "./AiDialogs";
import { CandidateBar } from "./CandidateBar";
import { PlanEditorContext, type PlanEditor, type TextTarget } from "./context";
import { MessagingStep } from "./MessagingStep";
import { OutlineStep } from "./OutlineStep";
import { WireframeStep } from "./WireframeStep";
import { SimPanel } from "./SimPanel";
import { ExportSection } from "./ExportMenu";
import { takeKickoff } from "../kickoff";
import { TaskFailure } from "./AiDialogs";
import { HandoffDialog, useHandoff } from "./Handoff";

/** 宽于 WIDE 时 AI 面板占右边一列，否则收进顶栏「AI」开关的抽屉（与落地页编辑器一致） */
const WIDE = 1180;
const AI_W = 360;
const actOfStep = (s: PlanStep | undefined): PlanAct => (s === "outline" ? "outline" : s === "wireframe" ? "wireframe" : "messaging");
const stepOfAct = (a: PlanAct): PlanStep | undefined => (a === "messaging" ? undefined : a);

/**
 * 企划编辑器（#/plans/<id>[/outline|wireframe]；设计 §5.3、§5.4，照 Ptengine WizardLayout）：
 *   顶栏：← 企划、名字（点了改名）、保存状态、三幕步骤条（诉求设计 / 构成 / 线框）、AI 结果、撤回、修订记录、更多（共享、移到回收站）、下一步、AI 开关（窄时）；
 *   中间：当前一幕（候选审阅条浮在顶上）；右边：这份企划的搭建会话（AiPanel，Agent 与人同屏）。
 *   离开条件：诉求设计至少 1 个画像才能往后；往后切到已过时的一步时问「保留 / 重新生成」。只读者能看不能改，没有 AI 面板。
 */
export function PlanEditorPage({ id, step, data, refresh }: { id: string; step?: PlanStep; data: Bootstrap; refresh: () => Promise<void> }) {
  const plan = usePlan(id);
  const { record } = plan;
  usePageTitle(record?.name);
  const act = actOfStep(step);
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1440);
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [record === null]); // eslint-disable-line react-hooks/exhaustive-deps
  const wide = width >= WIDE;
  /** 不够宽放常驻一列、但 ≥ PUSH 时，打开的 AI 抽屉推开正文 */
  const PUSH = 900;
  const compact = width < 1100;
  // 刚从新建页过来（第一句等着发出）：窄屏也先把 AI 抽屉打开，看得到 AI 在调研
  const [aiOpen, setAiOpen] = useState(() => takeKickoff(id));
  const pushAi = !wide && aiOpen && width >= PUSH;
  const [aiRunning, setAiRunning] = useState(false);
  const [attention, setAttention] = useState<"waiting" | "error" | null>(null);
  // AI 在等回答 / 确认、或这一轮出错：自动打开抽屉（宽屏面板本来就在）
  useEffect(() => {
    if (attention) setAiOpen(true);
  }, [attention]);
  const [request, setRequest] = useState<PanelRequest | null>(null);
  const [sideTab, setSideTab] = useState<"ai" | "sim">("ai");
  const reqSeq = useRef(0);
  const askAi = useCallback((text: string, send: boolean) => {
    setRequest({ id: ++reqSeq.current, text, send });
    setSideTab("ai");
    setAiOpen(true);
  }, []);

  const ai = usePlanAi(id, (e: AiEntry) => {
    if (e.task.op === "copies" || e.task.op === "classify") {
      void plan.reload().catch(() => {});
      if (e.task.status === "done" && e.task.result?.op === "copies") toast.success(t("新写了 {n} 条文案，放在候选区", { n: e.task.result.added.length }));
    }
  });

  const editable = !!record && canEditRole(data.workspace.role) && record.permission !== "view";
  const handoff = useHandoff(id, record, plan.run, plan.setRecord);
  const [selected, setSelected] = useState<string | null>(null);
  const [refine, setRefine] = useState<{
    target: RefineTarget;
    title: string;
    taskId: string | null;
  } | null>(null);
  const [rewrite, setRewrite] = useState<{
    target: TextTarget;
    taskId: string | null;
  } | null>(null);
  const [source, setSource] = useState<{
    target: TextTarget;
    taskId: string | null;
  } | null>(null);
  const [outdatedAsk, setOutdatedAsk] = useState<PlanAct | null>(null);
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [renaming, setRenaming] = useState(false);

  const saveText = useCallback(
    (path: string, value: string) => {
      const keys = pointerKeys(path);
      if (keys[0] !== "messaging" && keys[0] !== "outline") return Promise.resolve(false);
      // 名字（区块名、人群名）：不能空、不能和别的重（重名的在归一时会被并掉）；改区块名时线框里同名的那块一起改名（逐块对应不断）
      const nameOf = /^\/outline\/(sections|audience)\/(\d+)\/name$/.exec(path); // i18n-ignore：结构——认 JSON 指针里的名字字段；没命中就当普通文字存
      if (nameOf && nameOf[1] === "sections") {
        const cur = plan.current()?.draft;
        const check = cur ? renameSectionPatch(cur, Number(nameOf[2]), value) : null;
        // missing：这一块已经不在了（别处删了），不写也不误报重名
        if (check && "error" in check) return check.error === "empty" ? toast.warning(t("名字不能空着")) : check.error === "duplicate" ? toast.warning(t("已经有叫「{name}」的了，换一个名字", { name: value.trim() })) : undefined, Promise.resolve(false);
        return plan.edit((d) => {
          const r = renameSectionPatch(d, Number(nameOf[2]), value);
          return "error" in r ? null : r;
        });
      }
      if (nameOf) {
        const list = plan.current()?.draft.outline.audience ?? [];
        const i = Number(nameOf[2]);
        if (!value.trim()) return toast.warning(t("名字不能空着")), Promise.resolve(false);
        if (list.some((x, k) => k !== i && x.name === value.trim())) return toast.warning(t("已经有叫「{name}」的了，换一个名字", { name: value.trim() })), Promise.resolve(false);
      }
      return plan.edit((d) => (keys[0] === "messaging" ? { messaging: setAt(d.messaging, keys.slice(1), value) } : { outline: setAt(d.outline, keys.slice(1), value) }));
    },
    [plan],
  );
  const startExplain = useCallback(
    async (target: TextTarget) => {
      try {
        const e = await ai.start("explain", {
          act: target.act,
          text: target.text.slice(0, 4000),
          label: target.label,
          ...(target.scopeTitle ? { scopeTitle: target.scopeTitle } : {}),
        });
        setSource({ target, taskId: e.task.id });
      } catch (err) {
        toast.error(t("没能开始查证：{error}", { error: (err as Error).message }));
        setSource(null);
      }
    },
    [ai],
  );
  const editor: PlanEditor | null = useMemo(
    () =>
      record && {
        record,
        editable,
        ai,
        saveText,
        edit: plan.edit,
        askAi,
        undo: plan.undo,
        redo: plan.redo,
        openRefine: (target, title) => setRefine({ target, title, taskId: null }),
        openSource: (target) => {
          setSource({ target, taskId: null });
          void startExplain(target);
        },
        openRewrite: (target) => setRewrite({ target, taskId: null }),
        saveToOntology: async (b) => {
          try {
            const r = await saveToOntology(id, b);
            const added = r.inserted.length;
            const updated = r.updated.length;
            // 0 条的那一半不写
            toast.success(
              added && updated
                ? t("已存回本体「市场与受众洞察」：新增 {a} 条，更新 {b} 条", { a: added, b: updated })
                : updated
                  ? t("已存回本体「市场与受众洞察」：更新 {b} 条", { b: updated })
                  : t("已存回本体「市场与受众洞察」：新增 {a} 条", { a: added }),
              {
                description: t("别的企划和 Agent 以后都能用上这些背景"),
              },
            );
          } catch (e) {
            toast.error(t("没能存回本体：{error}", { error: (e as Error).message }));
          }
        },
        selected,
        select: setSelected,
      },
    [record, editable, ai, saveText, selected, id, startExplain, plan.edit, plan.undo, plan.redo, askAi],
  );

  // 候选逐项勾选：换了一份候选就默认全勾
  const cand = record?.candidates[act];
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useEffect(() => setPicked(new Set(cand?.items.map((i) => i.id) ?? [])), [cand?.hash]); // eslint-disable-line react-hooks/exhaustive-deps
  const onPick = (itemId: string, on: boolean) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (on) next.add(itemId);
      else next.delete(itemId);
      return next;
    });

  const adopt = (items: string[] | null) =>
    plan.run(async () => {
      if (!cand) return;
      try {
        const r = await adoptCandidate(id, act, cand.hash, items ?? undefined);
        plan.adoptServer(r.rev, r.draft);
        const rest = cand.items.length - r.adopted.length;
        toast.success(
          rest > 0
            ? t("已采用 {n} 项，其余 {m} 项没有采用", {
                n: r.adopted.length,
                m: rest,
              })
            : t("已采用 {n} 项", { n: r.adopted.length }),
          { action: { label: t("撤回"), onClick: () => void plan.undo() } },
        );
      } catch (e) {
        const err = e as { code?: string; message?: string };
        if (err.code === "candidate_stale") toast.warning(t("审阅期间内容在别处被改过，这份提案已作废，请重新生成"));
        else if (err.code === "candidate_hash_mismatch" || err.code === "candidate_missing") toast.warning(t("提案已经换过了，已载入最新的，请再看一遍"));
        else toast.error(t("没能采用：{error}", { error: err.message ?? "" }));
        await plan.reload().catch(() => {});
      }
    });
  const discard = () =>
    plan.run(async () => {
      if (!cand) return;
      try {
        await discardCandidate(id, act, cand.hash);
        await plan.reload();
        toast.success(t("已丢弃这份提案"));
      } catch (e) {
        toast.error(t("没能丢弃：{error}", { error: (e as Error).message }));
      }
    });
  const regenerate = () => {
    const prompt = cand?.prompt;
    void discard();
    askAi(
      prompt
        ? t("按现在的内容重新生成刚才那份提案（我当时说的是：「{prompt}」）", {
            prompt,
          })
        : t("按现在的内容重新生成{act}的提案", { act: ACT_LABEL[act]() }),
      true,
    );
  };

  const onCopyAction = (a: CopyAction) =>
    void plan.edit((d) => {
      const r = reduceCopy(d.messaging, a);
      return r === d.messaging ? null : { messaging: { ...d.messaging, ...r } as Messaging };
    });
  const copiesEntry = ai.entries.find((e) => e.task.op === "copies");
  const classifyEntry = ai.entries.find((e) => e.task.op === "classify");
  const copies = {
    adding: copiesEntry?.task.status === "running",
    addFailed: copiesEntry?.task.status === "failed" ? copiesEntry.task : null,
    classifyFailed: classifyEntry?.task.status === "failed" ? classifyEntry.task : null,
    classifying: classifyEntry?.task.status === "running",
    onAdd: async (direction: string) => {
      if (copiesEntry?.task.status === "failed") ai.dismiss(copiesEntry.task.id);
      try {
        await ai.start("copies", direction ? { direction } : {});
      } catch (e) {
        toast.error(t("没能开始写文案：{error}", { error: (e as Error).message }));
        throw e;
      }
    },
    onClassify: () => {
      if (classifyEntry?.task.status === "failed") ai.dismiss(classifyEntry.task.id);
      void ai.start("classify", {}).catch((e) => toast.error(t("没能开始：{error}", { error: (e as Error).message })));
    },
  };

  // 切换一幕：往后要满足离开条件；往后切到已过时的一步先问
  const goAct = async (to: PlanAct) => {
    if (!record || to === act) return;
    const forward = PLAN_ACTS.indexOf(to) > PLAN_ACTS.indexOf(act);
    if (forward && to !== "messaging") {
      const o = await outdatedOf(id).catch(() => record.outdated);
      if ((to === "outline" && o.outline) || (to === "wireframe" && o.wireframe)) return setOutdatedAsk(to);
    }
    go({
      name: "planEdit",
      id,
      ...(stepOfAct(to) ? { step: stepOfAct(to) } : {}),
    });
  };
  const reachable = (a: PlanAct) => !record || a === "messaging" || (a === "outline" ? record.leave.messaging : record.leave.messaging && record.leave.outline);
  const blockedWhy = (a: PlanAct) => (a === "outline" ? t("先采用至少 1 个用户画像") : t("构成至少要有 3 块"));
  const nextAct = PLAN_ACTS[PLAN_ACTS.indexOf(act) + 1];

  // ⌘Z 撤回、⌘⇧Z 重做（与表单编辑器一致；输入框、对话框、AI 面板里不拦）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!editable || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      if (el?.closest("[data-ai-panel], [role='dialog'], [role='alertdialog']") || document.querySelector("[role='dialog'], [role='alertdialog']")) return;
      e.preventDefault();
      void (e.shiftKey ? plan.redo() : plan.undo());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editable, plan]);

  if (plan.load.status === "error")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6">
        <EmptyState
          icon={plan.load.notFound ? Lightbulb : CircleAlert}
          title={plan.load.notFound ? t("这份企划打不开了") : t("企划没打开")}
          description={plan.load.notFound ? t("可能已经移到回收站，或者你没有查看权限。") : plan.load.message}
          action={
            plan.load.notFound ? (
              <Button variant="secondary" onClick={() => go({ name: "plans" })}>
                {t("回到企划列表")}
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => void plan.reload().catch(() => {})}>
                {t("重试")}
              </Button>
            )
          }
        />
      </div>
    );
  if (!record || !editor)
    return (
      <div className="flex min-h-0 flex-1 flex-col" aria-label={t("加载中…")}>
        <div className="h-12 border-b border-divider" />
        <div className="flex flex-col gap-3 p-8">
          <Skeleton className="h-8 w-1/3" />
          <Skeleton className="h-40" />
          <Skeleton className="h-28" />
        </div>
      </div>
    );

  // 模拟用户的问答在右栏「模拟用户」页签里，不进「AI 结果」
  const aiTray = ai.entries.filter((e) => e.task.op !== "sim" && (e.task.status === "running" || (e.task.status === "done" && !e.task.applied && (e.task.op === "refine" || e.task.op === "rewrite" || e.task.op === "explain"))));
  const openEntry = (e: AiEntry) => {
    const input = e.input as Record<string, unknown>;
    if (e.task.op === "refine")
      setRefine({
        target: input.target as RefineTarget,
        title: t("AI 修改"),
        taskId: e.task.id,
      });
    else if (e.task.op === "rewrite")
      setRewrite({
        target: {
          act: input.act as PlanAct,
          path: String(input.path),
          text: String(input.text),
          label: String(input.label ?? ""),
        },
        taskId: e.task.id,
      });
    else if (e.task.op === "explain")
      setSource({
        target: {
          act: input.act as PlanAct,
          path: "",
          text: String(input.text),
          label: String(input.label ?? ""),
        },
        taskId: e.task.id,
      });
  };
  const entryLabel = (e: AiEntry) => {
    const input = e.input as Record<string, unknown>;
    const what = String(input.label ?? (input.target as { name?: string; facet?: string } | undefined)?.name ?? (input.target as { facet?: string } | undefined)?.facet ?? "");
    const op = {
      copies: t("再写一批文案"),
      classify: t("补文案用途"),
      refine: t("AI 修改"),
      rewrite: t("AI 改写"),
      explain: t("查证来源"),
      sim: t("模拟用户"),
    }[e.task.op];
    return what ? `${op} · ${what}` : op;
  };
  const showAi = editable;
  // 右栏：AI（这份企划的搭建会话）/ 模拟用户 两个页签；切页签不卸载 AI 面板（会话、输入框里的字都留着）
  const aiPanel = showAi ? (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-plan-side>
      <div role="tablist" aria-label={t("右栏")} className="flex shrink-0 items-center gap-1 border-b border-divider px-2">
        {(["ai", "sim"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={sideTab === k}
            onClick={() => setSideTab(k)}
            className={cn(
              "relative hit-area px-2.5 py-2 text-ui outline-none transition-colors duration-fast focus-visible:shadow-focus after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full",
              sideTab === k ? "font-semibold text-ink after:bg-ink" : "text-ink-3 hover:text-ink",
            )}
            data-plan-side-tab={k}
          >
            {k === "ai" ? t("AI") : t("模拟用户")}
          </button>
        ))}
      </div>
      <div className={cn("flex min-h-0 flex-1 flex-col", sideTab !== "ai" && "hidden")}>
        <AiPanel assetId={id} assetName={record.name} module="plan" data={data} refresh={refresh} request={request} onRunStateChange={setAiRunning} onDetached={() => (setAiRunning(false), setAttention(null))} onAttention={setAttention} />
      </div>
      {sideTab === "sim" && <SimPanel act={act} ai={ai} personas={record.draft.messaging.personas.map((p) => p.name)} editable={editable} onHandOff={(text) => (setSideTab("ai"), askAi(text, false))} />}
    </div>
  ) : null;
  const refineCurrent = refine
    ? refine.target.kind === "persona"
      ? record.draft.messaging.personas.find((p) => p.name === (refine.target as { name: string }).name)
      : refine.target.kind === "card"
        ? record.draft.messaging.overview.find((f) => f.facet === (refine.target as { facet: string }).facet)
        : refine.target.kind === "axes"
          ? record.draft.messaging.axes
          : refine.target.kind === "zeitgeist"
            ? record.draft.messaging.zeitgeist
            : record.draft.outline.sections.find((s) => s.name === (refine.target as { name: string }).name)
    : null;
  const saveLabel = plan.save === "saving" ? t("正在保存…") : plan.save === "failed" ? t("没存上") : t("已自动保存");

  return (
    <PlanEditorContext.Provider value={editor}>
      <div ref={root} data-plan-editor={id} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <header data-slot="page-bar" aria-label={t("企划编辑器")} className="flex h-12 shrink-0 items-center gap-2 border-b border-divider bg-surface px-3">
          <Button variant="ghost" size={compact ? "icon-sm" : "sm"} aria-label={t("返回企划列表")} onClick={() => go({ name: "plans" })}>
            <ArrowLeft />
            {!compact && t("kind::企划")}
          </Button>
          {renaming ? (
            <RenameInput
              name={record.name}
              onDone={async (name) => {
                setRenaming(false);
                if (!name || name === record.name) return;
                try {
                  await patch(`/assets/${encodeURIComponent(id)}`, { name });
                  await plan.reload();
                } catch (e) {
                  toast.error(t("没能改名：{error}", { error: (e as Error).message }));
                }
              }}
            />
          ) : (
            <h1 className="m-0 max-w-[220px] min-w-0 shrink truncate text-ui font-medium text-ink" title={record.name}>
              {editable ? (
                <button type="button" className="relative hit-area flex max-w-full rounded-xs outline-none hover:bg-hover focus-visible:shadow-focus" onClick={() => setRenaming(true)} aria-label={t("改名：{name}", { name: record.name })}>
                  <span className="truncate">{record.name}</span>
                </button>
              ) : (
                record.name
              )}
            </h1>
          )}
          {editable && (
            <span role="status" className={cn("flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-micro", plan.save === "failed" ? "bg-warn-bg text-warn-fg" : "bg-surface-2 text-ink-3")} data-plan-save={plan.save}>
              {plan.save === "saving" && <Spinner className="size-3" />}
              {compact && plan.save !== "saving" && plan.save !== "failed" ? <Check className="size-3" aria-label={saveLabel} /> : saveLabel}
            </span>
          )}
          <div className="min-w-0 flex-1" />
          <nav aria-label={t("企划的三步")} className="flex shrink-0 items-center gap-1" data-plan-steps>
            {PLAN_ACTS.map((a, i) => {
              const on = a === act;
              const ok = reachable(a);
              return (
                <span key={a} className="flex items-center gap-1">
                  {i > 0 && <ChevronRight aria-hidden className="size-3.5 text-ink-4" />}
                  <button
                    type="button"
                    aria-current={on ? "step" : undefined}
                    aria-label={
                      ok
                        ? t("第 {n} 步：{act}", {
                            n: i + 1,
                            act: ACT_LABEL[a](),
                          })
                        : t("第 {n} 步：{act}（{why}）", {
                            n: i + 1,
                            act: ACT_LABEL[a](),
                            why: blockedWhy(a),
                          })
                    }
                    disabled={!ok}
                    title={!ok ? blockedWhy(a) : ACT_LABEL[a]()}
                    onClick={() => void goAct(a)}
                    data-plan-step={a}
                    className={cn(
                      "relative hit-area flex items-center gap-1.5 rounded-full px-2.5 py-1 text-caption outline-none transition-colors duration-fast focus-visible:shadow-focus disabled:cursor-not-allowed disabled:text-ink-4",
                      on ? "bg-ink text-ink-inverse" : "text-ink-2 hover:bg-hover",
                    )}
                  >
                    <span className={cn("flex size-4 items-center justify-center rounded-full text-micro tabular-nums", on ? "bg-surface text-ink" : "bg-surface-2")}>{i + 1}</span>
                    {!compact || on ? ACT_LABEL[a]() : null}
                    {a !== "messaging" && record.outdated[a as "outline" | "wireframe"] && <span className="size-1.5 rounded-full bg-warn-fg" aria-label={t("已过时")} />}
                  </button>
                </span>
              );
            })}
          </nav>
          <div className="min-w-0 flex-1" />
          {aiTray.length > 0 && (
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="secondary" size="sm" data-plan-ai-tray>
                  {aiTray.some((e) => e.task.status === "running") ? <Spinner className="size-3.5" /> : <Sparkles />}
                  {!compact && t("AI 结果")}
                  <span className="tabular-nums">{aiTray.length}</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80 p-1">
                <ul className="m-0 flex list-none flex-col p-0">
                  {aiTray.map((e) => (
                    <li key={e.task.id}>
                      <button
                        type="button"
                        disabled={e.task.op === "copies" || e.task.op === "classify"}
                        onClick={() => openEntry(e)}
                        className="relative hit-area flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui outline-none hover:bg-hover focus-visible:shadow-focus disabled:cursor-default disabled:hover:bg-transparent"
                      >
                        {e.task.status === "running" ? <Spinner className="size-3.5" /> : <Check className="size-3.5 text-ok-fg" />}
                        <span className="min-w-0 flex-1 truncate">{entryLabel(e)}</span>
                        <span className="shrink-0 text-micro text-ink-3">{e.task.status === "running" ? t("进行中") : t("看结果")}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </PopoverContent>
            </Popover>
          )}
          {editable && (
            <>
              <Button variant="ghost" size="icon-sm" aria-label={t("撤回最近一笔（⌘Z）")} title={t("撤回最近一笔（⌘Z）")} onClick={() => void plan.undo()} data-plan-undo>
                <Undo2 />
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label={t("重做（⇧⌘Z）")} title={t("重做（⇧⌘Z）")} onClick={() => void plan.redo()} data-plan-redo>
                <Redo2 />
              </Button>
            </>
          )}
          <Button variant="ghost" size="icon-sm" aria-label={t("修订记录")} title={t("修订记录")} onClick={() => setRevisionsOpen(true)} data-plan-revisions>
            <History />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t("更多")}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onSelect={() => setSharing(true)}>
                <Share2 />
                {t("共享…")}
              </DropdownMenuItem>
              {editable && nextAct && (
                <DropdownMenuItem disabled={!record.leave.outline || !!handoff.busy || aiRunning} onSelect={handoff.open} data-plan-handoff-menu>
                  <LayoutPanelTop />
                  {t("做成页面…")}
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <ExportSection />
              {editable && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={async () => {
                      try {
                        await del(`/assets/${encodeURIComponent(id)}`);
                        toastTrashed({ id, name: record.name });
                        go({ name: "plans" });
                      } catch (e) {
                        toast.error(
                          t("没能移到回收站：{error}", {
                            error: (e as Error).message,
                          }),
                        );
                      }
                    }}
                  >
                    <Trash2 />
                    {t("移到回收站")}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          {nextAct && (
            <Button size="sm" disabled={!reachable(nextAct)} title={!reachable(nextAct) ? blockedWhy(nextAct) : undefined} onClick={() => void goAct(nextAct)} data-plan-next>
              {compact ? t("下一步") : t("下一步：{act}", { act: ACT_LABEL[nextAct]() })}
            </Button>
          )}
          {/* 最后一幕的主操作：做成页面（服务端整页交接，做好直接进落地页编辑器） */}
          {!nextAct && editable && (
            <Button size="sm" disabled={!record.leave.outline || !!handoff.busy || aiRunning} title={!record.leave.outline ? t("构成还不到 3 块：先把构成写好、采用，再做成页面") : aiRunning ? t("AI 正在写，写完再做成页面") : undefined} onClick={handoff.open} data-plan-handoff>
              {handoff.busy ? <Spinner className="size-3.5" /> : <LayoutPanelTop />}
              {handoff.busy ? t("正在做成页面…") : record.handoffPages.length ? t("做成页面…") : t("做成页面")}
            </Button>
          )}
          {showAi && !wide && (
            <Button variant={aiOpen ? "primary" : "secondary"} size="sm" aria-pressed={aiOpen} onClick={() => setAiOpen((v) => !v)} data-plan-ai-toggle>
              <PanelRight />
              {t("AI")}
            </Button>
          )}
        </header>
        {!editable && (
          <p role="status" className="m-0 border-b border-divider bg-surface-2 px-4 py-1.5 text-caption text-ink-2">
            {t("你只能查看这份企划。要改的话，请它的所有者给你编辑权限。")}
          </p>
        )}
        <div className="relative flex min-h-0 flex-1">
          {/* relative：正文里绝对定位的东西（看板的读屏播报 sr-only 等）以滚动容器为包含块；
              否则它们按静态位置落在很下面、包含块是外层不滚的编辑器，整个文档被撑出滚动条，顶栏和 AI 列一起滚走 */}
          <main className="relative min-h-0 min-w-0 flex-1 overflow-y-auto bg-canvas" data-plan-main>
            {/* 底部留白：最后一块能滚出左下角提示条的区域 */}
            <div className="mx-auto flex max-w-[1040px] flex-col gap-6 px-4 pt-6 pb-24 md:px-8">
              <header className="flex flex-col gap-1">
                <h2 className="m-0 text-title text-ink">{ACT_LABEL[act]()}</h2>
                <p className="m-0 max-w-[72ch] text-caption text-ink-3">
                  {act === "messaging" && !editable
                    ? t("从用户画像出发，整理商品、竞品、流量渠道和转化目标，再定页面要回应的诉求与选择我们的理由。构成和线框都以它为依据。")
                    : act === "messaging"
                      ? t("从用户画像出发，整理商品、竞品、流量渠道和转化目标，再定页面要回应的诉求与选择我们的理由。构成和线框都以它为依据。点一段文字可以改，或在右边让 AI 改。")
                      : act === "outline"
                        ? t("页面结构：放哪些区块、按什么顺序、每块写什么。")
                        : t("把构成画成低保真的页面骨架，文案是能直接用的完稿。")}
                </p>
              </header>
              {showAi && !wide && !aiOpen && (aiRunning || attention) && (
                <div role="status" className="flex flex-wrap items-center gap-2 rounded-md bg-surface px-3 py-2 text-caption text-ink-2 shadow-pop" data-plan-ai-status>
                  {attention === "error" ? <CircleAlert aria-hidden className="size-3.5 text-err-fg" /> : attention === "waiting" ? <Sparkles aria-hidden className="size-3.5 text-accent-ink" /> : <Spinner className="size-3.5" />}
                  <span className="min-w-0 flex-1">{attention === "error" ? t("AI 这一轮出错了") : attention === "waiting" ? t("AI 在等你回答或确认") : t("AI 正在写…")}</span>
                  <Button size="sm" variant="secondary" onClick={() => setAiOpen(true)} data-plan-open-ai>
                    <PanelRight />
                    {t("打开 AI 面板")}
                  </Button>
                </div>
              )}
              {cand && <CandidateBar cand={cand} picked={picked} onPick={onPick} editable={editable} onAdopt={adopt} onDiscard={discard} onRegenerate={regenerate} />}
              {act === "messaging" ? (
                <MessagingStep picked={picked} onPick={onPick} aiRunning={aiRunning} onAskAi={askAi} copies={copies} onCopyAction={onCopyAction} />
              ) : act === "outline" ? (
                <OutlineStep aiRunning={aiRunning} picked={picked} onPick={onPick} />
              ) : (
                <WireframeStep aiRunning={aiRunning} picked={picked} onPick={onPick} />
              )}
            </div>
          </main>
          {aiPanel &&
            (wide ? (
              // 提示避开整列 AI 面板（输入框在它底部；src/components/ui/sonner.tsx 把 data-sticky-actions 当不能挡的区域）
              <div className="flex min-h-0 shrink-0 border-l border-divider" style={{ width: AI_W }} data-sticky-actions>
                {aiPanel}
              </div>
            ) : (
              // 编辑器 ≥900 宽时打开的抽屉推开正文（作为一列，不盖住审阅条与线框工具条）；更窄才叠在正文上
              <div
                className={cn(pushAi ? "flex min-h-0 shrink-0 border-l border-divider bg-surface" : "absolute inset-y-0 right-0 z-40 flex w-[min(360px,100%)] border-l border-divider bg-surface shadow-pop", !aiOpen && "hidden")}
                style={pushAi ? { width: AI_W } : undefined}
                data-plan-ai-drawer={pushAi ? "pushed" : "overlay"}
                data-sticky-actions
              >
                {aiPanel}
              </div>
            ))}
        </div>
      </div>
      <HandoffDialog
        record={record}
        h={handoff}
        onDrawWireframe={() => {
          if (act !== "wireframe") go({ name: "planEdit", id, step: "wireframe" });
          askAi(t("把线框里还没画的块补画完"), false);
        }}
        onReview={() => act !== "wireframe" && go({ name: "planEdit", id, step: "wireframe" })}
      />
      {refine && (
        <RefineDialog
          open
          planId={id}
          onClose={() => setRefine(null)}
          title={refine.title}
          target={refine.target}
          current={refineCurrent}
          entry={refine.taskId ? (ai.entries.find((e) => e.task.id === refine.taskId) ?? null) : null}
          onStart={async (input) => {
            const e = await ai.start("refine", input);
            setRefine((r) => (r ? { ...r, taskId: e.task.id } : r));
          }}
          onApplied={(taskId, rev, draft) => {
            ai.markApplied(taskId);
            plan.adoptServer(rev, draft as never);
            toast.success(t("已应用 AI 修改"), {
              action: { label: t("撤回"), onClick: () => void plan.undo() },
            });
          }}
        />
      )}
      {rewrite && (
        <RewriteDialog
          open
          planId={id}
          onClose={() => setRewrite(null)}
          target={rewrite.target}
          entry={rewrite.taskId ? (ai.entries.find((e) => e.task.id === rewrite.taskId) ?? null) : null}
          onStart={async (input) => {
            const e = await ai.start("rewrite", input);
            setRewrite((r) => (r ? { ...r, taskId: e.task.id } : r));
          }}
          onApplied={(taskId, rev, draft) => {
            ai.markApplied(taskId);
            plan.adoptServer(rev, draft as never);
            toast.success(t("已换成改写后的文字"), {
              action: { label: t("撤回"), onClick: () => void plan.undo() },
            });
          }}
        />
      )}
      {source && (
        <SourceDialog
          open
          onClose={() => {
            // 看过的查证结果不再留在「AI 结果」里（没看完就关的、还在查的照样留着）
            const e = source.taskId ? ai.entries.find((x) => x.task.id === source.taskId) : null;
            if (e && e.task.status !== "running") ai.dismiss(e.task.id);
            setSource(null);
          }}
          target={source.target}
          entry={source.taskId ? (ai.entries.find((e) => e.task.id === source.taskId) ?? null) : null}
          notes={record.draft.intake.notes}
          editable={editable}
          onStart={() => startExplain(source.target)}
          onSaveNotes={(notes) => plan.edit((d) => ({ intake: { ...d.intake, notes } }))}
          onRegenerate={() => askAi(t("按现在的资料与补充说明，重新写「{label}」这一段（交提案给我对照）", { label: source.target.label }), false)}
          onOpenMaterial={(m) => {
            const ref = record.draft.intake.refs.find((r) => r.id === m.id);
            const route =
              m.kind === "asset"
                ? { name: "asset" as const, assetId: m.id }
                : {
                    name: "ontologyCore" as const,
                    tab: "objects" as const,
                    ...(ref?.type ? { type: ref.type } : {}),
                    oid: m.id,
                  };
            window.open(toHash(route as never), "_blank", "noopener");
          }}
        />
      )}
      <Dialog open={!!outdatedAsk} onOpenChange={(v) => !v && setOutdatedAsk(null)}>
        <DialogContent size="sm" data-plan-outdated>
          <DialogHeader>
            <DialogTitle>{t("前一步改过了")}</DialogTitle>
            <DialogDescription>{t("「{act}」是按改之前的内容写的。可以先保留现在的，也可以让 AI 按新的内容重新生成（生成后逐项对照再采用）。", { act: outdatedAsk ? ACT_LABEL[outdatedAsk]() : "" })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="secondary"
              onClick={() => {
                const to = outdatedAsk!;
                setOutdatedAsk(null);
                go({
                  name: "planEdit",
                  id,
                  ...(stepOfAct(to) ? { step: stepOfAct(to) } : {}),
                });
              }}
              data-outdated-keep
            >
              {t("保留，直接进入")}
            </Button>
            {editable && (
              <Button
                onClick={() => {
                  const to = outdatedAsk!;
                  setOutdatedAsk(null);
                  go({
                    name: "planEdit",
                    id,
                    ...(stepOfAct(to) ? { step: stepOfAct(to) } : {}),
                  });
                  askAi(t("前一步改过了，按现在的内容重新生成{act}（交提案给我逐项对照）", { act: ACT_LABEL[to]() }), true);
                }}
                data-outdated-regenerate
              >
                {t("重新生成")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <RevisionsDrawer open={revisionsOpen} onClose={() => setRevisionsOpen(false)} planId={id} rev={record.draftRev} editable={editable} onRestore={plan.restore} />
      {sharing && <ShareDialog assetId={id} name={record.name} kind="plan" publicLinksEnabled={publicLinksEnabled(data.settings)} isWorkspaceOwner={data.workspace.role === "owner"} onClose={() => setSharing(false)} />}
    </PlanEditorContext.Provider>
  );
}

function RenameInput({ name, onDone }: { name: string; onDone: (name: string) => void }) {
  const [v, setV] = useState(name);
  return (
    <Input
      autoFocus
      value={v}
      maxLength={200}
      aria-label={t("企划名称")}
      className="h-7 w-56"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onDone(v.trim())}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) onDone(v.trim());
        if (e.key === "Escape") onDone(name);
      }}
    />
  );
}

/** 修订记录：AI 采用与人改的每一笔（新的在前）；「回到这一笔之前」= 再写一笔，还能再撤回（设计 §5.4-5，没有「存为版本」） */
function RevisionsDrawer({ open, onClose, planId, rev, editable, onRestore }: { open: boolean; onClose: () => void; planId: string; rev: number; editable: boolean; onRestore: (rev: number, label: string) => Promise<boolean> }) {
  const [list, setList] = useState<PlanRevision[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    if (!open) return;
    setError("");
    listRevisions(planId).then(setList, (e) => setError((e as Error).message));
  }, [open, planId, rev]);
  return (
    <Drawer open={open} onClose={onClose} title={t("修订记录")} description={t("AI 采用的与你改的每一笔都在这里，最多保留 50 笔。")} width={420}>
      {error ? (
        <p role="alert" className="m-0 text-caption text-err-fg">
          {t("没取到：{error}", { error })}
        </p>
      ) : !list ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : list.length === 0 ? (
        <p className="m-0 text-caption text-ink-3">{t("还没有改动。")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0" data-plan-revision-list>
          {list.map((r) => (
            <li key={r.rev} className="flex items-start gap-2 rounded-md px-2 py-2 hover:bg-hover">
              <span className={cn("mt-0.5 shrink-0 rounded-full px-1.5 text-micro", r.source === "ai" ? "bg-accent-soft text-accent-ink" : "bg-surface-2 text-ink-3")}>{r.source === "ai" ? "AI" : t("plan-rev::人")}</span>
              <div className="min-w-0 flex-1">
                <p className="m-0 text-ui break-words text-ink">{r.label}</p>
                <p className="m-0 text-micro text-ink-3 tabular-nums">{formatListTime(r.createdAt)}</p>
              </div>
              {editable && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy(r.rev);
                    await onRestore(r.rev, r.label);
                    setBusy(null);
                  }}
                >
                  {busy === r.rev && <Spinner className="size-3.5" />}
                  {t("回到这一笔之前")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}
