// 资产库（docs/superpowers/specs/2026-10-07-asset-model-design.md §4）：列表项、筛选、打开方式。纯函数，方便测试。
import type { Route } from "@/app/routes";
import type { AssetKind, AssetPermission, AssetVisibility } from "../../../shared/types";
import { t } from "@/lib/i18n";

/** GET /assets 的列表项（server/assets/api.ts item()） */
export type LibraryItem = {
  id: string;
  kind: AssetKind;
  name: string;
  description: string;
  ownerId: string;
  ownerName: string;
  visibility: AssetVisibility;
  parentId: string | null;
  summary: Record<string, any>;
  size: number;
  permission: AssetPermission;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

export type LibraryScope = "all" | "mine" | "shared" | "trash";
export type LibraryKindFilter = "all" | "page" | "file" | "app" | "message" | "table" | "conversation" | "agent" | "skill";

/** 资产库里出现的类型：连接、模型、记忆在「连接」「设置」里管，不进资产库 */
export const LIBRARY_KINDS: AssetKind[] = ["folder", "page", "file", "app", "message", "table", "conversation", "agent", "skill"];

export const KIND_LABEL: Record<AssetKind, string> = {
  folder: t("目录"),
  page: t("页面"),
  file: t("kind::文件"),
  app: t("应用"),
  message: t("消息"),
  table: t("数据表"),
  conversation: t("会话"),
  agent: t("Agent"),
  skill: t("kind::技能"),
  tool: t("kind::工具"),
  mcp: "MCP",
  provider: t("模型连接"),
  memory: t("记忆"),
};

export const SCOPE_OPTIONS: { value: LibraryScope; label: string }[] = [
  { value: "all", label: t("全部") },
  { value: "mine", label: t("assets::我的") },
  { value: "shared", label: t("共享给我") },
  { value: "trash", label: t("回收站") },
];

export const KIND_OPTIONS: { value: LibraryKindFilter; label: string }[] = [
  { value: "all", label: t("所有类型") },
  ...(["page", "file", "app", "message", "table", "conversation", "agent", "skill"] as const).map((k) => ({ value: k, label: KIND_LABEL[k] })),
];

export const VISIBILITY_SHORT: Record<AssetVisibility, string> = { private: t("私有"), view: t("成员可查看"), edit: t("成员可编辑") };

/** 回收站里可以恢复、可以放进目录的类型（与服务端 TRASHABLE / FOLDERABLE 一致）；其余类型删除即彻底删除 */
export const TRASHABLE: AssetKind[] = ["folder", "page", "file", "message", "conversation"];

/**
 * 列表请求：浏览目录时按 parentId 列一层；搜索、「我的 / 共享给我 / 回收站」看全部（不分目录）。
 * 类型筛选两种情况都能叠加；没选类型时限定为资产库里出现的类型。
 */
export function listPath(o: { folderId?: string; scope: LibraryScope; kind: LibraryKindFilter; q: string }): string {
  const p = new URLSearchParams();
  p.set("kind", o.kind === "all" ? LIBRARY_KINDS.join(",") : o.kind);
  if (o.scope !== "all") p.set("scope", o.scope);
  if (o.q.trim()) p.set("q", o.q.trim());
  else if (o.scope === "all" && o.folderId) p.set("parentId", o.folderId);
  return `/assets?${p.toString()}`;
}

/** 是在浏览目录（显示面包屑、能在当前目录新建目录）还是在看一个跨目录的结果 */
export const browsing = (o: { scope: LibraryScope; q: string }) => o.scope === "all" && !o.q.trim();

/** 点开一个资产去哪：目录进目录；页面、文件、消息、数据表进资产详情；其他类型去各自的页面 */
export function openRoute(item: Pick<LibraryItem, "id" | "kind">): Route {
  switch (item.kind) {
    case "folder":
      return { name: "assets", folderId: item.id };
    case "app":
      return { name: "app", ref: `res:${item.id}` };
    case "conversation":
      return { name: "chat", sessionId: item.id };
    case "agent":
      return { name: "agent", agentId: item.id };
    case "skill":
      return { name: "connections", tab: "skills" };
    default:
      return { name: "asset", assetId: item.id };
  }
}

/** 第二列的说明：类型 · 补充信息（文件名、数据表行数、来源…） */
export function itemMeta(item: LibraryItem): string {
  const s = item.summary ?? {};
  const extra =
    item.kind === "file" ? s.fileName || "" : item.kind === "table" ? (Number(s.rows) === 1 ? t("1 行") : t("{n} 行", { n: Number(s.rows) || 0 })) : item.kind === "app" && s.unpublishedAt ? t("已下线") : "";
  return [KIND_LABEL[item.kind] ?? item.kind, extra].filter(Boolean).join(" · ");
}

export const canManage = (item: Pick<LibraryItem, "permission">) => item.permission === "manage";
export const canEditItem = (item: Pick<LibraryItem, "permission">) => item.permission === "edit" || item.permission === "manage";

/** 删除的说明：可恢复的进回收站；其余彻底删除（会话、发布的应用等有外部副作用） */
export function deleteCopy(item: Pick<LibraryItem, "kind" | "name" | "deletedAt">): { title: string; description: string; confirmLabel: string } {
  if (item.deletedAt) return { title: t("彻底删除「{name}」？", { name: item.name }), description: t("彻底删除后无法恢复。"), confirmLabel: t("彻底删除") };
  if (TRASHABLE.includes(item.kind))
    return {
      title: t("把「{name}」移到回收站？", { name: item.name }),
      description: item.kind === "folder" ? t("目录里的内容一起移到回收站。30 天内可以在回收站恢复，之后自动彻底删除。") : t("30 天内可以在回收站恢复，之后自动彻底删除。"),
      confirmLabel: t("移到回收站"),
    };
  return { title: t("删除「{name}」？", { name: item.name }), description: item.kind === "app" ? t("已发布的应用会先下线，删除后无法恢复。") : t("删除后无法恢复。"), confirmLabel: t("确认删除") };
}
