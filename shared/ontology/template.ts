/**
 * 来源绑定 input 的模板（计划 §A.3）：只认这几类变量，不执行表达式。
 *   {{setting.<k>}}  {{range.from}}  {{range.to}}  {{object.<p>}}  {{params.<p>}}  {{page.size}}  {{value}}（下推筛选的 template）
 * 整个字符串就是一个 {{x}} 时保留原类型（数字还是数字）；嵌在文字里时按文字拼接。
 * 变量没有值时抛 ExprError：调用参数不完整时宁可不调，也不把空值发给平台。
 */
import { msg } from "../i18n/index.ts";
import { ExprError, type ExprIssue } from "./expr.ts";

export type TemplateContext = {
  setting?: Record<string, unknown>;
  range?: { from: string; to: string };
  object?: Record<string, unknown>;
  params?: Record<string, unknown>;
  page?: { size?: number };
  value?: unknown;
};

const VAR = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\s*\}\}/g;
const WHOLE = /^\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\s*\}\}$/;
const KEYED = new Set(["setting", "object", "params"]);

/** 变量名合法吗（setting.x、range.from / to、object.x、params.x、page.size、value） */
export function isTemplateVar(name: string): boolean {
  const [root, key, ...rest] = name.split(".");
  if (rest.length) return false;
  if (KEYED.has(root)) return !!key;
  if (root === "range") return key === "from" || key === "to";
  if (root === "page") return key === "size";
  return root === "value" && key === undefined;
}

function lookup(name: string, ctx: TemplateContext): unknown {
  if (!isTemplateVar(name)) throw new ExprError(msg("不认识的模板变量「{name}」"), { name });
  const [root, key] = name.split(".");
  let v: unknown;
  if (root === "value") v = ctx.value;
  else if (root === "range") v = ctx.range?.[key as "from" | "to"];
  else if (root === "page") v = ctx.page?.size;
  else v = (ctx[root as "setting" | "object" | "params"] as Record<string, unknown> | undefined)?.[key];
  if (v === undefined || v === null || v === "") throw new ExprError(msg("「{name}」没有值，没法填进调用参数"), { name });
  return v;
}

/** 渲染一个字符串 */
export function renderString(s: string, ctx: TemplateContext): unknown {
  const whole = WHOLE.exec(s);
  if (whole) return lookup(whole[1], ctx);
  return s.replace(VAR, (_, name: string) => {
    const v = lookup(name, ctx);
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  });
}

/** 渲染 input：深拷贝，字符串里的 {{x}} 换成值；对象键不渲染 */
export function renderInput<T>(input: T, ctx: TemplateContext): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return v.includes("{{") ? renderString(v, ctx) : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(input) as T;
}

/** input 里用到的全部变量（去重，按出现顺序）：发布检查、「需要先填哪些设置」用 */
export function templateVars(input: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === "string") for (const m of v.matchAll(VAR)) out.add(m[1]);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(input);
  return [...out];
}

/** 定义校验：不认识的变量、没闭合的 {{ */
export function checkTemplate(input: unknown, allowed?: (name: string) => boolean): ExprIssue[] {
  const issues: ExprIssue[] = [];
  for (const name of templateVars(input)) {
    if (!isTemplateVar(name) || (allowed && !allowed(name))) issues.push({ message: msg("不认识的模板变量「{name}」"), params: { name } });
  }
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      if (v.replace(VAR, "").includes("{{")) issues.push({ message: msg("模板写得不对：{text}"), params: { text: v.slice(0, 60) } });
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(input);
  return issues;
}
