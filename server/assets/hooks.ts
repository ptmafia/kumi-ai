// 彻底删除资产时各类型的清理（docs/superpowers/specs/2026-10-07-asset-model-design.md §3）。
// 由 server/api.ts 在启动时导入一次完成登记；资产层（repo.ts）不直接依赖这些业务模块，避免循环引用。
import { In, IsNull, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Sessions, TableRows } from "../db/entities.ts";
import { fail, type Context } from "../store";
import { removeSkillFiles } from "../skills";
import { unpublishApp } from "../studio/cloudflare-publish";
import { refOf, removeAppEverywhere } from "../studio/apps/installs";
import { closeSessionHarness } from "../studio/registry";
import { deleteSessionStorage } from "../studio/sessions";
import { deleteSessionUploads } from "../studio/uploads";
import { destroySessionSandbox } from "../studio/sandbox";
import { onPurge, purgeAsset } from "./repo";

const sys = (ctx: Context): Context => ({ ...ctx, role: "owner", system: true });

/** 会话：harness、正文、附件、沙箱，最后删会话行（运行、事件随外键级联） */
onPurge("conversation", async (ctx, a) => {
  // 原子地占住会话锁再清理：与起跑同一条互斥语句（UPDATE … WHERE activeRun IS NULL）——
  // 先检查再删会在两步之间插进一次起跑，把正在运行的会话删掉
  const s = await repo(Sessions).findOneBy({ id: a.id, workspaceId: ctx.workspaceId });
  if (s) {
    const locked = await repo(Sessions).update({ id: a.id, workspaceId: ctx.workspaceId, activeRun: IsNull() }, { activeRun: `deleting:${a.id}` });
    if (!locked.affected) fail(409, a.summary?.agentId && ctx.userId ? "请先停止这个 Agent 的运行" : "请先停止当前运行");
  }
  await closeSessionHarness(ctx.workspaceId, a.id);
  await deleteSessionStorage(ctx, a.id);
  await deleteSessionUploads(ctx, a.id);
  await destroySessionSandbox(ctx, a.id);
  await repo(Sessions).delete({ id: a.id, workspaceId: ctx.workspaceId });
});

/**
 * Agent：先确认没有在跑的会话（有就 409，什么都不动），再删它的全部会话与 Agent 级记忆。
 * 会话按「删除会话」的同一条路径清理（正文、附件、沙箱）。
 */
onPurge("agent", async (ctx, a) => {
  if (await repo(Sessions).existsBy({ workspaceId: ctx.workspaceId, agentId: a.id, activeRun: Not(IsNull()) })) fail(409, "请先停止这个 Agent 的运行");
  // 逐个会话清理时每个都原子地占住会话锁（conversation 钩子）：期间有会话起跑就 409，Agent 保留
  const sessions = await repo(Sessions).find({ where: { workspaceId: ctx.workspaceId, agentId: a.id }, select: { id: true } });
  for (const s of sessions) {
    try {
      if (await repo(Assets).existsBy({ id: s.id, workspaceId: ctx.workspaceId })) await purgeAsset(sys(ctx), s.id);
      else if (!(await repo(Sessions).delete({ id: s.id, workspaceId: ctx.workspaceId, activeRun: IsNull() })).affected) fail(409, "请先停止这个 Agent 的运行");
    } catch (e) {
      if ((e as { status?: number }).status === 409) fail(409, "请先停止这个 Agent 的运行");
      throw e;
    }
  }
  const memories = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: "memory" }, select: { id: true, summary: true } });
  for (const m of memories) {
    let agentId = "";
    try {
      agentId = JSON.parse(m.summary || "{}").agentId ?? "";
    } catch {
      /* 坏数据跳过 */
    }
    if (agentId === a.id) await purgeAsset(sys(ctx), m.id);
  }
});

onPurge("skill", async (ctx, a) => {
  removeSkillFiles(ctx, a.id);
});

/** 已发布的应用：先在 Cloudflare 上下线（墓碑），再删记录；下线失败就不删，免得留下没人管的线上应用 */
onPurge("app", async (ctx, a) => {
  if (!a.data?.unpublishedAt) await unpublishApp(sys(ctx), a.id);
  await removeAppEverywhere(ctx.workspaceId, refOf(a.id));
});

onPurge("table", async (_ctx, a) => {
  if (a.locatorId) await repo(TableRows).delete({ tableId: a.locatorId });
});

void In;
