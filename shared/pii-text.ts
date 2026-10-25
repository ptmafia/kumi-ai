/**
 * 资产内容里的个人信息打码（发布门槛 I07；与本体的 shared/ontology/pii.ts 同一套打法）：读资产的工具（read_reference、query_table、
 * search_assets、read_attachment）把结果交给模型之前统一过一遍，模型拿不到原值，回答、卡片、会话记录里也就不会有。
 *   - 表格（{ columns, rows }）：列名像个人信息的整列打码——手机 / 电话 / 邮箱留可辨认的一小段（***9572、a***@example.com），
 *     身份证、证件号、住址、银行卡一律 ***；姓名不打（问「金卡会员是谁」要用到）。
 *   - 其余文字：中国大陆手机号（11 位、1[3-9] 开头）、带 + 的国际电话、邮箱、18 位身份证号按格式打码。
 *   - 列名规则只是快路（命中即确定）。读附件 / 资产表格时服务端再按决策服务 pii_columns 补（server/ontology/pii-columns.ts readMasks，
 *     masks 参数）：联系方式留一小段，证件号 / 生日这类数字形状的身份信息与敏感信息全打，名字形状的身份信息不打（与「姓名不打」一致），
 *     决策服务没答的列逐格按格式打码（maskByFormat：libphonenumber 认电话、校验位认证件号）。
 */
import { MASK, maskPii } from "./ontology/pii.ts";
import { ID_IN_TEXT, idInTextOk, isPhoneNumber, nationalIdOf } from "./pii-formats.ts";

// i18n-ignore：按列名认个人信息（快路：命中即确定要打码；没命中交给决策服务 pii_columns，没答的列逐格按格式打码）
const CONTACT_COL = /手机|电话|聯絡|联系方式|phone|mobile|tel\b|cell|携帯|電話|邮箱|郵箱|e-?mail|mail|メール/i;
// i18n-ignore：按列名认个人信息（快路：命中即确定要全打码；没命中交给决策服务 pii_columns，没答的列逐格按格式打码）
const PERSONAL_COL = /身份证|证件|護照|护照|passport|id ?card|national id|住址|地址|address|住所|银行卡|卡号|bank|card ?no|生日|出生|birth/i;

const MOBILE = /(?<![A-Za-z0-9_*])(1[3-9]\d)\d{4}(\d{4})(?![A-Za-z0-9_])/g;
const INTL = /(?<![\w*])\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?(\d{4})(?!\d)/g;
const EMAIL = /([A-Za-z0-9])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const ID18 = /(?<![A-Za-z0-9_*])\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![A-Za-z0-9_])/g;

/** 一段文字里的手机号、国际电话、邮箱、身份证号打码（另有写法明确、校验位对得上的 CPF 与주민등록번호，shared/pii-formats.ts） */
export function maskPersonalText(s: string): string {
  if (!s || !/[\d@]/.test(s)) return s;
  return s
    .replace(ID18, MASK)
    .replace(ID_IN_TEXT, (m) => (idInTextOk(m) ? MASK : m))
    .replace(MOBILE, (_m, _a, last) => `${MASK}${last}`)
    .replace(INTL, (_m, last) => `${MASK}${last}`)
    .replace(EMAIL, (_m, first, domain) => `${first}${MASK}@${domain}`);
}

type Column = string | { key?: string; name?: string; label?: string; title?: string };
const colKey = (c: Column) => (typeof c === "string" ? c : (c.key ?? c.name ?? c.label ?? c.title ?? ""));
const colText = (c: Column) => (typeof c === "string" ? c : [c.key, c.name, c.label, c.title].filter(Boolean).join(" "));

/**
 * 列名像个人信息时的打法：contact 留一小段，personal 全打；不像返回 null。
 * 快路：命中即确定要打码；没命中不代表不是——读附件时再按决策服务与格式补上（server/ontology/pii-columns.ts readMasks）。
 */
export function personalColumn(name: string): "contact" | "personal" | null {
  if (PERSONAL_COL.test(name)) return "personal";
  if (CONTACT_COL.test(name)) return "contact";
  return null;
}

/**
 * 一列的打法：contact 留一小段、full 全打、format 逐格按格式认（电话 / 证件号 / 邮箱整格打码，其余照常按整段文字打）。
 * 决策服务没答的列用 format（按安全一侧）。
 */
export type ColumnMask = "contact" | "full" | "format";
const MASK_RANK: Record<ColumnMask, number> = { format: 1, contact: 2, full: 3 };
export const maxMask = (a: ColumnMask | null | undefined, b: ColumnMask | null | undefined): ColumnMask | null => ((b ? MASK_RANK[b] : 0) > (a ? MASK_RANK[a] : 0) ? b! : (a ?? null));
/** 列名规则（快路）的打法 */
export const ruleMaskOf = (text: string): ColumnMask | null => {
  const r = personalColumn(text);
  return r === "personal" ? "full" : r;
};

/** 一格按格式打码：整格是电话、证件号、邮箱就打（电话留后 4 位、邮箱留首字母与域名、证件号 ***），否则按整段文字打 */
export function maskByFormat(v: unknown, region?: string): unknown {
  if (typeof v === "number" && Number.isInteger(v)) return isPhoneNumber(String(v), region) || nationalIdOf(String(v)) ? maskByFormat(String(v), region) : v;
  if (typeof v !== "string") return v;
  const s = v.trim();
  if (nationalIdOf(s)) return MASK;
  if (isPhoneNumber(s, region)) return maskPii({ pii: "contact", type: "phone" }, s);
  if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s)) return maskPii({ pii: "contact", type: "email" }, s);
  return maskPersonalText(v);
}

const maskCell = (mode: ColumnMask, v: unknown, region?: string): unknown => (mode === "format" ? maskByFormat(v, region) : maskPii({ pii: mode === "full" ? "personal" : "contact", type: "text" }, v));

/**
 * 按列名键的统计：valueCounts 的键就是原值，打了码的列（含逐格按格式打的）整列去掉；
 * columnStats 的最小 / 最大就是原值，整列打码的列去掉（逐格按格式打的列留着：多半是金额这类数字，合计还要用）
 */
const PER_COLUMN_KEYS: Record<string, (m: ColumnMask) => boolean> = { valueCounts: () => true, columnStats: (m) => m !== "format" };

/**
 * 整个工具结果过一遍：表格（{ columns, rows }）按列打码，所有字符串按格式打码。不改原对象。
 * masks：服务端另外判出来的列（决策服务 / 声明 / 未判定，按列名），和列名规则取更严的。
 */
export function maskPersonalValues<T>(value: T, o: { masks?: Record<string, ColumnMask>; region?: string } = {}): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return maskPersonalText(v);
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    const obj = v as Record<string, unknown>;
    const cols = Array.isArray(obj.columns) ? (obj.columns as Column[]) : null;
    const rules = cols
      ? new Map(
          cols
            .map((c) => [colKey(c), maxMask(ruleMaskOf(colText(c)), o.masks?.[colKey(c)])] as const)
            .filter((e): e is readonly [string, ColumnMask] => !!e[0] && !!e[1]),
        )
      : null;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(obj)) {
      if (k === "rows" && rules?.size && Array.isArray(x))
        out[k] = x.map((row) => {
          if (Array.isArray(row))
            return row.map((cell, i) => {
              const m = rules.get(colKey(cols![i] ?? ""));
              return m ? maskCell(m, cell, o.region) : walk(cell);
            });
          if (!row || typeof row !== "object") return walk(row);
          const r: Record<string, unknown> = {};
          for (const [ck, cv] of Object.entries(row as Record<string, unknown>)) {
            const m = rules.get(ck);
            r[ck] = m ? maskCell(m, cv, o.region) : walk(cv);
          }
          return r;
        });
      else if (PER_COLUMN_KEYS[k] && rules?.size && x && typeof x === "object" && !Array.isArray(x)) {
        const drop = PER_COLUMN_KEYS[k];
        out[k] = walk(Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([c]) => !(rules.has(c) && drop(rules.get(c)!)))));
      }
      else out[k] = walk(x);
    }
    return out;
  };
  return walk(value) as T;
}

// ---------------------------------------------------------------- 打码后再编辑（沙箱 edit，遗留 a）
// 沙箱 read 给模型的输出打了码（server/engine/durable/external.ts），模型照着读到的行写 edit 的 oldText 时带的是打码段，
// 原文里对不上。这里把打码段还原成「原值或字面量」的模式去原文里找：唯一对上、且那一段原文打码后正好等于 oldText 时，
// 换成原文片段；newText 里同样的打码段换回对应的原值。原值只在服务端的这次替换里用，不回给模型。

/** maskPersonalText 输出里的打码段：邮箱 a***@x.com、电话 ***1234、身份证 *** */
const MASKED_TOKEN = /([A-Za-z0-9])\*\*\*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})|\*\*\*(\d{4})|\*\*\*/g;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 整段文字里打码的 CPF / 주민등록번호（shared/pii-formats.ts ID_IN_TEXT） */
const ID_TEXT_SRC = "\\d{3}\\.\\d{3}\\.\\d{3}-\\d{2}|\\d{6}-[1-8]\\d{6}";
const ID18_SRC = "\\d{6}(?:19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx]";

export type UnmaskMatch = {
  /** oldText 在原文里对应的那一段 */
  original: string;
  /** 打码段 → 原值（同一个打码段在这一段里对上了不同的原值时为 null，newText 里用到它就无法还原） */
  values: Map<string, string | null>;
};

/**
 * 带打码段的片段 masked 在原文 text 里对应哪一段：没有打码段或对不上 → null；对上不止一处 → "ambiguous"。
 */
export function unmaskInText(text: string, masked: string): UnmaskMatch | null | "ambiguous" {
  const tokens = [...masked.matchAll(MASKED_TOKEN)];
  if (!tokens.length) return null;
  let src = "";
  let at = 0;
  for (const m of tokens) {
    src += escapeRe(masked.slice(at, m.index));
    const [whole, first, domain, last4] = m;
    if (first !== undefined) src += `(${escapeRe(first)}(?:\\*\\*\\*|[A-Za-z0-9._%+-]*)@${escapeRe(domain!)})`;
    else if (last4 !== undefined) src += `((?:\\*\\*\\*|1[3-9]\\d{5}|\\+\\d{1,3}[\\s-]?\\d{2,4}[\\s-]?\\d{3,4}[\\s-]?)${last4})`;
    else src += `(\\*\\*\\*|${ID18_SRC}|${ID_TEXT_SRC})`;
    at = m.index! + whole.length;
  }
  src += escapeRe(masked.slice(at));
  const found = [...text.matchAll(new RegExp(src, "g"))].filter((m) => maskPersonalText(m[0]) === masked);
  if (!found.length) return null;
  if (found.length > 1) return "ambiguous";
  const values = new Map<string, string | null>();
  tokens.forEach((t, i) => {
    const orig = found[0]![i + 1]!;
    const prev = values.get(t[0]);
    values.set(t[0], prev === undefined || prev === orig ? orig : null);
  });
  return { original: found[0]![0], values };
}

/** newText 里的打码段按 values 换回原值；用到了无法确定原值的打码段 → null。没对应上的打码段原样留着（模型新写的字面量） */
export function unmaskWith(newText: string, values: Map<string, string | null>): string | null {
  let bad = false;
  const out = newText.replace(MASKED_TOKEN, (tok) => {
    if (!values.has(tok)) return tok;
    const v = values.get(tok);
    if (v == null) bad = true;
    return v ?? tok;
  });
  return bad ? null : out;
}
