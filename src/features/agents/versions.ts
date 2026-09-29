/**
 * 历史版本（spec §9.6）的纯函数。版本 = 那次保存之前的配置快照；createdAt 是存档时间（m2-facts §2.1，裁定 M2-5）。
 * 回滚时服务端会重新校验引用，版本里引用了已删除的资源就必然 404（m2-facts §2.3）：前端提前算出来（裁定 M2-4）。
 */
import type { AgentConfig, Resource } from "../../../shared/types";
import { createLabeler, type Labeler } from "@/features/conversation/labels";
import {
  COLOR_OPTIONS,
  DRAFT_KEYS,
  FIELD_LABEL,
  LIST_NOUN,
  STATUS_LABEL,
  danglingRefs,
  draftFromConfig,
  normalizeAgent,
  sameValue,
  stripDangling,
  type AgentDraft,
  type DraftKey,
  type IdListKey,
} from "./model";
import { REASONING_OPTIONS } from "./runtime";

export type AgentVersion = { id: string; version: number; name: string; data: Partial<AgentConfig>; createdAt: number; createdBy: string };
export type FieldChange = { key: DraftKey; label: string; before: string; after: string };
export type MissingRef = { key: IdListKey | "providerId"; id: string };

// 名词、颜色、推理档位、状态的写法都取自表单用的那一份（终审 Minor 6）
const NOUN: Record<MissingRef["key"], string> = { ...LIST_NOUN, providerId: "模型连接" };
const optionLabel = (options: readonly { value: string; label: string }[], v: string) => options.find((o) => o.value === v)?.label ?? v;
const BOOLEAN_KEYS = new Set<DraftKey>(["memoryEnabled", "memoryWrite", "artifactEnabled"]);
const LIST_KEYS = new Set<DraftKey>(["skillIds", "toolIds", "mcpIds", "subAgentIds"]);

function display(key: DraftKey, d: AgentDraft, resources: Resource[], label: Labeler): string {
  const v = d[key];
  if (BOOLEAN_KEYS.has(key)) return v ? "开启" : "关闭";
  if (LIST_KEYS.has(key)) {
    const ids = v as string[];
    return ids.length ? ids.map((id) => resources.find((r) => r.id === id)?.name ?? `已删除的${NOUN[key as IdListKey]}`).join("、") : "（无）";
  }
  switch (key) {
    case "color":
      return optionLabel(COLOR_OPTIONS, v as string);
    case "status":
      return STATUS_LABEL[v as AgentConfig["status"]];
    case "reasoningLevel":
      return optionLabel(REASONING_OPTIONS, v as string);
    case "providerId":
      return v === "demo" ? "演示模型" : (resources.find((r) => r.id === v)?.name ?? "已删除的模型连接");
    case "autoApprove":
      // 与审批分区同一套可读名（useToolLabeler 的纯函数部分）
      return (v as string[]).map((t) => label(t, {}).name).join("、") || "（无）";
    case "starters": {
      const s = (v as string[]).map((x) => x.trim()).filter(Boolean);
      return s.length ? s.join(" / ") : "（无）";
    }
    case "prompt": {
      const t = v as string;
      return t.length > 80 ? `${t.slice(0, 80)}…（共 ${t.length} 字）` : t || "（空）";
    }
    default:
      return String(v).trim() || "（空）";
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
  if (!changes.length) return "与当前配置相同";
  const head = changes.slice(0, 3).map((c) => c.label).join("、");
  return changes.length > 3 ? `与当前相比：${head}等 ${changes.length} 项不同` : `与当前相比：${head}不同`;
}

export function missingReferences(data: Partial<AgentConfig>, resources: Resource[]): MissingRef[] {
  const d = normalizeAgent(data);
  const out: MissingRef[] = danglingRefs(d, resources);
  if (d.providerId !== "demo" && !resources.some((r) => r.kind === "provider" && r.id === d.providerId)) out.push({ key: "providerId", id: d.providerId });
  return out;
}

export function describeMissing(missing: MissingRef[]): string {
  const counts = new Map<string, number>();
  for (const m of missing) counts.set(NOUN[m.key], (counts.get(NOUN[m.key]) ?? 0) + 1);
  return [...counts].map(([noun, n]) => `${n} 个${noun}`).join("、");
}

/** "载入到编辑器"：去掉失效的列表引用；已删除的模型连接保留，交给 validateAgent 提示用户重新选择。 */
export function draftFromVersion(v: Pick<AgentVersion, "name" | "data">, resources: Resource[]): AgentDraft {
  return draftFromConfig(v.name, stripDangling(normalizeAgent(v.data), resources));
}
