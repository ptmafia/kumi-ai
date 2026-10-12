// 工作空间默认模型（走查 K-03）：工作空间设置里的 defaultProviderId，所有者在「工作空间设置 → 模型连接」里设。
// 选取规则与前端共用 shared/default-model.ts：设了且还在就用它，否则最早建的、有密钥的连接，都没有就是演示模型。
// 原应用搭建 Agent、原集成搭建 Agent建出来（或还在用演示模型）时都用它。
import { repo } from "./db/data-source.ts";
import { Workspaces } from "./db/entities.ts";
import { pickDefaultProvider } from "../shared/default-model.ts";
import type { Resource } from "../shared/types.ts";
import { resources, type Context } from "./store";

const settingsOf = (raw: string | null | undefined): Record<string, unknown> => {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
};

export async function storedDefaultProviderId(workspaceId: string): Promise<string | null> {
  const row = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  const id = settingsOf(row?.settings).defaultProviderId;
  return typeof id === "string" && id ? id : null;
}

/** 当前工作空间的默认模型连接；没有可用的连接时返回 undefined（演示模型） */
export async function workspaceDefaultProvider(ctx: Context): Promise<Resource | undefined> {
  return pickDefaultProvider(await resources(ctx, "provider"), await storedDefaultProviderId(ctx.workspaceId)) ?? undefined;
}

/** 设置（providerId = null 时清空，回到「第一个有密钥的连接」） */
export async function setDefaultProviderId(workspaceId: string, providerId: string | null): Promise<void> {
  const row = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  const { defaultProviderId: _old, ...rest } = settingsOf(row?.settings);
  await repo(Workspaces).update({ id: workspaceId }, { settings: JSON.stringify(providerId ? { ...rest, defaultProviderId: providerId } : rest) });
}
