// 本体动作的确认卡（设计 §1.6 第 3 步；计划 M1-8）：复用 diff 组件写前后对比（改了哪些属性、前后值），
// data.ontologyAction 写清是哪个动作、哪个对象、加 / 去哪些关系、违反了哪些 warn 验证规则、为什么必须确认（approval.note）。
// 可以改的只有 params 下的简单属性（JSON Pointer /params/<名字>）；改了以后执行时重新检查（actions.ts planAction）。
// 文案：属性名、验证规则说明、动作名是本体作者写的内容，原样给；界面上的框架文字由前端翻译（src/features/cards/PreviewPanel.tsx）。
import type { Context as ChordContext } from "@earendil-works/pi-agent-core";
import type { Context } from "../store";
import { integrationPreview } from "../engine/cards/preview";
import type { OntologyActionPreviewData, OntologyActionWarning, PreviewView } from "../../shared/cards/types.ts";
import type { ActionIssue, ActionPlan, RuntimeAction } from "./actions.ts";
import type { CatType } from "./catalog.ts";

/** 确认卡 data.ontologyAction（前端 PreviewPanel / approvalSummary 读） */
export type OntologyActionPreview = OntologyActionPreviewData;

const SCALAR = new Set(["string", "number", "integer", "boolean"]);
/** 确认卡上的提醒：验证规则的说明是本体作者写的（author，原样显示）；Kumi 自己的提醒给源文案 + 参数，前端按界面语言翻译 */
const warningOf = (i: ActionIssue): OntologyActionWarning => {
  const params = i.params ? Object.fromEntries(Object.entries(i.params).filter(([, v]) => typeof v === "string" || typeof v === "number")) as Record<string, string | number> : undefined;
  return { message: i.message, ...(params && Object.keys(params).length ? { params } : {}), ...(i.constraint ? { author: true } : {}) };
};
const cell = (v: unknown): number | string | null => (v === null || v === undefined ? null : typeof v === "number" || typeof v === "string" ? v : typeof v === "boolean" ? String(v) : JSON.stringify(v));

/** 参数里能在确认卡上改的：params 下的简单属性 */
export function editableParams(a: Pick<RuntimeAction, "parameters">): { pointer: string; name: string; title: string }[] {
  const props = (a.parameters?.properties ?? {}) as Record<string, { type?: unknown; title?: unknown; description?: unknown }>;
  return Object.entries(props)
    .filter(([, p]) => p && SCALAR.has(String(p.type)))
    .map(([name, p]) => ({ pointer: `/params/${name}`, name, title: (typeof p.title === "string" && p.title) || (typeof p.description === "string" && p.description.length <= 40 && p.description) || name }));
}

export function actionPreview(a: RuntimeAction, plan: ActionPlan, schema: Record<string, unknown>): PreviewView {
  const editable = editableParams(a);
  const rows = plan.changes.slice(0, 30).map((c) => ({ label: c.title.slice(0, 80), before: cell(c.before), after: cell(c.after), ...(c.options?.length ? { options: c.options } : {}) }));
  // 行的「改后」直接来自某个参数时：确认卡上改这个参数，这一行跟着变
  const rowParams: Record<string, string> = {};
  plan.changes.slice(0, 30).forEach((c, i) => {
    if (c.param && editable.some((e) => e.name === c.param)) rowParams[String(i)] = `/params/${c.param}`;
  });
  const ontologyAction: OntologyActionPreview = {
    name: a.name,
    title: a.title,
    op: plan.action.op,
    typeTitle: plan.action.typeTitle,
    object: plan.object ? { _oid: plan.object._oid, title: plan.object.title } : null,
    ...(plan.action.link ? { link: plan.action.link } : {}),
    linksAdded: plan.linksAdded.map((p) => ({ oid: p.oid, title: p.title })),
    linksRemoved: plan.linksRemoved.map((p) => ({ oid: p.oid, title: p.title })),
    warnings: plan.warnings.map(warningOf),
    ...(plan.forcedNote ? { forcedNote: plan.forcedNote } : {}),
  };
  return {
    component: "diff",
    data: { rows, ontologyAction, ...(Object.keys(rowParams).length ? { rowParams } : {}) },
    impact: [],
    editable: editable.map((e) => e.pointer),
    schema,
    fields: Object.fromEntries(editable.map((e) => [e.title, e.pointer])),
    warnings: [],
  };
}

/**
 * 集成动作的确认卡（设计 §3.1；计划 N3）：集成动作自己的 preview 声明（integrationPreview，按渲染好的入参跑，影响面、查数都照旧）
 * + data.ontologyAction（本体动作名与对象、「会改 Meta 里的设置」、前置条件句子、强制确认原因、提醒）。
 * 可以改的只有本体动作的参数（/params/x，执行时重新计划、重新渲染入参）；集成预览里的可编辑字段不用（指向的是平台入参）。
 * 本体的前后对比（参数直接改的属性）在集成预览是没有行的 diff 时补进去；集成没有声明预览时就用本体的前后对比。
 */
export async function integrationActionPreview(ctx: Context, a: RuntimeAction, plan: ActionPlan, t: CatType, schema: Record<string, unknown>, context?: ChordContext): Promise<PreviewView> {
  const base = actionPreview(a, plan, schema);
  const ref = plan.integrationRef!;
  const used = new Set((a.preconditions ?? []).join(" ").match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []);
  const oa: OntologyActionPreview = {
    ...(base.data.ontologyAction as OntologyActionPreview),
    integration: { platform: ref.platform, name: ref.integrationName, standard: ref.standard },
    ...(a.preconditions?.length
      ? {
          preconditions: a.preconditions,
          props: t.def.properties.filter((p) => used.has(p.name)).map((p) => ({ name: p.name, title: p.title || p.name, type: p.type, ...(p.options ? { options: p.options.map((o) => ({ value: o.value, ...(o.label ? { label: o.label } : {}) })) } : {}) })),
        }
      : {}),
  };
  let ip: PreviewView | undefined;
  try {
    ip = await integrationPreview(ctx, ref.integrationId, ref.action, ref.input, context);
  } catch {
    ip = undefined;
  }
  if (!ip) return { ...base, data: { ...base.data, ontologyAction: oa } };
  const emptyDiff = ip.component === "diff" && !(Array.isArray(ip.data.rows) && ip.data.rows.length);
  return {
    ...ip,
    data: { ...ip.data, ...(emptyDiff ? { rows: base.data.rows, ...(base.data.rowParams ? { rowParams: base.data.rowParams } : {}) } : {}), ontologyAction: oa },
    editable: base.editable,
    schema,
    fields: base.fields,
  };
}
