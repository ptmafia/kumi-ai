/**
 * 历史版本（spec §9.6）的纯函数。版本 = 那次保存之前的配置快照；createdAt 是存档时间（m2-facts §2.1，裁定 M2-5）。
 * 回滚时服务端会重新校验引用，版本里引用了已删除的资源就必然 404（m2-facts §2.3）：前端提前算出来（裁定 M2-4）。
 */
import type { AgentConfig, Resource } from "../../../shared/types";
import { createLabeler, type Labeler } from "@/features/conversation/labels";
import { t } from "@/lib/i18n";
import {
  COLOR_OPTIONS,
  DRAFT_KEYS,
  FIELD_LABEL,
  LIST_TEXT,
  STATUS_LABEL,
  danglingOntologyIds,
  danglingRefs,
  draftFromConfig,
  joinList,
  normalizeAgent,
  providerCountText,
  sameValue,
  stripDangling,
  type AgentDraft,
  type DraftKey,
  type IdListKey,
} from "./model";
import { REASONING_OPTIONS } from "./runtime";

export type AgentVersion = { id: string; version: number; name: string; data: Partial<AgentConfig>; createdAt: number; createdBy: string };
export type FieldChange = { key: DraftKey; label: string; before: string; after: string };
export type MissingRef = { key: IdListKey | "providerId" | "ontology"; id: string };

// 名词、颜色、推理档位、状态的写法都取自表单用的那一份（终审 Minor 6）
const optionLabel = (options: readonly { value: string; label: string }[], v: string) => options.find((o) => o.value === v)?.label ?? v;
const BOOLEAN_KEYS = new Set<DraftKey>(["memoryEnabled", "memoryWrite", "artifactEnabled", "sandboxTools", "sandboxConfirm", "skillCreator", "appCreator", "integrationCreator", "ontologyCreator", "workspaceAssets", "tableWrite", "soloMode", "interactiveUi"]);
const LIST_KEYS = new Set<DraftKey>(["skillIds", "toolIds", "mcpIds", "integrationIds", "subAgentIds"]);

function display(key: DraftKey, d: AgentDraft, resources: Resource[], label: Labeler): string {
  const v = d[key];
  if (BOOLEAN_KEYS.has(key)) return v ? t("toggle::开启") : t("toggle::关闭");
  if (LIST_KEYS.has(key)) {
    const ids = v as string[];
    return ids.length ? joinList(ids.map((id) => resources.find((r) => r.id === id)?.name ?? LIST_TEXT[key as IdListKey].deleted)) : t("（无）");
  }
  switch (key) {
    case "color":
      return optionLabel(COLOR_OPTIONS, v as string);
    case "avatar": {
      // 「头像：默认 → 图片」「📣 → 图标」
      const a = v as AgentConfig["avatar"];
      if (!a) return t("avatar::默认");
      if (a.type === "image") return t("avatar::图片");
      if (a.type === "emoji") return a.value;
      return t("avatar::图标");
    }
    case "status":
      return STATUS_LABEL[v as AgentConfig["status"]];
    case "reasoningLevel":
      return optionLabel(REASONING_OPTIONS, v as string);
    case "ontology": {
      // 「大促复盘、公共本体 · 2 个动作」
      const o = (v ?? { ids: [], actions: [] }) as NonNullable<AgentConfig["ontology"]>;
      if (!o.ids.length && !o.actions.length) return t("（无）");
      const names = joinList(o.ids.map((id) => resources.find((r) => r.id === id)?.name ?? t("已删除的本体")));
      const actions = o.actions.length === 1 ? t("1 个动作") : t("{n} 个动作", { n: o.actions.length });
      return o.actions.length ? [names || t("（无）"), actions].join(" · ") : names;
    }
    case "temperature":
      // 留空 = 不设，用模型默认值（走查 11 X1）
      return String(v).trim() || t("默认");
    case "providerId":
      return v === "demo" ? t("演示模型") : (resources.find((r) => r.id === v)?.name ?? t("已删除的模型连接"));
    case "autoApprove":
      // 与审批分区同一套可读名（useToolLabeler 的纯函数部分）
      return joinList((v as string[]).map((name) => label(name, {}).name)) || t("（无）");
    case "starters": {
      const s = (v as string[]).map((x) => x.trim()).filter(Boolean);
      return s.length ? s.join(" / ") : t("（无）");
    }
    case "prompt": {
      const text = v as string;
      return text.length > 80 ? t("{head}…（共 {n} 字）", { head: text.slice(0, 80), n: text.length }) : text || t("（空）");
    }
    default:
      return String(v).trim() || t("（空）");
  }
}

/**
 * 从 from 变到 to 改了哪些字段。抽屉里 from 是这个版本，to 是当前已保存的配置。
 * label：工具内部名 → 可读名。抽屉传 useToolLabeler 的结果（MCP 工具名要异步算）；不传就按资源表同步生成。
 */
export function diffAgent(
  from: { name: string; data: Partial<AgentConfig> },
  to: { name: string; data: Partial<AgentConfig> },
  resources: Resource[],
  label: Labeler = createLabeler(resources),
): FieldChange[] {
  const a = draftFromConfig(from.name, from.data);
  const b = draftFromConfig(to.name, to.data);
  return DRAFT_KEYS.filter((k) => !sameValue(k, a[k], b[k])).map((k) => ({
    key: k,
    label: FIELD_LABEL[k],
    before: display(k, a, resources, label),
    after: display(k, b, resources, label),
  }));
}

export function versionSummary(changes: FieldChange[]): string {
  if (!changes.length) return t("与当前配置相同");
  const fields = joinList(changes.slice(0, 3).map((c) => c.label));
  return changes.length > 3 ? t("与当前相比：{fields}等 {n} 项不同", { fields, n: changes.length }) : t("与当前相比：{fields}不同", { fields });
}

export function missingReferences(data: Partial<AgentConfig>, resources: Resource[]): MissingRef[] {
  const d = normalizeAgent(data);
  const out: MissingRef[] = [...danglingRefs(d, resources), ...danglingOntologyIds(d, resources).map((id) => ({ key: "ontology" as const, id }))];
  if (d.providerId !== "demo" && !resources.some((r) => r.kind === "provider" && r.id === d.providerId)) out.push({ key: "providerId", id: d.providerId });
  return out;
}

export function describeMissing(missing: MissingRef[]): string {
  const counts = new Map<MissingRef["key"], number>();
  for (const m of missing) counts.set(m.key, (counts.get(m.key) ?? 0) + 1);
  return joinList([...counts].map(([key, n]) => (key === "providerId" ? providerCountText(n) : key === "ontology" ? (n === 1 ? t("1 个本体") : t("{n} 个本体", { n })) : LIST_TEXT[key].count(n))));
}

/** "载入到编辑器"：去掉失效的列表引用；已删除的模型连接保留，交给 validateAgent 提示用户重新选择。 */
export function draftFromVersion(v: Pick<AgentVersion, "name" | "data">, resources: Resource[]): AgentDraft {
  return draftFromConfig(v.name, stripDangling(normalizeAgent(v.data), resources));
}
