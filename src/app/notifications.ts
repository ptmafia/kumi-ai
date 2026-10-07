/** 站内通知（docs/superpowers/specs/2026-10-07-asset-governance-design.md §9.5）：类型、文案与去处，全部是纯函数。 */
import { t } from "@/lib/i18n";
import { assetRoute } from "./assetRoute";
import type { Route } from "./routes";

export type NotificationItem = {
  id: string;
  kind: "share" | "transfer" | "handover";
  actorName: string;
  assetId: string | null;
  assetAvailable: boolean;
  data: { name?: string; assetKind?: string; permission?: string; count?: number; viaLink?: boolean };
  createdAt: number;
  read: boolean;
};
export type NotificationPage = { items: NotificationItem[]; nextCursor: string | null };

const PERMISSION_LABEL: Record<string, string> = { view: t("可查看"), edit: t("可编辑"), manage: t("可管理") };

/** 一条通知的正文。名字缺失时（账号已删除、旧数据）给一个不突兀的说法 */
export function notificationText(n: Pick<NotificationItem, "kind" | "actorName" | "data">): string {
  const actor = n.actorName || t("有人");
  const name = n.data.name || t("未命名");
  const count = Number(n.data.count) || 0;
  switch (n.kind) {
    case "share": {
      const permission = PERMISSION_LABEL[n.data.permission ?? ""];
      return permission ? t("{actor} 与你分享了「{name}」（{permission}）", { actor, name, permission }) : t("{actor} 与你分享了「{name}」", { actor, name });
    }
    case "transfer":
      return count > 1
        ? t("{actor} 把「{name}」连同其中 {n} 项内容转给了你", { actor, name, n: count - 1 })
        : t("{actor} 把「{name}」的所有权转给了你", { actor, name });
    case "handover":
      return count === 1 ? t("{actor} 把 {name} 名下的 1 个资产交接给了你", { actor, name }) : t("{actor} 把 {name} 名下的 {n} 个资产交接给了你", { actor, name, n: count });
    default:
      return t("{actor} 有一条新动态", { actor });
  }
}

/** 点开去哪：有资产且还在的去资产；离职交接没有单个资产，去资产库「我的」 */
export function notificationTarget(n: Pick<NotificationItem, "kind" | "assetId" | "assetAvailable" | "data">): Route | null {
  if (n.kind === "handover") return { name: "assets" };
  if (!n.assetId || !n.assetAvailable) return null;
  return assetRoute(n.data.assetKind, n.assetId);
}

/** 未读角标：超过 99 显示 99+ */
export const badgeText = (n: number) => (n > 99 ? "99+" : String(n));
