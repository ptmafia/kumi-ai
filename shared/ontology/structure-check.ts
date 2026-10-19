/**
 * 写入前的结构检查（真实模型走查 8，阻断 2 / 严重 4、5）：save_ontology / propose_ontology_changes 出确认卡之前、preview_metric 试算临时定义之前，
 * 跑和发布检查同一套结构校验（形状 + validateDef + lintDef 的 error），不合格就带改法退回给模型——不再「先写后检查」：
 * 以前度量缺 on、指标没 dimensions、验证规则写成 type: exclusion、基准问题引用中文标题都能写进草稿，发布时才冒出 40 条问题，模型修不动。
 *
 * - completeChange：能确定的先补上，不退回——propose_type_from_data 给过的类型（模型改写时丢了 titleProperty 等）按记下的提议补全；
 *   指标缺时区 / 币种 / 粒度按本体设置补；度量把「collaboration.cost」写进 property 且没写 on 时拆开。
 * - shapeProblems：这批动到的条目逐个按 schema 查形状（缺字段、多出不支持的键），每条写清缺什么、怎么写；验证规则只支持「写入时必须成立的条件」，
 *   用验证规则「排除测试单」这类写法直接拒绝，并指向度量的 filter。
 * - newStructureProblems：validateDef + lintDef 里这批新带来的 error（草稿原有的不拦），按问题种类给改法（列出现有的类型名、度量名、可用的维度……）。
 *   存储同意、个人信息同意这类「要人点」的门槛不在这里拦（保存后在「待处理」里处理）。
 * 文案是给模型看的中文（工具错误），不进界面。纯函数。
 */
import type { z } from "zod";
import { interpolate, msg } from "../i18n/index.ts";
import { issue } from "./issues.ts";
import { actionObjectSchema, actionSchema, constraintSchema, groupingRuleSchema, guidanceSchema, linkSchema, measureSchema, metricDefSchema, metricReuseSchema, ownerSchema, propertySchema, segmentSchema, sourceSchema, typeSchema } from "./schema.ts";
import { validateDef, type ValidateOptions } from "./validate.ts";
import { scopedLint } from "./lint.ts";
import { inferFormat } from "./upgrade.ts";
import { PERIOD_PRESETS } from "./time.ts";
import { findType, parseName, refChoices, type NameScope } from "./names.ts";
import { CHANGE_KINDS as KINDS, isMetricReuse, type ChangeOp, type MetricDef, type ObjectTypeDef, type OntologyDef } from "./types.ts";
import type { Issue } from "./issues.ts";

export type StructureProblem = { what: string; problem: string; fix: string; code?: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

// ── 补全 ──

const KIND_LABEL: Record<string, string> = { type: "类型", property: "属性", link: "关系", constraint: "验证规则", guidance: "AI 指令", measure: "度量", metric: "指标", action: "动作", groupingRule: "分组规则", segment: "分群", source: "数据源", extension: "扩展" };

/** propose_type_from_data 给过的类型（草稿 build.scratch.proposed，按类型名） */
export function proposedTypesOf(build: unknown): Record<string, ObjectTypeDef> {
  const p = (build as { scratch?: { proposed?: unknown } } | undefined)?.scratch?.proposed;
  return isObj(p) ? (Object.fromEntries(Object.entries(p).filter(([, v]) => isObj(v))) as Record<string, ObjectTypeDef>) : {};
}

/** 补全时用到的：草稿（找类型）、提议过的类型、本体设置的时区与币种；batch：同一批的其他变更（同批新加的度量、类型也算已有）；core：场景引用的公共本体 */
export type CompleteContext = { draft: OntologyDef; proposed?: Record<string, ObjectTypeDef>; timezone?: string; currency?: string; batch?: ChangeOp[]; core?: OntologyDef | null };

// ── 整理写法（稳定性 S2：能确定的直接改对，不退回让模型整批重写） ──

/** 变更本身（changes[i]）能写的键；其余的是把 value 里的字段平铺到了外层（关系的 basis / from / to 最常见） */
const CHANGE_KEYS = new Set(["id", "group", "op", "kind", "type", "name", "value", "before", "reason", "evidence"]);
/** value 是一个完整定义（对象）的种类：平铺在外层的字段挪进 value */
const OBJECT_KINDS = new Set(["type", "property", "link", "constraint", "guidance", "measure", "metric", "action", "groupingRule", "identityRule", "source", "extension", "segment", "owner"]);
/** value 里要有 name、且就是变更的 name 的种类（source 用 id） */
const NAMED_KINDS = new Set(["type", "property", "link", "constraint", "guidance", "measure", "metric", "action", "groupingRule", "segment"]);
/** 种类、操作的常见别名（只收没有歧义的） */
const KIND_ALIAS: Record<string, string> = { relation: "link", relationship: "link", relations: "link", object_type: "type", objecttype: "type", attribute: "property", field: "property", column: "property", instruction: "guidance", instructions: "guidance", kpi: "metric", validation: "constraint", validation_rule: "constraint", grouping_rule: "groupingRule", groupingrule: "groupingRule", identity_rule: "identityRule", identityrule: "identityRule" };
const OP_ALIAS: Record<string, string> = { create: "add", new: "add", insert: "add", modify: "update", edit: "update", change: "update", replace: "update", upsert: "update", delete: "remove", drop: "remove" };

/**
 * save_ontology 每一条变更在解析之前的整理（不改传入的对象）：整条写成 JSON 字符串的解析回来；种类 / 操作的常见别名换成标准写法
 * （relation → link、create → add）；把 value 里的字段平铺在外层的（{ kind: "link", name, from, to, basis, … }）挪进 value；
 * 指标把 type: "ratio" 写在外层的同样挪进 value。返回整理后的样子与做了什么（给模型的话）。
 */
export function tidyChangeArg(raw: unknown, i: number): { value: unknown; filled: string[] } {
  let c = raw;
  const filled: string[] = [];
  if (typeof c === "string") {
    try {
      c = JSON.parse(c);
      filled.push(`第 ${i + 1} 条写成了 JSON 字符串，已解析成对象`);
    } catch {
      return { value: raw, filled };
    }
  }
  if (!isObj(c)) return { value: c, filled };
  const out: Obj = { ...c };
  if (typeof out.kind === "string" && !(KINDS as readonly string[]).includes(out.kind)) {
    const k = KIND_ALIAS[out.kind.toLowerCase()] ?? (KINDS as readonly string[]).find((x) => x.toLowerCase() === String(out.kind).toLowerCase());
    if (k) {
      filled.push(`第 ${i + 1} 条的 kind「${out.kind}」按「${k}」处理`);
      out.kind = k;
    }
  }
  if (typeof out.op === "string" && !["add", "update", "remove"].includes(out.op)) {
    const o = OP_ALIAS[out.op.toLowerCase()] ?? (["add", "update", "remove"].includes(out.op.toLowerCase()) ? out.op.toLowerCase() : undefined);
    if (o) {
      filled.push(`第 ${i + 1} 条的 op「${out.op}」按「${o}」处理`);
      out.op = o;
    }
  }
  if (typeof out.name === "number") out.name = String(out.name);
  // 没写 op、写了 value：就是新增（同名的已有条目照「新增即覆盖」处理，公共本体已有的按字段合并的规则走）
  if (out.op === undefined && out.value !== undefined && typeof out.kind === "string") {
    out.op = "add";
    filled.push(`第 ${i + 1} 条没写 op，按 add 处理`);
  }
  // id、group 由服务端重算：写错了（group: "结构"）也不退回，直接去掉
  if (out.group !== undefined && !["metric", "identity", "grouping", "structure", "action", "guidance"].includes(String(out.group))) delete out.group;
  const kind = String(out.kind ?? "");
  // AI 指令的名字写成了归属的写法（「metric/watch_roas」「type/campaign」，说明 / 同义词才这样写）：名字取后半段加 _note
  const owner = kind === "guidance" && typeof out.name === "string" ? /^(metric|type)\/([A-Za-z_][\w.]*)$/.exec(out.name) : null;
  if (owner) {
    const target = owner[2];
    const name = `${target.split(".").at(-1)!.toLowerCase().replace(/[^a-z0-9_]/g, "_")}_note`;
    const v0: Obj = isObj(out.value) ? { ...out.value } : {};
    if (v0.name === out.name || v0.name === undefined) v0.name = name;
    filled.push(`第 ${i + 1} 条 AI 指令的名字「${out.name}」写成「${name}」（要挂在某个${owner[1] === "metric" ? "指标" : "类型"}上，value 里写 ${owner[1] === "metric" ? "metric" : "on"}）`);
    out.name = name;
    out.value = v0;
  }
  // value 没写成对象（fix/save-ontology-robust：deepseek 约一成的变更把 value 拆成 value_title / valueTitle / "value.title"，
  // 包进 valueObj / valueItem，写成 JSON 字符串，或补一串 valueString1…100: null）：按结构拼回 value，空的去掉
  if (OBJECT_KINDS.has(kind) && out.op !== "remove") recoverValue(out, kind, i, filled);
  // 指标的 type（simple / ratio / derived）写在了外层：外层的 type 只给属性 / 数据源 / 扩展写所属类型，指标用不上
  const lifted: string[] = [];
  const v: Obj | undefined = isObj(out.value) ? { ...out.value } : out.value === undefined ? {} : undefined;
  if (kind === "metric" && typeof out.type === "string" && ["simple", "ratio", "derived"].includes(out.type) && v && v.type === undefined) {
    v.type = out.type;
    delete out.type;
    lifted.push("type");
  }
  const stray = Object.keys(out).filter((k) => !CHANGE_KEYS.has(k));
  if (stray.length && OBJECT_KINDS.has(kind) && out.op !== "remove" && v) {
    for (const k of stray) {
      if (v[k] === undefined) v[k] = out[k];
      delete out[k];
      lifted.push(k);
    }
  } else if (stray.length) {
    for (const k of stray) delete out[k];
    filled.push(`第 ${i + 1} 条外层不认识的「${stray.join("」「")}」没有用（${out.op === "remove" ? "删除只要 op、kind、name" : "这种变更的值写在 value 里"}）`);
  }
  if (lifted.length && v) {
    out.value = v;
    filled.push(`第 ${i + 1} 条写在外层的「${lifted.join("」「")}」挪进了 value`);
  }
  return { value: out, filled };
}

/** 各种类的 value 能写的字段（拆开的 value_xxx 只认这些，其余当噪声去掉） */
function fieldsOf(kind: string): Set<string> {
  const shape: Record<string, object> = {
    type: typeSchema.shape,
    property: propertySchema.shape,
    extension: propertySchema.shape,
    link: linkSchema.shape,
    constraint: constraintSchema.shape,
    guidance: guidanceSchema.shape,
    measure: measureSchema.shape,
    metric: { ...metricDefSchema.shape, ...metricReuseSchema.shape },
    action: actionObjectSchema.shape,
    groupingRule: groupingRuleSchema.shape,
    segment: segmentSchema.shape,
    source: sourceSchema.shape,
    owner: ownerSchema.shape,
  };
  return new Set(Object.keys(shape[kind] ?? {}));
}

/** 各种类 value 里必填的字段（schema 里不是 optional 的；指标按 simple 写） */
function requiredFieldsOf(kind: string): string[] {
  const shape: Record<string, Record<string, { isOptional?: () => boolean }>> = {
    type: typeSchema.shape, property: propertySchema.shape, extension: propertySchema.shape, link: linkSchema.shape, constraint: constraintSchema.shape, guidance: guidanceSchema.shape,
    measure: measureSchema.shape, metric: metricDefSchema.shape, action: actionObjectSchema.shape, groupingRule: groupingRuleSchema.shape, segment: segmentSchema.shape, source: sourceSchema.shape, owner: ownerSchema.shape,
  } as never;
  const s = shape[kind];
  if (!s) return [];
  // name 就是变更的 name（服务端补），不用在 value 里再写
  const req = Object.entries(s).filter(([k, z]) => k !== "name" && typeof z?.isOptional === "function" && !z.isOptional()).map(([k]) => k);
  return [...new Set([...req, ...(kind === "metric" ? ["measure"] : []), ...(fieldsOf(kind).has("description") ? ["description"] : [])])];
}

/**
 * 一条要写定义的变更（add / update，不含 description / synonym / setting / uses 这类值是字符串的）没有交 value 对象（fix/save-ontology-robust）：
 * 以前 value 是 undefined 也往下走，草稿里多出空条目、确认卡预览崩在 'retired' / 'reuse' / 'name'。返回给模型的英文改法（字段路径 + 正确写法），没问题时 null。
 * 从表格长出的类型（propose_type_from_data 给过）在 completeChange 里按提议补全，不算缺。
 */
export function valueShapeProblem(c: { op: string; kind: string; name: string; type?: string; value?: unknown }, i: number): string | null {
  if (c.op === "remove" || !OBJECT_KINDS.has(c.kind) || isObj(c.value)) return null;
  const got = c.value === undefined ? "nothing" : c.value === null ? "null" : Array.isArray(c.value) ? "an array" : `a ${typeof c.value}`;
  const head = `changes[${i}].value (${c.kind} "${c.name}"): got ${got}, expected an object with the ${c.op === "update" ? "fields to change" : "full definition"}.`;
  if (c.op === "update") return `${head} Write only the fields you change, e.g. { "op": "update", "kind": "${c.kind}", "name": "${c.name}", "value": { "title": "…" } }. Do not split value into value_title / valueTitle keys.`;
  const skeleton = requiredFieldsOf(c.kind).map((f) => `"${f}": …`).join(", ");
  return `${head} Write it as { "op": "add", "kind": "${c.kind}", "name": "${c.name}"${c.type ? `, "type": "${c.type}"` : ""}, "value": { ${skeleton} } } (fields: ${requiredFieldsOf(c.kind).join(", ")}). Do not split value into value_title / valueTitle keys; if you cannot send an object, send value as a JSON string.`;
}

const JSON_TYPE: Record<string, string> = { string: "a string", number: "a number", integer: "an integer", boolean: "true / false", object: "an object", array: "an array", null: "null" };

/**
 * value 里写了、但类型不对的字段（说明写成对象、标题写成数字、properties 写成对象、主键写成字符串……）：每处一句英文改法（路径 + 要什么 + 现在是什么）。
 * 只报「写了但类型不对」，缺的字段留给 shapeProblems（带每个字段的改法）。fix/save-ontology-robust：以前这些值一路带进草稿，
 * 读说明时 s?.trim is not a function、读属性时 Cannot read properties of null。
 */
export function valueTypeProblems(c: { op: string; kind: string; name: string; value?: unknown }, i: number): string[] {
  if (c.op === "remove" || !isObj(c.value)) return [];
  const schemas: Record<string, z.AnyZodObject> = {
    type: typeSchema, property: propertySchema, extension: propertySchema, link: linkSchema, constraint: constraintSchema, guidance: guidanceSchema,
    measure: measureSchema, metric: metricDefSchema, action: actionObjectSchema, groupingRule: groupingRuleSchema, segment: segmentSchema, source: sourceSchema, owner: ownerSchema,
  } as never;
  const s = schemas[c.kind];
  if (!s || (c.kind === "metric" && "reuse" in c.value)) return [];
  const r = s.partial().safeParse(c.value);
  if (r.success) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const iss of r.error.issues) {
    if (iss.code !== "invalid_type" || iss.received === "undefined") continue;
    const at = `changes[${i}].value${iss.path.map((p) => (typeof p === "number" ? `[${p}]` : `.${p}`)).join("")}`;
    if (seen.has(at)) continue;
    seen.add(at);
    const got = valueAt(c.value, iss.path);
    const shown = JSON.stringify(got)?.slice(0, 60) ?? "undefined";
    const field = String(iss.path.at(-1) ?? "");
    const example = iss.expected === "string" ? (field === "description" ? ` — one plain sentence, e.g. "description": "…"` : ` — e.g. "${field}": "…"`) : iss.expected === "array" ? ` — e.g. "${field}": [ … ]` : "";
    out.push(`${at} (${c.kind} "${c.name}"): expected ${JSON_TYPE[iss.expected] ?? iss.expected}, got ${JSON_TYPE[iss.received] ?? iss.received} ${shown}${example}`);
  }
  return out;
}

/** 「value」后面的字段名：value_title / valueTitle / value.title → title；value1 / valueString / value_ 这类拿不出字段名的返回 null */
function valueFieldOf(key: string): string | null {
  if (key === "value" || key.slice(0, 5).toLowerCase() !== "value") return null;
  let rest = key.slice(5);
  if (rest[0] === "_" || rest[0] === ".") rest = rest.slice(1);
  if (!rest || !/^[A-Za-z]/.test(rest)) return null;
  return rest[0].toLowerCase() + rest.slice(1);
}

/** 没有内容的值（null、空字符串、空对象、空数组）：模型凑出来的占位键 */
const blankValue = (x: unknown) => x === null || x === undefined || x === "" || (Array.isArray(x) && !x.length) || (isObj(x) && !Object.keys(x).length);

/**
 * 把拆开、包起来或写成字符串的 value 拼回 { … } 对象（直接改 out）：
 * - value 是 JSON 字符串：解析成对象；
 * - value_title / valueTitle / "value.title"：认得出字段名（这种变更能写的字段）的挪进 value（value 里已有的不覆盖）；
 * - valueObj / valueItem / value_ 这类唯一一个包着对象的键：没写 value 时它就是 value；
 * - 其余以 value 开头、没有内容或认不出的键（valueString1…、value_schema_ignore）去掉。
 */
function recoverValue(out: Obj, kind: string, i: number, filled: string[]): void {
  if (typeof out.value === "string" && out.value.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(out.value);
      if (isObj(parsed)) {
        out.value = parsed;
        filled.push(`changes[${i}].value was a JSON string; parsed it into an object`);
      }
    } catch {
      // 解析不了：留给形状检查退回
    }
  }
  const keys = Object.keys(out).filter((k) => k !== "value" && k.slice(0, 5).toLowerCase() === "value");
  if (!keys.length) return;
  const fields = fieldsOf(kind);
  const v: Obj = isObj(out.value) ? { ...out.value } : {};
  const moved: string[] = [];
  const dropped: string[] = [];
  const wrappers = keys.filter((k) => isObj(out[k]) && !fields.has(valueFieldOf(k) ?? "") && Object.keys(out[k] as Obj).length);
  if (!isObj(out.value) && wrappers.length === 1) {
    Object.assign(v, out[wrappers[0]] as Obj);
    moved.push(wrappers[0]);
    delete out[wrappers[0]];
  }
  for (const k of keys) {
    if (!(k in out)) continue;
    const f = valueFieldOf(k);
    if (f && fields.has(f) && !blankValue(out[k])) {
      if (v[f] === undefined) v[f] = out[k];
      moved.push(k);
    } else dropped.push(k);
    delete out[k];
  }
  if (moved.length) {
    out.value = v;
    filled.push(`changes[${i}]: ${moved.slice(0, 8).map((k) => `"${k}"`).join(", ")}${moved.length > 8 ? ` (+${moved.length - 8})` : ""} moved into value — write the definition as one object: "value": { … }`);
  }
  if (dropped.length) filled.push(`changes[${i}]: ignored ${dropped.length} empty or unknown key(s) starting with "value" (${dropped.slice(0, 4).map((k) => `"${k}"`).join(", ")}${dropped.length > 4 ? ", …" : ""})`);
}

/**
 * 指标里直接写了度量定义（measure / numerator / denominator 是 { on, agg, property, … } 对象，稳定性复测 deepseek 常见）：
 * 提出来成同一批里的度量变更（排在这个指标前面），指标里换成度量名；没写名字的按「指标名_m / _num / _den」起名。
 * 同名同内容的只提一次。返回新的 changes（不改传入的数组）。
 */
export function liftInlineMeasures(changes: unknown[]): unknown[] {
  const out: unknown[] = [];
  const lifted = new Map<string, string>();
  const ROLE = { measure: "m", numerator: "num", denominator: "den" } as const;
  for (const raw of changes) {
    if (!isObj(raw) || raw.kind !== "metric" || raw.op === "remove" || !isObj(raw.value)) {
      out.push(raw);
      continue;
    }
    const v: Obj = { ...raw.value };
    const metricName = typeof raw.name === "string" ? raw.name : String(v.name ?? "metric");
    const extra: unknown[] = [];
    let changed = false;
    for (const f of ["measure", "numerator", "denominator"] as const) {
      if (!isObj(v[f])) continue;
      changed = true;
      const inner: Obj = { ...(v[f] as Obj) };
      let name = typeof inner.name === "string" && inner.name ? inner.name : `${metricName}_${ROLE[f]}`;
      const body = JSON.stringify({ ...inner, name: undefined });
      if (lifted.has(name) && lifted.get(name) !== body) name = `${name}_${ROLE[f]}`;
      inner.name = name;
      if (inner.title === undefined) inner.title = typeof inner.property === "string" ? `${String(v.title ?? metricName)} · ${inner.property}` : String(v.title ?? metricName);
      if (!lifted.has(name)) {
        lifted.set(name, body);
        extra.push({ op: "add", kind: "measure", name, value: inner, ...(typeof raw.reason === "string" ? { reason: raw.reason } : {}) });
      }
      v[f] = name;
    }
    out.push(...extra, changed ? { ...raw, value: v } : raw);
  }
  return out;
}

/**
 * 一条扩展（kind: extension）里写了一组属性（value: { properties: [...] }，稳定性复测 ds O1）：拆成每个属性一条扩展变更，
 * name 用属性名。返回新的 changes（不改传入的数组）；没有这种写法时原样。
 */
export function splitExtensionBatches(changes: unknown[]): unknown[] {
  return changes.flatMap((raw) => {
    if (!isObj(raw) || raw.kind !== "extension" || raw.op === "remove" || !isObj(raw.value) || !Array.isArray(raw.value.properties)) return [raw];
    const props = (raw.value.properties as unknown[]).filter(isObj);
    if (!props.length) return [raw];
    const { properties: _p, ...rest } = raw.value;
    void rest;
    return props.map((p) => ({ ...raw, name: typeof p.name === "string" && p.name ? p.name : raw.name, value: p }));
  });
}

/**
 * 一条引用（kind: uses）里写了一组类型（value: ["order", "shop"]，fix/build-from-pack 复测 ds D2：name 写成了一个不存在的名字）：
 * 拆成每个类型一条引用，name 就是类型名。没有这种写法时原样（不改传入的数组）。
 */
export function splitUsesLists(changes: unknown[]): unknown[] {
  return changes.flatMap((raw) => {
    if (!isObj(raw) || raw.kind !== "uses" || !Array.isArray(raw.value)) return [raw];
    const names = [...new Set((raw.value as unknown[]).filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()))];
    if (!names.length) return [raw];
    return names.map((n) => ({ ...raw, name: n, value: n }));
  });
}

/** 表达式里的 and / or / not、单个 =、<> 换成本体表达式的写法（引号里的字不动） */
export function normalizeLogic(expr: string): string {
  const parts = expr.split(/('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/);
  return parts
    .map((seg, k) =>
      k % 2
        ? seg
        : seg
            .replace(/\band\b/gi, "&&")
            .replace(/\bor\b/gi, "||")
            .replace(/(^|[(&|]\s*)not\s+(?=[A-Za-z_(!])/gi, "$1!")
            .replace(/(^|[^&])&(?!&)/g, "$1&&")
            .replace(/(^|[^|])\|(?!\|)/g, "$1||")
            .replace(/<>/g, "!=")
            .replace(/(^|[^=!<>])=(?!=)/g, "$1=="),
    )
    .join("");
}

/** 属性类型的常见别名（只收没有歧义的） */
const PROP_TYPE_ALIAS: Record<string, string> = { string: "text", str: "text", varchar: "text", char: "text", int: "number", integer: "number", float: "number", double: "number", decimal: "number", numeric: "number", bool: "boolean", timestamp: "datetime", date_time: "datetime", enum: "single_select", select: "single_select", money: "currency", amount: "currency", percent: "percentage" };

/** 属性的整理：选项写成字符串 → { value, label }；类型写成 string / int 这类别名 → 标准类型 */
function tidyProperty(p: unknown, where: string, filled: string[]): unknown {
  if (!isObj(p)) return p;
  const out = { ...p };
  if (Array.isArray(out.options) && out.options.some((o) => typeof o === "string" || typeof o === "number")) {
    out.options = out.options.map((o) => (typeof o === "string" || typeof o === "number" ? { value: String(o), label: String(o) } : o));
    filled.push(`${where}的选项写成了文字，已改成 { value, label }`);
  }
  if (typeof out.type === "string" && PROP_TYPE_ALIAS[out.type.toLowerCase()]) {
    const t = PROP_TYPE_ALIAS[out.type.toLowerCase()];
    filled.push(`${where}的类型「${out.type}」按「${t}」处理`);
    out.type = t;
  }
  return out;
}

/** 指标 / 度量里不认识、但不影响数字的字段：直接去掉并告知；影响数字的（乘数、筛选、期间、汇总方式）仍退回（真实模型走查 10 严重 1） */
const METRIC_SEMANTIC = /^(scale|factor|multiply|times|per|unit_scale|scale_factor|coefficient|filter|where|condition|exclude|period|window|agg|aggregation|denominator_filter|numerator_filter)$/i;
const MEASURE_SEMANTIC = /^(scale|factor|multiply|multiplier|times|per|unit_scale|scale_factor|coefficient|condition|exclude|period|window)$/i;

/** 同一批 + 草稿 + 公共本体里的度量名、类型名（「collaboration.collab_cost」这种写法拆名字用） */
function knownNames(ctx: CompleteContext): { measures: Set<string>; types: Set<string> } {
  const batch = ctx.batch ?? [];
  const measures = new Set([...(ctx.draft.measures ?? []).map((m) => m.name), ...(ctx.core?.measures ?? []).map((m) => m.name), ...batch.filter((c) => c.kind === "measure" && c.op !== "remove").map((c) => c.name)]);
  const types = new Set([...(ctx.draft.types ?? []).map((t) => t.name), ...(ctx.core?.types ?? []).map((t) => t.name), ...batch.filter((c) => c.kind === "type" && c.op !== "remove").map((c) => c.name)]);
  return { measures, types };
}

/** 「link.对方类型名」→「link.关系名」：只在两边之间恰好一条关系、写的名字又不是关系名时换（引号里的不动） */
function linkByPeerType(expr: string, on: string, ctx: CompleteContext): string {
  const short = (n: string) => parseName(n).local;
  const links = [...(ctx.draft.links ?? []), ...(ctx.core?.links ?? []), ...(ctx.batch ?? []).filter((x) => x.kind === "link" && x.op !== "remove" && isObj(x.value)).map((x) => ({ name: x.name, ...(x.value as Obj) }) as unknown as { name: string; from: string; to: string })];
  const isLink = (n: string) => links.some((l) => l.name === n || short(l.name) === short(n));
  const parts = expr.split(/('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/);
  return parts
    .map((seg, k) =>
      k % 2
        ? seg
        : seg.replace(/\blink\.([A-Za-z_][\w.]*)/g, (m, name: string) => {
            if (isLink(name)) return m;
            const hits = links.filter((l) => [l.from, l.to].some((x) => short(x) === short(on)) && [l.from, l.to].some((x) => short(x) === short(name)) && short(l.from) !== short(l.to));
            return hits.length === 1 ? `link.${hits[0].name}` : m;
          }),
    )
    .join("");
}

/** 草稿里同名的已有条目（update 时没写的必填字段按它补） */
function existingEntry(ctx: CompleteContext, c: ChangeOp): Obj | undefined {
  const list: Record<string, keyof OntologyDef> = { type: "types", link: "links", constraint: "constraints", guidance: "guidance", measure: "measures", metric: "metrics", segment: "segments", action: "actions", groupingRule: "groupingRules" };
  const k = list[c.kind];
  if (!k) return undefined;
  const hit = ((ctx.draft[k] as unknown[]) ?? []).find((x) => isObj(x) && x.name === c.name);
  return isObj(hit) ? hit : undefined;
}
/** 各种类 update 时按已有条目补的必填字段 */
const REQUIRED_ON_UPDATE: Record<string, string[]> = {
  type: ["title", "kind", "origin", "primaryKey", "titleProperty", "storage", "properties"],
  link: ["from", "to", "title", "inverseTitle", "cardinality", "basis"],
  constraint: ["on", "check", "severity", "message"],
  guidance: ["text"],
  measure: ["on", "agg", "title"],
  metric: ["title", "description", "type", "dimensions", "grains", "timezone", "perspective", "format"],
  segment: ["title", "on", "where"],
};

/** 能确定的先补上（不改传入的对象）。返回补好的变更与补了什么（给模型的话） */
export function completeChange(c: ChangeOp, ctx: CompleteContext): { change: ChangeOp; filled: string[] } {
  // 从表格长出的类型只交了 { op, kind, name }（fix/save-ontology-robust：ML-upbuild 真实写法，以前 value 是 undefined、草稿里多出一个空类型，预览崩在 'retired'）：
  // 按 propose_type_from_data 记下的提议补全
  // 名字写成了短名（「bestellung」，提议是场景前缀的「filialbestellungen.bestellung」，WP11 ML-upbuild 真实写法）：短名只对上一个提议时按提议的名字
  const filled: string[] = [];
  if (c.kind === "type" && c.op === "add" && ctx.proposed && !ctx.proposed[c.name]) {
    const local = parseName(c.name).local;
    const hits = Object.keys(ctx.proposed).filter((k) => parseName(k).local === local);
    if (hits.length === 1 && !(ctx.draft.types ?? []).some((t) => t?.name === c.name)) {
      filled.push(`type "${c.name}" saved as "${hits[0]}" (the name propose_type_from_data gave; refer to it by that name)`);
      c = { ...c, name: hits[0] };
    }
  }
  const fromProposal = c.kind === "type" && c.op === "add" && (c.value === undefined || c.value === null) && !!ctx.proposed?.[c.name];
  if (c.op === "remove" || (!isObj(c.value) && !fromProposal)) return { change: c, filled };
  const v: Obj = fromProposal ? {} : structuredClone(c.value as Obj);
  const label = KIND_LABEL[c.kind] ?? c.kind;
  // value 里没写 name：就是这条变更的 name（AI 指令最常见；数据源用 id）
  if (NAMED_KINDS.has(c.kind) && (v.name === undefined || v.name === "") && c.name) v.name = c.name;
  if (c.kind === "source" && v.id === undefined && c.name) v.id = c.name;
  // update 只写了要改的字段：没写的必填字段按草稿里的已有条目补（「没写 = 不改」）
  if (c.op === "update" && REQUIRED_ON_UPDATE[c.kind]) {
    const old = existingEntry(ctx, c);
    // 指标按类型必填的（simple 的 measure、ratio 的分子分母、derived 的 expr、金额的币种）同样算必填
    const byType = c.kind === "metric" && old ? ({ simple: ["measure"], ratio: ["numerator", "denominator"], derived: ["expr"] }[String(v.type ?? old.type)] ?? []).concat((v.format ?? old.format) === "currency" ? ["currency"] : []) : [];
    const kept = old ? [...REQUIRED_ON_UPDATE[c.kind], ...byType].filter((k) => v[k] === undefined && old[k] !== undefined) : [];
    for (const k of kept) v[k] = structuredClone(old![k]);
    if (kept.length) filled.push(`${label}「${c.name}」没写的 ${kept.join("、")} 保持原样`);
  }
  // 属性：选项写成文字、类型写成别名
  if (c.kind === "type" || c.kind === "extension") {
    if (Array.isArray(v.properties)) v.properties = (v.properties as unknown[]).map((p, k) => tidyProperty(p, `${label}「${c.name}」的属性「${isObj(p) ? String(p.name ?? k + 1) : k + 1}」`, filled));
  }
  if (c.kind === "property") Object.assign(v, tidyProperty(v, `属性「${c.type ? `${c.type}.` : ""}${c.name}」`, filled));
  // 团队维护的类型：kind / origin / storage 能定的补上（有数据源 = 来自集成；有时间属性 = 事件；都存 live）
  if (c.kind === "type" && c.op === "add") {
    if (v.origin === undefined) {
      v.origin = Array.isArray(v.sources) && v.sources.length ? "source" : "native";
      filled.push(`类型「${c.name}」的 origin（${v.origin === "source" ? "有数据源，来自集成" : "团队维护"}）`);
    }
    if (v.kind === undefined) {
      v.kind = typeof v.timeProperty === "string" && v.timeProperty ? "event" : "entity";
      filled.push(`类型「${c.name}」的 kind（${v.kind === "event" ? "有时间属性，按发生过的事" : "长期存在的东西"}）`);
    }
    if (v.storage === undefined) {
      v.storage = "live";
      filled.push(`类型「${c.name}」的 storage（live）`);
    }
    // 显示名没写：用主键里的文字属性（没有就用第一个主键属性）——主键一定能区分每一条，拿来显示不会错
    if (v.titleProperty === undefined && Array.isArray(v.primaryKey) && v.primaryKey.length && Array.isArray(v.properties)) {
      const props = (v.properties as unknown[]).filter(isObj);
      const keyProps = (v.primaryKey as unknown[]).map((k) => props.find((p) => p.name === k)).filter((p): p is Obj => !!p);
      const pick = keyProps.find((p) => ["text", "long_text", "email", "phone", "identifier"].includes(String(p.type))) ?? keyProps[0];
      if (pick) {
        v.titleProperty = pick.name;
        filled.push(`类型「${c.name}」的 titleProperty（主键里的「${String(pick.name)}」）`);
      }
    }
  }
  // AI 指令的正文写在了 description / content / instruction 里：就是 text
  if (c.kind === "guidance" && (v.text === undefined || v.text === "")) {
    const from = ["description", "content", "instruction", "instructions", "note", "body"].find((k) => typeof v[k] === "string" && (v[k] as string).trim());
    if (from) {
      v.text = v[from];
      if (from !== "description") delete v[from];
      filled.push(`AI 指令「${c.name}」的正文（按 ${from} 处理）`);
    }
  }
  // 指标、度量里引用度量写成「类型.度量」（collaboration.collab_cost）：类型名对得上、度量名也对得上时拆掉类型
  if (c.kind === "metric" || c.kind === "measure") {
    const known = knownNames(ctx);
    for (const k of c.kind === "metric" ? ["measure", "numerator", "denominator"] : []) {
      const r = v[k];
      if (typeof r !== "string" || !r.includes(".") || known.measures.has(r)) continue;
      const [t, m] = [r.slice(0, r.indexOf(".")), r.slice(r.indexOf(".") + 1)];
      if (known.types.has(t) && known.measures.has(m)) {
        v[k] = m;
        filled.push(`指标「${c.name}」的 ${k}「${r}」只写度量名「${m}」`);
      }
    }
  }
  // 指标、度量里不认识的字段：同义的换成标准字段，不影响数字的去掉并告知；影响数字的留给形状检查退回
  if ((c.kind === "metric" && !("reuse" in v)) || c.kind === "measure") {
    const known = new Set(Object.keys(c.kind === "metric" ? metricDefSchema.shape : measureSchema.shape));
    const alias: Record<string, string> = c.kind === "metric" ? { formula: "expr", expression: "expr", label: "title", display_name: "title", displayName: "title", summary: "description", desc: "description", note: "description", notes: "description", variantReason: "reason", variant_reason: "reason", overrideReason: "reason", variant_label: "variantLabel", variant_of: "variantOf" } : { where: "filter", condition_expr: "filter", label: "title", display_name: "title", summary: "description", desc: "description", note: "description", aggregation: "agg", aggregate: "agg", field: "property", column: "property" };
    const semantic = c.kind === "metric" ? METRIC_SEMANTIC : MEASURE_SEMANTIC;
    const dropped: string[] = [];
    for (const k of Object.keys(v)) {
      if (known.has(k)) continue;
      const to = alias[k];
      if (to && v[to] === undefined) {
        v[to] = v[k];
        delete v[k];
        filled.push(`${label}「${c.name}」的「${k}」按 ${to} 处理`);
        continue;
      }
      if (semantic.test(k)) continue;
      delete v[k];
      dropped.push(k);
    }
    if (dropped.length) filled.push(`${label}「${c.name}」里不认识的「${dropped.join("」「")}」已去掉（不影响怎么算；要表达的意思写进 description）`);
  }
  // 表达式里 link. 后面写成了对方类型名（exists(link.influencer)）：这个类型和对方之间只有一条关系时换成关系名
  for (const k of c.kind === "constraint" ? ["check"] : c.kind === "measure" ? ["filter"] : c.kind === "segment" ? ["where"] : []) {
    if (typeof v[k] !== "string" || typeof v.on !== "string" || !/link\./.test(v[k] as string)) continue;
    const fixed = linkByPeerType(v[k] as string, v.on, ctx);
    if (fixed !== v[k]) {
      filled.push(`${label}「${c.name}」的 ${k}「${v[k]}」写成「${fixed}」（link. 后面写关系名）`);
      v[k] = fixed;
    }
  }
  // 表达式里的 and / or、单个 =：换成 && / ||、==
  for (const k of c.kind === "constraint" ? ["check"] : c.kind === "measure" ? ["filter"] : c.kind === "segment" ? ["where"] : c.kind === "metric" ? ["expr"] : c.kind === "link" ? ["rule"] : []) {
    if (typeof v[k] !== "string") continue;
    const fixed = normalizeLogic(v[k] as string);
    if (fixed !== v[k]) {
      filled.push(`${label}「${c.name}」的 ${k}「${v[k]}」写成「${fixed}」`);
      v[k] = fixed;
    }
  }
  // 另立口径 / 覆盖公共口径的指标要在定义里写原因：原因写在了变更外层（reason）就搬进来；口径名没写、标题带括号时用括号里的（「客单价（店铺订单口径）」）
  if (c.kind === "metric" && !("reuse" in v) && (v.variantOf || v.overrides)) {
    if ((typeof v.reason !== "string" || !v.reason.trim()) && typeof c.reason === "string" && c.reason.trim()) {
      v.reason = c.reason;
      filled.push(`指标「${c.name}」的 reason（用这条变更的原因）`);
    }
    const paren = typeof v.title === "string" ? /[（(]([^（）()]{1,20})[）)]\s*$/.exec(v.title)?.[1] : undefined;
    if (v.variantOf && (typeof v.variantLabel !== "string" || !v.variantLabel.trim()) && paren) {
      v.variantLabel = paren;
      filled.push(`指标「${c.name}」的口径名 variantLabel（标题括号里的「${paren}」）`);
    } else if (v.variantOf && (typeof v.variantLabel !== "string" || !v.variantLabel.trim()) && typeof v.title === "string" && v.title.trim()) {
      // 标题没有括号：口径名就用标题（fix/build-from-pack：退回里「要写口径标签」的都已经有标题，确认卡上能改）
      v.variantLabel = v.title.trim();
      filled.push(`指标「${c.name}」的口径名 variantLabel（用标题「${v.variantLabel}」）`);
    }
  }
  // 指标的 type 按写了哪些字段定：measure → simple，numerator + denominator → ratio，expr → derived
  if (c.kind === "metric" && !("reuse" in v) && v.type === undefined) {
    const t = typeof v.expr === "string" && v.expr ? "derived" : v.numerator !== undefined && v.denominator !== undefined ? "ratio" : v.measure !== undefined ? "simple" : undefined;
    if (t) {
      v.type = t;
      filled.push(`指标「${c.name}」的 type（${t}）`);
    }
  }
  if (c.kind === "type" && c.op === "add") {
    const prop = ctx.proposed?.[c.name] as unknown as Obj | undefined;
    if (prop) {
      // 说明、同义词也按提议补（fix/save-ontology-robust：以前只补结构字段，说明没补——ML-upbuild 的退回六成是「类型还没有业务说明」，
      // 模型重交同样的 changes，循环到轮数用完）。提议里的说明是 propose_type_from_data 写的（来自哪份文件、几行、按哪一列算时间），模型写了的不覆盖
      for (const k of ["kind", "origin", "primaryKey", "titleProperty", "timeProperty", "storage", "sources", "properties", "title", "description", "synonyms"])
        if ((v[k] === undefined || (k === "description" && typeof v[k] === "string" && !v[k].trim())) && prop[k] !== undefined) {
          v[k] = structuredClone(prop[k]);
          filled.push(`类型「${c.name}」的 ${k}（按 propose_type_from_data 给的补上）`);
        }
      // 属性：模型改写时丢了 type / pii 等，按提议里同名的属性补
      if (Array.isArray(v.properties) && Array.isArray(prop.properties)) {
        v.properties = (v.properties as unknown[]).map((p) => {
          if (!isObj(p)) return p;
          const q = (prop.properties as Obj[]).find((x) => isObj(x) && x.name === p.name);
          if (!q) return p;
          const out = { ...p };
          for (const k of ["type", "title", "pii", "options", "currency", "description"]) if ((out[k] === undefined || (k === "description" && typeof out[k] === "string" && !out[k].trim())) && q[k] !== undefined) out[k] = structuredClone(q[k]);
          return out;
        });
      }
    }
  }
  // 数据源里两个标量的常见抄错（复测 P1-1）：按天分段写成 "31"、数据包版本写成 1——类型确定，直接改成 schema 要的
  const fixSource = (src: unknown) => {
    if (!isObj(src)) return src;
    const out = { ...src };
    if (typeof out.rangeChunkDays === "string" && /^\d+$/.test(out.rangeChunkDays.trim())) out.rangeChunkDays = Number(out.rangeChunkDays.trim());
    if (isObj(out.pack) && typeof out.pack.version === "number") out.pack = { ...out.pack, version: String(out.pack.version) };
    return out;
  };
  if (c.kind === "type" && Array.isArray(v.sources)) v.sources = (v.sources as unknown[]).map(fixSource);
  if ((c.kind as string) === "source") Object.assign(v, fixSource(v));
  if (c.kind === "metric" && !("reuse" in v)) {
    if (v.timezone === undefined && ctx.timezone) {
      v.timezone = ctx.timezone;
      filled.push(`指标「${c.name}」的时区（本体设置的 ${ctx.timezone}）`);
    }
    if (v.format === "currency" && v.currency === undefined && ctx.currency) {
      v.currency = ctx.currency;
      filled.push(`指标「${c.name}」的币种（本体设置的 ${ctx.currency}）`);
    }
    if (v.grains === undefined) v.grains = ["day", "week", "month"];
    // 口径、显示格式能确定的也补上，不拿来问用户（走查 9：修旧会话问了「时间粒度」「显示格式」这类技术题）
    if (v.perspective === undefined) v.perspective = "ours";
    // 同一批新加的度量、类型也算（指标和它的度量常在同一批里）
    const withBatch = ctx.batch?.length ? { ...ctx.draft, measures: [...(ctx.draft.measures ?? []), ...(ctx.core?.measures ?? []), ...ctx.batch.filter((x) => x.kind === "measure" && x.op !== "remove" && isObj(x.value)).map((x) => ({ name: x.name, ...(x.value as Obj) }) as never)], types: [...(ctx.draft.types ?? []), ...(ctx.core?.types ?? []), ...ctx.batch.filter((x) => x.kind === "type" && x.op !== "remove" && isObj(x.value)).map((x) => ({ name: x.name, ...(x.value as Obj) }) as never)] } : ctx.draft;
    const format = v.format === undefined ? inferFormat(v, withBatch as OntologyDef) : undefined;
    if (format) {
      v.format = format;
      filled.push(`指标「${c.name}」的显示格式（按单位推断为 ${format}）`);
      if (format === "currency" && v.currency === undefined && ctx.currency) v.currency = ctx.currency;
    }
  }
  if (c.kind === "measure" && typeof v.property === "string" && v.property.includes(".") && v.on === undefined) {
    const [on, property] = [v.property.slice(0, v.property.indexOf(".")), v.property.slice(v.property.indexOf(".") + 1)];
    const t = ctx.draft.types?.find((x) => x.name === on);
    if (t && (t.properties ?? []).some((p) => p.name === property)) {
      v.on = on;
      v.property = property;
      filled.push(`度量「${c.name}」的 on（「${on}.${property}」拆成 on: "${on}"、property: "${property}"）`);
    }
  }
  return { change: { ...c, value: v }, filled };
}

// ── 按单个对象拆的维度（服务端兜底） ──

/**
 * 指标的度量所在类型，有多对一关系指向实体类型（合作 → 达人），而维度里没有这个实体本身：返回要补上的实体（只加类型，不展开属性）。
 * 这样「哪个达人最贵」才答得了（真实模型走查 8：指标只有 influencer.platform 一个维度）。
 */
export function entityDimensions(def: OntologyDef, scope: NameScope, metric: MetricDef): { name: string; title: string }[] {
  if (!metric || metric.type === "derived") return [];
  const dims = new Set(metric.dimensions ?? []);
  const measure = (def.measures ?? []).find((m) => m.name === (metric.measure ?? metric.numerator));
  if (!measure) return [];
  const base = findType(def, scope, measure.on);
  if (!base) return [];
  const out: { name: string; title: string }[] = [];
  for (const l of [...(def.links ?? []), ...(scope.layer === "scenario" ? (scope.core?.links ?? []) : [])]) {
    const other = l.from === base.name && l.cardinality === "many_to_one" ? l.to : l.to === base.name && l.cardinality === "one_to_many" ? l.from : null;
    if (!other || other === base.name) continue;
    const t = findType(def, scope, other) ?? scope.core?.types.find((x) => x.name === other);
    if (!t || t.kind !== "entity" || dims.has(t.name) || dims.has(parseName(t.name).local) || out.some((x) => x.name === t.name)) continue;
    out.push({ name: t.name, title: t.title || t.name });
  }
  // 服务端自动补上的东西，绝不能被自己的校验退回（真实模型走查 10 阻断 1）：校验不认的不补
  return out.filter((d) => dimensionAccepted(def, scope, metric, d.name));
}

/** 这个维度写进指标后，结构校验认不认（和发布检查同一套 validateDef） */
export function dimensionAccepted(def: OntologyDef, scope: NameScope, metric: MetricDef, dim: string): boolean {
  const probe: MetricDef = { ...metric, dimensions: [dim] };
  const own = (def.metrics ?? []).some((m) => !isMetricReuse(m) && m.name === metric.name);
  const metrics = own ? def.metrics.map((m) => (!isMetricReuse(m) && m.name === metric.name ? probe : m)) : [...(def.metrics ?? []), probe];
  try {
    const probeDef = { ...def, metrics };
    return ![...validateDef(probeDef, { layer: scope.layer, slug: scope.slug, core: scope.core ?? null }), ...scopedLint(probeDef, scope.layer)].some((i) => (i.code === "unknown_dimension" || i.code === "lint_unknown_dimension") && i.path === `metrics.${metric.name}.dimensions`);
  } catch {
    return false;
  }
}

// ── 形状 ──

/** shape：字段表（认不支持的键）；schema：完整校验（动作带集成绑定的跨字段检查，是 ZodEffects） */
type Entity = { list: keyof OntologyDef; label: string; schema: z.ZodTypeAny; shape: z.ZodRawShape };
const ENTITIES: Entity[] = [
  { list: "types", label: "类型", schema: typeSchema, shape: typeSchema.shape },
  { list: "links", label: "关系", schema: linkSchema, shape: linkSchema.shape },
  { list: "constraints", label: "验证规则", schema: constraintSchema, shape: constraintSchema.shape },
  { list: "guidance", label: "AI 指令", schema: guidanceSchema, shape: guidanceSchema.shape },
  { list: "measures", label: "度量", schema: measureSchema, shape: measureSchema.shape },
  { list: "metrics", label: "指标", schema: metricDefSchema, shape: metricDefSchema.shape },
  { list: "actions", label: "动作", schema: actionSchema, shape: actionObjectSchema.shape },
  { list: "groupingRules", label: "分组规则", schema: groupingRuleSchema, shape: groupingRuleSchema.shape },
  { list: "segments", label: "分群", schema: segmentSchema, shape: segmentSchema.shape },
];

/** 每个字段怎么写（给模型的改法） */
const HINT: Record<string, string> = {
  "types.kind": "\"entity\"（长期存在的东西，例如达人）或 \"event\"（发生过的事，例如一次合作，要再写 timeProperty）",
  "types.origin": "\"native\"（团队维护 / 上传导入）或 \"source\"（来自集成，实时查询）",
  "types.primaryKey": "用哪几个属性区分每一条，例如 [\"nickname\"]；propose_type_from_data 给的 changes 原样传就有",
  "types.titleProperty": "显示名用哪个属性，例如 \"nickname\"；propose_type_from_data 给的 changes 原样传就有",
  "types.storage": "\"live\"（实时）；团队维护的类型也写 \"live\"",
  "types.properties": "属性数组，每个 { name, title, type, description }",
  "types.title": "给人看的名字，例如「达人」",
  "links.from": "从哪个类型连出：类型名，例如 \"collaboration\"",
  "links.to": "连到哪个类型：类型名，例如 \"influencer\"",
  "links.title": "关系的名字（从 from 看），例如「合作的达人」",
  "links.inverseTitle": "反过来看的名字，例如「达人的合作」",
  "links.cardinality": "\"many_to_one\" / \"one_to_many\" / \"one_to_one\" / \"many_to_many\"",
  "links.basis": "\"foreign_key\"（再写 foreignKey: { from: [...], to: [...] }）、\"id_rule\" 或 \"manual\"",
  "constraints.on": "作用于哪个类型：类型名（不是标题），例如 \"collaboration\"",
  "constraints.check": "写入时必须成立的条件（表达式），例如 \"cost >= 0\"",
  "constraints.severity": "\"error\"（不成立就拒绝写入）或 \"warn\"（只提醒）",
  "constraints.message": "不成立时给人看的一句话，例如「费用不能是负数」",
  "measures.on": "作用于哪个类型：类型名（不是标题），例如 \"collaboration\"",
  "measures.agg": "怎么汇总：\"sum\" / \"count\" / \"count_distinct\" / \"avg\" / \"min\" / \"max\"",
  "measures.title": "给人看的名字，例如「合作费用」",
  "measures.property": "汇总哪个属性：只写属性名（例如 \"cost\"），类型写在 on",
  "metrics.title": "给人看的名字，例如「单次互动成本」",
  "metrics.description": "一句营销人员看得懂的话：怎么算、回答什么问题",
  "metrics.type": "\"simple\"（measure 一个度量）/ \"ratio\"（numerator ÷ denominator）/ \"derived\"（expr 组合别的指标）",
  "metrics.dimensions": "能按什么拆：数组，元素是本类型的属性名，或「关系那头的类型」「关系那头的类型.属性」，例如 [\"influencer\", \"influencer.platform\"]；不拆写 []",
  "metrics.grains": "[\"day\", \"week\", \"month\"]",
  "metrics.timezone": "时区，用本体设置的时区，例如 \"Asia/Shanghai\"",
  "metrics.perspective": "\"ours\"（按我们自己的数据算）或 \"platform\"（平台自报的口径）",
  "metrics.format": "\"number\" / \"currency\"（再写 currency）/ \"percent\" / \"ratio\"",
  "metrics.multiplier": "比例指标的结果再乘的数，正数，例如每千次阅读成本写 1000",
  "groupingRules.link": "用哪条手动关联：关系名",
  "groupingRules.target": "{ type: 归到哪个类型, key: 那条对象的主键值 }",
  "groupingRules.match": "{ property: 按哪个属性匹配, prefix / regex / where 之一 }",
  "segments.title": "给人看的名字，例如「高潜活动」",
  "segments.on": "分的是哪个类型：类型名（不是标题），例如 \"campaign\"",
  "segments.where": "条件表达式，例如 \"metric('platform_roas') > 3 && metric('spend') > 10000\"（metric 不写期间时按 window）",
  "segments.window": `分群看的时间段：期间预设 ${PERIOD_PRESETS.map((p) => `"${p}"`).join(" / ")}（metric() 不写期间时用它；不写默认最近 7 天，别的天数写进条件：metric('spend', 'last_3_days')），或 "cumulative"（全部时间累计：条件只有沿关系的 sum / count 时必须写它）`,
  "segments.description": "一句营销人员看得懂的话（300 字以内）",
  "actions.kind": "\"internal\"",
  "actions.op": "\"create\" / \"update\" / \"delete\" / \"link\" / \"unlink\"",
  "actions.parameters": "参数的 JSON Schema：{ \"type\": \"object\", \"properties\": { … } }",
};

/** 乘数类的字段名（模型常写的） */
const SCALE_LIKE = /^(scale|factor|multiply|multiplier|times|per|unit_scale|scale_factor|coefficient)$/i;
/** 指标 / 度量里不认识的字段：列出能写的字段；像乘数的给 multiplier 的写法 */
function unknownFieldFix(list: "metrics" | "measures", extra: string[], known: Set<string>): string {
  const allowed = [...known].filter((k) => !["version", "availability", "attribution"].includes(k)).join("、");
  const scale = extra.some((k) => SCALE_LIKE.test(k) && k !== "multiplier") || (list === "measures" && extra.includes("multiplier"));
  return (
    (scale
      ? "要把结果乘一个数（例如每千次阅读成本 = 成本 ÷ 阅读 × 1000），写在比例指标上：{ type: \"ratio\", numerator: 成本度量, denominator: 阅读度量, multiplier: 1000 }；度量本身不能乘。"
      : "") + `去掉「${extra.join("」「")}」；${list === "metrics" ? "指标" : "度量"}能写的字段：${allowed}`
  );
}

/** 验证规则只支持「写入时必须成立的条件」：拿它来排除数据的写法（type / condition / target / exclude…）直接拒绝 */
const CONSTRAINT_FIX =
  "验证规则只支持写入时必须成立的检查：{ name, title: 给人看的短名字（例如「费用不能是负数」）, on: 类型名, check: 表达式（例如 \"cost >= 0\"）, severity: \"error\" | \"warn\", message, description }。" +
  "要在指标里排除测试单、内部账号这类数据，不用验证规则：给度量写 filter（例如 \"filter\": \"!(influencer_name in ['路人甲', '小白测试号'])\"），而且排除哪些要先用选择题问用户";

/** 验证规则的检查没有引用任何属性（去掉字符串之后只剩字面量和运算符）：结果永远一样 */
export function constantCheck(check: string): boolean {
  const bare = check.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, " ");
  const ids = bare.match(/[A-Za-z_\u0080-\uffff][A-Za-z0-9_.\u0080-\uffff]*/g) ?? [];
  return !ids.some((x) => !/^(true|false|null|undefined|and|or|not|in)$/i.test(x));
}
const CONSTANT_CHECK_FIX =
  "验证规则要写一个会检查数据的条件，引用这个类型的属性，例如 \"cost >= 0\"、\"!(display_name in ['路人甲'])\"。只是想说明一件事（例如「对不上的会归到未关联」），写进关系或类型的说明，不要建验证规则；要在指标里排除某些行，给度量写 filter";

const nameOf = (v: unknown, i: number) => (isObj(v) && typeof v.name === "string" && v.name ? v.name : isObj(v) && typeof v.reuse === "string" ? v.reuse : `第 ${i + 1} 个`);

/** 动到的条目（这批之后和之前不一样的），按 schema 查形状：缺字段、类型不对、不支持的键 */
export function shapeProblems(before: OntologyDef, after: OntologyDef): StructureProblem[] {
  const out: StructureProblem[] = [];
  for (const e of ENTITIES) {
    const prev = new Map(((before[e.list] as unknown[]) ?? []).map((x, i) => [nameOf(x, i), JSON.stringify(x)]));
    for (const [i, v] of (((after[e.list] as unknown[]) ?? []) as unknown[]).entries()) {
      const name = nameOf(v, i);
      if (prev.get(name) === JSON.stringify(v)) continue;
      const what = `${e.label}「${name}」`;
      if (!isObj(v)) {
        out.push({ what, problem: "要是一个对象", fix: `写成 { name, … } 的完整定义` });
        continue;
      }
      if (e.list === "metrics" && "reuse" in v) {
        if (!metricReuseSchema.safeParse(v).success) out.push({ what, problem: "复用公共指标要写成 { reuse: 公共指标名 }", fix: "只写 reuse" });
        continue;
      }
      const known = new Set(Object.keys(e.shape));
      const extra = Object.keys(v).filter((k) => !known.has(k));
      if (e.list === "constraints" && extra.length) {
        out.push({ what, problem: `不支持「${extra.join("」「")}」`, fix: CONSTRAINT_FIX });
        continue;
      }
      // 指标、度量里不认识的字段一律退回，不悄悄丢掉（真实模型走查 10 严重 1：scale: 1000 被丢掉，每千次成本差 1000 倍）
      if ((e.list === "metrics" || e.list === "measures") && extra.length) {
        out.push({ what, problem: `不支持「${extra.join("」「")}」（不认识的字段不会生效）`, fix: unknownFieldFix(e.list, extra, known) });
        continue;
      }
      // 恒真 / 恒假的检查（「true」「1 == 1」）什么也不检查（真实模型走查 9：check: "true" 也通过了校验）
      if (e.list === "constraints" && typeof v.check === "string" && constantCheck(v.check)) {
        out.push({ what, problem: `check「${v.check}」不检查任何数据（结果永远一样）`, fix: CONSTANT_CHECK_FIX });
        continue;
      }
      if (e.list === "measures" && typeof v.property === "string" && v.property.includes(".")) {
        const [on, prop] = [v.property.slice(0, v.property.indexOf(".")), v.property.slice(v.property.indexOf(".") + 1)];
        out.push({ what, problem: `property 写成了「${v.property}」`, fix: `property 只写属性名，类型写在 on：\"on\": \"${on}\", \"property\": \"${prop}\"` });
        continue;
      }
      const r = e.schema.safeParse(v);
      const paths = new Set<string>();
      if (!r.success)
        for (const iss of r.error.issues) {
          const field = String(iss.path[0] ?? "");
          // 按完整路径去重、逐条报（复测 P1-1：只报顶层字段「sources 写法不对」，模型猜错了是哪一项，5 次来回改 rangeChunkDays）
          const at = issuePath(iss.path);
          if (!field || paths.has(at)) continue;
          paths.add(at);
          const missing = v[field] === undefined;
          const hint = HINT[`${String(e.list)}.${field}`];
          if (missing) {
            out.push({ what, problem: `缺 ${field}${hint ? `（${hint.split("：")[0].split("，")[0]}）` : ""}`, fix: hint ? `${field}：${hint}` : `按 ${field} 的格式写（${iss.message}）` });
            continue;
          }
          const detail = issueDetail(iss, valueAt(v, iss.path));
          out.push({ what, problem: at === field ? `的 ${field} 写法不对` : `的 ${at} 写法不对`, fix: hint && at === field ? `${field}：${hint}` : `${at} ${detail}；同一条里的其他字段不用改` });
        }
    }
  }
  return out;
}

/** 这批动到的场景扩展（extends 里给公共类型加的列）：按属性的形状查（缺名字、标题、类型） */
export function extensionShapeProblems(before: OntologyDef, after: OntologyDef): StructureProblem[] {
  const out: StructureProblem[] = [];
  for (const [type, ext] of Object.entries(after.extends ?? {})) {
    const prev = new Map((before.extends?.[type]?.properties ?? []).map((p, i) => [nameOf(p, i), JSON.stringify(p)]));
    for (const [i, p] of (ext?.properties ?? []).entries()) {
      const name = nameOf(p, i);
      if (prev.get(name) === JSON.stringify(p)) continue;
      const r = propertySchema.safeParse(p);
      if (r.success) continue;
      const fields = [...new Set(r.error.issues.map((x) => String(x.path[0] ?? "")))].filter(Boolean);
      out.push({ what: `扩展「${type}.${name}」`, problem: `缺 ${fields.join("、")} 或写法不对`, fix: "扩展一条变更只写一个属性：{ op: \"add\", kind: \"extension\", type: 公共类型名, name: 属性名, value: { name: 属性名, title, type, description } }" });
    }
  }
  return out;
}

/** zod 的出错路径写成 sources[0].pack.version */
function issuePath(path: readonly (string | number)[]): string {
  return path.map((p, i) => (typeof p === "number" ? `[${p}]` : i ? `.${p}` : String(p))).join("");
}
function valueAt(v: unknown, path: readonly (string | number)[]): unknown {
  let cur = v;
  for (const p of path) cur = cur && typeof cur === "object" ? (cur as Record<string | number, unknown>)[p] : undefined;
  return cur;
}
const TYPE_WORD: Record<string, string> = { string: "字符串", number: "数字", boolean: "true / false", object: "对象", array: "数组", integer: "整数", null: "null", undefined: "（没写）" };
/** 一条形状问题的改法：要写成什么、现在写成了什么（给模型看） */
function issueDetail(iss: z.ZodIssue, got: unknown): string {
  const shown = JSON.stringify(got)?.slice(0, 60) ?? "undefined";
  if (iss.code === "invalid_type") return `要写成${TYPE_WORD[iss.expected] ?? iss.expected}（现在是${TYPE_WORD[iss.received] ?? iss.received} ${shown}）`;
  if (iss.code === "invalid_enum_value") return `只能是 ${iss.options.map((o) => JSON.stringify(o)).join(" / ")} 之一（现在是 ${shown}）`;
  return `格式不对（${iss.message}；现在是 ${shown}）`;
}

/** 形状问题给人看的话（不出现字段名）；没列的用通用说法，字段名只在路径里 */
const SHAPE_MESSAGE: Record<string, string> = {
  "constraints.check": msg("验证规则「{name}」还没写要检查的条件"),
  "constraints.severity": msg("验证规则「{name}」还没定不满足时是拒绝写入还是只提醒"),
  "constraints.message": msg("验证规则「{name}」还没写不满足时给人看的提示"),
  "constraints.on": msg("验证规则「{name}」还没定作用于哪类东西"),
  "metrics.grains": msg("指标「{name}」还没定能按日、周还是月看"),
  "metrics.perspective": msg("指标「{name}」还没定按我们自己的数据还是平台报的数算"),
  "metrics.format": msg("指标「{name}」还没定显示成数字、金额还是百分比"),
  "metrics.dimensions": msg("指标「{name}」还没定能按什么拆开看"),
  "metrics.timezone": msg("指标「{name}」还没定按哪个时区算日期"),
  "metrics.description": msg("指标「{name}」还缺业务说明"),
  "metrics.title": msg("指标「{name}」还缺给人看的名字"),
  "measures.on": msg("度量「{name}」还没定作用于哪类东西"),
  "measures.agg": msg("度量「{name}」还没定怎么汇总（求和、计数……）"),
  "measures.title": msg("度量「{name}」还缺给人看的名字"),
  "segments.where": msg("分群「{name}」还没写条件"),
  "segments.on": msg("分群「{name}」还没定分的是哪类东西"),
  "segments.title": msg("分群「{name}」还缺给人看的名字"),
};

/** 发布检查用的形状问题（给人看，源文案）：「度量「cost」缺「on」」「指标「cpe」的「dimensions」格式不对」 */
export function shapeIssues(def: OntologyDef): Issue[] {
  const out: Issue[] = [];
  for (const e of ENTITIES)
    for (const [i, v] of (((def[e.list] as unknown[]) ?? []) as unknown[]).entries()) {
      if (e.list === "metrics" && isObj(v) && "reuse" in v) continue;
      const r = e.schema.safeParse(v);
      if (r.success) continue;
      const name = nameOf(v, i);
      // 给人看的名字：标题（验证规则用提示语）；都没有时才用名字
      const shown = isObj(v) ? [v.title, v.message, v.description, name].find((x): x is string => typeof x === "string" && !!x.trim() && x.length <= 40) ?? name : name;
      const seen = new Set<string>();
      for (const iss of r.error.issues) {
        const field = String(iss.path[0] ?? "");
        if (seen.has(field)) continue;
        seen.add(field);
        const missing = isObj(v) && field && v[field] === undefined;
        const text = SHAPE_MESSAGE[`${String(e.list)}.${field}`] ?? (missing ? msg("「{name}」还缺一项必填设置") : msg("「{name}」有一项设置的写法不对"));
        out.push(issue("shape", `${String(e.list)}.${name}${field ? `.${field}` : ""}`, text, { name: shown, field: field || "—" }));
      }
    }
  return out;
}

// ── 语义（与发布检查同一套） ──

/** 要人点的门槛：不在写入前拦（保存后在「待处理」里同意） */
const GATE_CODES = new Set(["native_pii", "stored_unavailable", "needs_owner", "lint_sensitive"]);
const issueKey = (i: Issue) => `${i.code}\n${i.path}\n${i.message}\n${JSON.stringify(i.params ?? {})}`;

const list = (xs: string[], max = 12) => (xs.length ? xs.slice(0, max).join("、") + (xs.length > max ? " …" : "") : "（还没有）");

/** 一个类型能用的维度：自己的属性、一跳关系那头的类型和「类型.属性」 */
export function dimensionsFor(def: OntologyDef, scope: NameScope, typeName: string): string[] {
  const t = findType(def, scope, typeName);
  if (!t) return [];
  const own = ["date", ...(t.properties ?? []).filter((p) => !p.retired).map((p) => p.name)];
  const hop: string[] = [];
  for (const l of [...(def.links ?? []), ...(scope.layer === "scenario" ? (scope.core?.links ?? []) : [])]) {
    const other = l.from === t.name ? l.to : l.to === t.name ? l.from : null;
    if (!other) continue;
    const o = findType(def, scope, other) ?? scope.core?.types.find((x) => x.name === other);
    if (!o) continue;
    hop.push(o.name, ...(o.properties ?? []).filter((p) => !p.retired).map((p) => `${o.name}.${p.name}`));
  }
  return [...new Set([...own, ...hop])];
}

/** expr.ts 里「没有指标」「没有关系」的源文案（按它认出是名字对不上） */
const EXPR_UNKNOWN_METRIC = "第 {pos} 个字符：没有指标「{name}」";
const EXPR_UNKNOWN_LINK = "第 {pos} 个字符：当前对象类型没有关系「{name}」";

/** expr.ts 里「不认识的函数」「这里不能用 X()」的源文案 */
const EXPR_UNKNOWN_FN = "第 {pos} 个字符：不认识的函数「{fn}」";
const EXPR_NOT_HERE_FN = "第 {pos} 个字符：这里不能用 {fn}()";
/** 各位置能用的函数（与 expr.ts 的 FNS / SEGMENT_FNS 一致） */
const BASE_FNS = "len(x)、lower(x)、contains(x, '词')、startsWith(x, '词')、today()、now()、daysBetween(a, b)、coalesce(a, b)、abs(x)";
/** 表达式用了这个位置没有的函数：按位置（度量 filter / 分群 where / 验证规则 check / 派生指标 expr）写清能用什么、要的意思该写在哪 */
function exprFnFix(path: string, fn: string | undefined): string {
  const head = path.split(".")[0];
  const field = path.split(".").at(-1);
  if (head === "segments") return `分群条件能用属性、一跳关系、${BASE_FNS}，以及 metric('指标名', '期间')、daysInRow('指标名', '<', 1)、me()（活动 / 商品还能用 stock()）；按天比较（环比、和昨天比）写不进分群，问数时直接算`;
  if (head === "metrics" && field === "expr") return "派生指标的 expr 只能用指标名和 + - * /（例如 \"platform_conversion_value / spend\"）；环比、和昨天比这类按时间比较的不用建指标，问数时直接算（compute_metric 的 compare）";
  const metricHint = fn === "metric" || fn === "daysInRow" ? "按指标筛（ROAS 低于 1、花费超过 1 万）不能写在这里：建一个分群（kind: \"segment\"，on 写要筛的类型，where: \"metric('platform_roas') < 1\"）；" : "";
  return `${metricHint}「今天」写 today()；按天比较（环比、和昨天比）不用写进定义，问数时直接算。这里只能按这一行自己的属性写条件：属性名、比较（== != < > <= >=）、&& || !、in [...]、+ - * /，函数只有 ${BASE_FNS}；例如 "status == 'ACTIVE'"`;
}

/** 没有具体改法时的占位（退回文案里不写出来） */
const GENERIC_FIX = "按这句改";

function fixFor(i: Issue, def: OntologyDef, scope: NameScope): string {
  const p = (i.params ?? {}) as Record<string, string>;
  const types = [...(def.types ?? []), ...(scope.layer === "scenario" ? (scope.core?.types ?? []).filter((t) => (def.uses ?? []).includes(t.name)) : [])];
  const typeList = list(types.map((t) => `${t.name}（${t.title}）`));
  switch (i.code) {
    case "unknown_type":
    case "missing_type": {
      const byTitle = types.find((t) => t.title === p.name || (t.synonyms ?? []).includes(p.name));
      if (byTitle) return `「${p.name}」是标题，引用要写类型名 "${byTitle.name}"`;
      // 场景：列出公共本体里能引用的类型（uses 只能引用公共本体已发布的类型，别的场景的类型用不了）
      const coreTypes = scope.layer === "scenario" ? (scope.core?.types ?? []).filter((t) => !(def.uses ?? []).includes(t.name)) : [];
      const other =
        scope.layer === "scenario" && parseName(p.name ?? "").scope && parseName(p.name ?? "").scope !== scope.slug
          ? `「${p.name}」是别的场景里的类型，这个场景引用不了：需要同样的数据就在这个场景里建自己的类型（propose_type_from_data 从同一份表长出来），不要为了共用把它搬进公共本体；`
          : "";
      return `${other}写类型名（name，不是标题；全名、短名都行）。现有类型：${typeList}${scope.layer === "scenario" ? `；用公共本体的类型要先写进 uses${coreTypes.length ? `，公共本体里能引用的：${list(coreTypes.map((t) => `${t.name}（${t.title}）`), 20)}` : ""}` : ""}`;
    }
    case "ambiguous_type":
      return `写全名区分：${p.choices}`;
    case "duplicate":
      return `全名「${scope.layer === "scenario" ? `${scope.slug}.` : ""}x」和短名「x」是同一个条目：改已有的条目用 op: "update"（name 写全名或短名都行），新加的换一个名字`;
    case "unknown_measure":
    case "lint_unknown_measure":
      // 场景里也列出引用的公共类型上的度量（场景能直接用，不用再建；走查 10：只列场景自己的，模型以为「还没有」反复重写）
      return `写度量名（不是标题）；现有度量：${list([...(def.measures ?? []), ...(scope.layer === "scenario" ? (scope.core?.measures ?? []).filter((m) => (def.uses ?? []).includes(m.on)) : [])].map((m) => `${m.name}（${m.title}）`))}。还没有的度量放进同一批 changes 里一起提交（kind: "measure"）`;
    case "unknown_metric":
    case "lint_unknown_metric":
      return `写指标名（全名、短名都行）；现有指标：${list(refChoices(def, scope, "metric"), 30)}`;
    case "unknown_dimension": {
      const m = (def.metrics ?? []).find((x) => !isMetricReuse(x) && x.name === p.name) as MetricDef | undefined;
      const base = m ? (def.measures ?? []).find((x) => x.name === (m.measure ?? m.numerator)) : undefined;
      const dims = base ? dimensionsFor(def, scope, base.on) : [];
      return dims.length ? `维度只能是度量所在类型的属性，或一跳关系那头的类型 / 「类型.属性」。这个指标能用：${list(dims, 30)}` : "维度只能是度量所在类型的属性，或一跳关系那头的类型 / 「类型.属性」";
    }
    case "unknown_prop": {
      const t = findType(def, scope, p.type);
      return t ? `「${p.type}」的属性有：${list((t.properties ?? []).map((x) => x.name), 30)}` : "写这个类型已有的属性名";
    }
    case "variant_fields":
      return "在这条指标的 value 里写 variantLabel（口径名，例如「店铺订单口径」）和 reason（为什么另立这个口径）——reason 要写在 value 里，变更外层的 reason 不算";
    case "override_reason":
      return "在这条指标的 value 里写 reason（为什么场景要用自己的口径）——写在 value 里，变更外层的 reason 不算";
    case "multiplier":
      return "multiplier 只写在 ratio 指标上，写正数（例如每千次写 1000）；simple / derived 指标不写它";
    case "metric_field":
      return p.field === "measure" ? "simple 指标写 measure: 度量名" : p.field === "expr" ? "derived 指标写 expr（只能引用指标名）" : "ratio 指标写 numerator 和 denominator（都是度量名）";
    case "title_missing":
    case "lint_no_title":
      return "titleProperty 写这个类型的一个属性名（显示用）；propose_type_from_data 给的 changes 原样传就有";
    case "pk_missing":
    case "lint_no_pk":
    case "pk_count":
      return "primaryKey 写 1–3 个属性名；propose_type_from_data 给的 changes 原样传就有";
    case "time_required":
    case "time_type":
      return "timeProperty / time 写一个日期或日期时间属性的名字";
    case "lint_no_timezone":
    case "bad_timezone":
      return "timezone 写 IANA 时区（本体设置的时区），例如 \"Asia/Shanghai\"";
    case "lint_no_currency":
      return "金额指标写 currency（本体设置的币种），例如 \"CNY\"";
    case "expr": {
      // 表达式里的指标名、关系名对不上：列出能写的名字（走查 11 X2：只给通用写法，模型猜不出正确的名字）
      if (i.message === EXPR_UNKNOWN_METRIC) {
        // 写的是标题、而且几个指标同名（公共本体里两个「客单价」）：先列这几个，让模型按度量所在的类型挑（fix/build-from-pack）
        const same = refChoices(def, scope, "metric").filter((c) => c.endsWith(`（${p.name}）`));
        if (same.length > 1) return `「${p.name}」是 ${same.length} 个指标的标题：${same.join("、")}——按要看的数据挑一个，metric() 里写它的名字`;
      }
      if (i.message === EXPR_UNKNOWN_METRIC) return `metric('指标名') 写指标名（全名、短名都行，不是标题）；能用的指标：${list(refChoices(def, scope, "metric"), 30)}`;
      if (i.message === EXPR_UNKNOWN_LINK) return unknownLinkFix(def, scope, i.path, p.name);
      // 用了这个位置没有的函数（fix/build-from-pack：current_date、shift、isNotNull、度量 filter 里的 metric()）：写清这里能用哪些
      if (i.message === EXPR_UNKNOWN_FN || i.message === EXPR_NOT_HERE_FN) return exprFnFix(i.path, p.fn);
      return "表达式只能用属性名、比较（== != < > <= >=）、&& || !、in [...]、+ - * /；例如 \"cost >= 0\"";
    }
    case "segment_metric_dimension": {
      const own = (def.metrics ?? []).some((m) => !isMetricReuse(m) && m.name === p.metricName);
      if (own) return `在指标「${p.metricName}」的 dimensions 里加上 "${p.on}"，和分群放在同一批提交`;
      const m = ((scope.core?.metrics ?? []).find((x) => !isMetricReuse(x) && x.name === p.metricName) as MetricDef | undefined) ?? undefined;
      const types = (m?.dimensions ?? []).filter((d) => !d.includes(".") && (scope.core?.types ?? []).some((t) => t.name === d));
      return `「${p.metric}」是公共指标，不要为了分群去改它的维度。${types.length ? `它能按 ${types.map((t) => `"${t}"`).join("、")} 逐个看：分群的 on 改成其中一个` : "它不能按单个对象逐个看：换一个能按这个类型拆的指标"}，或者这个分群先不建（用户没要求分群时不用建）`;
    }
    case "bad_name":
      return "名字用英文小写字母开头，只含小写字母、数字和下划线（例如 cost_per_engagement）；中文写在 title";
    case "fk_target":
    case "fk_required":
      return "foreignKey: { from: [本类型里存对方主键的属性], to: [对方的主键] }";
    default:
      return GENERIC_FIX;
  }
}

/**
 * 表达式里「当前对象类型没有关系 X」的改法（稳定性 S2：以前列整套本体的关系，恰好又有 X，模型照着改还是错）：
 * 只列这个条目作用的类型（on）自己连着的关系；X 存在但连的是别的类型时说清它连的是谁。
 */
function unknownLinkFix(def: OntologyDef, scope: NameScope, path: string, name: string | undefined): string {
  const [head, ...rest] = path.split(".");
  const joined = rest.join(".");
  // 名字里可能带点（场景全名「slug.x」）：取路径开头对得上的最长的那个条目
  const entry = (((def[head as keyof OntologyDef] as unknown[]) ?? []).filter((x) => isObj(x) && typeof x.name === "string" && (joined === x.name || joined.startsWith(`${x.name}.`))) as Obj[]).sort((a, b) => String(b.name).length - String(a.name).length)[0];
  const on = head === "types" ? (entry?.name as string | undefined) : typeof entry?.on === "string" ? entry.on : undefined;
  const links = [...(def.links ?? []), ...(scope.layer === "scenario" ? (scope.core?.links ?? []) : [])];
  const t = on ? findType(def, scope, on) ?? scope.core?.types.find((x) => x.name === on) : undefined;
  if (!t) return `link.关系名 写这个条目作用的类型连着的关系（全名、短名都行）`;
  const short = (n: string) => parseName(n).local;
  const mine = links.filter((l) => [l.from, l.to].some((x) => x === t.name || short(x) === short(t.name)));
  const named = name ? links.find((l) => l.name === name || short(l.name) === short(name)) : undefined;
  const elsewhere = named && !mine.includes(named) ? `「${named.name}」连的是 ${named.from} → ${named.to}，不连「${t.name}」；` : "";
  return mine.length
    ? `${elsewhere}「${t.name}」（${t.title || t.name}）连着的关系只有：${list(mine.map((l) => `${l.name}（${l.from} → ${l.to}）`), 20)}，link.关系名 从里面选`
    : `${elsewhere}「${t.name}」（${t.title || t.name}）还没有连着的关系：先在同一批里加关系（kind: "link"），或者不用 link. 写法`;
}

/** 这批新带来的结构错误（validateDef + lintDef 的 error；草稿原有的、要人点的门槛不算），每条带改法 */
export function newStructureProblems(before: OntologyDef, after: OntologyDef, opts: Omit<ValidateOptions, "piiConsented" | "checkExpr"> & Pick<ValidateOptions, "checkExpr">): StructureProblem[] {
  const scope: NameScope = { layer: opts.layer, slug: opts.slug, core: opts.core ?? null };
  const run = (d: OntologyDef): Issue[] => {
    try {
      // 场景：lintDef 不知道公共本体，引用公共本体的度量会误报「找不到度量」（稳定性复测：列出的「现有度量」里明明有它），按层级过滤
      return [...validateDef(d, { ...opts, piiConsented: () => true }), ...scopedLint(d, opts.layer)].filter((i) => i.severity === "error" && !GATE_CODES.has(i.code));
    } catch {
      return [];
    }
  };
  const old = new Set(run(before).map(issueKey));
  const seen = new Set<string>();
  const out: StructureProblem[] = [];
  for (const i of run(after)) {
    const k = issueKey(i);
    if (old.has(k) || seen.has(`${i.code}\n${i.path}`)) continue;
    seen.add(`${i.code}\n${i.path}`);
    out.push({ what: pathLabel(i.path), problem: interpolate(i.message, i.params as never), fix: fixFor(i, after, scope), code: i.code });
  }
  return out;
}

const LIST_LABEL: Record<string, string> = Object.fromEntries(ENTITIES.map((e) => [e.list, e.label]));
/** 「constraints.test_rows_excluded.check」→「验证规则「test_rows_excluded」（check）」 */
function pathLabel(path: string): string {
  const [head, ...rest] = path.split(".");
  const label = LIST_LABEL[head];
  if (!label || !rest.length) return path || "定义";
  const field = rest.length > 1 && /^[a-zA-Z]+$/.test(rest.at(-1)!) ? rest.at(-1)! : "";
  const name = field ? rest.slice(0, -1).join(".") : rest.join(".");
  return `${label}「${name}」${field ? `（${field}）` : ""}`;
}

/** 形状问题和结构校验对同一个条目的同一个字段各报一次（「缺 on」与「（on）没写作用于哪个类型」）：只留形状那条 */
/** 结构校验里说的其实是某个字段的问题（路径里没写字段）：和形状检查的「缺 X」是同一处 */
const CODE_FIELD: Record<string, string> = { title_missing: "titleProperty", lint_no_title: "titleProperty", pk_missing: "primaryKey", lint_no_pk: "primaryKey", time_required: "timeProperty" };
export function withoutDuplicates(shape: StructureProblem[], structure: StructureProblem[]): StructureProblem[] {
  const fields = new Set(shape.flatMap((p) => {
    const m = /^缺 (\w+)|^的 (\w+) 写法不对/.exec(p.problem);
    return m ? [`${p.what}（${m[1] ?? m[2]}）`] : [];
  }));
  return [...shape, ...structure.filter((p) => !fields.has(p.what) && !(p.code && CODE_FIELD[p.code] && fields.has(`${p.what}（${CODE_FIELD[p.code]}）`)))];
}

/** 给模型的拒绝：逐条写问题和改法 */
export function structureRefusalText(problems: StructureProblem[], filled: string[] = [], headText?: string): string {
  const head = headText ?? "这批变更还不能保存（和发布检查同一套结构校验，没写进草稿，也没给用户出确认卡）。按下面逐条改好，再用 save_ontology 整批重新提交：";
  // 完全相同的一条只列一次；同样的改法只写一次（后面写「同第 N 条」）；没有具体改法的不写「改法」（真实模型走查 10：4 条「改法：按这句改」）
  const seen = new Set<string>();
  const uniq = problems.filter((p) => {
    const k = `${p.what}\n${p.problem}\n${p.fix}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const firstFix = new Map<string, number>();
  const lines = uniq.slice(0, 20).map((p, i) => {
    const fix = !p.fix || p.fix === GENERIC_FIX ? "" : firstFix.has(p.fix) ? `。改法：同第 ${firstFix.get(p.fix)} 条` : `。改法：${p.fix}`;
    if (p.fix && !firstFix.has(p.fix)) firstFix.set(p.fix, i + 1);
    return `${i + 1}. ${p.what}${p.problem ? `：${p.problem}` : ""}${fix}`;
  });
  const more = uniq.length > 20 ? [`……还有 ${uniq.length - 20} 条，先改上面这些`] : [];
  const note = filled.length ? [`（这些已自动补上，不用改：${filled.join("；")}）`] : [];
  return [head, ...lines, ...more, ...note].join("\n");
}
