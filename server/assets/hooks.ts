// 彻底删除资产时各类型的清理（docs/superpowers/specs/2026-10-07-asset-model-design.md §3）。
// 由 server/api.ts 在启动时导入一次完成登记；资产层（repo.ts）不直接依赖这些业务模块，避免循环引用。
import { IsNull, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, DomainClaims, Domains, FormReports, FormResponses, FormShopifySync, Forms, FormVersions, IntegrationCredentials, LandingPageComponents, LandingPages, LandingPageStats, LandingPageVersions, ModuleMedia, ModuleRevisions, Plans, PlanCandidates, Sessions, TableRows, Workspaces } from "../db/entities.ts";
import { fail, now, transaction, type Context } from "../store";
import { lockTree } from "./paths";
import { assistantSettingsOf } from "../../shared/assistant.ts";
import { removeSkillFiles } from "../skills";
import { unpublishApp } from "../engine/cloudflare-publish";
import { refOf, removeAppEverywhere } from "../engine/apps/installs";
import { closeDurableSession } from "../engine/durable/kumi-run.ts";
import { deleteSessionStorage } from "../engine/sessions";
import { deleteSessionUploads } from "../engine/uploads";
import { deleteSessionReferences } from "../engine/references";
import { deleteSessionReads } from "../engine/session-reads";
import { destroySessionSandbox } from "../engine/sandbox";
import { onPurge, onRestore, onTrash, purgeAsset } from "./repo";
import { onPurgeOntology, onRestoreOntology, onTrashOntology } from "../ontology/defs.ts";
// 图片（file 资产里的图片）：草稿里还用着时不能进回收站——钩子在 server/images/library.ts 里登记（设计 2026-11-19 §3）
import "../images/library.ts";

const sys = (ctx: Context): Context => ({ ...ctx, role: "owner", system: true });

/** 会话进回收站：在运行就不能删（直接删或随目录删都一样）；进回收站后关掉会话 */
onTrash("conversation", async (ctx, a) => {
  const s = await repo(Sessions).findOne({ where: { id: a.id, workspaceId: ctx.workspaceId }, select: { id: true, activeRun: true } });
  if (s?.activeRun) fail(409, "「{name}」正在运行，请先停止", { name: a.name });
  await closeDurableSession(a.id);
});

/** 会话：开着的会话、正文、附件、沙箱，最后删会话行（运行、事件随外键级联） */
onPurge("conversation", async (ctx, a) => {
  // 原子地占住会话锁再清理：与起跑同一条互斥语句（UPDATE … WHERE activeRun IS NULL）——
  // 先检查再删会在两步之间插进一次起跑，把正在运行的会话删掉
  const s = await repo(Sessions).findOneBy({ id: a.id, workspaceId: ctx.workspaceId });
  const lock = `deleting:${a.id}`;
  if (s) {
    // 上一次删除中途失败或进程崩溃留下的删除锁可以接手（清理步骤都是幂等的），否则会话永远删不掉（资产终审 I8）
    if (s.activeRun !== lock) {
      const locked = await repo(Sessions).update({ id: a.id, workspaceId: ctx.workspaceId, activeRun: IsNull() }, { activeRun: lock });
      if (!locked.affected) fail(409, "请先停止这个会话的运行");
    }
  }
  try {
    await closeDurableSession(a.id);
    await deleteSessionStorage(ctx, a.id);
    await deleteSessionUploads(ctx, a.id);
    await deleteSessionReferences(ctx, a.id);
    await destroySessionSandbox(ctx, a.id);
  } catch (e) {
    // 清理失败：放开删除锁，会话保持原样，可以稍后重试
    await repo(Sessions).update({ id: a.id, activeRun: lock }, { activeRun: null }).catch(() => undefined);
    throw e;
  }
  await repo(Sessions).delete({ id: a.id, workspaceId: ctx.workspaceId });
  await deleteSessionReads([a.id]);
});

/**
 * Agent：先确认没有在跑的会话（有就 409，什么都不动），再删它的全部会话与 Agent 级记忆。
 * 会话按「删除会话」的同一条路径清理（正文、附件、沙箱）。
 */
onPurge("agent", async (ctx, a) => {
  // 主助手 Kumi 不能删（purgeAsset 前已由 assertNotPlatformManaged 拦下；这里兜底，系统维护除外）
  if (!ctx.system && (a.data as { system?: unknown } | undefined)?.system === "kumi") fail(403, "Kumi 是工作空间自带的助手，在「工作空间设置 → Kumi 助手」里调整");
  if (await repo(Sessions).existsBy({ workspaceId: ctx.workspaceId, agentId: a.id, activeRun: Not(IsNull()) })) fail(409, "请先停止这个 Agent 的运行");
  // 先把 Agent 标为删除中（deletedAt）：之后不能再基于它新建会话或起跑（读取 Agent 不返回回收站里的资产），
  // 清理期间不会再冒出新会话（资产终审 M5）；任何一步失败都恢复原状，Agent 照常可用
  const wasDeleted = a.deletedAt ?? null;
  await repo(Assets).update({ id: a.id, workspaceId: ctx.workspaceId }, { deletedAt: wasDeleted ?? now() });
  try {
    // 逐个会话清理时每个都原子地占住会话锁（conversation 钩子）：期间有会话起跑就 409，Agent 恢复
    for (let round = 0; round < 3; round++) {
      const sessions = await repo(Sessions).find({ where: { workspaceId: ctx.workspaceId, agentId: a.id }, select: { id: true } });
      if (!sessions.length) break;
      for (const s of sessions) {
        try {
          if (await repo(Assets).existsBy({ id: s.id, workspaceId: ctx.workspaceId })) await purgeAsset(sys(ctx), s.id);
          else if (!(await repo(Sessions).delete({ id: s.id, workspaceId: ctx.workspaceId, activeRun: IsNull() })).affected) fail(409, "请先停止这个 Agent 的运行");
          else await deleteSessionReads([s.id]);
        } catch (e) {
          if ((e as { status?: number }).status === 409) fail(409, "请先停止这个 Agent 的运行");
          throw e;
        }
      }
    }
    if (await repo(Sessions).existsBy({ workspaceId: ctx.workspaceId, agentId: a.id })) fail(409, "这个 Agent 的会话还在清理中，请稍后重试");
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
  } catch (e) {
    await repo(Assets).update({ id: a.id, workspaceId: ctx.workspaceId }, { deletedAt: wasDeleted });
    throw e;
  }
});

onPurge("skill", async (ctx, a) => {
  removeSkillFiles(ctx, a.id);
  // 技能的环境变量与「同意过」的记录（server/skill-env.ts）
  await (await import("../skill-env.ts")).forgetSkillEnv(ctx.workspaceId, a.id);
  // 技能附带的工具（一致性审查附录 A-10：工具并进技能）跟着技能一起删——以删除人的身份：他能管理的工具一起删，
  // 管不了的（别人的工具挂在这个技能上）只摘掉 skillId，留给它的主人（安全复审 L）
  const { resources, updateResource } = await import("../store");
  const attached = (await resources(sys(ctx), "tool")).filter((x) => x.data?.skillId === a.id);
  if (!attached.length) return;
  const mine = ctx.system ? null : new Map((await resources({ ...ctx, trusted: false }, "tool").catch(() => [])).map((t) => [t.id, t.permission]));
  for (const t of attached) {
    if (!mine || mine.get(t.id) === "manage") await purgeAsset(ctx, t.id);
    else {
      const { skillId: _skill, ...rest } = t.data as Record<string, unknown>;
      await updateResource(sys(ctx), t.id, t.name, rest);
    }
  }
});

/** 已发布的应用：先在 Cloudflare 上下线（墓碑），再删记录；下线失败就不删，免得留下没人管的线上应用 */
onPurge("app", async (ctx, a) => {
  if (!a.data?.unpublishedAt) await unpublishApp(sys(ctx), a.id);
  await removeAppEverywhere(ctx.workspaceId, refOf(a.id));
});

/**
 * Kumi 官方模块（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §5）：彻底删除时清掉业务表的全部行、修订与图片登记。
 * 钩子按登记顺序执行：要先下线已发布内容（落地页站点等）、需要读这些行的模块钩子，必须在本文件之前登记（或在这里调用它）。
 */
async function purgeModuleRows(workspaceId: string, assetId: string, own: () => Promise<void>): Promise<void> {
  await transaction(async () => {
    await own();
    await repo(ModuleRevisions).delete({ workspaceId, assetId });
    await repo(ModuleMedia).delete({ workspaceId, ownerAssetId: assetId });
  });
}
onPurge("form", (ctx, a) =>
  purgeModuleRows(ctx.workspaceId, a.id, async () => {
    const ws = ctx.workspaceId;
    await repo(FormResponses).delete({ workspaceId: ws, formId: a.id });
    // 推送到 Shopify 的记录里有填写者邮箱和答案换算出的值，跟表单一起删
    await repo(FormShopifySync).delete({ workspaceId: ws, formId: a.id });
    await repo(FormReports).delete({ workspaceId: ws, formId: a.id });
    await repo(FormVersions).delete({ workspaceId: ws, formId: a.id });
    await repo(Forms).delete({ workspaceId: ws, id: a.id });
    // 落地页里 Kumi 表单组件对它的引用记录
    await repo(LandingPageComponents).delete({ workspaceId: ws, componentId: a.id });
  }),
);
/** 落地页进回收站 = 下线（边缘与 Kumi 托管一致）；恢复后保持未发布 */
onTrash("landing_page", async (ctx, a) => {
  // 有进行中的 A/B 测试（真实访客正被分到两个版本）就不能下线，先停止或推全（server/abtests/service.ts）
  await (await import("../abtests/service.ts")).assertPageHasNoLiveTest(ctx, a.id, a.name);
  await (await import("../landing-pages/publish.ts")).takeDownForTrash(ctx, a.id);
});
onPurge("landing_page", async (ctx, a) => {
  // 有进行中的 A/B 测试先拦下（真实访客还在被分到两个版本）
  const AB = await import("../abtests/service.ts");
  await AB.assertPageHasNoLiveTest(ctx, a.id, a.name);
  // 已发布到边缘的先下线（失败就不删，免得留下没人管的线上页面）；Kumi 托管的随行删除即 404
  await (await import("../landing-pages/publish.ts")).takeDownForPurge(ctx.workspaceId, a.id);
  // 下线成功之后再删它的 A/B 测试（测试的可见范围跟随页面，页面没了测试也没有意义）；下线失败时测试还在，可以重试
  await AB.purgePageAbTests(ctx, a.id);
  await purgeModuleRows(ctx.workspaceId, a.id, async () => {
    const ws = ctx.workspaceId;
    await repo(LandingPageStats).delete({ workspaceId: ws, pageId: a.id });
    await (await import("../landing-pages/blocks.ts")).dropBlockConfig(ws, a.id);
    await repo(LandingPageComponents).delete({ workspaceId: ws, pageId: a.id });
    await repo(LandingPageVersions).delete({ workspaceId: ws, pageId: a.id });
    await repo(LandingPages).delete({ workspaceId: ws, id: a.id });
  });
});

/** 企划（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §5.1、§5.4）：业务表 plans、待采用候选 plan_candidates，连同修订与图片引用 */
onPurge("plan", (ctx, a) =>
  purgeModuleRows(ctx.workspaceId, a.id, async () => {
    await repo(PlanCandidates).delete({ workspaceId: ctx.workspaceId, planId: a.id });
    await repo(Plans).delete({ workspaceId: ctx.workspaceId, id: a.id });
  }),
);
/** 设计规范（同上 §4）：明细与版本随资产删；Logo 等图片的引用登记一起删 */
onPurge("design_spec", async (ctx, a) => {
  await repo(ModuleMedia).delete({ workspaceId: ctx.workspaceId, ownerAssetId: a.id });
});

/**
 * 图片资产（设计 2026-11-19 §3）彻底删除：引用登记留着（字节还要给已发布页面用，保留期回收按 module_media 认），只是不再指向这张图；
 * 草稿里还用着它的页面在页面检查里报图片找不到（MEDIA_MISSING）。
 */
onPurge("file", async (ctx, a) => {
  await repo(ModuleMedia).update({ workspaceId: ctx.workspaceId, fileAssetId: a.id }, { fileAssetId: null });
});

/**
 * Ptengine 档案（设计 2026-11-19 §15.1、§15.2）：被本体用作 Ptengine 数据源时不能直接进回收站（409 profile_in_use，列出依赖）；
 * 彻底删除时连接凭证与续期任务一起删。回收站里的档案代理与取数一律当作不存在，续期照常（恢复后不用重新连接）。
 */
onTrash("ptengine_profile", async (ctx, a, o) => {
  const { assertProfileUnused } = await import("../integrations/ptengine/profiles.ts");
  await assertProfileUnused(ctx, a.id, a.name);
  // 档案下还有域名就拦（设计 2026-11-22-domains §3.8）；同一批一起进回收站的域名不算（删目录时档案与它的域名一起删）
  const { assertProfileHasNoDomains } = await import("../domains/service.ts");
  await assertProfileHasNoDomains(ctx, a.id, a.name, o.batch);
  // 档案下还有投放中的站内触达就拦（进了回收站就停不掉了；server/onsite/service.ts）
  await (await import("../onsite/service.ts")).assertProfileHasNoLiveOnsite(ctx, a.id, a.name);
});
onPurge("ptengine_profile", async (ctx, a) => {
  const { purgeProfileRows } = await import("../integrations/ptengine/profiles.ts");
  await purgeProfileRows(ctx.workspaceId, a.id);
});

/**
 * 客户自定义域名（docs/superpowers/specs/2026-11-22-domains.md §3.2、§3.8）彻底删除：明细与主机名认领一起删（释放主机名），
 * 落地页上对它的引用清掉（回到 Kumi 默认地址）。下面还有已发布页面时进回收站就被拦（server/domains），走到这里的只剩未发布的引用。
 */
onPurge("domain", async (ctx, a) => {
  const ws = ctx.workspaceId;
  // 还持有自定义主机名就先释放（事务外调 Cloudflare；失败就不删），删检测任务
  const { beforePurgeDomain } = await import("../domains/service.ts");
  await beforePurgeDomain(ws, a.id);
  const { assertNoLivePagesLocked } = await import("../domains/service.ts");
  const { queueHostSync, syncHostRoutes } = await import("../domains/routes.ts");
  const held = await repo(DomainClaims).find({ where: { workspaceId: ws, domainId: a.id }, select: { host: true } });
  await transaction(async () => {
    // 锁住域名行再确认没有已发布页面：与落地页发布（同样锁这一行）串行
    await assertNoLivePagesLocked(ws, a.id);
    await repo(LandingPages).update({ workspaceId: ws, domainId: a.id }, { domainId: null, path: null });
    // 先删 domains 行再删认领：检测写认领时锁着 domains 行（server/domains/service.ts claimHost），这里删行要等它提交，
    // 之后删认领的语句能看到它刚插的认领——不会留下孤儿认领
    await repo(Domains).delete({ workspaceId: ws, id: a.id });
    await repo(DomainClaims).delete({ workspaceId: ws, domainId: a.id });
    // 删认领与排路径表同步同一事务提交：提交后路径表的键一定会被删掉（下面先直接同步一次，没写成由任务接着做）
    for (const c of held) await queueHostSync(c.host);
  });
  for (const c of held) await syncHostRoutes(c.host);
});

/** 域名进回收站：下面有已发布页面就拦（409 domain_has_pages）；否则排一次检测去释放主机名。恢复时重新检测（主机名可能已被别人认领） */
onTrash("domain", async (ctx, a, o) => {
  const { beforeTrashDomain } = await import("../domains/service.ts");
  await beforeTrashDomain(ctx, a.id, o.batch);
});
onRestore("domain", async (ctx, a, o) => {
  const { beforeRestoreDomain } = await import("../domains/service.ts");
  await beforeRestoreDomain(ctx, a.id, o.batch);
});

/**
 * A/B 测试（计划 2026-11-22-ptengine-native Task 19）：进行中的（发布中 / 测试中 / 推全中）不能进回收站、不能彻底删除（先停止）；
 * 进回收站让出这一页（同一页同时只能有一个没结束的测试），恢复时这一页又有了别的测试就拒绝；彻底删除时明细与版本 B 的修订一起删。
 */
onTrash("ab_test", async (ctx, a) => {
  await (await import("../abtests/service.ts")).beforeTrashAbTest(ctx, a.id);
});
onRestore("ab_test", async (ctx, a) => {
  await (await import("../abtests/service.ts")).beforeRestoreAbTest(ctx, a.id);
});
onPurge("ab_test", async (ctx, a) => {
  await (await import("../abtests/service.ts")).purgeAbTestRows(ctx, a.id);
});

/**
 * 站内触达（计划 2026-11-22-ptengine-native Task 26，设计 §9.13）：发布中 / 已排期 / 投放中 / 更新投放中的不能进回收站、不能彻底删除（先停止）；
 * 彻底删除时明细与创意的修订一起删。
 */
onTrash("onsite_message", async (ctx, a) => {
  await (await import("../onsite/service.ts")).beforeTrashOnsite(ctx, a.id);
});
onPurge("onsite_message", async (ctx, a) => {
  await (await import("../onsite/service.ts")).purgeOnsiteRows(ctx, a.id);
  // 创意里图片的引用登记（访客读图 /o/<id>/img/… 按它，server/onsite/creative.ts）：这条没了就不再出图，字节交给保留期回收
  await repo(ModuleMedia).delete({ workspaceId: ctx.workspaceId, ownerAssetId: a.id });
});

/** 落地页组件（设计 §16）：明细随资产删；引用记录一起删（还引用它的落地页在页面检查里报组件找不到） */
onPurge("lp_component", async (ctx, a) => {
  await repo(LandingPageComponents).delete({ workspaceId: ctx.workspaceId, componentId: a.id });
});

onPurge("table", async (_ctx, a) => {
  if (a.locatorId) await repo(TableRows).delete({ tableId: a.locatorId });
});

/** 系统集成：每个人的凭据随集成一起删（全空间凭据在明细行的密钥列里，随明细删） */
onPurge("integration", async (ctx, a) => {
  await repo(IntegrationCredentials).delete({ integrationId: a.id, workspaceId: ctx.workspaceId });
  // 连接页「最近一次取数」的记录（server/integrations/usage.ts）
  await (await import("../integrations/usage.ts")).forgetIntegrationUsage(ctx.workspaceId, a.id);
});

/** MCP 连接：「最近一次使用时连不上」的记录一起删（server/mcp-health.ts） */
onPurge("mcp", async (ctx, a) => {
  await (await import("../mcp-health.ts")).forgetMcpHealth(ctx.workspaceId, a.id);
});

/**
 * 模型连接：工作空间默认模型（defaultProviderId）与「Kumi 助手」里选的连接（assistant.providerId / model）指着它时清掉
 * （稳定性反馈 I8 / M15）：之后默认模型回到「最早建的、有密钥的连接」，Kumi 跟着默认走；不留已删除的 id。
 * Kumi 设置的版本号 +1（别人开着的旧设置页保存时会提示刷新）。
 */
onPurge("provider", async (ctx, a) => {
  await transaction(async () => {
    await lockTree(ctx.workspaceId);
    const row = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } });
    let settings: Record<string, unknown> = {};
    try {
      settings = JSON.parse(row?.settings || "{}") ?? {};
    } catch {
      return;
    }
    const next = { ...settings };
    let changed = false;
    if (next.defaultProviderId === a.id) {
      delete next.defaultProviderId;
      changed = true;
    }
    const assistant = assistantSettingsOf(row?.settings);
    if (assistant?.providerId === a.id) {
      const { providerId: _p, model: _m, ...kept } = settings.assistant as Record<string, unknown>;
      next.assistant = { ...kept, version: assistant.version + 1 };
      changed = true;
    }
    if (changed) await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify(next) });
  });
});

/** 本体：进回收站前公共本体要先没有场景，对象与关系进入删除；彻底删除时清掉发布版本与残余对象（server/ontology/defs.ts） */
onTrash("ontology", onTrashOntology);
onPurge("ontology", onPurgeOntology);
onRestore("ontology", onRestoreOntology);
