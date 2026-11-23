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
import { SKILL_RESULT_LIMITS, type KumiTool } from "./agent-types.ts";
import type { ToolContext } from "./tools";
import { isDefaultCoreName } from "../../shared/ontology/core-titles.ts";
import { MODULE_EDITOR_FLAGS, OFFICIAL_MODULES, moduleById, moduleOf, type ModuleId } from "../../shared/modules/registry.ts";
import { ONSITE_MESSAGING_NAME } from "../../shared/builtin-skills.ts";
import { isOnsiteBuild } from "./target-skills.ts";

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

// i18n-ignore：给模型看的搭建做法（正文中文；回复语言由 server/engine/language-reminder.ts 的语言无关规则交给模型，与 KUMI_PROMPT 一致）
const ONTOLOGY_PROMPT =
  "帮营销团队搭建和完善本体——业务里有哪些东西、怎么连、指标怎么算——让大家问数时用同一套口径。\n" +
  "- 按内置技能 ontology-builder 做，一步一步来，每步开始前用 update_build_progress 记进度（页头按它显示「第 N/5 步」）。\n" +
  "- 搭哪一套：复盘、某次活动、某个场景或某块业务（「我想复盘 Meta 广告投放效果」「双 11 复盘」「门店活动」）默认新建场景本体——公共本体里已有的平台对象用 uses 引用，场景在其上叠加自己的口径、分群、指标、基准问题；只有用户明确说要改公共本体、共用的对象或全团队口径时才改公共本体。\n" +
  "- 缺平台数据时不要让用户去别的页面：在这个对话里 load_skill integration-creator，按标准读动作建集成或给已有集成补动作；走 MCP 的平台（Ptengine，下一步是 build_mcp）load_skill mcp-creator 接它官方的 MCP 服务。接通后回到本体搭建，从断点继续。\n" +
  "- 缺团队内部的数据（营销活动清单、预算等）时请用户在输入框上传表格；缺设置时用 ask_user 问。\n" +
  "- 你生成的每个类型、属性、关系、指标、验证规则都要写一句业务说明，让不懂技术的同事看得懂。\n" +
  "- 提问一律用选择题，选项写用他们自己的数据算出的数字，并标出推荐项和理由。\n" +
  "- 发布要用户确认：检查都过了（或用户说「发布吧」）调 publish_ontology，用户在确认卡上点「发布」才发；结果卡带「已发布，现在就可以问」和建议问题。\n" +
  "- 你不能替用户同意存储数据、不能写外部系统；不在对话里要密钥。";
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
  "- 只改这个对话的应用（搭建目标）。目标还没有 id（这个对话的应用还没发布过）时，不要用 search_assets 按名字去找别的应用来改；用户说的像是另一个已有应用（名字对得上、别人的或别处的应用）时，先用 ask_user 问「是要改「X」吗？」并列出候选，用户选了再 open_app_project。\n" +
  "- 需求不清楚时，先用一两句话确认关键点（给谁用、要哪些字段或页面），然后直接动手。做完说明怎么打开、申请了哪些权限；有没做完的就说明。";

// i18n-ignore：同上
const MCP_PROMPT =
  "帮团队把外部的 MCP 服务接进来，做成 MCP 连接，之后在对话里就能用它的工具。\n" +
  "- 按内置技能 mcp-creator 做：先弄清要接什么（服务名或地址），找到 MCP 服务地址 → 建连接（save_mcp，要用户确认）→ 需要授权时给授权卡，等用户授权完 → 列出它的工具，推荐启用哪些并说明理由 → 用户确认后保存启用的工具。\n" +
  "- 不要凭记忆编服务地址：常见服务先问用户有没有官方 MCP 地址，不确定时请用户从服务文档里找来；mcp-creator 的 references 里写了官方地址的（Ptengine）直接用。\n" +
  "- 不在对话里要密钥：需要密钥的请用户在 MCP 连接页面里填。只有工作空间所有者能建 MCP 连接，工具报这个错时如实说明、请所有者来接入。";
// i18n-ignore：同上
const SKILL_PROMPT =
  "帮团队把一套做法写成技能（SKILL.md），之后 Kumi 和 Agent 都能按它做。\n" +
  "- 按内置技能 skill-creator 做：先问清这套做法用在什么场合、步骤与注意事项，再起草技能，用 create_skill 保存（要用户确认）。\n" +
  "- 技能里写清楚什么时候用、怎么做、输出什么；不要写密钥。\n" +
  "- 安装 / 导入现成技能（安装命令、技能包）：在沙箱里装好（装到哪都行，记下目录的绝对路径）。按 Agent Skills 规范，可执行脚本要放在技能的 scripts/ 下：脚本不在 scripts/ 时（比如和 SKILL.md 平铺），先把脚本移进 scripts/、SKILL.md 里引用它们的命令和路径改成 scripts/…，再 create_skill(source_dir=那个目录) 保存，同名已存在就加 replace_existing=true。这些都由你在对话里做完，不要让用户等平台重新打包或发布。\n" +
  "- 脚本要的 Key（API token 等）一律在 SKILL.md 的 metadata.env 里声明，值让用户点回答下面的「填写」：不要让用户在对话里发 token，也不要把 token 写进沙箱里的文件（比如 ~/.mii/token）。";

// i18n-ignore：同上
const AGENT_PROMPT =
  "帮团队新建或修改一个专用 Agent：有固定的指令、能力范围和确认方式，团队在对话里 @ 它就由它回答，Kumi 遇到它擅长的事也会交给它，应用里要调 AI 时也能选它。\n" +
  "- 按内置技能 agent-creator 做：先问清它做什么、给谁用（用户已经说了的不再问）→ list_agent_options 看有哪些能力可选 → 起草名称、说明、指令、模型、能力、确认方式、谁能用 → save_agent 保存（要用户确认）→ 告诉用户怎么用它。\n" +
  "- 用户要的就是 Agent，不要改成应用、技能或别的搭建；要做的是能反复打开的页面 / 看板时才是应用。\n" +
  "- 改已有 Agent 时先用 get_agent 读出现在的配置，只改用户要改的地方，save_agent 传它的 id；不要另建一个同名的。\n" +
  "- 能力只从 list_agent_options 里选，只选用得上的；会写外部系统的用户要了再加。确认方式不能比工作空间上限宽。";

// i18n-ignore：同上
const FORM_PROMPT =
  "帮团队用 Kumi 自带的表单模块做问卷、报名、线索收集表，之后也负责改、发布和看数据。这个对话绑定的表单就是搭建目标（上面写了 id）。\n" +
  "- 按内置技能 form-designer 做。\n" +
  "- 先读后改：改之前用 module_read 读出现在的内容和修订号 rev；只用 module_edit 改（baseRev 填刚读到的 rev），不要让用户手动复制粘贴。\n" +
  "- module_edit 报 stale_rev（用户在编辑器里改过）：重新 module_read，在新内容上重做这笔改动，不要覆盖用户的改动。\n" +
  "- 新建：先用 ask_user 确认题目大纲，再 module_create，然后分几步 module_edit 填内容；做完告诉用户在哪打开。\n" +
  "- 发布、暂停、恢复只用 module_publish，用户在确认卡上确认后才生效；用户没说要发布时不要发布。\n" +
  "- 答卷数、完成率这些数字只转述 module_stats 的结果，不要自己估算。";
// i18n-ignore：同上
const LANDING_PAGE_PROMPT =
  "帮团队用 Kumi 自带的落地页模块做投放落地页，之后也负责改、发布和看数据。这个对话绑定的落地页就是搭建目标（上面写了 id）。\n" +
  "- 按内置技能 lp-generation 做。\n" +
  "- 先读后改：改之前用 module_read 读出现在的结构和修订号 rev；只用 module_edit 改（baseRev 填刚读到的 rev），一次一笔、每笔一句 label。\n" +
  "- module_edit 报 stale_rev（用户在编辑器里改过）：重新 module_read，在新内容上重做这笔改动，不要覆盖用户的改动。\n" +
  "- 新建：先用 ask_user 确认版块和卖点，再 module_create，然后分几步 module_edit 填内容；做完告诉用户在哪打开。\n" +
  "- 发布、暂停、恢复只用 module_publish，用户在确认卡上确认后才生效；用户没说要发布时不要发布。\n" +
  "- 打开、点击、提交这些数字只转述 module_stats 的结果，不要自己估算。";
// i18n-ignore：同上
/** 搭建目标是站内触达的创意（落地页模块的另一种文档，计划 2026-11-22-ptengine-native Task 27）：换成这一段，技能换成 onsite-messaging */
const ONSITE_PROMPT =
  "帮团队改一条站内触达（弹窗 / 悬浮条）的创意。这个对话绑定的站内触达就是目标（上面写了 id）。\n" +
  "- 按内置技能 onsite-messaging 做：先 module_read（带依据：人群、画像、本体背景），再 module_edit 改（baseRev 填刚读到的 rev），一笔一句 label，用户能撤回。\n" +
  "- module_edit 报 stale_rev：重新 module_read，在新内容上重做。关闭按钮必须保留。\n" +
  "- 用户要发布、更新投放或停止时用技能里的 onsite_publish / onsite_update / onsite_stop（出确认卡，确认后才生效）；没说就不做。";
// i18n-ignore：同上
const PLAN_PROMPT =
  "帮团队用 Kumi 自带的企划模块做落地页开工前要逐项确认的企划（诉求设计 → 构成 → 线框），之后也负责改。这个对话绑定的企划就是搭建目标（上面写了 id）。\n" +
  "- 按内置技能 plan-messaging 做；写构成前读 plan-outline，画线框前读 plan-wireframe。\n" +
  "- AI 写的都是候选：module_edit 交 { act, objects, request }，不改定稿；用户在企划里对照后采用。只有用户明确说「采用 / 就用这个」时才用 module_adopt（带候选 hash）。\n" +
  "- 每一轮先 module_read，以读到的当前定稿为基线（用户可能手改过），不靠对话记忆；产物语言用企划的 language，一次请求内不换，商品名与品牌名保持原文。\n" +
  "- 有 web_search / web_fetch 时先调研再动笔，出处写完整 URL；结果里列出的缺项接着补（最多两轮），仍缺就如实说。\n" +
  "- 企划不发布；做成落地页在企划里操作。";

/** Kumi 自带模块的搭建做法：技能与提示词按模块写，开关从注册表来（shared/modules/registry.ts editorFlag） */
const MODULE_MODES: Record<ModuleId, { skill: string; prompt: string }> = {
  form: { skill: "form-designer", prompt: FORM_PROMPT },
  landing_page: { skill: "lp-generation", prompt: LANDING_PAGE_PROMPT },
  plan: { skill: "plan-messaging", prompt: PLAN_PROMPT },
};

export const BUILD_MODES: Record<SessionBuildKind, BuildMode> = {
  mcp: { skill: "mcp-creator", title: "接入 MCP", prompt: MCP_PROMPT, flags: { mcpCreator: true } },
  skill: { skill: "skill-creator", title: "创建技能", prompt: SKILL_PROMPT, flags: { skillCreator: true } },
  // 本体搭建同时开着集成构建与接入 MCP：缺平台数据在同一个对话里接（原原本体搭建 Agent的做法；Ptengine 这类走 MCP 的平台接它的 MCP 服务，
  // 接入 MCP 只有所有者能做，withBuildFlags 只给所有者开）
  ontology: { skill: "ontology-builder", title: "本体", prompt: ONTOLOGY_PROMPT, flags: { ontologyCreator: true, integrationCreator: true, mcpCreator: true }, total: ONTOLOGY_BUILD_TOTAL },
  integration: { skill: "integration-creator", title: "接入数据", prompt: INTEGRATION_PROMPT, flags: { integrationCreator: true } },
  // 做应用要沙箱：沙箱开关跟平台执行服务走（Kumi 的有效配置），这里不强开；没有执行服务时 start_build 先拦下
  app: { skill: "app-creator", title: "应用", prompt: APP_PROMPT, flags: { appCreator: true } },
  agent: { skill: "agent-creator", title: "新建 Agent", prompt: AGENT_PROMPT, flags: { agentCreator: true } },
  // 官方模块（docs/superpowers/specs/2026-11-18-official-modules-design.md §6.1）：build.target.id = 资产 id；模块工具还要工作空间开着这个模块（server/modules/tools.ts）
  ...(Object.fromEntries(OFFICIAL_MODULES.map((m): [ModuleId, BuildMode] => [m.buildKind, { ...MODULE_MODES[m.id], title: m.toolLabel, flags: { [m.editorFlag]: true } }])) as Record<ModuleId, BuildMode>),
};

const ALL_FLAGS: Partial<AgentConfig> = {
  ...{ ontologyCreator: false, integrationCreator: false, appCreator: false, mcpCreator: false, skillCreator: false, agentCreator: false },
  ...Object.fromEntries(MODULE_EDITOR_FLAGS.map((f) => [f, false])),
};

/**
 * 有效配置按搭建模式开关：kind 为空 = 日常问答（开关都关）。
 * 只有发起人的角色能进这种搭建（buildKindsFor(role) 包含 kind）时才打开——会话里留着的搭建标记（例如所有者开的接入 MCP、
 * 被降成成员的人接着发消息）不能让没有这个权限的人拿到搭建工具。不给 role 时一律不开。
 */
export function withBuildFlags(cfg: AgentConfig, kind: SessionBuildKind | null | undefined, role?: Context["role"]): AgentConfig {
  const on: Partial<AgentConfig> = kind && buildKindsFor(role).includes(kind) ? { ...BUILD_MODES[kind].flags } : {};
  // 接入 MCP 只有工作空间所有者能做（与连接页同一条规则）：本体搭建里的编辑者不给 MCP 工具
  if (role !== "owner") delete on.mcpCreator;
  return { ...cfg, ...ALL_FLAGS, ...on };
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
  // 改已有 Agent：要对它有编辑权限（与「连接与能力 → Agent」的保存同一条规则）；Kumi 自己不在这里改
  if (kind === "agent" && target?.id) {
    const { resource } = await import("../store");
    const r = await resource({ ...ctx, trusted: false }, target.id, "agent");
    if ((r.data as { system?: unknown } | undefined)?.system === "kumi") fail(400, "Kumi 自己的设置在「工作空间设置 → Kumi 助手」里改，不能当普通 Agent 改");
    if (r.permission !== "edit" && r.permission !== "manage") fail(403, "你没有这个 Agent 的编辑权限，请联系它的所有者");
  }
  // Kumi 自带模块（表单 / 落地页 / 企划）：模块要开着；改已有的要对它有编辑权限（资产库同一套规则）
  const mod = moduleOf(kind);
  if (mod) {
    const { getModuleSettings } = await import("../modules/settings.ts");
    if (!(await getModuleSettings(ctx.workspaceId))[mod]) fail(403, "这个模块已在工作空间设置里关闭，请所有者打开后再用", undefined, { code: "module_disabled", details: { module: kind } });
    if (target?.id) {
      const { getAsset } = await import("../assets/repo.ts");
      // 模块自己的资产，或模块的另一种文档（落地页模块的站内触达创意）
      const { assetKindsOf } = await import("../../shared/modules/registry.ts");
      await getAsset({ ...ctx, trusted: false }, target.id, { need: "edit", kinds: assetKindsOf(mod), withData: false });
    }
  }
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

/** 本体搭建的默认层：公共本体已发布且有类型 → 场景本体；否则（还没有公共本体、还是空的）→ 公共本体 */
export async function defaultOntologyLayer(ctx: Context): Promise<"core" | "scenario"> {
  try {
    const { coreRow } = await import("../ontology/defs.ts");
    const { AssetOntologies } = await import("../db/entities.ts");
    const row = await coreRow(ctx);
    if (!row || row.deletedAt || !row.locatorId) return "core";
    const { hydrateDetailRow } = await import("../assets/repo");
    const d = await hydrateDetailRow("ontology", ctx.workspaceId, await repo(AssetOntologies).findOne({ where: { id: row.locatorId }, select: { id: true, publishedSha: true } }));
    const pub = typeof d?.published === "string" ? JSON.parse(d.published) : d?.published;
    return Array.isArray(pub?.types) && pub.types.length > 0 ? "scenario" : "core";
  } catch {
    return "core";
  }
}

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
export async function startBuild(ctx: Context, sessionId: string, kind: SessionBuildKind, target?: BuildTarget | null, runId?: string, o: { keepName?: boolean } = {}): Promise<SessionBuild> {
  if (!SESSION_BUILD_KINDS.includes(kind)) fail(400, "不支持的搭建类型");
  const cur = await readSessionBuild(ctx.workspaceId, sessionId);
  // 本体搭建没说改哪套、也没说层：公共本体已经发布过（有类型）时默认新建场景本体，在公共本体上叠加；公共本体还是空的才搭公共本体。
  // 要改公共本体时模型带 layer: "core"（或本体 id）进来（2026-10-14 走查 P0-3：「+ → 新建本体 + 我想复盘 Meta」默认去改了公共本体）
  const settled = cur?.active && cur.kind === "ontology" && (cur.target?.id || cur.target?.layer);
  if (kind === "ontology" && !target?.id && !target?.layer && !settled) target = { ...(target ?? {}), layer: await defaultOntologyLayer(ctx) };
  // 已经在改某个应用（会话标记带着应用 id）时再进一次，不算新建
  await requireBuildable(ctx, kind, target?.id ? target : cur?.active && cur.kind === kind && cur.target?.id ? cur.target : target);
  const next: SessionBuild =
    cur?.active && cur.kind === kind
      ? { ...withoutPause(cur), ...(target && (target.id || target.name || target.layer) ? { target: { ...cur.target, ...newBuild(kind, target).target } } : {}) }
      : { ...newBuild(kind, target), ...(cur?.kind === kind && cur.skillGiven ? { skillGiven: true } : {}) };
  // keepName：会话是在问数（回答下面点了「连接 X」），会话名留着用户的问题，不改成平台名（C 成熟连接，设计复核 C1）
  if (o.keepName) next.keepName = true;
  await writeSessionBuild(ctx.workspaceId, sessionId, next);
  if (!(cur?.active && cur.kind === kind)) await audit(ctx, "build.start", sessionId, { kind, ...(next.target ? { target: next.target } : {}) });
  await nameBuildSession(ctx, sessionId, next);
  if (runId) emit(ctx, runId, "build_mode", { build: next });
  return next;
}

/**
 * 刚建好的会话直接进搭建（POST /sessions 带 build、官方模块编辑器的 AI 面板 server/modules/session.ts）：
 * 进不了（例如还不能做应用、模块被关了）就删掉这个会话再把原因抛出去，不留空会话。
 */
export async function startBuildOrDiscard(ctx: Context, sessionId: string, kind: SessionBuildKind, target?: BuildTarget | null): Promise<SessionBuild> {
  try {
    return await startBuild(ctx, sessionId, kind, target ?? null);
  } catch (e) {
    const { purgeAsset } = await import("../assets/repo.ts");
    await purgeAsset(ctx, sessionId).catch(() => {});
    throw e;
  }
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
    // 对话式上手的「开始使用 Kumi」：在里面接平台不改名（server/onboarding/service.ts）
    const { Onboarding } = await import("../db/entities.ts");
    if (await repo(Onboarding).exists({ where: { workspaceId: ctx.workspaceId, sessionId } })) return;
    await repo(Sessions).update({ id: sessionId, workspaceId: ctx.workspaceId }, { name });
    const { Assets } = await import("../db/entities.ts");
    await repo(Assets).update({ id: sessionId, workspaceId: ctx.workspaceId }, { name });
  } catch (e) {
    console.warn("[build-modes] 搭建会话改名失败：" + (e instanceof Error ? e.message : String(e)));
  }
}

export type BuildOutcome = NonNullable<SessionBuild["outcome"]>;

/** 退出搭建模式：标记留着（active=false，会话列表照旧显示「搭建 · X」）；不在搭建里时原样返回 */
export async function endBuild(ctx: Context, sessionId: string, outcome: BuildOutcome, runId?: string, summary?: string, o: { byUser?: boolean } = {}): Promise<SessionBuild | null> {
  const cur = await readSessionBuild(ctx.workspaceId, sessionId);
  if (!cur?.active) return cur;
  const { endedBy: _e, ...rest } = withoutPause(cur);
  const next: SessionBuild = { ...rest, active: false, outcome, endedAt: Date.now(), ...(o.byUser ? { endedBy: "user" as const } : {}), ...(outcome === "published" && cur.total ? { step: cur.total } : {}) };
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
  if (cur.step === s && !cur.paused && JSON.stringify(t ?? null) === JSON.stringify(cur.target ?? null)) return cur;
  const next: SessionBuild = { ...withoutPause(cur), step: s, ...(t ? { target: t } : {}) };
  await writeSessionBuild(ctx.workspaceId, sessionId, next);
  if (next.target?.name !== cur.target?.name) await nameBuildSession(ctx, sessionId, next);
  if (runId) emit(ctx, runId, "build_mode", { build: next });
  return next;
}

const withoutPause = (b: SessionBuild): SessionBuild => {
  const { paused: _p, ...rest } = b;
  return rest;
};

/**
 * 新建场景本体、场景还没建（会话目标是场景、还没有 id）：返回要建的场景名（可能是空串）；不是这种状态时 null。
 * 这时不带 id 的搭建工具默认落到公共本体，进度不能写进公共本体草稿、会话目标也不能被改成公共本体（走查 10/14 P0-3）。
 */
export function pendingScenario(b: SessionBuild | null | undefined): { name: string } | null {
  const a = activeBuild(b);
  if (!a || a.kind !== "ontology" || a.target?.layer !== "scenario" || a.target.id) return null;
  return { name: a.target.name ?? "" };
}

/** 给模型看的一句：这个对话在新建场景本体，先建场景再往下做 */
export function pendingScenarioNote(name: string): string {
  const n = name ? `「${name}」` : "";
  // i18n-ignore：给模型看的说明
  return `这个对话在新建场景本体${n}，场景还没建：先用选择题请用户确认场景名，再 create_scenario（uses 引用公共本体里已有的平台类型，例如广告活动、每日花费）；之后的改动——团队维护的类型、指标、口径、基准问题、构建进度——都写进场景，不写进公共本体。来自集成的类型（apply_platform_pack）只能放公共本体，套完数据包照样要建场景。对用户说「公共本体」「场景「名字」」，不写 core、id。`;
}

/**
 * 新建场景本体、场景还没建时记进度（update_build_progress）：进度存在会话标记上（pendingProgress），页头步数照常更新，
 * 会话目标还是场景（不改成公共本体）。不是这种状态时不动、返回 null。
 */
export async function setPendingProgress(ctx: Context, sessionId: string, progress: Record<string, unknown>, step: number, runId?: string, name?: string): Promise<SessionBuild | null> {
  const cur = await readSessionBuild(ctx.workspaceId, sessionId);
  if (!pendingScenario(cur) || !cur) return null;
  const s = Math.max(1, Math.min(cur.total ?? step, Math.round(step)));
  const n = buildTargetName("ontology", name);
  const next: SessionBuild = { ...withoutPause(cur), step: s, pendingProgress: progress, ...(n ? { target: { ...cur.target, name: n } } : {}) };
  await writeSessionBuild(ctx.workspaceId, sessionId, next);
  if (next.target?.name !== cur.target?.name) await nameBuildSession(ctx, sessionId, next);
  if (runId) emit(ctx, runId, "build_mode", { build: next });
  return next;
}

/**
 * 这个会话建好了场景（create_scenario）：会话目标换成这个场景（带 id），取走记在会话上的进度（调用方并进场景草稿）。
 * 不在本体搭建里时不动、返回 null。
 */
export async function adoptScenario(ctx: Context, sessionId: string, scenario: { id: string; name: string }, runId?: string): Promise<{ build: SessionBuild; progress: Record<string, unknown> | null } | null> {
  const cur = await readSessionBuild(ctx.workspaceId, sessionId);
  if (!cur?.active || cur.kind !== "ontology") return null;
  const { pendingProgress, ...rest } = cur;
  const name = buildTargetName("ontology", cur.target?.name) ?? buildTargetName("ontology", scenario.name);
  const next: SessionBuild = { ...rest, target: { ...cur.target, id: scenario.id, layer: "scenario", ...(name ? { name } : {}) } };
  await writeSessionBuild(ctx.workspaceId, sessionId, next);
  if (next.target?.name !== cur.target?.name) await nameBuildSession(ctx, sessionId, next);
  if (runId) emit(ctx, runId, "build_mode", { build: next });
  return { build: next, progress: pendingProgress ?? null };
}

/**
 * 运行被停止或失败（runs.status cancelled / failed）时搭建还开着：记成暂停（侧栏「可继续」、页头「已暂停」），不结束搭建——
 * 用户发消息就接着搭（下一次运行开始时 resumeBuild 清掉）。发 build_mode 事件。不在搭建里或已经暂停时不动。
 */
export async function pauseBuild(ctx: Context, sessionId: string, runId?: string): Promise<SessionBuild | null> {
  const cur = await readSessionBuild(ctx.workspaceId, sessionId);
  if (!cur?.active || cur.paused) return null;
  const next: SessionBuild = { ...cur, paused: true };
  await writeSessionBuild(ctx.workspaceId, sessionId, next);
  if (runId) emit(ctx, runId, "build_mode", { build: next });
  return next;
}

/** 下一次运行开始：清掉暂停（发 build_mode，页头回到「正在搭建」）；没暂停时原样返回 */
export async function resumeBuild(ctx: Context, sessionId: string, runId?: string): Promise<SessionBuild | null> {
  const cur = await readSessionBuild(ctx.workspaceId, sessionId);
  if (!cur?.paused) return cur;
  const next = withoutPause(cur);
  await writeSessionBuild(ctx.workspaceId, sessionId, next);
  if (runId) emit(ctx, runId, "build_mode", { build: next });
  return next;
}

/** 补上进行中搭建的目标（接入了哪个平台、做的是哪个应用、在搭哪套本体）；不在这种搭建里时不动 */
/** 新建落地页时选的设计规范记在搭建标记上（POST /sessions 的 build.designSpecId；module_create 建页时读） */
export async function setBuildDesignSpec(ctx: Context, sessionId: string, designSpecId: string): Promise<SessionBuild> {
  const cur = await readSessionBuild(ctx.workspaceId, sessionId);
  if (!cur) fail(400, "不支持的搭建类型");
  const next: SessionBuild = { ...cur!, designSpecId };
  await writeSessionBuild(ctx.workspaceId, sessionId, next);
  return next;
}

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
  rec.tc.effectiveCfg = await (await import("./target-skills.ts")).withTargetSkills(rec.ctx, withBuildFlags(rec.tc.effectiveCfg, activeBuild(b)?.kind, rec.ctx.role), activeBuild(b));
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
  if (b.kind === "agent") return `Agent${name}`;
  const mod = moduleOf(b.kind);
  if (mod && isOnsiteBuild(b)) return `站内触达${name}的创意（id: ${b.target!.id}）`;
  if (mod) return `${moduleById(mod).toolLabel}${name}${b.target?.id ? `（id: ${b.target.id}）` : "（还没建，用 module_create 建）"}`;
  return name ? `${name}的数据` : "数据";
};

// ---------------------------------------------------------------- 按意图进入搭建（发布门槛 D 类）

/**
 * 日常问答里「怎么判断是不是搭建、是哪一种」（系统提示词 build-mode 一节，只给 Kumi）。五种搭建各给正反例（中英日），
 * 显式说法直接进入，愿望 / 抱怨先问一次（选项写搭建种类），不是搭建的照常回答。
 */
/** 工作空间里 Kumi 自带模块开没开（server/modules/settings.ts getModuleSettings；不给 = 都开着，与默认一致） */
export type ModulesOn = Partial<Record<ModuleId, boolean>>;
const moduleOn = (m: ModulesOn | null | undefined, id: ModuleId): boolean => m?.[id] !== false;

/**
 * 应用与 Kumi 自带模块的两行：表单模块开着时「表单 / 问卷 / 留资」归 form（应用那行不再举表单的例子），关着时照旧归应用；
 * 落地页模块开着时多一行 landing_page。只替换措辞、不加长（系统提示词 ≤ 8,100 tokens，tests/kumi-ontology-scope.test.ts）。
 */
function appAndModuleLines(m: ModulesOn | null | undefined): string[] {
  const form = moduleOn(m, "form");
  const lp = moduleOn(m, "landing_page");
  // i18n-ignore：给模型看的固定说明（例句故意三语）
  const app = form
    ? "- app 应用：要一个能反复打开、别人也能用的东西——看板、仪表盘、报表页、小工具、给老板点的页面。例：「做个看板，每周看各渠道 ROAS」「Make a dashboard for weekly ROAS by channel」「週次ダッシュボードを作って」。只想现在看一眼数、出一张图、做一张卡片不是应用。"
    : "- app 应用：要一个能反复打开、别人也能用的东西——看板、仪表盘、报表页、表单、收集表、小工具、给老板点的页面。例：「做个看板，每周看各渠道 ROAS」「帮我做一个收集达人报价的表单」「Make a dashboard for weekly ROAS by channel」「Create a form where the team can log deals」「週次ダッシュボードを作って」「見積もりを集めるフォームを作って」。只想现在看一眼数、出一张图、做一张卡片不是应用。";
  // i18n-ignore：同上
  const mod =
    form && lp
      ? "- form 表单 / landing_page 落地页（Kumi 自带，不做成应用）：问卷、报名、留资 → form；落地页、LP → landing_page。例：「做个满意度问卷」「Create a sign-up form」「アンケートを作って」「给新品做个落地页」。"
      : form
        ? "- form 表单（Kumi 自带，不做成应用）：问卷、报名、留资。例：「做个满意度问卷」「Create a sign-up form」「アンケートを作って」。"
        : lp
          ? "- landing_page 落地页（Kumi 自带）：例「做个落地页」「Build a landing page」。"
          : "";
  // 企划（plan）不在这一节加一行（系统提示词已到预算上限）：start_build 的工具说明里写了 plan 与例句，模型按它进企划搭建
  return mod ? [app, mod] : [app];
}

/** 日常问答里的「搭建」一节；modules 决定表单 / 落地页归模块还是归应用 */
export function buildIntentSection(modules?: ModulesOn | null): string {
  return [BUILD_INTENT_HEAD, ...appAndModuleLines(modules), ...BUILD_INTENT_TAIL].join("\n");
}

// i18n-ignore：给模型看的固定说明（例句故意三语）
const BUILD_INTENT_HEAD = [
  "## 搭建",
  "用户要新建或完善本体、做应用、接入外部平台的数据、接入 MCP 服务、把做法写成技能、新建或修改 Agent 时，先调用 start_build 进入对应的搭建模式，再按搭建模式的做法一步步来。进入之前不要 load_skill、不要写代码、不要建规则、不要先去查数据或外部系统——那是进入以后的事。日常问答里不要改本体草稿、不要建集成或 MCP 连接、不要发布应用、不要建 Agent。",
  "搭建种类（kind）：",
].join("\n");
// i18n-ignore：给模型看的固定说明（例句故意三语）
const BUILD_INTENT_TAIL = [
  "- integration 接入数据：把业务数据平台（广告、电商、分析、CRM 的结构化数据：Shopify、Meta 广告、Google Ads、GA4、TikTok / 抖音、LINE 広告、小红书……）的数据接进来，作为本体的数据源。例：「接一下 Shopify」「把 Meta 广告账户的数据接进来」「抖音的数也想一起看」「Connect Shopify」「Pull in our Google Ads data」「Shopify をつないで」「Meta 広告のデータを取り込んで」。",
  "- mcp 接入 MCP：让 Kumi 在对话里直接用一个外部工具、文档或协作服务（Notion、飞书文档、Slack、HubSpot、Backlog、Linear、GitHub、Figma、Ptengine……）——翻文档、查线索、看聊天记录、查网站访问。例：「接上 Ptengine」「把我们的 Notion 连上」「连上我们的 Notion」「接入飞书文档的 MCP 服务」「Hook up our Notion」「Add the HubSpot MCP server」「Notion を接続して」「Backlog を MCP サーバーとしてつなぎたい」。这类服务即使工作空间里已经有同名的系统集成，用户说「连上 / 接入 / 想让 Kumi 能读、能查」时仍是 mcp（系统集成是给本体拉数用的）。",
  "- ontology 本体：让 Kumi 懂业务——新建或完善本体、场景本体、对象类型、分组方式、口径、关系。复盘、某次活动、某个场景 / 业务默认是新建场景本体（start_build 带 layer: \"scenario\"），只有明确要改公共本体、共用对象、全团队口径时才是 core。例：「帮我搭一个分析投放的本体」「给会员运营建一个场景本体」「让 Kumi 懂我们的活动是怎么分组的」「Kumi 老是分不清 SKU 和商品系列」「Build me an ontology for ad spend」「商品とブランドの関係を Kumi がわかってくれない」。",
  "- skill 技能：把一套做法、步骤、套路、检查清单存下来，以后照着做。例：「把刚才的复盘做法存成技能」「把我们写周报的套路写成一个技能」「每次复盘都要重新跟你讲一遍步骤」「以后做归因都照今天这个思路来」「Save this review method as a skill」「From now on, always do attribution the way we just did」「今日のやり方をこれからの標準にしたい」。技能存的是步骤；只是一句偏好（「先给结论」）用记忆。",
  "- agent 新建 Agent：要一个能反复用的专用助手（Agent / 智能体 / 助手），有固定的指令、能力范围和确认方式，以后在对话里 @ 它、让 Kumi 交给它、或在应用里选它。例：「帮我建一个 Agent，专门分析 ptengine 的客户行为」「创建一个智能体，每天盯投放预算」「做一个写小红书文案的助手」「把这套做法存成 Agent」「改一下「投放日报」这个 Agent 的指令」「Create an agent that analyzes our Ptengine customer behavior」「Build an assistant for weekly ad reports」「顧客行動を分析するエージェントを作って」。用户说的是 Agent / 智能体 / 助手，就是 agent，不要改成应用或技能，也不要说做不了；用户说「做一个能 xx 的应用 / 页面 / 看板」才是应用。只问「Agent 是什么」「怎么用 Agent」不是搭建。",
  "怎么判断：",
  "1. 明确说了要做 / 搭 / 建 / 接 / 连 / 存成技能（动词 + 对象），就直接调 start_build，不先问、不先查。",
  "2. 只说了愿望或抱怨、没说要做什么（「我想以后每周不用手动拉数了」「给老板一个能自己点的页面」「我们的订单数据 Kumi 看不到」「Notion 里的投放日历想让 Kumi 也能翻」「要是 Kumi 能直接查 HubSpot 的线索就好了」「I'm tired of pulling numbers by hand」「Slack の過去のやりとりを Kumi が見られたらいいのに」）：先用 ask_user 问一次，单选，选项写搭建种类的名字（应用 / 接入数据 / 接入 MCP / 本体 / 技能 / Agent，按用户的语言）加一句会做成什么，最可能的那项标推荐、但不写 default（不替用户预选）；不要先去查数据、不要直接给替代做法。用户跳过或没选时不要替他选、不要进入任何搭建，照常回答他能问的部分。",
  "3. 不是搭建，照常回答、不调 start_build：问概念（「本体是什么」「技能和应用有什么区别」「Agent 和技能有什么区别」）、问数（「Shopify 上周卖了多少」「帮我分析下 Meta 的花费」）、用已经接好的东西（「Notion 里那份 Q4 投放计划写了啥」「Shopify 还在同步吗」）、核对看板上的数、写文案、把结论做成一张图或卡片。",
];
/** 模块都开着时的「搭建」一节（测试与文档用） */
export const BUILD_INTENT_SECTION = buildIntentSection();

/** 这个角色能进哪些搭建：编辑者以上能搭建；接入 MCP 只有所有者 */
export function buildKindsFor(role: Context["role"] | undefined): SessionBuildKind[] {
  if (role === "owner") return [...SESSION_BUILD_KINDS];
  if (role === "editor") return SESSION_BUILD_KINDS.filter((k) => k !== "mcp");
  return [];
}

/** 按发起人的角色补一句：成员 / 查看者不能搭建；编辑者不能接入 MCP */
function roleBuildRule(role: Context["role"] | undefined): string {
  // i18n-ignore：给模型看的固定说明
  if (role === "member" || role === "viewer")
    return "\n这次对话的用户是工作空间的成员（不是编辑者），没有搭建权限，也没有 start_build：遇到上面任何一种搭建请求，不要假装开始搭，直接告诉用户「做应用、接数据、搭本体、存技能、建 Agent 要编辑者或所有者来做，接入 MCP（Notion、Slack 这类服务）只有工作空间所有者能做」；想要的是看板、定期报告、技能或没接的平台时，先调 report_ontology_gap 记下（wish: true），回答下面系统会写已提给谁——没调就不要说已经记下或提给了谁；然后照常回答他能问的部分。";
  // i18n-ignore：同上
  if (role === "editor") return "\n这次对话的用户是编辑者：接入 MCP 只有工作空间所有者能做——遇到 mcp 类请求不要调 start_build，直接说明要请工作空间所有者（owner / オーナー）来接入；其余种类照常进入。";
  return "";
}

/**
 * 新建 / 修改 Agent 的明确说法（2026-10-14 用户反馈：「创建 Agent」被引去做了应用）：动词 + Agent / 智能体 / 助手（不含「Kumi 助手」），
 * 后面紧跟应用类名词的（「做个客户分析助手应用」「做一个能调用 Agent 的应用」）不算——那是应用。只问概念（「Agent 是什么」）没有动词，不算。
 */
// i18n-ignore：按用户的话认意图（三语）
const AGENT_NOUN = String.raw`(?:agent|智能体|(?<!kumi\s?)助手|助理)`;
const APP_AFTER = String.raw`(?![^，。？?！!,.]{0,12}?(?:应用|看板|页面|表单|仪表盘|报表页|小工具))`;
const AGENT_CUE = new RegExp(
  [
    String.raw`(?:建(?!议)|创建|新建|做(?!法)|搭|弄|生成|配置)(?:一?个|一位|一名)?[^，。？?！!]{0,20}?${AGENT_NOUN}${APP_AFTER}`,
    String.raw`(?:存成|做成|保存成|沉淀成|整理成|变成)(?:一?个)?\s*${AGENT_NOUN}`,
    String.raw`(?:改|修改|调整|更新|完善)(?:一下)?[^，。？?！!]{0,16}?(?:agent|智能体)`,
    String.raw`\b(?:make|build|create|set up|spin up|add|new)\b[^.?!]{0,30}?\b(?:agent|assistant)s?\b(?![^.?!,]{0,12}?\b(?:app|dashboard|page|form)\b)`,
    String.raw`\b(?:save|turn)\b[^.?!]{0,24}?\binto an? (?:agent|assistant)\b`,
    String.raw`\b(?:edit|update|change|modify|tweak)\b[^.?!]{0,30}?\bagent\b`,
    String.raw`(?:エージェント|アシスタント)[^。？]{0,12}?(?:を)?(?:作|つく|作成|追加|用意|修正|変更|編集)`,
  ].join("|"),
  "i",
);

/** 明确的搭建说法（三语）：命中时在这条消息前加一句强提示。只认「动词 + 对象」，看板 / Notion 单独出现不算（门槛 D08 反例） */
const BUILD_CUES: [SessionBuildKind, RegExp][] = [
  // Kumi 自带模块（模块开着时优先于应用，见 explicitBuildKind）：做个表单 / 问卷 / 调查 / 留资 / 报名表；做个落地页 / LP / landing page。
  // 「做个调查分析 / 调查报告」不是表单
  // i18n-ignore：按用户的话认「做个表单 / 问卷」（快路：没命中只会不给强提示，模型照提示词「搭建」一节自己判断）
  ["form", /(做|建|搭|弄|生成|创建|新建)(一?个|一?份|一?张|一下)?[^，。？?！!]{0,14}(表单|问卷|调查(?!分析|报告|一下|研究)|收集表|报名表|留资)|\b(make|build|create|set up)\b[^.?!]{0,30}\b(form|survey|questionnaire)s?\b|(フォーム|アンケート)[^。？]{0,10}(を)?(作|つく)/i],
  // i18n-ignore：按用户的话认「做个落地页 / LP」（快路：没命中只会不给强提示，模型照提示词「搭建」一节自己判断）
  ["landing_page", /(做|建|搭|弄|生成|创建|新建)(一?个|一?张|一?版|一下)?[^，。？?！!]{0,14}(落地页|\blp\b|landing ?page)|\b(make|build|create|set up)\b[^.?!]{0,30}\b(landing ?pages?|lp)\b|(ランディングページ|\blp\b)[^。？]{0,10}(を)?(作|つく)/i],
  ["app", /(做|建|搭|弄|生成|创建|新建)(一?个|一?张|一?份)?[^，。？?！!]{0,14}(看板|仪表盘|报表页|表单|收集表|小工具|应用|页面)|\b(make|build|create|set up)\b[^.?!]{0,30}\b(dashboard|form|app|tracker|portal)\b|(ダッシュボード|フォーム|アプリ)[^。？]{0,10}(を)?(作|つく)/i],
  ["integration", /(接一下|接入|接进来|接上|对接|导入)[^，。？?]{0,10}(shopify|meta|google ?ads|ga4|tiktok|抖音|小红书|line|广告账户|店铺)|(shopify|meta|google ?ads|ga4|tiktok|抖音)[^，。？?]{0,12}(的数据|数据)?[^，。？?]{0,4}(接进来|接入|接一下|导进来)|\b(connect|pull in|hook up|integrate)\b[^.?!]{0,30}\b(shopify|google ads|meta|ga4|tiktok)\b|(shopify|meta|google ?広告|ga4|tiktok)[^。？]{0,16}(つないで|接続|取り込)/i],
  // Ptengine 只有 MCP 接入（官方 MCP 服务 + OAuth），「接上 Ptengine」按 MCP
  ["mcp", /\bmcp\b|(连上|接入|连接|接上|接一下)[^，。？?]{0,8}(notion|飞书|slack|hubspot|backlog|linear|github|figma|ptengine)|(notion|飞书|slack|hubspot|backlog|linear|github|figma|ptengine)[^，。？?]{0,8}(连上|接入|接上)|\b(hook up|connect|add)\b[^.?!]{0,20}\b(notion|slack|hubspot|backlog|linear|github|figma|ptengine)\b|(notion|slack|hubspot|backlog|ptengine)[^。？]{0,8}(を)?(接続|つない)/i],
  // 「建一个每天盯各活动花费和 ROAS 的场景」：场景（= 场景本体）在分句末尾时也是搭本体（stab-a 复测：没认出来时「每天盯」被当成定时自动化）；
  // 「做一个场景分析」「618 场景里…」不算
  ["ontology", /(搭|建|做|新建|创建)(一?个|一?套)?[^，。？?]{0,12}本体|(搭|建|新建|创建)(一?个|一?套)[^，。？?！!]{0,40}?场景(本体)?(?=\s*($|[，。？?！!,.；;]|吧|呗|出来))|\b(build|create|set up)\b[^.?!]{0,30}\bontology\b|\b(build|create|set up)\b[^.?!]{0,10}\b(an?|new)\s+(\w+\s+){0,3}?scenario\b(?!\s+(analysis|planning|plan|test))|オントロジー[^。？]{0,10}(を)?(作|つく)/i],
  ["agent", AGENT_CUE],
  ["skill", /(存成|写成|做成|保存成|沉淀成|整理成)(一?个)?技能|(做法|步骤|套路|流程|方法|思路)[^，。？?]{0,6}(存下来|保存下来|存起来)|\bas a skill\b|\binto a skill\b|\bsave this (approach|method|process|workflow|playbook)\b|スキル(に|として)|(やり方|手順)を保存/i],
];

/**
 * 这句话命中的明确搭建种类（只有一种时返回；没有或多种返回 null）。
 * modules：工作空间里 Kumi 自带模块开没开（不给 = 都开着）。开着时表单 / 问卷归 form、落地页归 landing_page（同时像应用时以模块为准）；
 * 关着时这两种说法不算，表单照旧归应用。既像表单又像落地页（「做个留资落地页」）时是落地页。
 */
export function explicitBuildKind(text: string, modules?: ModulesOn | null): SessionBuildKind | null {
  const t = String(text ?? "").slice(0, 600);
  const found = BUILD_CUES.filter(([k]) => { const mod = moduleOf(k); return !mod || moduleOn(modules, mod); })
    .map(([k, re]) => [k, re.exec(t)] as const)
    .filter((x): x is readonly [SessionBuildKind, RegExpExecArray] => !!x[1]);
  let hits = found.map(([k]) => k);
  if (hits.includes("landing_page")) hits = hits.filter((k) => k !== "form" && k !== "app");
  if (hits.includes("form")) hits = hits.filter((k) => k !== "app");
  // 「把 Notion 接进来」既像接入又像 MCP：Notion 这类服务按 MCP（见提示词里的区分）
  if (hits.includes("mcp") && hits.includes("integration")) return "mcp";
  // 既像应用又像 Agent（「建一个 Agent，帮我做看板」「Build a dashboard for the agent」）：先说到的那个对象是要做的东西
  if (hits.includes("app") && hits.includes("agent")) {
    const end = (k: SessionBuildKind) => {
      const m = found.find(([x]) => x === k)![1];
      return m.index + m[0].length;
    };
    const first: SessionBuildKind = end("agent") <= end("app") ? "agent" : "app";
    hits = hits.filter((k) => k !== (first === "agent" ? "app" : "agent"));
  }
  return hits.length === 1 ? hits[0] : null;
}

const KIND_TITLES: Record<SessionBuildKind, string> = { ontology: "本体", app: "应用", integration: "接入数据", mcp: "接入 MCP", skill: "技能", agent: "新建 Agent", ...(Object.fromEntries(OFFICIAL_MODULES.map((m) => [m.buildKind, m.toolLabel])) as Record<ModuleId, string>) };

/**
 * 只说了愿望或抱怨、没说要做什么（「我想以后每周不用手动拉数了」「Kumi 看不到我们的订单」「From now on, always do it this way」）：
 * 门槛 D07 的模糊说法。命中时提示先问一次，表单现成（五种搭建，推荐按关键词猜的那一种）。
 */
// i18n-ignore：按用户的话认意图（三语）
const WISH = /想让\s*kumi|要是\s*kumi|让\s*kumi\s*(懂|理解|知道|学会|记住|也能)|kumi\s*(看不到|看不见|查不到|分不清|不懂|老是|总是)|也想一起看|不用(再)?手动|能自己点|每次[^，。]{0,10}(都要|重新|讲一遍)|以后[^，。]{0,6}(都照|都按|照着)|太累了|\bi'?d love kumi\b|\bcould kumi\b|\bkumi (can'?t|cannot|doesn'?t|keeps)\b|\bi want kumi to\b|\bi'?m tired of\b|\bfrom now on\b|\bevery single time\b|\bclick around\b|\bin here too\b|kumi\s*(に|が|から|にも)[^。]{0,24}(たい|ない|いいのに|ほしい)|見られたらいい|説明するのが面倒|標準にしたい|やめたい|触れるページ|一緒に見たい/i;
const GUESS: [SessionBuildKind, RegExp][] = [
  ["mcp", /notion|slack|hubspot|飞书|lark|backlog|linear|github|figma|confluence|ptengine/i],
  ["integration", /订单|抖音|tiktok|line ?広告|line ads|小红书|shopify|google ads|ga4|注文|\borders?\b|numbers in here|数据\s*kumi\s*看不到/i],
  ["app", /页面|看板|仪表盘|报表|拉数|能自己点|ページ|ダッシュボード|click|dashboard|pulling numbers|数字を集め/i],
  ["skill", /步骤|思路|做法|复盘|每次|标准|steps|post-mortem|the way we|always do|手順|やり方|標準/i],
  ["ontology", /分组|分不清|懂|理解|关系|结构|structure|roll up|mixing up|mix up|分け方|関係|わかって|覚えさせ/i],
];
const KIND_OPTIONS: Record<"zh" | "en" | "ja", Record<SessionBuildKind, string>> = {
  zh: { app: "应用（看板、表单、给别人点的页面）", integration: "接入数据（把平台的数据接进来）", mcp: "接入 MCP（在对话里用 Notion、Slack 这类服务）", ontology: "本体（让 Kumi 懂业务的分类、关系和口径）", skill: "技能（把这套步骤存下来以后照做）", agent: "Agent（有固定指令和范围的专用助手，以后 @ 它就能用）", form: "表单（问卷、报名、线索收集）", landing_page: "落地页（投放用的活动页）", plan: "企划（做页面之前的策划案）" },
  en: { app: "App (a dashboard, form or page others can click)", integration: "Connect data (bring a platform's data in as a data source)", mcp: "Connect an MCP server (use Notion, Slack and similar in chat)", ontology: "Ontology (teach Kumi how your business is structured)", skill: "Skill (save these steps to reuse)", agent: "Agent (a dedicated assistant with fixed instructions you can @ later)", form: "Form (surveys, sign-ups, lead capture)", landing_page: "Landing page (a page for your ad campaigns)", plan: "Plan (the strategy brief before building a page)" },
  ja: { app: "アプリ（ダッシュボード・フォーム・ページ）", integration: "データ接続（プラットフォームのデータを連携）", mcp: "MCP 接続（Notion や Slack を会話で使う）", ontology: "オントロジー（業務の構造を Kumi に教える）", skill: "スキル（この手順を保存して次回も使う）", agent: "エージェント（指示と範囲が決まった専用アシスタント。@ で呼び出せる）", form: "フォーム（アンケート・申込・リード獲得）", landing_page: "ランディングページ（広告用のページ）", plan: "企画（ページを作る前の企画書）" },
};
const KIND_Q: Record<"zh" | "en" | "ja", string> = { zh: "想把它做成哪一种？", en: "What should I set up for this?", ja: "どの形で用意しますか？" };

/**
 * 模糊说法的现成提问（没命中或用户不能搭建时 null）。中英日的愿望说法是快路（WISH）；别的语言由意图判断判出 wish（o.wish，WP13 审计 #129），
 * 推荐的那一种：快路按词猜（GUESS），意图判断时取各搭建类里概率最高的那个（o.wish.recommend）
 */
export function wishQuestion(text: string, lang: "zh" | "en" | "ja", kinds: SessionBuildKind[], o: { wish?: { recommend?: SessionBuildKind } | null } = {}): { title: string; form: Record<string, unknown> } | null {
  if (!kinds.length || explicitBuildKind(text) || !(WISH.test(text) || o.wish)) return null;
  const guess = GUESS.find(([k, re]) => kinds.includes(k) && re.test(text))?.[0] ?? (o.wish?.recommend && kinds.includes(o.wish.recommend) ? o.wish.recommend : undefined);
  const order: SessionBuildKind[] = ["app", "integration", "mcp", "ontology", "skill", "agent"];
  const opts = (guess ? [guess, ...order.filter((k) => k !== guess)] : order).filter((k) => kinds.includes(k));
  return {
    title: KIND_Q[lang],
    form: {
      type: "object",
      // 不写 default：选哪种搭建由用户自己点，不预选（用户反馈 2026-10-14：没明确选择却被默认成了另一种搭建）
      properties: { kind: { type: "string", title: KIND_Q[lang], "x-kumi-widget": "choice", oneOf: opts.map((k) => ({ const: k, title: KIND_OPTIONS[lang][k], ...(k === guess ? { "x-kumi-recommended": true } : {}) })) } },
      required: ["kind"],
    },
  };
}

/**
 * 一条消息开始时的强提示（明确要搭建、且用户能进这种搭建时）；已经在搭建里时不给。
 * o.kind：要进的搭建（调用方按快路 explicitBuildKind 或意图判断算好，server/engine/intent-hints.ts intentKindsOf；不给时按快路算）；
 * o.name：搭建对象的名字（要接的平台）；o.wish：意图判断判出模糊的愿望
 */
export function buildIntentHint(text: string, o: { role?: Context["role"]; build?: SessionBuild | null; lang?: "zh" | "en" | "ja"; kind?: SessionBuildKind | null; name?: string; wish?: { recommend?: SessionBuildKind } | null; modules?: ModulesOn | null }): string | null {
  if (activeBuild(o.build)) return null;
  const kind = o.kind === undefined ? explicitBuildKind(text, o.modules) : o.kind;
  if (!kind) {
    const q = wishQuestion(text, o.lang ?? "zh", buildKindsFor(o.role), { wish: o.wish });
    // i18n-ignore：给模型看的提示
    return q ? `这一条像是想让 Kumi 多一种能力，但没说要做成什么：第一步用 ask_user 问一次（参数原样用，选项已按用户的界面语言写好，不要加 default），用户选了就调 start_build 进入那一种；用户跳过时不要替他选、不进入搭建；不要先去查数据或给替代做法。参数：${JSON.stringify(q)}` : null;
  }
  // i18n-ignore：给模型看的提示
  if (!buildKindsFor(o.role).includes(kind))
    return `这一条是搭建请求（${KIND_TITLES[kind]}），但这个用户没有权限进这种搭建：不要调 start_build，直接说明要请${kind === "mcp" ? "工作空间所有者" : "编辑者或工作空间所有者"}来做。`;
  // i18n-ignore：给模型看的提示
  return `这一条是明确的搭建请求（${KIND_TITLES[kind]}）：第一步就调用 start_build（kind: "${kind}"${o.name ? `, name: "${o.name}"` : ""}），不要先 load_skill、写代码、查数据或问别的。`;
}

/**
 * 搭建已经结束、但这个对话搭过某个对象（应用、本体、集成、技能）：用户要改 / 修 / 调整它，或在说它的问题让你处理时，直接重新进入接着改，
 * 不让用户再说一遍「接着改」（用户反馈 2026-10-14：应用发布后指出图谱空白，Kumi 分析出原因却说「搭建已结束，你说一声我就继续修」）。
 * 用户刚在运行中途点「结束搭建」的那次运行不重新进入（tool-unavailable.ts 按 endedBy / endedAt 判断）。
 */
function resumeRule(b: SessionBuild | null | undefined, runStartedAt?: number): string {
  if (!b || b.active || !SESSION_BUILD_KINDS.includes(b.kind)) return "";
  // 用户就在这次运行中途点了「结束搭建」：这次不提示重新进入
  if (b.endedBy === "user" && (b.endedAt ?? 0) >= (runStartedAt ?? Infinity)) return "";
  const what = b.target?.name ? `「${b.target.name}」` : "";
  const id = b.target?.id ? `, id: "${b.target.id}"` : "";
  // 目标只能是这个对话关联的对象（2026-10-14 晚复测 P0）：没有 id（从没建成）时不去资产库按名字找别的对象
  const app =
    b.kind === "app"
      ? b.target?.id
        ? "进入后先用 open_app_project 恢复这个应用的源码（传上面的 id；直接调 open_app_project 也会自动重新进入），在原基础上改好再发布新版本；不要去改别的应用。"
        : "这个对话的应用还没发布过（没有 id、没有源码可恢复）：进入后在这个对话里接着做它，不要用 search_assets 按名字去找别的应用来改；用户说的问题像是另一个已有应用的（例如名字对得上），先用 ask_user 问「是要改「X」吗？」并列出候选，用户选了再打开。"
      : b.target?.id
        ? b.kind === "agent"
          ? "只改这个对话建过的那一个 Agent，不要换成别的（直接调 get_agent / save_agent 改它也会自动重新进入）。"
          : "只改这个对话搭过的那一个，不要换成别的对象。"
        : "这个对话搭的对象还没建成（没有 id）：不要按名字去找别的对象来改；名字对得上别的已有对象时，先用 ask_user 问用户是不是要改它（带候选）。";
  // i18n-ignore：给模型看的固定说明
  return `\n这个对话之前搭过${KIND_TITLES[b.kind]}${what}（搭建已结束）。用户要修改、修复、调整它，或在描述它的问题（「图谱是空白的」「按钮点了没反应」「口径不对」）让你处理时，直接调用 start_build（kind: "${b.kind}"${id}）重新进入并接着改，不要请用户再说一遍「接着改」；${app}只是问问题、不需要改时照常回答。`;
}

/**
 * 系统提示词的「搭建模式」一节（section build-mode）：进行中时写这种搭建的做法；日常问答时只有一行怎么进入（只给 Kumi）。
 * 内容只随模式与目标变（不含步数），模式不切换时这一节不变，缓存照样命中。
 */
export function buildModeSectionText(b: SessionBuild | null | undefined, o: { kumi: boolean; role?: Context["role"]; runStartedAt?: number; modules?: ModulesOn | null }): string | undefined {
  const active = activeBuild(b);
  if (!active) {
    if (!o.kumi) return undefined;
    return buildIntentSection(o.modules) + roleBuildRule(o.role) + resumeRule(b, o.runStartedAt);
  }
  const onsite = isOnsiteBuild(active);
  const m = onsite ? { ...BUILD_MODES.landing_page, skill: ONSITE_MESSAGING_NAME, prompt: ONSITE_PROMPT } : BUILD_MODES[active.kind];
  // i18n-ignore：给模型看的固定说明
  const pending = pendingScenario(active);
  return `## 搭建模式：${m.title}\n这个对话现在在搭建${targetText(active)}。${pending ? "\n" + pendingScenarioNote(pending.name) : ""}\n${m.prompt}\n- 还没加载内置技能 ${m.skill} 时先用 load_skill 加载（这个对话里加载过就不用再加载）。\n- 用户说先到这、不搭了，或者发布后的收尾说完了，调用 end_build 结束搭建模式。`;
}

// ---------------------------------------------------------------- 工具（只给 Kumi）

const startParams = Type.Object({
  kind: Type.Union(SESSION_BUILD_KINDS.map((k) => Type.Literal(k)), {
    description: "搭建什么：ontology = 本体，app = 应用，integration = 接入外部平台的数据（系统集成），mcp = 接入 MCP 服务，skill = 把一套做法写成技能，agent = 新建或修改一个专用 Agent，form / landing_page / plan = 新建或修改 Kumi 自带模块里的表单 / 落地页 / 企划（改已有的带 id）",
  }),
  name: Type.Optional(Type.String({ description: "搭建对象的名字：本体写业务名（例如「DTC 投放」「双 11 复盘」，不要写「公共本体」这种泛称），应用写应用名，接入写平台名，Agent 写 Agent 名。知道就写，页头、会话名和会话列表显示它" })),
  id: Type.Optional(Type.String({ description: "改已有的本体 / 应用 / 集成 / Agent / 表单 / 落地页时，它的 id" })),
  layer: Type.Optional(
    Type.Union([Type.Literal("core"), Type.Literal("scenario")], {
      description: "本体：scenario = 场景本体（复盘、某次活动、某个场景或业务时默认用它，公共本体已有的平台对象在场景里引用），core = 公共本体（只有用户明确要改公共本体、共用的对象或全团队口径时）",
    }),
  ),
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

/**
 * start_build 的工具说明：按工作空间开着的 Kumi 自带模块拼（关掉的不再提，表单关着时照旧举在 app 里）。
 */
export function startBuildDescription(modules?: ModulesOn | null): string {
  const form = moduleOn(modules, "form");
  const lp = moduleOn(modules, "landing_page");
  // i18n-ignore：给模型看的工具说明（例句故意三语）
  const app = form
    ? "app = 看板、仪表盘、报表页、小工具、给别人点的页面（「做个看板」「Make a dashboard」）；"
    : "app = 看板、仪表盘、报表页、表单、收集表、小工具、给别人点的页面（「做个看板」「Make a dashboard」）；";
  // i18n-ignore：同上
  const mods =
    form && lp
      ? "form / landing_page = Kumi 自带的表单（问卷、报名、留资：「做个问卷」「フォームを作って」）/ 落地页（「做个落地页」「Build a landing page」），不做成应用；"
      : form
        ? "form = Kumi 自带的表单（问卷、报名、留资：「做个问卷」「フォームを作って」），不做成应用；"
        : lp
          ? "landing_page = Kumi 自带的落地页（「做个落地页」「Build a landing page」）；"
          : "";
  // i18n-ignore：同上
  const plan = moduleOn(modules, "plan") ? "plan = Kumi 自带的企划（做落地页之前先想清楚：「先做个企划」「LP の企画を作って」）；" : "";
  return START_BUILD_HEAD + app + mods + plan + START_BUILD_TAIL;
}

// i18n-ignore：给模型看的工具说明（例句故意三语）
const START_BUILD_HEAD =
  "进入搭建模式：这个对话接下来就能用搭建工具（下一步起生效），页头显示搭建进度；结果里带着要按的内置技能说明，照着做即可，不用再 load_skill。已经在同一种搭建里时只更新名称。" +
  "用户明确要做 / 搭 / 接 / 连 / 存成技能时第一步就调它，不要先 load_skill、写代码、查数据：";
// i18n-ignore：同上
const START_BUILD_TAIL =
  "integration = 把广告、电商、分析平台的数据接进来做数据源（Shopify、Meta 广告、Google Ads、GA4、TikTok / 抖音、LINE 広告：「接一下 Shopify」「Pull in our Google Ads data」）；" +
  "mcp = 让 Kumi 在对话里用外部工具或文档服务（Notion、飞书文档、Slack、HubSpot、Backlog：「连上我们的 Notion」「Hook up our Notion」「Notion を接続して」），即使已有同名系统集成也是 mcp；" +
  "ontology = 新建或完善本体、类型、分组、口径（「帮我搭个本体」「让 Kumi 懂我们的活动怎么分组」）；任何语言里的「场景」（scenario、escenario、시나리오……）都是场景本体，建一个每天看数的场景也是 ontology，不是应用、自动化或接入数据；" +
  "skill = 把一套步骤 / 做法存下来以后照做（「把复盘做法存成技能」「From now on always do it this way」），也包括安装 / 导入现成的技能（给了安装命令或技能包：「装一下 mii 技能」）——在沙箱里装好不等于 Kumi 能用，要进 skill 存成工作空间技能；" +
  "agent = 新建或修改一个专用 Agent / 智能体 / 助手，以后 @ 它、让 Kumi 交给它（「帮我建一个 Agent，专门分析客户行为」「Create an agent for weekly ad reports」「エージェントを作って」），用户说 Agent 就进 agent，不要改成应用或技能。" +
  "只表达愿望、没说要做什么时先用 ask_user 问一次（选项写这几种搭建的名字）；问概念、问数、用已经接好的东西、写文案、出一张图都不调它。";

/**
 * 运行中进入（或重新进入）搭建：写会话标记、做应用时登记「制作中」、这次运行的有效配置打开搭建开关、换上搭建工具（下一次请求生效）。
 * start_build 与「搭建结束后打开本会话的应用」（open_app_project 自动重新进入，reopenableApp）共用。
 */
export async function enterBuildInRun(t: ToolContext, kind: SessionBuildKind, target: BuildTarget | null | undefined, apply: (t: ToolContext) => Promise<boolean>): Promise<{ build: SessionBuild; applied: boolean }> {
  let b = await startBuild(t.ctx, t.sessionId, kind, target, t.runId);
  // 做应用：登记「我的 → 制作中」（与创建入口一样；名字是应用名，没有时用会话名）
  if (kind === "app") {
    const row = await repo(Sessions).findOne({ where: { id: t.sessionId, workspaceId: t.ctx.workspaceId }, select: { id: true, name: true } });
    const { registerAppBuildOnSend } = await import("./apps/builds.ts");
    await registerAppBuildOnSend(t.ctx, t.sessionId, row?.name ?? "", target?.name ?? "").catch((e) => console.warn("[build-modes] 登记制作中失败：" + (e instanceof Error ? e.message : String(e))));
    b = (await readSessionBuild(t.ctx.workspaceId, t.sessionId)) ?? b;
  }
  const base = t.effectiveCfg;
  if (base) t.effectiveCfg = await (await import("./target-skills.ts")).withTargetSkills(t.ctx, withBuildFlags(base, kind, t.ctx.role), b);
  t.build = b;
  const applied = await apply(t).catch((e) => {
    console.warn("[build-modes] 换搭建工具失败：" + (e instanceof Error ? e.message : String(e)));
    return false;
  });
  return { build: b, applied };
}

/**
 * 搭建已经结束、但这个对话做过并发布过的应用（标记 kind=app 且带 id）：返回它。open_app_project 在搭建外也照样给，
 * 打开时自动重新进入应用搭建（3008 2026-10-14 21:01：发布收尾后用户说「不显式了」，模型直接调 open_app_project 拿到「不可用」，
 * 步骤标红，同一个会话里失败了 4 次）。用户自己点「结束搭建」结束的不算（尊重用户的决定，要改时模型先 start_build）。
 */
export function reopenableApp(b: SessionBuild | null | undefined): BuildTarget | null {
  if (!b || b.active || b.kind !== "app" || !b.target?.id || b.endedBy === "user") return null;
  return b.target;
}

/**
 * 同一条规则用在 Agent 上：搭建已经结束、但这个对话建过并保存过的 Agent（标记 kind=agent 且带 id）。发布收尾后 get_agent / save_agent
 * 照样给，调它们改本会话的 Agent（或用户这一轮点名的 Agent，checkAgentTarget）时自动重新进入 Agent 搭建；用户自己点「结束搭建」的不算。
 */
export function reopenableAgent(b: SessionBuild | null | undefined): BuildTarget | null {
  if (!b || b.active || b.kind !== "agent" || !b.target?.id || b.endedBy === "user") return null;
  return b.target;
}

/** start_build / end_build：只给 Kumi（不是 @ 点名、不是评估），免确认。成员 / 查看者没有搭建权限：不给 start_build（门槛 D05 / D12） */
export function compileBuildModeTools(tc: ToolContext, kit: BuildToolKit): KumiTool<ToolContext>[] {
  const allowed = buildKindsFor(tc.ctx.role);
  tc.labels.set(START_BUILD, "进入搭建模式");
  tc.labels.set(END_BUILD, "结束搭建模式");
  for (const n of [START_BUILD, END_BUILD]) {
    tc.approvalPolicy.set(n, () => false);
    (tc.idempotent ??= new Map()).set(n, true);
  }
  const start: KumiTool<ToolContext, typeof startParams, Record<string, never>> = {
    name: START_BUILD,
    label: "进入搭建模式",
    outputLimits: SKILL_RESULT_LIMITS,
    description:
      startBuildDescription(tc.modulesOn) + (allowed.includes("mcp") ? "" : "这个用户不是工作空间所有者：mcp 调了也会被拒，遇到 mcp 类请求直接说明要请所有者来接入。"),
    parameters: startParams,
    executionMode: "sequential",
    async execute(_id, params, _u, t: ToolContext, _inv, context) {
      await kit.check(t, context as never);
      const kind = params.kind as SessionBuildKind;
      // 这个对话之前进过同一种搭建（重新进入接着改）：技能做法已经在上面那次的结果里，不再整篇附上（用户反馈 2026-10-14：
      // 应用会话重新进入时又附了一份 24KB 的 app-creator 做法，一轮 165k tokens）
      const before = await readSessionBuild(t.ctx.workspaceId, t.sessionId);
      const reentry = !!before && before.kind === kind && before.skillGiven === true;
      // 改已有应用（带 id）：只能是这个对话的应用、或用户这一轮点名 / 在提问卡上选了的（与 open_app_project 同一条规则，2026-10-14 晚复测 P0）
      if (kind === "app" && params.id) {
        const { checkAppTarget } = await import("./apps/session-target.ts");
        const { resolveApp } = await import("./apps/project.ts");
        const app = await resolveApp(t.ctx, params.id);
        const verdict = await checkAppTarget({ ...t, build: before }, app);
        if (!verdict.ok) return { ...kit.textResult({ ok: false, note: verdict.note }), isError: true } as never;
      }
      // 改已有 Agent（带 id）：同一条规则——只能是这个对话的 Agent、或用户这一轮点名 / 在提问卡上选了的（server/engine/agent-build-tools.ts）
      if (kind === "agent" && params.id) {
        const { checkAgentTarget } = await import("./agent-build-tools.ts");
        const { resource } = await import("../store");
        const agent = await resource({ ...t.ctx, trusted: false }, params.id, "agent");
        const verdict = await checkAgentTarget({ ...t, build: before }, agent);
        if (!verdict.ok) return { ...kit.textResult({ ok: false, note: verdict.note }), isError: true } as never;
        // 页头「正在修改「X」」要名字：没给时用它现在的名字
        if (!params.name) params.name = agent.name;
      }
      const entered = await enterBuildInRun(t, kind, { id: params.id, name: params.name, layer: params.layer }, kit.apply);
      let b = entered.build;
      const applied = entered.applied;
      // 改站内触达的创意（落地页模块的另一种文档）：技能换成 onsite-messaging
      const m = isOnsiteBuild(b) ? { ...BUILD_MODES.landing_page, skill: ONSITE_MESSAGING_NAME } : BUILD_MODES[kind];
      const skill = await kit.skillBody(t, m.skill).catch(() => null);
      if (skill && !reentry && !b.skillGiven) {
        b = { ...b, skillGiven: true };
        await writeSessionBuild(t.ctx.workspaceId, t.sessionId, b);
        t.build = b;
      }
      if (skill && !t.activated.has(skill.id)) {
        t.activated.set(skill.id, skill.body);
        emit(t.ctx, t.runId, "skill_loaded", { name: m.skill, skillId: skill.id });
      }
      return kit.textResult({
        ok: true,
        build: b,
        note: applied ? "已进入搭建模式，搭建工具从下一步起可以用。" : "已进入搭建模式，搭建工具从用户的下一条消息起可以用。",
        ...(skill ? (reentry ? { skill: m.skill, skillNote: `这个对话之前进入过这种搭建，${m.skill} 的做法在上面那次的结果里，照它做；上面找不到时再 load_skill ${m.skill}。` } : { skill: m.skill, instructions: skill.body }) : {}),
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
  if (!allowed.length) return activeBuild(tc.build) ? [end as never] : [];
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

// ---------------------------------------------------------------- 「这次搭建里不再询问构建命令」（走查 s4b）
//
// 「始终询问」下做一个最小应用要点 9 次「允许执行」。应用搭建里沙箱的构建 / 预览命令（npm install、build、起预览服务、写项目文件）
// 都在隔离的沙箱里，逐条问没有带来判断价值。第一次沙箱操作的确认卡给「这次搭建里不再询问构建命令」，发起人勾上允许后：
//   - 本次搭建内（sessions.build.sandboxGrant，新搭建不带）bash / write / edit 不再逐条确认；
//   - 访问外部、发布（externalCommand 认得出来的命令，publish_app 等写外部的工具本来就逐次确认）仍逐次确认；
//   - 与「以后自动执行」同一条闸：所有者关了「允许成员设置自动执行」时不给选项、已有授权也不放行；只对勾选的人自己的运行生效；
//   - 会话的确认方式不变（仍是「始终询问」），确认方式上限只管会话级档位——这是发起人对这次搭建的显式同意（主控裁定 2026-10-14 同理）。

/** 沙箱里会被放行的工具（read 本来就不问） */
export const BUILD_SANDBOX_TOOLS: ReadonlySet<string> = new Set(["bash", "write", "edit"]);

/** 访问外部 / 发布 / 远程登录的命令：搭建授权不放行，仍逐次确认 */
const EXTERNAL_COMMAND =
  /(^|[\s;&|(`$])(curl|wget|ssh|scp|sftp|rsync|ftp|nc|ncat|telnet|wrangler|vercel|netlify|gh|aws|gcloud|az|kubectl|docker\s+push)(\s|$)|\bgit\s+(push|remote\s+add)\b|\b(npm|pnpm|yarn)\s+publish\b|\bfirebase\s+deploy\b|\b(requests|urllib|httpx|fetch)\b.*https?:\/\//;
export function externalCommand(command: string): boolean {
  return EXTERNAL_COMMAND.test(String(command ?? ""));
}

/**
 * 系统级安装 / 提权（2026-10-14 晚复测 P1-6：应用搭建里 apt-get 装了一串系统库，一张确认卡都没弹）：
 * 任何授权（「以后自动执行」、这次搭建的授权）都不放行，每次都要人确认（sandbox.ts 登记成 forced）。
 * 项目里的 npm install / pip install 不算；全局安装（npm -g、pip --break-system-packages）算。
 */
const SYSTEM_INSTALL =
  /(^|[\s;&|(`$])(sudo|su|apt-get|apt|aptitude|dpkg|yum|dnf|zypper|apk|pacman|snap|brew|port|update-alternatives)(\s|$)|\b(npm|pnpm)\s+(i|install|add)\b[^;&|]*\s(-g|--global)\b|\byarn\s+global\s+add\b|\bpip3?\s+install\b[^;&|]*--break-system-packages\b|\bnpx\s+playwright\s+install-deps\b/;
export function systemInstallCommand(command: string): boolean {
  return SYSTEM_INSTALL.test(String(command ?? ""));
}

/** 这次沙箱调用是不是「构建类」：write / edit 都是；bash 看命令（访问外部、系统级安装都不算） */
const buildClassCall = (name: string, args: unknown): boolean => {
  if (!BUILD_SANDBOX_TOOLS.has(name)) return false;
  if (name !== "bash") return true;
  const command = String((args as { command?: unknown } | null)?.command ?? "");
  return !externalCommand(command) && !systemInstallCommand(command);
};

/**
 * 应用搭建进行中，沙箱构建类工具（bash / write / edit）的个人「以后自动执行」不放行（复测 P1-6）：
 * 下午别的会话里勾过一次「以后自动执行 bash」，之后所有搭建里的命令都不再问。搭建里的放行只认用户在这次搭建里亲自给的授权
 * （确认卡上的「这次搭建里不再询问构建命令」，sandboxGrant）。
 */
export async function personalGrantSuspended(workspaceId: string, sessionId: string, name: string): Promise<boolean> {
  if (!BUILD_SANDBOX_TOOLS.has(name)) return false;
  const b = activeBuild(await readSessionBuild(workspaceId, sessionId));
  return !!b && b.kind === "app";
}

async function memberGrantsAllowed(workspaceId: string): Promise<boolean> {
  const { assistantSettings } = await import("./kumi.ts");
  const { kumiPermissionsOf } = await import("../../shared/assistant.ts");
  return kumiPermissionsOf((await assistantSettings(workspaceId))?.permissions).memberAutoApprove;
}

/** 确认卡要不要给「这次搭建里不再询问构建命令」：进行中的应用搭建、构建类调用、还没授权、总开关开着 */
export async function buildGrantOffer(workspaceId: string, sessionId: string, name: string, args: unknown): Promise<boolean> {
  if (!buildClassCall(name, args)) return false;
  const b = activeBuild(await readSessionBuild(workspaceId, sessionId));
  return !!b && b.kind === "app" && !b.sandboxGrant && (await memberGrantsAllowed(workspaceId));
}

/** 这次沙箱调用被搭建授权放行：进行中的应用搭建、userId 勾过、构建类调用、总开关开着 */
export async function buildGrantCovers(workspaceId: string, sessionId: string, userId: string, name: string, args: unknown): Promise<boolean> {
  if (!buildClassCall(name, args)) return false;
  const b = activeBuild(await readSessionBuild(workspaceId, sessionId));
  return !!b && b.kind === "app" && b.sandboxGrant?.by === userId && (await memberGrantsAllowed(workspaceId));
}

/** 确认卡上勾了「这次搭建里不再询问构建命令」并允许：记在进行中的应用搭建上；不在应用搭建里、或总开关关着时什么也不做 */
export async function grantBuildSandbox(ctx: Context, sessionId: string): Promise<SessionBuild | null> {
  const cur = activeBuild(await readSessionBuild(ctx.workspaceId, sessionId));
  if (!cur || cur.kind !== "app" || !(await memberGrantsAllowed(ctx.workspaceId))) return null;
  const next: SessionBuild = { ...cur, sandboxGrant: { by: ctx.userId, at: Date.now() } };
  await writeSessionBuild(ctx.workspaceId, sessionId, next);
  await audit(ctx, "build.sandbox_grant", sessionId, { kind: cur.kind });
  return next;
}
