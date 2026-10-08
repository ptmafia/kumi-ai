// show_card 参数的结构校验（spec §3.4.1、§3.4.3）。错误写成给模型看的中文（字段路径 + 原因），模型据此改了再调。
// 结构之外的数据核对（数字有没有出处）在 resolve.ts。
import { z } from "zod";
import { CALC_OPS, CARD_TYPES, META_CTAS, type CardSpec } from "./types.ts";
import { CALC_ARITY, MAX_CALC_DEPTH, REF_PATTERN, calcDepth, isCalc, isObject, isPointer, parseNumberLike } from "./values.ts";

export const MAX_CARD_DATA_BYTES = 64 * 1024;
export const MAX_TABLE_ROWS = 200;
export const MAX_CHART_POINTS = 366;

const s = (max: number) => z.string().max(max);
const id = z.string().min(1).max(64);
const https = z
  .string()
  .max(2048)
  .refine((u) => {
    try {
      return new URL(u).protocol === "https:";
    } catch {
      return false;
    }
  }, "要是 https 地址");
const link = z
  .string()
  .max(2048)
  .refine((u) => {
    try {
      return ["https:", "http:"].includes(new URL(u).protocol);
    } catch {
      return false;
    }
  }, "要是 http(s) 地址");

/** 一个 Value 的问题（没问题返回 null）：数字、数字字符串、{ $ref }、{ $calc }（层数在 parseCardSpec 里统一查） */
export function valueError(v: unknown): string | null {
  if (typeof v === "number") return Number.isFinite(v) ? null : "不是有效的数字";
  if (typeof v === "string") return v.length <= 40 && parseNumberLike(v) !== null ? null : `「${v.slice(0, 20)}」不是数字`;
  if (isObject(v) && "$ref" in v) {
    const extra = Object.keys(v).filter((k) => k !== "$ref");
    if (extra.length) return `$ref 旁边不能有别的字段：${extra.join("、")}`;
    return typeof v.$ref === "string" && REF_PATTERN.test(v.$ref) ? null : "$ref 要写成 <toolCallId>#<JSON Pointer>，例如 call_abc#/data/rows/0/spend";
  }
  if (isCalc(v)) {
    const c = v.$calc as Record<string, unknown>;
    if (!(CALC_OPS as readonly string[]).includes(String(c.op))) return `$calc.op 只能是 ${CALC_OPS.join(" / ")}`;
    if (!Array.isArray(c.args)) return "$calc.args 要是数组";
    const op = c.op as keyof typeof CALC_ARITY;
    const a = CALC_ARITY[op];
    if (c.args.length < a.min || (a.max !== undefined && c.args.length > a.max) || c.args.length > 50)
      return `${op} 要 ${a.max === a.min ? a.min : `至少 ${a.min}`} 个参数`;
    for (const x of c.args) {
      const e = valueError(x);
      if (e) return e;
    }
    return null;
  }
  return "要写数字、{ \"$ref\": … } 或 { \"$calc\": … }";
}
const valueSchema = z.unknown().superRefine((v, ctx) => {
  const e = valueError(v);
  if (e) ctx.addIssue({ code: "custom", message: e });
});
const textOrValue = z.unknown().superRefine((v, ctx) => {
  if (typeof v === "string" && v.length <= 200) return;
  const e = valueError(v);
  if (e) ctx.addIssue({ code: "custom", message: e });
});
const cell = z.unknown().superRefine((v, ctx) => {
  if (v === null || typeof v === "boolean" || (typeof v === "string" && v.length <= 2000)) return;
  const e = valueError(v);
  if (e) ctx.addIssue({ code: "custom", message: e });
});
const rowsRef = z.object({ $ref: z.string().regex(REF_PATTERN, "$ref 要写成 <toolCallId>#<JSON Pointer>"), map: z.record(z.string().refine(isPointer, "map 的值要是 JSON Pointer（以 / 开头）")).optional() }).strict();
const rows = (max: number) =>
  z.unknown().superRefine((v, ctx) => {
    if (Array.isArray(v)) {
      if (v.length > max) return void ctx.addIssue({ code: "custom", message: `最多 ${max} 行；更多的数据先用工具的分页 / 筛选参数缩小范围` });
      v.forEach((row, i) => {
        if (!isObject(row)) return void ctx.addIssue({ code: "custom", path: [i], message: "每一行要是对象" });
        for (const [k, x] of Object.entries(row)) {
          const r = cell.safeParse(x);
          if (!r.success) ctx.addIssue({ code: "custom", path: [i, k], message: r.error.issues[0].message });
        }
      });
      return;
    }
    const r = rowsRef.safeParse(v);
    if (!r.success) ctx.addIssue({ code: "custom", message: "rows 要是行数组，或 { \"$ref\": \"call_x#/rows\", \"map\": { 列: \"/字段\" } }" });
  });
const imageError = (v: unknown): string | null => {
  if (isObject(v) && Object.keys(v).length === 1 && typeof v.assetId === "string" && v.assetId.length > 0 && v.assetId.length <= 64) return null;
  if (isObject(v) && Object.keys(v).length === 1 && typeof v.url === "string") {
    try {
      return new URL(v.url).protocol === "https:" && v.url.length <= 2048 ? null : "图片地址要是 https 地址";
    } catch {
      return "图片地址要是 https 地址";
    }
  }
  return "图片要写成 { assetId } 或 { url }（https）";
};
const image = z.unknown().superRefine((v, ctx) => {
  const e = imageError(v);
  if (e) ctx.addIssue({ code: "custom", message: e });
});
const unit = s(40).optional();

const unique = <T>(key: (x: T) => string, what: string) => (list: T[], ctx: z.RefinementCtx) => {
  const seen = new Set<string>();
  for (const x of list) {
    const k = key(x);
    if (seen.has(k)) ctx.addIssue({ code: "custom", message: `${what}「${k}」重复了` });
    seen.add(k);
  }
};

export const CARD_DATA_SCHEMAS = {
  kpi: z
    .object({
      items: z
        .array(
          z
            .object({
              label: s(40),
              value: valueSchema,
              unit,
              compare: z.object({ value: valueSchema, label: s(40) }).strict().optional(),
              goodWhen: z.enum(["up", "down"]).optional(),
            })
            .strict(),
        )
        .min(1)
        .max(6),
    })
    .strict(),
  table: z
    .object({
      columns: z
        .array(
          z
            .object({
              key: s(40).min(1),
              label: s(40),
              type: z.enum(["text", "number", "currency", "percent", "date", "link"]),
              priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
              unit,
            })
            .strict(),
        )
        .min(1)
        .max(12)
        .superRefine(unique((c) => c.key, "列 key")),
      rows: rows(MAX_TABLE_ROWS),
      select: z.enum(["none", "single", "multi"]).optional(),
    })
    .strict(),
  chart: z
    .object({
      kind: z.enum(["line", "bar", "stacked_bar", "donut"]),
      x: z.object({ key: s(40).min(1), label: s(40), type: z.enum(["category", "time"]) }).strict(),
      series: z
        .array(z.object({ key: s(40).min(1), label: s(40) }).strict())
        .min(1)
        .max(8)
        .superRefine(unique((c) => c.key, "系列 key")),
      rows: rows(MAX_CHART_POINTS),
      unit,
    })
    .strict(),
  compare: z
    .object({
      items: z
        .array(
          z
            .object({
              id,
              title: s(80),
              body: s(2000),
              image: image.optional(),
              meta: z.array(z.object({ label: s(40), value: s(200) }).strict()).max(8).optional(),
              tags: z.array(s(30)).max(6).optional(),
            })
            .strict(),
        )
        .min(2)
        .max(12)
        .superRefine(unique((c) => c.id, "id")),
      select: z.enum(["single", "multi"]).optional(),
      score: z.enum(["none", "stars"]).optional(),
    })
    .strict(),
  checklist: z
    .object({
      items: z
        .array(z.object({ id, text: s(300), detail: s(1000).optional(), severity: z.enum(["high", "medium", "low"]).optional() }).strict())
        .min(1)
        .max(50)
        .superRefine(unique((c) => c.id, "id")),
    })
    .strict(),
  timeline: z
    .object({
      items: z
        .array(z.object({ id, start: s(40), end: s(40).optional(), title: s(80), channel: s(40).optional(), status: s(40).optional() }).strict())
        .min(1)
        .max(60)
        .superRefine(unique((c) => c.id, "id")),
    })
    .strict(),
  diff: z.object({ rows: z.array(z.object({ label: s(80), before: textOrValue, after: textOrValue, unit }).strict()).min(1).max(30) }).strict(),
  meta_ad: z
    .object({
      pageName: s(80),
      pageAvatar: image.optional(),
      placement: z.enum(["feed", "story"]),
      primaryText: s(2200),
      headline: s(255).optional(),
      description: s(255).optional(),
      media: z.array(image).min(1).max(10),
      cta: z.enum(META_CTAS),
      linkUrl: link,
      displayUrl: s(200).optional(),
    })
    .strict(),
  google_ad: z
    .object({
      type: z.literal("responsive_search"),
      headlines: z.array(s(90)).min(3, "headlines 要 3–15 条").max(15, "headlines 要 3–15 条"),
      descriptions: z.array(s(180)).min(2, "descriptions 要 2–4 条").max(4, "descriptions 要 2–4 条"),
      finalUrl: link,
      path1: s(30).optional(),
      path2: s(30).optional(),
      sitelinks: z.array(z.object({ text: s(50), url: link, description1: s(70).optional(), description2: s(70).optional() }).strict()).max(8).optional(),
    })
    .strict(),
  email: z
    .object({
      fromName: s(100),
      fromAddress: s(320).min(3),
      subject: s(300),
      preheader: s(300).optional(),
      html: s(200_000).optional(),
      text: s(100_000).optional(),
      recipients: valueSchema.optional(),
      sendAt: s(40).optional(),
    })
    .strict(),
  channel_post: z
    .object({
      platform: s(40),
      account: s(80),
      avatar: image.optional(),
      text: s(5000),
      media: z.array(image).max(10).optional(),
      link: link.optional(),
      scheduledAt: s(40).optional(),
    })
    .strict(),
} as const;

const action = z
  .object({
    id,
    label: s(20).min(1),
    kind: z.enum(["reply", "save", "review", "open"]),
    style: z.enum(["primary", "default"]).optional(),
    requires: z.literal("selection").optional(),
    target: z.union([z.object({ assetId: id }).strict(), z.object({ url: link }).strict()]).optional(),
  })
  .strict()
  .refine((a) => a.kind !== "open" || !!a.target, { message: "kind=open 要写 target（assetId 或 url）", path: ["target"] });

const cardSpecSchema = z
  .object({
    type: z.enum(CARD_TYPES),
    title: s(80).min(1),
    subtitle: s(160).optional(),
    data: z.record(z.unknown()),
    sources: z.array(z.object({ stepId: z.string().min(1).max(200), label: s(80).optional() }).strict()).max(10).optional(),
    actions: z.array(action).max(4).superRefine(unique((a) => a.id, "动作 id")).optional(),
    note: s(300).optional(),
  })
  .strict();

/** zod 的问题写成给模型看的中文 */
function issueMessage(i: z.ZodIssue): string {
  switch (i.code) {
    case "too_small":
      return i.type === "array" ? `至少 ${i.minimum} 项` : i.type === "string" ? (Number(i.minimum) <= 1 ? "不能为空" : `至少 ${i.minimum} 个字符`) : i.message;
    case "too_big":
      return i.type === "array" ? `最多 ${i.maximum} 项` : i.type === "string" ? `最多 ${i.maximum} 个字符` : i.message;
    case "invalid_type":
      return i.received === "undefined" ? "缺少这个字段" : `类型不对（要 ${i.expected}，收到 ${i.received}）`;
    case "invalid_enum_value":
      return `只能是 ${i.options.join(" / ")}`;
    case "invalid_literal":
      return `只能是 ${JSON.stringify(i.expected)}`;
    case "unrecognized_keys":
      return `不认识的字段：${i.keys.join("、")}`;
    case "invalid_union":
      return "格式不对";
    default:
      return i.message;
  }
}

function issueText(issues: z.ZodIssue[]): string {
  return issues
    .slice(0, 6)
    .map((i) => `${i.path.length ? i.path.join(".") + "：" : ""}${issueMessage(i)}`)
    .join("；");
}

/** 数据里 $calc 的最深层数 */
function maxCalcDepth(v: unknown, depth = 0): number {
  if (depth > 40) return 0;
  if (isCalc(v)) return calcDepth(v);
  if (Array.isArray(v)) return Math.max(0, ...v.map((x) => maxCalcDepth(x, depth + 1)));
  if (isObject(v)) return Math.max(0, ...Object.values(v).map((x) => maxCalcDepth(x, depth + 1)));
  return 0;
}

export type ParsedCard = { ok: true; spec: CardSpec } | { ok: false; error: string };

export function parseCardSpec(raw: unknown): ParsedCard {
  const top = cardSpecSchema.safeParse(raw);
  if (!top.success) return { ok: false, error: issueText(top.error.issues) };
  const spec = top.data as CardSpec;
  const bytes = new TextEncoder().encode(JSON.stringify(spec.data)).length;
  if (bytes > MAX_CARD_DATA_BYTES) return { ok: false, error: `data 超过 64 KB（${Math.ceil(bytes / 1024)} KB）：表格行用 $ref 整行引用，或只放要展示的部分` };
  if (maxCalcDepth(spec.data) > MAX_CALC_DEPTH) return { ok: false, error: `$calc 嵌套最多 ${MAX_CALC_DEPTH} 层` };
  const data = CARD_DATA_SCHEMAS[spec.type].safeParse(spec.data);
  if (!data.success) return { ok: false, error: issueText(data.error.issues.map((i) => ({ ...i, path: ["data", ...i.path] }))) };
  return { ok: true, spec: { ...spec, data: data.data as Record<string, unknown> } };
}

const tryJson = (v: unknown): unknown => {
  if (typeof v !== "string") return v;
  const t = v.trim();
  if (!/^[[{]/.test(t)) return v;
  try {
    return JSON.parse(t);
  } catch {
    return v;
  }
};

/**
 * prepareArguments（harness 在 schema 校验之前调用）：容忍模型常见的格式偏差——整份参数或其中的 data / sources / actions
 * 被写成了 JSON 字符串、外面多包了一层 { card: … } / { arguments: … }。不认识的形状原样返回，交给 schema 报错。
 */
export function prepareCardArgs(raw: unknown): unknown {
  let v = tryJson(raw);
  if (isObject(v) && !("type" in v)) {
    const keys = Object.keys(v);
    if (keys.length === 1) {
      const inner = tryJson(v[keys[0]]);
      if (isObject(inner) && "type" in inner) v = inner;
    }
  }
  if (!isObject(v)) return v;
  const out: Record<string, unknown> = { ...v };
  for (const k of ["sources", "actions"]) if (k in out) out[k] = tryJson(out[k]);
  if (typeof out.data === "string") out.data = parseDataString(out.data);
  return out;
}

/** data 被模型序列化成字符串：合法 JSON 就解析回来；不合法时直接说清是什么问题、在哪（真实模型常写出截断或多逗号的 JSON）。 */
function parseDataString(s: string): unknown {
  try {
    return JSON.parse(s.trim());
  } catch (e) {
    const m = /position (\d+)/.exec((e as Error).message);
    const at = m ? Number(m[1]) + 1 : s.trim().length;
    throw new Error(`data 是字符串且不是合法 JSON（第 ${at} 个字符附近），请直接传对象`);
  }
}
