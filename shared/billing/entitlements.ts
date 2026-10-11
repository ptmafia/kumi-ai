// 权益（Entitlements）每一项的显示名与值的种类（B9：平台管理「订阅」的权益覆盖表格、价目的新建版本；其他界面要列权益时也用这里）。
// 键的顺序 = 界面里的顺序。界面用 t(ENTITLEMENT_LABEL[key])；值的种类决定输入方式：
//   bool 开关；count 整数（空 = 不限）；bytes 按 MB 输入（存字节）；tiers 模型档位多选。
import { msg } from "../i18n/index.ts";
import type { Entitlements } from "./types.ts";

export type EntitlementKind = "bool" | "count" | "bytes" | "tiers";

export const ENTITLEMENT_FIELDS: readonly { key: keyof Entitlements; label: string; kind: EntitlementKind }[] = [
  { key: "monthlyCredits", label: msg("每月积分"), kind: "count" },
  { key: "modelTiers", label: msg("可用的 Kumi 模型档位"), kind: "tiers" },
  { key: "editorSeatsIncluded", label: msg("包含的编辑者席位"), kind: "count" },
  { key: "extraEditors", label: msg("可以加购编辑者席位"), kind: "bool" },
  { key: "membersMax", label: msg("成员与查看者人数上限"), kind: "count" },
  { key: "ontologyScenarios", label: msg("本体场景数"), kind: "count" },
  { key: "ontologyMaxObjects", label: msg("本体对象数上限"), kind: "count" },
  { key: "ontologyMaxLinks", label: msg("本体关系数上限"), kind: "count" },
  { key: "apps", label: msg("应用数"), kind: "count" },
  { key: "appDataBytes", label: msg("应用数据容量（MB）"), kind: "bytes" },
  { key: "appTableRows", label: msg("应用数据表行数上限"), kind: "count" },
  { key: "evals", label: msg("Agent 评估"), kind: "bool" },
  { key: "apiKeys", label: msg("API Key"), kind: "bool" },
  { key: "draftsPerDay", label: msg("每天让 AI 起草的次数"), kind: "count" },
  { key: "rules", label: msg("自动规则数"), kind: "count" },
  { key: "ruleAgent", label: msg("自动规则可以请 Agent 分析"), kind: "bool" },
  { key: "ruleAgentRunsPerDay", label: msg("每天请 Agent 分析的次数"), kind: "count" },
  { key: "ruleChecksPerDay", label: msg("自动规则每天检查的次数"), kind: "count" },
  { key: "writeActions", label: msg("集成动作"), kind: "bool" },
];

export const ENTITLEMENT_LABEL = Object.fromEntries(ENTITLEMENT_FIELDS.map((f) => [f.key, f.label])) as Record<keyof Entitlements, string>;
