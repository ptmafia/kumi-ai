// show_card 参数的结构校验（spec §3.4.1、§3.4.3）。错误写成给模型看的中文（字段路径 + 原因），模型据此改了再调。
// 结构之外的数据核对（数字有没有出处）在 resolve.ts。
import { parseJsonString } from "../tool-args.ts";
import { z } from "zod";
import { CALC_OPS, SHOW_CARD_TYPES, META_CTAS, ROW_DATE_KEY, ROW_ROLE_KEY, type CardSpec } from "./types.ts";
import { CARD_ROW_ROLES, HIGHLIGHT_RELATIONS, verifyIsoRange } from "../declared/index.ts";
import { isYmd } from "../ontology/time.ts";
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
    return typeof v.$ref === "string" && REF_PATTERN.test(v.$ref) ? null : "$ref 要写成 <toolCallId>#<JSON Pointer>，例如 s3#/rows/0/spend";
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
// ---- 声明字段（语言无关设计 3.1，WP5）：期间、字段、行的日期与角色、对比、Top N。说明写英文（给模型看，不随用户语言变）
/** ISO 区间 { from, to }（YYYY-MM-DD，含两端） */
const isoRange = z
  .object({ from: z.string(), to: z.string() })
  .strict()
  .superRefine((r, ctx) => {
    const e = verifyIsoRange(r);
    if (e) ctx.addIssue({ code: "custom", message: e.hint });
  });
/** 列 / 系列 / 指标项显示的是结果里的哪个字段（字段名照抄结果里的写法） */
const fieldName = z.string().min(1).max(120);
/** 行里的保留键：`_date` 是 YYYY-MM-DD，`_role` 只能是 total */
function rowMetaError(k: string, v: unknown): string | null {
  if (k === ROW_DATE_KEY) return typeof v === "string" && isYmd(v) ? null : `${ROW_DATE_KEY} must be the row's date written YYYY-MM-DD`;
  if (k === ROW_ROLE_KEY) return typeof v === "string" && (CARD_ROW_ROLES as readonly string[]).includes(v) ? null : `${ROW_ROLE_KEY} can only be ${CARD_ROW_ROLES.map((x) => JSON.stringify(x)).join(" / ")}`;
  return null;
}
const notRowMeta = (k: string) => k !== ROW_DATE_KEY && k !== ROW_ROLE_KEY;
/** 发送平台的退订占位符（{{unsubscribe_url}}、*|UNSUB|*、<%asm_group_unsubscribe_raw_url%>、[unsubscribe]）：结构，不看文字 */
export const UNSUBSCRIBE_PLACEHOLDER = /\{\{\s*[^}]+\}\}|\*\|[A-Z_:]+\|\*|<%\s*[a-z_]+\s*%>|\[[a-z_]+\]/i;
const unsubscribeUrl = z
  .string()
  .min(1)
  .max(2048)
  .refine((u) => {
    if (UNSUBSCRIBE_PLACEHOLDER.test(u)) return true;
    try {
      return ["https:", "http:", "mailto:"].includes(new URL(u).protocol);
    } catch {
      return false;
    }
  }, "unsubscribeUrl must be a link (https / mailto) or the sending platform's placeholder, e.g. {{unsubscribe_url}}");
const highlight = z
  .object({
    rows: z.array(z.number().int().min(0).max(MAX_TABLE_ROWS)).min(1).max(20),
    column: s(40).optional(),
    relation: z.enum(HIGHLIGHT_RELATIONS),
    against: z.object({ rows: z.array(z.number().int().min(0).max(MAX_TABLE_ROWS)).max(20).optional(), column: s(40).optional(), value: valueSchema.optional() }).strict().optional(),
  })
  .strict();

const rowsRef = z.object({ $ref: z.string().regex(REF_PATTERN, "$ref 要写成 <toolCallId>#<JSON Pointer>"), map: z.record(z.string().refine(isPointer, "map 的值要是 JSON Pointer（以 / 开头）")).optional() }).strict();
const rows = (max: number) =>
  z.unknown().superRefine((v, ctx) => {
    if (Array.isArray(v)) {
      if (v.length > max) return void ctx.addIssue({ code: "custom", message: `最多 ${max} 行；更多的数据先用工具的分页 / 筛选参数缩小范围` });
      v.forEach((row, i) => {
        if (!isObject(row)) return void ctx.addIssue({ code: "custom", path: [i], message: "每一行要是对象" });
        for (const [k, x] of Object.entries(row)) {
          const meta = rowMetaError(k, x);
          if (meta) return void ctx.addIssue({ code: "custom", path: [i, k], message: meta });
          if (!notRowMeta(k)) continue;
          const r = cell.safeParse(x);
          if (!r.success) ctx.addIssue({ code: "custom", path: [i, k], message: r.error.issues[0].message });
        }
      });
      return;
    }
    const r = rowsRef.safeParse(v);
    if (!r.success) ctx.addIssue({ code: "custom", message: "rows 要是行数组，或 { \"$ref\": \"s3#/rows\", \"map\": { 列: \"/字段\" } }" });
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
              compare: z.object({ value: valueSchema, label: s(40), period: isoRange.optional() }).strict().optional(),
              goodWhen: z.enum(["up", "down"]).optional(),
              period: isoRange.optional(),
              field: fieldName.optional(),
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
              key: s(40).min(1).refine(notRowMeta, `${ROW_DATE_KEY} / ${ROW_ROLE_KEY} are reserved row keys, not column keys`),
              label: s(40),
              type: z.enum(["text", "number", "currency", "percent", "date", "link"]),
              priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
              unit,
              period: isoRange.optional(),
              field: fieldName.optional(),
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
        .array(z.object({ key: s(40).min(1).refine(notRowMeta, `${ROW_DATE_KEY} / ${ROW_ROLE_KEY} are reserved row keys, not series keys`), label: s(40), unit: unit, period: isoRange.optional(), field: fieldName.optional() }).strict())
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
        .array(z.object({ id, text: s(300), detail: s(1000).optional(), severity: z.enum(["high", "medium", "low", "ok"]).optional() }).strict())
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
      unsubscribeUrl: unsubscribeUrl.optional(),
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

export const cardSpecSchema = z
  .object({
    type: z.enum(SHOW_CARD_TYPES),
    title: s(80).min(1),
    subtitle: s(160).optional(),
    data: z.record(z.unknown()),
    sources: z.array(z.object({ stepId: z.string().min(1).max(200), label: s(80).optional() }).strict()).max(10).optional(),
    actions: z.array(action).max(4).superRefine(unique((a) => a.id, "动作 id")).optional(),
    note: s(300).optional(),
    compare: isoRange.optional(),
    limit: z.number().int().min(1).max(MAX_TABLE_ROWS).optional(),
    limitQuote: s(200).min(1).optional(),
    lang: s(20).optional(),
    highlights: z.array(highlight).max(8).optional(),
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
  const data = CARD_DATA_SCHEMAS[spec.type as (typeof SHOW_CARD_TYPES)[number]].safeParse(spec.data);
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
  let v = typeof raw === "string" ? parseJsonString("参数", raw) : raw;
  if (isObject(v) && !("type" in v)) {
    const keys = Object.keys(v);
    if (keys.length === 1) {
      const inner = tryJson(v[keys[0]]);
      if (isObject(inner) && "type" in inner) v = inner;
    }
  }
  if (!isObject(v)) return v;
  const out: Record<string, unknown> = { ...v };
  if (typeof out.data === "string") out.data = parseJsonString("data", out.data);
  // 卡片级的声明写进了 data 里（「data：不认识的字段：limit、limitQuote」，稳定性对照 WP5）：挪到外层
  if (isObject(out.data))
    for (const k of ["compare", "limit", "limitQuote", "highlights"]) {
      const d = out.data as Record<string, unknown>;
      if (k in d && !(k in out)) {
        out[k] = d[k];
        const { [k]: _moved, ...rest } = d;
        out.data = rest;
      }
    }
  for (const k of ["sources", "actions"]) if (typeof out[k] === "string") out[k] = parseJsonString(k, out[k] as string, "array");
  lenientDeclarations(out);
  return out;
}

/** 「2026-10-05..2026-10-11」「2026-10-05 to 2026-10-11」「2026-10-18」这类写成字符串的期间 → { from, to }；认不出 null */
function isoRangeOf(v: unknown): { from: string; to: string } | null {
  if (isObject(v)) return typeof v.from === "string" && typeof v.to === "string" && isYmd(v.from) && isYmd(v.to) && v.from <= v.to ? { from: v.from, to: v.to } : null;
  if (typeof v !== "string") return null;
  // 结构：只认 ISO 日期（YYYY-MM-DD）本身，两个日期之间写什么都行
  const ds = v.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
  const [from, to] = ds.length === 1 ? [ds[0], ds[0]] : ds.length === 2 ? ds : [];
  return from && to && isYmd(from) && isYmd(to) && from <= to ? { from, to } : null;
}

/**
 * 声明字段写法不对时宽容处理，不为它退回一轮（服务端能从引用补，见 shared/cards/declared.ts 的 inferDeclarations）：
 * 期间写成字符串的能认就改成 { from, to }、认不出（「last_week」「上周」）就去掉；行里 `_date` 不是 YYYY-MM-DD、`_role` 不是 total 的去掉。
 * 就地改 raw（prepareCardArgs 的副本）
 */
function lenientDeclarations(out: Record<string, unknown>): void {
  const fixPeriod = (o: Record<string, unknown>, k: string) => {
    if (!(k in o)) return;
    const r = isoRangeOf(o[k]);
    if (r) o[k] = r;
    else delete o[k];
  };
  fixPeriod(out, "compare");
  const d = isObject(out.data) ? (out.data as Record<string, unknown>) : null;
  if (!d) return;
  // 整行引用多包了一层数组（rows: [{ $ref, map }]，WP6 稳定性对照里见到）：就是整行引用
  if (Array.isArray(d.rows) && d.rows.length === 1 && isObject(d.rows[0]) && typeof d.rows[0].$ref === "string" && isObject(d.rows[0].map)) d.rows = d.rows[0];
  for (const list of [d.columns, d.series, d.items])
    for (const c of Array.isArray(list) ? list : []) {
      if (!isObject(c)) continue;
      fixPeriod(c, "period");
      if (isObject(c.compare)) fixPeriod(c.compare, "period");
      if ("field" in c && (typeof c.field !== "string" || !c.field)) delete c.field;
    }
  for (const r of Array.isArray(d.rows) ? d.rows : []) {
    if (!isObject(r)) continue;
    if (ROW_DATE_KEY in r && !(typeof r[ROW_DATE_KEY] === "string" && isYmd(r[ROW_DATE_KEY]))) delete r[ROW_DATE_KEY];
    if (ROW_ROLE_KEY in r && !(CARD_ROW_ROLES as readonly unknown[]).includes(r[ROW_ROLE_KEY])) delete r[ROW_ROLE_KEY];
  }
}
