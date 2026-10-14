// 工具并进技能（一致性审查附录 A-10；设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md 用户拍板第 7 条）。
// 「连接与能力 → 工具」页签去掉：自定义工具（type = http）以「技能附带的工具」存在——工具数据上记 skillId，界面在技能详情里管；
// 内置工具（指标计算器、当前时间、示例营销指标）在技能页签的「内置工具」组里。运行时不变：工具照旧按工具资源编译，
// Kumi 关掉一个技能时前端一并关掉它附带的工具，Agent 绑定 / 解绑技能时一并绑定 / 解绑（src/features/connections/skills/skillTools.ts）。
//
// 迁移方式（系统未上线，不做向前兼容，只做一次性数据迁移）：服务启动时幂等执行——每个工作空间里还没归到技能下的自定义工具，
// 归进一个新建的技能「自定义工具」（custom-tools；技能正文写明它们从哪来、怎么用），并让绑定过这些工具的 Agent 同时绑定这个技能。
// 已经有 skillId 的工具不再动；没有自定义工具的工作空间不建技能。
import { repo } from "../db/data-source.ts";
import { Memberships, Workspaces } from "../db/entities.ts";
import { log } from "../log.ts";
import { workspaceOwner } from "../assets/repo";
import { resources, transaction, updateResource, type Context } from "../store";
import { lockTree } from "../assets/paths";
import { importSkill } from "../skills";
import { ownerLocale } from "./kumi.ts";
import type { AgentConfig } from "../../shared/types.ts";
import type { Locale } from "../../shared/i18n/index.ts";

/** 迁过来的工具归在这个技能下（标识；显示名是正文的一级标题） */
export const MIGRATED_TOOLS_SKILL = "custom-tools";

// i18n-ignore：技能正文按工作空间所有者的语言写一份（与 server/seed.ts 的示例技能同一做法），不走界面字典
const SKILL_MD: Record<Locale, string> = {
  zh: `---
name: ${MIGRATED_TOOLS_SKILL}
description: 团队原来单独添加的接口工具。需要调用这些接口取数或操作时使用。
---
# 自定义工具

这些工具原来单独列在「连接与能力 → 工具」里，现在附带在这个技能下：技能可用时，它们也可用。

- 调用前先确认用途和参数，写操作要先请用户确认。
- 在技能详情里可以查看、修改每个工具；不再需要的可以删除。
`,
  en: `---
name: ${MIGRATED_TOOLS_SKILL}
description: API tools the team added on their own before. Use them when you need to call these endpoints to fetch data or take an action.
---
# Custom tools

These tools used to be listed on their own under "Connections → Tools". They now come with this skill: when the skill is available, so are they.

- Check the purpose and parameters before calling one, and ask the user to confirm write actions first.
- You can view and edit each tool in the skill's details, and delete the ones you no longer need.
`,
  ja: `---
name: ${MIGRATED_TOOLS_SKILL}
description: チームが以前に個別に追加した API ツールです。これらのエンドポイントでデータを取得したり操作したりするときに使います。
---
# カスタムツール

これらのツールは以前「接続と機能 → ツール」に個別に並んでいましたが、今はこのスキルに付属しています。スキルが使えるとき、ツールも使えます。

- 呼び出す前に用途とパラメーターを確認し、書き込み操作はユーザーに確認してから実行してください。
- スキルの詳細で各ツールを確認・変更でき、不要なものは削除できます。
`,
};

const sysCtx = async (workspaceId: string): Promise<Context> => ({ workspaceId, userId: await workspaceOwner(workspaceId), role: "owner", system: true });

/**
 * 一个工作空间：把还没归到技能下的自定义工具归进「自定义工具」技能，并补绑 Agent。返回迁了几个工具。
 * 整段在工作空间锁内（transaction + lockTree）：多实例同时启动时只有一个建技能、迁工具，另一个等它提交后看到已迁完。
 * 补绑按结果判（不按这次迁了哪些）：绑了已归入该技能的工具、却没绑该技能的 Agent 都补上——上次迁到一半（工具已归入、
 * Agent 还没补绑）时再跑一次能补齐。
 */
export async function migrateWorkspaceTools(workspaceId: string): Promise<number> {
  const ctx = await sysCtx(workspaceId);
  const locale = await ownerLocale(workspaceId);
  return transaction(async () => {
    await lockTree(workspaceId);
    const tools = await resources(ctx, "tool");
    const loose = tools.filter((t) => t.data?.type !== "builtin" && !t.data?.skillId);
    let skill = (await resources(ctx, "skill")).find((s) => s.name === MIGRATED_TOOLS_SKILL);
    if (!skill && !loose.length) return 0;
    if (!skill) skill = await importSkill(ctx, "SKILL.md", Buffer.from(SKILL_MD[locale]));
    const skillId = skill.id;
    for (const t of loose) await updateResource(ctx, t.id, t.name, { ...t.data, skillId });
    // 绑定了归入这个技能的工具、却没绑这个技能的 Agent 同时绑定它：之后在编辑页解绑技能时，工具跟着一起解绑
    const inSkill = new Set([...tools.filter((t) => t.data?.skillId === skillId), ...loose].map((t) => t.id));
    for (const a of await resources(ctx, "agent")) {
      const cfg = a.data as AgentConfig;
      if (cfg?.system === "kumi") continue;
      if (!(cfg?.toolIds ?? []).some((id) => inSkill.has(id)) || (cfg.skillIds ?? []).includes(skillId)) continue;
      await updateResource(ctx, a.id, a.name, { ...cfg, skillIds: [...(cfg.skillIds ?? []), skillId] });
    }
    return loose.length;
  });
}

/** 服务启动时：每个有所有者的工作空间迁一遍（幂等）。返回迁了几个工具 */
export async function migrateToolsIntoSkills(): Promise<number> {
  const all = (await repo(Workspaces).find({ select: { id: true } })).map((w) => w.id);
  let n = 0;
  for (const id of all) {
    if (!(await repo(Memberships).existsBy({ workspaceId: id, role: "owner" }))) continue;
    try {
      n += await migrateWorkspaceTools(id);
    } catch (e) {
      log.warn("工具并进技能失败", { workspaceId: id, err: e });
    }
  }
  if (n) log.info("已把自定义工具归进技能「自定义工具」", { count: n });
  return n;
}
