// 表单 schema 的子集与校验（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.2）：服务端（ask_user 等工具的参数、
// 回答的校验）与前端（src/components/SchemaForm.tsx、输入框的模板参数表单）共用这一份。
//
// 子集与 MCP elicitation 的 requestedSchema 对齐：扁平 object，属性是原始类型；再加少量 Kumi 扩展（x-kumi-*）。
// 不认识的关键字一律拒绝（嵌套 object、$ref、anyOf、if/then……）：表单越复杂，模型越容易出错，用户也越难填。
// 例外：不认识的 x-kumi-* 扩展键、用不上的 x-kumi-widget、值为 false 的推荐标记直接忽略（只影响显示，见 dropIgnorable）。
// 错误文案用 msg() 写源文案，调用方按语言翻译（前端 t()，服务端 translate()）。
import { msg } from "./i18n/index.ts";
import { OPTION_ROLES, THRESHOLD_CMPS, type OptionRole, type Threshold } from "./declared/types.ts";

/**
 * 选项。选择题扩展（计划 M2-6，设计 §3.5）：description 是选项下方的一行说明（放用他们自己的数据算出的数字，≤ 300 字）；
 * x-kumi-recommended 标推荐项（单选最多一个，且必须同时是 default；多选的推荐项就是 default 那一组）。
 */
export type FormOption = {
  const: string;
  title?: string;
  description?: string;
  "x-kumi-image"?: string;
  "x-kumi-recommended"?: true;
  /** 「自己填」：选中后出一个输入框，回答的值是用户填的文字（真实模型走查 10：场景名只能从给的几个里选） */
  "x-kumi-other"?: true;
  // ── 本体构建的选项声明（语言无关设计 3.1，WP10）：模型声明、服务端确定性核对，不按选项文字猜 ──
  /** 选项的角色：两个都要 / 都不要 / 其他（免依据、免数字）、排除（保存时要有带 filter 的度量）、新开场景 / 接着已有场景 */
  "x-kumi-option-role"?: OptionRole;
  /** 角色是 existing_scenario 时：那个场景的 id（或标识 slug） */
  "x-kumi-scenario"?: string;
  /** 口径题选项对应的算法：引用那次 preview_metric（previewRef = 它的调用 id），或直接写分母（比率）/ 度量（其余）的 on / agg / property / filter */
  "x-kumi-binds"?: OptionBinds;
  /** 口径题选项现在算不算得出（false：照样列出、免数字，但不能推荐） */
  "x-kumi-computable"?: boolean;
  /** 选项里用户可调的阈值（「ROAS 低于 1.5」= { cmp: "lt", value: 1.5 }）：参数，不要求出自试算 */
  "x-kumi-threshold"?: Threshold | Threshold[];
  /** 选项里写的条数（「20 场活动」）：出自哪次读文件（ref = 调用 id）、是多少 */
  "x-kumi-count"?: { ref: string; value: number };
};
/** 口径题选项绑定的算法 */
export type OptionBinds = { previewRef: string } | { on: string; agg: string; property?: string; filter?: string };
/** 设置题（x-kumi-kind: "setting"）问的是哪一项设置 */
export const FORM_SETTINGS = ["timezone", "currency", "meta_account_id", "google_customer_id", "ga4_property_id"] as const;
export type FormSetting = (typeof FORM_SETTINGS)[number];
/** 「自己填」的文字最多几个字 */
export const OTHER_MAX = 100;
/** 单选里「自己填」的那个选项 */
export const otherOptionOf = (opts: FormOption[] | null | undefined): FormOption | undefined => opts?.find((o) => o["x-kumi-other"] === true);
type Common = { title?: string; description?: string };
export type StringField = Common & {
  type: "string";
  default?: string;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: "date" | "date-time" | "email" | "uri";
  enum?: string[];
  oneOf?: FormOption[];
  "x-kumi-widget"?: "textarea" | "choice";
  /** 推荐理由（「和你上传的周报一致」），显示在推荐项旁边 */
  "x-kumi-reason"?: string;
  /** 本体构建的题目种类（见 DECISION_KINDS）：只有口径题要求选项带数字 */
  "x-kumi-kind"?: DecisionKind;
  /** 设置题问的是哪一项（x-kumi-kind: "setting"） */
  "x-kumi-setting"?: FormSetting;
};
export type NumberField = Common & {
  type: "number" | "integer";
  default?: number;
  minimum?: number;
  maximum?: number;
  multipleOf?: number;
  /** currency:CNY / percent / 自由文本（显示在输入框后面） */
  "x-kumi-unit"?: string;
  "x-kumi-widget"?: "slider";
};
export type BooleanField = Common & { type: "boolean"; default?: boolean };
export type ArrayField = Common & {
  type: "array";
  items: { type?: "string"; enum?: string[]; oneOf?: FormOption[] };
  default?: string[];
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  "x-kumi-reason"?: string;
  "x-kumi-kind"?: DecisionKind;
  "x-kumi-setting"?: FormSetting;
};
export type FormField = StringField | NumberField | BooleanField | ArrayField;
export type FormSchema = {
  type: "object";
  title?: string;
  description?: string;
  properties: Record<string, FormField>;
  required?: string[];
  "x-kumi-order"?: string[];
  /** 表单底部给「全部按推荐」（填入全部推荐值并提交） */
  "x-kumi-accept-recommended"?: true;
  /** 本体构建的第几步（1–11，设计 §3.4）：第 1 步定范围的问题可以没有数字、可以有一个可选的开放题 */
  "x-kumi-step"?: number;
  /** 整张表单的题目种类（每题可以自己再写 x-kumi-kind 覆盖） */
  "x-kumi-kind"?: DecisionKind;
};

/**
 * 本体构建提问的题目种类（真实模型走查 10 严重 2：结构题、处理方式题被「没有数字依据」「数据还没导入」两条规则来回退回）：
 * metric 口径题（决定指标怎么算，选项要带用他们自己数据算出的数字）；structure 结构题（金额怎么存、用什么区分每一条）；
 * handling 处理方式题（手机号导不进去怎么办）；scope 范围题（放进哪个场景、先做哪块业务）；
 * name 起名题（场景名：选项就是名字，免依据）；setting 设置题（报表时区、币种、平台账户：x-kumi-setting 写是哪一项）。
 * 本体构建里单选题必须声明（语言无关设计 3.1，WP10：不再按题目文字认，认错了口径题就不要求数字）。
 */
export const DECISION_KINDS = ["metric", "structure", "handling", "scope", "name", "setting"] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

/** 表单里的值：数字字段在输入过程中可以是文字（"1."），提交时由 coerceFormValues 转成数字 */
export type FormValue = string | number | boolean | string[] | undefined;
export type FormValues = Record<string, FormValue>;
/**
 * 一条错误：message 是源文案（msg），params 是插值参数。
 * hint：表单定义（normalizeFormSchema）的错误给模型看的细节——哪个字段、第几个选项、哪个键、期望什么、怎么改（中文，不翻译，界面不显示）
 */
export type FormError = { message: string; params?: Record<string, string | number>; hint?: string };

export const FORM_SCHEMA_MAX_BYTES = 8 * 1024;
export const FORM_MAX_FIELDS = 12;
export const OPTION_DESCRIPTION_MAX = 300;
export const REASON_MAX = 200;
/** 回答里记「先按推荐，之后再看」的题（字段名不能以 x-kumi- 开头，所以不会和字段冲突） */
export const PENDING_KEY = "x-kumi-pending";

const COMMON_KEYS = ["type", "title", "description", "default"];
const KEYS: Record<FormField["type"], string[]> = {
  string: [...COMMON_KEYS, "minLength", "maxLength", "pattern", "format", "enum", "oneOf", "x-kumi-widget", "x-kumi-reason", "x-kumi-kind", "x-kumi-setting"],
  number: [...COMMON_KEYS, "minimum", "maximum", "multipleOf", "x-kumi-unit", "x-kumi-widget"],
  integer: [...COMMON_KEYS, "minimum", "maximum", "multipleOf", "x-kumi-unit", "x-kumi-widget"],
  boolean: COMMON_KEYS,
  array: [...COMMON_KEYS, "items", "minItems", "maxItems", "uniqueItems", "x-kumi-reason", "x-kumi-kind", "x-kumi-setting"],
};
const TOP_KEYS = ["type", "title", "description", "properties", "required", "x-kumi-order", "x-kumi-accept-recommended", "x-kumi-step", "x-kumi-kind", "$schema"];
const kindProblem = (v: unknown, at: string) =>
  // i18n-ignore：给模型看的修改说明
  v !== undefined && !DECISION_KINDS.includes(v as DecisionKind) ? `${at}的「x-kumi-kind」只能是 ${DECISION_KINDS.map((k) => JSON.stringify(k)).join("、")}（口径题 / 结构题 / 处理方式题 / 范围题 / 起名题 / 设置题）；收到 ${shown(v)}` : null;
const settingProblem = (v: unknown, at: string) =>
  // i18n-ignore：给模型看的修改说明
  v !== undefined && !(FORM_SETTINGS as readonly string[]).includes(v as string) ? `${at}的「x-kumi-setting」只能是 ${FORM_SETTINGS.map((k) => JSON.stringify(k)).join("、")}；收到 ${shown(v)}` : null;
const OPTION_KEYS = ["const", "title", "description", "x-kumi-image", "x-kumi-recommended", "x-kumi-other", "x-kumi-option-role", "x-kumi-scenario", "x-kumi-binds", "x-kumi-computable", "x-kumi-threshold", "x-kumi-count"];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);

/** 给模型看的值（截短） */
const shown = (v: unknown) => {
  let s: string;
  try {
    s = v === undefined ? "（没写）" : JSON.stringify(v);
  } catch {
    s = String(v);
  }
  return s.length > 60 ? `${s.slice(0, 60)}…` : s;
};

// i18n-ignore：给模型看的最小正确示例（固定的 JSON）
export const FORM_EXAMPLE_CHOICE = `{"type":"string","title":"这次活动更看重什么？","oneOf":[{"const":"acquire","title":"拉新","x-kumi-recommended":true},{"const":"convert","title":"转化"}],"default":"acquire","x-kumi-widget":"choice"}`;
// i18n-ignore：给模型看的最小正确示例（固定的 JSON）
export const FORM_EXAMPLE_MULTI = `{"type":"array","title":"投放渠道","items":{"enum":["Meta","Google Ads","TikTok"]},"default":["Meta"]}`;
// i18n-ignore：给模型看的最小正确示例（固定的 JSON）
export const FORM_EXAMPLE = `{"type":"object","properties":{"goal":${FORM_EXAMPLE_CHOICE},"budget":{"type":"number","title":"总预算","x-kumi-unit":"currency:CNY","minimum":0}},"required":["goal","budget"]}`;

/** 选项（oneOf）的问题：哪一个、哪个键、期望什么（给模型看）；没问题返回 null。where 是「字段「x」的 oneOf」这样的位置 */
function optionsProblem(v: unknown, where: string): string | null {
  if (v === undefined) return null;
  // i18n-ignore：给模型看的修改说明（以下同）
  if (!Array.isArray(v)) return `${where} 要是数组，每一项写成 { "const": "值", "title": "显示名" }；收到 ${shown(v)}`;
  if (!v.length) return `${where} 是空数组：至少写一个选项`;
  if (v.length > 50) return `${where} 有 ${v.length} 个选项，最多 50 个`;
  for (let i = 0; i < v.length; i++) {
    const o = v[i];
    const at = `${where} 第 ${i + 1} 个选项`;
    if (!isObj(o)) return `${at}要是对象 { "const": "值", "title": "显示名" }；收到 ${shown(o)}`;
    if (typeof o.const !== "string") {
      const alias = ["value", "id", "label", "name"].filter((k) => k in o);
      return `${at}的「const」要是文字（选项的值，数字也写成 "3" 这样的文字）；收到 ${shown(o.const)}${alias.length ? `。你写的「${alias.join("」「")}」不是选项的键：值写在 const，显示名写在 title` : ""}`;
    }
    if (o.title !== undefined && !str(o.title, 200)) return `${at}的「title」要是不超过 200 字的文字；收到 ${shown(o.title)}`;
    if (o.description !== undefined && !str(o.description, OPTION_DESCRIPTION_MAX))
      return `${at}的「description」要是不超过 ${OPTION_DESCRIPTION_MAX} 字的文字${typeof o.description === "string" ? `（现在 ${o.description.length} 字）` : `；收到 ${shown(o.description)}`}`;
    if (o["x-kumi-recommended"] !== undefined && o["x-kumi-recommended"] !== true) return `${at}的「x-kumi-recommended」只能写 true（标推荐项）或者不写；收到 ${shown(o["x-kumi-recommended"])}`;
    if (o["x-kumi-other"] !== undefined && o["x-kumi-other"] !== true) return `${at}的「x-kumi-other」只能写 true（「自己填」，选中后让用户填文字）或者不写；收到 ${shown(o["x-kumi-other"])}`;
    const declared = optionDeclarationProblem(o, at);
    if (declared) return declared;
    const extra = Object.keys(o).filter((k) => !OPTION_KEYS.includes(k));
    if (extra.length) return `${at}有不认识的键「${extra.join("」「")}」：选项只能有 ${OPTION_KEYS.join("、")}（选项的值写在 const，显示名写在 title）`;
  }
  return null;
}
/** 选项上的声明（x-kumi-option-role / scenario / binds / computable / threshold / count）取值对不对：给模型看的说明；没问题返回 null */
function optionDeclarationProblem(o: Record<string, unknown>, at: string): string | null {
  // i18n-ignore：给模型看的修改说明（以下同）
  const role = o["x-kumi-option-role"];
  if (role !== undefined && !(OPTION_ROLES as readonly string[]).includes(role as string)) return `${at}的「x-kumi-option-role」只能是 ${OPTION_ROLES.map((r) => JSON.stringify(r)).join("、")}；收到 ${shown(role)}`;
  const sc = o["x-kumi-scenario"];
  if (sc !== undefined && !(typeof sc === "string" && sc.trim() && sc.length <= 200)) return `${at}的「x-kumi-scenario」要是那个场景的 id（文字）；收到 ${shown(sc)}`;
  if (sc !== undefined && role !== "existing_scenario") return `${at}写了「x-kumi-scenario」，要同时写 "x-kumi-option-role": "existing_scenario"（这个选项是「接着已有的场景」）`;
  if (role === "existing_scenario" && sc === undefined) return `${at}是「接着已有的场景」（existing_scenario）：加 "x-kumi-scenario": 那个场景的 id`;
  if (o["x-kumi-other"] === true && role !== undefined && role !== "other") return `${at}写了 "x-kumi-other": true（自己填），角色只能是 "other" 或者不写；收到 ${shown(role)}`;
  const b = o["x-kumi-binds"];
  if (b !== undefined) {
    const ok = isObj(b) && (typeof b.previewRef === "string" ? !!b.previewRef.trim() && Object.keys(b).length === 1 : typeof b.on === "string" && !!b.on.trim() && typeof b.agg === "string" && !!b.agg.trim() && ["property", "filter"].every((k) => b[k] === undefined || typeof b[k] === "string") && Object.keys(b).every((k) => ["on", "agg", "property", "filter"].includes(k)));
    if (!ok) return `${at}的「x-kumi-binds」写成 { "previewRef": "那次 preview_metric 的调用 id" }，或 { "on": 类型, "agg": 汇总方式, "property": 列（可选）, "filter": 筛选（可选） }（比率写分母，其余写度量）；收到 ${shown(b)}`;
  }
  if (o["x-kumi-computable"] !== undefined && typeof o["x-kumi-computable"] !== "boolean") return `${at}的「x-kumi-computable」只能写 true 或 false（false = 现在算不出来）；收到 ${shown(o["x-kumi-computable"])}`;
  const t = o["x-kumi-threshold"];
  if (t !== undefined) {
    const list = Array.isArray(t) ? t : [t];
    const bad = !list.length || list.some((x) => !isObj(x) || !(THRESHOLD_CMPS as readonly string[]).includes(x.cmp as string) || !num(x.value) || Object.keys(x).some((k) => k !== "cmp" && k !== "value"));
    if (bad) return `${at}的「x-kumi-threshold」写成 { "cmp": ${THRESHOLD_CMPS.map((c) => JSON.stringify(c)).join(" | ")}, "value": 数字 }（几个阈值写成数组）；收到 ${shown(t)}`;
  }
  const c = o["x-kumi-count"];
  if (c !== undefined && !(isObj(c) && typeof c.ref === "string" && !!c.ref.trim() && num(c.value) && Number.isInteger(c.value) && Object.keys(c).every((k) => k === "ref" || k === "value")))
    return `${at}的「x-kumi-count」写成 { "ref": "读文件那次调用的 id", "value": 条数（整数） }；收到 ${shown(c)}`;
  return null;
}

function enumProblem(v: unknown, where: string): string | null {
  if (v === undefined) return null;
  // i18n-ignore：给模型看的修改说明
  if (!Array.isArray(v)) return `${where} 要是文字数组，例如 ["Meta", "Google Ads"]；收到 ${shown(v)}`;
  if (!v.length) return `${where} 是空数组：至少写一个选项`;
  if (v.length > 50) return `${where} 有 ${v.length} 个选项，最多 50 个`;
  const i = v.findIndex((x) => typeof x !== "string");
  // i18n-ignore：给模型看的修改说明
  return i >= 0 ? `${where} 第 ${i + 1} 项要是文字（数字也写成 "3" 这样的文字）；收到 ${shown(v[i])}` : null;
}

/**
 * 字段漏写 type、但从选项看得出来的（真实模型走查 9：单选写了 oneOf 却没写 "type": "string"，连退 3 次）：
 * 有 oneOf / enum 的补 "string"，有 items 的补 "array"；多选把选项写在题上的挪进 items。只补能确定的，返回副本（不改原对象）；不是表单时原样返回。
 */
export function fillMissingTypes(raw: unknown): unknown {
  if (!isObj(raw) || !isObj(raw.properties)) return raw;
  let changed = false;
  const properties: Record<string, unknown> = {};
  for (const [k, f] of Object.entries(raw.properties)) {
    if (isObj(f) && f.type === "array" && f.items === undefined && (Array.isArray(f.oneOf) || Array.isArray(f.enum))) {
      // 多选把选项写在了题上（"type": "array", "enum": […]）：挪进 items
      const { oneOf, enum: en, ...rest } = f;
      properties[k] = { ...rest, items: Array.isArray(oneOf) ? { oneOf } : { enum: en } };
      changed = true;
    } else if (isObj(f) && f.type === undefined && (Array.isArray(f.oneOf) || Array.isArray(f.enum))) {
      properties[k] = { type: "string", ...f };
      changed = true;
    } else if (isObj(f) && f.type === undefined && isObj(f.items)) {
      properties[k] = { type: "array", ...f };
      changed = true;
    } else properties[k] = f;
  }
  return changed ? { ...raw, properties } : raw;
}

/**
 * 去掉不影响含义、模型又常写错的扩展键（2026-10-11 真实使用：deepseek 写 "x-kumi-recommended": false 21 次、
 * 多选题上写 "x-kumi-widget": "choice"）：不认识的 x-kumi-* 键、这种字段用不上的 / 值不认识的 x-kumi-widget、
 * 值为 false 的 x-kumi-recommended / x-kumi-accept-recommended。返回清理后的副本（不改原对象）。
 */
function dropIgnorable(raw: Record<string, unknown>): Record<string, unknown> {
  const top: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith("x-kumi-") && !TOP_KEYS.includes(k)) continue;
    if (k === "x-kumi-accept-recommended" && v === false) continue;
    top[k] = v;
  }
  if (!isObj(raw.properties)) return top;
  const option = (o: unknown) => {
    if (!isObj(o)) return o;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) {
      if (k.startsWith("x-kumi-") && !OPTION_KEYS.includes(k)) continue;
      if (k === "x-kumi-recommended" && v === false) continue;
      out[k] = v;
    }
    return out;
  };
  const options = (v: unknown) => (Array.isArray(v) ? v.map(option) : v);
  top.properties = Object.fromEntries(
    Object.entries(raw.properties).map(([key, f]) => {
      if (!isObj(f) || typeof f.type !== "string" || !(f.type in KEYS)) return [key, f];
      const allowed = KEYS[f.type as FormField["type"]];
      const widgets = f.type === "string" ? ["textarea", "choice"] : f.type === "number" || f.type === "integer" ? ["slider"] : [];
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(f)) {
        if (k.startsWith("x-kumi-") && !allowed.includes(k)) continue;
        if (k === "x-kumi-widget" && !widgets.includes(String(v))) continue;
        out[k] = k === "oneOf" ? options(v) : v;
      }
      if (isObj(out.items)) out.items = { ...Object.fromEntries(Object.entries(out.items).filter(([k]) => !k.startsWith("x-kumi-"))), ...("oneOf" in out.items ? { oneOf: options(out.items.oneOf) } : {}) };
      return [key, out];
    }),
  );
  return top;
}

/** 选项（enum 或 oneOf）：值与显示名 */
export function optionsOf(f: { enum?: string[]; oneOf?: FormOption[] }): FormOption[] | null {
  if (f.oneOf?.length) return f.oneOf;
  if (f.enum?.length) return f.enum.map((v) => ({ const: v }));
  return null;
}

/**
 * 检查并规范化一份表单 schema：不认识的关键字、嵌套、超过 12 个字段、超过 8 KB 都拒绝（不认识的 x-kumi-* 扩展键、
 * 值为 false 的推荐标记直接忽略，见 dropIgnorable）。通过时返回规范化后的子集（字段按 x-kumi-order 排好，required 只留存在的字段）。
 * 不通过时 error.hint 写清哪个字段、第几个选项、哪个键、期望什么、怎么改（给模型看）。
 */
export function normalizeFormSchema(input: unknown): { ok: true; schema: FormSchema } | { ok: false; error: FormError } {
  const fail = (message: string, params?: Record<string, string | number>, hint?: string) => ({ ok: false as const, error: { message, ...(params ? { params } : {}), ...(hint ? { hint } : {}) } });
  if (!isObj(input) || input.type !== "object" || !isObj(input.properties))
    // i18n-ignore：给模型看的修改说明
    return fail(msg("表单要是一个 object，字段写在 properties 里"), undefined, `form 要是 { "type": "object", "properties": { 字段名: 字段定义 } }；收到的${isObj(input) ? `对象 type 是 ${shown(input.type)}、properties 是 ${shown(input.properties)}` : `是 ${shown(input)}`}。`);
  const raw = dropIgnorable(input);
  let size = 0;
  try {
    size = new TextEncoder().encode(JSON.stringify(raw)).length;
  } catch {
    return fail(msg("表单格式不对"));
  }
  // i18n-ignore：给模型看的修改说明（以下同）
  if (size > FORM_SCHEMA_MAX_BYTES) return fail(msg("表单定义不能超过 {kb} KB"), { kb: FORM_SCHEMA_MAX_BYTES / 1024 }, `现在约 ${Math.ceil(size / 1024)} KB：缩短选项说明（description），或者把题拆少一些。`);
  const props = raw.properties as Record<string, unknown>;
  for (const k of Object.keys(raw)) if (!TOP_KEYS.includes(k)) return fail(msg("表单不支持「{key}」"), { key: k }, `form 最外层只能有 ${TOP_KEYS.join("、")}；去掉「${k}」（字段要写在 properties 里）。`);
  const entries = Object.entries(props);
  if (!entries.length) return fail(msg("表单至少要有一个字段"), undefined, "properties 里至少写一个字段。");
  if (entries.length > FORM_MAX_FIELDS) return fail(msg("表单最多 {n} 个字段"), { n: FORM_MAX_FIELDS }, `现在 ${entries.length} 个字段：只留会明显改变结果的，最多 ${FORM_MAX_FIELDS} 个。`);
  const step = raw["x-kumi-step"];
  if (step !== undefined && (typeof step !== "number" || !Number.isInteger(step) || step < 1 || step > 11)) return fail(msg("表单的步骤要是 1–11 的整数"), undefined, `「x-kumi-step」要是 1–11 的整数；收到 ${shown(step)}。`);
  const topKind = kindProblem(raw["x-kumi-kind"], "表单");
  if (topKind) return fail(msg("表单不支持「{key}」"), { key: "x-kumi-kind" }, `${topKind}。`);
  if (raw["x-kumi-accept-recommended"] !== undefined && raw["x-kumi-accept-recommended"] !== true) return fail(msg("表单不支持「{key}」"), { key: "x-kumi-accept-recommended" }, `「x-kumi-accept-recommended」只能写 true 或者不写；收到 ${shown(raw["x-kumi-accept-recommended"])}。`);
  const properties: Record<string, FormField> = {};
  for (const [key, f] of entries) {
    const at = `字段「${key}」`;
    if (!/^[A-Za-z0-9_\-.\u0080-￿]{1,64}$/.test(key) || key.startsWith("x-kumi-")) return fail(msg("字段名「{key}」不合法"), { key }, `字段名只能用字母、数字、_ - . 和中文，1–64 个字符，不能以 x-kumi- 开头；改一下「${key}」。`);
    if (!isObj(f) || typeof f.type !== "string" || !(f.type in KEYS))
      return fail(msg("字段「{key}」的类型不支持"), { key }, `${at}的 type 只能是 string、number、integer、boolean、array；收到 ${shown(isObj(f) ? f.type : f)}。不支持嵌套 object：拆成几个平铺的字段。${isObj(f) && f.type === undefined && (f.enum || f.oneOf) ? "单选题写 \"type\": \"string\"。" : ""}`);
    const type = f.type as FormField["type"];
    for (const k of Object.keys(f)) if (!KEYS[type].includes(k)) return fail(msg("字段「{key}」不支持「{kw}」"), { key, kw: k }, `${type} 字段只能有 ${KEYS[type].join("、")}；去掉「${k}」。${k === "anyOf" || k === "allOf" || k === "$ref" ? "单选用 enum 或 oneOf。" : ""}`);
    if (f.title !== undefined && !str(f.title, 200)) return fail(msg("字段「{key}」的标题或说明太长"), { key }, `${at}的 title 要是不超过 200 字的文字。`);
    if (f.description !== undefined && !str(f.description, 1000)) return fail(msg("字段「{key}」的标题或说明太长"), { key }, `${at}的 description 要是不超过 1000 字的文字。`);
    if (f["x-kumi-reason"] !== undefined && !str(f["x-kumi-reason"], REASON_MAX)) return fail(msg("字段「{key}」的推荐理由太长（最多 {n} 个字）"), { key, n: REASON_MAX }, `${at}的「x-kumi-reason」要是不超过 ${REASON_MAX} 字的文字。`);
    const fieldKind = kindProblem(f["x-kumi-kind"], at);
    if (fieldKind) return fail(msg("字段「{key}」不支持「{kw}」"), { key, kw: "x-kumi-kind" }, `${fieldKind}。`);
    const fieldSetting = settingProblem(f["x-kumi-setting"], at);
    if (fieldSetting) return fail(msg("字段「{key}」不支持「{kw}」"), { key, kw: "x-kumi-setting" }, `${fieldSetting}。`);
    if (type === "string") {
      const p = enumProblem(f.enum, `${at}的 enum`) ?? optionsProblem(f.oneOf, `${at}的 oneOf`);
      if (p) return fail(msg("字段「{key}」的选项不对"), { key }, `${p}。正确的单选题示例：${FORM_EXAMPLE_CHOICE}`);
      if (f.format !== undefined && !["date", "date-time", "email", "uri"].includes(String(f.format))) return fail(msg("字段「{key}」的格式不支持"), { key }, `${at}的 format 只能是 date、date-time、email、uri；收到 ${shown(f.format)}。不需要就去掉。`);
      if (f.pattern !== undefined) {
        try {
          new RegExp(String(f.pattern), "u");
        } catch {
          return fail(msg("字段「{key}」的格式规则不对"), { key }, `${at}的 pattern 不是合法的正则表达式；去掉它或改对。`);
        }
      }
      if (f.default !== undefined && typeof f.default !== "string") return fail(msg("字段「{key}」的默认值类型不对"), { key }, `${at}是 string，default 要是文字；收到 ${shown(f.default)}。数字题用 "type": "number"。`);
    } else if (type === "number" || type === "integer") {
      for (const k of ["minimum", "maximum", "multipleOf", "default"]) if (f[k] !== undefined && !num(f[k])) return fail(msg("字段「{key}」的「{kw}」要是数字"), { key, kw: k }, `${at}的「${k}」要是数字（不带引号、不带单位）；收到 ${shown(f[k])}。`);
      if (f["x-kumi-widget"] === "slider" && (!num(f.minimum) || !num(f.maximum))) return fail(msg("字段「{key}」用滑杆时要有最小值和最大值"), { key }, `${at}用了 "x-kumi-widget": "slider"，要同时写 minimum 和 maximum；不需要滑杆就去掉 x-kumi-widget。`);
    } else if (type === "boolean") {
      if (f.default !== undefined && typeof f.default !== "boolean") return fail(msg("字段「{key}」的默认值类型不对"), { key }, `${at}是开关，default 只能是 true 或 false；收到 ${shown(f.default)}。`);
    } else {
      const items = f.items;
      const where = `${at}的 items`;
      const p = !isObj(items)
        ? `${where} 要是对象，例如 { "enum": ["A", "B"] }；收到 ${shown(items)}`
        : Object.keys(items).find((k) => !["type", "enum", "oneOf"].includes(k))
          ? `${where} 只能有 type、enum、oneOf；去掉「${Object.keys(items).find((k) => !["type", "enum", "oneOf"].includes(k))}」`
          : items.type !== undefined && items.type !== "string"
            ? `${where} 的 type 只能是 "string"（多选只支持文字选项）；收到 ${shown(items.type)}`
            : !(items.enum || items.oneOf)
              ? `${where} 要写选项：enum（文字数组）或 oneOf（[{ "const", "title" }]）。要用户自由填写的用 "type": "string"`
              : (enumProblem(items.enum, `${where}.enum`) ?? optionsProblem(items.oneOf, `${where}.oneOf`));
      if (p) return fail(msg("字段「{key}」的多选只支持一组文字选项"), { key }, `${p}。正确的多选题示例：${FORM_EXAMPLE_MULTI}`);
      if (f.default !== undefined && (!Array.isArray(f.default) || f.default.some((x) => typeof x !== "string"))) return fail(msg("字段「{key}」的默认值类型不对"), { key }, `${at}是多选，default 要是文字数组，例如 ["Meta"]；收到 ${shown(f.default)}。`);
    }
    const rec = recommendedProblem(f as FormField);
    if (rec) return fail(rec.message, { key }, `${at}：${rec.hint}`);
    properties[key] = f as FormField;
  }
  const order = Array.isArray(raw["x-kumi-order"]) ? (raw["x-kumi-order"] as unknown[]).filter((k): k is string => typeof k === "string" && k in properties) : [];
  const keys = [...new Set([...order, ...Object.keys(properties)])];
  const required = Array.isArray(raw.required) ? (raw.required as unknown[]).filter((k): k is string => typeof k === "string" && k in properties) : [];
  return {
    ok: true,
    schema: {
      type: "object",
      ...(typeof raw.title === "string" ? { title: raw.title } : {}),
      ...(typeof raw.description === "string" ? { description: raw.description } : {}),
      properties: Object.fromEntries(keys.map((k) => [k, properties[k]])),
      ...(required.length ? { required } : {}),
      ...(order.length ? { "x-kumi-order": order } : {}),
      ...(raw["x-kumi-accept-recommended"] === true ? { "x-kumi-accept-recommended": true as const } : {}),
      ...(typeof step === "number" ? { "x-kumi-step": step } : {}),
      ...(raw["x-kumi-kind"] !== undefined ? { "x-kumi-kind": raw["x-kumi-kind"] as DecisionKind } : {}),
    },
  };
}

/**
 * 按模型自己的内容把表单改好（同一类错误第二次出现时，ask_user 把它放进结果，让模型照抄重试）：
 * 选项写成字符串 / 数字的转成 { const }、value / label 改成 const / title、多余的键去掉、说明过长的截短、
 * 推荐项与 default 对齐、默认值类型对齐、滑杆缺范围去掉滑杆、缺 type 的按 enum / items 补上。改完仍不合规返回 null。
 */
export function fixFormSchema(input: unknown): FormSchema | null {
  if (!isObj(input)) return null;
  const cut = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
  const fixOption = (o: unknown): Record<string, unknown> | null => {
    if (typeof o === "string" || typeof o === "number") return { const: String(o) };
    if (!isObj(o)) return null;
    const value = o.const ?? o.value ?? o.id;
    if (typeof value !== "string" && typeof value !== "number") return null;
    const title = o.title ?? o.label ?? o.name;
    const out: Record<string, unknown> = { const: String(value) };
    if (title !== undefined) out.title = typeof title === "string" ? title.slice(0, 200) : String(title);
    if (o.description !== undefined) out.description = cut(String(o.description), OPTION_DESCRIPTION_MAX);
    if (typeof o["x-kumi-image"] === "string") out["x-kumi-image"] = o["x-kumi-image"];
    if (o["x-kumi-recommended"] === true || o["x-kumi-recommended"] === "true") out["x-kumi-recommended"] = true;
    if (o["x-kumi-other"] === true || o["x-kumi-other"] === "true") out["x-kumi-other"] = true;
    // 选项声明：取值合规的原样带上（不合规的去掉，交给检查再要）
    for (const k of ["x-kumi-option-role", "x-kumi-scenario", "x-kumi-binds", "x-kumi-computable", "x-kumi-threshold", "x-kumi-count"]) if (o[k] !== undefined) out[k] = o[k];
    if (o["x-kumi-computable"] === "false" || o["x-kumi-computable"] === "true") out["x-kumi-computable"] = o["x-kumi-computable"] === "true";
    if (optionDeclarationProblem(out, "")) for (const k of ["x-kumi-option-role", "x-kumi-scenario", "x-kumi-binds", "x-kumi-computable", "x-kumi-threshold", "x-kumi-count"]) delete out[k];
    return out;
  };
  const fixOptions = (v: unknown) => {
    if (!Array.isArray(v)) return undefined;
    const list = v.map(fixOption);
    return list.every(Boolean) && list.length ? list.slice(0, 50) : undefined;
  };
  const fixEnum = (v: unknown) => (Array.isArray(v) && v.length && v.every((x) => typeof x === "string" || typeof x === "number") ? v.slice(0, 50).map(String) : undefined);
  const props = isObj(input.properties) ? input.properties : null;
  if (!props) return null;
  const properties: Record<string, unknown> = {};
  for (const [key, f0] of Object.entries(props)) {
    if (!isObj(f0)) return null;
    let type = f0.type;
    if (type === undefined) type = f0.items ? "array" : f0.enum || f0.oneOf ? "string" : undefined;
    if (typeof type !== "string" || !(type in KEYS)) return null;
    const allowed = KEYS[type as FormField["type"]];
    const f: Record<string, unknown> = {};
    for (const k of allowed) if (f0[k] !== undefined) f[k] = f0[k];
    f.type = type;
    if (f.title !== undefined) f.title = cut(String(f.title), 200);
    if (f.description !== undefined) f.description = cut(String(f.description), 1000);
    if (f["x-kumi-reason"] !== undefined) f["x-kumi-reason"] = cut(String(f["x-kumi-reason"]), REASON_MAX);
    if (f["x-kumi-kind"] !== undefined && !DECISION_KINDS.includes(f["x-kumi-kind"] as DecisionKind)) delete f["x-kumi-kind"];
    if (f["x-kumi-setting"] !== undefined && !(FORM_SETTINGS as readonly string[]).includes(f["x-kumi-setting"] as string)) delete f["x-kumi-setting"];
    if (type === "string") {
      if (f.enum !== undefined) f.enum = fixEnum(f.enum);
      if (f.oneOf !== undefined) f.oneOf = fixOptions(f.oneOf);
      if (f.enum === undefined) delete f.enum;
      if (f.oneOf === undefined) delete f.oneOf;
      if (f.format !== undefined && !["date", "date-time", "email", "uri"].includes(String(f.format))) delete f.format;
      if (f.pattern !== undefined) {
        try {
          new RegExp(String(f.pattern), "u");
        } catch {
          delete f.pattern;
        }
      }
      if (!["textarea", "choice"].includes(String(f["x-kumi-widget"]))) delete f["x-kumi-widget"];
      if (f.default !== undefined && typeof f.default !== "string") f.default = typeof f.default === "number" || typeof f.default === "boolean" ? String(f.default) : undefined;
    } else if (type === "number" || type === "integer") {
      for (const k of ["minimum", "maximum", "multipleOf", "default"]) {
        if (f[k] === undefined || num(f[k])) continue;
        const n = typeof f[k] === "string" ? Number(String(f[k]).replace(/,/g, "").trim()) : NaN;
        f[k] = Number.isFinite(n) ? n : undefined;
      }
      if (f["x-kumi-widget"] !== "slider" || !num(f.minimum) || !num(f.maximum)) delete f["x-kumi-widget"];
    } else if (type === "boolean") {
      if (f.default !== undefined && typeof f.default !== "boolean") f.default = f.default === "true" ? true : f.default === "false" ? false : undefined;
    } else {
      const items = isObj(f0.items) ? f0.items : null;
      const en = fixEnum(items?.enum ?? f0.enum);
      const one = fixOptions(items?.oneOf ?? f0.oneOf);
      if (!en && !one) return null;
      f.items = { ...(en ? { enum: en } : {}), ...(one ? { oneOf: one } : {}) };
      if (f.default !== undefined) f.default = Array.isArray(f.default) ? f.default.map(String) : typeof f.default === "string" ? [f.default] : undefined;
    }
    for (const k of Object.keys(f)) if (f[k] === undefined) delete f[k];
    // 推荐项与 default 对齐：单选只留第一个推荐项并设为 default；多选的 default 就是推荐的那一组
    const opts = (type === "array" ? (f.items as Record<string, unknown>).oneOf : f.oneOf) as Record<string, unknown>[] | undefined;
    const rec = (opts ?? []).filter((o) => o["x-kumi-recommended"] === true);
    if (rec.length && type === "string") {
      for (const o of rec.slice(1)) delete o["x-kumi-recommended"];
      f.default = rec[0].const;
    } else if (rec.length && type === "array") f.default = rec.map((o) => o.const);
    properties[key] = f;
  }
  const out: Record<string, unknown> = { type: "object", properties };
  for (const k of ["title", "description", "required", "x-kumi-order", "x-kumi-step"]) if (input[k] !== undefined) out[k] = input[k];
  if (DECISION_KINDS.includes(input["x-kumi-kind"] as DecisionKind)) out["x-kumi-kind"] = input["x-kumi-kind"];
  if (input["x-kumi-accept-recommended"] === true) out["x-kumi-accept-recommended"] = true;
  const r = normalizeFormSchema(out);
  return r.ok ? r.schema : null;
}

/** 推荐项不合规时的原因（源文案，参数 key）与改法（给模型看）：单选最多一个且要同时是 default；多选的推荐项就是 default 那一组 */
function recommendedProblem(f: FormField): { message: string; hint: string } | null {
  const opts = f.type === "array" ? optionsOf(f.items) : f.type === "string" ? optionsOf(f) : null;
  const rec = (opts ?? []).filter((o) => o["x-kumi-recommended"] === true).map((o) => o.const);
  if (!rec.length) return null;
  if (f.type === "string") {
    // i18n-ignore：给模型看的修改说明（以下同）
    if (rec.length > 1) return { message: msg("字段「{key}」最多一个推荐项"), hint: `单选题只能有一个选项写 "x-kumi-recommended": true，现在有 ${rec.length} 个（${rec.join("、")}）；其余的去掉这个键。` };
    if (f.default !== rec[0]) return { message: msg("字段「{key}」的推荐项要同时是默认值（default）"), hint: `推荐项是 ${JSON.stringify(rec[0])}，把 "default" 也写成 ${JSON.stringify(rec[0])}（现在是 ${JSON.stringify(f.default ?? null)}）。` };
    return null;
  }
  const def = f.type === "array" && Array.isArray(f.default) ? f.default : [];
  if (def.length !== rec.length || rec.some((x) => !def.includes(x)))
    return { message: msg("字段「{key}」的推荐项要同时是默认值（default）"), hint: `多选题的 "default" 要正好是标了推荐的那几项：写成 ${JSON.stringify(rec)}（现在是 ${JSON.stringify(f.default ?? null)}）。` };
  return null;
}

/** 一题的推荐值：单选是那一项，多选是推荐的那一组；没有推荐项时 undefined */
export function recommendedOf(f: FormField): string | string[] | undefined {
  const opts = f.type === "array" ? optionsOf(f.items) : f.type === "string" ? optionsOf(f) : null;
  const rec = (opts ?? []).filter((o) => o["x-kumi-recommended"] === true).map((o) => o.const);
  if (!rec.length) return undefined;
  return f.type === "array" ? rec : rec[0];
}

/** 全部按推荐：每个有推荐项的题填推荐值（其余不动） */
export function recommendedValues(schema: FormSchema): FormValues {
  const out: FormValues = {};
  for (const key of formFieldKeys(schema)) {
    const r = recommendedOf(schema.properties[key]);
    if (r !== undefined) out[key] = Array.isArray(r) ? [...r] : r;
  }
  return out;
}

/**
 * 存回答：标了「先按推荐，之后再看」的题，值换成推荐值，题名记进 PENDING_KEY（只认有推荐项的题）。
 * 没有待定的题时原样返回。
 */
export function withPending(schema: FormSchema, values: FormValues, pending: string[] | undefined): Record<string, FormValue | string[]> {
  const keys = [...new Set(pending ?? [])].filter((k) => k in schema.properties && recommendedOf(schema.properties[k]) !== undefined);
  if (!keys.length) return { ...values };
  const out: Record<string, FormValue | string[]> = { ...values };
  for (const k of keys) {
    const r = recommendedOf(schema.properties[k])!;
    out[k] = Array.isArray(r) ? [...r] : r;
  }
  out[PENDING_KEY] = keys;
  return out;
}

/** 读回答：把待定的题名拆出来 */
export function splitPending(stored: Record<string, unknown>): { values: FormValues; pending: string[] } {
  const { [PENDING_KEY]: raw, ...values } = stored;
  const pending = Array.isArray(raw) ? raw.filter((k): k is string => typeof k === "string") : [];
  return { values: values as FormValues, pending };
}

/**
 * 字段标题自己已经写了「可选」（「（可选）」「(optional)」「（任意）」「（选填）」结尾）：界面不再加一个（第三轮走查，
 * ask_user 的「禁用词 / 品牌要求（可选）（可选）」）。工具说明也让模型不要这样写。
 */
export function hasOptionalMark(title: string): boolean {
  return /[（(]\s*(可选|选填|非必填|任意|optional)\s*[)）]\s*$/i.test(title);
}

/**
 * 推荐理由开头把推荐项的名字又写了一遍（「推荐「X」：…」「Recomendado: X — …」「X：…」，真实模型走查 10、审计 #111）：
 * 界面自己写推荐的是哪一项，理由里只留「为什么」。只认推荐项自己的 title / const（结构），不认任何语言的「推荐」字样：
 * 名字前面最多 24 个字符（那门语言的「推荐」），名字后面紧跟分隔符才去掉；去完是空的就保留原文。
 */
export function reasonWithoutOptionEcho(reason: string | undefined, option: Pick<FormOption, "const" | "title"> | undefined): string | undefined {
  if (!reason || !option) return reason;
  const names = [option.title, option.const].filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!names.length) return reason;
  const echo = new RegExp(`^\\s*[^\\n]{0,24}?(?:${names.join("|")})\\s*[」』"”'’»)）\\]]?\\s*[：:·,，;；\\-–—]\\s*`, "u");
  let out = reason;
  for (let i = 0; i < 3; i++) {
    const next = out.replace(echo, "");
    if (next === out || !next.trim()) break;
    out = next;
  }
  return out.trim() || reason;
}

/** 字段按显示顺序（x-kumi-order 在前，其余按 properties 的顺序） */
export function formFieldKeys(schema: FormSchema): string[] {
  const keys = Object.keys(schema.properties ?? {});
  const order = (schema["x-kumi-order"] ?? []).filter((k) => keys.includes(k));
  return [...new Set([...order, ...keys])];
}

/** 每个字段的默认值（没有 default 的：开关 false、多选空数组、其余不填） */
export function defaultsOf(schema: FormSchema): FormValues {
  const out: FormValues = {};
  for (const key of formFieldKeys(schema)) {
    const f = schema.properties[key];
    if (f.default !== undefined) out[key] = Array.isArray(f.default) ? [...f.default] : f.default;
    else if (f.type === "boolean") out[key] = false;
    else if (f.type === "array") out[key] = [];
  }
  return out;
}

const empty = (v: FormValue) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length);

/** 数字字段的文字转数字（允许千分位逗号、首尾空白）；不是数字时 NaN */
export const parseNumber = (v: FormValue): number => (typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.trim().replace(/,/g, "")) : NaN);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

/** 逐字段校验：返回有问题的字段与原因（源文案）；没有问题时是空对象 */
export function validateFormValues(schema: FormSchema, values: FormValues): Record<string, FormError> {
  const errors: Record<string, FormError> = {};
  const required = new Set(schema.required ?? []);
  for (const key of formFieldKeys(schema)) {
    const f = schema.properties[key];
    const v = values[key];
    const set = (message: string, params?: Record<string, string | number>) => (errors[key] = { message, ...(params ? { params } : {}) });
    if (f.type === "boolean") {
      if (v !== undefined && typeof v !== "boolean") set(msg("请选择是或否"));
      continue;
    }
    if (empty(v)) {
      if (required.has(key)) set(f.type === "array" || (f.type === "string" && optionsOf(f)) ? msg("请选择{label}") : msg("请填写{label}"), { label: f.title || key });
      continue;
    }
    if (f.type === "array") {
      const list = Array.isArray(v) ? v : [];
      const allowed = new Set((optionsOf(f.items) ?? []).map((o) => o.const));
      if (!Array.isArray(v) || list.some((x) => !allowed.has(x))) set(msg("请从选项里选"));
      else if (f.uniqueItems && new Set(list).size !== list.length) set(msg("选项不能重复"));
      else if (f.minItems !== undefined && list.length < f.minItems) set(msg("至少选 {n} 项"), { n: f.minItems });
      else if (f.maxItems !== undefined && list.length > f.maxItems) set(msg("最多选 {n} 项"), { n: f.maxItems });
      continue;
    }
    if (f.type === "number" || f.type === "integer") {
      const n = parseNumber(v);
      if (!Number.isFinite(n)) set(msg("请输入数字"));
      else if (f.type === "integer" && !Number.isInteger(n)) set(msg("请输入整数"));
      else if (f.minimum !== undefined && n < f.minimum) set(msg("不能小于 {n}"), { n: f.minimum });
      else if (f.maximum !== undefined && n > f.maximum) set(msg("不能大于 {n}"), { n: f.maximum });
      else if (f.multipleOf && Math.abs(n / f.multipleOf - Math.round(n / f.multipleOf)) > 1e-9) set(msg("要是 {n} 的整数倍"), { n: f.multipleOf });
      continue;
    }
    const sf = f as StringField;
    const text = typeof v === "string" ? v : String(v);
    const opts = optionsOf(sf);
    if (opts) {
      const other = otherOptionOf(opts);
      // 「自己填」：选了它却没填文字要提示；填了的文字就是回答
      if (other && text === other.const) set(msg("请填写{label}"), { label: other.title || other.const });
      else if (!opts.some((o) => o.const === text) && !(other && text.trim() && Array.from(text.trim()).length <= OTHER_MAX)) set(msg("请从选项里选"));
      continue;
    }
    const len = Array.from(text.trim()).length;
    if (sf.minLength !== undefined && len < sf.minLength) set(msg("至少 {n} 个字"), { n: sf.minLength });
    else if (sf.maxLength !== undefined && len > sf.maxLength) set(msg("最多 {n} 个字（现在 {len} 个）"), { n: sf.maxLength, len });
    else if (sf.format === "email" && !EMAIL.test(text.trim())) set(msg("请输入邮箱地址"));
    else if (sf.format === "uri" && !/^https?:\/\/\S+$/i.test(text.trim())) set(msg("请输入以 http:// 或 https:// 开头的链接"));
    else if (sf.format === "date" && !DATE.test(text.trim())) set(msg("请选择日期"));
    else if (sf.format === "date-time" && !DATE_TIME.test(text.trim())) set(msg("请选择日期和时间"));
    else if (sf.pattern && !new RegExp(sf.pattern, "u").test(text)) set(msg("格式不对"));
  }
  return errors;
}

/** 提交用的值：数字字段转成数字，文字去首尾空白（多行文本保留内部换行），空的非必填字段去掉 */
export function coerceFormValues(schema: FormSchema, values: FormValues): FormValues {
  const out: FormValues = {};
  for (const key of formFieldKeys(schema)) {
    const f = schema.properties[key];
    const v = values[key];
    if (f.type === "boolean") out[key] = v === true;
    else if (empty(v)) continue;
    else if (f.type === "number" || f.type === "integer") out[key] = parseNumber(v);
    else if (f.type === "array") out[key] = Array.isArray(v) ? [...v] : [];
    else out[key] = typeof v === "string" ? v.trim() : String(v);
  }
  return out;
}
