/**
 * 企划编辑器里各卡片共用的东西（不一层层传）：这份企划、能不能改、改一个字段、打开 AI 修改 / 查证来源 / 改写、存回本体、
 * 当前点选的字段（同一时间只有一个字段浮出工具条）。PlanEditorPage 提供。
 */
import { createContext, useContext } from "react";
import type { PlanAct, PlanDraft } from "../../../../shared/plans/schema.ts";
import type { PlanRecord, RefineTarget } from "../api";
import type { PlanAi } from "../usePlanAi";

export type DraftPatch = { intake?: PlanDraft["intake"]; messaging?: PlanDraft["messaging"]; outline?: PlanDraft["outline"]; wireframe?: PlanDraft["wireframe"] };
export type TextTarget = { act: PlanAct; path: string; text: string; label: string; scopeTitle?: string; scopeText?: string };

export type PlanEditor = {
  record: PlanRecord;
  editable: boolean;
  ai: PlanAi;
  /** 改一个文案字段（JSON 指针，从草稿根起）：立即换上，失败退回 */
  saveText: (path: string, value: string) => Promise<boolean>;
  /** 改定稿的几部分（看板重排、删块、偏好、线框改字 / 换图…）：立即换上、排队条件写，失败退回（usePlan.edit） */
  edit: (make: (d: PlanDraft) => DraftPatch | null) => Promise<boolean>;
  /** 撤回 / 重做（与顶栏、⌘Z 同一条撤回链） */
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
  /** 交给右边的 AI（send：直接发出；否则只填进输入框） */
  askAi: (text: string, send: boolean) => void;
  /** 卡片 / 一栏的 AI 修改（1 或 3 版对照后应用） */
  openRefine: (target: RefineTarget, title: string) => void;
  /** 查证来源（四类来源 + 确信度） */
  openSource: (target: TextTarget) => void;
  /** AI 改写一段文字（可读指定网页） */
  openRewrite: (target: TextTarget) => void;
  /** 前提信息卡（与构成的上线数据）存回本体 */
  saveToOntology: (b: { kind: "persona"; name: string } | { kind: "card"; facet: "competitor" | "channel" | "goal" | "data" } | { kind: "section_metrics" }) => Promise<void>;
  selected: string | null;
  select: (key: string | null) => void;
};

export const PlanEditorContext = createContext<PlanEditor | null>(null);
export function usePlanEditor(): PlanEditor {
  const v = useContext(PlanEditorContext);
  if (!v) throw new Error("PlanEditorContext missing");
  return v;
}
