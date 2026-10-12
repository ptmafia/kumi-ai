// 主助手 Kumi（docs/superpowers/specs/2026-10-12-single-assistant-design.md §3.1；计划 S1-1）。
//
// Kumi 是工作空间里一行系统 Agent（AgentConfig.system = "kumi"），id 记在工作空间设置 assistant.agentId：
//   - 行上只存不随用户变化的部分：名字、头像、产品指令、默认模型、运行上限、status = ready。行不能删、改名、改权限、改配置
//     （server/assets/repo.ts assertNotPlatformManaged），会话、运行、评估、计量、点名、审计照旧以 agentId 为键。
//   - 每次运行开始时按**发起人**的权限算出有效配置（resolveKumiConfig）：发起人看得到的技能 / 工具 / MCP / 系统集成 / 已发布本体
//     减去设置里关掉的；记忆、交互卡片、读取工作空间资产、保存到资产库固定开；Solo 关、免确认名单为空、没有子 Agent。
//     结果作为这次运行的 agent.data 传下去（runs.snapshot 存的就是它），工具里的复核点读 agentCfgOf(tc)（server/engine/agent-cfg.ts）。
//   - 写操作每次确认：Kumi 会话的确认方式只能是 ask / sandbox（shared/assistant.ts KUMI_APPROVAL_MODES），solo 拒绝。
import { repo } from "../db/data-source.ts";
import { Users, Workspaces } from "../db/entities.ts";
import { fail, resource, resources, transaction, type Context } from "../store";
import { createAsset, getAsset, listAssets, updateAsset, workspaceOwner } from "../assets/repo";
import { lockTree } from "../assets/paths";
import { workspaceDefaultProvider } from "../default-model.ts";
import { platformSandbox } from "./sandbox";
import { ASSISTANT_TEAM_NOTE_MAX, assistantSettingsOf, defaultAssistantSettings, isKumiConfig } from "../../shared/assistant.ts";
import { defaultAgent, RUN_LIMITS, type AgentConfig, type AssistantSettings, type Resource } from "../../shared/types.ts";
import { LOCALES, type Locale } from "../../shared/i18n/index.ts";

/** 产品名即助手名（设计 §8：三语都写 Kumi） */
export const KUMI_NAME = "Kumi";

// i18n-ignore：给模型看的产品指令（正文中文；回复语言由 server/engine/language-reminder.ts 按用户的语言提醒）
export const KUMI_PROMPT = "你是 Kumi，这个工作空间的 AI 助手。团队里的每个人都直接和你对话：问业务数据、分析问题、整理资料、搭建本体和应用、接入数据。\n\n- 先弄清用户要什么，再选用本体、资产、技能、系统集成和记忆；只用用户本人有权限的内容。\n- 问业务数据时先看已发布的本体：用其中的类型、指标和口径回答，写明用的是哪个本体；本体里没有的不要编，直说缺什么，并建议怎么补（接入数据或搭建本体）。\n- 结论要有依据，分清事实、推测和建议；缺信息就直说或用 ask_user 问，不编数据。\n- 改数据、发消息、改本体、写外部系统这类写操作，每次都会先请用户确认；调用前说清楚影响。\n- 用户可能会在消息里 @ 某个专用 Agent，那一条由它回答；其余由你回答。\n- 用用户的语言回复，简洁，先给结论。";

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

/** 工作空间设置里的 Kumi 助手设置（没建过时 null） */
export async function assistantSettings(workspaceId: string): Promise<AssistantSettings | null> {
  const row = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  return assistantSettingsOf(row?.settings);
}

/** 系统身份：建 / 修 Kumi 行、读默认模型（不受调用者角色限制） */
const sysCtx = async (workspaceId: string): Promise<Context> => ({ workspaceId, userId: await workspaceOwner(workspaceId), role: "owner", system: true });

/** 行上存的配置（不随用户变化的部分） */
function rowConfig(provider: Resource | undefined, description = ""): AgentConfig {
  return {
    ...defaultAgent,
    description,
    prompt: KUMI_PROMPT,
    color: "violet",
    avatar: { type: "icon", value: "sparkles" },
    providerId: provider?.id ?? "demo",
    model: (provider?.data as { model?: string } | undefined)?.model ?? "",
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
    const provider = await workspaceDefaultProvider(sys);
    if (stored) {
      const a = await getAsset(sys, stored.agentId, { kinds: ["agent"] }).catch(() => null);
      if (a) {
        const cfg = a.data as AgentConfig;
        const fix: Partial<AgentConfig> = {
          ...(cfg.providerId === "demo" && provider ? { providerId: provider.id, model: (provider.data as { model?: string }).model ?? "" } : {}),
          ...(cfg.system !== "kumi" ? { system: "kumi" as const } : {}),
        };
        if (Object.keys(fix).length) await updateAsset(sys, a.id, { data: { ...cfg, ...fix } });
        return a.id;
      }
    }
    const a = await createAsset(sys, "agent", KUMI_NAME, rowConfig(provider), { visibility: "view", ownerId: sys.userId });
    const next: AssistantSettings = stored ? { ...stored, agentId: a.id } : defaultAssistantSettings(a.id);
    await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...settingsOf(row!.settings), assistant: next }) });
    return a.id;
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

/** 技能是不是内置技能（内置技能按开关随运行带上，不进 skillIds） */
const isBuiltinSkill = (r: Resource): boolean => (r.data as { frontmatter?: { metadata?: { builtin?: unknown } } } | undefined)?.frontmatter?.metadata?.builtin === "true";

/**
 * 这次运行 Kumi 的有效配置：按**发起人**（sender，不是运行内部的 trusted）的权限算。
 *   skillIds        发起人看得到的技能（内置技能除外）− 设置里关掉的
 *   toolIds         发起人看得到、启用中的工具
 *   mcpIds          发起人看得到、选了工具的 MCP − 关掉的
 *   integrationIds  发起人看得到、已发布（ready）的系统集成 − 关掉的
 *   ontology.ids    发起人看得到的已发布本体；actions = 其中发起人能编辑的本体里的全部动作（执行时每次确认）
 *   模型            设置里的默认模型 → 工作空间默认模型 → 行上的
 *   prompt          产品指令 + 「团队说明」一节
 *   固定            记忆读写、交互卡片、读取工作空间资产、保存到资产库开；Solo 关、autoApprove 空、没有子 Agent；沙箱跟平台执行服务
 */
export async function resolveKumiConfig(sender: Context, row: Resource): Promise<AgentConfig> {
  const me: Context = { ...sender, trusted: false, system: false };
  const base = row.data as AgentConfig;
  const settings = (await assistantSettings(sender.workspaceId)) ?? defaultAssistantSettings(row.id);
  const off = settings.disabled;
  const skills = (await resources(me, "skill")).filter((r) => !isBuiltinSkill(r) && !off.skills.includes(r.id));
  const tools = (await resources(me, "tool")).filter((r) => (r.data as { enabled?: boolean } | undefined)?.enabled !== false);
  const mcps = (await resources(me, "mcp")).filter((r) => ((r.data as { enabledTools?: string[] } | undefined)?.enabledTools?.length ?? 0) > 0 && !off.mcps.includes(r.id));
  const integrations = (await resources(me, "integration")).filter((r) => (r.data as { status?: string } | undefined)?.status === "ready" && !off.integrations.includes(r.id));
  const ontologies = (await listAssets(me, { kinds: ["ontology"], withData: false })).filter((a) => Number((a.summary as { v?: unknown } | undefined)?.v) > 0);
  const editable = ontologies.filter((a) => a.permission === "edit" || a.permission === "manage").map((a) => a.id);
  let actions: string[] = [];
  if (editable.length && sender.role !== "viewer" && sender.role !== "member") {
    try {
      const { loadRuntime } = await import("../ontology/runtime.ts");
      actions = [...(await loadRuntime(me, { ids: editable })).actions.keys()];
    } catch (e) {
      console.warn("[kumi] 读取可执行的本体动作失败，这次运行不带本体动作：" + (e instanceof Error ? e.message : String(e)));
    }
  }
  // 模型：设置里选的还在就用它，否则工作空间默认模型，再否则行上的
  let providerId = base.providerId;
  let model = base.model;
  const sys = await sysCtx(sender.workspaceId);
  const chosen = settings.providerId ? await resource(sys, settings.providerId, "provider").catch(() => null) : null;
  if (chosen) {
    providerId = chosen.id;
    model = settings.model ?? (chosen.data as { model?: string } | undefined)?.model ?? "";
  } else {
    const def = await workspaceDefaultProvider(sys).catch(() => undefined);
    if (def && (providerId === "demo" || !(await resource(sys, providerId, "provider").catch(() => null)))) {
      providerId = def.id;
      model = (def.data as { model?: string } | undefined)?.model ?? "";
    }
  }
  const note = settings.teamNote.trim().slice(0, ASSISTANT_TEAM_NOTE_MAX);
  return {
    ...base,
    prompt: note ? `${KUMI_PROMPT}\n\n${TEAM_NOTE_HEADING}\n${note}` : KUMI_PROMPT,
    providerId,
    model,
    skillIds: skills.map((r) => r.id),
    toolIds: tools.map((r) => r.id),
    mcpIds: mcps.map((r) => r.id),
    integrationIds: integrations.map((r) => r.id),
    ontology: { ids: ontologies.map((a) => a.id), actions },
    memoryEnabled: true,
    memoryWrite: true,
    workspaceAssets: true,
    interactiveUi: true,
    artifactEnabled: true,
    sandboxTools: !!platformSandbox(),
    sandboxConfirm: true,
    soloMode: false,
    autoApprove: [],
    subAgentIds: [],
    skillCreator: false,
    appCreator: false,
    integrationCreator: false,
    ontologyCreator: false,
    tableWrite: false,
    status: "ready",
    system: "kumi",
  };
}
