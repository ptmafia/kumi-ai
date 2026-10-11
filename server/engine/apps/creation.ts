// 应用的创建入口与制作中（docs/superpowers/specs/2026-10-07-app-creation-design.md §3、§4）：
// 前置条件检查、应用构建助手、从描述 / 团队模板 / 已有应用发起一次 app-creator 运行、登记「制作中」。
import { appBuildTitle } from "../../../shared/session-title.ts";
import { repo } from "../../db/data-source.ts";
import { In } from "typeorm";
import { Users, Workspaces } from "../../db/entities.ts";
import { addResource, agentSchema, fail, ownSession, parse, requireAppSlot, requireEdit, resource, resources, toResource, transaction, updateResource, type Context } from "../../store";
import { createAsset, purgeAsset } from "../../assets/repo";
import type { Resource } from "../../../shared/types.ts";
import { lockTree } from "../../assets/paths";
import { workspaceDefaultProvider } from "../../default-model.ts";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import type { AgentConfig } from "../../../shared/types.ts";
import { platformPublishConfig } from "../cloudflare-platform";
import { publishSettingsFor, type AppAssetData } from "../cloudflare-publish";
import { switchOn } from "../../../shared/builtin-skills.ts";
import { sandboxSettingsFor } from "../sandbox";
import { createSession } from "../sessions";
import { runWithHarness } from "../wiring";
import { registerBuild, type BuildMode } from "./builds";

/** 这个 Agent 能不能做应用：开了「能做应用」（与内置技能 app-creator 的开关同一条规则，shared/builtin-skills.ts） */
const canBuildApps = (cfg: AgentConfig): boolean => switchOn(cfg, "appCreator");

export type CreateMissing = "viewer" | "member" | "publish_unavailable" | "publish_disabled" | "sandbox_missing";
export type CreateReadiness = {
  canCreate: boolean;
  missing: CreateMissing[];
  isOwner: boolean;
  /** 能做应用的 Agent（开了沙箱工具的） */
  agents: { id: string; name: string }[];
  /** 应用构建助手（已建好时） */
  builderAgentId: string | null;
  /** 工作空间还没有模型连接：构建助手只能用演示模型，做不出真正的应用 */
  noProvider: boolean;
};


const builderIdOf = (settings: string | null | undefined): string | null => {
  try {
    return JSON.parse(settings || "{}").appBuilder?.agentId || null;
  } catch {
    return null;
  }
};

async function workspaceSettings(workspaceId: string): Promise<string> {
  const row = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  return row?.settings ?? "{}";
}

/** 做应用的前置条件（创建对话框据此逐条说明；所有者看到「去设置」，成员看到「请联系管理员」） */
export async function createReadiness(ctx: Context): Promise<CreateReadiness> {
  const missing: CreateMissing[] = [];
  if (ctx.role === "viewer") missing.push("viewer");
  if (ctx.role === "member") missing.push("member");
  if (!platformPublishConfig()) missing.push("publish_unavailable");
  else if (!(await publishSettingsFor(ctx))) missing.push("publish_disabled");
  if (!(await sandboxSettingsFor(ctx))) missing.push("sandbox_missing");
  // 能做应用的 Agent：开了「能做应用」（appCreator，一并开着沙箱；shared/builtin-skills.ts switchOn）
  const agents = (await resources(ctx, "agent")).filter((a) => canBuildApps(a.data as AgentConfig));
  const builderId = builderIdOf(await workspaceSettings(ctx.workspaceId));
  const providers = await resources(ctx, "provider");
  return {
    canCreate: missing.length === 0,
    missing,
    isOwner: ctx.role === "owner",
    agents: agents.map((a) => ({ id: a.id, name: a.name })),
    builderAgentId: builderId && agents.some((a) => a.id === builderId) ? builderId : null,
    noProvider: providers.length === 0,
  };
}

/** 应用构建助手的名称、说明、提示词、开场问题（中文是键，按发起人的语言写入；与集成构建助手 server/integrations/assistant.ts 一致） */
export const BUILDER_NAME = msg("应用构建助手");
const BUILDER_DESCRIPTION = msg("把需求做成应用，也能接着改已有应用");
const BUILDER_PROMPT = msg(
  "你是「应用构建助手」：帮团队成员把需求做成 Kumi 应用（Web 应用），之后也负责改。\n- 做新应用、改已有应用都按内置技能 app-creator 做。\n- 改已有应用时，先用 open_app_project 恢复它的源码，在它的基础上改，再用 publish_app 传 appId 发布新版本。不要从头重写，也不要换个名字另建一个应用。\n- 需求不清楚时，先用一两句话确认关键点（给谁用、要哪些字段或页面），然后直接动手。做完说明怎么打开、申请了哪些权限；有没做完的就说明。\n- 用用户的语言回复。",
);
const BUILDER_STARTERS = [msg("做一个团队周报收集页"), msg("把报销申请的表单流程做成应用"), msg("做一个活动报名页，报名记录存在应用里")];

/**
 * 应用构建助手：工作空间里第一次从创建入口做应用（且没选 Agent）时建一个，id 记在工作空间设置 appBuilder.agentId，之后复用。
 * 开沙箱工具、产出资产；模型用工作空间默认模型（server/default-model.ts），没有就是演示模型（之后有了模型连接时自动换上）。
 * 锁工作空间行：并发的两次创建不会建出两个助手。
 */
export async function ensureBuilderAgent(ctx: Context, locale: Locale): Promise<string> {
  return transaction(async () => {
    await lockTree(ctx.workspaceId);
    const settings = await workspaceSettings(ctx.workspaceId);
    const first = await workspaceDefaultProvider(ctx);
    const existingId = builderIdOf(settings);
    if (existingId) {
      const a = await resource(ctx, existingId, "agent").catch(() => null);
      if (a) {
        const cfg = a.data as AgentConfig;
        // 助手一直能做应用（2026-10-09 起由 appCreator 决定；早先建的助手只有 sandboxTools）
        const fix = { ...(cfg.providerId === "demo" && first ? { providerId: first.id, model: (first.data as { model?: string }).model ?? "" } : {}), ...(canBuildApps(cfg) ? {} : { sandboxTools: true, appCreator: true }) };
        if (Object.keys(fix).length) await updateResource(ctx, a.id, a.name, { ...cfg, ...fix }).catch(() => undefined);
        return a.id;
      }
    }
    const data = parse(agentSchema, {
      description: translate(locale, BUILDER_DESCRIPTION),
      prompt: translate(locale, BUILDER_PROMPT),
      color: "violet",
      // 内置助手保留机器人图标（spec 2026-10-09-agent-create §5.1）；用户建的 Agent 默认是底色 + 名称首字
      avatar: { type: "icon", value: "bot" },
      providerId: first?.id ?? "demo",
      model: (first?.data as { model?: string } | undefined)?.model ?? "",
      sandboxTools: true,
      appCreator: true,
      artifactEnabled: true,
      memoryEnabled: false,
      starters: BUILDER_STARTERS.map((s) => translate(locale, s)),
      maxTurns: 80,
      maxTokens: 16000,
      timeoutSeconds: 3600,
      status: "ready",
    });
    const a = await addResource(ctx, "agent", translate(locale, BUILDER_NAME), data);
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(settings || "{}");
    } catch {
      parsed = {};
    }
    await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...parsed, appBuilder: { agentId: a.id } }) });
    return a.id;
  });
}

const READINESS_MESSAGE: Record<CreateMissing, string> = {
  viewer: msg("你是查看者，不能这样做；需要编辑权限请联系所有者。"),
  member: msg("你是成员，可以使用 Agent，但不能修改配置；需要编辑权限请联系所有者。"),
  publish_unavailable: msg("还没有开通应用发布，请联系平台管理员"),
  publish_disabled: msg("应用发布还没开启：在「工作空间设置 → 应用发布」里打开"),
  sandbox_missing: msg("还没有配置执行服务：在「工作空间设置 → 执行服务」里配置后，Agent 才能在执行环境里开发应用"),
};

/**
 * 从创建入口发起：describe = 按描述做新应用；template = 从团队模板做新应用；iterate = 接着改已有应用。
 * 新建会话、以 app-creator 技能发起第一轮（输入 = 用户的要求 + 这种模式下的做法），登记「制作中」。
 */
export async function startAppBuild(
  ctx: Context,
  b: { mode: BuildMode; description: string; name?: string; agentId?: string; appId?: string; templateId?: string; continueSession?: boolean },
  locale: Locale,
): Promise<{ sessionId: string; runId: string; agentId: string; continued: boolean }> {
  const ready = await createReadiness(ctx);
  const roleMissing = ready.missing.find((m) => m === "viewer" || m === "member");
  if (roleMissing) fail(403, READINESS_MESSAGE[roleMissing]);
  // 新应用（描述 / 从模板）开工前就查套餐的应用数（计费走查 B11）：到了上限 402 plan_required、弹升级对话框；
  // 不等 Agent 做完、发布时才拦（那时积分已经花了、做好的应用发不出去）。改已有应用不占新名额
  if (b.mode !== "iterate") await requireAppSlot(ctx);
  if (ready.missing.length) fail(400, READINESS_MESSAGE[ready.missing[0]]);
  // 选了 Agent 先校验；没选时等确定要开新会话再建 / 取构建助手（回到原会话接着改用的是原会话的 Agent）
  if (b.agentId) {
    const a = await resource(ctx, b.agentId, "agent");
    if (!canBuildApps(a.data as AgentConfig)) fail(400, "这个 Agent 还不能做应用：在 Agent 设置里开启「应用构建」，或换用应用构建助手");
  }
  const description = b.description.trim();
  let title: string;
  let input: string;
  let appId: string | null = null;
  if (b.mode === "iterate") {
    if (!b.appId) fail(400, "请选择要修改的应用");
    const app = (await resource(ctx, b.appId!, "artifact")) as Resource<AppAssetData>;
    if (app.data.format !== "app") fail(400, "这不是应用");
    if (app.permission !== "edit" && app.permission !== "manage") fail(403, "你对这个应用只有查看权限：请作者把你设为可编辑，或基于它的团队模板做一个新应用");
    appId = app.id;
    title = app.name;
    // 上下文延续（spec §2.5）：最近一次发布所在的会话还在、自己能编辑、Agent 还能做应用时，回到那个会话接着改——
    // 完整的对话上下文（需求、做过的决定、试过的路）都在 harness 会话里；沙箱回收了也能用 open_app_project 恢复源码
    if (b.continueSession !== false && app.data.sessionId) {
      const prior = await ownSession(ctx, app.data.sessionId, "edit").catch(() => null);
      const agentOk = prior && !prior.archived ? await resource(ctx, prior.agentId, "agent").then((a) => canBuildApps(a.data as AgentConfig), () => false) : false;
      if (prior && agentOk) {
        const input = translate(locale, "接着改应用「{name}」（appId: {id}，当前 v{version}）。沙箱里如果已经没有这个项目目录，先用 open_app_project 恢复源码；改完更新 APP_NOTES.md，构建后用 publish_app 传 appId 并在 changes 里写这一版改了什么。\n\n要改的地方：\n{request}", {
          name: app.name,
          id: app.id,
          version: app.data.version,
          request: description,
        });
        const { runId } = await runWithHarness(ctx, prior.agentId, prior.id, { kind: "skill", name: "app-creator", additionalInstructions: input });
        await registerBuild(ctx, { sessionId: prior.id, title, mode: "iterate", appId, reopen: true });
        return { sessionId: prior.id, runId, agentId: prior.agentId, continued: true };
      }
    }
    input = translate(locale, "接着改应用「{name}」（appId: {id}，当前 v{version}）。先调用 open_app_project 恢复它的源码，读结果里的 context（APP_NOTES.md 与最近几版的改动）了解来龙去脉，再按下面的要求修改并构建；改完更新 APP_NOTES.md，用 publish_app 传 appId 并在 changes 里写这一版改了什么。\n\n要改的地方：\n{request}", {
      name: app.name,
      id: app.id,
      version: app.data.version,
      request: description,
    });
  } else if (b.mode === "template") {
    if (!b.templateId) fail(400, "请选择模板");
    const tpl = await resource(ctx, b.templateId!, "template");
    // 资产库里改过描述时以描述为准
    const d = tpl.data as { prompt?: string; description?: string };
    const prompt = String(d.description || d.prompt || "");
    title = tpl.name;
    input = translate(locale, "基于团队模板「{name}」（templateId: {id}）做一个新应用。先调用 open_app_project 并传 template 恢复模板的源码到新目录，换一个新的应用名，按下面的要求修改并构建，再用 publish_app 发布成新应用（不要传 appId）。\n\n模板说明：{prompt}\n\n要求：\n{request}", {
      name: tpl.name,
      id: tpl.id,
      prompt: prompt || "—",
      request: description || "—",
    });
  } else {
    if (!description) fail(400, "请描述要做的应用");
    // 会话名：用户给了应用名（对话框里填的或描述里明说的）就用它，否则是描述的短标题（≤ 24 字）
    const name = b.name?.trim();
    title = appBuildTitle(description, name);
    input = name ? translate(locale, "应用名：{name}（用户起的名字，发布时 publish_app 的 title 原样用它）\n\n{request}", { name, request: description }) : description;
  }
  const agentId = b.agentId ?? (await ensureBuilderAgent(ctx, locale));
  const s = await createSession(ctx, agentId, title);
  let runId: string;
  try {
    ({ runId } = await runWithHarness(ctx, agentId, s.id, { kind: "skill", name: "app-creator", additionalInstructions: input }));
  } catch (e) {
    // 发起失败（并发上限、API Key 的 Agent 范围、技能不可用……）：不留一个空会话
    await purgeAsset({ ...ctx, system: true }, s.id).catch(() => undefined);
    throw e;
  }
  await registerBuild(ctx, { sessionId: s.id, title, mode: b.mode, appId });
  return { sessionId: s.id, runId, agentId, continued: false };
}

/**
 * 存为团队模板（spec §5）：应用当前版本的源码快照 + 起步说明成为一个 template 资产，默认全体成员可查看。
 * 要对应用有编辑权限、且这一版有源码快照。
 */
export async function saveAsTemplate(ctx: Context, appAssetId: string, b: { name?: string; prompt?: string }): Promise<Resource> {
  requireEdit(ctx);
  const app = (await resource(ctx, appAssetId, "artifact")) as Resource<AppAssetData>;
  if (app.data.format !== "app") fail(400, "这不是应用");
  if (app.permission !== "edit" && app.permission !== "manage") fail(403, "只有能编辑这个应用的人可以把它存为团队模板");
  if (!app.data.sourceSha) fail(400, "这个应用还没有保存源码（例如从资产发布的）：在会话里重新发布一次后再存为模板");
  const name = (b.name?.trim() || app.name).slice(0, 120);
  const prompt = (b.prompt ?? app.data.description ?? "").trim().slice(0, 8000);
  // 说明同时是资产描述（列表、搜索显示；资产库里改描述就是改说明）
  const a = await createAsset(ctx, "template", name, {
    description: prompt.slice(0, 2000),
    prompt,
    sourceSha: app.data.sourceSha,
    sourceAppId: app.id,
    sourceVersion: app.data.version,
    iconData: app.data.iconData ?? "",
  });
  return toResource(a);
}

/** 应用的发布历史（新的在前），带发布人名字；只给能看到这个应用的人 */
export async function appHistory(ctx: Context, appAssetId: string): Promise<{ version: number; publishedAt: number; publishedBy: string; publishedByName: string; hasSource: boolean; note?: string; changes?: string; current: boolean }[]> {
  const app = (await resource(ctx, appAssetId, "artifact")) as Resource<AppAssetData>;
  if (app.data.format !== "app") fail(400, "这不是应用");
  const history = [...(app.data.history ?? [])].reverse();
  const ids = [...new Set(history.map((h) => h.publishedBy))];
  const names = new Map(ids.length ? (await repo(Users).find({ where: { id: In(ids) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : []);
  return history.map((h) => ({
    version: h.version,
    publishedAt: h.publishedAt,
    publishedBy: h.publishedBy,
    publishedByName: names.get(h.publishedBy) ?? "",
    hasSource: !!h.sourceSha,
    ...(h.note ? { note: h.note } : {}),
    ...(h.changes ? { changes: h.changes } : {}),
    current: h.version === app.data.version,
  }));
}
