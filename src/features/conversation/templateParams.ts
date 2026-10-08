/**
 * 提示词模板的参数：从正文里的占位符推出要填哪些参数（$1…$N 按位置；$ARGUMENTS、$@、${@:N} 取全部 / 余下的参数），
 * 配置里的 params 给每个位置起名字、写说明、标必填或给选项。转成通用表单 schema（shared/schema-form.ts，src/components/SchemaForm.tsx 渲染），
 * 填好后转成参数数组；输入框里仍是「/模板名 参数…」的写法（quoteArgs），手打与表单互通。纯函数，tests/template-params.test.ts。
 */
import type { PromptTemplateConfig } from "../../../shared/types";
import type { FormField, FormSchema, FormValues } from "../../../shared/schema-form.ts";
import { t } from "@/lib/i18n";

type Tpl = Pick<PromptTemplateConfig, "content" | "params"> & { name?: string };

/** 正文里用到的最大位置参数，与是否取全部 / 余下的参数 */
export function templateSlots(content: string): { positions: number; rest: boolean } {
  let positions = 0;
  for (const m of content.matchAll(/\$(\d+)/g)) positions = Math.max(positions, Number(m[1]));
  // ${@:N}：从第 N 个开始的参数，N 之前的按位置填
  let rest = /\$ARGUMENTS|\$@(?!:)/.test(content);
  for (const m of content.matchAll(/\$\{@:(\d+)(?::\d+)?\}/g)) {
    rest = true;
    positions = Math.max(positions, Number(m[1]) - 1);
  }
  return { positions: Math.min(positions, 20), rest };
}

/** 模板的参数表单；不需要参数时 null */
export function templateSchema(tpl: Tpl): FormSchema | null {
  const { positions, rest } = templateSlots(tpl.content);
  const declared = tpl.params ?? [];
  const n = Math.max(positions, rest ? 0 : declared.length);
  if (!n && !rest) return null;
  const properties: Record<string, FormField> = {};
  const required: string[] = [];
  for (let i = 0; i < n; i++) {
    const p = declared[i];
    const key = `a${i + 1}`;
    properties[key] = {
      type: "string",
      title: p?.name?.trim() || t("参数 {n}", { n: i + 1 }),
      ...(p?.description?.trim() ? { description: p.description.trim() } : {}),
      ...(p?.options?.length ? { enum: p.options } : {}),
    };
    if (p?.required !== false) required.push(key);
  }
  if (rest) {
    properties.rest = n
      ? { type: "string", "x-kumi-widget": "textarea", title: t("补充内容") }
      : { type: "string", "x-kumi-widget": "textarea", title: declared[0]?.name?.trim() || t("内容"), ...(declared[0]?.description?.trim() ? { description: declared[0].description.trim() } : {}) };
    if (!n && declared[0]?.required !== false) required.push("rest");
  }
  return { type: "object", properties, required };
}

/** 表单值 → 参数数组：中间空着的保留空位，末尾空的去掉 */
export function argsFromForm(tpl: Tpl, values: Partial<FormValues>): string[] {
  const { positions, rest } = templateSlots(tpl.content);
  const n = Math.max(positions, rest ? 0 : (tpl.params ?? []).length);
  const args: string[] = [];
  for (let i = 0; i < n; i++) args.push(String(values[`a${i + 1}`] ?? "").trim());
  const extra = rest ? String(values.rest ?? "").trim() : "";
  if (extra) args.push(extra);
  while (args.length && !args[args.length - 1]) args.pop();
  return args;
}

/** 参数数组 → 表单初始值（手打过参数再打开表单时用） */
export function formFromArgs(tpl: Tpl, args: string[]): Record<string, string> {
  const { positions, rest } = templateSlots(tpl.content);
  const n = Math.max(positions, rest ? 0 : (tpl.params ?? []).length);
  const out: Record<string, string> = {};
  for (let i = 0; i < n; i++) if (args[i] !== undefined) out[`a${i + 1}`] = args[i];
  if (rest && args.length > n) out.rest = args.slice(n).join(" ");
  return out;
}

/** 参数数组 → 输入框里的文字：含空白、引号或为空的加引号（与 splitArgs 互逆；同时含两种引号的把双引号换成全角） */
export function quoteArgs(args: string[]): string {
  return args
    .map((a) => {
      if (a && !/[\s"']/.test(a)) return a;
      if (!a.includes('"')) return `"${a}"`;
      if (!a.includes("'")) return `'${a}'`;
      // i18n-ignore：全角引号是替换字符，不是界面文案
      return `"${a.replace(/"/g, "＂")}"`;
    })
    .join(" ");
}
