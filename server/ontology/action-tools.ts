// Agent 的本体动作工具（设计 §1.6、§4.3；计划 M1-8）：每个绑定的内部动作一个工具 onto_<全名，点换成下划线>。
// - 一律要确认（approvalPolicy → true）、不幂等；确认卡是 tc.previews 里的 diff 预览（action-preview.ts），params 下的简单属性可以改。
// - 预览时就违反 error 约束 / 前置条件：抛 CallRefused，不发确认卡，原因交给模型（改了再调）。
// - approval.when 为真：tc.forced 返回 note——自动运行、免确认名单都不跳过（server/engine/approval.ts）。
// - 集成动作（P1 N3，改广告平台的设置）：每次都要人确认（tc.forced 一律非空，Solo、免确认名单都不放行）；确认卡是集成动作自己的预览
//   加本体动作的说明（action-preview.ts integrationActionPreview）；执行只调一次集成、不重试，结果不明时如实告诉用户去平台核对。
//   缺写动作 / 缺授权：不发确认卡，原因末尾带结构化的下一步（会话步骤出「让集成构建助手补上」「去连接」）。
// - 执行：check → 绑定还在、运行者还看得到（guard）→ 重读 Agent 配置，动作还在 ontology.actions → 按最新已发布定义重装运行时、
//   动作还在 → 运行者对类型所在本体有编辑权限 → 评估运行一律拒绝 → 重跑 planAction（修改后执行也会重新检查）→ executeAction。
//   权限撤销 403。
// - 只为运行者能编辑的动作编译工具（看得到但不能改的本体，动作不出现）。
import { Type } from "typebox";
import type { AgentHarnessTool, Context as ChordContext } from "@earendil-works/pi-agent-core";
import { ApiError, fail, resource, type Context } from "../store";
import { interpolate, msg } from "../../shared/i18n/index.ts";
import type { AgentConfig } from "../../shared/types.ts";
import { repo } from "../db/data-source.ts";
import { Sessions } from "../db/entities.ts";
import { CallRefused, computeActionId } from "../engine/approval.ts";
import { getOntology } from "./defs.ts";
import { ACTION_LINK_MAX, actionType, executeAction, planAction, type ActionArgs, type ActionIssue, type ActionPlan, type RuntimeAction } from "./actions.ts";
import { actionPreview, integrationActionPreview } from "./action-preview.ts";
import { platformName } from "./action-integration.ts";
import { nextTrailer } from "../../shared/ontology/step-next.ts";
import { guard, loadAgentOntology, type OntologyToolKit } from "./tools.ts";
import type { OntologyRuntime } from "./runtime.ts";
import type { ToolContext } from "../engine/tools.ts";

/** 动作全名 → 工具名：onto_ 加全名，点换成下划线（promo.tag → onto_promo_tag） */
export const actionToolName = (name: string) => `onto_${name.replace(/\./g, "_")}`;

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const issueText = (i: ActionIssue) => interpolate(i.message, i.params);

/** 工具参数：create 只有 params；update / delete 要 object；link / unlink 还要 toIds */
function paramsSchema(a: RuntimeAction, typeTitle: string) {
  const params = Type.Unsafe<Record<string, unknown>>({ ...(a.parameters as object), description: "动作的参数（按这个动作的定义）" });
  const object = Type.String({ description: `要操作的「${typeTitle}」的 _oid（先用 resolve_entity / query_objects 找到）` });
  const hasRequired = Array.isArray((a.parameters as { required?: unknown }).required) && ((a.parameters as { required: unknown[] }).required.length > 0);
  const p = hasRequired ? params : Type.Optional(params);
  if (a.op === "create") return Type.Object({ params: p });
  if (a.op === "link" || a.op === "unlink")
    return Type.Object({ object, toIds: Type.Array(Type.String(), { minItems: 1, maxItems: ACTION_LINK_MAX, description: `要${a.op === "link" ? "关联" : "解除关联"}的对象的 _oid（最多 ${ACTION_LINK_MAX} 个）` }), params: Type.Optional(params) });
  return Type.Object({ object, params: p });
}

/** 动作在最新定义里还在、Agent 配置里还选着；返回最新运行时与动作 */
async function freshAction(tc: ToolContext, name: string): Promise<{ rt: OntologyRuntime; action: RuntimeAction }> {
  const cfg = (await resource(tc.ctx, tc.agentId, "agent")).data as AgentConfig;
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

/** 给模型的拒绝原因：逐条写违反了什么，改了再调 */
export function refusalText(a: Pick<RuntimeAction, "title">, plan: ActionPlan): string {
  const list = plan.errors.map((e, i) => `${i + 1}. ${issueText(e)}`).join("\n");
  const text = interpolate("动作「{title}」不能执行：\n{list}\n按上面的原因改参数（或换一个对象）后再调用；改不了就如实告诉用户原因。", { title: a.title, list });
  // 结构化的下一步（缺写动作、缺授权、没集成）：会话步骤据此出按钮，不匹配句子
  return text + nextTrailer(plan.errors.map((e) => e.next));
}

/** 集成动作每次都要人确认：给确认钩子的（非空即强制）说明，界面上显示的是确认卡里的句子 */
const PLATFORM_WRITE = "集成动作会改广告平台里的设置，每次都要人确认";
/** 结果不明时怎么跟用户说：到哪里核对 */
const CONSOLE: Record<string, string> = { meta: "Meta 广告管理工具", google_ads: "Google Ads 后台" };

async function isEvalSession(tc: ToolContext): Promise<boolean> {
  const row = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } });
  return row?.kind === "eval";
}

/** 编译绑定的动作工具（tc.ontology.actions 已按 Agent 配置里选的动作过滤） */
export async function compileOntologyActionTools(tc: ToolContext, kit: OntologyToolKit): Promise<AgentHarnessTool<ToolContext>[]> {
  const rt = tc.ontology;
  if (!rt || !rt.actions.size) return [];
  const tools: AgentHarnessTool<ToolContext>[] = [];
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
    tc.approvalPolicy.set(tool, () => true);
    kit.markIdempotent(tc, tool, false);
    // 确认卡：按最新定义计划一次；有 error 不发确认卡，原因交给模型
    (tc.previews ??= new Map()).set(tool, async (args: unknown) => {
      const { rt: fresh, action } = await freshAction(tc, name);
      const plan = await planAction(asUser(tc.ctx), fresh, action, (args ?? {}) as ActionArgs);
      if (plan.errors.length) throw new CallRefused(refusalText(action, plan));
      if (action.kind === "integration" && plan.integrationRef) return integrationActionPreview(asUser(tc.ctx), action, plan, actionType(fresh, action), schema as unknown as Record<string, unknown>);
      return actionPreview(action, plan, schema as unknown as Record<string, unknown>);
    });
    // approval.when 为真：这次必须由人确认
    (tc.forced ??= new Map()).set(tool, async (args: unknown) => {
      try {
        const { rt: fresh, action } = await freshAction(tc, name);
        if (action.kind === "integration") return PLATFORM_WRITE;
        if (!action.approval?.when) return null;
        return (await planAction(asUser(tc.ctx), fresh, action, (args ?? {}) as ActionArgs)).forcedNote ?? null;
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
        ? "会经集成改广告平台里的设置：每次都要用户确认；只调用一次、不会自动重试。结果不明时不要再调，请用户到平台核对。"
        : "执行前要用户确认（确认卡上有前后对比，用户可能改参数后再执行）；违反约束会直接拒绝并告诉你原因。执行后在回答里说明改了什么。",
    ]
      .filter(Boolean)
      .join("");
    tools.push({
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
        const args = params as ActionArgs;
        const plan = await planAction(asUser(toolContext.ctx), fresh, action, args, { signal: context.abortSignal });
        if (plan.errors.length) fail(400, "这次没有执行：{reason}", { reason: refusalText(action, plan) }, { code: "action_check" });
        const actionId = computeActionId(toolContext.runId, toolCallId, tool, params);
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
          note: plan.forcedNote ? interpolate("已按用户确认执行（这次必须确认：{note}）。在回答里说明改了什么", { note: plan.forcedNote }) : "已执行。在回答里说明改了什么",
        });
      },
    } as AgentHarnessTool<ToolContext, typeof schema, Record<string, never>> as never);
  }
  return tools;
}
