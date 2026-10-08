import type { Workspace } from "../../shared/types";
import { t } from "@/lib/i18n";

export type Role = Workspace["role"];
/** 新建、修改配置与共享内容：编辑者以上（K-23：成员只能使用） */
export const canEdit = (role: Role) => role === "owner" || role === "editor";
/** 使用：发起会话、运行 Agent、处理自己会话里的确认、整理自己的产出——除了查看者都可以 */
export const canRun = (role: Role) => role !== "viewer";
export const isOwner = (role: Role) => role === "owner";
export const ROLE_LABEL: Record<Role, string> = { owner: t("所有者"), editor: t("编辑者"), member: t("role::成员"), viewer: t("查看者") };
