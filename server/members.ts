// 成员角色（K-15）：所有者改别人的角色、把所有者身份转让给另一位成员。
// 规则：只有所有者能做；不能改自己的角色（交出所有者身份用转让，避免误把自己降级后再也改不回来）；工作空间至少保留一位所有者。
// 降级后对方创建的 API Key 按「Key 的角色与成员当前角色取较低」生效（server/store.ts contextForApiKey），不用另外改 Key。
// 读改写在事务里、锁住工作空间行：两位所有者同时互相降级时不会变成没有所有者。
import { repo } from "./db/data-source.ts";
import { Memberships, Workspaces } from "./db/entities.ts";
import { fail, requireOwner, transaction, type Context } from "./store";
import { checkEditorSeat, checkMemberSlot } from "./billing/limits.ts";
import { lockTree } from "./assets/paths";
import { notify } from "./assets/notifications";

export type Role = Context["role"];
export const ROLES: Role[] = ["owner", "editor", "member", "viewer"];

async function memberRole(workspaceId: string, userId: string): Promise<Role> {
  const m = await repo(Memberships).findOneBy({ workspaceId, userId });
  if (!m) fail(404, "这个用户不是当前工作空间的成员");
  return m!.role as Role;
}

/** 改成员角色。返回前后角色；没有变化时不写库、不发通知（changed=false，调用方据此决定是否记审计）。 */
export async function changeMemberRole(ctx: Context, userId: string, role: Role): Promise<{ role: Role; previous: Role; changed: boolean }> {
  requireOwner(ctx);
  if (!ROLES.includes(role)) fail(400, "角色只能是所有者、编辑者、成员或查看者");
  if (userId === ctx.userId) fail(400, "不能修改自己的角色；要交出所有者身份，请用「转让所有者身份」");
  const r = await transaction(async () => {
    await lockTree(ctx.workspaceId);
    const previous = await memberRole(ctx.workspaceId, userId);
    if (previous === role) return { role, previous, changed: false };
    if (previous === "owner" && (await repo(Memberships).countBy({ workspaceId: ctx.workspaceId, role: "owner" })) <= 1) fail(400, "工作空间至少要有一位所有者");
    // 套餐（计费 B4，设计 6.4）：升为编辑者 / 所有者占一个编辑者席位，降为成员 / 查看者占一个成员名额（免费版最多 5 人）
    const seat = (r: Role) => r === "owner" || r === "editor";
    if (seat(role) && !seat(previous)) await checkEditorSeat(ctx.workspaceId);
    if (!seat(role) && seat(previous)) await checkMemberSlot(ctx.workspaceId);
    await repo(Memberships).update({ workspaceId: ctx.workspaceId, userId }, { role });
    return { role, previous, changed: true };
  });
  if (r.changed) await notify({ workspaceId: ctx.workspaceId, userId, actorId: ctx.userId, kind: "role", assetId: null, data: { role: r.role, previous: r.previous } });
  return r;
}

/**
 * 转让所有者身份：对方成为所有者，自己改为编辑者。要输入工作空间名称确认（去掉首尾空格后完全一致）。
 * 对方已经是所有者时不需要转让（请对方把你降级即可）。
 */
export async function transferOwnership(ctx: Context, userId: string, confirmName: string): Promise<{ previous: Role }> {
  requireOwner(ctx);
  if (userId === ctx.userId) fail(400, "不能把所有者身份转让给自己");
  const previous = await transaction(async () => {
    await lockTree(ctx.workspaceId);
    const w = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, name: true } });
    const previous = await memberRole(ctx.workspaceId, userId);
    if (previous === "owner") fail(400, "对方已经是所有者");
    if ((confirmName ?? "").trim() !== (w?.name ?? "").trim()) fail(400, "输入的工作空间名称不一致");
    // 套餐（计费 B5，设计 6.4）：转给成员 / 查看者 = 多一位编辑者（自己从所有者改为编辑者，席位不变），先查席位
    if (previous !== "editor") await checkEditorSeat(ctx.workspaceId);
    await repo(Memberships).update({ workspaceId: ctx.workspaceId, userId }, { role: "owner" });
    await repo(Memberships).update({ workspaceId: ctx.workspaceId, userId: ctx.userId }, { role: "editor" });
    return previous;
  });
  await notify({ workspaceId: ctx.workspaceId, userId, actorId: ctx.userId, kind: "role", assetId: null, data: { role: "owner", previous, transfer: true } });
  return { previous };
}
