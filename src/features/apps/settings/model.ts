/** 应用设置页的纯逻辑（可在 node 里测）：草稿、改了几处、保存的请求体、名称校验、放宽 / 收紧谁能用、版本说明。 */
import type { AppAccessMode, AppSettings, AppVersion } from "../../../../shared/types";
import { appIconDataUrl, type AppIconChoice } from "../../../../shared/app-icon-custom.ts";
import { formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";

/** 与服务端一致（server/engine/apps/settings.ts） */
export const APP_NAME_MAX = 80;
export const APP_DESCRIPTION_MAX = 200;

/** keep：没动图标；default：用应用自带的；其余是新选的 */
export type IconDraft = { kind: "keep" } | { kind: "default" } | AppIconChoice | { kind: "image"; data: string };
export type SettingsDraft = { name: string; description: string; icon: IconDraft; access: { mode: AppAccessMode; userIds: string[] } };
export type DraftField = "name" | "description" | "icon" | "access";

export function draftOf(s: AppSettings): SettingsDraft {
  return {
    name: s.detail.name,
    description: s.detail.description,
    icon: { kind: "keep" },
    access: { mode: s.access?.mode ?? "private", userIds: (s.access?.people ?? []).map((p) => p.userId) },
  };
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
/** 一句话介绍按服务端的规则规范化后比较（换行并成空格、去首尾空白） */
export const cleanDescription = (d: string) => d.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();

/** 改了哪几处（改回原样不算） */
export function changedFields(base: SettingsDraft, draft: SettingsDraft): DraftField[] {
  const out: DraftField[] = [];
  if (draft.name.trim() !== base.name) out.push("name");
  if (cleanDescription(draft.description) !== cleanDescription(base.description)) out.push("description");
  if (draft.icon.kind !== "keep") out.push("icon");
  if (draft.access.mode !== base.access.mode || (draft.access.mode === "people" && !sameSet(draft.access.userIds, base.access.userIds))) out.push("access");
  return out;
}

/** 名称的错误（与服务端同一规则）：空、过长、带换行 */
export function nameError(name: string): string | null {
  const v = name.trim();
  if (!v) return t("名称不能为空");
  if (/[\u0000-\u001f\u007f]/.test(v)) return t("名称里不能有换行或控制字符");
  if (Array.from(v).length > APP_NAME_MAX) return t("名称最多 {max} 个字符", { max: APP_NAME_MAX });
  return null;
}

/** 保存前要先挡住的问题（按钮旁写出来）：名称、介绍过长、指定的人一个都没选 */
export function draftProblem(draft: SettingsDraft, fields: DraftField[]): string | null {
  if (fields.includes("name")) {
    const e = nameError(draft.name);
    if (e) return e;
  }
  if (fields.includes("description") && Array.from(cleanDescription(draft.description)).length > APP_DESCRIPTION_MAX) return t("一句话介绍最多 {max} 个字符", { max: APP_DESCRIPTION_MAX });
  if (fields.includes("access") && draft.access.mode === "people" && !draft.access.userIds.length) return t("请至少选一位同事");
  return null;
}

/** PATCH /apps/:ref/settings 的请求体：只带改了的字段 */
export function patchOf(draft: SettingsDraft, fields: DraftField[], baseUpdatedAt: number, notifyMembers: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = { baseUpdatedAt };
  if (fields.includes("name")) body.name = draft.name.trim();
  if (fields.includes("description")) body.description = cleanDescription(draft.description);
  if (fields.includes("icon")) body.icon = draft.icon.kind === "default" ? null : draft.icon;
  if (fields.includes("access"))
    body.access = { mode: draft.access.mode, ...(draft.access.mode === "people" ? { userIds: draft.access.userIds } : {}), ...(draft.access.mode === "workspace" ? { notifyMembers } : {}) };
  return body;
}

/**
 * 谁能用的变化：widen = 让更多人能用（先确认，docs/ui-patterns.md「设置的命名、依赖与后果」第 6 条），
 * narrow = 让已经能用的人打不开（会让已有的安装失效，也先确认）；same = 没变或只换了指定的人里的几位
 */
export function accessChange(from: AppAccessMode, to: AppAccessMode): "widen" | "narrow" | "same" {
  if (from === to) return "same";
  const rank: Record<AppAccessMode, number> = { private: 0, people: 1, workspace: 2 };
  return rank[to] > rank[from] ? "widen" : "narrow";
}

/** 预览：草稿里的图标（新选的）→ 显示用的地址；keep 用现在的，default 用 undefined（AppIcon 画首字） */
export function previewIconUrl(icon: IconDraft, current: string | undefined): string | undefined {
  if (icon.kind === "keep") return current;
  if (icon.kind === "default") return undefined;
  if (icon.kind === "image") return icon.data;
  return appIconDataUrl(icon);
}

/** 版本这一行的标题：发布时写的改动说明 → 回滚说明 → 发布时间 */
export function versionTitle(v: Pick<AppVersion, "changes" | "note" | "publishedAt">): string {
  if (v.changes?.trim()) return v.changes.trim();
  const m = /^rollback:v(\d+)$/.exec(v.note ?? "");
  if (m) return t("回到 v{version} 的内容", { version: m[1] });
  return t("发布于 {time}", { time: formatListTime(v.publishedAt) });
}

/** 「有 N 处修改还没保存」 */
export const unsavedLabel = (n: number) => (n === 1 ? t("有 1 处修改还没保存") : t("有 {n} 处修改还没保存", { n }));

export type MoreAction = "template" | "list" | "uninstall";
/**
 * 「更多」一块的操作（原来应用栏 ⋯ 菜单 / 「设置与权限」对话框里的管理操作）：存为团队模板（能编辑、有源码、工作空间不是查看者）、
 * 上架到应用商店（平台管理员、本空间的应用）、卸载（装了的人——只读安装者也要能卸载）。没有的不显示。
 */
export function moreActions(
  d: { source: string; canEdit: boolean; hasSource: boolean; available: boolean; install: { installed: boolean } },
  o: { isPlatformAdmin: boolean; canEditWorkspace: boolean },
): { action: MoreAction; label: string }[] {
  const ws = d.source === "workspace";
  return [
    ...(ws && d.canEdit && d.hasSource && o.canEditWorkspace ? [{ action: "template" as const, label: t("存为团队模板…") }] : []),
    ...(ws && o.isPlatformAdmin && d.available ? [{ action: "list" as const, label: t("上架到应用商店") }] : []),
    ...(d.install.installed ? [{ action: "uninstall" as const, label: t("卸载") }] : []),
  ];
}
