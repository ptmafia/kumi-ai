// 「新建 Agent」的搭建工具（Kumi 的搭建模式 agent，2026-10-14 用户反馈：明确说「创建 Agent」却被引去做了应用）。
//
// 单一主助手设计把 Agent 创建「弱化」（侧栏不放入口，收进「连接与能力 → Agent」），但 Kumi 的创建能力要与原 Agent 对等：
// 用户明确要建 / 改 Agent 时，Kumi 进入 agent 搭建（server/engine/build-modes.ts，有效配置打开 agentCreator），这里的三个工具按这个开关编译：
//   - list_agent_options：可选的模型、技能 / 工具 / MCP / 系统集成 / 本体 / 子 Agent（按运行用户自己的权限列，与起草同一个目录 allowedCapabilities），
//     工作空间的确认方式上限（「Kumi 助手 → 权限与执行」），以及已有 Agent 的名字（免得重名）。只读。
//   - get_agent：读出已有 Agent 的配置（改已有 Agent 时先读，在它的基础上改）。只读；Kumi 自己不能这样改。
//   - save_agent：新建或修改 Agent，要用户确认（确认卡是 agent_save 预览：引用都换成名字、确认方式按上限收紧后的值）。
//     存储、校验与「连接与能力」里的 Agent 完全一样：agentSchema（validateResource）+ addResource / updateResource + 发布前检查（publishMissing），
//     谁能建、谁能改也一样（新建要编辑者以上，改要对这个 Agent 有编辑权限）。发布成功即收尾（outcome published），与应用发布一致。
// 一律以运行用户本人的权限操作（去掉运行内部的 trusted）。页头「正在新建 Agent」/「正在修改「X」」：save 后 setBuildTarget。
import { Type } from "typebox";
import { repo } from "../db/data-source.ts";
import { Workspaces } from "../db/entities.ts";
import { addResource, audit, fail, requireEdit, resource, resources, updateResource, validateResource, agentRefIds, type Context } from "../store";
import { endBuild, readSessionBuild, setBuildTarget } from "./build-modes.ts";
import { emit } from "../runtime.ts";
import { agentCfgOf } from "./agent-cfg.ts";
import { kumiApprovalCap } from "./approval-mode.ts";
import { workspaceDefaultProvider } from "../default-model.ts";
import { CallRefused } from "./approval.ts";
import { allowedCapabilities, type CapabilityOption } from "../../shared/agent-draft.ts";
import { hiddenAgentIdsOf, kumiApprovalFlags } from "../../shared/assistant.ts";
import { APPROVAL_RANK, capApprovalMode, effectiveApprovalMode, type ApprovalMode } from "../../shared/approval-mode.ts";
import { publishMissing } from "../../shared/agent-publish.ts";
import type { KumiTool, AgentToolResult, ChordContext } from "./agent-types.ts";
import type { ToolContext } from "./tools";
import type { AgentSavePreviewData, PreviewView } from "../../shared/cards/types.ts";
import type { AgentConfig, Resource } from "../../shared/types.ts";

export const AGENT_BUILD_TOOL_LABELS = {
  list_agent_options: "查看可以给 Agent 用的能力",
  get_agent: "读取 Agent 的配置",
  save_agent: "保存 Agent",
} as const;
export const AGENT_BUILD_TOOLS = Object.keys(AGENT_BUILD_TOOL_LABELS) as (keyof typeof AGENT_BUILD_TOOL_LABELS)[];

/** Agent 在「连接与能力 → Agent」里的编辑页地址（结果卡的「打开」也用它） */
export const agentUrl = (id: string) => `#/agents/${encodeURIComponent(id)}`;

export type AgentBuildToolKit = {
  check(tc: ToolContext, context: ChordContext): Promise<void>;
  markReadOnly(tc: ToolContext, name: string, kind: "local" | "remote"): void;
  markIdempotent(tc: ToolContext, name: string, value: boolean): void;
  textResult(value: unknown): AgentToolResult<Record<string, never>>;
  /**
   * 搭建已结束、但这个对话建过 Agent（build-modes.ts reopenableAgent）：只编译 get_agent / save_agent，改的对象过了 checkAgentTarget 后
   * 先调它自动重新进入 Agent 搭建（与 open_app_project 的 reopenableApp 一致）；返回给模型的说明。
   */
  reopen?: (t: ToolContext, target: { id: string; name: string }) => Promise<string>;
};

const idList = (description: string) => Type.Optional(Type.Array(Type.String(), { description }));
const saveParams = Type.Object({
  id: Type.Optional(Type.String({ description: "改已有的 Agent 时它的 id（get_agent 读过的）；新建时不填" })),
  name: Type.Optional(Type.String({ description: "新建时必填。Agent 的名字，业务人员一看就懂（例如「ptengine 客户行为分析」），不超过 80 字" })),
  description: Type.Optional(Type.String({ description: "新建时必填。一句话说明它做什么、给谁用（在 @ 选择器和 Agent 列表里显示），不超过 600 字" })),
  instructions: Type.Optional(Type.String({ description: "新建时必填。指令（系统提示词）：它的角色、要做的事、步骤、口径、输出格式、什么时候先问用户。写成给 Agent 看的完整说明" })),
  providerId: Type.Optional(Type.String({ description: "模型连接 id（list_agent_options 的 models）；不填用工作空间默认模型" })),
  model: Type.Optional(Type.String({ description: "Kumi 模型的档位（list_agent_options 的 kumiModels 里的 id）；不填用连接默认" })),
  skillIds: idList("技能 id（list_agent_options 的 skills）"),
  toolIds: idList("工具 id（tools）"),
  mcpIds: idList("MCP 连接 id（mcps），最多 10 个"),
  integrationIds: idList("系统集成 id（integrations），最多 10 个"),
  ontologyIds: idList("本体 id（ontologies），最多 5 个：它回答问题时按这些本体的口径"),
  subAgentIds: idList("可以交给它的子 Agent id（agents），最多 5 个"),
  approval: Type.Optional(
    Type.Union([Type.Literal("ask"), Type.Literal("sandbox"), Type.Literal("solo")], {
      description: "确认方式：ask = 始终询问；sandbox = 重要操作时询问；solo = 自动运行。不能比工作空间上限（list_agent_options 的 approvalCap）宽，宽了按上限保存",
    }),
  ),
  visibility: Type.Optional(Type.Union([Type.Literal("workspace"), Type.Literal("private")], { description: "谁能用：workspace = 团队都能用（默认）；private = 只有我" })),
  starters: Type.Optional(Type.Array(Type.String(), { description: "开场问题（最多 4 个，每个不超过 120 字），用户 @ 它时可以直接点" })),
  publish: Type.Optional(Type.Boolean({ description: "保存后直接发布（默认 true）：发布了才能 @ 它、被 Kumi 委派；用户说先存草稿时传 false" })),
});
const getParams = Type.Object({ id: Type.String({ description: "Agent 的 id（list_agent_options 的 existing 里有）" }) });
const listParams = Type.Object({});

type SaveArgs = {
  id?: string;
  name?: string;
  description?: string;
  instructions?: string;
  providerId?: string;
  model?: string;
  skillIds?: string[];
  toolIds?: string[];
  mcpIds?: string[];
  integrationIds?: string[];
  ontologyIds?: string[];
  subAgentIds?: string[];
  approval?: ApprovalMode;
  visibility?: "workspace" | "private";
  starters?: string[];
  publish?: boolean;
};

const asUser = (t: ToolContext): Context => ({ ...t.ctx, trusted: false });
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const ids = (v: unknown): string[] | undefined => (Array.isArray(v) ? [...new Set(v.map((x) => str(x)).filter(Boolean))] : undefined);

async function creatorOn(t: ToolContext, kit?: AgentBuildToolKit) {
  if (kit?.reopen) return;
  if ((await agentCfgOf(t)).agentCreator !== true) fail(403, "这个对话不在新建 Agent 的搭建里");
}

/** Kumi 与（迁移前的）原搭建 Agent：不能当普通 Agent 改 */
async function hiddenIds(workspaceId: string): Promise<Set<string>> {
  const row = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  return new Set(hiddenAgentIdsOf(row?.settings));
}

async function editableAgent(ctx: Context, id: string): Promise<Resource<AgentConfig>> {
  const r = (await resource(ctx, id, "agent")) as Resource<AgentConfig>;
  if (r.data?.system === "kumi" || (await hiddenIds(ctx.workspaceId)).has(r.id)) fail(400, "Kumi 自己的设置在「工作空间设置 → Kumi 助手」里改，不能当普通 Agent 改");
  return r;
}

/**
 * 改已有 Agent 的对象限制（与应用的 open_app_project 同一条规则，server/engine/apps/session-target.ts，2026-10-14 晚复测 P0）：
 * 只能改这个对话的 Agent（搭建目标的 id）、或用户这一轮明确点名（消息 / 插话里写了它的名字或 id）/ 在提问卡上选了的 Agent。
 * 都不是时不读不改，退回说明：先用 ask_user 问用户是不是要改它。
 */
const normName = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
export function mentionsAgent(text: string, agent: Pick<Resource, "id" | "name">): boolean {
  const t = normName(text);
  return !!t && [agent.id, agent.name].map((k) => normName(String(k ?? ""))).filter((k) => k.length >= 2).some((k) => t.includes(k));
}
export async function checkAgentTarget(
  tc: Pick<ToolContext, "ctx" | "sessionId" | "runId" | "userText" | "build">,
  agent: Pick<Resource, "id" | "name">,
): Promise<{ ok: true } | { ok: false; note: string }> {
  const b = tc.build ?? (await readSessionBuild(tc.ctx.workspaceId, tc.sessionId).catch(() => null));
  if (b?.kind === "agent" && b.target?.id === agent.id) return { ok: true };
  const { userTextsOfRun, answeredMatching } = await import("./apps/session-target.ts");
  if ((await userTextsOfRun(tc)).some((x) => mentionsAgent(x, agent))) return { ok: true };
  if (await answeredMatching(tc, (x) => mentionsAgent(x, agent))) return { ok: true };
  // i18n-ignore：给模型看的说明（工具结果）
  return {
    ok: false,
    note:
      `没有动「${agent.name}」：它不是这个对话在建的 Agent，用户这一轮也没有点名要改它。不要按名字猜着去改别的 Agent——` +
      `先用 ask_user 问一次（单选），选项写「改「${agent.name}」」和「不是，新建一个」（有别的候选也列上），用户选了「${agent.name}」再读、再改；用户要新建就不带 id。`,
  };
}

/** 工作空间的确认方式上限（「Kumi 助手 → 权限与执行」）；还没建 Kumi 时按最严的「始终询问」 */
async function approvalCapOf(workspaceId: string): Promise<ApprovalMode> {
  return (await kumiApprovalCap(workspaceId))?.cap ?? "ask";
}

/** 要的确认方式按上限收紧；没给时用新建 Agent 的默认（重要操作时询问）或已有 Agent 现在的 */
export function resolveApproval(want: ApprovalMode | undefined, current: ApprovalMode, cap: ApprovalMode): { approval: ApprovalMode; capped: boolean } {
  const base = want ?? current;
  const approval = capApprovalMode(base, cap);
  return { approval, capped: !!want && APPROVAL_RANK[want] > APPROVAL_RANK[cap] };
}

const brief = (o: CapabilityOption) => ({ id: o.id, name: o.name, ...(o.description ? { description: o.description.slice(0, 120) } : {}), ...(o.writes ? { writes: true } : {}) });
const PER_KIND = 40;

async function optionsOf(ctx: Context): Promise<CapabilityOption[]> {
  const all = (await Promise.all((["skill", "tool", "mcp", "integration", "ontology", "agent"] as const).map((k) => resources(ctx, k)))).flat();
  return allowedCapabilities(all, { builderIds: [...(await hiddenIds(ctx.workspaceId))] }).filter((o) => o.kind !== "builtin");
}

/**
 * 把参数合成 Agent 配置（还没校验）：改已有的在它原来的配置上改，新建的从空配置开始（agentSchema 补默认值）。
 * 确认方式按上限收紧；模型没给时用原来的 / 工作空间默认模型。
 */
async function composeAgent(ctx: Context, a: SaveArgs, old: Resource<AgentConfig> | null): Promise<{ name: string; data: Record<string, unknown>; approval: ApprovalMode; capped: boolean; visibility: "workspace" | "private"; publish: boolean }> {
  const base: Record<string, unknown> = old ? { ...(old.data as unknown as Record<string, unknown>) } : {};
  const name = (str(a.name) || old?.name || "").slice(0, 80);
  const providerId = str(a.providerId) || (old?.data?.providerId as string | undefined) || (await workspaceDefaultProvider(ctx))?.id || "demo";
  const cap = await approvalCapOf(ctx.workspaceId);
  const current = old ? effectiveApprovalMode(null, old.data) : capApprovalMode("sandbox", cap);
  const { approval, capped } = resolveApproval(a.approval, current, cap);
  const data: Record<string, unknown> = {
    ...base,
    description: a.description !== undefined ? str(a.description) : (base.description ?? ""),
    prompt: a.instructions !== undefined ? String(a.instructions).trim() : (base.prompt ?? ""),
    providerId,
    model: a.model !== undefined ? str(a.model) : providerId === base.providerId ? (base.model ?? "") : "",
    ...(ids(a.skillIds) ? { skillIds: ids(a.skillIds) } : {}),
    ...(ids(a.toolIds) ? { toolIds: ids(a.toolIds) } : {}),
    ...(ids(a.mcpIds) ? { mcpIds: ids(a.mcpIds) } : {}),
    ...(ids(a.integrationIds) ? { integrationIds: ids(a.integrationIds) } : {}),
    ...(ids(a.subAgentIds) ? { subAgentIds: ids(a.subAgentIds) } : {}),
    ...(ids(a.ontologyIds) ? { ontology: { ids: ids(a.ontologyIds), actions: ((base.ontology as { actions?: string[] } | undefined)?.actions ?? []) } } : {}),
    ...(Array.isArray(a.starters) ? { starters: a.starters.map((x) => str(x)).filter(Boolean) } : {}),
    ...kumiApprovalFlags(approval),
  };
  // 确认方式只经 approval 设：免确认的工具名单不由 Kumi 起草（与起草一样，新建时为空；改已有的保留原来的）
  if (!old) data.autoApprove = [];
  const visibility = a.visibility ?? (old ? (old.visibility === "private" ? "private" : "workspace") : "workspace");
  return { name, data, approval, capped, visibility, publish: a.publish !== false };
}

/** 引用的 id → 名字（确认卡用；看不到的写 id，不报错——执行时校验会报清楚的错） */
function namesOf(list: unknown, known: Map<string, string>): string[] {
  return (Array.isArray(list) ? (list as string[]) : []).map((id) => known.get(id) ?? id);
}

/** save_agent 确认卡的预览（agent_save）：判定为不能保存（名字为空、没有编辑权限……）时抛 CallRefused，审批钩子不发确认卡、直接告诉模型 */
export async function agentSavePreview(ctx: Context, raw: unknown, tc?: Pick<ToolContext, "ctx" | "sessionId" | "runId" | "userText" | "build">): Promise<PreviewView | undefined> {
  const a = (raw && typeof raw === "object" ? raw : {}) as SaveArgs;
  try {
    const old = str(a.id) ? await editableAgent(ctx, str(a.id)) : null;
    if (old && old.permission !== "edit" && old.permission !== "manage") fail(403, "你没有这个 Agent 的编辑权限，请联系它的所有者");
    if (!old) requireEdit(ctx);
    if (old && tc) {
      const verdict = await checkAgentTarget(tc, old);
      if (!verdict.ok) throw new CallRefused(verdict.note);
    }
    const c = await composeAgent(ctx, a, old);
    if (!c.name) fail(400, "请给 Agent 起个名字");
    if (!String(c.data.prompt ?? "").trim()) fail(400, "请写好 Agent 的指令");
    const all = (await Promise.all((["skill", "tool", "mcp", "integration", "ontology", "agent", "provider"] as const).map((k) => resources(ctx, k)))).flat();
    const known = new Map(all.map((r) => [r.id, r.name]));
    const provider = all.find((r) => r.kind === "provider" && r.id === c.data.providerId);
    const tier = c.data.model ? ((provider?.data?.models as { id?: string; label?: string }[] | undefined)?.find((m) => m.id === c.data.model)?.label ?? String(c.data.model)) : "";
    const model = provider ? (tier ? `${provider.name} · ${tier}` : provider.name) : "";
    const ontology = (c.data.ontology as { ids?: string[] } | undefined)?.ids;
    const lower = c.name.toLowerCase();
    const sameName = all.some((r) => r.kind === "agent" && r.id !== old?.id && r.name.trim().toLowerCase() === lower);
    const data: AgentSavePreviewData = {
      mode: old ? "update" : "create",
      name: c.name,
      ...(old && old.name !== c.name ? { currentName: old.name } : {}),
      description: String(c.data.description ?? ""),
      instructions: String(c.data.prompt ?? ""),
      model,
      capabilities: {
        skills: namesOf(c.data.skillIds, known),
        tools: namesOf(c.data.toolIds, known),
        mcps: namesOf(c.data.mcpIds, known),
        integrations: namesOf(c.data.integrationIds, known),
        ontologies: namesOf(ontology, known),
        agents: namesOf(c.data.subAgentIds, known),
      },
      approval: c.approval,
      ...(c.capped ? { capped: true } : {}),
      visibility: c.visibility,
      publish: c.publish,
      ...(sameName ? { sameName: true } : {}),
    };
    return { component: "agent_save", data: data as unknown as Record<string, unknown>, impact: [], editable: [], schema: {}, fields: {}, warnings: [] };
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (typeof status === "number" && status < 500) throw new CallRefused((e as Error).message);
    throw e;
  }
}

export function compileAgentBuildTools(tc: ToolContext, kit: AgentBuildToolKit): KumiTool<ToolContext>[] {
  for (const [k, v] of Object.entries(AGENT_BUILD_TOOL_LABELS)) tc.labels.set(k, v);
  tc.approvalPolicy.set("save_agent", () => true);
  tc.approvalPolicy.set("list_agent_options", () => false);
  tc.approvalPolicy.set("get_agent", () => false);
  kit.markIdempotent(tc, "save_agent", false);
  kit.markIdempotent(tc, "list_agent_options", true);
  kit.markIdempotent(tc, "get_agent", true);
  kit.markReadOnly(tc, "list_agent_options", "local");
  kit.markReadOnly(tc, "get_agent", "local");
  (tc.previews ??= new Map()).set("save_agent", (args: unknown) => agentSavePreview(asUser(tc), args, tc));

  const list: KumiTool<ToolContext, typeof listParams, Record<string, never>> = {
    name: "list_agent_options",
    label: AGENT_BUILD_TOOL_LABELS.list_agent_options,
    description:
      "列出新建 / 修改 Agent 时可以选的：模型连接（models，default 是工作空间默认）、技能、工具、MCP 连接、系统集成、本体、可以交给它的子 Agent（都只列你有权限的），" +
      "工作空间的确认方式上限（approvalCap），以及已有 Agent 的名字与 id（existing，免得重名；要改的就在这里找 id）。起草前先调一次。",
    parameters: listParams,
    executionMode: "sequential",
    async execute(_id, _params, _u, t: ToolContext, _inv, context) {
      await kit.check(t, context as ChordContext);
      await creatorOn(t);
      const ctx = asUser(t);
      const opts = await optionsOf(ctx);
      const pick = (k: CapabilityOption["kind"]) =>
        opts
          .filter((o) => o.kind === k)
          .sort((x, y) => y.updatedAt - x.updatedAt)
          .slice(0, PER_KIND)
          .map(brief);
      const providers = await resources(ctx, "provider");
      const def = (await workspaceDefaultProvider(ctx))?.id;
      const kumi = providers.find((p) => p.data?.protocol === "kumi");
      const kumiModels = Array.isArray(kumi?.data?.models)
        ? (kumi!.data.models as { id?: string; label?: string; tier?: string }[]).filter((m) => typeof m?.id === "string").map((m) => ({ id: m.id, ...(m.label ? { label: m.label } : {}), ...(m.tier ? { tier: m.tier } : {}) }))
        : [];
      const hidden = await hiddenIds(ctx.workspaceId);
      const existing = (await resources(ctx, "agent"))
        .filter((r) => !hidden.has(r.id) && (r.data as { system?: unknown })?.system !== "kumi")
        .map((r) => ({ id: r.id, name: r.name, status: (r.data as { status?: string })?.status === "ready" ? "published" : "draft", canEdit: r.permission === "edit" || r.permission === "manage" }));
      return kit.textResult({
        models: providers.map((p) => ({ id: p.id, name: p.name, ...(p.id === def ? { default: true } : {}) })),
        ...(kumiModels.length ? { kumiModels } : {}),
        skills: pick("skill"),
        tools: pick("tool"),
        mcps: pick("mcp"),
        integrations: pick("integration"),
        ontologies: pick("ontology"),
        agents: pick("agent"),
        approvalCap: await approvalCapOf(ctx.workspaceId),
        existing,
        next: "按用户要它做的事挑能力：只选用得上的，会写外部系统的（writes）用户要了再加。名字、说明、指令起草好后用 save_agent 保存（会弹确认卡）。",
      });
    },
  };

  const get: KumiTool<ToolContext, typeof getParams, Record<string, never>> = {
    name: "get_agent",
    label: AGENT_BUILD_TOOL_LABELS.get_agent,
    description: "读出一个已有 Agent 的配置（名字、说明、指令、模型、能力、确认方式、谁能用、是否已发布）。改已有 Agent 时先读，在它的基础上改，只动用户要改的地方。",
    parameters: getParams,
    executionMode: "sequential",
    async execute(_id, params, _u, t: ToolContext, _inv, context) {
      await kit.check(t, context as ChordContext);
      await creatorOn(t, kit);
      const ctx = asUser(t);
      const r = await editableAgent(ctx, str(params.id));
      const verdict = await checkAgentTarget(t, r);
      if (!verdict.ok) return { ...kit.textResult({ ok: false, note: verdict.note }), isError: true } as never;
      const reentered = kit.reopen && !t.build?.active ? await kit.reopen(t, { id: r.id, name: r.name }) : undefined;
      const d = r.data;
      await setBuildTarget(t.ctx, t.sessionId, "agent", { id: r.id, name: r.name }, t.runId);
      return kit.textResult({
        ...(reentered ? { reentered } : {}),
        id: r.id,
        name: r.name,
        description: d.description ?? "",
        instructions: d.prompt ?? "",
        providerId: d.providerId,
        model: d.model ?? "",
        skillIds: d.skillIds ?? [],
        toolIds: d.toolIds ?? [],
        mcpIds: d.mcpIds ?? [],
        integrationIds: d.integrationIds ?? [],
        ontologyIds: d.ontology?.ids ?? [],
        subAgentIds: d.subAgentIds ?? [],
        approval: effectiveApprovalMode(null, d),
        visibility: r.visibility === "private" ? "private" : "workspace",
        starters: d.starters ?? [],
        status: d.status === "ready" ? "published" : "draft",
        canEdit: r.permission === "edit" || r.permission === "manage",
        url: agentUrl(r.id),
        ...(r.permission === "edit" || r.permission === "manage" ? {} : { note: "你没有这个 Agent 的编辑权限，只能看，不能改；请它的所有者来改，或者新建一个。" }),
      });
    },
  };

  const save: KumiTool<ToolContext, typeof saveParams, Record<string, never>> = {
    name: "save_agent",
    label: AGENT_BUILD_TOOL_LABELS.save_agent,
    description:
      "新建或修改一个 Agent，需要用户确认（确认卡上列出名字、说明、指令、模型、能力、确认方式、谁能用）。改已有的传 id，只给要改的字段，其余保留原样。" +
      "默认保存后直接发布（发布了才能在对话里 @ 它、被 Kumi 委派）；用户说先存草稿时 publish 传 false。保存后告诉用户怎么用它。",
    parameters: saveParams,
    executionMode: "sequential",
    async execute(_id, params, _u, t: ToolContext, _inv, context) {
      await kit.check(t, context as ChordContext);
      await creatorOn(t, kit);
      const ctx = asUser(t);
      const a = params as SaveArgs;
      const old = str(a.id) ? await editableAgent(ctx, str(a.id)) : null;
      if (old) {
        const verdict = await checkAgentTarget(t, old);
        if (!verdict.ok) return { ...kit.textResult({ ok: false, note: verdict.note }), isError: true } as never;
      }
      // 搭建外只能改已有的（重新进入）；新建要先 start_build（kind: "agent"）
      // i18n-ignore：给模型看的说明（工具结果）
      if (kit.reopen && !t.build?.active && !old) return { ...kit.textResult({ ok: false, note: "这个对话的 Agent 搭建已经结束：改本会话的 Agent 时传它的 id；要新建一个先调用 start_build（kind: \"agent\"）。" }), isError: true } as never;
      const reentered = kit.reopen && !t.build?.active && old ? await kit.reopen(t, { id: old.id, name: old.name }) : undefined;
      // 谁能建、谁能改：与「连接与能力」里的 Agent 一样——新建要编辑者以上，改要对这个 Agent 有编辑权限（updateResource 按资产权限再查一次）
      if (!old) requireEdit(ctx);
      else if (old.permission !== "edit" && old.permission !== "manage") fail(403, "你没有这个 Agent 的编辑权限，请联系它的所有者");
      const c = await composeAgent(ctx, a, old);
      if (!c.name) fail(400, "请给 Agent 起个名字");
      if (!String(c.data.prompt ?? "").trim()) fail(400, "请写好 Agent 的指令");
      // 与 POST/PUT /resources 同一套校验（agentSchema、引用要看得到、Kumi 不能当子 Agent、模型可用……）；状态不经保存改
      const data = await validateResource(ctx, "agent", c.data, old ? new Set(agentRefIds(old.data)) : undefined);
      data.status = old?.data?.status === "ready" ? "ready" : "draft";
      let saved: Resource<AgentConfig> = (old ? await updateResource(ctx, old.id, c.name, data) : await addResource(ctx, "agent", c.name, data)) as Resource<AgentConfig>;
      await audit(ctx, old ? "resource.update" : "resource.create", saved.id, { kind: "agent", name: saved.name, via: "kumi_build" });
      // 谁能用：Agent 默认团队可用（资产可见性 edit）；只有我 = private
      const want = c.visibility === "private" ? "private" : "edit";
      let visibilityNote: string | undefined;
      if ((saved.visibility ?? "edit") !== want && (!old || a.visibility)) {
        try {
          const { shareAsset } = await import("../assets/repo.ts");
          await shareAsset(ctx, saved.id, { visibility: want });
          saved = (await resource(ctx, saved.id, "agent")) as Resource<AgentConfig>;
        } catch (e) {
          visibilityNote = "谁能用没有改成功：" + (e as Error).message;
        }
      }
      // 发布：与 POST /agents/:id/publish 同一个发布前检查
      let published = saved.data.status === "ready";
      let publishBlocked: string[] | undefined;
      if (c.publish && !published) {
        const missing = publishMissing(saved.name, saved.data, new Set((await resources(ctx, "provider")).map((p) => p.id)));
        if (missing.length) publishBlocked = missing;
        else {
          saved = (await updateResource(ctx, saved.id, saved.name, { ...saved.data, status: "ready" })) as Resource<AgentConfig>;
          await audit(ctx, "agent.publish", saved.id, { name: saved.name });
          published = true;
        }
      }
      await setBuildTarget(t.ctx, t.sessionId, "agent", { id: saved.id, name: saved.name }, t.runId);
      // 页面刷新资源：@ 选择器、连接与能力里马上就有它
      emit(t.ctx, t.runId, "agent_saved", { id: saved.id, name: saved.name, published });
      // 发布即收尾（与应用发布一致）：这次运行的工具不撤（收尾说完再结束），下一条消息起回到日常问答；要再改时重新 start_build（带 id）
      if (published && t.build?.active && t.build.kind === "agent") {
        try {
          t.build = await endBuild(t.ctx, t.sessionId, "published", t.runId);
        } catch (e) {
          console.warn("[agent-build] 结束搭建模式失败：" + (e instanceof Error ? e.message : String(e)));
        }
      }
      return kit.textResult({
        ...(reentered ? { reentered } : {}),
        saved: true,
        created: !old,
        agent: { id: saved.id, name: saved.name, status: published ? "published" : "draft", visibility: saved.visibility === "private" ? "private" : "workspace", url: agentUrl(saved.id) },
        approval: c.approval,
        ...(c.capped ? { approvalNote: `要的确认方式比工作空间上限宽，已按上限（${c.approval === "ask" ? "始终询问" : "重要操作时询问"}）保存；要放宽请工作空间所有者在「Kumi 助手 → 权限与执行」里调整。` } : {}),
        ...(publishBlocked ? { publishBlocked, note: "已存成草稿，还不能发布：" + publishBlocked.join("、") + "。补上后再 save_agent（publish: true）。" } : {}),
        ...(visibilityNote ? { visibilityNote } : {}),
        howToUse: published
          ? `告诉用户：在任何对话里输入 @${saved.name} 就由它回答；Kumi 遇到它擅长的事也会交给它；应用里要调 AI 时也可以选它。` +
            `要改它，在这里说就行，或者打开「连接与能力 → Agent」里的「${saved.name}」。说完用法后调用 end_build。`
          : `告诉用户：它现在是草稿，在「连接与能力 → Agent」里打开「${saved.name}」可以接着改、点「发布」后就能 @ 它。`,
      });
    },
  };

  return kit.reopen ? [get as never, save as never] : [list as never, get as never, save as never];
}
