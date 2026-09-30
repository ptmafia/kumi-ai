import type { Workspace } from "../../shared/types";

export type Role = Workspace["role"];
export const canEdit = (role: Role) => role !== "viewer";
export const isOwner = (role: Role) => role === "owner";
export const ROLE_LABEL: Record<Role, string> = { owner: "所有者", editor: "编辑者", viewer: "查看者" };
