// 清掉升级前装进工作空间的内置技能副本（走查 2026-10-15 P3-6）。内置技能现在不落库（builtin-skills.ts），旧版每次运行开始前
// 往工作空间写一份同名技能资源，技能页里就多出「新建 Agent」「接入 MCP」这些用户没建过的技能。
// 与 kumi-migrate.ts 同一做法：要用资产层（purgeAsset 的钩子删技能文件目录与附带工具、闭包表、版本、授权），迁移里拿不到，
// 所以放在服务启动时幂等执行；sqlite / pg 都只走 TypeORM 仓库，不写方言 SQL。
//
// 只删「系统装的、没被人动过的」，判断依据：
//   1. 名字在内置清单里（ALL_BUILTIN_SKILL_NAMES），且 frontmatter.metadata.builtin = "true"——只有系统安装会写这个标记：
//      上传 / create_skill 会剥掉它，也不能用内置技能名上传（server/skills.ts），所以用户自己的技能不会命中；
//   2. 内容用户改不了（内置技能名不能上传覆盖），能「动」它的只有资产层操作，下面任一项成立就算动过、保留：
//      - 挂了工具（工具的 skillId 指向它）；
//      - 单独授权给了别人（asset_grants 有行）或建过分享链接（asset_links 有行）；
//      - 放进了目录（parentId 不为空）。
// 删除前把各 Agent 配置 skillIds 里指向它的 id 摘掉（老配置勾过内置技能；不摘的话之后保存那个 Agent 会因引用不存在而失败）。
// 只改当前配置（asset_agents.config），历史版本快照不改（与迁移 AppCreatorSwitch 一致）。
import "../assets/hooks.ts";
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetAgents, AssetGrants, AssetLinks, Assets } from "../db/entities.ts";
import { getAsset, purgeAsset, workspaceOwner } from "../assets/repo";
import { resources, type Context } from "../store";
import { ALL_BUILTIN_SKILL_NAMES, isBuiltinSkillRecord } from "../../shared/builtin-skills.ts";
import { log } from "../log.ts";

const sysCtx = async (workspaceId: string): Promise<Context> => ({ workspaceId, userId: await workspaceOwner(workspaceId), role: "owner", system: true });

/** 清理全部工作空间；返回删了几个。可重复执行（第二次 removed = 0） */
export async function cleanupInstalledBuiltinSkills(): Promise<{ removed: number; kept: number }> {
  const rows = await repo(Assets).find({ where: { kind: "skill", name: In([...ALL_BUILTIN_SKILL_NAMES]) }, select: { id: true, workspaceId: true, parentId: true } });
  if (!rows.length) return { removed: 0, kept: 0 };
  const ids = rows.map((r) => r.id);
  const granted = new Set((await repo(AssetGrants).find({ where: { assetId: In(ids) }, select: { assetId: true } })).map((g) => g.assetId));
  const linked = new Set((await repo(AssetLinks).find({ where: { assetId: In(ids) }, select: { assetId: true } })).map((g) => g.assetId));
  let removed = 0;
  let kept = 0;
  const byWs = new Map<string, typeof rows>();
  for (const r of rows) byWs.set(r.workspaceId, [...(byWs.get(r.workspaceId) ?? []), r]);
  for (const [workspaceId, list] of byWs) {
    const ctx = await sysCtx(workspaceId);
    const withTools = new Set((await resources(ctx, "tool")).map((t) => (t.data as { skillId?: unknown })?.skillId).filter((x): x is string => typeof x === "string"));
    const doomed: string[] = [];
    for (const r of list) {
      const a = await getAsset(ctx, r.id, { includeDeleted: true }).catch(() => null);
      if (!a || !isBuiltinSkillRecord({ name: a.name, data: a.data })) continue;
      if (r.parentId || granted.has(r.id) || linked.has(r.id) || withTools.has(r.id)) {
        kept++;
        continue;
      }
      doomed.push(r.id);
    }
    if (!doomed.length) continue;
    await unbindFromAgents(workspaceId, new Set(doomed));
    for (const id of doomed) {
      try {
        await purgeAsset(ctx, id);
        removed++;
      } catch (e) {
        log.warn("清理内置技能旧副本失败", { workspaceId, id, err: e instanceof Error ? e.message : String(e) });
      }
    }
  }
  return { removed, kept };
}

/** 把这些技能 id 从工作空间里各 Agent 的 skillIds 摘掉（只改当前配置） */
async function unbindFromAgents(workspaceId: string, skillIds: Set<string>): Promise<void> {
  const agents = await repo(Assets).find({ where: { workspaceId, kind: "agent" }, select: { id: true, locatorId: true } });
  const locators = agents.map((a) => a.locatorId).filter((x): x is string => !!x);
  if (!locators.length) return;
  for (const row of await repo(AssetAgents).find({ where: { id: In(locators) } })) {
    let cfg: { skillIds?: unknown };
    try {
      cfg = JSON.parse(row.config);
    } catch {
      continue;
    }
    if (!Array.isArray(cfg?.skillIds) || !cfg.skillIds.some((x) => skillIds.has(x as string))) continue;
    cfg.skillIds = cfg.skillIds.filter((x) => !skillIds.has(x as string));
    await repo(AssetAgents).update({ id: row.id }, { config: JSON.stringify(cfg) });
  }
}
