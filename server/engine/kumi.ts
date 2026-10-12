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
import { audit, fail, requireEdit, requireInteractive, resource, resources, transaction, type Context } from "../store";
import { createAsset, getAsset, listAssets, updateAsset, workspaceOwner } from "../assets/repo";
import { lockTree } from "../assets/paths";
import { workspaceDefaultProvider } from "../default-model.ts";
import { platformSandbox } from "./sandbox";
import { ASSISTANT_DISABLED_KINDS, ASSISTANT_TEAM_NOTE_MAX, assistantSettingsOf, defaultAssistantSettings, isKumiConfig, type AssistantCatalog, type AssistantDisabledKind, type AssistantSettingsView } from "../../shared/assistant.ts";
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

/** Kumi 可能用到的技能 / 工具 / MCP / 系统集成（按 ctx 的权限、设置里关掉之前）：有效配置与「Kumi 助手」设置的清单共用 */
async function kumiCandidates(me: Context): Promise<Record<AssistantDisabledKind, Resource[]>> {
  return {
    skills: (await resources(me, "skill")).filter((r) => !isBuiltinSkill(r)),
    tools: (await resources(me, "tool")).filter((r) => (r.data as { enabled?: boolean } | undefined)?.enabled !== false),
    mcps: (await resources(me, "mcp")).filter((r) => ((r.data as { enabledTools?: string[] } | undefined)?.enabledTools?.length ?? 0) > 0),
    integrations: (await resources(me, "integration")).filter((r) => (r.data as { status?: string } | undefined)?.status === "ready"),
  };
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
 *   固定            记忆读写、交互卡片、读取工作空间资产、保存到资产库开；Solo 关、autoApprove 空、没有子 Agent；沙箱跟平台执行服务
 */
export async function resolveKumiConfig(sender: Context, row: Resource): Promise<AgentConfig> {
  const me: Context = { ...sender, trusted: false, system: false };
  const base = row.data as AgentConfig;
  const settings = (await assistantSettings(sender.workspaceId)) ?? defaultAssistantSettings(row.id);
  const off = settings.disabled;
  const can = await kumiCandidates(me);
  const skills = can.skills.filter((r) => !off.skills.includes(r.id));
  const tools = can.tools.filter((r) => !off.tools.includes(r.id));
  const mcps = can.mcps.filter((r) => !off.mcps.includes(r.id));
  const integrations = can.integrations.filter((r) => !off.integrations.includes(r.id));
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

// ---------------------------------------------------------------- 「工作空间设置 → Kumi 助手」（设计 §4.7；计划 S1-5）
// GET / PUT /api/settings/assistant：编辑者及以上能看能改（成员在会话页头的小卡片里只读团队说明，bootstrap.settings.assistant 带着）。
// 保存 version + 1、写审计 assistant.settings.update；下一次运行 resolveKumiConfig 现读，不用重启也不用改 Kumi 行。

/** 设置页上能逐个开关的清单：按查看者自己的权限列出（看得到的才列），和 resolveKumiConfig 用同一套筛选 */
async function assistantCatalog(ctx: Context): Promise<AssistantCatalog> {
  const can = await kumiCandidates({ ...ctx, trusted: false, system: false });
  const item = (r: Resource) => ({ id: r.id, name: r.name, description: String((r.data as { description?: unknown } | undefined)?.description ?? "") });
  return { integrations: can.integrations.map(item), mcps: can.mcps.map(item), skills: can.skills.map(item), tools: can.tools.map(item) };
}

/** 设置页：当前设置 + 能开关的清单（编辑者及以上） */
export async function assistantSettingsView(ctx: Context): Promise<AssistantSettingsView> {
  requireInteractive(ctx);
  requireEdit(ctx);
  const agentId = await kumiAgentId(ctx);
  const settings = (await assistantSettings(ctx.workspaceId)) ?? defaultAssistantSettings(agentId);
  return { settings, catalog: await assistantCatalog(ctx), canEdit: true };
}

export type AssistantSettingsPatch = {
  teamNote?: string;
  /** null = 跟工作空间默认模型 */
  providerId?: string | null;
  model?: string | null;
  /** 每一类给的是查看者看得到的项里关掉的那些；他看不到的项保留原来的开关 */
  disabled?: Partial<Record<AssistantDisabledKind, string[]>>;
  /** 打开页面时的版本号：别人在这之后保存过就 409，免得互相覆盖 */
  baseVersion?: number;
};

/** 保存「Kumi 助手」设置：有改动才 version + 1、写审计 */
export async function updateAssistantSettings(ctx: Context, patch: AssistantSettingsPatch): Promise<AssistantSettingsView> {
  requireInteractive(ctx);
  requireEdit(ctx);
  if (patch.teamNote !== undefined && patch.teamNote.length > ASSISTANT_TEAM_NOTE_MAX) fail(400, "团队说明最多 4000 字");
  const agentId = await kumiAgentId(ctx);
  const sys = await sysCtx(ctx.workspaceId);
  if (patch.providerId) {
    const p = await resource(sys, patch.providerId, "provider").catch(() => null);
    if (!p) fail(400, "这个模型连接不存在，请重新选择");
  }
  const catalog = await assistantCatalog(ctx);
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
      const providerId = patch.providerId === undefined ? prev.providerId : patch.providerId || undefined;
      const model = providerId ? (patch.model === undefined ? prev.model : patch.model || undefined) : undefined;
      if (providerId !== prev.providerId || model !== prev.model) {
        if (providerId) next.providerId = providerId;
        else delete next.providerId;
        if (model) next.model = model;
        else delete next.model;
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
    if (!changed.length) return { settings: prev, changed };
    next.version = prev.version + 1;
    await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...settingsOf(row?.settings), assistant: next }) });
    return { settings: next, changed };
  });
  if (saved.changed.length) {
    const d = saved.settings.disabled;
    await audit(ctx, "assistant.settings.update", agentId, {
      version: saved.settings.version,
      changed: saved.changed,
      teamNoteLength: saved.settings.teamNote.length,
      ...(saved.changed.includes("model") ? { providerId: saved.settings.providerId ?? null, model: saved.settings.model ?? null } : {}),
      disabled: { skills: d.skills.length, tools: d.tools.length, mcps: d.mcps.length, integrations: d.integrations.length },
    });
  }
  return { settings: saved.settings, catalog, canEdit: true };
}
