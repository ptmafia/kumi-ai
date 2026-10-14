/** 应用的前端纯逻辑（spec 2026-10-06 §6）：探索页分组、授权判断。 */
import type { AppDetail, AppSummary } from "../../../shared/types";
import type { AppTab } from "@/app/routes";
import { t } from "@/lib/i18n";

// 第一个页签叫「探索」，与页面标题、侧栏的「探索应用」一致（UX 审查 #27）
export const APP_TAB_LABEL: Record<AppTab, string> = { discover: t("apps-tab::探索"), mine: t("apps::我的"), installed: t("已安装") };

/** 推荐 = 应用商店 + 同空间别人分享的；我的 = 我创建的；已安装 = 我装过的（含已不可用的，方便卸载） */
export function appsForTab(list: AppSummary[], tab: AppTab): AppSummary[] {
  if (tab === "mine") return list.filter((a) => a.mine);
  if (tab === "installed") return list.filter((a) => a.installed);
  return discoverSections(list).flatMap((s) => s.apps);
}

/** 推荐页的两块：平台精选的应用商店、同空间成员分享的。空的块不出现。 */
export function discoverSections(list: AppSummary[]): { title: string; apps: AppSummary[] }[] {
  return [
    { title: t("应用商店"), apps: list.filter((a) => a.source === "store" && a.available) },
    { title: t("工作空间分享"), apps: list.filter((a) => a.source === "workspace" && !a.mine && a.visibility !== "private" && a.available) },
  ].filter((s) => s.apps.length > 0);
}

/** 打开应用前要先过授权页：没装、新版多申请了权限、有插槽没绑定、或工具 / 出网主机变了 */
export function needsConsent(d: Pick<AppDetail, "install">): boolean {
  return !d.install.installed || d.install.pendingScopes.length > 0 || d.install.unboundSlots.length > 0 || !!d.install.toolsChanged;
}

/** 拖动排序：把 dragging 挪到 target 前面；target 为 null 表示挪到末尾 */
export function reorderRefs<T extends string>(refs: T[], dragging: T, target: T | null): T[] {
  if (dragging === target) return refs;
  const rest = refs.filter((r) => r !== dragging);
  const i = target === null ? rest.length : rest.indexOf(target);
  rest.splice(i < 0 ? rest.length : i, 0, dragging);
  return rest;
}

/** 能在应用页一键补上的权限（与服务端 server/engine/apps/manifest.ts 的 KNOWN_SCOPES 一致，tests/apps-frontend.test.ts 守着） */
export const DECLARABLE_SCOPES = ["user.read", "data.user", "data.shared", "assets.read", "assets.write"] as const;

/** 应用调用时缺的权限（服务端 403 permission_denied 的 details） */
export type DeniedScope = { scope: string; label: string; declared: boolean };

/**
 * 缺权限时给使用者的下一步（走查周报助手：只报错没有出路）：
 *   grant     应用申请了，只是你没授予（撤销过 / 新版本待确认）→ 一键授予
 *   declare   应用没申请、你能编辑这个应用、是能直接补的权限 → 一键补上申请并授予自己
 *   iterate   应用没申请、你能编辑，但要在 kumi-app.json 里另外声明（插槽、本体、集成）→ 让 Kumi 修好
 *   ask_owner 应用没申请、你不能编辑 → 告诉你找谁
 */
export function permissionFixFor(d: Pick<AppDetail, "source" | "canEdit">, denied: DeniedScope, canEditWorkspace: boolean): "grant" | "declare" | "iterate" | "ask_owner" {
  if (denied.declared) return "grant";
  if (d.source !== "workspace" || !d.canEdit || !canEditWorkspace) return "ask_owner";
  return (DECLARABLE_SCOPES as readonly string[]).includes(denied.scope) ? "declare" : "iterate";
}
