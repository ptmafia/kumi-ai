import type { Pill } from "@/components/ResourceRow";
import { formatListTime, formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";

/** API Key（spec §12.3、基线 §6）。记录的字段见 server/store.ts 的 ApiKeyRecord。 */
export type ApiKeyRecord = {
  id: string;
  name: string;
  role: "editor" | "member" | "viewer";
  agentIds: string[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
};

/** 状态：吊销优先；过了 expiresAt 就是已过期（服务端 contextForApiKey 用同一个判断拒绝它）。 */
export function keyStatus(k: Pick<ApiKeyRecord, "revokedAt" | "expiresAt">, now: number): "revoked" | "expired" | "active" {
  if (k.revokedAt) return "revoked";
  if (k.expiresAt && k.expiresAt < now) return "expired";
  return "active";
}

/**
 * 标签：权限；状态——启用中（成功色）、已过期（中性，spec §12.3）、已吊销（中性：这是主动操作，
 * 不是故障，红色只留给故障，基线 §0；裁定 M3-15）。
 */
export function keyPills(k: ApiKeyRecord, now: number): Pill[] {
  const status = keyStatus(k, now);
  return [
    { tone: "neutral", icon: null, label: k.role === "editor" ? t("可编辑") : k.role === "member" ? t("可使用") : t("只读") },
    status === "active"
      ? { tone: "ok", icon: "check", label: t("启用中") }
      : status === "expired"
        ? { tone: "neutral", icon: "clock", label: t("已过期") }
        : { tone: "neutral", icon: "slash", label: t("已吊销") },
  ];
}

/**
 * 描述行：过期时间 · 访问范围 · 最近使用 · 创建时间（创建、过期是 spec §12.3 新增的）。
 * 过期时间放最前：描述单行截断，英文 / 日文更长，放在末尾会被截掉。
 */
export function keyDescription(k: ApiKeyRecord): string {
  return [
    k.expiresAt ? t("{time} 过期", { time: formatTime(k.expiresAt) }) : t("长期有效"),
    k.agentIds.length === 1 ? t("限定 1 个 Agent") : k.agentIds.length ? t("限定 {n} 个 Agent", { n: k.agentIds.length }) : t("可访问全部 Agent"),
    k.lastUsedAt ? t("最近使用 {time}", { time: formatListTime(k.lastUsedAt) }) : t("尚未使用"),
    t("创建于 {time}", { time: formatListTime(k.createdAt) }),
  ].join(" · ");
}

export type ApiKeyDraft = { name: string; role: "editor" | "member" | "viewer"; agentIds: string[]; days: string };
/** 有效期选项（日文评审第 21 条）：默认 90 天；"0" 表示长期有效（不建议） */
export const KEY_EXPIRY_OPTIONS: { value: string; label: string }[] = [
  { value: "30", label: t("30 天") },
  { value: "90", label: t("90 天（推荐）") },
  { value: "365", label: t("1 年") },
  { value: "0", label: t("长期有效") },
];
export const EMPTY_KEY: ApiKeyDraft = { name: "", role: "member", agentIds: [], days: "90" };
export const MAX_KEY_AGENTS = 50;

export function validateApiKey(d: ApiKeyDraft): Partial<Record<"name" | "days", string>> {
  const e: Partial<Record<"name" | "days", string>> = {};
  if (!d.name.trim()) e.name = t("请写清用途，方便日后吊销");
  else if (d.name.trim().length > 80) e.name = t("用途名称最多 80 个字");
  if (!/^\d+$/.test(d.days.trim()) || Number(d.days) > 3650) e.days = t("请输入 0 到 3650 之间的整数，0 表示长期有效");
  return e;
}

/** 有效天数为 0（长期有效）时显式发送 null：服务端不传这个字段时默认 90 天。 */
export function toApiKeyPayload(d: ApiKeyDraft) {
  const days = Number(d.days);
  return { name: d.name.trim(), role: d.role, agentIds: d.agentIds, expiresInDays: days > 0 ? days : null };
}
