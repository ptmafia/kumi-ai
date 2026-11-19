/**
 * 官方模块的 AI 编辑层工具（docs/superpowers/specs/2026-11-18-official-modules-design.md §6.2、§14-1）：
 *   module_create  建一份表单 / 落地页，会话的搭建目标（build.target.id）指向它
 *   module_read    读当前修订号与可编辑部分（part 取局部）
 *   module_edit    提交一笔改动 { id, baseRev, label, change }：baseRev 过期拒收（stale_rev，带现在的修订号）；通过则写草稿、记修订、推 module_edited
 *   module_undo    撤回本会话最近一笔 AI 修订（之后有人手改过、或又有别的改动时拒绝）
 *   module_publish 发布 / 暂停 / 恢复：一律走确认卡（Solo、免确认名单都不放行），卡片内容是 adapter.publishPreview；有阻止项时直接拒绝
 *   module_stats   程序算好的数，Agent 只转述
 *
 * 什么时候有：Kumi 自己回答的顶层运行、进了表单 / 落地页搭建（有效配置开着 formEditor / landingPageEditor，withBuildFlags 只给编辑者以上），
 * 且工作空间至少开着一个模块；module 参数只列开着的模块，关掉的模块的已有资产也改不了（module_disabled）。
 * 日常问答里不挂（首轮工具数上限）：用户要做 / 改表单、落地页时先 start_build（kind form / landing_page）进来。
 * 一律以运行用户本人的权限操作（去掉运行内部的 trusted）：读要能看这份资产，改 / 撤回 / 发布要能编辑。
 */
import { Type, type TSchema } from "typebox";
import type { KumiTool, ChordContext, AgentToolResult } from "../engine/agent-types.ts";
import type { ToolContext } from "../engine/tools.ts";
import type { PreviewView } from "../../shared/cards/types.ts";
import { CallRefused } from "../engine/approval.ts";
import { emit } from "../runtime.ts";
import { ApiError, authorize, fail, requireEdit, type Context } from "../store";
import { translate } from "../../shared/i18n/index.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { OFFICIAL_MODULES, moduleOf, type ModuleId } from "../../shared/modules/registry.ts";
import { getAsset, rowOf } from "../assets/repo.ts";
import type { Level } from "../assets/acl.ts";
import { getModuleSettings } from "./settings.ts";
import { adapterFor, staleRev, type ModuleAdapter, type ModulePublishAction } from "./adapter.ts";
import { isUndoRevision, lastAiRevision, recordRevision, revisionsAfter, UNDO_LABEL_PREFIX } from "./revisions.ts";
// 各模块的适配器在模块加载时注册：编辑层工具编译时一定看得到它们
import "../forms/adapter.ts";
import "../landing-pages/adapter.ts";

/** 服务端步骤名（审批、事件用；会话里的步骤名由前端 conversation/labels.ts 生成） */
export const MODULE_TOOL_LABELS = {
  module_create: "新建表单 / 落地页",
  module_read: "读取表单 / 落地页",
  module_edit: "修改表单 / 落地页",
  module_undo: "撤回修改",
  module_publish: "发布表单 / 落地页",
  module_stats: "查看表单 / 落地页的数据",
} as const;
export type ModuleToolName = keyof typeof MODULE_TOOL_LABELS;
export const MODULE_TOOLS = Object.keys(MODULE_TOOL_LABELS) as ModuleToolName[];

export type ModuleToolKit = {
  check(tc: ToolContext, context: ChordContext): Promise<void>;
  markIdempotent(tc: ToolContext, name: string, value: boolean): void;
  textResult(value: unknown): AgentToolResult<Record<string, never>>;
};

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const zh = (e: ApiError) => translate("zh", e.source, e.params as never);
/** 资产在编辑器里的地址（告诉用户去哪打开） */
export const moduleUrl = (module: ModuleId, id: string) => (module === "form" ? `#/forms/${encodeURIComponent(id)}` : `#/landing-pages/${encodeURIComponent(id)}`);
const moduleName = (m: ModuleId) => (m === "form" ? "表单" : "落地页");

/** 工具结果里的拒绝：不抛异常，模型看到原因与错误码照着改 */
class Refusal extends Error {
  constructor(
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

type Located = { id: string; module: ModuleId; name: string; adapter: ModuleAdapter<unknown> };

/** 找到这份资产、核对模块开着、适配器在、权限够 */
async function locate(ctx: Context, id: string, need: Level): Promise<Located> {
  const row = await rowOf(ctx, String(id ?? ""));
  const module = row ? moduleOf(row.kind) : null;
  if (!row || !module) fail(404, "找不到这份表单或落地页，或它不属于当前工作空间", undefined, { code: "not_found" });
  const on = await getModuleSettings(ctx.workspaceId);
  if (!on[module]) moduleDisabled(module);
  // 没有权限一律 404、只有查看权限时 403（与资产库同一套规则）
  await getAsset(asUser(ctx), row.id, { need, kinds: [module], withData: false });
  return { id: row.id, module, name: row.name, adapter: requireAdapter(module) };
}

function moduleDisabled(module: ModuleId): never {
  fail(403, "这个模块已在工作空间设置里关闭，请所有者打开后再用", undefined, { code: "module_disabled", details: { module } });
}

function requireAdapter(module: ModuleId): ModuleAdapter<unknown> {
  const a = adapterFor(module);
  if (!a) fail(503, "这个模块现在还用不了", undefined, { code: "module_unavailable", details: { module } });
  return a;
}

/** 写操作前按成员表现取角色（运行可能很长，期间被降级要感知到）；API Key 的角色在解析时已裁定 */
async function requireEditor(ctx: Context): Promise<void> {
  requireEdit(ctx.apiKeyId ? ctx : await authorize(ctx.userId, ctx.workspaceId));
}

export async function compileModuleTools(tc: ToolContext, kit: ModuleToolKit): Promise<KumiTool<ToolContext>[]> {
  const cfg = tc.effectiveCfg;
  if (!cfg || !isKumiConfig(cfg) || tc.ontologyEval) return [];
  if (cfg.formEditor !== true && cfg.landingPageEditor !== true) return [];
  if (tc.ctx.role !== "owner" && tc.ctx.role !== "editor") return [];
  const on = await getModuleSettings(tc.ctx.workspaceId);
  const enabled = OFFICIAL_MODULES.filter((m) => on[m.id]);
  if (!enabled.length) return [];

  for (const name of MODULE_TOOLS) {
    tc.labels.set(name, MODULE_TOOL_LABELS[name]);
    tc.approvalPolicy.set(name, () => name === "module_publish");
    kit.markIdempotent(tc, name, name === "module_read" || name === "module_stats");
  }
  // i18n-ignore：给模型看的说明（确认卡上的原因）
  (tc.forced ??= new Map()).set("module_publish", async () => "发布到公网的表单 / 落地页要用户先确认");

  const ok = (v: unknown) => kit.textResult({ ok: true, ...(v as object) });
  const refused = (message: string, extra: Record<string, unknown> = {}) => ({ ...kit.textResult({ ok: false, ...extra, message }), isError: true }) as AgentToolResult<Record<string, never>>;
  /** 业务错误（权限、模块关闭、修订号过期、校验不过）变成工具结果；其余异常照常抛出 */
  const guarded =
    <P,>(fn: (p: P, t: ToolContext) => Promise<AgentToolResult<Record<string, never>>>) =>
    async (_id: string, p: P, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) => {
      await kit.check(t, context);
      try {
        return await fn(p, t);
      } catch (e) {
        if (e instanceof Refusal) return refused(e.message, e.extra);
        if (e instanceof ApiError) return refused(zh(e), { ...(e.code ? { error: e.code } : {}), ...(e.details ?? {}) });
        throw e;
      }
    };

  const ids = enabled.map((m) => m.id);
  const moduleParam: TSchema =
    ids.length === 1 ? Type.Literal(ids[0]) : Type.Union(ids.map((id) => Type.Literal(id)));
  // i18n-ignore：给模型看的工具说明与参数说明
  const which = enabled.map((m) => `${m.id}（${moduleName(m.id)}）`).join("、");
  const idParam = Type.String({ maxLength: 80, description: "表单 / 落地页的资产 id（module_create 返回的，或搭建目标里的）" });

  const createParams = Type.Object({
    module: moduleParam,
    name: Type.String({ minLength: 1, maxLength: 120, description: "名字，业务人员一看就懂（例如「双 11 报名表」「新品首发落地页」）" }),
    initial: Type.Optional(Type.Unknown({ description: "可选的初始内容，格式与这个模块的 module_edit 的 change 相同（见技能说明）；不给就建一份空白的" })),
  });
  const readParams = Type.Object({
    id: idParam,
    part: Type.Optional(Type.String({ maxLength: 200, description: "只读一部分（模块自己定义：落地页可写某个 data-pt-id 取它的完整 HTML，或 theme 取主题块）；不写读全部可编辑部分" })),
  });
  const editParams = Type.Object({
    id: idParam,
    baseRev: Type.Integer({ minimum: 0, description: "这次改动基于的修订号：上一次 module_read / module_edit 返回的 rev" }),
    label: Type.String({ minLength: 1, maxLength: 120, description: "这笔改动的一句话说明（用用户的语言，例如「把标题改短」），显示在修订记录与撤回里" }),
    change: Type.Unknown({ description: "改动本身。表单：改好的整份 EditableForm；落地页：ops 数组（见技能说明）" }),
  });
  const undoParams = Type.Object({ id: idParam });
  const publishParams = Type.Object({
    id: idParam,
    action: Type.Union([Type.Literal("publish"), Type.Literal("pause"), Type.Literal("resume")], { description: "publish 发布当前草稿（新版本）/ pause 暂停收集或下线 / resume 恢复" }),
    note: Type.Optional(Type.String({ maxLength: 200, description: "这一版的一句说明（可选）" })),
  });
  const statsParams = Type.Object({
    id: idParam,
    period: Type.Optional(
      Type.Object(
        { from: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }), to: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }) },
        { description: "统计区间（YYYY-MM-DD，含首尾）；不写是全部" },
      ),
    ),
  });

  type CreateP = { module: ModuleId; name: string; initial?: unknown };
  type ReadP = { id: string; part?: string };
  type EditP = { id: string; baseRev: number; label: string; change: unknown };
  type PublishP = { id: string; action: ModulePublishAction; note?: string };
  type StatsP = { id: string; period?: { from: string; to: string } };

  /** 发布确认卡：将发布的地址、版本差异摘要、阻止项；有阻止项时不出卡、直接拒绝 */
  async function publishPlan(ctx: Context, p: PublishP) {
    const loc = await locate(ctx, p.id, "edit");
    const pv = await loc.adapter.publishPreview(asUser(ctx), loc.id, p.action);
    if (p.action !== "pause" && pv.blocking.length)
      fail(409, "还不能发布：{items}", { items: pv.blocking.join("；") }, { code: "publish_blocked", details: { blocking: pv.blocking } });
    return { loc, pv };
  }
  (tc.previews ??= new Map()).set("module_publish", async (raw: unknown): Promise<PreviewView> => {
    const p = (raw ?? {}) as PublishP;
    let plan;
    try {
      plan = await publishPlan(tc.ctx, p);
    } catch (e) {
      if (e instanceof ApiError) throw new CallRefused(JSON.stringify({ ok: false, ...(e.code ? { error: e.code } : {}), ...(e.details ?? {}), message: zh(e) }));
      throw e;
    }
    const data = { assetId: plan.loc.id, module: plan.loc.module, name: plan.loc.name, action: p.action, ...(p.note ? { note: p.note } : {}), ...(plan.pv.url ? { url: plan.pv.url } : {}), summary: plan.pv.summary, blocking: plan.pv.blocking };
    return { component: "module_publish", data, impact: [], editable: [], schema: publishParams as unknown as Record<string, unknown>, fields: {}, warnings: [] };
  });

  const emitEdited = (t: ToolContext, loc: Located, rev: number, baseRev: number, label: string, event: Record<string, unknown>) =>
    emit(t.ctx, t.runId, "module_edited", { ...event, assetId: loc.id, module: loc.module, rev, baseRev, label });

  const create = {
    name: "module_create",
    label: MODULE_TOOL_LABELS.module_create,
    description:
      `新建一份 Kumi 自带模块的内容：${which}。返回 id、修订号 rev 和编辑器地址 open；这个对话的搭建目标随之指向它。` +
      "先用 ask_user 和用户确认要做什么（题目 / 版块），再建；建好后用 module_edit 分几步填内容。改已有的不要再建一份。",
    parameters: createParams,
    executionMode: "sequential",
    execute: guarded<CreateP>(async (p, t) => {
      await requireEditor(t.ctx);
      const module = p.module;
      if (!moduleOf(String(module))) throw new Refusal(`module 只能是：${ids.join(" / ")}`);
      if (!(await getModuleSettings(t.ctx.workspaceId))[module]) moduleDisabled(module);
      const adapter = requireAdapter(module);
      const r = await adapter.create(asUser(t.ctx), { name: p.name, ...(p.initial !== undefined ? { initial: p.initial } : {}) });
      const { setBuildTarget } = await import("../engine/build-modes.ts");
      const b = await setBuildTarget(t.ctx, t.sessionId, module, { id: r.id, name: p.name }, t.runId);
      if (b) t.build = b;
      return ok({ id: r.id, module, rev: r.rev, open: moduleUrl(module, r.id), next: "用 module_edit（baseRev 用这里的 rev）分几步填内容；做完告诉用户在哪打开（open 是编辑器地址）。" });
    }),
  };

  const read = {
    name: "module_read",
    label: MODULE_TOOL_LABELS.module_read,
    description: "读一份表单 / 落地页现在的修订号 rev 和可编辑内容。改之前先读；module_edit 报 stale_rev（别处改过）时重读再改。",
    parameters: readParams,
    executionMode: "sequential",
    execute: guarded<ReadP>(async (p, t) => {
      const loc = await locate(t.ctx, p.id, "view");
      const r = await loc.adapter.read(asUser(t.ctx), loc.id, p.part ? { part: p.part } : undefined);
      return ok({ id: loc.id, module: loc.module, name: loc.name, rev: r.rev, content: r.content });
    }),
  };

  const edit = {
    name: "module_edit",
    label: MODULE_TOOL_LABELS.module_edit,
    description:
      "改一份表单 / 落地页：一次提交一笔改动 { id, baseRev, label, change }。平台按模块校验，任一条不过整笔不生效；" +
      "baseRev 不是现在的修订号时拒收（stale_rev，结果里有 currentRev）——先 module_read 重读，在新内容上重做这笔改动。" +
      "通过后返回新的 rev 和改了什么（summary），打开着的编辑器当场跟着变。大的改动分几步提交，每步一句 label。",
    parameters: editParams,
    executionMode: "sequential",
    execute: guarded<EditP>(async (p, t) => {
      await requireEditor(t.ctx);
      const loc = await locate(t.ctx, p.id, "edit");
      const ctx = asUser(t.ctx);
      const before = await loc.adapter.snapshot(ctx, loc.id);
      if (before.rev !== p.baseRev) staleRev(before.rev);
      const r = await loc.adapter.applyChange(ctx, loc.id, p.baseRev, p.change, p.label);
      await recordRevision(t.ctx, { assetId: loc.id, rev: r.rev, label: p.label, source: "ai", snapshot: before.snapshot, sessionId: t.sessionId });
      emitEdited(t, loc, r.rev, p.baseRev, p.label, r.event);
      return ok({ id: loc.id, module: loc.module, rev: r.rev, summary: r.summary });
    }),
  };

  const undo = {
    name: "module_undo",
    label: MODULE_TOOL_LABELS.module_undo,
    description: "撤回这个对话里最近一笔 AI 改动（回到它之前的样子）。之后有人在编辑器里手改过、或又有别的改动时会被拒绝，按结果里的说明告诉用户。",
    parameters: undoParams,
    executionMode: "sequential",
    execute: guarded<{ id: string }>(async (p, t) => {
      await requireEditor(t.ctx);
      const loc = await locate(t.ctx, p.id, "edit");
      const ctx = asUser(t.ctx);
      // i18n-ignore：给模型看的拒绝原因（工具结果）
      const last = await lastAiRevision(loc.id, t.sessionId);
      if (!last) throw new Refusal("这个对话里还没有 AI 改过它，没有可以撤回的。");
      if (isUndoRevision(last)) throw new Refusal("最近一笔已经撤回过了。还要改的话用 module_edit 直接改。");
      const later = await revisionsAfter(t.ctx.workspaceId, loc.id, last.rev);
      if (later.some((r) => r.source === "user"))
        throw new Refusal("撤回不了：AI 改完之后有人在编辑器里手动改过。告诉用户可以在编辑器里用撤销或修订记录回去，或者说清要怎么改、你用 module_edit 改。");
      const cur = await loc.adapter.snapshot(ctx, loc.id);
      if (later.length || cur.rev !== last.rev) throw new Refusal(`撤回不了：这一笔之后又有改动（现在是第 ${cur.rev} 版）。先 module_read 看现在的内容，再用 module_edit 改。`, { currentRev: cur.rev });
      const r = await loc.adapter.restore(ctx, loc.id, last.snapshot, last.rev);
      const label = UNDO_LABEL_PREFIX + last.label;
      await recordRevision(t.ctx, { assetId: loc.id, rev: r.rev, label, source: "ai", snapshot: cur.snapshot, sessionId: t.sessionId });
      emitEdited(t, loc, r.rev, last.rev, label, r.event);
      return ok({ id: loc.id, module: loc.module, rev: r.rev, undone: last.label });
    }),
  };

  const publish = {
    name: "module_publish",
    label: MODULE_TOOL_LABELS.module_publish,
    description:
      "发布 / 暂停 / 恢复一份表单或落地页（对外生效的真实操作）。会出确认卡（将发布的地址、改了什么、阻止项），用户确认后才执行；" +
      "有阻止项时直接被拒并列出，先改好再发布。用户没说要发布时不要调。",
    parameters: publishParams,
    executionMode: "sequential",
    execute: guarded<PublishP>(async (p, t) => {
      await requireEditor(t.ctx);
      const { loc } = await publishPlan(t.ctx, p);
      const r = await loc.adapter.publish(asUser(t.ctx), loc.id, p.action, p.note);
      return ok({ id: loc.id, module: loc.module, action: p.action, ...r });
    }),
  };

  const stats = {
    name: "module_stats",
    label: MODULE_TOOL_LABELS.module_stats,
    description: "查一份表单 / 落地页的数据（表单：答卷数、完成率、漏斗、逐题分布；落地页：按天的打开、点击、提交）。数字都是程序算好的，只转述、不要自己估算或改动。",
    parameters: statsParams,
    executionMode: "sequential",
    execute: guarded<StatsP>(async (p, t) => {
      const loc = await locate(t.ctx, p.id, "view");
      const s = await loc.adapter.stats(asUser(t.ctx), loc.id, p.period);
      return ok({ id: loc.id, module: loc.module, name: loc.name, ...(p.period ? { period: p.period } : {}), stats: s });
    }),
  };

  return [create, read, edit, undo, publish, stats] as unknown as KumiTool<ToolContext>[];
}
