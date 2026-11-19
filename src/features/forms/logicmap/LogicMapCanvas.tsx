/**
 * 逻辑图（照 survey-form 1.10 的 Logic map，参考 Typeform）：把跳转规则、「否则去」和显示条件画成一张可拖拽连线的图。
 * 从「逻辑」页顶部的「打开逻辑图」打开，盖住中间的预览；左栏随选中的东西变（SidePanel）。
 * 拖一条线 = 加一条规则 / 条件，选中一条线按 Delete = 删掉，拖线的箭头端到别的节点 = 改目标。
 * 图上的东西全部来自草稿（step.logic / step.fallback / question.showIf），改动走编辑器的 update（撤销栈、自动保存）；
 * 只有节点位置存在本机浏览器（layout.ts）。按需加载（@xyflow/react 只进这一块）。
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type FinalConnectionState,
  type IsValidConnection,
  type Node,
  type OnNodeDrag,
} from "@xyflow/react";
// 只取画布必需的结构样式（base.css）；外观在 logicmap.css 里按设计 token 写
import "@xyflow/react/dist/base.css";
import "./logicmap.css";
import { toast } from "sonner";
import { ArrowLeft, Eye, GitBranch, LayoutGrid } from "lucide-react";
import { findQuestion, type Condition, type FormDef, type Question } from "../../../../shared/forms/form.ts";
import { opsForQuestion } from "../../../../shared/forms/lint.ts";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { show } from "../model";
import { defaultValue } from "../editor/LogicPanel";
import type { FormEditor } from "../editor/useFormEditor";
import { buildGraph } from "./build";
import { EDGE_TYPES } from "./edges";
import { applyConnection, classifyConnection, parseEdgeId, removeEdge, retargetJump, setFallback, START_ID, stepColumns, stepNodeId, targetOf, type InvalidReason } from "./graph";
import { autoLayout, loadPositions, savePositions, type Positions } from "./layout";
import { MapSummary } from "./MapSummary";
import { NODE_TYPES } from "./nodes";
import { useLogicMap } from "./selection";

export default function LogicMapCanvas({ editor, formId }: { editor: FormEditor; formId: string }) {
  const { close } = useLogicMap();
  // Esc 回到预览（焦点在输入框里、或开着弹窗时不抢）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      // i18n-ignore：按标签名认输入框（结构：没命中就照常关掉逻辑图）
      if (e.key !== "Escape" || (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)))) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="listbox"]')) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);
  return (
    <div className="relative min-h-0 min-w-0 flex-1 bg-canvas" data-logic-map>
      <ReactFlowProvider>
        <Flow editor={editor} formId={formId} />
      </ReactFlowProvider>
    </div>
  );
}

function Flow({ editor, formId }: { editor: FormEditor; formId: string }) {
  const draft = editor.value!;
  const locked = editor.readOnly || editor.translating;
  const { fitView, getViewport, setViewport, getNode } = useReactFlow();
  const { selection, select, close } = useLogicMap();
  const [moved, setMoved] = useState<Positions>(() => loadPositions(formId));
  const [showJumps, setShowJumps] = useState(true);
  const [showShowIf, setShowShowIf] = useState(true);
  const txt = useCallback((v: Parameters<typeof show>[0]) => show(v, editor.locale, draft), [editor.locale, draft]);
  const mutate = (fn: (d: FormDef) => void) =>
    editor.update((f) => {
      const d = structuredClone(f);
      fn(d);
      return d;
    });
  const makeCondition = (q: Question): Condition => {
    const op = opsForQuestion(q)[0]!;
    return { questionId: q.id, op, value: defaultValue(q, op, draft) };
  };

  const built = useMemo(() => buildGraph(draft, { positions: { ...autoLayout(draft), ...moved }, showJumps, showShowIf, selection }, t, txt), [draft, moved, showJumps, showShowIf, selection, txt]);

  // 节点交给画布管（拖动、量尺寸）；草稿或位置变了再同步进去，保留画布量好的尺寸
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(built.nodes);
  useEffect(() => {
    setNodes((prev) =>
      built.nodes.map((n) => {
        const p = prev.find((x) => x.id === n.id);
        return p ? { ...p, ...n, measured: p.measured } : n;
      }),
    );
  }, [built.nodes, setNodes]);

  // 节点量完尺寸后缩放一次：整张图放得下就看全，放不下就先看清前 4 列
  const measured = useNodesInitialized();
  const [fitted, setFitted] = useState(false);
  const fitStart = useCallback(
    (duration?: number) => {
      const cols = stepColumns(draft);
      const head = [START_ID, ...draft.steps.filter((s) => (cols.get(s.id) ?? 0) < 3).map((s) => stepNodeId(s.id))];
      const all = Math.max(0, ...cols.values()) < 3;
      // 字要看得清：最小缩放 0.6，放不下的往右拖着看（Kumi 的画布比 survey-form 窄，左栏是设置）
      void fitView({ padding: 0.12, maxZoom: 1, minZoom: 0.6, duration, nodes: all ? undefined : head.map((id) => ({ id })) }).then(() => {
        // 缩放到下限还放不下时，fitView 会居中、把开始节点切到左边外面：改成从开始节点起往右看
        const start = getNode(START_ID);
        const vp = getViewport();
        if (start && start.position.x * vp.zoom + vp.x < 16) void setViewport({ x: 24 - start.position.x * vp.zoom, y: vp.y, zoom: vp.zoom }, { duration });
      });
    },
    [draft, fitView, getNode, getViewport, setViewport],
  );
  useEffect(() => {
    if (!measured || fitted) return;
    setFitted(true);
    requestAnimationFrame(() => fitStart());
  }, [measured, fitted, fitStart]);

  const reasonText = (r: InvalidReason): string | null =>
    ({
      jump_backward: t("跳转只能去后面的步骤或结束页。"),
      show_backward: t("显示条件只能看排在前面的题：从前面的题连到后面的题。"),
      not_condition: t("这种题型不能用作条件。"),
      unsupported: null,
    })[r];

  const isValidConnection: IsValidConnection = useCallback((c) => !locked && classifyConnection(draft, c as Connection).kind !== "invalid", [draft, locked]);

  const onConnect = (c: Connection) => {
    const intent = classifyConnection(draft, c);
    if (intent.kind === "invalid" || locked) return;
    let created: string | null = null;
    mutate((d) => void (created = applyConnection(d, intent, makeCondition)));
    const ref = created ? parseEdgeId(created) : null;
    if (ref?.kind === "jump") select({ kind: "step", stepId: draft.steps[intent.kind === "jump" ? intent.stepIndex : 0]!.id, ruleId: ref.ruleId });
    if (ref?.kind === "fallback") select({ kind: "step", stepId: ref.stepId, fallback: true });
    if (ref?.kind === "showIf") select({ kind: "question", questionId: ref.questionId, conditionIndex: ref.index });
  };

  // 连到了不能连的地方：说清楚为什么（画布自己只会让线弹回去）
  const onConnectEnd = (_: MouseEvent | TouchEvent, s: FinalConnectionState) => {
    if (s.isValid || !s.toHandle || !s.fromHandle) return;
    const intent = classifyConnection(draft, { source: s.fromHandle.nodeId, sourceHandle: s.fromHandle.id, target: s.toHandle.nodeId, targetHandle: s.toHandle.id });
    if (intent.kind === "invalid") {
      const msg = reasonText(intent.reason);
      if (msg) toast(msg);
    }
  };

  // 拖线的箭头端到别的节点：跳转线换目标，「否则」线换「否则去 / 总是去」
  const onReconnect = (old: Edge, c: Connection) => {
    const ref = parseEdgeId(old.id);
    const goTo = c.target ? targetOf(c.target) : null;
    if (locked || !goTo || (ref?.kind !== "jump" && ref?.kind !== "fallback")) return;
    let ok = false;
    mutate((d) => void (ok = ref.kind === "jump" ? retargetJump(d, ref.ruleId, c.target!) : setFallback(d, ref.stepId, goTo)));
    if (!ok) toast(t("跳转只能去后面的步骤或结束页。"));
    else if (ref.kind === "fallback") select({ kind: "step", stepId: ref.stepId, fallback: true });
  };

  const onDelete = ({ edges }: { edges: Edge[] }) => {
    const ids = edges.map((e) => e.id).filter((id) => parseEdgeId(id));
    if (!ids.length || locked) return;
    // 同一道题的多个显示条件按下标删：从后往前删，前面的下标才不会错位
    ids.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    mutate((d) => {
      for (const id of ids) removeEdge(d, id);
    });
    select({ kind: "none" });
    toast(t("已删除连线"), { action: { label: t("撤销"), onClick: () => void editor.undo() } });
  };

  const onEdgeClick = (_: unknown, e: Edge) => {
    const ref = parseEdgeId(e.id);
    if (ref?.kind === "jump") {
      const step = draft.steps.find((s) => s.logic.some((r) => r.id === ref.ruleId));
      if (step) select({ kind: "step", stepId: step.id, ruleId: ref.ruleId });
    } else if (ref?.kind === "fallback") select({ kind: "step", stepId: ref.stepId, fallback: true });
    else if (ref?.kind === "showIf" && findQuestion(draft, ref.questionId)) select({ kind: "question", questionId: ref.questionId, conditionIndex: ref.index });
  };

  const onNodeDragStop: OnNodeDrag = (_, __, dragged) => {
    setMoved((prev) => {
      const next = { ...prev };
      for (const n of dragged) next[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
      savePositions(formId, next);
      return next;
    });
  };

  const relayout = () => {
    setMoved({});
    savePositions(formId, {});
    requestAnimationFrame(() => fitStart(300));
  };

  return (
    <ReactFlow
      nodes={nodes}
      edges={built.edges}
      nodeTypes={NODE_TYPES}
      edgeTypes={EDGE_TYPES}
      onNodesChange={onNodesChange}
      onNodeDragStop={onNodeDragStop}
      onConnect={onConnect}
      onConnectEnd={onConnectEnd}
      isValidConnection={isValidConnection}
      onReconnect={onReconnect}
      onDelete={onDelete}
      onEdgeClick={onEdgeClick}
      onPaneClick={() => select({ kind: "none" })}
      minZoom={0.15}
      maxZoom={1.6}
      deleteKeyCode={locked ? null : ["Backspace", "Delete"]}
      nodesConnectable={!locked}
      elementsSelectable
      proOptions={{ hideAttribution: true }}
      className="lm-flow"
    >
      <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="var(--border-strong)" />
      <Panel position="top-left" className="flex items-center gap-1.5">
        <Button size="sm" variant="secondary" onClick={close} data-logic-map-close>
          <ArrowLeft />
          {t("返回预览")}
        </Button>
        <span className="mx-1 h-5 w-px bg-divider" aria-hidden />
        <Toggle on={showJumps} onChange={setShowJumps} icon={<GitBranch className="size-3.5" />} label={t("跳转")} />
        <Toggle on={showShowIf} onChange={setShowShowIf} icon={<Eye className="size-3.5" />} label={t("显示条件")} />
        <Button size="sm" variant="secondary" onClick={relayout}>
          <LayoutGrid />
          {t("整理布局")}
        </Button>
      </Panel>
      <Panel position="top-right">
        <MapSummary draft={draft} locale={editor.locale} />
      </Panel>
      {locked && (
        <Panel position="bottom-center">
          <p className="m-0 rounded-md bg-surface-2 px-3 py-1.5 text-caption text-ink-2">{editor.translating ? t("跳转规则在默认语言下改。") : t("现在不能修改，图只读。")}</p>
        </Panel>
      )}
      <Controls showInteractive={false} position="bottom-left" />
      <MiniMap position="bottom-right" pannable zoomable nodeStrokeWidth={2} nodeColor="var(--border-strong)" maskColor="var(--overlay)" style={{ width: 160, height: 100 }} />
    </ReactFlow>
  );
}

function Toggle({ on, onChange, icon, label }: { on: boolean; onChange(v: boolean): void; icon: ReactNode; label: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onChange(!on)}
      className={cn("inline-flex h-8 items-center gap-1.5 rounded-md border border-border-soft bg-surface px-2.5 text-caption transition-colors duration-fast ease-standard", on ? "text-ink" : "text-ink-3")}
    >
      {icon}
      {label}
    </button>
  );
}
