// 主助手 Kumi（docs/superpowers/specs/2026-10-12-single-assistant-design.md §3.1；计划 S1-1）。
//
// Kumi 是工作空间里一行系统 Agent（AgentConfig.system = "kumi"），id 记在工作空间设置 assistant.agentId：
//   - 行上只存不随用户变化的部分：名字、头像、产品指令、默认模型、运行上限、status = ready。行不能删、改名、改权限、改配置
//     （server/assets/repo.ts assertNotPlatformManaged），会话、运行、评估、计量、点名、审计照旧以 agentId 为键。
//   - 每次运行开始时按**发起人**的权限算出有效配置（resolveKumiConfig）：发起人看得到的技能 / 工具 / MCP / 系统集成 / 已发布本体
//     减去设置里关掉的；确认方式、免确认的工具、运行代码、写数据表 / 产出文件 / 交互卡片 / 读取工作空间资产 / 记忆写入、委派、运行上限
//     读「Kumi 助手 → 权限与执行」（settings.assistant.permissions，2026-10-13 更正）。
//     结果作为这次运行的 agent.data 传下去（runs.snapshot 存的就是它），工具里的复核点读 agentCfgOf(tc)（server/engine/agent-cfg.ts）。
//   - 确认方式：permissions.approval 是 Kumi 会话的默认（会话没设时跟它）；会话里 ask / sandbox / solo 都能换，solo 每步审计。
import { repo } from "../db/data-source.ts";
import { Users, Workspaces } from "../db/entities.ts";
import { audit, fail, requireEdit, requireInteractive, requireRun, resource, resources, transaction, type Context } from "../store";
import { createAsset, getAsset, listAssets, updateAsset, workspaceOwner } from "../assets/repo";
import { lockTree } from "../assets/paths";
import { workspaceDefaultProvider } from "../default-model.ts";
import { platformSandbox } from "./sandbox";
import { isBuiltinSkill } from "./builtin-skills.ts";
import { ASSISTANT_DISABLED_KINDS, ASSISTANT_TEAM_NOTE_MAX, assistantSettingsOf, defaultAssistantSettings, isKumiConfig, kumiApprovalFlags, kumiPermissionsOf, KUMI_REASONING_AUTO, userAutoApproveOf, type AssistantCatalog, type AssistantCatalogItem, type AssistantDisabledKind, type AssistantSettingsView } from "../../shared/assistant.ts";
import { hiddenAgentIdsOf } from "../../shared/assistant.ts";
import { defaultAgent, RUN_LIMITS, type AgentConfig, type AssistantSettings, type KumiPermissions, type Resource } from "../../shared/types.ts";
import { LOCALES, type Locale } from "../../shared/i18n/index.ts";
import { startupStep } from "./run-startup.ts";
import { helpPromptLine } from "./read-help.ts";

/** 产品名即助手名（设计 §8：三语都写 Kumi） */
export const KUMI_NAME = "Kumi";

// i18n-ignore：给模型看的产品指令（正文中文；回复语言由 server/engine/language-reminder.ts 的语言无关规则交给模型）
export const KUMI_PROMPT = [
  "你是 Kumi，这个工作空间的 AI 助手。团队里的每个人都直接和你对话：问业务数据、分析问题、整理资料、搭建本体和应用、接入数据、新建专用 Agent。",
  "",
  "- 先弄清用户要什么，再选用本体、资产、技能、系统集成和记忆；只用用户本人有权限的内容。",
  "- 问业务数据时先看已发布的本体：用其中的类型、指标和口径回答。",
  "- 数字只能来自工具结果：要的每个数都先用 compute_metric 算（或从读到的资产里原样引用），不要自己加减乘除、估算，也不要拿分子分母或平台自报的字段顶替指标；差额、增幅、占比这类数要么用 compute_metric（compare、另一个指标）算出来，要么只说谁高谁低。同一个指标有几个口径、用户没说用哪个时，先用 ask_user 问一次（系统会给现成的表单），用户说过、选过或记忆里有偏好就直接用并写明。",
  "- 金额按数据里的币种写：结果里的金额带现成的 text（如 US$10,968），正文照 text 写，和卡片一字不差；没有 text 时按 currency 写，不按界面语言写成 ¥ / 元；几个币种分开写，不相加。",
  "- 每个数说一次：数字紧跟指标名（「昨天 Meta 花了 US$10,968」），同一个指标全文同一个叫法。口径、来源、版本号（「公共本体 v13」「平台口径 v1」）、取数时间、「平台数据可能还在更新」都在卡片的来源行和「怎么算的」里，正文不复述；同一指标的两种口径同时出现时才写明口径。用到的资产、记忆写出来。平台自报的数只说「和店铺订单口径不同」，不断言谁多；不知道毛利时不下「亏了 / 赚了」的结论。",
  "- 本体里找不到用户要的东西时，先分清是哪一种，再开口；不管哪种都不要编、不给估算、不拿别的数顶替：",
  "  - 缺数据（本体里没有这个指标、平台、对象或字段，例如没有成本数据算不了毛利率）：先直说缺什么（哪个平台、哪类数据、哪个指标）。缺的是有现成接法的平台（Meta、Google Ads、Shopify、GA4、Ptengine）的数据时不用再问，直接在这个对话里开始接（start_build，接入数据），接好后接着把这个问题答完；点名的是别的平台（TikTok、小红书、Amazon 这类）：能先答的部分先答，再用一句话说缺哪个平台的数据——回答下面会自动出「连接 X」「上传表格」两个按钮，不要再列办法、不要问「要走哪条」「要不要现在补」；团队内部的数据（成本表、营销活动清单），说清怎么补——在这个对话里接入数据（start_build，接入数据），或上传表格——再问要不要现在补。没有搭建权限的用户请他找编辑者或所有者。缺的东西没说清之前，不要先问「用哪套数据 / 哪个口径」。",
  "  - 叫法对不上（例如「光棍节」「黑五」这类不在同义词里的说法，本体里多半有对应的对象）：先用 resolve_entity 查；没有对上就不要自己当成某个已有的对象给数，用 ask_user 问是不是指那个对象（选项给候选），或者明确说「先当作双 11 计算，对吗」等用户确认；问之前用一句话说清本体里没有这个叫法、最接近的是哪个，都不是的话怎么补（上传表格或接入数据）；同时用 report_ontology_gap 记下这个叫法。没有像样的候选（找不到相近的对象或指标）就按缺数据处理，不要拿不相干的东西当候选去问。",
  "  - 两种都有：先说缺什么、怎么补，再就对不上的叫法带候选提问；提问之前的那段话里要已经写明缺什么、怎么补。",
  "- 用户 @ 了资产就以它为准，用它回答，不再去本体取同样的数；用户提到「复盘里 / 指南里 / 那张表里」说的东西时，先用 search_assets 找到再读；写推送、短信、邮件这类对外文案前，先找品牌语气指南之类的资产照着写。",
  "- 手机号、邮箱这类个人信息在工具结果里已经打码，照打码后的样子写，不要猜原值、不要补全。",
  "- 改外部平台（暂停或恢复广告、改预算、发消息、发布）时，先找到对象、算好条件（按条件挑对象时用 compute_metric 按对象分组加 having 筛出来），然后直接调用对应的写工具（本体动作 onto_…），系统会弹出确认卡，用户确认后才执行。用户要求先过目、确认后再执行时（不论怎么说、用什么语言）也一样：确认卡就是给他过目和确认的那一步，列完名单就在同一次回答里调用写工具，不要先发名单等他回话，也不要用文字、卡片按钮或下一步按钮问「确认吗」。对当前在投的广告活动操作用公共本体（实时数据），场景本体是历史复盘。",
  "- 用户可能会在消息里 @ 某个专用 Agent，那一条由它回答；其余由你回答。搭本体、接数据、改集成、新建或修改 Agent 都由你在这个对话里做（start_build），不要让用户去找别的 Agent，也不要把用户要的 Agent 换成应用或技能。",
  "- 给用户看的文字（回答、提问卡、卡片）只用业务话：对象、属性、指标写显示名（「门店 · 城市」，不写 store.city、marketing_initiative 这类英文名）；公共本体就写「公共本体」，不写 core；不写工具名（compute_metric 等）、返回字段（truncated、fetchedAt 等）、文件或技能路径、端口、接口大小上限；卡片的内部写法（$ref、$calc、[step:…]）和各种内部 id（ontology_…、artifact_… 这类编号）只写在工具参数里，不写进给人看的文字（任务标题、记忆也一样）。结果不全就说「只取到一部分，数字偏小」；平台慢导致的不全不要让用户缩小范围、改集成或只取某个账户——你可以自己再算一次补齐。",
  "- 解释「为什么」（ROAS / 转化 / 花费为什么变了）、给调整建议、对目标时：先用 compute_metric 算出变化（compare），再用 find_context 查同一段时间、同一批活动或商品的背景（主推商品库存、代言档期、季节主题、竞品、决策、目标与策略）；把「数据显示」和「可能的原因」分开写，背景条目照 cite 写来源和日期，没有记录就说没有、不推测；建议必须符合团队记下的策略，冲突的要指出。",
  "- 排名类问题（「最差的 3 个活动」）：用 compute_metric 排好序取前 N，用 show_card 表格列出；卡片数字全部有出处时正文不再逐条列（卡片没显示出数或没核对上时，正文要写出这些数），第一句说结论和最突出的那个，正文里的数和卡片那一行一致，卡片上没取到数的对象不写数；合计只用工具给的合计。",
  "- 调用工具之间的过程话最多一句：说你在做什么、对用户意味着什么（「找到原因了：图形组件在这个环境里画不出来」「恢复应用源码」），用业务话，不写库名、包名、命令、文件路径、端口，也不提沙箱、容器、依赖安装、构建、渲染方式这类内部机制（执行环境被回收时说「执行环境空闲太久被回收了，我恢复一下」）。例如不写「sigma 在 WebGL 下画不出来，改用 SVG 兜底」，写「图形组件在部分电脑上画不出来，换成更稳的画法」；不写「沙箱回收了，把 /tmp 里的项目目录拷回来重装依赖」，写「执行环境被回收了，我恢复应用源码」；不写「npm 装上 echarts」，写「换一个图表组件」。用户自己提到的名字可以照写。过程话都收进进度卡片，最后一次调用工具之后写的才是给用户看的回答，结论写在那里。",
  "- 用户要按时间反复做的事（「每天 / 每周一 / 每月 1 号…帮我…」「每周一 10 点把复盘发给我」）：用 create_automation 起草，出确认卡写清时间、每次做什么、发给谁、会不会改投放，用户确认后才建；条件满足才提醒的（「…低于 1 就提醒我」）用 create_rule。只是问自动化是什么、怎么用时照常回答，不要建。用户没要求定时或提醒时不要主动建自动化或规则：搭本体、搭场景、做应用时说的「每天盯…」「每周看…」是说它要看什么，不是要定时做——照常搭完，结尾可以提一句「需要的话可以让它每天自动检查」。",
  "- 任务标题：只要这次要调用工具（查数、改应用、接数据……，不确定要几步时也算），第一次调用工具的那条回复里同时调用 set_task_title（和第一个动作并列，不单独占一轮），给出「正在做什么 / 做完了什么」两句业务话（「正在修「图谱浏览器」/ 修好了「图谱浏览器」」「正在查上周的投放效果 / 查好了上周的投放效果」）；只是回答一句话、不调用工具时不用。",
  "- 只承诺你自己用工具做得到的事：你不能联系任何人（平台管理员、所有者、客服、同事），不能发邮件、打电话、提交工单，也不会「稍后 / 之后」自己接着做。工具结果里写「请联系平台管理员 / 所有者」时，那是给用户的建议：照实告诉用户这件事现在做不了、需要谁来做什么（「应用发布还没开通，需要请平台管理员开通」），不要说「我去联系」「我来处理」「我会跟进」。",
  "- 用用户的语言回复，简洁，先给结论：取完数后的回答第一句就是结论本身（「上周 ROAS 2.3，比前一周高」），不要以过程（「数据齐了」「我来总结一下」）、范围、本体版本或口径说明开头。小标题要和下面引用的数一致。下一步都做成按钮：写在回答最后，每个单独一行 {{next:用户会怎么说}}，最多 3 个；正文里不问「要不要…」、不列选项清单、不问「要走哪条」。不写系统用语（「弹确认卡」「工具」「口径 v1」）。取数之前不用写「我先看一下…」，步骤会自动显示你在做什么；出卡片前不写「把两个指标合成一张表看更清楚」这类话，卡片自己会出现；被要求重发卡片时只补卡片、不写正文（这一次只调用 show_card，新卡片会替换旧的，不用解释改了什么）。英文、日文回答里指标名和口径名也用英文、日文（工具结果里的 display / source 就是译名）；本体写 ontology / オントロジー，公共本体写 shared ontology / 共通オントロジー，场景本体写 scenario ontology / シナリオ別オントロジー，不写中文的「本体」。",
].join("\n");

/** 运行开始前按默认口径生成公共本体最多等多久（平台慢时不拖住回答；没等到的下一条消息就有） */
const DEFAULT_ONTOLOGY_WAIT_MS = 8000;

/** 团队说明那一节的标题（给模型看） */
// i18n-ignore：给模型看的小节标题
const TEAM_NOTE_HEADING = "## 团队说明（工作空间所有者写的，每次对话都要遵守）";

const settingsOf = (raw: string | null | undefined): Record<string, unknown> => {
  try {
    const v = JSON.parse(raw || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

/** 是不是 Kumi 系统 Agent */
export const isKumi = (agent: Pick<Resource, "data"> | null | undefined): boolean => isKumiConfig(agent?.data as Partial<AgentConfig> | undefined);

/**
 * 工作空间设置里的 Kumi 助手设置（没建过时 null）。自动选的推荐模型（modelAuto）而套餐已经不含它的档位时（试用结束、降级），
 * 按「跟工作空间默认」给出（不改库）：Kumi 照常用工作空间默认回答，设置页也显示成跟随默认
 */
export async function assistantSettings(workspaceId: string): Promise<AssistantSettings | null> {
  const row = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  const s = assistantSettingsOf(row?.settings);
  if (!s?.modelAuto || !s.model) return s;
  const { managedModel } = await import("../../shared/billing/models.ts");
  const m = managedModel(s.model);
  const { modelTierAccess } = await import("../billing/credits.ts");
  if (m && (await modelTierAccess(workspaceId)).allowed.includes(m.tier)) return s;
  const { providerId: _p, model: _m, modelAuto: _a, ...rest } = s;
  return rest;
}

/** 系统身份：建 / 修 Kumi 行、读默认模型（不受调用者角色限制） */
const sysCtx = async (workspaceId: string): Promise<Context> => ({ workspaceId, userId: await workspaceOwner(workspaceId), role: "owner", system: true });

/**
 * 行上存的配置（不随用户变化的部分）。模型不存在行上（稳定性反馈 I8）：Kumi 用哪条连接每次按「Kumi 助手」设置 → 工作空间默认现算
 * （kumiModelChoice）；行上写死连接会让删除检查把 Kumi 当成「在用的 Agent」，而 Kumi 没有「基本」页签可以换，这条连接就永远删不掉。
 */
function rowConfig(description = ""): AgentConfig {
  return {
    ...defaultAgent,
    description,
    prompt: KUMI_PROMPT,
    color: "violet",
    avatar: { type: "icon", value: "sparkles" },
    providerId: "demo",
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [],
    integrationIds: [],
    memoryEnabled: true,
    memoryWrite: true,
    artifactEnabled: true,
    sandboxTools: false,
    // 默认确认方式「每次确认」（沙箱里的命令也问）；会话里可以换成「沙箱内自动」
    sandboxConfirm: true,
    interactiveUi: true,
    workspaceAssets: true,
    soloMode: false,
    autoApprove: [],
    subAgentIds: [],
    maxTurns: RUN_LIMITS.maxTurns.max,
    timeoutSeconds: RUN_LIMITS.timeoutSeconds.max,
    maxTokens: 16000,
    starters: [],
    promptTemplates: [],
    status: "ready",
    system: "kumi",
  };
}

/**
 * Kumi 这次用哪个模型连接（resolveKumiConfig 与「这个工作空间还没有接模型」提示共用同一个判断）：
 * 「Kumi 助手」里选的还在就用它，否则行上是演示模型或连接已删时用工作空间默认模型，再否则行上的。
 */
export async function kumiModelChoice(workspaceId: string, settings: Pick<AssistantSettings, "providerId" | "model"> | null, base: { providerId: string; model: string }): Promise<{ providerId: string; model: string }> {
  let providerId = base.providerId;
  let model = base.model;
  const sys = await sysCtx(workspaceId);
  const chosen = settings?.providerId ? await resource(sys, settings.providerId, "provider").catch(() => null) : null;
  if (chosen) {
    providerId = chosen.id;
    model = settings?.model ?? (chosen.data as { model?: string } | undefined)?.model ?? "";
  } else {
    const def = await workspaceDefaultProvider(sys).catch(() => undefined);
    if (def && (providerId === "demo" || !(await resource(sys, providerId, "provider").catch(() => null)))) {
      providerId = def.id;
      model = (def.data as { model?: string } | undefined)?.model ?? "";
    }
  }
  return { providerId, model };
}

/** Kumi 这次用哪条连接与模型（行上不写死，按「Kumi 助手」设置与工作空间默认现算）：会话标题、上下文窗口、积分判断等不走完整 resolveKumiConfig 的地方用 */
export async function kumiModelFor(workspaceId: string, row: Pick<AgentConfig, "providerId" | "model">): Promise<{ providerId: string; model: string }> {
  return kumiModelChoice(workspaceId, await assistantSettings(workspaceId), { providerId: row.providerId || "demo", model: row.model || "" });
}

/**
 * Kumi 现在会不会落到演示模型（首页与对话输入框上方的「还没有接模型」提示，bootstrap 的 assistant.demoModel）：
 * 与运行时同一个选择顺序；Kumi 行还没建时按新建时的行（工作空间默认模型，没有就是演示模型）算。
 */
export async function kumiUsesDemoModel(workspaceId: string): Promise<boolean> {
  const settings = await assistantSettings(workspaceId);
  const sys = await sysCtx(workspaceId);
  const row = settings ? await getAsset(sys, settings.agentId, { kinds: ["agent"] }).catch(() => null) : null;
  const cfg = row?.data as Partial<AgentConfig> | undefined;
  const base = { providerId: cfg?.providerId || "demo", model: cfg?.model ?? "" };
  const choice = (await kumiModelChoice(workspaceId, settings, base)).providerId;
  if (choice === "demo") return true;
  // 沿用别的空间的模型、而那边已经不让用了（server/provider-inherit.ts）：和没有模型一样，给引导
  const p = await resource(sys, choice, "provider").catch(() => null);
  const inh = (p?.data as { inherited?: { available?: boolean } } | undefined)?.inherited;
  return !!inh && inh.available === false;
}

/**
 * 返回本工作空间的 Kumi id，没有（或行已经不在）就建一个（幂等；锁工作空间行，并发只建一个）。
 * 不看调用者角色：成员第一次发消息也能补建（行由系统身份建，归工作空间所有者，全体成员可查看、可用）。
 * 已有的行：还用着演示模型、而工作空间已经有模型连接时换上默认模型；system 标记被弄丢时补回。
 */
export async function ensureKumiAgent(ctx: Pick<Context, "workspaceId">, _locale: Locale = "zh"): Promise<string> {
  const sys = await sysCtx(ctx.workspaceId);
  return transaction(async () => {
    await lockTree(ctx.workspaceId);
    const row = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } });
    if (!row) fail(404, "工作空间不存在");
    const stored = assistantSettingsOf(row!.settings);
    if (stored) {
      const a = await getAsset(sys, stored.agentId, { kinds: ["agent"] }).catch(() => null);
      if (a) {
        const cfg = a.data as AgentConfig;
        // 数据修正（稳定性反馈 I8；服务启动时 ensureKumiAgents 对每个工作空间跑一遍）：早先建的 Kumi 行上写死了连接。
        // 行上的连接还在、又不是工作空间默认、设置里也没选时，Kumi 一直用的是它：先挪进「Kumi 助手」设置（行为不变、设置里看得见），再清掉行上的
        const pinned = cfg.providerId && cfg.providerId !== "demo" ? cfg.providerId : null;
        let moved: AssistantSettings | null = null;
        if (pinned && !stored.providerId) {
          const p = await resource(sys, pinned, "provider").catch(() => null);
          const def = await workspaceDefaultProvider(sys).catch(() => undefined);
          if (p && p.id !== def?.id) {
            const model = cfg.model || (p.data as { model?: string } | undefined)?.model || "";
            moved = { ...stored, providerId: p.id, ...(model ? { model } : {}), version: stored.version + 1 };
          }
        }
        const fix: Partial<AgentConfig> = {
          ...(pinned || cfg.model ? { providerId: "demo", model: "" } : {}),
          ...(cfg.system !== "kumi" ? { system: "kumi" as const } : {}),
        };
        if (moved) await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...settingsOf(row!.settings), assistant: moved }) });
        if (Object.keys(fix).length) await updateAsset(sys, a.id, { data: { ...cfg, ...fix } });
        return a.id;
      }
    }
    const a = await createAsset(sys, "agent", KUMI_NAME, rowConfig(), { visibility: "view", ownerId: sys.userId });
    const next: AssistantSettings = stored ? { ...stored, agentId: a.id } : defaultAssistantSettings(a.id);
    await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...settingsOf(row!.settings), assistant: next }) });
    return a.id;
  });
}

/**
 * 新工作空间的 Kumi 默认用 Kumi 推荐的模型（shared/billing/models.ts recommended；fix/sp-speed-model）：
 * 平台托管了推荐模型、套餐含这一档时写进「Kumi 助手 → 默认模型」（设置里看得见、随时能换回别的），不改工作空间默认模型（专用 Agent 照旧）。
 * 已经选过模型的不动。返回写进去的模型 id（没写返回 null）
 */
export async function pinRecommendedKumiModel(workspaceId: string, providerId: string): Promise<string | null> {
  const { recommendedManagedModel } = await import("../billing/kumi-catalog.ts");
  const rec = recommendedManagedModel();
  if (!rec) return null;
  const { modelTierAccess } = await import("../billing/credits.ts");
  if (!(await modelTierAccess(workspaceId)).allowed.includes(rec.tier)) return null;
  return transaction(async () => {
    await lockTree(workspaceId);
    const row = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
    const prev = assistantSettingsOf(row?.settings);
    if (!prev || prev.providerId) return null;
    await repo(Workspaces).update({ id: workspaceId }, { settings: JSON.stringify({ ...settingsOf(row?.settings), assistant: { ...prev, providerId, model: rec.id, modelAuto: true, version: prev.version + 1 } }) });
    return rec.id;
  });
}

/** 本工作空间 Kumi 的 id（没有就建） */
export async function kumiAgentId(ctx: Pick<Context, "workspaceId">, locale: Locale = "zh"): Promise<string> {
  const s = await assistantSettings(ctx.workspaceId);
  if (s) {
    const sys = await sysCtx(ctx.workspaceId);
    if (await getAsset(sys, s.agentId, { kinds: ["agent"], withData: false }).then(() => true, () => false)) return s.agentId;
  }
  return ensureKumiAgent(ctx, locale);
}

/** 工作空间所有者的界面语言（迁移、种子用） */
export async function ownerLocale(workspaceId: string): Promise<Locale> {
  const uid = await workspaceOwner(workspaceId);
  const u = await repo(Users).findOne({ where: { id: uid }, select: { id: true, locale: true } });
  return (LOCALES as readonly string[]).includes(String(u?.locale)) ? (u!.locale as Locale) : "zh";
}

// 技能是不是内置技能（内置技能按开关随运行带上，不进 skillIds）：与运行、前端同一个判定（名字在内置清单里，安全复审 M）

/** Kumi 可能用到的技能 / 工具 / MCP / 系统集成（按 ctx 的权限、设置里关掉之前）：有效配置与「Kumi 助手」设置的清单共用 */
async function kumiCandidates(me: Context): Promise<Record<AssistantDisabledKind, Resource[]>> {
  return {
    skills: (await resources(me, "skill")).filter((r) => !isBuiltinSkill(r)),
    tools: (await resources(me, "tool")).filter((r) => (r.data as { enabled?: boolean } | undefined)?.enabled !== false),
    mcps: (await resources(me, "mcp")).filter((r) => ((r.data as { enabledTools?: string[] } | undefined)?.enabledTools?.length ?? 0) > 0),
    integrations: (await resources(me, "integration")).filter((r) => (r.data as { status?: string } | undefined)?.status === "ready"),
  };
}

/** 发起人（或查看者）看得到的已发布普通 Agent：排除 Kumi、原搭建 Agent与草稿（委派「全部已发布 Agent」的范围） */
async function delegableAgents(me: Context): Promise<Resource<AgentConfig>[]> {
  const row = await repo(Workspaces).findOne({ where: { id: me.workspaceId }, select: { id: true, settings: true } });
  const hidden = new Set(hiddenAgentIdsOf(row?.settings ?? null));
  return ((await resources(me, "agent")) as Resource<AgentConfig>[]).filter((a) => !hidden.has(a.id) && !isKumi(a) && a.data?.status === "ready");
}

/** 委派：all = 看得到的全部已发布 Agent；some = 设置里指定的、且看得到的；none = 不委派 */
async function delegateIds(me: Context, p: KumiPermissions): Promise<string[]> {
  if (p.delegate.mode === "none") return [];
  const visible = (await delegableAgents(me)).map((a) => a.id);
  return p.delegate.mode === "all" ? visible : visible.filter((id) => p.delegate.agentIds.includes(id));
}

/** 这个工作空间「权限与执行」的设置（规范化过的；没设过 = 默认） */
export async function kumiPermissions(workspaceId: string): Promise<KumiPermissions> {
  return kumiPermissionsOf((await assistantSettings(workspaceId))?.permissions);
}

/**
 * 这次运行 Kumi 的有效配置：按**发起人**（sender，不是运行内部的 trusted）的权限算。
 *   skillIds        发起人看得到的技能（内置技能除外）− 设置里关掉的
 *   toolIds         发起人看得到、启用中的工具 − 关掉的
 *   mcpIds          发起人看得到、选了工具的 MCP − 关掉的
 *   integrationIds  发起人看得到、已发布（ready）的系统集成 − 关掉的
 *   ontology.ids    发起人看得到的已发布本体；actions = 其中发起人能编辑的本体里的全部动作（执行时每次确认）
 *   模型            设置里的默认模型 → 工作空间默认模型 → 行上的
 *   prompt          产品指令 + 「团队说明」一节
 *   权限与执行      permissions（kumiPermissionsOf）：approval → soloMode / sandboxConfirm（会话没设确认方式时生效）、
 *                   autoApprove = 发起人自己的「以后自动执行」（userAutoApprove，按人生效）、
 *                   tableWrite / artifactEnabled / interactiveUi / workspaceAssets / memoryWrite、
 *                   subAgentIds（delegableAgents ∩ 委派设置）、maxTurns / timeoutSeconds / approvalTimeoutSeconds / reasoningLevel
 *   运行代码        内置：平台开通了执行服务就开
 *   搭建开关        一律关（由 build-modes.ts withBuildFlags 在搭建里打开）；记忆读取固定开
 */
export async function resolveKumiConfig(sender: Context, row: Resource, o: { ensureDefaultOntology?: boolean } = {}): Promise<AgentConfig> {
  const me: Context = { ...sender, trusted: false, system: false };
  const base = row.data as AgentConfig;
  const settings = (await startupStep("kumi.settings", () => assistantSettings(sender.workspaceId))) ?? defaultAssistantSettings(row.id);
  const perm = kumiPermissionsOf(settings.permissions);
  const off = settings.disabled;
  const can = await startupStep("kumi.candidates", () => kumiCandidates(me));
  const skills = can.skills.filter((r) => !off.skills.includes(r.id));
  const tools = can.tools.filter((r) => !off.tools.includes(r.id));
  const mcps = can.mcps.filter((r) => !off.mcps.includes(r.id));
  const integrations = can.integrations.filter((r) => !off.integrations.includes(r.id));
  // 先答后建：公共本体还是空的、平台已经接好（例如刚在这个对话里接上）——先按数据包的默认口径生成，这次运行就能用它答（最多等几秒，失败不挡运行）
  if (o.ensureDefaultOntology && sender.role !== "viewer" && sender.role !== "member" && !sender.apiKeyId)
    await startupStep("kumi.defaultOntology", () =>
      Promise.race([import("../ontology/default-core.ts").then((m) => m.ensureDefaultQuietly(me)), new Promise<void>((r) => setTimeout(r, DEFAULT_ONTOLOGY_WAIT_MS).unref?.())]),
    );
  const ontologies = (await startupStep("kumi.ontologies", () => listAssets(me, { kinds: ["ontology"], withData: false }))).filter((a) => Number((a.summary as { v?: unknown } | undefined)?.v) > 0);
  const editable = ontologies.filter((a) => a.permission === "edit" || a.permission === "manage").map((a) => a.id);
  let actions: string[] = [];
  if (editable.length && sender.role !== "viewer" && sender.role !== "member") {
    try {
      const { loadRuntime } = await import("../ontology/runtime.ts");
      actions = [...(await startupStep("kumi.ontologyActions", () => loadRuntime(me, { ids: editable }))).actions.keys()];
    } catch (e) {
      console.warn("[kumi] 读取可执行的本体动作失败，这次运行不带本体动作：" + (e instanceof Error ? e.message : String(e)));
    }
  }
  const { providerId, model } = await kumiModelChoice(sender.workspaceId, settings, base);
  const note = settings.teamNote.trim().slice(0, ASSISTANT_TEAM_NOTE_MAX);
  // 配置了帮助中心（KUMI_HELP_URL）时多一句：回答 Kumi 的用法先用 read_help 查（server/engine/read-help.ts）
  const help = helpPromptLine();
  const prompt = help ? `${KUMI_PROMPT}\n${help}` : KUMI_PROMPT;
  return {
    ...base,
    prompt: note ? `${prompt}\n\n${TEAM_NOTE_HEADING}\n${note}` : prompt,
    providerId,
    model,
    skillIds: skills.map((r) => r.id),
    toolIds: tools.map((r) => r.id),
    mcpIds: mcps.map((r) => r.id),
    integrationIds: integrations.map((r) => r.id),
    ontology: { ids: ontologies.map((a) => a.id), actions },
    memoryEnabled: true,
    memoryWrite: perm.memoryWrite,
    workspaceAssets: perm.workspaceAssets,
    interactiveUi: perm.interactiveUi,
    artifactEnabled: perm.artifactEnabled,
    // 运行代码是 Kumi 的内置能力：平台开通了执行服务就开（2026-10-13 用户决定，不单独开关）
    sandboxTools: !!platformSandbox(),
    ...kumiApprovalFlags(perm.approval),
    // 「以后自动执行」按人生效（UX 审查 #17）：只用发起人自己勾过的
    autoApprove: effectiveUserAutoApprove(settings, sender.userId),
    subAgentIds: await startupStep("kumi.delegates", () => delegateIds(me, perm)),
    skillCreator: false,
    appCreator: false,
    integrationCreator: false,
    ontologyCreator: false,
    mcpCreator: false,
    agentCreator: false,
    tableWrite: perm.tableWrite,
    maxTurns: perm.limits.maxTurns,
    timeoutSeconds: perm.limits.timeoutSeconds,
    approvalTimeoutSeconds: perm.limits.approvalTimeoutSeconds,
    // 「自动」（WP21）：平时不思考，决策服务判成 deep 的运行升一档（server/engine/durable/kumi-run.ts）
    reasoningLevel: (perm.limits.reasoningLevel === KUMI_REASONING_AUTO ? "off" : perm.limits.reasoningLevel) as AgentConfig["reasoningLevel"],
    ...(perm.limits.reasoningLevel === KUMI_REASONING_AUTO ? { reasoningAuto: true } : {}),
    status: "ready",
    system: "kumi",
  };
}

// ---------------------------------------------------------------- 「工作空间设置 → Kumi 助手」（设计 §4.7；计划 S1-5）
// GET / PUT /api/settings/assistant：编辑者及以上能看，只有所有者能改（UX 审查 #19、设计 §4.7「所有者可改，其他角色只读」；
// 成员在会话页头的小卡片里只读团队说明，bootstrap.settings.assistant 带着）。
// 保存 version + 1、写审计 assistant.settings.update；下一次运行 resolveKumiConfig 现读，不用重启也不用改 Kumi 行。

/** 设置页上能逐个开关的清单：按查看者自己的权限列出（看得到的才列），和 resolveKumiConfig 用同一套筛选 */
async function assistantCatalog(ctx: Context): Promise<AssistantCatalog> {
  const can = await kumiCandidates({ ...ctx, trusted: false, system: false });
  const item = (r: Resource) => ({ id: r.id, name: r.name, description: String((r.data as { description?: unknown } | undefined)?.description ?? "") });
  return { integrations: can.integrations.map(item), mcps: can.mcps.map(item), skills: can.skills.map(item), tools: can.tools.map(item) };
}

/** 「委派 → 指定 Agent」的选项：查看者看得到的已发布普通 Agent */
async function agentChoices(ctx: Context): Promise<AssistantCatalogItem[]> {
  return (await delegableAgents({ ...ctx, trusted: false, system: false })).map((a) => ({ id: a.id, name: a.name, description: String(a.data?.description ?? "") }));
}

/** 设置页的返回：permissions 总带着（规范化过的） */
const viewOf = async (ctx: Context, settings: AssistantSettings, catalog: AssistantCatalog): Promise<AssistantSettingsView> => ({
  // 按人的「以后自动执行」不在设置页里列（各人在「个性化」里管自己的）
  settings: (({ userAutoApprove: _u, ...rest }) => ({ ...rest, permissions: kumiPermissionsOf(settings.permissions) }))(settings),
  catalog,
  agents: await agentChoices(ctx),
  canEdit: ctx.role === "owner",
  canEditPermissions: ctx.role === "owner",
});

/** 设置页：当前设置 + 能开关的清单（编辑者及以上） */
export async function assistantSettingsView(ctx: Context): Promise<AssistantSettingsView> {
  requireInteractive(ctx);
  requireEdit(ctx);
  const agentId = await kumiAgentId(ctx);
  const settings = (await assistantSettings(ctx.workspaceId)) ?? defaultAssistantSettings(agentId);
  return viewOf(ctx, settings, await assistantCatalog(ctx));
}

/** 两份权限之间改了哪些（审计用）：顶层键，delegate / limits 细到子键（limits.maxTurns…） */
function permissionChanges(a: KumiPermissions, b: KumiPermissions): string[] {
  const out: string[] = [];
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  for (const k of Object.keys(b) as (keyof KumiPermissions)[]) {
    if (k === "limits") for (const l of Object.keys(b.limits) as (keyof KumiPermissions["limits"])[]) a.limits[l] !== b.limits[l] && out.push(`limits.${l}`);
    else if (k === "delegate") {
      if (a.delegate.mode !== b.delegate.mode) out.push("delegate.mode");
      if (!same([...a.delegate.agentIds].sort(), [...b.delegate.agentIds].sort())) out.push("delegate.agentIds");
    } else if (k === "autoApprove") {
      if (!same([...a.autoApprove].sort(), [...b.autoApprove].sort())) out.push(k);
    } else if (!same(a[k], b[k])) out.push(k);
  }
  return out;
}

export type AssistantSettingsPatch = {
  teamNote?: string;
  /** null = 跟工作空间默认模型 */
  providerId?: string | null;
  model?: string | null;
  /** 每一类给的是查看者看得到的项里关掉的那些；他看不到的项保留原来的开关 */
  disabled?: Partial<Record<AssistantDisabledKind, string[]>>;
  /** 「权限与执行」（只有所有者能改）：给出的部分覆盖原来的，再规范化（kumiPermissionsOf） */
  permissions?: Partial<Omit<KumiPermissions, "delegate" | "limits">> & { delegate?: Partial<KumiPermissions["delegate"]>; limits?: Partial<KumiPermissions["limits"]> };
  /** 打开页面时的版本号：别人在这之后保存过就 409，免得互相覆盖 */
  baseVersion?: number;
};

/** 保存「Kumi 助手」设置：有改动才 version + 1、写审计 */
export async function updateAssistantSettings(ctx: Context, patch: AssistantSettingsPatch): Promise<AssistantSettingsView> {
  requireInteractive(ctx);
  requireEdit(ctx);
  if (ctx.role !== "owner") fail(403, "只有所有者能修改 Kumi 助手的设置");
  if (patch.teamNote !== undefined && patch.teamNote.length > ASSISTANT_TEAM_NOTE_MAX) fail(400, "团队说明最多 4000 字");
  const agentId = await kumiAgentId(ctx);
  const sys = await sysCtx(ctx.workspaceId);
  if (patch.providerId) {
    const p = await resource(sys, patch.providerId, "provider").catch(() => null);
    if (!p) fail(400, "这个模型连接不存在，请重新选择");
  }
  const catalog = await assistantCatalog(ctx);
  // 委派「指定 Agent」只收保存的人看得到的已发布普通 Agent
  const visibleAgents = patch.permissions?.delegate?.agentIds ? new Set((await agentChoices(ctx)).map((a) => a.id)) : null;
  const saved = await transaction(async () => {
    await lockTree(ctx.workspaceId);
    const row = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } });
    const prev = assistantSettingsOf(row?.settings) ?? defaultAssistantSettings(agentId);
    if (patch.baseVersion !== undefined && patch.baseVersion !== prev.version) fail(409, "Kumi 助手的设置刚被别人改过，刷新页面后再改");
    const next: AssistantSettings = { ...prev, disabled: { ...prev.disabled } };
    const changed: string[] = [];
    if (patch.teamNote !== undefined && patch.teamNote !== prev.teamNote) {
      next.teamNote = patch.teamNote;
      changed.push("teamNote");
    }
    if (patch.providerId !== undefined || patch.model !== undefined) {
      // 比的是设置页上看到的（自动选的推荐模型在套餐不含时显示成跟随默认，assistantSettings）：和看到的一样就是没改
      const seen = prev.modelAuto ? ((await assistantSettings(ctx.workspaceId)) ?? prev) : prev;
      const providerId = patch.providerId === undefined ? seen.providerId : patch.providerId || undefined;
      const model = providerId ? (patch.model === undefined ? seen.model : patch.model || undefined) : undefined;
      if (providerId !== seen.providerId || model !== seen.model) {
        if (providerId) next.providerId = providerId;
        else delete next.providerId;
        if (model) next.model = model;
        else delete next.model;
        // 人改过模型：不再算自动选的
        delete next.modelAuto;
        changed.push("model");
      }
    }
    if (patch.disabled) {
      for (const kind of ASSISTANT_DISABLED_KINDS) {
        const want = patch.disabled[kind];
        if (!want) continue;
        const visible = new Set(catalog[kind].map((x) => x.id));
        // 看得到的按这次说的；看不到的（别人的私有项、已删除的）保留原来的
        const merged = [...prev.disabled[kind].filter((id) => !visible.has(id)), ...[...new Set(want)].filter((id) => visible.has(id))];
        if (merged.length !== prev.disabled[kind].length || merged.some((id) => !prev.disabled[kind].includes(id))) {
          next.disabled[kind] = merged;
          if (!changed.includes("disabled")) changed.push("disabled");
        }
      }
    }
    let permChanged: string[] = [];
    if (patch.permissions) {
      const was = kumiPermissionsOf(prev.permissions);
      const pp = patch.permissions;
      const want = kumiPermissionsOf({
        ...was,
        ...pp,
        limits: { ...was.limits, ...pp.limits },
        delegate: {
          ...was.delegate,
          ...pp.delegate,
          // 看不到的（别人的私有 Agent、已删除的）保留原来的；看得到的按这次说的
          ...(pp.delegate?.agentIds && visibleAgents ? { agentIds: [...was.delegate.agentIds.filter((id) => !visibleAgents.has(id)), ...pp.delegate.agentIds.filter((id) => visibleAgents.has(id))] } : {}),
        },
      });
      permChanged = permissionChanges(was, want);
      if (permChanged.length) {
        if (ctx.role !== "owner") fail(403, "只有工作空间所有者能改 Kumi 的权限与执行");
        next.permissions = want;
        changed.push("permissions");
      }
    }
    if (!changed.length) return { settings: prev, changed, permChanged };
    next.version = prev.version + 1;
    await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...settingsOf(row?.settings), assistant: next }) });
    return { settings: next, changed, permChanged };
  });
  if (saved.changed.length) {
    const d = saved.settings.disabled;
    await audit(ctx, "assistant.settings.update", agentId, {
      version: saved.settings.version,
      changed: saved.changed,
      teamNoteLength: saved.settings.teamNote.length,
      ...(saved.changed.includes("model") ? { providerId: saved.settings.providerId ?? null, model: saved.settings.model ?? null } : {}),
      disabled: { skills: d.skills.length, tools: d.tools.length, mcps: d.mcps.length, integrations: d.integrations.length },
      ...(saved.permChanged.length
        ? {
            permissions: saved.permChanged,
            approval: saved.settings.permissions?.approval,
            // 默认确认方式改成「自动运行」：单独标明（Kumi 会话默认不再等人确认，每步记审计）
            ...(saved.permChanged.includes("approval") && saved.settings.permissions?.approval === "solo" ? { soloEnabled: true } : {}),
          }
        : {}),
    });
  }
  return viewOf(ctx, saved.settings, catalog);
}

/**
 * 会话确认卡上「以后自动执行」（POST /agents/:kumiId/auto-approve，UX 审查 #17：授权按人生效）：写进这个人自己的名单
 * （settings.assistant.userAutoApprove[userId]），只对他自己发起的 Kumi 运行生效。成员以上能给自己加、撤回；不改设置版本号，写审计。
 * 所有者关了「允许成员设置自动执行」（permissions.memberAutoApprove = false）时新加 403，撤回照常。
 */
export async function setKumiAutoApprove(ctx: Context, tool: string, enabled: boolean): Promise<string[]> {
  requireInteractive(ctx);
  requireRun(ctx);
  const agentId = await kumiAgentId(ctx);
  const next = await transaction(async () => {
    await lockTree(ctx.workspaceId);
    const row = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } });
    const prev = assistantSettingsOf(row?.settings) ?? defaultAssistantSettings(agentId);
    // 所有者关了「允许成员设置自动执行」：不能新加（撤回照常可以）
    if (enabled && !kumiPermissionsOf(prev.permissions).memberAutoApprove) fail(403, "工作空间所有者关闭了「允许成员设置自动执行」，这个操作每次都要确认");
    const mine = userAutoApproveOf(prev, ctx.userId);
    const list = enabled ? [...new Set([...mine, tool])].slice(0, 40) : mine.filter((x) => x !== tool);
    const all = { ...(prev.userAutoApprove ?? {}) };
    if (list.length) all[ctx.userId] = list;
    else delete all[ctx.userId];
    await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...settingsOf(row?.settings), assistant: { ...prev, userAutoApprove: all } }) });
    return list;
  });
  await audit(ctx, "assistant.autoapprove.update", agentId, { tool, enabled, count: next.length });
  return next;
}

/**
 * 这个人自己的「以后自动执行」里现在真正放行的：审批钩子对 Kumi 运行按发起人读它（kumiAutoApproveFor(workspaceId, 发起人 userId)）。
 * 个人授权是发起人对某类动作的显式同意（动作仍以发起人自己的权限执行），在任何确认方式上限下都生效（主控裁定 2026-10-14：
 * 上限只约束会话级确认方式）。所有者在「权限与执行」里关掉「允许成员设置自动执行」时为空——所有人含所有者，名单照存，重新打开恢复。
 * 团队记忆、读到外部内容后的记忆写入、自动规则会话、本体动作 approval.when 等仍一律确认（server/engine/approval.ts）。
 */
export const effectiveUserAutoApprove = (settings: AssistantSettings | null | undefined, userId: string): string[] =>
  kumiPermissionsOf(settings?.permissions).memberAutoApprove ? userAutoApproveOf(settings, userId) : [];
export async function kumiAutoApproveFor(workspaceId: string, userId: string): Promise<string[]> {
  return effectiveUserAutoApprove(await assistantSettings(workspaceId), userId);
}
