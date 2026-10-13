// 搭建模式（单一主助手设计 §3.3；计划 S2-1；迁移计划 §7「批 2 在新运行时上直接用新能力」）。
//
// 本体搭建、应用制作、数据接入不再是三个原搭建 Agent，而是主助手 Kumi 的三种「搭建模式」：
//   - 会话级标记：沿用 sessions.build 列（JSON，shared/assistant.ts parseSessionBuild），不另开 durable 会话文档 kumi.build——
//     会话列表的「搭建 · X」标签、页头、定时退出都要按 SQL 读它，放在会话行上最直接；运行中由工具改写，运行开始时读一次进 tc.build。
//   - 工具：进入模式 = 这次运行的有效配置打开对应开关（withBuildFlags：ontologyCreator / integrationCreator / appCreator），
//     原来按这些开关编译的构建工具照旧编译；运行中 start_build 重新编译一遍，用 durable 的 configure({ tools }) 把新出现的工具加进
//     当前工具集（kumi-run.ts swapRunTools，与 load_mcp_tools 同一机制），下一次请求就能调；end_build 反过来撤掉。运行开始时按会话标记
//     决定首轮工具集，所以模式外调不到搭建工具。
//   - 系统提示词：section「build-mode」（server/engine/durable/prompt.ts），只在切换模式时变（缓存友好；参考上游 example 27 plan-mode）。
//     模式里写这一种搭建的做法与要按的内置技能；start_build 的结果直接带上 SKILL.md（省一轮 load_skill）。
//   - 退出：发布收尾（本体发布成功，server/ontology/publish.ts 调 finishOntologyBuilds）、用户点「结束搭建」（POST /sessions/:id/build/end）、
//     模型调 end_build、会话空闲 24 小时（下次发言前 expireIdleBuild + 定时任务 expireIdleBuilds）。退出后 active=false，标签保留。
import { Type } from "typebox";
import { repo } from "../db/data-source.ts";
import { Sessions } from "../db/entities.ts";
import { audit, fail, type Context } from "../store";
import { emit } from "../runtime.ts";
import { parseSessionBuild, SESSION_BUILD_KINDS } from "../../shared/assistant.ts";
import type { AgentConfig, SessionBuild, SessionBuildKind } from "../../shared/types.ts";
import type { KumiTool } from "./agent-types.ts";
import type { ToolContext } from "./tools";
import { isDefaultCoreName } from "../../shared/ontology/core-titles.ts";

/** 空闲多久自动退出搭建模式 */
export const BUILD_IDLE_MS = 24 * 60 * 60 * 1000;
/** 本体搭建的步数（页头「第 N/5 步」，shared/ontology/build/progress.ts 把 11 步 / 8 步归并成这 5 步） */
export const ONTOLOGY_BUILD_TOTAL = 5;

export const START_BUILD = "start_build";
export const END_BUILD = "end_build";

export type BuildMode = {
  /** 进入时要按的内置技能（server/engine/builtin-skills/<skill>/SKILL.md） */
  skill: string;
  /** 给模型看的标题（「## 搭建模式：本体」） */
  title: string;
  /** 这种搭建的做法（迁自原来三个原搭建 Agent的指令，去掉身份句） */
  prompt: string;
  /** 进入时这次运行的有效配置打开的开关（原来三个原搭建 Agent开着的） */
  flags: Partial<AgentConfig>;
  /** 页头的总步数（本体 5 步；应用与接入不分步） */
  total?: number;
};

// i18n-ignore：给模型看的搭建做法（正文中文；回复语言由 server/engine/language-reminder.ts 按用户的语言提醒，与 KUMI_PROMPT 一致）
const ONTOLOGY_PROMPT =
  "帮营销团队搭建和完善本体——业务里有哪些东西、怎么连、指标怎么算——让大家问数时用同一套口径。\n" +
  "- 按内置技能 ontology-builder 做，一步一步来，每步开始前用 update_build_progress 记进度（页头按它显示「第 N/5 步」）。\n" +
  "- 缺平台数据时不要让用户去别的页面：在这个对话里 load_skill integration-creator，按标准读动作建集成或给已有集成补动作，接通后回到本体搭建，从断点继续。\n" +
  "- 缺团队内部的数据（营销活动清单、预算等）时请用户在输入框上传表格；缺设置时用 ask_user 问。\n" +
  "- 你生成的每个类型、属性、关系、指标、验证规则都要写一句业务说明，让不懂技术的同事看得懂。\n" +
  "- 提问一律用选择题，选项写用他们自己的数据算出的数字，并标出推荐项和理由。\n" +
  "- 你不能替用户发布本体、不能同意存储数据、不能写外部系统；不在对话里要密钥。";
// i18n-ignore：同上
const INTEGRATION_PROMPT =
  "帮团队把外部平台（Google、Meta、Shopify、Slack、Notion 等）接进来，做成系统集成，之后也负责加动作、改参数。\n" +
  "- 按内置技能 integration-creator 做。\n" +
  "- 不在对话里要密钥：凭据由用户在集成页面里填。用户贴了密钥，不要复述，请用户到平台上作废、重新生成，再到集成页面里填。\n" +
  "- 改已有集成时，先用 get_integration 读出当前定义，在它的基础上改。";
// i18n-ignore：同上
const APP_PROMPT =
  "帮团队成员把需求做成 Kumi 应用（Web 应用），之后也负责改。\n" +
  "- 做新应用、改已有应用都按内置技能 app-creator 做。\n" +
  "- 改已有应用时，先用 open_app_project 恢复它的源码，在它的基础上改，再用 publish_app 传 appId 发布新版本。不要从头重写，也不要换个名字另建一个应用。\n" +
  "- 需求不清楚时，先用一两句话确认关键点（给谁用、要哪些字段或页面），然后直接动手。做完说明怎么打开、申请了哪些权限；有没做完的就说明。";

// i18n-ignore：同上
const MCP_PROMPT =
  "帮团队把外部的 MCP 服务接进来，做成 MCP 连接，之后在对话里就能用它的工具。\n" +
  "- 按内置技能 mcp-creator 做：先弄清要接什么（服务名或地址），找到 MCP 服务地址 → 建连接（save_mcp，要用户确认）→ 需要授权时给授权卡，等用户授权完 → 列出它的工具，推荐启用哪些并说明理由 → 用户确认后保存启用的工具。\n" +
  "- 不要凭记忆编服务地址：常见服务先问用户有没有官方 MCP 地址，不确定时请用户从服务文档里找来。\n" +
  "- 不在对话里要密钥：需要密钥的请用户在 MCP 连接页面里填。只有工作空间所有者能建 MCP 连接，工具报这个错时如实说明、请所有者来接入。";
// i18n-ignore：同上
const SKILL_PROMPT =
  "帮团队把一套做法写成技能（SKILL.md），之后 Kumi 和 Agent 都能按它做。\n" +
  "- 按内置技能 skill-creator 做：先问清这套做法用在什么场合、步骤与注意事项，再起草技能，用 create_skill 保存（要用户确认）。\n" +
  "- 技能里写清楚什么时候用、怎么做、输出什么；不要写密钥。";

export const BUILD_MODES: Record<SessionBuildKind, BuildMode> = {
  mcp: { skill: "mcp-creator", title: "接入 MCP", prompt: MCP_PROMPT, flags: { mcpCreator: true } },
  skill: { skill: "skill-creator", title: "创建技能", prompt: SKILL_PROMPT, flags: { skillCreator: true } },
  // 本体搭建同时开着集成构建：缺平台数据在同一个对话里接（原原本体搭建 Agent的做法）
  ontology: { skill: "ontology-builder", title: "本体", prompt: ONTOLOGY_PROMPT, flags: { ontologyCreator: true, integrationCreator: true }, total: ONTOLOGY_BUILD_TOTAL },
  integration: { skill: "integration-creator", title: "接入数据", prompt: INTEGRATION_PROMPT, flags: { integrationCreator: true } },
  // 做应用要沙箱：沙箱开关跟平台执行服务走（Kumi 的有效配置），这里不强开；没有执行服务时 start_build 先拦下
  app: { skill: "app-creator", title: "应用", prompt: APP_PROMPT, flags: { appCreator: true } },
};

const ALL_FLAGS = { ontologyCreator: false, integrationCreator: false, appCreator: false, mcpCreator: false, skillCreator: false } as const;

/** 有效配置按搭建模式开关：kind 为空 = 日常问答（三个开关都关） */
export function withBuildFlags(cfg: AgentConfig, kind: SessionBuildKind | null | undefined): AgentConfig {
  return { ...cfg, ...ALL_FLAGS, ...(kind ? BUILD_MODES[kind].flags : {}) };
}

/** 进行中的搭建模式（active）；没有 / 已退出返回 null */
export const activeBuild = (b: SessionBuild | null | undefined): SessionBuild | null => (b?.active ? b : null);

/** 空闲超过 BUILD_IDLE_MS 的进行中搭建：返回退出后的标记；不用退出时返回 null（纯函数） */
export function expireIdleBuild(b: SessionBuild | null | undefined, lastActivity: number, at: number): SessionBuild | null {
  if (!b?.active || at - lastActivity < BUILD_IDLE_MS) return null;
  return { ...b, active: false, outcome: "idle" };
}

// ---------------------------------------------------------------- 读写会话标记

export async function readSessionBuild(workspaceId: string, sessionId: string): Promise<SessionBuild | null> {
  const row = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId }, select: { id: true, build: true } as never });
  return parseSessionBuild((row as { build?: string | null } | null)?.build ?? null);
}

export async function writeSessionBuild(workspaceId: string, sessionId: string, b: SessionBuild | null): Promise<void> {
  await repo(Sessions).update({ id: sessionId, workspaceId }, { build: b ? JSON.stringify(b) : null } as never);
}

/**
 * 搭建要编辑者以上（原来原搭建 Agent的门槛）；做应用还要工作空间配好执行环境与应用发布。
 * 新做一个应用（不是改已有的，target 没有 id）先查套餐的应用数：满了 402 plan_required，前端统一弹升级对话框，会话不建出来（计费 B4）。
 */
async function requireBuildable(ctx: Context, kind: SessionBuildKind, target?: BuildTarget | null): Promise<void> {
  if (ctx.role === "viewer" || ctx.role === "member") fail(403, "搭建要编辑者及以上权限，请联系工作空间所有者");
  // 接入 MCP 与连接页同一条规则：只有工作空间所有者能建 MCP 连接
  if (kind === "mcp" && ctx.role !== "owner") fail(403, "只有工作空间所有者能接入 MCP 服务，请联系所有者来接入");
  if (kind === "app" && !target?.id) {
    const { requireAppSlot } = await import("../store");
    await requireAppSlot(ctx);
  }
  if (kind === "app") {
    // 与「新建应用」同一份说明（还没开通应用发布 / 执行服务……），不露出内部键
    const { createReadiness, READINESS_MESSAGE } = await import("./apps/creation.ts");
    const r = await createReadiness(ctx);
    const blocking = r.missing.filter((m) => m !== "viewer" && m !== "member");
    if (blocking.length) fail(400, READINESS_MESSAGE[blocking[0]], {}, { code: "app_not_ready", details: { missing: blocking } });
  }
}

export type BuildTarget = NonNullable<SessionBuild["target"]>;

/**
 * 能当搭建对象名字的（会话名、侧栏「搭建 · X」用它）：去掉空白；公共本体的默认名（「公共本体」）这类泛称不算——
 * 本体搭建的名字是业务名（「DTC 投放」），由 start_build / update_build_progress 的 name 给（走查 walk-final3）。
 */
export function buildTargetName(kind: SessionBuildKind, name: string | undefined | null): string | undefined {
  const n = (name ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!n) return undefined;
  if (kind === "ontology" && isDefaultCoreName(n)) return undefined;
  return n;
}

/** 新的进行中标记（本体从第 1 步开始，新建场景从第 0 步也记成 1） */
export function newBuild(kind: SessionBuildKind, target?: BuildTarget | null, at = Date.now()): SessionBuild {
  const name = buildTargetName(kind, target?.name);
  const t = target && (target.id || name || target.layer) ? { target: { ...(target.id ? { id: target.id } : {}), ...(name ? { name } : {}), ...(target.layer ? { layer: target.layer } : {}) } } : {};
  const total = BUILD_MODES[kind].total;
  return { kind, ...t, ...(total ? { step: 1, total } : {}), active: true, startedAt: at };
}

/**
 * 进入搭建模式（start_build、POST /sessions 的 build）：写会话标记、记审计。已经在同一种搭建里时只补上目标，不重置步数。
 * runId 有值时发 build_mode 事件（页头与会话列表跟着变）。
 */
export async function startBuild(ctx: Context, sessionId: string, kind: SessionBuildKind, target?: BuildTarget | null, runId?: string): Promise<SessionBuild> {
  if (!SESSION_BUILD_KINDS.includes(kind)) fail(400, "不支持的搭建类型");
  const cur = await readSessionBuild(ctx.workspaceId, sessionId);
  // 已经在改某个应用（会话标记带着应用 id）时再进一次，不算新建
  await requireBuildable(ctx, kind, target?.id ? target : cur?.active && cur.kind === kind && cur.target?.id ? cur.target : target);
  const next: SessionBuild =
    cur?.active && cur.kind === kind
      ? { ...cur, ...(target && (target.id || target.name || target.layer) ? { target: { ...cur.target, ...newBuild(kind, target).target } } : {}) }
      : newBuild(kind, target);
  await writeSessionBuild(ctx.workspaceId, sessionId, next);
  if (!(cur?.active && cur.kind === kind)) await audit(ctx, "build.start", sessionId, { kind, ...(next.target ? { target: next.target } : {}) });
  await nameBuildSession(ctx, sessionId, next);
  if (runId) emit(ctx, runId, "build_mode", { build: next });
  return next;
}

/**
 * 搭建会话的名字跟着搭建对象走（效果图 04：页头「DTC 投放」，不是第一句话，也不是「公共本体」）：
 * 标记里有搭建对象的名字、会话名还不是它、用户没自己改过会话名（keepName）时改会话名（资产名跟着改）。
 * 页头跟着 build_mode 事件里的名字改（前端 onBuild），侧栏在运行结束刷新时跟上。失败只记日志。
 */
export async function nameBuildSession(ctx: Context, sessionId: string, b: SessionBuild | null): Promise<void> {
  const name = b?.target?.name;
  if (!b || b.keepName || !name) return;
  try {
    const row = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId }, select: { id: true, name: true } });
    if (!row || row.name === name) return;
    await repo(Sessions).update({ id: sessionId, workspaceId: ctx.workspaceId }, { name });
    const { Assets } = await import("../db/entities.ts");
    await repo(Assets).update({ id: sessionId, workspaceId: ctx.workspaceId }, { name });
  } catch (e) {
    console.warn("[build-modes] 搭建会话改名失败：" + (e instanceof Error ? e.message : String(e)));
  }
}

export type BuildOutcome = NonNullable<SessionBuild["outcome"]>;

/** 退出搭建模式：标记留着（active=false，会话列表照旧显示「搭建 · X」）；不在搭建里时原样返回 */
export async function endBuild(ctx: Context, sessionId: string, outcome: BuildOutcome, runId?: string, summary?: string): Promise<SessionBuild | null> {
  const cur = await readSessionBuild(ctx.workspaceId, sessionId);
  if (!cur?.active) return cur;
  const next: SessionBuild = { ...cur, active: false, outcome, ...(outcome === "published" && cur.total ? { step: cur.total } : {}) };
  await writeSessionBuild(ctx.workspaceId, sessionId, next);
  await audit(ctx, "build.end", sessionId, { kind: cur.kind, outcome, ...(summary ? { summary: summary.slice(0, 500) } : {}) });
  if (runId) emit(ctx, runId, "build_mode", { build: next });
  return next;
}

/** 更新进行中搭建的步数（本体的 update_build_progress 归并成 5 步后调用）；不在这种搭建里时不动 */
export async function setBuildStep(ctx: Context, sessionId: string, kind: SessionBuildKind, step: number, runId?: string, target?: BuildTarget | null): Promise<SessionBuild | null> {
  const cur = await readSessionBuild(ctx.workspaceId, sessionId);
  if (!cur?.active || cur.kind !== kind) return null;
  const s = Math.max(1, Math.min(cur.total ?? step, Math.round(step)));
  const t = target && (target.id || target.name) ? { ...cur.target, ...newBuild(kind, target).target } : cur.target;
  if (cur.step === s && JSON.stringify(t ?? null) === JSON.stringify(cur.target ?? null)) return cur;
  const next: SessionBuild = { ...cur, step: s, ...(t ? { target: t } : {}) };
  await writeSessionBuild(ctx.workspaceId, sessionId, next);
  if (next.target?.name !== cur.target?.name) await nameBuildSession(ctx, sessionId, next);
  if (runId) emit(ctx, runId, "build_mode", { build: next });
  return next;
}

/** 补上进行中搭建的目标（接入了哪个平台、做的是哪个应用、在搭哪套本体）；不在这种搭建里时不动 */
export async function setBuildTarget(ctx: Context, sessionId: string, kind: SessionBuildKind, target: BuildTarget, runId?: string): Promise<SessionBuild | null> {
  const cur = await readSessionBuild(ctx.workspaceId, sessionId);
  if (!cur?.active || cur.kind !== kind) return null;
  const t = { ...cur.target, ...newBuild(kind, target).target };
  if (JSON.stringify(t) === JSON.stringify(cur.target ?? {})) return cur;
  const next: SessionBuild = { ...cur, target: t };
  await writeSessionBuild(ctx.workspaceId, sessionId, next);
  if (next.target?.name !== cur.target?.name) await nameBuildSession(ctx, sessionId, next);
  if (runId) emit(ctx, runId, "build_mode", { build: next });
  return next;
}

/**
 * 运行之外改了搭建标记（页头「结束搭建」、本体发布收尾）：正在跑的这次运行跟着换——有效配置的开关、tc.build（系统提示词那一节）、
 * 工具集（下一次请求生效）。运行不在本进程时什么也不做（下一次运行开始时按会话标记编译）。
 */
export async function syncRunBuild(runId: string, b: SessionBuild | null): Promise<void> {
  const { runOf } = await import("./run-context.ts");
  const rec = runOf(runId);
  if (!rec || rec.parentRunId || !rec.tc.effectiveCfg) return;
  rec.tc.build = b;
  rec.tc.effectiveCfg = withBuildFlags(rec.tc.effectiveCfg, activeBuild(b)?.kind);
  const { applyBuildTools } = await import("./tools.ts");
  await applyBuildTools(rec.tc).catch((e) => console.warn("[build-modes] 换搭建工具失败：" + (e instanceof Error ? e.message : String(e))));
}

/**
 * 定时任务：空闲超过 24 小时还开着的搭建模式退出（会话 updatedAt 是最后一次活动）。返回退出的会话数。
 * 下次发言前 runWithHarness 也会按同一规则退出一次（expireIdleBuild），定时任务只是让列表与页头及时对上。
 */
export async function expireIdleBuilds(at = Date.now()): Promise<number> {
  const rows = (await repo(Sessions)
    .createQueryBuilder("s")
    .select(["s.id", "s.workspaceId", "s.updatedAt", "s.build"])
    .where("s.build IS NOT NULL")
    .andWhere("s.updatedAt < :cut", { cut: at - BUILD_IDLE_MS })
    .getMany()) as unknown as { id: string; workspaceId: string; updatedAt: number; build: string | null }[];
  let n = 0;
  for (const r of rows) {
    const next = expireIdleBuild(parseSessionBuild(r.build), Number(r.updatedAt), at);
    if (!next) continue;
    await writeSessionBuild(r.workspaceId, r.id, next);
    n++;
  }
  return n;
}

// ---------------------------------------------------------------- 系统提示词

const targetText = (b: SessionBuild): string => {
  const name = b.target?.name ? `「${b.target.name}」` : "";
  if (b.kind === "ontology") return b.target?.layer === "scenario" ? `场景本体${name}` : `本体${name}`;
  if (b.kind === "app") return `应用${name}`;
  if (b.kind === "mcp") return `MCP 服务${name}`;
  if (b.kind === "skill") return `技能${name}`;
  return name ? `${name}的数据` : "数据";
};

/**
 * 系统提示词的「搭建模式」一节（section build-mode）：进行中时写这种搭建的做法；日常问答时只有一行怎么进入（只给 Kumi）。
 * 内容只随模式与目标变（不含步数），模式不切换时这一节不变，缓存照样命中。
 */
export function buildModeSectionText(b: SessionBuild | null | undefined, o: { kumi: boolean }): string | undefined {
  const active = activeBuild(b);
  if (!active) {
    if (!o.kumi) return undefined;
    // i18n-ignore：给模型看的固定说明
    return "## 搭建\n用户要新建或完善本体、做应用、接入外部平台的数据、接入 MCP 服务、把做法写成技能时，先调用 start_build 进入对应的搭建模式（本体 ontology / 应用 app / 接入数据 integration / 接入 MCP mcp / 创建技能 skill），再按搭建模式的做法一步步来。日常问答里不要改本体草稿、不要建集成或 MCP 连接、不要发布应用。";
  }
  const m = BUILD_MODES[active.kind];
  // i18n-ignore：给模型看的固定说明
  return `## 搭建模式：${m.title}\n这个对话现在在搭建${targetText(active)}。\n${m.prompt}\n- 还没加载内置技能 ${m.skill} 时先用 load_skill 加载（这个对话里加载过就不用再加载）。\n- 用户说先到这、不搭了，或者发布后的收尾说完了，调用 end_build 结束搭建模式。`;
}

// ---------------------------------------------------------------- 工具（只给 Kumi）

const startParams = Type.Object({
  kind: Type.Union([Type.Literal("ontology"), Type.Literal("app"), Type.Literal("integration"), Type.Literal("mcp"), Type.Literal("skill")], {
    description: "搭建什么：ontology = 本体，app = 应用，integration = 接入外部平台的数据（系统集成），mcp = 接入 MCP 服务，skill = 把一套做法写成技能",
  }),
  name: Type.Optional(Type.String({ description: "搭建对象的名字：本体写业务名（例如「DTC 投放」「双 11 复盘」，不要写「公共本体」这种泛称），应用写应用名，接入写平台名。知道就写，页头、会话名和会话列表显示它" })),
  id: Type.Optional(Type.String({ description: "改已有的本体 / 应用 / 集成时，它的 id" })),
  layer: Type.Optional(Type.Union([Type.Literal("core"), Type.Literal("scenario")], { description: "本体：core = 公共本体，scenario = 场景本体" })),
});
const endParams = Type.Object({ summary: Type.Optional(Type.String({ description: "一句话总结这次搭建做到了哪里" })) });

export type BuildToolKit = {
  check: (tc: ToolContext, context: never) => Promise<void>;
  textResult: (value: unknown) => { content: { type: "text"; text: string }[]; details: Record<string, never> };
  /** 按这次运行现在的有效配置重编译工具并换进当前工具集（tools.ts applyBuildTools）；没有 durable 把手时返回 false */
  apply: (tc: ToolContext) => Promise<boolean>;
  /** 读内置技能的 SKILL.md（start_build 的结果直接带上，省一轮 load_skill）；读不到返回 null */
  skillBody: (tc: ToolContext, name: string) => Promise<{ id: string; body: string } | null>;
};

/** start_build / end_build：只给 Kumi（不是 @ 点名、不是评估），免确认 */
export function compileBuildModeTools(tc: ToolContext, kit: BuildToolKit): KumiTool<ToolContext>[] {
  tc.labels.set(START_BUILD, "进入搭建模式");
  tc.labels.set(END_BUILD, "结束搭建模式");
  for (const n of [START_BUILD, END_BUILD]) {
    tc.approvalPolicy.set(n, () => false);
    (tc.idempotent ??= new Map()).set(n, true);
  }
  const start: KumiTool<ToolContext, typeof startParams, Record<string, never>> = {
    name: START_BUILD,
    label: "进入搭建模式",
    description:
      "用户要新建或完善本体、做应用、接入外部平台的数据时调用：进入对应的搭建模式，这个对话接下来就能用搭建工具（下一步起生效），页头显示搭建进度。" +
      "结果里带着要按的内置技能说明，照着做即可，不用再 load_skill。已经在同一种搭建里时只更新名称。",
    parameters: startParams,
    executionMode: "sequential",
    async execute(_id, params, _u, t: ToolContext, _inv, context) {
      await kit.check(t, context as never);
      const kind = params.kind as SessionBuildKind;
      let b = await startBuild(t.ctx, t.sessionId, kind, { id: params.id, name: params.name, layer: params.layer }, t.runId);
      // 做应用：登记「我的 → 制作中」（与创建入口一样；名字是应用名，没有时用会话名）
      if (kind === "app") {
        const row = await repo(Sessions).findOne({ where: { id: t.sessionId, workspaceId: t.ctx.workspaceId }, select: { id: true, name: true } });
        const { registerAppBuildOnSend } = await import("./apps/builds.ts");
        await registerAppBuildOnSend(t.ctx, t.sessionId, row?.name ?? "", params.name ?? "").catch((e) => console.warn("[build-modes] 登记制作中失败：" + (e instanceof Error ? e.message : String(e))));
        b = (await readSessionBuild(t.ctx.workspaceId, t.sessionId)) ?? b;
      }
      const base = t.effectiveCfg;
      if (base) t.effectiveCfg = withBuildFlags(base, kind);
      t.build = b;
      const applied = await kit.apply(t).catch((e) => {
        console.warn("[build-modes] 换搭建工具失败：" + (e instanceof Error ? e.message : String(e)));
        return false;
      });
      const m = BUILD_MODES[kind];
      const skill = await kit.skillBody(t, m.skill).catch(() => null);
      if (skill && !t.activated.has(skill.id)) {
        t.activated.set(skill.id, skill.body);
        emit(t.ctx, t.runId, "skill_loaded", { name: m.skill, skillId: skill.id });
      }
      return kit.textResult({
        ok: true,
        build: b,
        note: applied ? "已进入搭建模式，搭建工具从下一步起可以用。" : "已进入搭建模式，搭建工具从用户的下一条消息起可以用。",
        ...(skill ? { skill: m.skill, instructions: skill.body } : {}),
      });
    },
  };
  const end: KumiTool<ToolContext, typeof endParams, Record<string, never>> = {
    name: END_BUILD,
    label: "结束搭建模式",
    description: "结束搭建模式、回到日常问答：用户说先到这 / 不搭了，或发布后的收尾说完时调用。之后改本体、建集成、发布应用的工具就撤掉了。",
    parameters: endParams,
    executionMode: "sequential",
    async execute(_id, params, _u, t: ToolContext, _inv, context) {
      await kit.check(t, context as never);
      const b = await endBuild(t.ctx, t.sessionId, "ended", t.runId, params.summary);
      if (t.effectiveCfg) t.effectiveCfg = withBuildFlags(t.effectiveCfg, null);
      t.build = b;
      await kit.apply(t).catch((e) => console.warn("[build-modes] 撤搭建工具失败：" + (e instanceof Error ? e.message : String(e))));
      return kit.textResult({ ok: true, build: b, note: "已结束搭建模式，回到日常问答。" });
    },
  };
  // 首轮工具数（≤ 40 的验收）：end_build 只在搭建里才给；start_build 进入后 applyBuildTools 重编译时补上它
  return activeBuild(tc.build) ? [start as never, end as never] : [start as never];
}

let sweepTimer: NodeJS.Timeout | undefined;
/** 每小时退出一次空闲超过 24 小时的搭建模式（服务启动时调用一次；返回停止函数） */
export function startBuildIdleSweep(): () => void {
  const schedule = (ms: number) => {
    sweepTimer = setTimeout(() => {
      void expireIdleBuilds()
        .catch((e) => console.warn("[build-modes] 退出空闲搭建失败：" + (e instanceof Error ? e.message : String(e))))
        .finally(() => schedule(3600_000 + Math.random() * 600_000));
    }, ms);
    sweepTimer.unref();
  };
  if (!sweepTimer) schedule(10 * 60_000 + Math.random() * 600_000);
  return () => sweepTimer && clearTimeout(sweepTimer);
}
