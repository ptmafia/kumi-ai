/**
 * 检查变化、自动应用、分组规则的接口（计划 M2-7；server/ontology/drift-routes.ts）。只对共享核心。
 */
import { api, post } from "@/api";
import type { BuildNote } from "../../../shared/ontology/build/profile.ts";
import type { AutoApplyRecord, DriftItem, DriftReport } from "../../../shared/ontology/drift.ts";
import type { GroupingRuleDef } from "../../../shared/ontology/types.ts";
import type { OntologyDetail } from "./types";

export type DriftStatusView = { report: DriftReport | null; pending: DriftItem[]; autoApply: AutoApplyRecord | null };
export type RuleInput = { name?: string; link?: string; target: { type?: string; key: string }; match: GroupingRuleDef["match"] };
export type GroupingPreview = {
  rule: GroupingRuleDef;
  sentence: BuildNote;
  target: { key: string; oid: string | null; title: string };
  matches: { oid: string; title: string; value: string }[];
  already: { oid: string; title: string }[];
  elsewhere: { oid: string; title: string; current: string }[];
  conflicts: { oid: string; title: string; targets: string[] }[];
  total: number;
  truncated: boolean;
  errors: { label: string; error?: { message: string; params?: Record<string, string | number> } }[];
};

/** 检查要逐个来源调平台，最长按实时查询的上限留时间 */
export const runDriftCheck = () => post<DriftReport & { pending: number }>("/ontology/core/drift-check", {}, { timeoutMs: 180_000 });
export const loadDrift = () => api<DriftStatusView>("/ontology/core/drift");
export const undoAutoApply = (v: number) => post<OntologyDetail & { v: number }>("/ontology/core/auto-apply/undo", { v });
export const previewGrouping = (rule: RuleInput) => post<GroupingPreview>("/ontology/core/grouping/preview", { rule }, { timeoutMs: 70_000 });
export const confirmGrouping = (rule: RuleInput, oids: string[]) => post<{ rule: GroupingRuleDef; linked: number; failed: { title: string; reason: string }[]; ruleSaved: boolean }>("/ontology/core/grouping", { rule, oids }, { timeoutMs: 70_000 });
