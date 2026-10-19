// 本体的动作（设计 §1.6；计划 M1-8、P1 N3）：Agent 通过 onto_<动作名> 工具执行。内部动作只能改团队维护（native）的类型；
// 集成动作（kind = integration）经集成改平台设置，可以作用在来源类型上，计划与调用在 action-integration.ts。
// - planAction：读对象最新值 → 参数套进 effects → 前置条件 → 规范化 → 验证规则（error 拦下、warn 标出）→ 关系的基数与两端验证规则 → 强制确认条件
//   → 先请别人评审的条件（review.when，P1 N4：工具改为提交评审，见 action-review.ts）。
//   预览（action-preview.ts）和执行都用它；执行前重跑一遍（修改后执行改了参数也会重新检查）。
// - executeAction：在一个事务里写对象、关系、版本记录（版本 origin = action，diff 带动作名与确认记录 id），审计 ontology.action。
//   失败整体回滚；update 带 expectedVersion（计划时读到的版本），被别人改过就 409。
// 值的来源：params 里与类型属性同名的键 + effects.set（值是 {{params.x}} / {{object.x}} 模板，或表达式，解析不了按文字）。
import { In, IsNull } from "typeorm";
import { ApiError, audit, type Context } from "../store";
import { requireEntitlement } from "../billing/subscriptions.ts";
import { msg, type Params } from "../../shared/i18n/index.ts";
import { parseExpr, evalBool, evalExpr, ExprError, type ExprRecord } from "../../shared/ontology/expr.ts";
import { renderString } from "../../shared/ontology/template.ts";
import { resolveName } from "../../shared/ontology/names.ts";
import { AUTO_KEY, type ActionDef, type PropertyDef } from "../../shared/ontology/types.ts";
import { keyOf, objectId } from "../../shared/ontology/ids.ts";
import { repo, tx } from "../db/data-source.ts";
import { OntoLinks, OntoObjects } from "../db/entities.ts";
import { catalogOf, rulesFor, type Catalog, type CatLink, type CatType } from "./catalog.ts";
import { checkWrite, linksUsed } from "./constraints.ts";
import { deleteObject, extensionProps, getObject, insertObject, loadPeers, updateObject, withRetry, type ActionVia } from "./objects.ts";
import { link as linkObjects, unlink as unlinkObjects } from "./links.ts";
import { normalizeObject } from "./normalize.ts";
import { objectsByIds } from "./traverse.ts";
import { unitOf, type OntologyRuntime } from "./runtime.ts";
import { callOnce, planIntegration, platformName, recentUnknown, type IntegrationRef } from "./action-integration.ts";
import type { StepNext } from "../../shared/ontology/step-next.ts";

/** link / unlink 一次最多几个对端 */
export const ACTION_LINK_MAX = 50;

export type RuntimeAction = ActionDef & { ontologyId: string };
export type ActionArgs = { object?: string; toIds?: string[]; params?: Record<string, unknown> };
/** 一条问题：message 是源文案或本体作者写的说明，params 插值 */
export type ActionIssue = {
  message: string;
  params?: Params;
  constraint?: string;
  property?: string;
  /** 集成动作的问题种类：write_action_missing / write_scope_missing / integration_missing / recent_unknown … */
  code?: string;
  /** 一步就能完成的下一步（会话步骤上出按钮） */
  next?: StepNext;
};
export type ActionChange = { property: string; title: string; before: unknown; after: unknown; /** 值直接来自这个参数（确认卡上改参数时跟着变） */ param?: string; /** 单选 / 多选属性的选项（确认卡显示选项名） */ options?: { value: string; label: string }[] };
export type ActionPeer = { oid: string; title: string; found: boolean };
/** 单选 / 多选属性的选项（确认卡的前后对比显示选项名） */
const optionsOf = (p: { options?: { value: string; label?: string }[] }) => (p.options?.length ? { options: p.options.map((o) => ({ value: o.value, label: o.label || o.value })) } : {});

export type ActionPlan = {
  action: { name: string; title: string; op: ActionDef["op"]; type: string; typeTitle: string; link?: { name: string; title: string } };
  /** 作用的对象（create 没有；create 执行后才有 _oid） */
  object: { _oid: string; title: string; version: number } | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  changes: ActionChange[];
  linksAdded: ActionPeer[];
  linksRemoved: ActionPeer[];
  errors: ActionIssue[];
  warnings: ActionIssue[];
  /** approval.when 为真：这次必须由人确认（自动运行、免确认名单都不跳过） */
  forcedNote?: string;
  /** review.when 为真（P1 N4）：这次要先请别人评审，通过后由服务端以发起人身份执行；reviewers 是定义里的写法（成员 / 邮箱 / role:…） */
  review?: { note: string; reviewers: string[] };
  /** 场景动作：写场景扩展属性用的场景标识 */
  scenario: string | null;
  /** 写入用：create 是完整的值，update 是改动 */
  value: Record<string, unknown>;
  /** 集成动作：要调的集成写动作与渲染好的入参（计划时定好，执行照它调） */
  integrationRef?: IntegrationRef;
  /** 这次取不到对象现在的状态（平台没及时返回、或要改的属性没有值）：前置条件没判断，确认卡上标「状态未知」 */
  statusUnknown?: true;
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const SYSTEM = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).filter(([k]) => k.startsWith("_")));
const titleOf = (t: CatType, r: Record<string, unknown> | null | undefined) => (r ? String(r[t.def.titleProperty] ?? r._key ?? r._oid ?? "") : "");

/** 动作作用的类型（全名）；场景动作的 on 可以写公共类型的短名 */
export function actionType(rt: OntologyRuntime, a: RuntimeAction): CatType {
  const cat = catalogOf(rt);
  const u = unitOf(rt, a.ontologyId);
  const r = a.on && u ? resolveName(u.def, { layer: u.layer, slug: u.slug, core: rt.core?.def ?? null }, a.on, "type") : null;
  const full = r ? (r.layer === "core" ? r.name : r.name.includes(".") ? r.name : `${u!.slug}.${r.name}`) : null;
  const t = full ? cat.types.get(full) : undefined;
  if (!t) throw new ApiError(400, msg("动作「{name}」作用的类型不在本体里"), { params: { name: a.title || a.name }, code: "action_type" });
  if (t.def.origin !== "native" && a.kind !== "integration") throw new ApiError(400, msg("动作「{name}」只能改团队维护的类型"), { params: { name: a.title || a.name }, code: "action_native" });
  return t;
}

function actionLink(rt: OntologyRuntime, a: RuntimeAction): CatLink {
  const cat = catalogOf(rt);
  const u = unitOf(rt, a.ontologyId);
  const r = a.link && u ? resolveName(u.def, { layer: u.layer, slug: u.slug, core: rt.core?.def ?? null }, a.link, "link") : null;
  const full = r ? (r.layer === "core" ? r.name : r.name.includes(".") ? r.name : `${u!.slug}.${r.name}`) : null;
  const l = full ? cat.links.get(full) : undefined;
  if (!l || l.def.basis !== "manual") throw new ApiError(400, msg("动作「{name}」要指定一条手动关联"), { params: { name: a.title || a.name }, code: "action_link" });
  return l;
}

/** effects 的一个值：模板 {{params.x}} / {{object.x}}；能解析成表达式的按表达式求值；其余按文字 */
function effectValue(src: string, env: { params: ExprRecord; object: ExprRecord | null; self: ExprRecord }): unknown {
  if (src.includes("{{")) return renderString(src, { params: env.params, object: env.object ?? {} });
  let e;
  try {
    e = parseExpr(src);
  } catch {
    return src;
  }
  return evalExpr(e, { this: env.self, params: env.params, object: env.object ?? {} });
}

/** 一个前置条件 / 强制确认条件；表达式出错按不满足 */
function holds(src: string, env: { self: ExprRecord; params: ExprRecord; object: ExprRecord | null; timezone: string }): boolean {
  try {
    return evalBool(parseExpr(src), { this: env.self, params: env.params, object: env.object ?? {}, timezone: env.timezone });
  } catch {
    return false;
  }
}

/** 规范化、模板等抛的 ApiError / ExprError → 一条问题；别的错误照样抛 */
const issueOf = (e: unknown): ActionIssue => {
  if (e instanceof ApiError) return { message: e.source, ...(e.params ? { params: e.params } : {}), ...(typeof e.details?.property === "string" ? { property: e.details.property } : {}) };
  if (e instanceof ExprError) return { message: e.message, params: e.params };
  throw e;
};

/** 参数里与属性同名的值 + effects → 要写的值；param：值直接来自哪个参数 */
function valuesOf(a: RuntimeAction, props: PropertyDef[], params: Record<string, unknown>, before: ExprRecord | null): { value: Record<string, unknown>; fromParam: Map<string, string> } {
  const names = new Set(props.filter((p) => !p.retired).map((p) => p.name));
  const value: Record<string, unknown> = {};
  const fromParam = new Map<string, string>();
  for (const [k, v] of Object.entries(params)) {
    if (!names.has(k)) continue;
    value[k] = v;
    fromParam.set(k, k);
  }
  for (const e of a.effects ?? [])
    for (const [k, src] of Object.entries(e.set)) {
      if (!names.has(k)) continue;
      value[k] = effectValue(src, { params, object: before, self: { ...(before ?? {}), ...value } });
      const m = /^\{\{\s*params\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/.exec(src);
      if (m) fromParam.set(k, m[1]);
      else fromParam.delete(k);
    }
  return { value, fromParam };
}

/** 计划一次动作：读最新值、套参数、查前置条件与验证规则。问题记进 errors / warnings，不抛（参数形状不对、动作定义有问题除外） */
export async function planAction(ctx: Context, rt: OntologyRuntime, a: RuntimeAction, args: ActionArgs, o: { signal?: AbortSignal } = {}): Promise<ActionPlan> {
  const cat = catalogOf(rt);
  const t = actionType(rt, a);
  const u = unitOf(rt, a.ontologyId);
  const scenario = u && u.layer === "scenario" ? u.slug : null;
  const params = isObj(args.params) ? args.params : {};
  const timezone = rt.settings.timezone || "UTC";
  const errors: ActionIssue[] = [];
  const warnings: ActionIssue[] = [];
  const ext = extensionProps(cat, scenario ? (cat.scenarios.get(u!.id) ?? null) : null, t.name);
  const props = [...t.def.properties, ...ext];
  if (a.kind === "integration") return planIntegrationAction(ctx, rt, a, t, args, o);
  const l = a.op === "link" || a.op === "unlink" ? actionLink(rt, a) : null;
  const plan: ActionPlan = {
    action: { name: a.name, title: a.title, op: a.op, type: t.name, typeTitle: t.def.title || t.name, ...(l ? { link: { name: l.name, title: l.def.title || l.name } } : {}) },
    object: null,
    before: null,
    after: null,
    changes: [],
    linksAdded: [],
    linksRemoved: [],
    errors,
    warnings,
    scenario,
    value: {},
  };

  // 1. 读对象最新值
  let before: Record<string, unknown> | null = null;
  if (a.op !== "create") {
    const oid = typeof args.object === "string" ? args.object : "";
    const rec = oid ? await getObject(ctx, rt, oid, { scenario }) : null;
    if (!rec || rec._type !== t.name) {
      errors.push({ message: msg("找不到要改的「{type}」：object 要是这个类型的对象的 _oid（先用 resolve_entity 或 query_objects 找到）"), params: { type: t.def.title || t.name } });
      return plan;
    }
    before = rec as Record<string, unknown>;
    plan.before = before;
    plan.object = { _oid: rec._oid, title: titleOf(t, before), version: Number(rec._version) };
  }

  // 2. 前置条件（看的是改之前的对象）
  const env = { self: before ?? params, params, object: before, timezone };
  for (const pc of a.preconditions ?? []) if (!holds(pc, env)) errors.push({ message: msg("不满足前置条件：{condition}"), params: { condition: pc } });

  // 3. 值与验证规则
  if (a.op === "create" || a.op === "update") {
    let vals: ReturnType<typeof valuesOf>;
    try {
      vals = valuesOf(a, props, params, before);
    } catch (e) {
      errors.push(issueOf(e));
      return plan;
    }
    plan.value = vals.value;
    const extNames = new Set(ext.map((p) => p.name));
    const split = (v: Record<string, unknown>) => {
      const core: Record<string, unknown> = {};
      const x: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) (extNames.has(k) ? x : core)[k] = val;
      return { core, x };
    };
    try {
      const now = Date.now();
      const userId = ctx.userId || "";
      let next: Record<string, unknown>;
      if (a.op === "create") {
        const s = split(vals.value);
        next = { ...normalizeObject(t.def, s.core, { mode: "insert", now, userId }), ...(ext.length ? normalizeObject({ properties: ext }, s.x, { mode: "insert", now, userId }) : {}) };
        const isAuto = t.def.primaryKey.length === 1 && t.def.primaryKey[0] === AUTO_KEY;
        const key = isAuto ? "new" : keyOf(t.def, next);
        if (key === null) errors.push({ message: msg("主键「{properties}」不能为空"), params: { properties: t.def.primaryKey.join(", ") } });
        else if (!isAuto) {
          const oid = objectId(ctx.workspaceId, t.name, key);
          const existing = await repo(OntoObjects).findOne({ where: { workspaceId: ctx.workspaceId, id: oid }, select: { id: true, deletedAt: true } });
          if (existing && (existing.deletedAt === null || existing.deletedAt === undefined)) errors.push({ message: msg("「{properties}」和已有的对象重复了"), params: { properties: t.def.primaryKey.join(", ") } });
        }
        const check = checkWrite(cat, t.name, { ...next, _type: t.name, _origin: "native", _version: 1 }, null, { scenarioId: scenario ? u!.id : null, timezone });
        errors.push(...check.errors.map((h) => ({ message: h.message, params: h.params, constraint: h.name, property: h.property })));
        warnings.push(...check.warnings.map((h) => ({ message: h.message, params: h.params, constraint: h.name, property: h.property })));
      } else {
        const s = split(vals.value);
        const oldCore: Record<string, unknown> = {};
        const oldExt: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(before!)) if (!k.startsWith("_")) (extNames.has(k) ? oldExt : oldCore)[k] = v;
        next = {
          ...normalizeObject(t.def, s.core, { mode: "patch", existing: oldCore, now, userId }),
          ...(ext.length ? normalizeObject({ properties: ext }, s.x, { mode: "patch", existing: oldExt, now, userId }) : {}),
        };
        const isAuto = t.def.primaryKey.length === 1 && t.def.primaryKey[0] === AUTO_KEY;
        if (!isAuto && keyOf(t.def, next) !== before!._key) errors.push({ message: msg("主键「{properties}」不能修改"), params: { properties: t.def.primaryKey.join(", ") } });
        const sys = SYSTEM(before!);
        const rules = rulesFor(cat, t.name, scenario ? u!.id : null);
        const peers = await loadPeers(ctx.workspaceId, plan.object!._oid, linksUsed(rules));
        const check = checkWrite(cat, t.name, { ...next, ...sys, _version: Number(before!._version) + 1 }, { ...before! }, { peers, scenarioId: scenario ? u!.id : null, timezone });
        errors.push(...check.errors.map((h) => ({ message: h.message, params: h.params, constraint: h.name, property: h.property })));
        warnings.push(...check.warnings.map((h) => ({ message: h.message, params: h.params, constraint: h.name, property: h.property })));
      }
      plan.after = next;
      for (const p of props) {
        if (p.retired) continue;
        const b = before ? (before[p.name] ?? null) : null;
        const af = next[p.name] ?? null;
        if (JSON.stringify(b) === JSON.stringify(af)) continue;
        plan.changes.push({ property: p.name, title: p.title || p.name, before: b, after: af, ...(vals.fromParam.has(p.name) ? { param: vals.fromParam.get(p.name) } : {}), ...optionsOf(p) });
      }
      if (a.op === "update" && !plan.changes.length) warnings.push({ message: msg("这次没有改动任何属性") });
    } catch (e) {
      errors.push(issueOf(e));
    }
  } else if (a.op === "delete") {
    plan.after = null;
  } else if (l) {
    await planLinks(ctx, rt, cat, t, l, a.op as "link" | "unlink", plan, args, o.signal);
  }

  // 4. 强制确认；先请别人评审
  if (a.approval?.when && !errors.length) {
    const self = plan.after ?? before ?? {};
    if (holds(a.approval.when, { self, params, object: before, timezone })) plan.forcedNote = a.approval.note;
  }
  if (a.review?.when && !errors.length && holds(a.review.when, { self: plan.after ?? before ?? {}, params, object: before, timezone })) plan.review = { note: a.review.note, reviewers: [...a.review.reviewers] };
  return plan;
}

/**
 * 集成动作的计划：读对象最新值（来源类型实时取）→ 前置条件 → 前后对比（参数与 effects，只给人看；团队维护的类型执行成功后写回）
 * → 选绑定、找集成、渲染入参（action-integration.ts）→ 10 分钟内结果不明的提醒 → 强制确认。
 */
async function planIntegrationAction(ctx: Context, rt: OntologyRuntime, a: RuntimeAction, t: CatType, args: ActionArgs, o: { signal?: AbortSignal }): Promise<ActionPlan> {
  const params = isObj(args.params) ? args.params : {};
  const timezone = rt.settings.timezone || "UTC";
  const errors: ActionIssue[] = [];
  const warnings: ActionIssue[] = [];
  const plan: ActionPlan = {
    action: { name: a.name, title: a.title, op: a.op, type: t.name, typeTitle: t.def.title || t.name },
    object: null,
    before: null,
    after: null,
    changes: [],
    linksAdded: [],
    linksRemoved: [],
    errors,
    warnings,
    scenario: null,
    value: {},
  };
  const oid = typeof args.object === "string" ? args.object : "";
  let before: Record<string, unknown> | null = null;
  // 这次取不到它现在的状态（真实复测 r14 P0-3）：不当成「已经是这个状态」跳过，标「状态未知」列进确认卡，由人确认
  let unknown = false;
  if (oid) {
    if (t.def.origin === "native") before = (await getObject(ctx, rt, oid)) as Record<string, unknown> | null;
    else {
      const got = await objectsByIds(ctx, rt, t.name, [oid], { signal: o.signal });
      before = got.objects.get(oid) ?? null;
      // 平台没及时返回 / 出错：最近取到过它的编号与名字时，按编号仍能定位（执行只要编号）
      const known = !before && (got.truncated || got.errors?.length) ? (await import("./live.ts")).knownObject(ctx.workspaceId, t.name, oid) : null;
      if (known) {
        before = { ...known, _oid: oid, _type: t.name };
        unknown = true;
      }
      if (!before && got.errors?.length) {
        const e = got.errors[0];
        errors.push({ message: e.message, params: e.params, ...(e.next ? { next: e.next } : {}) });
        return plan;
      }
    }
  }
  if (!before || (before._type !== undefined && before._type !== t.name)) {
    errors.push({ message: msg("找不到要改的「{type}」：object 要是这个类型的对象的 _oid（先用 resolve_entity 或 query_objects 找到）"), params: { type: t.def.title || t.name } });
    return plan;
  }
  plan.before = before;
  plan.object = { _oid: oid, title: titleOf(t, before), version: Number(before._version ?? 0) };
  // 动作要改的属性（暂停改 status）这次没取到值：同样是状态未知
  unknown ||= (a.effects ?? []).some((e) => Object.keys(e.set ?? {}).some((p) => before![p] === undefined || before![p] === null));
  if (unknown) {
    // 看不到现状，前置条件判断不了：不拿它跳过，交给人确认（卡上标「状态未知」）
    plan.statusUnknown = true;
    warnings.push({ code: "status_unknown", message: msg("这次没取到「{title}」现在的状态（状态未知）：确认前可以先到平台后台看一眼"), params: { title: plan.object.title } });
  } else {
    const env = { self: before, params, object: before, timezone };
    for (const pc of a.preconditions ?? []) if (!holds(pc, env)) errors.push({ message: msg("不满足前置条件：{condition}"), params: { condition: pc } });
  }
  // 前后对比：参数里与属性同名的值 + effects（只是给人看「会改成什么」，平台以集成为准）
  try {
    const vals = valuesOf(a, t.def.properties, params, before);
    plan.value = vals.value;
    plan.after = { ...before, ...vals.value };
    for (const p of t.def.properties) {
      if (p.retired || !(p.name in vals.value)) continue;
      const b = before[p.name] ?? null;
      const af = vals.value[p.name] ?? null;
      if (JSON.stringify(b) === JSON.stringify(af)) continue;
      plan.changes.push({ property: p.name, title: p.title || p.name, before: b, after: af, ...(vals.fromParam.has(p.name) ? { param: vals.fromParam.get(p.name) } : {}), ...optionsOf(p) });
    }
  } catch (e) {
    errors.push(issueOf(e));
  }
  if (errors.length) return plan;
  const bound = await planIntegration(ctx, rt, t, a, { before, params, timezone });
  errors.push(...bound.errors);
  warnings.push(...bound.warnings);
  if (bound.ref) plan.integrationRef = bound.ref;
  if (bound.ref && (await recentUnknown(ctx, oid, a.name)))
    warnings.push({ code: "recent_unknown", message: msg("10 分钟内对「{title}」执行过同一个动作，结果不明：请先到 {platform} 核对，确认没有改过再执行"), params: { title: plan.object.title, platform: platformName(bound.ref.platform) } });
  if (a.approval?.when && !errors.length && holds(a.approval.when, { self: plan.after ?? before, params, object: before, timezone })) plan.forcedNote = a.approval.note;
  if (a.review?.when && !errors.length && holds(a.review.when, { self: plan.after ?? before, params, object: before, timezone })) plan.review = { note: a.review.note, reviewers: [...a.review.reviewers] };
  return plan;
}

/** link / unlink：对端、基数、两端验证规则 */
async function planLinks(ctx: Context, rt: OntologyRuntime, cat: Catalog, t: CatType, l: CatLink, op: "link" | "unlink", plan: ActionPlan, args: ActionArgs, signal?: AbortSignal) {
  const ids = [...new Set(Array.isArray(args.toIds) ? args.toIds.filter((x): x is string => typeof x === "string" && !!x) : [])];
  if (!ids.length) {
    plan.errors.push({ message: msg("toIds 不能为空：写要关联（或解除）的对象的 _oid") });
    return;
  }
  if (ids.length > ACTION_LINK_MAX) {
    plan.errors.push({ message: msg("一次最多关联（或解除）{max} 个对象"), params: { max: ACTION_LINK_MAX } });
    return;
  }
  // 作用的对象在关系的哪一端
  const objectIsFrom = l.from === t.name;
  if (!objectIsFrom && l.to !== t.name) {
    plan.errors.push({ message: msg("动作「{name}」要指定一条手动关联"), params: { name: plan.action.title } });
    return;
  }
  const self = plan.object!._oid;
  const peerType = objectIsFrom ? l.to : l.from;
  const pt = cat.types.get(peerType);
  const pairs = ids.map((id) => (objectIsFrom ? { fromId: self, toId: id } : { fromId: id, toId: self }));
  // 对端标题（live 对端实时取，取不到写 _oid）
  let found = new Map<string, Record<string, unknown>>();
  try {
    found = (await objectsByIds(ctx, rt, peerType, ids, { signal })).objects;
  } catch {
    /* 标题取不到不挡执行 */
  }
  const peerOf = (id: string): ActionPeer => ({ oid: id, title: pt && found.has(id) ? titleOf(pt, found.get(id)) : id, found: found.has(id) });
  const native = pt?.def.origin === "native";
  for (const id of ids) {
    const bad = native ? !found.has(id) : !/^o[a-z2-7]{20}$/.test(id);
    if (bad) plan.errors.push({ message: msg("「{id}」不是「{type}」的对象"), params: { id, type: pt?.def.title || peerType } });
  }
  if (plan.errors.length) return;

  const alive = await repo(OntoLinks).find({
    where: [
      { workspaceId: ctx.workspaceId, link: l.name, fromId: In(pairs.map((p) => p.fromId)), deletedAt: IsNull() },
      { workspaceId: ctx.workspaceId, link: l.name, toId: In(pairs.map((p) => p.toId)), deletedAt: IsNull() },
    ],
  });
  const has = (p: { fromId: string; toId: string }) => alive.some((r) => r.fromId === p.fromId && r.toId === p.toId);
  const c = l.def.cardinality;
  const name = l.def.title || l.name;
  const removed = new Set<string>();
  const added = new Set<string>();
  if (op === "link") {
    for (const [i, p] of pairs.entries()) {
      const peerId = ids[i];
      if (has(p)) {
        plan.warnings.push({ message: msg("「{title}」已经关联过了，跳过"), params: { title: peerOf(peerId).title } });
        continue;
      }
      // from 一侧最多一条：many_to_one / one_to_one；to 一侧最多一条：one_to_many / one_to_one
      const fromTaken = (c === "many_to_one" || c === "one_to_one") && (alive.some((r) => r.fromId === p.fromId) || pairs.filter((x) => x.fromId === p.fromId && !has(x)).length > 1);
      const toTaken = (c === "one_to_many" || c === "one_to_one") && (alive.some((r) => r.toId === p.toId) || pairs.filter((x) => x.toId === p.toId && !has(x)).length > 1);
      if (fromTaken || toTaken) {
        plan.errors.push({ message: msg("「{title}」已经关联了别的对象（关系「{name}」只能关联一个），先解除再关联"), params: { title: peerOf(peerId).title, name } });
        continue;
      }
      added.add(peerId);
    }
  } else {
    for (const [i, p] of pairs.entries()) {
      if (has(p)) removed.add(ids[i]);
      else plan.warnings.push({ message: msg("「{title}」没有关联，跳过"), params: { title: peerOf(ids[i]).title } });
    }
    if (l.def.required && removed.size) {
      // from 一侧不能解除最后一条
      for (const from of new Set(pairs.filter((p, i) => removed.has(ids[i])).map((p) => p.fromId))) {
        const left = alive.filter((r) => r.fromId === from && !pairs.some((p, i) => removed.has(ids[i]) && p.fromId === r.fromId && p.toId === r.toId)).length;
        if (!left) plan.errors.push({ message: msg("「{name}」是必填关系，至少要保留一条"), params: { name } });
      }
    }
  }
  plan.linksAdded = [...added].map(peerOf);
  plan.linksRemoved = [...removed].map(peerOf);
  if (plan.errors.length || (!added.size && !removed.size)) return;

  // 两端（团队维护的）用到这条关系的验证规则：按改后的对端重算
  const changedPeers = op === "link" ? added : removed;
  const ends: { oid: string; type: string; dir: "out" | "in"; delta: string[] }[] = [
    { oid: self, type: t.name, dir: objectIsFrom ? "out" : "in", delta: [...changedPeers] },
    ...(pt?.def.origin === "native" ? [...changedPeers].map((id) => ({ oid: id, type: peerType, dir: (objectIsFrom ? "in" : "out") as "out" | "in", delta: [self] })) : []),
  ];
  const deltaRecords = new Map<string, ExprRecord>();
  for (const id of [...changedPeers, self]) deltaRecords.set(id, found.get(id) ?? (id === self ? plan.before! : { _oid: id }));
  for (const e of ends) {
    const ct = cat.types.get(e.type);
    if (!ct || ct.def.origin !== "native") continue;
    const rules = rulesFor(cat, e.type, null).filter((r) => Object.values(r.links).some((x) => x.link === l.name && x.dir === e.dir));
    if (!rules.length) continue;
    const rec = e.oid === self ? plan.before! : found.get(e.oid);
    if (!rec) continue;
    const base = await loadPeers(ctx.workspaceId, e.oid, linksUsed(rules));
    const delta = new Set(e.delta);
    const peers = (name: string, dir: "out" | "in") => {
      const list = base(name, dir);
      if (name !== l.name || dir !== e.dir) return list;
      return op === "link" ? [...list.filter((p) => !delta.has(String(p._oid))), ...e.delta.map((id) => deltaRecords.get(id)!)] : list.filter((p) => !delta.has(String(p._oid)));
    };
    const check = checkWrite(cat, e.type, { ...rec }, { ...rec }, { peers, timezone: rt.settings.timezone || "UTC" });
    const who = e.oid === self ? "" : titleOf(ct, rec);
    for (const h of check.errors) plan.errors.push({ message: h.message, params: { ...(h.params ?? {}), ...(who ? { object: who } : {}) }, constraint: h.name });
    for (const h of check.warnings) plan.warnings.push({ message: h.message, params: h.params, constraint: h.name });
  }
}

export type ActionOutcome = {
  /** 集成动作结果不明时 false（unknown = true） */
  ok: boolean;
  action: string;
  op: ActionDef["op"];
  object: Record<string, unknown> | null;
  changes: ActionChange[];
  linksAdded: ActionPeer[];
  linksRemoved: ActionPeer[];
  warnings: ActionIssue[];
  /** 集成动作：调用结果不明（超时、连不上、平台 5xx）——不知道平台改没改，不要重复操作 */
  unknown?: boolean;
  /** 集成动作：调了哪个集成、平台回的状态 */
  integration?: { id: string; name: string; platform: string; action: string; status: number | null };
  /** 记录模式（E2 变更前后）：只计划、不执行 */
  recorded?: boolean;
  plan?: ActionPlan;
};

/** executeAction 的选项：via = 谁发起的（agent / automation:<id> / app:<ref> / review:<id>）；record = 记录模式，只计划不执行 */
export type ExecuteOptions = { actionId: string; via?: string; record?: boolean; signal?: AbortSignal; /** 并进审计 ontology.action 的字段（评审通过后执行：评审单与评审人） */ audit?: Record<string, unknown> };

const shortValue = (v: unknown) => {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? null);
  return s.length > 200 ? s.slice(0, 200) + "…" : s;
};

/**
 * 执行一次计划好的动作（调用方先 planAction，errors 为空才调）。一个事务里写对象、关系与版本；
 * 并发冲突（pg 串行化失败 / 死锁）整体重试。审计 ontology.action。
 */
export async function executeAction(ctx: Context, rt: OntologyRuntime, a: RuntimeAction, plan: ActionPlan, args: ActionArgs, o: ExecuteOptions): Promise<ActionOutcome> {
  if (plan.errors.length) throw new ApiError(400, plan.errors[0].message, { params: plan.errors[0].params, code: "action_check" });
  if (o.record) return { ok: true, recorded: true, plan, action: a.name, op: a.op, object: null, changes: plan.changes, linksAdded: plan.linksAdded, linksRemoved: plan.linksRemoved, warnings: plan.warnings };
  if (a.kind === "integration") return executeIntegration(ctx, rt, a, plan, args, o);
  const via: ActionVia = { action: a.name, actionId: o.actionId };
  const scenario = plan.scenario;
  let object: Record<string, unknown> | null = null;
  const warnings: ActionIssue[] = [...plan.warnings];
  await withRetry(() =>
    tx(
      async () => {
        if (a.op === "create") {
          const r = await insertObject(ctx, rt, plan.action.type, plan.value, { scenario, via });
          object = r.object as Record<string, unknown>;
        } else if (a.op === "update") {
          const r = await updateObject(ctx, rt, plan.object!._oid, plan.value, { expectedVersion: plan.object!.version, scenario, via });
          object = r.object as Record<string, unknown>;
        } else if (a.op === "delete") {
          const done = await deleteObject(ctx, rt, plan.object!._oid, "action", { via });
          if (!done) throw new ApiError(404, msg("找不到这个对象，可能已被删除"), { code: "object_not_found" });
          object = { _oid: plan.object!._oid, deleted: true };
        } else {
          const l = plan.action.link!.name;
          const self = plan.object!._oid;
          const cat = catalogOf(rt);
          const objectIsFrom = cat.links.get(l)?.from === plan.action.type;
          const evidence = { via };
          if (a.op === "link") for (const p of plan.linksAdded) await linkObjects(ctx, rt, l, objectIsFrom ? self : p.oid, objectIsFrom ? p.oid : self, { evidence });
          else
            for (const p of plan.linksRemoved) {
              const row = await repo(OntoLinks).findOne({ where: { workspaceId: ctx.workspaceId, link: l, fromId: objectIsFrom ? self : p.oid, toId: objectIsFrom ? p.oid : self, deletedAt: IsNull() } });
              if (row) await unlinkObjects(ctx, rt, row.id);
            }
          object = plan.before;
        }
        await audit(ctx, "ontology.action", plan.object?._oid ?? String((object as Record<string, unknown> | null)?._oid ?? a.name), {
          action: a.name,
          // 动作与对象的标题：审计页「对象」一栏写「暂停广告活动「双11 Meta m4」」
          title: a.title,
          ...(plan.object?.title ? { object: plan.object.title } : {}),
          op: a.op,
          ontologyId: a.ontologyId,
          type: plan.action.type,
          actionId: o.actionId,
          params: Object.fromEntries(Object.entries(isObj(args.params) ? args.params : {}).map(([k, v]) => [k, shortValue(v)])),
          result: { changes: plan.changes.map((c) => c.property), linksAdded: plan.linksAdded.length, linksRemoved: plan.linksRemoved.length },
          via: o.via ?? "agent",
          ...(o.audit ?? {}),
        });
      },
      { serializable: a.op === "link" || a.op === "unlink" },
    ),
  );
  return { ok: true, action: a.name, op: a.op, object, changes: plan.changes, linksAdded: plan.linksAdded, linksRemoved: plan.linksRemoved, warnings };
}

const auditParams = (args: ActionArgs) => Object.fromEntries(Object.entries(isObj(args.params) ? args.params : {}).map(([k, v]) => [k, shortValue(v)]));

/**
 * 集成动作的执行：调一次集成写动作（不重试），审计 ontology.action（integration：集成、写动作、状态码、耗时、结果不明）。
 * 成功：团队维护的类型按 effects 写回；来源类型没有对象可写，下次实时读取以平台为准。
 * 结果不明：返回 ok=false、unknown=true（不抛错：让 Agent 如实告诉用户去平台核对）。明确失败：抛给人看的说明。
 */
async function executeIntegration(ctx: Context, rt: OntologyRuntime, a: RuntimeAction, plan: ActionPlan, args: ActionArgs, o: ExecuteOptions): Promise<ActionOutcome> {
  const ref = plan.integrationRef;
  if (!ref) throw new ApiError(400, msg("这次没有执行：没有可调用的集成写动作"), { code: "action_check" });
  // 套餐（计费 B12）：不含写回平台 → 402 plan_required（确认卡点「允许执行」时已在 approval.ts 先拦一次，这里兜底自动执行与评审通过后的执行）
  await requireEntitlement(ctx, "writeActions");
  const r = await callOnce(ctx, ref, { signal: o.signal, action: a.name, via: o.via ?? "agent" });
  const unknown = !r.ok && r.unknown;
  const integration = { id: ref.integrationId, name: ref.integrationName, platform: ref.platform, action: ref.action, status: r.status };
  const oid = plan.object?._oid ?? a.name;
  const auditDetail = {
    action: a.name,
    title: a.title,
    ...(plan.object?.title ? { object: plan.object.title } : {}),
    op: a.op,
    ontologyId: a.ontologyId,
    type: plan.action.type,
    actionId: o.actionId,
    params: auditParams(args),
    via: o.via ?? "agent",
    ...(o.audit ?? {}),
    integration: { id: ref.integrationId, action: ref.action, standard: ref.standard, status: r.status, ms: r.ms, ...(unknown ? { unknown: true } : {}) },
    ok: r.ok,
  };
  let object: Record<string, unknown> | null = plan.after;
  if (r.ok && plan.action && catalogOf(rt).types.get(plan.action.type)?.def.origin === "native" && Object.keys(plan.value).length && plan.object) {
    // 团队维护的类型：平台改好了再写回（写回失败不影响平台上的结果，照常审计，提醒一句）
    try {
      const via: ActionVia = { action: a.name, actionId: o.actionId };
      const w = await withRetry(() => tx(() => updateObject(ctx, rt, plan.object!._oid, plan.value, { expectedVersion: plan.object!.version, via })));
      object = w.object as Record<string, unknown>;
    } catch {
      plan.warnings.push({ message: msg("平台上已经改好了，但没能同步写回 Kumi 里的记录：下次读取时以平台为准") });
    }
  }
  await audit(ctx, "ontology.action", oid, { ...auditDetail, result: { changes: plan.changes.map((c) => c.property) } });
  if (!r.ok && !r.unknown) throw r.error;
  if (unknown && o.signal?.aborted) throw o.signal.reason ?? new Error("aborted");
  return { ok: r.ok, ...(unknown ? { unknown: true } : {}), action: a.name, op: a.op, object, changes: plan.changes, linksAdded: [], linksRemoved: [], warnings: plan.warnings, integration };
}
