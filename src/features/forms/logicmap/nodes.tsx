/**
 * 逻辑图的三种节点：开始、步骤（列出题目）、结束页（照 survey-form logicmap/nodes.tsx）。
 * 节点里的按钮在可缩放的画布上，命中区随缩放变（data-hit-exempt="zoomable-canvas"）；整行都是按钮，宽度够。
 * 连接点：步骤左边是入口、右边是出口（拖出去连到后面的步骤 / 结束页 = 加跳转规则）；
 * 每道题左边是入口、右边是出口（连到后面的题 = 给那道题加显示条件，连到步骤 / 结束页 = 按这道题加跳转规则）。
 */
import { useEffect } from "react";
import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from "@xyflow/react";
import { Eye, Flag, GitBranch, Play } from "lucide-react";
import type { QuestionType } from "../../../../shared/forms/form.ts";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { typeLabel } from "../model";
import { NODE_W } from "./layout";
import { qIn, qOut } from "./graph";
import { useLogicMap } from "./selection";

export interface QuestionRow {
  id: string;
  no: number;
  title: string;
  type: QuestionType;
  /** 有显示条件：ok / 有失效的条件 broken */
  showIf: "ok" | "broken" | null;
  /** 能不能当条件（能才有出口） */
  canSource: boolean;
}

export type StepData = { stepId: string; index: number; title: string; questions: QuestionRow[]; ruleCount: number; broken: boolean; unreachable: boolean };
export type EndingData = { endingId: string; title: string; label: string; unreachable: boolean };

export type StepNodeT = Node<StepData, "step">;
export type EndingNodeT = Node<EndingData, "ending">;
export type StartNodeT = Node<{ label: string }, "start">;

export function StartNode({ data }: NodeProps<StartNodeT>) {
  return (
    <div className="lm-node flex items-center gap-1.5 rounded-full px-3.5 py-2 font-medium text-ink-2">
      <Play className="size-3.5" aria-hidden />
      {data.label}
      <Handle type="source" position={Position.Right} id="start" isConnectable={false} className="lm-h lm-h-fixed" />
    </div>
  );
}

export function StepNode({ id, data }: NodeProps<StepNodeT>) {
  const { selection, select } = useLogicMap();
  const update = useUpdateNodeInternals();
  const signature = data.questions.map((q) => `${q.id}${q.canSource ? "+" : ""}`).join(",");
  // 题目增删、换题型后连接点变了，要让画布重新量一次位置
  useEffect(() => update(id), [id, signature, update]);
  const stepSelected = selection.kind === "step" && selection.stepId === data.stepId;
  return (
    <div className={cn("lm-node", stepSelected && "is-selected", data.unreachable && "is-unreachable")} style={{ width: NODE_W }} data-lm-step={data.stepId}>
      <Handle type="target" position={Position.Left} id="in" className="lm-h lm-h-step" style={{ top: 21 }} />
      <button type="button" data-hit-exempt="zoomable-canvas" className="lm-head" onClick={() => select({ kind: "step", stepId: data.stepId })}>
        <span className="grid h-5 min-w-5 place-items-center rounded-md bg-surface-2 px-1 text-micro tabular-nums">{data.index + 1}</span>
        <span className="min-w-0 flex-1 truncate text-start" dir="auto">
          {data.title || t("未命名")}
        </span>
        {data.ruleCount > 0 && (
          <span className={cn("inline-flex items-center gap-0.5 rounded-full px-1.5 text-micro", data.broken ? "bg-err-bg text-err-fg" : "bg-ok-bg text-ok-fg")} title={t("{n} 条跳转规则", { n: data.ruleCount })}>
            <GitBranch className="size-3" aria-hidden />
            {data.ruleCount}
          </span>
        )}
      </button>
      <Handle type="source" position={Position.Right} id="out" className="lm-h lm-h-step lm-h-out" style={{ top: 21 }} title={t("拖到后面的步骤或结束页，添加跳转")} />
      <ul className="m-0 list-none border-t border-divider p-0 py-1">
        {data.questions.map((q) => {
          const on = selection.kind === "question" && selection.questionId === q.id;
          return (
            <li key={q.id} className="relative">
              <Handle type="target" position={Position.Left} id={qIn(q.id)} className="lm-h lm-h-q" />
              <button type="button" data-hit-exempt="zoomable-canvas" className={cn("lm-q", on && "is-selected")} onClick={() => select({ kind: "question", questionId: q.id })} title={typeLabel(q.type)}>
                <span className="shrink-0 tabular-nums text-ink-3">Q{q.no}</span>
                <span className="min-w-0 flex-1 truncate text-start" dir="auto">
                  {q.title}
                </span>
                {q.showIf && <Eye className={cn("size-3.5 shrink-0", q.showIf === "broken" ? "text-err-fg" : "text-info-fg")} aria-label={t("按条件显示")} />}
              </button>
              {q.canSource && <Handle type="source" position={Position.Right} id={qOut(q.id)} className="lm-h lm-h-q lm-h-out" title={t("拖到后面的题目设显示条件，拖到步骤或结束页设跳转")} />}
            </li>
          );
        })}
        {!data.questions.length && <li className="px-3.5 py-1.5 text-ink-3">{t("这一步没有题目")}</li>}
      </ul>
      {data.unreachable && <div className="border-t border-divider px-3 py-1.5 text-micro text-ink-3">{t("没有路线会到达这一步")}</div>}
    </div>
  );
}

export function EndingNode({ data }: NodeProps<EndingNodeT>) {
  const { selection, select } = useLogicMap();
  const on = selection.kind === "ending" && selection.endingId === data.endingId;
  return (
    <div className={cn("lm-node", on && "is-selected", data.unreachable && "is-unreachable")} style={{ width: NODE_W - 40 }} data-lm-ending={data.endingId}>
      <Handle type="target" position={Position.Left} id="in" className="lm-h lm-h-step" />
      <button type="button" data-hit-exempt="zoomable-canvas" className="lm-head rounded-lg" onClick={() => select({ kind: "ending", endingId: data.endingId })}>
        <Flag className="size-3.5 shrink-0" aria-hidden />
        <span className="grid min-w-0 flex-1 text-start">
          <span className="text-micro font-normal text-ink-3">{data.label}</span>
          <span className="truncate" dir="auto">
            {data.title || t("未命名")}
          </span>
        </span>
      </button>
      {data.unreachable && <div className="border-t border-divider px-3 py-1.5 text-micro text-ink-3">{t("没有路线会到达这个结束页")}</div>}
    </div>
  );
}

export const NODE_TYPES = { start: StartNode, step: StepNode, ending: EndingNode };
