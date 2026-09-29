/**
 * 历史版本（spec §9.6）的纯函数。版本 = 那次保存之前的配置快照；createdAt 是存档时间（m2-facts §2.1，裁定 M2-5）。
 * 回滚时服务端会重新校验引用，版本里引用了已删除的资源就必然 404（m2-facts §2.3）：前端提前算出来（裁定 M2-4）。
 */
import type { AgentConfig, Resource } from "../../../shared/types";
import {
  DRAFT_KEYS,
  FIELD_LABEL,
  danglingRefs,
  draftFromConfig,
  normalizeAgent,
  sameValue,
  stripDangling,
  type AgentDraft,
  type DraftKey,
  type IdListKey,
} from "./model";

export type AgentVersion = { id: string; version: number; name: string; data: Partial<AgentConfig>; createdAt: number; createdBy: string };
export type FieldChange = { key: DraftKey; label: string; before: string; after: string };
export type MissingRef = { key: IdListKey | "providerId"; id: string };

// 以拉丁字母开头的名词前面带一个空格："1 个 Skill"、"已删除的 Skill"
const NOUN: Record<MissingRef["key"], string> = { skillIds: " Skill", toolIds: "工具", mcpIds: " MCP 服务", subAgentIds: "子 Agent", providerId: "模型连接" };
const COLOR_LABEL: Record<string, string> = { blue: "蓝色", violet: "紫色", teal: "青色" };
const REASONING_LABEL: Record<string, string> = { off: "关闭", minimal: "最少", low: "低", medium: "中", high: "高", xhigh: "很高", max: "最大" };
const BOOLEAN_KEYS = new Set<DraftKey>(["memoryEnabled", "memoryWrite", "artifactEnabled"]);
const LIST_KEYS = new Set<DraftKey>(["skillIds", "toolIds", "mcpIds", "subAgentIds"]);

function display(key: DraftKey, d: AgentDraft, resources: Resource[]): string {
  const v = d[key];
  if (BOOLEAN_KEYS.has(key)) return v ? "开启" : "关闭";
  if (LIST_KEYS.has(key)) {
    const ids = v as string[];
    return ids.length ? ids.map((id) => resources.find((r) => r.id === id)?.name ?? `已删除的${NOUN[key as IdListKey]}`).join("、") : "（无）";
  }
  switch (key) {
    case "color":
      return COLOR_LABEL[v as string] ?? String(v);
    case "status":
      return v === "ready" ? "就绪" : "草稿";
    case "reasoningLevel":
      return REASONING_LABEL[v as string] ?? String(v);
    case "providerId":
      return v === "demo" ? "演示模型" : (resources.find((r) => r.id === v)?.name ?? "已删除的模型连接");
    case "autoApprove":
      return (v as string[]).join("、") || "（无）";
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

/** 从 from 变到 to 改了哪些字段。抽屉里 from 是这个版本，to 是当前已保存的配置。 */
export function diffAgent(
  from: { name: string; data: Partial<AgentConfig> },
  to: { name: string; data: Partial<AgentConfig> },
  resources: Resource[],
): FieldChange[] {
  const a = draftFromConfig(from.name, from.data);
  const b = draftFromConfig(to.name, to.data);
  return DRAFT_KEYS.filter((k) => !sameValue(k, a[k], b[k])).map((k) => ({
    key: k,
    label: FIELD_LABEL[k],
    before: display(k, a, resources),
    after: display(k, b, resources),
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
