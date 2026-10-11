// 表单 schema 的子集与校验（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.2）：服务端（ask_user 等工具的参数、
// 回答的校验）与前端（src/components/SchemaForm.tsx、输入框的模板参数表单）共用这一份。
//
// 子集与 MCP elicitation 的 requestedSchema 对齐：扁平 object，属性是原始类型；再加少量 Kumi 扩展（x-kumi-*）。
// 不认识的关键字一律拒绝（嵌套 object、$ref、anyOf、if/then……）：表单越复杂，模型越容易出错，用户也越难填。
// 错误文案用 msg() 写源文案，调用方按语言翻译（前端 t()，服务端 translate()）。
import { msg } from "./i18n/index.ts";

/**
 * 选项。选择题扩展（计划 M2-6，设计 §3.5）：description 是选项下方的一行说明（放用他们自己的数据算出的数字，≤ 300 字）；
 * x-kumi-recommended 标推荐项（单选最多一个，且必须同时是 default；多选的推荐项就是 default 那一组）。
 */
export type FormOption = { const: string; title?: string; description?: string; "x-kumi-image"?: string; "x-kumi-recommended"?: true };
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
};

/** 表单里的值：数字字段在输入过程中可以是文字（"1."），提交时由 coerceFormValues 转成数字 */
export type FormValue = string | number | boolean | string[] | undefined;
export type FormValues = Record<string, FormValue>;
/** 一条错误：message 是源文案（msg），params 是插值参数 */
export type FormError = { message: string; params?: Record<string, string | number> };

export const FORM_SCHEMA_MAX_BYTES = 8 * 1024;
export const FORM_MAX_FIELDS = 12;
export const OPTION_DESCRIPTION_MAX = 300;
export const REASON_MAX = 200;
/** 回答里记「先按推荐，之后再看」的题（字段名不能以 x-kumi- 开头，所以不会和字段冲突） */
export const PENDING_KEY = "x-kumi-pending";

const COMMON_KEYS = ["type", "title", "description", "default"];
const KEYS: Record<FormField["type"], string[]> = {
  string: [...COMMON_KEYS, "minLength", "maxLength", "pattern", "format", "enum", "oneOf", "x-kumi-widget", "x-kumi-reason"],
  number: [...COMMON_KEYS, "minimum", "maximum", "multipleOf", "x-kumi-unit", "x-kumi-widget"],
  integer: [...COMMON_KEYS, "minimum", "maximum", "multipleOf", "x-kumi-unit", "x-kumi-widget"],
  boolean: COMMON_KEYS,
  array: [...COMMON_KEYS, "items", "minItems", "maxItems", "uniqueItems", "x-kumi-reason"],
};
const TOP_KEYS = ["type", "title", "description", "properties", "required", "x-kumi-order", "x-kumi-accept-recommended", "x-kumi-step", "$schema"];
const OPTION_KEYS = ["const", "title", "description", "x-kumi-image", "x-kumi-recommended"];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);

/**
 * 选项的毛病（没有时 null）：写清是哪一题、第几个 / 哪个选项、哪个键，以及怎么改（参数 key、n、option、kw）。
 * "x-kumi-recommended": false 当作没写（normalizeFormSchema 会去掉它）。
 */
function optionsProblem(v: unknown, key: string): FormError | null {
  if (v === undefined) return null;
  if (!Array.isArray(v) || !v.length || v.length > 50) return { message: msg("字段「{key}」的 oneOf 要是 1–50 个选项的数组，每个选项写成 {\"const\": \"值\", \"title\": \"显示名\"}"), params: { key } };
  for (const [i, o] of v.entries()) {
    const n = i + 1;
    if (!isObj(o)) return { message: msg("字段「{key}」的第 {n} 个选项要写成 {\"const\": \"值\", \"title\": \"显示名\"}"), params: { key, n } };
    if (typeof o.const !== "string" || !o.const) return { message: msg("字段「{key}」的第 {n} 个选项缺 const（选项的值，要是文字）"), params: { key, n } };
    const option = typeof o.title === "string" && o.title ? o.title : o.const;
    for (const k of Object.keys(o))
      if (!OPTION_KEYS.includes(k)) return { message: msg("字段「{key}」的选项「{option}」不支持「{kw}」：选项只能有 const、title、description、x-kumi-image、x-kumi-recommended，去掉「{kw}」"), params: { key, option, kw: k } };
    if (o.title !== undefined && !str(o.title, 200)) return { message: msg("字段「{key}」的选项「{option}」的 title 要是文字，最多 200 字"), params: { key, option } };
    if (o.description !== undefined && !str(o.description, OPTION_DESCRIPTION_MAX)) return { message: msg("字段「{key}」的选项「{option}」的 description 要是文字，最多 {max} 字"), params: { key, option, max: OPTION_DESCRIPTION_MAX } };
    const rec = o["x-kumi-recommended"];
    if (rec !== undefined && rec !== true && rec !== false) return { message: msg("字段「{key}」的选项「{option}」的 x-kumi-recommended 只能写 true（推荐项），其他选项不写"), params: { key, option } };
  }
  return null;
}
/** 去掉 "x-kumi-recommended": false（当作没写） */
const cleanOptions = (v: FormOption[] | undefined): FormOption[] | undefined =>
  v?.map((o) => {
    if ((o as Record<string, unknown>)["x-kumi-recommended"] !== false) return o;
    const { "x-kumi-recommended": _r, ...rest } = o as Record<string, unknown>;
    return rest as FormOption;
  });
const badEnum = (v: unknown) => v !== undefined && (!Array.isArray(v) || !v.length || v.length > 50 || v.some((x) => typeof x !== "string"));

/** 选项（enum 或 oneOf）：值与显示名 */
export function optionsOf(f: { enum?: string[]; oneOf?: FormOption[] }): FormOption[] | null {
  if (f.oneOf?.length) return f.oneOf;
  if (f.enum?.length) return f.enum.map((v) => ({ const: v }));
  return null;
}

/**
 * 检查并规范化一份表单 schema：不认识的关键字、嵌套、超过 12 个字段、超过 8 KB 都拒绝。
 * 通过时返回规范化后的子集（字段按 x-kumi-order 排好，required 只留存在的字段）。
 */
export function normalizeFormSchema(raw: unknown): { ok: true; schema: FormSchema } | { ok: false; error: FormError } {
  const fail = (message: string, params?: Record<string, string | number>) => ({ ok: false as const, error: { message, ...(params ? { params } : {}) } });
  let size = 0;
  try {
    size = new TextEncoder().encode(JSON.stringify(raw)).length;
  } catch {
    return fail(msg("表单格式不对"));
  }
  if (size > FORM_SCHEMA_MAX_BYTES) return fail(msg("表单定义不能超过 {kb} KB"), { kb: FORM_SCHEMA_MAX_BYTES / 1024 });
  if (!isObj(raw) || raw.type !== "object" || !isObj(raw.properties)) return fail(msg("表单要是一个 object，字段写在 properties 里"));
  for (const k of Object.keys(raw)) if (!TOP_KEYS.includes(k)) return fail(msg("表单不支持「{key}」"), { key: k });
  const entries = Object.entries(raw.properties);
  if (!entries.length) return fail(msg("表单至少要有一个字段"));
  if (entries.length > FORM_MAX_FIELDS) return fail(msg("表单最多 {n} 个字段"), { n: FORM_MAX_FIELDS });
  const step = raw["x-kumi-step"];
  if (step !== undefined && (typeof step !== "number" || !Number.isInteger(step) || step < 1 || step > 11)) return fail(msg("表单的步骤要是 1–11 的整数"));
  if (raw["x-kumi-accept-recommended"] !== undefined && raw["x-kumi-accept-recommended"] !== true) return fail(msg("表单不支持「{key}」"), { key: "x-kumi-accept-recommended" });
  const properties: Record<string, FormField> = {};
  for (const [key, f] of entries) {
    if (!/^[A-Za-z0-9_\-.\u0080-￿]{1,64}$/.test(key) || key.startsWith("x-kumi-")) return fail(msg("字段名「{key}」不合法"), { key });
    if (!isObj(f) || typeof f.type !== "string" || !(f.type in KEYS)) return fail(msg("字段「{key}」的类型不支持"), { key });
    const type = f.type as FormField["type"];
    for (const k of Object.keys(f)) if (!KEYS[type].includes(k)) return fail(msg("字段「{key}」不支持「{kw}」"), { key, kw: k });
    if ((f.title !== undefined && !str(f.title, 200)) || (f.description !== undefined && !str(f.description, 1000))) return fail(msg("字段「{key}」的标题或说明太长"), { key });
    if (f["x-kumi-reason"] !== undefined && !str(f["x-kumi-reason"], REASON_MAX)) return fail(msg("字段「{key}」的推荐理由太长（最多 {n} 个字）"), { key, n: REASON_MAX });
    if (type === "string") {
      if (badEnum(f.enum)) return fail(msg("字段「{key}」的 enum 要是 1–50 个文字的数组"), { key });
      const op = optionsProblem(f.oneOf, key);
      if (op) return { ok: false as const, error: op };
      if (f.format !== undefined && !["date", "date-time", "email", "uri"].includes(String(f.format))) return fail(msg("字段「{key}」的格式不支持"), { key });
      if (f["x-kumi-widget"] !== undefined && !["textarea", "choice"].includes(String(f["x-kumi-widget"]))) return fail(msg("字段「{key}」的控件不支持"), { key });
      if (f.pattern !== undefined) {
        try {
          new RegExp(String(f.pattern), "u");
        } catch {
          return fail(msg("字段「{key}」的格式规则不对"), { key });
        }
      }
      if (f.default !== undefined && typeof f.default !== "string") return fail(msg("字段「{key}」的默认值类型不对"), { key });
    } else if (type === "number" || type === "integer") {
      for (const k of ["minimum", "maximum", "multipleOf", "default"]) if (f[k] !== undefined && !num(f[k])) return fail(msg("字段「{key}」的「{kw}」要是数字"), { key, kw: k });
      if (f["x-kumi-widget"] === "slider" && (!num(f.minimum) || !num(f.maximum))) return fail(msg("字段「{key}」用滑杆时要有最小值和最大值"), { key });
      if (f["x-kumi-widget"] !== undefined && f["x-kumi-widget"] !== "slider") return fail(msg("字段「{key}」的控件不支持"), { key });
    } else if (type === "boolean") {
      if (f.default !== undefined && typeof f.default !== "boolean") return fail(msg("字段「{key}」的默认值类型不对"), { key });
    } else {
      const items = f.items;
      if (!isObj(items) || Object.keys(items).some((k) => !["type", "enum", "oneOf"].includes(k)) || (items.type !== undefined && items.type !== "string") || !(items.enum || items.oneOf) || badEnum(items.enum))
        return fail(msg("字段「{key}」的多选只支持一组文字选项"), { key });
      const op = optionsProblem(items.oneOf, key);
      if (op) return { ok: false as const, error: op };
      if (f.default !== undefined && (!Array.isArray(f.default) || f.default.some((x) => typeof x !== "string"))) return fail(msg("字段「{key}」的默认值类型不对"), { key });
    }
    const field = (type === "string" && f.oneOf ? { ...f, oneOf: cleanOptions(f.oneOf as FormOption[]) } : type === "array" ? { ...f, items: { ...(f.items as object), ...((f.items as { oneOf?: FormOption[] }).oneOf ? { oneOf: cleanOptions((f.items as { oneOf: FormOption[] }).oneOf) } : {}) } } : f) as FormField;
    const rec = recommendedProblem(field, key);
    if (rec) return { ok: false as const, error: rec };
    properties[key] = field;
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
    },
  };
}

/** 推荐项不合规时的原因（源文案与参数）：单选最多一个且要同时是 default；多选的推荐项就是 default 那一组 */
function recommendedProblem(f: FormField, key: string): FormError | null {
  const opts = f.type === "array" ? optionsOf(f.items) : f.type === "string" ? optionsOf(f) : null;
  const rec = (opts ?? []).filter((o) => o["x-kumi-recommended"] === true);
  if (!rec.length) return null;
  const names = rec.map((o) => o.title || o.const);
  if (f.type === "string") {
    if (rec.length > 1) return { message: msg("字段「{key}」最多一个推荐项（现在 {options} 都标了）：只在一个选项上写 \"x-kumi-recommended\": true"), params: { key, options: names.join("、") } };
    if (f.default !== rec[0].const) return { message: msg("字段「{key}」的推荐项「{option}」要同时是默认值：把这题的 default 写成 \"{value}\""), params: { key, option: names[0], value: rec[0].const } };
    return null;
  }
  const def = f.type === "array" && Array.isArray(f.default) ? f.default : [];
  const consts = rec.map((o) => o.const);
  if (def.length !== consts.length || consts.some((x) => !def.includes(x)))
    return { message: msg("字段「{key}」的推荐项要同时是默认值：把这题的 default 写成 {value}"), params: { key, value: JSON.stringify(consts) } };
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
      if (!opts.some((o) => o.const === text)) set(msg("请从选项里选"));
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
