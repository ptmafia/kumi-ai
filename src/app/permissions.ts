import type { Workspace } from "../../shared/types";
import { t } from "@/lib/i18n";

export type Role = Workspace["role"];
export const canEdit = (role: Role) => role !== "viewer";
export const isOwner = (role: Role) => role === "owner";
export const ROLE_LABEL: Record<Role, string> = { owner: t("所有者"), editor: t("编辑者"), viewer: t("查看者") };
