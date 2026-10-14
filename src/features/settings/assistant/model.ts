/**
 * 「工作空间设置 → Kumi 助手」的纯函数（设计 §4.7；计划 S1-5）：默认模型的选项（只写连接名，不写厂商与协议）、
 * 技能 / 工具一组的一行摘要、草稿是否改过、保存时发给 PUT /settings/assistant 的内容；「权限与执行」的草稿与校验（2026-10-13 更正）。
 */
import type { AssistantSettings, KumiPermissions, Resource } from "../../../../shared/types";
import { kumiPermissionsOf, type AssistantCatalogItem, type AssistantDisabledKind } from "../../../../shared/assistant.ts";
import { NUMBER_FIELDS } from "@/features/agents/model";
import { pickDefaultProvider } from "../../../../shared/default-model.ts";
import type { KumiModelOption } from "../../../../shared/billing/models.ts";
import { joinList, t } from "@/lib/i18n";
import { isKumiProvider, kumiModelHint } from "@/features/agents/runtime";

const SEP = "::";
export type ModelChoice = { value: string; label: string; hint?: string; disabled?: boolean };

const kumiModels = (p: Resource): KumiModelOption[] => (p.data as { models?: KumiModelOption[] } | undefined)?.models ?? [];
/** 一条连接（Kumi 模型连接时是其中一个模型）给人看的名字：连接名，不带厂商与协议 */
function choiceName(p: Resource, model?: string): string {
  if (!isKumiProvider(p)) return p.name;
  const id = model || String((p.data as { model?: string } | undefined)?.model ?? "");
  const m = kumiModels(p).find((x) => x.id === id);
  return t("Kumi 模型 · {model}", { model: m?.label ?? id });
}

/**
 * 默认模型的选项：第一项「跟工作空间默认」（值为空，写出现在默认的是哪条连接）；然后 Kumi 模型每个模型一项（档位与积分在右侧）、
 * 自带 Key 的连接每条一项（只写连接名）。设置里选的连接已被删除时留一个占位项。
 */
export function assistantModelOptions(resources: Resource[], defaultProviderId: string | null | undefined, current: Pick<AssistantSettings, "providerId" | "model">): ModelChoice[] {
  const providers = resources.filter((r) => r.kind === "provider");
  const def = pickDefaultProvider(providers, defaultProviderId);
  const opts: ModelChoice[] = [{ value: "", label: def ? t("{label} · 工作空间默认", { label: choiceName(def) }) : t("跟随工作空间默认模型") }];
  for (const p of providers) {
    if (isKumiProvider(p)) for (const m of kumiModels(p)) opts.push({ value: `${p.id}${SEP}${m.id}`, label: choiceName(p, m.id), hint: kumiModelHint(m), disabled: !m.allowed });
    else opts.push({ value: p.id, label: p.name });
  }
  const value = assistantModelValue(resources, current);
  if (value && !opts.some((o) => o.value === value)) opts.push({ value, label: t("已删除的模型连接") });
  return opts;
}

/** 当前设置 → 选择框的值（Kumi 模型是「连接 id::模型 id」） */
export function assistantModelValue(resources: Resource[], s: Pick<AssistantSettings, "providerId" | "model">): string {
  if (!s.providerId) return "";
  const p = resources.find((r) => r.kind === "provider" && r.id === s.providerId);
  return p && isKumiProvider(p) ? `${p.id}${SEP}${s.model || String((p.data as { model?: string }).model ?? "")}` : s.providerId;
}

/** 选择框的值 → 设置（空 = 跟工作空间默认） */
export function assistantModelFromValue(value: string): { providerId?: string; model?: string } {
  if (!value) return {};
  const i = value.indexOf(SEP);
  return i > 0 ? { providerId: value.slice(0, i), model: value.slice(i + SEP.length) } : { providerId: value };
}

/** 技能 / 工具一组的一行摘要：「6 个全部开启 · 指标计算、落地页诊断…」「6 个里开启 4 个 · …」 */
export function groupSummary(items: AssistantCatalogItem[], off: string[]): string {
  if (!items.length) return t("还没有");
  const on = items.filter((x) => !off.includes(x.id));
  if (!on.length) return t("{n} 个全部关闭", { n: items.length });
  const names = on.slice(0, 2).map((x) => x.name);
  const list = joinList(names) + (on.length > names.length ? "…" : "");
  return on.length === items.length ? t("{n} 个全部开启 · {names}", { n: items.length, names: list }) : t("{n} 个里开启 {on} 个 · {names}", { n: items.length, on: on.length, names: list });
}

/** 运行上限里按数字框填的三项（值是文本：空值、超范围是校验错误，不悄悄变成别的数） */
export const KUMI_LIMIT_FIELDS = ["maxTurns", "timeoutSeconds", "approvalTimeoutSeconds"] as const;
export type KumiLimitField = (typeof KUMI_LIMIT_FIELDS)[number];
/** 「权限与执行」的草稿：数字是输入框里的文本 */
export type PermissionsDraft = Omit<KumiPermissions, "limits"> & { limits: Record<KumiLimitField, string> & { reasoningLevel: string; parallelSubtasks: number } };

/** 设置页编辑中的内容（记忆是工作空间个人记忆的总开关，另一个接口） */
export type AssistantDraft = { teamNote: string; model: string; disabled: Record<AssistantDisabledKind, string[]>; memory: boolean; permissions: PermissionsDraft };

export function permissionsDraftOf(raw: unknown): PermissionsDraft {
  const p = kumiPermissionsOf(raw);
  return {
    ...p,
    autoApprove: [...p.autoApprove],
    delegate: { mode: p.delegate.mode, agentIds: [...p.delegate.agentIds] },
    limits: { maxTurns: String(p.limits.maxTurns), timeoutSeconds: String(p.limits.timeoutSeconds), approvalTimeoutSeconds: String(p.limits.approvalTimeoutSeconds), reasoningLevel: p.limits.reasoningLevel, parallelSubtasks: p.limits.parallelSubtasks },
  };
}

export const draftOf = (resources: Resource[], s: AssistantSettings, memory: boolean): AssistantDraft => ({
  teamNote: s.teamNote,
  model: assistantModelValue(resources, s),
  disabled: { skills: [...s.disabled.skills], tools: [...s.disabled.tools], mcps: [...s.disabled.mcps], integrations: [...s.disabled.integrations] },
  memory,
  permissions: permissionsDraftOf(s.permissions),
});

/** 运行上限一项的错误（没错是 undefined）：范围与 Agent 的同名设置一致，时长按分钟写 */
export function limitError(field: KumiLimitField, raw: string): string | undefined {
  const spec = NUMBER_FIELDS[field];
  const n = Number(raw.trim());
  if (raw.trim() && Number.isInteger(n) && n >= spec.min && n <= spec.max) return undefined;
  return field === "maxTurns" ? t("请填写 {min}–{max} 之间的整数", { min: spec.min, max: spec.max }) : t("请填写 {min}–{max} 之间的分钟数", { min: Math.round((spec.min / 60) * 100) / 100, max: spec.max / 60 });
}
export const permissionsValid = (p: PermissionsDraft): boolean => KUMI_LIMIT_FIELDS.every((f) => !limitError(f, p.limits[f]));

/** 草稿 → 保存的权限（数字换回数） */
export function permissionsPayload(p: PermissionsDraft): KumiPermissions {
  return { ...p, limits: { maxTurns: Number(p.limits.maxTurns), timeoutSeconds: Number(p.limits.timeoutSeconds), approvalTimeoutSeconds: Number(p.limits.approvalTimeoutSeconds), reasoningLevel: p.limits.reasoningLevel, parallelSubtasks: p.limits.parallelSubtasks } };
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const permissionsChanged = (a: PermissionsDraft, b: PermissionsDraft): boolean => {
  const plain = (p: PermissionsDraft) => JSON.stringify({ ...p, autoApprove: [...p.autoApprove].sort(), delegate: { mode: p.delegate.mode, agentIds: [...p.delegate.agentIds].sort() } });
  return plain(a) !== plain(b);
};
export const draftChanged = (a: AssistantDraft, b: AssistantDraft): boolean =>
  a.teamNote !== b.teamNote ||
  a.model !== b.model ||
  a.memory !== b.memory ||
  (Object.keys(a.disabled) as AssistantDisabledKind[]).some((k) => !sameSet(a.disabled[k], b.disabled[k])) ||
  permissionsChanged(a.permissions, b.permissions);

/** 保存时 PUT /settings/assistant 的内容（带上打开页面时的版本号，别人改过会 409）；能改权限（所有者）时才带权限 */
export function savePayload(d: AssistantDraft, version: number, withPermissions = false) {
  const m = assistantModelFromValue(d.model);
  return { teamNote: d.teamNote, providerId: m.providerId ?? null, model: m.model ?? null, disabled: d.disabled, ...(withPermissions ? { permissions: permissionsPayload(d.permissions) } : {}), baseVersion: version };
}

/** 开 / 关一项（关掉 = 记进 disabled） */
export const toggleOff = (off: string[], id: string, on: boolean): string[] => (on ? off.filter((x) => x !== id) : off.includes(id) ? off : [...off, id]);
