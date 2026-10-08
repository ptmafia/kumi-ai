/**
 * 试调用的参数表单（K-11）：按动作的 input（JSON Schema）生成表单——string / number / integer / boolean / enum
 * 与元素是简单类型的数组成为控件，对象、对象数组等复杂类型保留 JSON 输入；标签用 description，必填（含路径参数）标星。
 * 表单值一律是字符串（boolean 是 "" / "true" / "false"，数组每行一项），与 JSON 文本可以互相转换。
 */
import type { IntegrationAction } from "../../../../shared/types";
import { t } from "@/lib/i18n";
import { actionParams } from "./model";

type ActionShape = Pick<IntegrationAction, "path" | "method" | "input" | "query">;
export type FieldKind = "string" | "number" | "integer" | "boolean" | "enum" | "list" | "json";
export type FormField = {
  name: string;
  /** 给人看的标签：schema 的 title / description，没有时是参数名 */
  label: string;
  /** label 用了 description 以外的东西时，description 作为说明 */
  help: string;
  kind: FieldKind;
  required: boolean;
  options?: string[];
  /** list 的元素类型 */
  itemType?: "string" | "number" | "integer" | "boolean";
};
export type FormValues = Record<string, string>;

const SIMPLE = new Set(["string", "number", "integer", "boolean"]);
const typeOf = (s: any): string => (Array.isArray(s?.type) ? (s.type.find((x: string) => x !== "null") ?? "") : String(s?.type ?? ""));
const props = (a: ActionShape) => (a.input?.properties ?? {}) as Record<string, any>;

function kindOf(s: any): Pick<FormField, "kind" | "options" | "itemType"> {
  if (Array.isArray(s?.enum) && s.enum.length && s.enum.every((v: unknown) => typeof v === "string")) return { kind: "enum", options: s.enum };
  const type = typeOf(s);
  if (type === "string" || type === "number" || type === "integer" || type === "boolean") return { kind: type };
  if (type === "array") {
    const item = typeOf(s?.items);
    if (SIMPLE.has(item) && !Array.isArray(s?.items?.enum)) return { kind: "list", itemType: item as FormField["itemType"] };
  }
  // 没写类型的按字符串（服务端同样不校验）；对象、对象数组、组合类型保留 JSON
  return type ? { kind: "json" } : { kind: "string" };
}

export function formFields(a: ActionShape): FormField[] {
  const p = props(a);
  return actionParams(a).map((x) => {
    const s = p[x.name] ?? {};
    const title = typeof s.title === "string" ? s.title.trim() : "";
    const description = typeof s.description === "string" ? s.description.trim() : "";
    const label = title || description || x.name;
    return { name: x.name, label, help: label === description ? "" : description, required: x.required, ...kindOf(s) };
  });
}

function toText(f: FormField, v: unknown): string {
  if (v === undefined || v === null) return "";
  if (f.kind === "list" && Array.isArray(v)) return v.map((x) => String(x)).join("\n");
  if (f.kind === "json") return JSON.stringify(v, null, 2);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** JSON 对象 → 表单值（切回表单时用） */
export function formFromInput(a: ActionShape, input: Record<string, unknown>): FormValues {
  const out: FormValues = {};
  for (const f of formFields(a)) out[f.name] = toText(f, input[f.name]);
  return out;
}

/** 刚选中动作时的表单：有 default 的填 default，必填的 enum 取第一个，其余留空 */
export function initialForm(a: ActionShape): FormValues {
  const p = props(a);
  const out: FormValues = {};
  for (const f of formFields(a)) {
    const s = p[f.name] ?? {};
    out[f.name] = "default" in s ? toText(f, s.default) : f.required && f.kind === "enum" ? (f.options?.[0] ?? "") : "";
  }
  return out;
}

function scalar(type: string, raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  if (type === "integer") return /^-?\d+$/.test(raw) ? { ok: true, value: Number(raw) } : { ok: false, error: t("请输入整数") };
  if (type === "number") return raw !== "" && Number.isFinite(Number(raw)) ? { ok: true, value: Number(raw) } : { ok: false, error: t("请输入数字") };
  if (type === "boolean") return raw === "true" || raw === "false" ? { ok: true, value: raw === "true" } : { ok: false, error: t("请选择是或否") };
  return { ok: true, value: raw };
}

/**
 * 表单值 → 调用参数：按类型转换，空的可选参数不传，必填缺了、格式不对逐项报错。
 * base：切换前的 JSON 参数——表单里没有的键原样保留（模型或别人写进去的额外参数不会在切换时丢掉）。
 */
export function inputFromForm(
  a: ActionShape,
  values: FormValues,
  base: Record<string, unknown> = {},
): { ok: true; value: Record<string, unknown> } | { ok: false; errors: Record<string, string> } {
  const fields = formFields(a);
  const known = new Set(fields.map((f) => f.name));
  const value: Record<string, unknown> = Object.fromEntries(Object.entries(base).filter(([k]) => !known.has(k)));
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const raw = values[f.name] ?? "";
    const blank = f.kind === "list" ? !raw.split("\n").some((l) => l.trim()) : f.kind === "string" ? raw === "" : raw.trim() === "";
    if (blank) {
      if (f.required) errors[f.name] = t("请填写这一项");
      continue;
    }
    if (f.kind === "json") {
      try {
        value[f.name] = JSON.parse(raw);
      } catch (e) {
        errors[f.name] = t("不是有效的 JSON：{error}", { error: (e as Error).message });
      }
      continue;
    }
    if (f.kind === "list") {
      const items: unknown[] = [];
      for (const line of raw.split("\n").map((l) => l.trim()).filter(Boolean)) {
        const r = scalar(f.itemType ?? "string", line);
        if (!r.ok) {
          errors[f.name] = r.error;
          break;
        }
        items.push(r.value);
      }
      if (!errors[f.name]) value[f.name] = items;
      continue;
    }
    const r = scalar(f.kind === "enum" ? "string" : f.kind, f.kind === "string" ? raw : raw.trim());
    if (r.ok) value[f.name] = r.value;
    else errors[f.name] = r.error;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value };
}

/** 试调用结果的第一句：成功 / 失败（常见状态说成人话，状态码放括号里给技术同事） */
export function resultHeadline(out: { ok: boolean; status: number; data: unknown }): { tone: "ok" | "err"; text: string } {
  if (out.ok) return { tone: "ok", text: Array.isArray(out.data) ? t("成功，返回 {n} 条数据", { n: out.data.length }) : t("成功") };
  const status = out.status;
  const text =
    status === 401
      ? t("失败：凭据无效或已过期（{status}）", { status })
      : status === 403
        ? t("失败：没有权限（{status}）", { status })
        : status === 404
          ? t("失败：找不到（{status}）", { status })
          : status === 429
            ? t("失败：调用太频繁，请稍后重试（{status}）", { status })
            : t("失败（{status}）", { status });
  return { tone: "err", text };
}
