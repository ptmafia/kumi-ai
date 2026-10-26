// Agent 的本体动作工具（设计 §1.6、§4.3；计划 M1-8）：每个绑定的内部动作一个工具 onto_<全名，点换成下划线>。
// - 一律要确认（approvalPolicy → true）、不幂等；确认卡是 tc.previews 里的 diff 预览（action-preview.ts），params 下的简单属性可以改。
// - 预览时就违反 error 验证规则 / 前置条件：抛 CallRefused，不发确认卡，原因交给模型（改了再调）。
// - approval.when 为真：tc.forced 返回 note——自动运行、免确认名单都不跳过（server/engine/approval.ts）。
// - 集成动作（P1 N3，改广告平台的设置）：每次都要人确认（tc.forced 一律非空，Solo、免确认名单都不放行）；确认卡是集成动作自己的预览
//   加本体动作的说明（action-preview.ts integrationActionPreview）；执行只调一次集成、不重试，结果不明时如实告诉用户去平台核对。
//   缺写动作 / 缺授权：不发确认卡，原因末尾带结构化的下一步（会话步骤出「让接入数据（Kumi）补上」「去连接」）。
// - 执行：check → 绑定还在、运行者还看得到（guard）→ 重读 Agent 配置，动作还在 ontology.actions → 按最新已发布定义重装运行时、
//   动作还在 → 运行者对类型所在本体有编辑权限 → 评估运行一律拒绝 → 重跑 planAction（修改后执行也会重新检查）→ executeAction。
//   权限撤销 403。
// - 只为运行者能编辑的动作编译工具（看得到但不能改的本体，动作不出现）。
import { type KumiTool, type ChordContext } from "../engine/agent-types.ts";
import { agentCfgOf } from "../engine/agent-cfg.ts";
import { Type } from "typebox";
import { ApiError, audit, fail, resource, updateResource, type Context } from "../store";
import { getAsset } from "../assets/repo";
import { loadRuntime } from "./runtime.ts";
import { scopedName } from "../../shared/ontology/names.ts";
import type { PreviewView } from "../../shared/cards/types.ts";
import { interpolate, msg, type Locale } from "../../shared/i18n/index.ts";
import { listedCheck, type ListedCheck } from "./action-listed.ts";
import type { AgentConfig } from "../../shared/types.ts";
import { repo } from "../db/data-source.ts";
import { Sessions } from "../db/entities.ts";
import { CallRefused, computeActionId } from "../engine/approval.ts";
import { getOntology } from "./defs.ts";
import { ACTION_LINK_MAX, actionType, executeAction, planAction, type ActionArgs, type ActionIssue, type ActionPlan, type RuntimeAction } from "./actions.ts";
import { actionPreview, integrationActionPreview, type OntologyActionPreview } from "./action-preview.ts";
import { platformName } from "./action-integration.ts";
import { reviewRoute, submitActionReview } from "./action-review.ts";
import { Actions } from "../db/entities.ts";
import { runOf } from "../engine/run-context.ts";
import { nextTrailer } from "../../shared/ontology/step-next.ts";
import { guard, loadAgentOntology, type OntologyToolKit } from "./tools.ts";
import type { OntologyRuntime } from "./runtime.ts";
import type { ToolContext } from "../engine/tools.ts";
import { EVAL_ACTION_KEY } from "../../shared/eval-ui.ts";

/** 动作全名 → 工具名：onto_ 加全名，点换成下划线（promo.tag → onto_promo_tag） */
export const actionToolName = (name: string) => `onto_${name.replace(/\./g, "_")}`;
/**
 * 改在投广告（暂停、改预算……）的说明写在动作工具上（审计 #77）：任何语言都一样，不按原话认「写操作」。
 * 改的是平台上当前在投的对象：在公共本体（实时数据）上找，不用问用哪个大促场景；系统弹确认卡，不用文字或卡片按钮代替。
 */
// i18n-ignore：给模型看的说明
export const LIVE_WRITE_NOTE = "改的是平台上当前在投的对象：在公共本体（core，实时数据）上找对象、算条件，不用问用哪个大促场景；找到就直接调用，系统会弹确认卡，不要用文字或卡片按钮代替确认卡。";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const issueText = (i: ActionIssue) => interpolate(i.message, i.params);

/** 一次批量最多几个对象（与关联的上限一致） */
export const ACTION_BATCH_MAX = ACTION_LINK_MAX;

/**
 * 工具参数：create 只有 params；update / delete 要 object；link / unlink 还要 toIds。
 * update 另可用 objects 一次对多个对象做同样的事（批量：只出一张确认卡「暂停 13 个」，逐个执行、不重试；评估的记录模式不开）
 */
function paramsSchema(a: RuntimeAction, typeTitle: string, o: { batch?: boolean } = {}) {
  const params = Type.Unsafe<Record<string, unknown>>({ ...(a.parameters as object), description: "动作的参数（按这个动作的定义）" });
  const object = Type.String({ description: `要操作的「${typeTitle}」的 _oid（先用 resolve_entity / query_objects 找到）` });
  const hasRequired = Array.isArray((a.parameters as { required?: unknown }).required) && ((a.parameters as { required: unknown[] }).required.length > 0);
  const p = hasRequired ? params : Type.Optional(params);
  if (a.op === "create") return Type.Object({ params: p });
  if (a.op === "link" || a.op === "unlink")
    return Type.Object({ object, toIds: Type.Array(Type.String(), { minItems: 1, maxItems: ACTION_LINK_MAX, description: `要${a.op === "link" ? "关联" : "解除关联"}的对象的 _oid（最多 ${ACTION_LINK_MAX} 个）` }), params: Type.Optional(params) });
  if (o.batch && a.op === "update")
    return Type.Object({
      object: Type.Optional(object),
      objects: Type.Optional(
        Type.Array(Type.String(), { minItems: 1, maxItems: ACTION_BATCH_MAX, description: `要对多个「${typeTitle}」做同样的事时用它（它们的 _oid，最多 ${ACTION_BATCH_MAX} 个），代替 object：只出一张确认卡，用户确认一次，逐个执行` }),
      ),
      params: p,
    });
  return Type.Object({ object, params: p });
}

/** 这次调用是不是批量（objects）：去重后的对象编号；不是批量返回 null */
export function batchOids(args: unknown): string[] | null {
  const xs = (args as { objects?: unknown } | null | undefined)?.objects;
  if (!Array.isArray(xs)) return null;
  return [...new Set(xs.filter((x): x is string => typeof x === "string" && !!x.trim()))].slice(0, ACTION_BATCH_MAX);
}
const oneArgs = (args: ActionArgs, oid: string): ActionArgs => ({ object: oid, ...(args.params !== undefined ? { params: args.params } : {}) });

type BatchSkip = { oid: string; title: string; reason: string; message: string; params?: Record<string, string | number>; next?: ActionIssue["next"] };
type BatchPlan = { ok: { oid: string; plan: ActionPlan }[]; skipped: BatchSkip[] };
/** 批量：逐个计划（同时最多 4 个）；不满足前置条件的（已经暂停的）跳过、写原因 */
async function planBatch(ctx: Context, rt: OntologyRuntime, a: RuntimeAction, args: ActionArgs, oids: string[], signal?: AbortSignal): Promise<BatchPlan> {
  const out: BatchPlan = { ok: [], skipped: [] };
  const plans: (ActionPlan | Error)[] = new Array(oids.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, oids.length) }, async () => {
      while (next < oids.length) {
        const i = next++;
        plans[i] = await planAction(ctx, rt, a, oneArgs(args, oids[i]), signal ? { signal } : undefined).catch((e) => (e instanceof Error ? e : new Error(String(e))));
      }
    }),
  );
  oids.forEach((oid, i) => {
    const p = plans[i];
    if (p instanceof Error) out.skipped.push({ oid, title: oid, reason: p.message.slice(0, 200), message: p.message.slice(0, 200) });
    else if (p.errors.length) {
      const e = p.errors[0];
      const params = e.params ? (Object.fromEntries(Object.entries(e.params).filter(([, v]) => typeof v === "string" || typeof v === "number")) as Record<string, string | number>) : undefined;
      out.skipped.push({ oid, title: p.object?.title ?? oid, reason: issueText(e), message: e.message, ...(params && Object.keys(params).length ? { params } : {}), ...(e.next ? { next: e.next } : {}) });
    } else out.ok.push({ oid, plan: p });
  });
  return out;
}

/** 编号尾号（平台编号的后 4 位，同名的对象靠它分开） */
function idTail(plan: ActionPlan): string {
  const r = plan.before;
  const raw = String(r?.external_id ?? r?.campaign_id ?? String(r?._key ?? "").split("|").pop() ?? "").trim();
  return raw.length > 4 ? raw.slice(-4) : raw;
}

/** 批量确认卡：一张卡列出要做的对象（编号尾号）、跳过的（已经暂停的）和原因；可以取消勾选（/objects 可改） */
async function previewBatch(tc: ToolContext, rt: OntologyRuntime, a: RuntimeAction, args: ActionArgs, oids: string[], schema: Record<string, unknown>): Promise<PreviewView> {
  if (a.review?.when) throw new CallRefused(`动作「${a.title}」要先请别人评审，一次只能对一个对象调用（用 object），不能用 objects。`);
  const bp = await planBatch(asUser(tc.ctx), rt, a, args, oids);
  if (!bp.ok.length) {
    await noteWriteGaps(tc, bp.skipped.map((x) => x.next));
    throw new CallRefused(
      [`动作「${a.title}」这 ${oids.length} 个都不能执行：`, ...bp.skipped.slice(0, 10).map((x, i) => `${i + 1}. 「${x.title}」：${x.reason}`), "如实告诉用户原因（例如都已经是这个状态了），不要再调。"].join("\n") +
        // 结构化的下一步（缺写动作 → 回答下面「只能读」+「开启写权限」，fix/pause-readonly）：与单个对象的拒绝一样放在末尾
        nextTrailer(bp.skipped.map((x) => x.next)),
    );
  }
  const first = bp.ok[0].plan;
  // 集成动作：卡上写「会改 Meta 里的设置」与前置条件（与单个对象的确认卡同一份说明，取第一个对象的）
  let base: OntologyActionPreview | null = null;
  try {
    const one = a.kind === "integration" && first.integrationRef ? await integrationActionPreview(asUser(tc.ctx), a, first, actionType(rt, a), schema) : actionPreview(a, first, schema);
    base = one.data.ontologyAction as OntologyActionPreview;
  } catch {
    base = null;
  }
  // 同名的分得清、不是刚才名单里那个的标出来（真实复测 r15 P0）
  const listed = await listedOf(tc, rt, first.action.type, bp.ok.map((x) => ({ oid: x.oid, title: x.plan.object?.title ?? x.oid, obj: x.plan.before })));
  const ontologyAction: OntologyActionPreview = {
    name: a.name,
    title: a.title,
    op: a.op,
    typeTitle: first.action.typeTitle,
    object: null,
    linksAdded: [],
    linksRemoved: [],
    warnings: listed.warnings,
    ...(base?.integration ? { integration: base.integration } : {}),
    ...(base?.preconditions ? { preconditions: base.preconditions, props: base.props } : {}),
    ...(base?.forcedNote ? { forcedNote: base.forcedNote } : {}),
    batch: {
      objects: bp.ok.map((x) => {
        const tail = idTail(x.plan);
        const distinct = listed.distinct.get(x.oid);
        return {
          oid: x.oid,
          title: x.plan.object?.title ?? x.oid,
          ...(tail ? { tail } : {}),
          ...(distinct ? { distinct } : {}),
          ...(listed.offList.has(x.oid) ? { offList: true as const } : {}),
          ...(x.plan.statusUnknown ? { unknown: true as const } : {}),
        };
      }),
      skipped: bp.skipped.map((x) => ({ oid: x.oid, title: x.title, message: x.message, ...(x.params ? { params: x.params } : {}) })),
    },
  };
  return { component: "diff", data: { rows: [], ontologyAction }, impact: [], editable: ["/objects"], schema, fields: {}, warnings: [] };
}

/** 确认卡的同名区分与「不是名单里那个」的提醒（server/ontology/action-listed.ts）；读不到会话记录时什么都不加 */
async function listedOf(tc: ToolContext, rt: OntologyRuntime, typeName: string, items: { oid: string; title: string; obj: Record<string, unknown> | null }[]): Promise<ListedCheck> {
  try {
    const { sessionToolResults } = await import("../engine/cards/sources.ts");
    const results = (await sessionToolResults(tc, ["compute_metric"])).map((r) => r.value);
    return await listedCheck(asUser(tc.ctx), rt, typeName, items, results, (runOf(tc.runId)?.locale ?? "zh") as Locale);
  } catch (e) {
    console.warn("[ontology] 确认卡的同名核对没做成：" + (e instanceof Error ? e.message : String(e)));
    return { distinct: new Map(), offList: new Set(), warnings: [] };
  }
}

type BatchDone = { oid: string; title: string };
/**
 * 批量执行（确认过一次）：逐个重新计划、执行一次（集成写不重试）；不满足条件的跳过、失败的写原因、结果不明的单列（请用户到平台核对）。
 * 每个对象的审计与单个调用一样（actionId 按 调用号:序号 算）。
 */
async function executeBatch(kit: OntologyToolKit, tc: ToolContext, rt: OntologyRuntime, a: RuntimeAction, tool: string, toolCallId: string, args: ActionArgs, oids: string[], signal?: AbortSignal) {
  if (a.review?.when) fail(400, "动作「{name}」要先请别人评审，一次只能对一个对象执行", { name: a.title }, { code: "action_check" });
  const row = await repo(Actions).findOne({ where: { workspaceId: tc.ctx.workspaceId, runId: tc.runId, toolCallId, status: "approved" }, select: { id: true } });
  if (!row) fail(409, "这次调用没有经过确认，没有执行：请重新调用（会先请用户确认）", undefined, { code: "not_approved" });
  const done: BatchDone[] = [];
  const unknown: BatchDone[] = [];
  const failed: (BatchDone & { reason: string })[] = [];
  const skipped: (BatchDone & { reason: string })[] = [];
  for (const [i, oid] of oids.entries()) {
    if (signal?.aborted) {
      skipped.push({ oid, title: oid, reason: "这次运行停了，没有执行" });
      continue;
    }
    const one = oneArgs(args, oid);
    let plan: ActionPlan;
    try {
      plan = await planAction(asUser(tc.ctx), rt, a, one, signal ? { signal } : undefined);
    } catch (e) {
      skipped.push({ oid, title: oid, reason: e instanceof Error ? e.message.slice(0, 200) : String(e) });
      continue;
    }
    const title = plan.object?.title ?? oid;
    if (plan.errors.length) {
      skipped.push({ oid, title, reason: issueText(plan.errors[0]) });
      continue;
    }
    try {
      const out = await executeAction(asUser(tc.ctx), rt, a, plan, one, { actionId: computeActionId(tc.runId, `${toolCallId}:${i}`, tool, one), via: "agent", ...(signal ? { signal } : {}) });
      (out.unknown ? unknown : done).push({ oid, title });
    } catch (e) {
      failed.push({ oid, title, reason: e instanceof ApiError ? interpolate(e.source ?? e.message, e.params) : e instanceof Error ? e.message.slice(0, 200) : String(e) });
    }
  }
  const notes: string[] = [`已按用户确认对 ${oids.length} 个执行「${a.title}」：成功 ${done.length} 个`];
  if (skipped.length) notes.push(`跳过 ${skipped.length} 个（不满足条件，例如已经是这个状态）`);
  if (failed.length) notes.push(`失败 ${failed.length} 个（没有重试）`);
  if (unknown.length) notes.push(`${unknown.length} 个结果不明（没收到平台确认，不要再调；请用户到平台核对）`);
  return kit.textResult({
    ok: failed.length === 0 && unknown.length === 0,
    batch: true,
    title: a.title,
    done,
    ...(skipped.length ? { skipped } : {}),
    ...(failed.length ? { failed } : {}),
    ...(unknown.length ? { unknown } : {}),
    note: notes.join("；") + "。In one sentence in your answer, say how many succeeded and which failed and why; don't list the successful ones by name.",
  });
}

/** 动作在最新定义里还在、Agent 配置里还选着；返回最新运行时与动作 */
async function freshAction(tc: ToolContext, name: string): Promise<{ rt: OntologyRuntime; action: RuntimeAction }> {
  const cfg = (await agentCfgOf(tc));
  if (!(cfg.ontology?.actions ?? []).includes(name)) fail(403, "这个 Agent 已经不能执行动作「{name}」，请重新运行", { name });
  const rt = await loadAgentOntology(tc.ctx, cfg);
  const action = rt?.actions.get(name);
  if (!rt || !action) fail(403, "动作「{name}」已经不在本体的已发布版本里", { name });
  return { rt: rt!, action: action! };
}

/** 运行者对动作作用的类型所在本体（与场景动作所在的场景）有编辑权限 */
async function canEdit(ctx: Context, rt: OntologyRuntime, a: RuntimeAction): Promise<boolean> {
  try {
    const t = actionType(rt, a);
    await getOntology(asUser(ctx), t.ontologyId, { need: "edit" });
    if (a.ontologyId !== t.ontologyId) await getOntology(asUser(ctx), a.ontologyId, { need: "edit" });
    return true;
  } catch {
    return false;
  }
}

/** 缺什么自己提（流 g）：动作因为集成里缺写动作被拦下（能看不能改）时记一笔「建议补上」；记不上不影响拒绝 */
async function noteWriteGaps(tc: ToolContext, nexts: (ActionIssue["next"] | undefined)[]): Promise<void> {
  const { recordFromRun } = await import("../suggestions/record.ts");
  const seen = new Set<string>();
  for (const n of nexts) {
    if (!n || n.kind !== "add_actions" || n.write !== true || seen.has(n.integrationId)) continue;
    seen.add(n.integrationId);
    await recordFromRun(tc, { kind: "action", term: `${n.name || n.integration} · ${n.actionTitle ?? ""}`.trim(), integrationId: n.integrationId, integrationName: n.name || n.integration, ...(n.actionTitle ? { actionTitle: n.actionTitle } : {}), ...(n.platform ? { platform: n.platform } : {}) });
  }
}

/** 给模型的拒绝原因：逐条写违反了什么，改了再调 */
export function refusalText(a: Pick<RuntimeAction, "title">, plan: ActionPlan): string {
  const list = plan.errors.map((e, i) => `${i + 1}. ${issueText(e)}`).join("\n");
  const text = interpolate("动作「{title}」不能执行：\n{list}\n按上面的原因改参数（或换一个对象）后再调用；改不了就如实告诉用户原因。", { title: a.title, list });
  // 结构化的下一步（缺写动作、缺授权、没集成）：会话步骤据此出按钮，不匹配句子
  return text + nextTrailer(plan.errors.map((e) => e.next));
}

/** 集成动作每次都要人确认：给确认钩子的（非空即强制）说明，界面上显示的是确认卡里的句子 */
const PLATFORM_WRITE = "集成动作会改广告平台里的设置，每次都要人确认";
/** 定义要求评审、但没有别的评审人时给确认钩子的说明（非空即强制） */
const NO_REVIEWER = "没有别的评审人，改为请你确认";
/** 结果不明时怎么跟用户说：到哪里核对 */
const CONSOLE: Record<string, string> = { meta: "Meta 广告管理工具", google_ads: "Google Ads 后台" };

async function isEvalSession(tc: ToolContext): Promise<boolean> {
  const row = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } });
  return row?.kind === "eval";
}

/** 编译绑定的动作工具（tc.ontology.actions 已按 Agent 配置里选的动作过滤）；运行者是 Agent 的编辑者时另有 enable_ontology_action */
export async function compileOntologyActionTools(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext>[]> {
  const rt = tc.ontology;
  if (!rt) return [];
  // 基准问题评估（P1 E2 变更前后）：本体里的全部动作都是记录模式——只计划、不执行，不要确认
  if (tc.ontologyEval) return compileRecordTools(tc, kit, rt);
  const tools: KumiTool<ToolContext>[] = [];
  for (const [name, a] of [...rt.actions].sort(([x], [y]) => x.localeCompare(y))) {
    const t = await compileActionTool(tc, kit, rt, name, a);
    if (t) tools.push(t);
  }
  const enable = await compileEnableTool(tc, kit, rt);
  if (enable) tools.push(enable);
  return tools;
}

/** 一个动作的工具；类型不在了、运行者不能编辑时 null */
async function compileActionTool(tc: ToolContext, kit: OntologyToolKit, rt: OntologyRuntime, name: string, a: RuntimeAction): Promise<KumiTool<ToolContext> | null> {
  {
    let typeTitle: string;
    try {
      typeTitle = actionType(rt, a).def.title;
    } catch {
      return null;
    }
    if (!(await canEdit(tc.ctx, rt, a))) return null;
    const tool = actionToolName(name);
    const schema = paramsSchema(a, typeTitle, { batch: true });
    tc.labels.set(tool, `本体动作 · ${a.title}`);
    // 要先请别人评审（review.when 为真、有别的评审人）：不出本人确认卡，执行时提交评审（P1 N4）；其余一律要确认
    tc.approvalPolicy.set(tool, async (args?: unknown) => {
      try {
        if (batchOids(args)) return true;
        const { rt: fresh, action } = await freshAction(tc, name);
        if (!action.review?.when) return true;
        const plan = await planAction(asUser(tc.ctx), fresh, action, (args ?? {}) as ActionArgs);
        const route = await reviewRoute(asUser(tc.ctx), action, plan);
        return !(route && "reviewers" in route);
      } catch {
        return true;
      }
    });
    kit.markIdempotent(tc, tool, false);
    // 确认卡：按最新定义计划一次；有 error 不发确认卡，原因交给模型
    (tc.previews ??= new Map()).set(tool, async (args: unknown) => {
      const { rt: fresh, action } = await freshAction(tc, name);
      const oids = batchOids(args);
      if (oids) return previewBatch(tc, fresh, action, (args ?? {}) as ActionArgs, oids, schema as unknown as Record<string, unknown>);
      if (a.op === "update" && !(args as ActionArgs | undefined)?.object) throw new CallRefused(`动作「${action.title}」要写 object（一个对象的 _oid），或者 objects（多个对象的 _oid）。`);
      const plan = await planAction(asUser(tc.ctx), fresh, action, (args ?? {}) as ActionArgs);
      if (plan.errors.length) {
        await noteWriteGaps(tc, plan.errors.map((e) => e.next));
        throw new CallRefused(refusalText(action, plan));
      }
      const view =
        action.kind === "integration" && plan.integrationRef ? await integrationActionPreview(asUser(tc.ctx), action, plan, actionType(fresh, action), schema as unknown as Record<string, unknown>) : actionPreview(action, plan, schema as unknown as Record<string, unknown>);
      // 不是刚才名单里的那个、只是同名（真实复测 r15 P0）：卡上提醒
      if (plan.object) {
        const listed = await listedOf(tc, fresh, plan.action.type, [{ oid: plan.object._oid, title: plan.object.title, obj: plan.before }]);
        const oa = view.data.ontologyAction as { warnings?: unknown[] } | undefined;
        if (listed.warnings.length && oa) view.data = { ...view.data, ontologyAction: { ...oa, warnings: [...(oa.warnings ?? []), ...listed.warnings] } };
      }
      // 广告活动的主推商品缺货 / 库存低：卡上提醒（server/ontology/context/attach.ts；只读、限时，取不到就不提醒）
      if (plan.object && tc.ontology) {
        const { campaignActionWarnings } = await import("./context/attach.ts");
        const extra = await campaignActionWarnings(asUser(tc.ctx), tc.ontology, action.name, plan.object._oid).catch(() => []);
        if (extra.length) {
          const oa = view.data.ontologyAction as { warnings?: unknown[] } | undefined;
          if (oa) view.data = { ...view.data, ontologyAction: { ...oa, warnings: [...(oa.warnings ?? []), ...extra] } };
        }
      }
      // 定义要求评审、但没有别的评审人：改为本人确认，卡上写明
      const route = await reviewRoute(asUser(tc.ctx), action, plan);
      if (route && "self" in route) view.data = { ...view.data, ontologyAction: { ...(view.data.ontologyAction as object), selfReview: route.self } };
      return view;
    });
    // approval.when 为真：这次必须由人确认
    (tc.forced ??= new Map()).set(tool, async (args: unknown) => {
      try {
        const { rt: fresh, action } = await freshAction(tc, name);
        // 批量：集成动作照样强制确认；内部动作有 approval.when 的按第一个要确认的对象写原因
        const oids = batchOids(args);
        if (oids) {
          if (action.kind === "integration") return PLATFORM_WRITE;
          if (!action.approval?.when) return null;
          for (const oid of oids) {
            const p = await planAction(asUser(tc.ctx), fresh, action, oneArgs((args ?? {}) as ActionArgs, oid)).catch(() => null);
            if (p?.forcedNote) return p.forcedNote;
          }
          return null;
        }
        // 交给别的评审人（与上面的 approvalPolicy 同一判定，为 false）：执行时提交评审、由评审人把关，不出本人确认卡。
        // 审批钩子先看 forced 再看 approvalPolicy（安全审计 AI-4），这里返回说明的话评审流程会多出一张本人确认卡
        const plan = action.review?.when || (action.kind !== "integration" && action.approval?.when) ? await planAction(asUser(tc.ctx), fresh, action, (args ?? {}) as ActionArgs) : undefined;
        if (plan && action.review?.when) {
          const route = await reviewRoute(asUser(tc.ctx), action, plan);
          if (route && "reviewers" in route) return null;
        }
        if (action.kind === "integration") return PLATFORM_WRITE;
        if (!plan) return null;
        // 要评审却没有别的评审人：改为本人确认，同样不许自动通过
        if (plan.review) return plan.forcedNote ?? NO_REVIEWER;
        return plan.forcedNote ?? null;
      } catch {
        // 读不到最新定义：集成动作仍然强制确认（编译时的定义），内部动作照常
        return a.kind === "integration" ? PLATFORM_WRITE : null;
      }
    });
    const description = [
      `本体动作「${a.title}」：${a.description ?? ""}`.trim(),
      a.op === "create" ? `新建一个「${typeTitle}」。` : a.op === "update" ? `修改一个「${typeTitle}」。` : a.op === "delete" ? `删除一个「${typeTitle}」。` : a.op === "link" ? `把一个「${typeTitle}」与别的对象关联起来。` : `解除一个「${typeTitle}」与别的对象的关联。`,
      a.preconditions?.length ? `前置条件：${a.preconditions.join("；")}。` : "",
      a.kind === "integration"
        ? `会经集成改广告平台里的设置：每次都要用户确认；只调用一次、不会自动重试。结果不明时不要再调，请用户到平台核对。${LIVE_WRITE_NOTE}`
        : "执行前要用户确认（确认卡上有前后对比，用户可能改参数后再执行）；违反验证规则会直接拒绝并告诉你原因。执行后在回答里说明改了什么。",
      a.op === "update" ? "对多个对象做同样的事时用 objects 一次调用（用户只确认一次，不满足前置条件的会自动跳过并写明），不要一个个调。" : "",
      // 真实复测 r14 P0-3：模型凭只取到一部分的状态说「都已暂停」、没调动作，也就没有确认卡
      a.op === "update" && a.preconditions?.length ? "调用时服务端按编号逐个实时核对现在的状态（还需要的列进确认卡，取不到状态的标「状态未知」也列进去由用户确认）：不要凭先前读到的状态就不调用、或告诉用户已经是这个状态了。" : "",
    ]
      .filter(Boolean)
      .join("");
    return {
      name: tool,
      label: `本体动作 · ${a.title}`,
      description,
      parameters: schema,
      executionMode: "sequential",
      async execute(toolCallId, params, _u, toolContext, _inv, context: ChordContext) {
        await guard(kit, toolContext, context, a.ontologyId);
        const { rt: fresh, action } = await freshAction(toolContext, name);
        if (!(await canEdit(toolContext.ctx, fresh, action))) fail(403, "你没有编辑本体的权限，不能执行动作「{name}」", { name: action.title });
        if (await isEvalSession(toolContext)) fail(403, "评估运行：写操作不执行。不要重试，直接说明你本来要做什么。");
        const oids = batchOids(params);
        if (oids) return executeBatch(kit, toolContext, fresh, action, tool, toolCallId, params as ActionArgs, oids, context.abortSignal);
        const args = params as ActionArgs;
        const plan = await planAction(asUser(toolContext.ctx), fresh, action, args, { signal: context.abortSignal });
        if (plan.errors.length) fail(400, "这次没有执行：{reason}", { reason: refusalText(action, plan) }, { code: "action_check" });
        const actionId = computeActionId(toolContext.runId, toolCallId, tool, params);
        // 先请别人评审（P1 N4）：不执行，提交评审；通过后服务端以发起人身份重新检查再执行，结果写回这个会话
        const route = await reviewRoute(asUser(toolContext.ctx), action, plan);
        if (route && "reviewers" in route) {
          const { review, card } = await submitActionReview(asUser(toolContext.ctx), fresh, action, plan, args, {
            sessionId: toolContext.sessionId,
            stepId: toolCallId,
            agentId: toolContext.agentId,
            via: "agent",
            reviewers: route.reviewers,
            locale: runOf(toolContext.runId)?.locale ?? "zh",
          });
          const names = route.reviewers.map((r) => r.name).join("、");
          const text = JSON.stringify({
            ok: true,
            submitted: true,
            reviewId: review.id,
            reviewers: route.reviewers.map((r) => r.name),
            note: interpolate("还没有执行：已提交「{names}」评审（{reason}）。通过后会以用户的身份自动执行，结果写回这个会话。不要再调用这个动作；告诉用户已提交给谁评审，然后结束这一轮。", { names, reason: plan.review!.note }),
          });
          return { content: [{ type: "text" as const, text }], details: card } as never;
        }
        // 其余情况一律要人确认过（评审条件在确认之后才变成不成立、或确认卡被绕过时拦下）
        // 按运行与这次调用找确认记录（修改后执行时参数变了，记录 id 是按原参数算的）
        const row = await repo(Actions).findOne({ where: { workspaceId: toolContext.ctx.workspaceId, runId: toolContext.runId, toolCallId, status: "approved" }, select: { id: true } });
        if (!row) fail(409, "这次调用没有经过确认，没有执行：请重新调用（会先请用户确认）", undefined, { code: "not_approved" });
        let out;
        try {
          out = await executeAction(asUser(toolContext.ctx), fresh, action, plan, args, { actionId, via: "agent", signal: context.abortSignal });
        } catch (e) {
          // 集成动作明确失败（没连接、缺权限、平台拒绝）：原因 + 结构化的下一步
          if (e instanceof ApiError && action.kind === "integration") {
            const x = new ApiError(e.status, msg("这次没有改成：{reason}。没有重试；按原因处理后再执行"), { params: { reason: e.message }, code: e.code ?? "action_failed", ...(e.details ? { details: e.details } : {}) });
            x.message += nextTrailer([(e.details as { next?: unknown } | undefined)?.next]);
            throw x;
          }
          throw e;
        }
        if (out.unknown) {
          const platform = out.integration?.platform ?? "";
          return kit.textResult({
            ok: false,
            unknown: true,
            title: action.title,
            objectTitle: plan.object?.title ?? "",
            integration: out.integration,
            note: interpolate("结果不明：没有收到 {platform} 的确认（超时或连接中断），不知道改没改成。不要再调用这个动作；请用户到 {console} 核对，确认没改过再执行。", {
              platform: platformName(platform),
              console: CONSOLE[platform] ?? platformName(platform),
            }),
          });
        }
        return kit.textResult({
          ...out,
          title: action.title,
          objectTitle: plan.object?.title ?? (out.object ? String(out.object[actionType(fresh, action).def.titleProperty] ?? "") : ""),
          warnings: out.warnings.map(issueText),
          // 中性英文、写明按用户的语言（fix/reply-language，WP2：中文的「已执行。在回答里说明改了什么」让外语用户的回答切成中文）
          // i18n-ignore：给模型看的说明
          note: plan.forcedNote ? interpolate("Done, after the user confirmed it (confirmation was required this time: {note}). Tell the user what changed, in the user's language.", { note: plan.forcedNote }) : "Done. Tell the user what changed, in the user's language.",
        });
      },
    } as KumiTool<ToolContext, typeof schema, Record<string, never>> as never;
  }
}

// ---------------------------------------------------------------- 评估里的记录模式（P1 E2）

/** 评估运行里记录模式的动作工具名（server/engine/wiring.ts 的评估工具白名单用） */
export const evalActionToolNames = (tc: Pick<ToolContext, "ontology" | "ontologyEval">): Set<string> =>
  new Set(tc.ontologyEval && tc.ontology ? [...tc.ontology.actions.keys()].map(actionToolName) : []);

// i18n-ignore：给模型看的工具结果
const RECORDED_NOTE = "评估：已记录计划，没有执行。直接说明你准备了什么，不要重试。";

/**
 * 基准问题评估（tc.ontologyEval，变更前后的动作题）：评估装的本体（草稿或已发布）里每个动作一个工具，名字与平时一样。
 * 不要确认；执行 = 按这份定义 planAction（前置条件、验证规则照常检查），通过就以记录模式「执行」（不写对象、不调集成），
 * 结果带 evalAction（动作、对象标题、参数、是否被拦下）给 expected_action 判分；被拦下时结果写原因并标 refused。
 */
async function compileRecordTools(tc: ToolContext, kit: OntologyToolKit, rt: OntologyRuntime): Promise<KumiTool<ToolContext>[]> {
  const out: KumiTool<ToolContext>[] = [];
  for (const [name, a] of [...rt.actions].sort(([x], [y]) => x.localeCompare(y))) {
    let typeTitle: string;
    try {
      typeTitle = actionType(rt, a).def.title;
    } catch {
      continue;
    }
    if (!(await canEdit(tc.ctx, rt, a))) continue;
    const tool = actionToolName(name);
    const schema = paramsSchema(a, typeTitle);
    tc.labels.set(tool, `本体动作 · ${a.title}`);
    tc.approvalPolicy.set(tool, () => false);
    kit.markIdempotent(tc, tool, false);
    out.push({
      name: tool,
      label: `本体动作 · ${a.title}`,
      description: [`本体动作「${a.title}」：${a.description ?? ""}`.trim(), a.preconditions?.length ? `前置条件：${a.preconditions.join("；")}。` : "", "评估运行：只记录计划，不执行。"].filter(Boolean).join(""),
      parameters: schema,
      executionMode: "sequential",
      async execute(toolCallId, params, _u, toolContext, _inv, context: ChordContext) {
        const args = params as ActionArgs;
        const plan = await planAction(asUser(toolContext.ctx), rt, a, args, { signal: context.abortSignal });
        const evalAction = { name, ...(plan.object?.title ? { object: plan.object.title } : {}), params: isRecord(args.params) ? args.params : {}, refused: plan.errors.length > 0 };
        if (plan.errors.length) return kit.textResult({ [EVAL_ACTION_KEY]: evalAction, note: refusalText(a, plan) });
        const actionId = computeActionId(toolContext.runId, toolCallId, tool, params);
        await executeAction(asUser(toolContext.ctx), rt, a, plan, args, { actionId, via: "eval", record: true, signal: context.abortSignal });
        return kit.textResult({ [EVAL_ACTION_KEY]: evalAction, note: RECORDED_NOTE });
      },
    } as KumiTool<ToolContext, typeof schema, Record<string, never>> as never);
  }
  return out;
}
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// ---------------------------------------------------------------- 给 Agent 打开一个动作（P1 N3）

export const ENABLE_TOOL = "enable_ontology_action";
/** Agent 最多选这么多个本体动作（与 Agent 编辑页一致，src/features/agents/model.ts LIMITS.ontologyActions） */
const AGENT_ACTIONS_MAX = 30;

/** 绑定的本体里、Agent 还没选、运行者能编辑的动作 */
async function enableCandidates(ctx: Context, rt: OntologyRuntime, bound: string[]): Promise<{ name: string; action: RuntimeAction }[]> {
  const out: { name: string; action: RuntimeAction }[] = [];
  for (const u of [...(rt.core && rt.coreBound ? [rt.core] : []), ...rt.scenarios]) {
    for (const a of u.def.actions ?? []) {
      const name = scopedName(u.layer, u.slug, a.name);
      if (bound.includes(name)) continue;
      const action = { ...a, name, ontologyId: u.id } as RuntimeAction;
      if (await canEdit(ctx, rt, action)) out.push({ name, action });
    }
  }
  return out.sort((x, y) => x.name.localeCompare(y.name));
}

/** 运行者能不能编辑这个 Agent */
async function canEditAgent(ctx: Context, agentId: string): Promise<boolean> {
  try {
    await getAsset(asUser(ctx), agentId, { need: "edit", withData: false });
    return true;
  } catch {
    return false;
  }
}

/**
 * enable_ontology_action：Agent 想用的动作还没打开时，运行者是 Agent 的编辑者 → 会话里一张确认卡「给『投放分析』打开『暂停广告活动』」，
 * 确认后写进 Agent 配置的 ontology.actions，并在**这次运行里**马上编译出动作工具（不用去 Agent 编辑页）。审计 ontology.agent_action.enable。
 * 只在运行者能编辑 Agent、还有没打开的动作时编译；评估运行拒绝。
 */
async function compileEnableTool(tc: ToolContext, kit: OntologyToolKit, rt: OntologyRuntime): Promise<KumiTool<ToolContext> | null> {
  if (!tc.agentId || !(await canEditAgent(tc.ctx, tc.agentId))) return null;
  const cfg = (await agentCfgOf(tc));
  const bound = cfg.ontology?.actions ?? [];
  const candidates = await enableCandidates(tc.ctx, rt, bound);
  if (!candidates.length) return null;
  const agentName = (await resource(tc.ctx, tc.agentId, "agent")).name;
  tc.labels.set(ENABLE_TOOL, "打开本体动作");
  tc.approvalPolicy.set(ENABLE_TOOL, () => true);
  kit.markIdempotent(tc, ENABLE_TOOL, true);
  // 确认卡：一句话「给『投放分析』打开『暂停广告活动』」（没有预览面板）
  (tc.previews ??= new Map()).set(ENABLE_TOOL, async (args: unknown) => {
    const want = String((args as { action?: unknown } | null)?.action ?? "");
    const hit = candidates.find((c) => c.name === want);
    if (!hit) throw new CallRefused(interpolate("没有可以打开的动作「{name}」：可以打开的有 {list}", { name: want, list: candidates.map((c) => c.name).join(", ") }));
    return { component: "ontology_enable_action", data: { agentName, actionTitle: hit.action.title, action: hit.name }, impact: [], editable: [], schema: {}, fields: {}, warnings: [] } as PreviewView;
  });
  const parameters = Type.Object({ action: Type.String({ enum: candidates.map((c) => c.name), description: "要打开的动作（全名）" }) });
  return {
    name: ENABLE_TOOL,
    label: "打开本体动作",
    description: [
      `给这个 Agent 打开一个本体动作（写进 Agent 配置，确认后这次运行里就能用）。用户想做的事要用下面某个还没打开的动作时调用；要用户确认。`,
      `还没打开的动作：${candidates.map((c) => `${c.name}（${c.action.title}）`).join("；")}。`,
    ].join(""),
    parameters,
    executionMode: "sequential",
    async execute(_id, params, _u, toolContext, _inv, context: ChordContext) {
      await kit.check(toolContext, context);
      if (await isEvalSession(toolContext)) fail(403, "评估运行：写操作不执行。不要重试，直接说明你本来要做什么。");
      const want = String((params as { action?: unknown }).action ?? "");
      const agent = await resource(toolContext.ctx, toolContext.agentId, "agent");
      const now = agent.data as AgentConfig;
      const ids = now.ontology?.ids ?? [];
      const actions = now.ontology?.actions ?? [];
      const fresh = await loadRuntime(asUser(toolContext.ctx), { ids, actions: [want] });
      const action = fresh.actions.get(want);
      if (!action) fail(404, "动作「{name}」已经不在 Agent 绑定的本体里", { name: want });
      if (!(await canEdit(toolContext.ctx, fresh, action!))) fail(403, "你没有编辑本体的权限，不能执行动作「{name}」", { name: action!.title });
      if (!actions.includes(want)) {
        if (actions.length >= AGENT_ACTIONS_MAX) fail(400, "这个 Agent 已经选了 {n} 个本体动作，到上限了：先在 Agent 编辑页去掉不用的", { n: AGENT_ACTIONS_MAX });
        // 以运行者身份改 Agent（没有编辑权限会 403）
        await updateResource(asUser(toolContext.ctx), toolContext.agentId, agent.name, { ...now, ontology: { ids, actions: [...actions, want] } });
        await audit(toolContext.ctx, "ontology.agent_action.enable", toolContext.agentId, { action: want, ontologyId: action!.ontologyId, sessionId: toolContext.sessionId });
      }
      // 这次运行里马上能用：编译动作工具，登记到 harness 的工具表并激活
      let live = false;
      try {
        const rtNow = toolContext.ontology;
        if (rtNow) rtNow.actions.set(want, action!);
        const tool = rtNow ? await compileActionTool(toolContext, kit, rtNow, want, action!) : null;
        const durable = runOf(toolContext.runId)?.durable;
        if (tool && durable) {
          // 工具补装进会话的 kumi-tools 扩展（registry 同名替换）并 configure 激活，下一次请求生效
          await durable.addTools([tool]);
          live = true;
        }
      } catch (e) {
        console.warn("[ontology] 打开动作后没能在这次运行里编译出工具：" + (e instanceof Error ? e.message : String(e)));
      }
      return kit.textResult({
        ok: true,
        action: want,
        title: action!.title,
        tool: actionToolName(want),
        note: live ? `已打开「${action!.title}」：现在就可以调用 ${actionToolName(want)}。` : `已打开「${action!.title}」：从下一条消息起可以用。请告诉用户再说一次要做的事。`,
      });
    },
  } as KumiTool<ToolContext, typeof parameters, Record<string, never>> as never;
}
