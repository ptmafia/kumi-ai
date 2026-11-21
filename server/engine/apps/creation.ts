// 应用的创建入口与制作中（docs/superpowers/specs/2026-10-07-app-creation-design.md §3、§4）：
// 前置条件检查、从描述 / 团队模板 / 已有应用发起一次 app-creator 运行、登记「制作中」。
// 没指定 Agent 时由主助手 Kumi 在「应用」搭建模式里做（单一主助手设计 §3.3，server/engine/build-modes.ts）：
// 建 Kumi 会话 → startBuild(app) → 以 app-creator 发起第一轮；接着改时回到原会话（原会话是 Kumi 的就重新进入应用搭建）。
import { appBuildTitle } from "../../../shared/session-title.ts";
import { repo } from "../../db/data-source.ts";
import { In } from "typeorm";
import { Users } from "../../db/entities.ts";
import { fail, ownSession, requireAppSlot, requireEdit, resource, resources, toResource, type Context } from "../../store";
import { createAsset, purgeAsset } from "../../assets/repo";
import type { Resource, SessionBuild } from "../../../shared/types.ts";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import type { AgentConfig } from "../../../shared/types.ts";
import { isKumi, kumiAgentId } from "../kumi.ts";
import { startBuild } from "../build-modes.ts";
import { platformPublishConfig } from "../cloudflare-platform";
import { publishSettingsFor, type AppAssetData } from "../cloudflare-publish";
import { switchOn } from "../../../shared/builtin-skills.ts";
import { platformSandbox } from "../sandbox";
import { createSession } from "../sessions";
import { runWithHarness } from "../wiring";
import { registerBuild, type BuildMode } from "./builds";
import { claimHomeUploads, peekHomeUploads } from "../uploads";
import { storedBytesExist } from "../assets";

/** 这个 Agent 能不能做应用：开了「能做应用」（与内置技能 app-creator 的开关同一条规则，shared/builtin-skills.ts） */
const canBuildApps = (cfg: AgentConfig): boolean => switchOn(cfg, "appCreator");

export type CreateMissing = "viewer" | "member" | "publish_unavailable" | "publish_disabled" | "sandbox_missing";
export type CreateReadiness = {
  canCreate: boolean;
  missing: CreateMissing[];
  isOwner: boolean;
  /** 开了「能做应用」的专用 Agent（不含 Kumi；不选时由 Kumi 做） */
  agents: { id: string; name: string }[];
  /** 工作空间还没有模型连接：Kumi 只能用演示模型，做不出真正的应用 */
  noProvider: boolean;
};


/** 做应用的前置条件（创建对话框据此逐条说明；所有者看到「去设置」，成员看到「请联系管理员」） */
export async function createReadiness(ctx: Context): Promise<CreateReadiness> {
  const missing: CreateMissing[] = [];
  if (ctx.role === "viewer") missing.push("viewer");
  if (ctx.role === "member") missing.push("member");
  if (!platformPublishConfig()) missing.push("publish_unavailable");
  else if (!(await publishSettingsFor(ctx))) missing.push("publish_disabled");
  if (!platformSandbox()) missing.push("sandbox_missing");
  // 能做应用的专用 Agent：开了「能做应用」（appCreator，一并开着沙箱；shared/builtin-skills.ts switchOn）；Kumi 行上不开，按搭建模式现开
  const agents = (await resources(ctx, "agent")).filter((a) => !isKumi(a) && canBuildApps(a.data as AgentConfig));
  const providers = await resources(ctx, "provider");
  return {
    canCreate: missing.length === 0,
    missing,
    isOwner: ctx.role === "owner",
    agents: agents.map((a) => ({ id: a.id, name: a.name })),
    noProvider: providers.length === 0,
  };
}

/** 创建入口的返回：Kumi 做的带会话的搭建标记 build（{ kind: "app", active: true, target }）；专用 Agent 做的不带 */
export type AppBuildStart = { sessionId: string; runId: string; agentId: string; continued: boolean; build?: SessionBuild };

export const READINESS_MESSAGE: Record<CreateMissing, string> = {
  viewer: msg("你是查看者，不能这样做；需要编辑权限请联系所有者。"),
  member: msg("你是成员，可以使用 Agent，但不能修改配置；需要编辑权限请联系所有者。"),
  publish_unavailable: msg("还没有开通应用发布，请联系平台管理员"),
  publish_disabled: msg("应用发布还没开启：在「工作空间设置 → 应用发布」里打开"),
  sandbox_missing: msg("平台还没有开通执行服务，Agent 暂时不能开发应用，请联系平台管理员"),
};

/**
 * 从创建入口发起：describe = 按描述做新应用；template = 从团队模板做新应用；iterate = 接着改已有应用。
 * 新建会话、以 app-creator 技能发起第一轮（输入 = 用户的要求 + 这种模式下的做法），登记「制作中」。
 * 没选 Agent（或选的就是 Kumi）时用 Kumi：会话先进入「应用」搭建模式（有效配置打开 appCreator，内置技能 app-creator 才可用），
 * 返回里带上会话的搭建标记 build；选了专用 Agent 时照旧用它（要开着「能做应用」），不带 build。
 */
export async function startAppBuild(
  ctx: Context,
  b: { mode: BuildMode; description: string; name?: string; agentId?: string; appId?: string; templateId?: string; continueSession?: boolean; attachments?: string[]; references?: string[] },
  locale: Locale,
): Promise<AppBuildStart> {
  // 附件（首页式上传，只属于自己、24 小时有效）先校验，不通过就不建会话、不发起；发起前认领进会话，随第一轮作为待发送附件发出
  const uploads = b.attachments ?? [];
  if (uploads.length) await peekHomeUploads(ctx, uploads);
  const extras = async (sessionId: string) => {
    if (uploads.length) await claimHomeUploads(ctx, sessionId, uploads);
    return { ...(uploads.length ? { uploadIds: uploads } : {}), ...(b.references?.length ? { referenceIds: b.references } : {}), locale };
  };
  const ready = await createReadiness(ctx);
  const roleMissing = ready.missing.find((m) => m === "viewer" || m === "member");
  if (roleMissing) fail(403, READINESS_MESSAGE[roleMissing]);
  // 新应用（描述 / 从模板）开工前就查套餐的应用数（计费走查 B11）：到了上限 402 plan_required、弹升级对话框；
  // 不等 Agent 做完、发布时才拦（那时积分已经花了、做好的应用发不出去）。改已有应用不占新名额
  if (b.mode !== "iterate") await requireAppSlot(ctx);
  if (ready.missing.length) fail(400, READINESS_MESSAGE[ready.missing[0]]);
  // 选了专用 Agent 先校验；没选（或选的是 Kumi）时由 Kumi 做（回到原会话接着改用的是原会话的 Agent）
  let chosen: string | undefined;
  if (b.agentId) {
    const a = await resource(ctx, b.agentId, "agent");
    if (!isKumi(a)) {
      if (!canBuildApps(a.data as AgentConfig)) fail(400, "这个 Agent 还不能新建应用：在 Agent 设置里开启「应用构建」，或不选 Agent，让 Kumi 来做");
      chosen = a.id;
    }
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
    // 上下文延续（spec §2.5）：最近一次发布所在的会话还在、自己能编辑、Agent 还能做应用（Kumi 总能：重新进入应用搭建）时，回到那个会话接着改——
    // 完整的对话上下文（需求、做过的决定、试过的路）都在 harness 会话里；沙箱回收了也能用 open_app_project 恢复源码
    if (b.continueSession !== false && app.data.sessionId) {
      const prior = await ownSession(ctx, app.data.sessionId, "edit").catch(() => null);
      const priorAgent = prior && !prior.archived ? await resource(ctx, prior.agentId, "agent").catch(() => null) : null;
      const priorKumi = isKumi(priorAgent);
      if (prior && priorAgent && (priorKumi || canBuildApps(priorAgent.data as AgentConfig))) {
        const input = translate(locale, "接着改应用「{name}」（appId: {id}，当前 v{version}）。沙箱里如果已经没有这个项目目录，先用 open_app_project 恢复源码；改完更新 APP_NOTES.md，构建后用 publish_app 传 appId 并在 changes 里写这一版改了什么。\n\n要改的地方：\n{request}", {
          name: app.name,
          id: app.id,
          version: app.data.version,
          request: description,
        });
        // Kumi 的会话：先回到应用搭建（发布后可能已退出），这一轮的有效配置才有 app-creator 与发布工具
        const build = priorKumi ? await startBuild(ctx, prior.id, "app", { id: app.id, name: app.name }) : undefined;
        const { runId } = await runWithHarness(ctx, prior.agentId, prior.id, { kind: "skill", name: "app-creator", additionalInstructions: input, ...(await extras(prior.id)) });
        await registerBuild(ctx, { sessionId: prior.id, title, mode: "iterate", appId, reopen: true });
        return { sessionId: prior.id, runId, agentId: prior.agentId, continued: true, ...(build ? { build } : {}) };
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
  const agentId = chosen ?? (await kumiAgentId(ctx, locale));
  const s = await createSession(ctx, agentId, title);
  let runId: string;
  let build: SessionBuild | undefined;
  try {
    // Kumi：会话先进入「应用」搭建模式，再发第一轮（运行开始时按会话标记打开 appCreator）
    if (!chosen) build = await startBuild(ctx, s.id, "app", { ...(appId ? { id: appId } : {}), name: title });
    ({ runId } = await runWithHarness(ctx, agentId, s.id, { kind: "skill", name: "app-creator", additionalInstructions: input, ...(await extras(s.id)) }));
  } catch (e) {
    // 发起失败（并发上限、API Key 的 Agent 范围、技能不可用……）：不留一个空会话
    await purgeAsset({ ...ctx, system: true }, s.id).catch(() => undefined);
    throw e;
  }
  await registerBuild(ctx, { sessionId: s.id, title, mode: b.mode, appId });
  return { sessionId: s.id, runId, agentId, continued: false, ...(build ? { build } : {}) };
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
/** restorable：这一版的构建产物还在（「回到这个版本」把它重新发布成新版本；被清掉了就不能回到它） */
export async function appHistory(ctx: Context, appAssetId: string): Promise<{ version: number; publishedAt: number; publishedBy: string; publishedByName: string; hasSource: boolean; restorable: boolean; note?: string; changes?: string; current: boolean }[]> {
  const app = (await resource(ctx, appAssetId, "artifact")) as Resource<AppAssetData>;
  if (app.data.format !== "app") fail(400, "这不是应用");
  const history = [...(app.data.history ?? [])].reverse();
  const ids = [...new Set(history.map((h) => h.publishedBy))];
  const names = new Map(ids.length ? (await repo(Users).find({ where: { id: In(ids) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : []);
  // 构建产物还在不在：每版查一次对象存储（并发；历史一般只有几十版）
  const restorable = await Promise.all(history.map((h) => storedBytesExist(ctx, h.bundleSha)));
  return history.map((h, i) => ({
    version: h.version,
    publishedAt: h.publishedAt,
    publishedBy: h.publishedBy,
    publishedByName: names.get(h.publishedBy) ?? "",
    hasSource: !!h.sourceSha,
    restorable: restorable[i]!,
    ...(h.note ? { note: h.note } : {}),
    ...(h.changes ? { changes: h.changes } : {}),
    current: h.version === app.data.version,
  }));
}
