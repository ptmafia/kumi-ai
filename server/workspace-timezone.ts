/**
 * 工作空间的时区（演示主线缺陷 5：新工作空间的公共本体时区默认 UTC，「每天 9 点」实际是北京 17:00）。
 *   - 建工作空间时记下创建者浏览器的时区（请求头 x-time-zone）；没带的（脚本、旧客户端）在所有者第一次打开时补上；
 *   - 新建的公共本体按它设时区；自动化、自动规则、提醒汇总都按工作空间时区（= 公共本体的时区，没有公共本体时用这里记的）；
 *   - 工作空间设置 → Kumi 助手里可改（同时改公共本体的时区）。
 */
import { repo } from "./db/data-source.ts";
import { Workspaces } from "./db/entities.ts";
import type { Context } from "./store";

export const validTimeZone = (tz: unknown): tz is string => {
  if (typeof tz !== "string" || !tz.trim() || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

async function settingsOf(workspaceId: string): Promise<Record<string, unknown>> {
  const row = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  try {
    return JSON.parse(row?.settings || "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** 工作空间记下的时区（没有返回 null） */
export async function storedWorkspaceTimezone(workspaceId: string): Promise<string | null> {
  const tz = (await settingsOf(workspaceId)).timezone;
  return validTimeZone(tz) ? tz : null;
}

/** 记下工作空间的时区（不合法的忽略） */
export async function setStoredWorkspaceTimezone(workspaceId: string, tz: string): Promise<void> {
  if (!validTimeZone(tz)) return;
  const prev = await settingsOf(workspaceId);
  await repo(Workspaces).update({ id: workspaceId }, { settings: JSON.stringify({ ...prev, timezone: tz }) });
  // 各节点按工作空间缓存的时区（落地页信标按天聚合用）：经跨节点失效通道清掉
  const { invalidate } = await import("./cluster/invalidate.ts");
  void invalidate("ws-tz", workspaceId);
}

/** 工作空间时区：公共本体的时区 → 工作空间记下的 → UTC */
export async function workspaceTimezone(workspaceId: string): Promise<string> {
  const { coreRow, ontologyData } = await import("./ontology/defs.ts");
  const { getAsset } = await import("./assets/repo");
  const row = await coreRow({ workspaceId });
  if (row && !row.deletedAt) {
    try {
      const a = await getAsset({ workspaceId, userId: "system", role: "owner", system: true }, row.id, { kinds: ["ontology"] });
      const tz = ontologyData(a).settings?.timezone;
      if (validTimeZone(tz)) return tz;
    } catch {
      /* 读不到按工作空间记下的 */
    }
  }
  return (await storedWorkspaceTimezone(workspaceId)) ?? "UTC";
}

/**
 * 所有者打开工作空间时（bootstrap）：工作空间还没记时区（脚本建的、旧客户端建的）就记下他浏览器的时区；
 * 公共本体还是空的（没有类型、没发布过）而且时区还是默认的 UTC 时，一起改成这个时区。已经记过的不动（之后在设置里改）。
 */
export async function adoptCreatorTimezone(ctx: Context, tz: string | undefined): Promise<void> {
  if (ctx.role !== "owner" || ctx.apiKeyId || !validTimeZone(tz)) return;
  if (await storedWorkspaceTimezone(ctx.workspaceId)) return;
  await setStoredWorkspaceTimezone(ctx.workspaceId, tz);
  await syncEmptyCoreTimezone(ctx, tz);
}

/** 公共本体还是空的、时区还是默认 UTC：改成 tz（建工作空间时公共本体可能已经按 UTC 建好了） */
async function syncEmptyCoreTimezone(ctx: Context, tz: string): Promise<void> {
  const { coreRow, getOntology, ontologyData, patchOntology } = await import("./ontology/defs.ts");
  const row = await coreRow(ctx);
  if (!row || row.deletedAt) return;
  const sys: Context = { ...ctx, system: true };
  const d = ontologyData(await getOntology(sys, "core"));
  if (d.v || (d.draft?.types?.length ?? 0) > 0 || (d.settings?.timezone && d.settings.timezone !== "UTC")) return;
  await patchOntology(sys, "core", { settings: { timezone: tz } as never });
}

/** 工作空间设置里改时区：记下，并改公共本体的时区（有公共本体时；自动化、规则、指标切日期都按它） */
export async function changeWorkspaceTimezone(ctx: Context, tz: string): Promise<string> {
  if (!validTimeZone(tz)) {
    const { fail } = await import("./store");
    fail(400, "时区不对：要写成 Asia/Shanghai 这样的时区名");
  }
  await setStoredWorkspaceTimezone(ctx.workspaceId, tz);
  const { coreRow, patchOntology } = await import("./ontology/defs.ts");
  const row = await coreRow(ctx);
  if (row && !row.deletedAt) await patchOntology({ ...ctx, system: true }, "core", { settings: { timezone: tz } as never });
  return tz;
}
