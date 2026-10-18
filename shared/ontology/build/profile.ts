/**
 * 数据画像（计划 M2-3；设计 §3.3 sample_source、§9 Q15）：一张表（上传的文件、周报、平台样本）每一列的类型、空值率、基数、唯一性、
 * 格式标签、值域、时间跨度、是不是像个人信息。全部确定性，不调模型。
 * - 合计行不进统计，单独记下行号和数值，周报核对时用。按结构认（首行 / 末行的数值等于其余行之和、维度列为空，shared/locale-numbers.ts），
 *   某一格整格写着「合计 / Total / 합계 / Gesamt…」的也算。
 * - 数字的小数点按整列推断（「1.234,56」「12,5」这一列按「,」作小数读），拿不准的列标 numberFormat.ambiguous，上传导入前要人确认。
 * - 重复的列名：readTable 把第二列改名为「花费_2」，这里认出来并写明。
 * - 原值不进画像：文字只留格式标签和长度分布；数字留值域（最小 / 最大 / 合计）；日期留跨度。
 *   要给人预览时另外传 samples，取前几个值（个人信息打码），这部分只在会话里用，不落盘（storedProfile 会去掉）。
 * 给人看的说明（notes）是 msg() 源文案 + 参数，三语字典在 shared/i18n/locales/{en,ja}/ontology.ts。
 */
import { hasTranslation, msg, stripContext, translate, type Locale, type Params } from "../../i18n/index.ts";
import { nameLooksPersonal } from "../classify.ts";
import { maskPii } from "../pii.ts";
import { maskByFormat } from "../../pii-text.ts";
import { columnPiiOf, isPersonal, ontologyPiiOf, piiRank, type ColumnPii } from "../../pii-columns.ts";
import { applyMap } from "../map-expr.ts";
import type { MapExpr, PiiLevel, PropertyType } from "../types.ts";
import { detectTotalRows, resolveTableDecimals, type ColumnDecimal, type Decimal } from "../../locale-numbers.ts";
import { columnDecimal, formatOf, isBlankCell, parseBooleanLike, parseDateLike, parseNumberLike, type Cell, type DateFormat, type FormatTag } from "./values.ts";

export type BuildNote = { message: string; params?: Params };

/**
 * 把说明翻成某种语言的一句话。参数里只有带 build:: 语境的词（「build::数字」「build::邮箱」）一起翻（中文去掉语境前缀），
 * 其余参数（列名、属性标题、类型标题、样例值）是用户内容，原样保留；
 * 英文里纯行号列表的「、」换成「, 」。搭建模式的工具结果、界面都用它（或者界面自己 t(message, params) 后同样处理参数）。
 */
export function noteText(note: BuildNote, locale: Locale): string {
  if (!note.params) return translate(locale, note.message);
  const params: Params = {};
  for (const [k, v] of Object.entries(note.params)) {
    if (typeof v !== "string") params[k] = v;
    // 只有带 build:: 语境的词是我们写的、要翻；列名、属性标题、样例值等用户内容原样保留（哪怕字典里碰巧有同样的中文）
    else if (v.startsWith("build::")) params[k] = locale !== "zh" && hasTranslation(locale, v) ? translate(locale, v) : stripContext(v);
    // 纯行号列表（「3、4」）在英文里用逗号
    else params[k] = locale === "en" && /^\d+(、\d+)+$/.test(v) ? v.replace(/、/g, ", ") : v;
  }
  return translate(locale, note.message, params);
}

export type ValueKind = "empty" | "number" | "currency" | "percent" | "date" | "datetime" | "date_range" | "boolean" | "email" | "url" | "phone" | "text";

export type PiiGuess = {
  level: Exclude<PiiLevel, "none">;
  /** 按列名、按值、两者都像，还是决策服务 / 模型声明判的（judged，规则没认出或认得比它低） */
  by: "name" | "values" | "both" | "judged";
  /** 像哪一类（给人看）：邮箱 / 电话 / 姓名 / 地址 / 生日… */
  what: string;
};

export type ColumnProfile = {
  column: string;
  /** 第几列（从 0 开始） */
  index: number;
  kind: ValueKind;
  /** 对应的本体属性类型建议（空列为 null） */
  propertyType: PropertyType | null;
  /** 数据行数（不含合计行） */
  count: number;
  nulls: number;
  nullRate: number;
  /** 不同值的个数（不含空值） */
  distinct: number;
  /** 非空值两两不同（至少 2 个值） */
  unique: boolean;
  /** 和 kind 不一样的值有几个、在第几行（数据行号，从 1 开始，最多 5 个） */
  mismatched: number;
  mismatchedRows: number[];
  formats: Partial<Record<FormatTag, number>>;
  numeric?: { min: number; max: number; sum: number; integer: boolean; thousands: boolean; currencies: string[] };
  /**
   * 数字的小数点（只在不是默认写法时给）：decimal 「,」= 欧式写法（1.234,56）；ambiguous = 只有「1.234」这种两种读法都通的值、
   * 表里也没有别的列能参考，拿不准（这时按「.」作小数读出 numeric，上传导入前要人确认）；example 是一个这样的值
   */
  numberFormat?: { decimal: Decimal | null; ambiguous?: true; by?: ColumnDecimal["by"]; example?: string };
  dates?: { from: string; to: string; formats: DateFormat[]; ambiguous: boolean; time: boolean; monthFirst: boolean };
  length?: { min: number; max: number; avg: number };
  pii?: PiiGuess;
  /**
   * 没能确认是不是个人信息（规则没认出、模型没声明，决策服务这一次没答）：按安全一侧处理——导入前要所有者同意并列出这一列，
   * 读附件时逐格按格式打码。pii 有值时不会有它
   */
  piiUnverified?: true;
  /** 重复的列名：原来叫什么 */
  duplicateOf?: string;
  /** 列名里写的单位（「花费（元）」→ CNY；「点击率 %」→ %） */
  unit?: string;
  /** 前几个值（只在要求时给；个人信息已打码）——只在会话里用，不落盘 */
  samples?: string[];
  notes: BuildNote[];
};

export type TableProfile = {
  /** 数据行数（不含合计行） */
  rows: number;
  columns: ColumnProfile[];
  /** 合计行的行号（数据行号，从 1 开始） */
  totalRows: number[];
  /** 最后一个合计行里每个数字列的值（周报核对用；不落盘） */
  totals?: Record<string, number>;
  empty: boolean;
  notes: BuildNote[];
};

/** 存进草稿 profiles 的画像：只有聚合统计 */
export type StoredProfile = {
  source: string;
  at: number;
  rows: number;
  fields: Record<string, Omit<ColumnProfile, "samples" | "column" | "index">>;
};

// ---------------------------------------------------------------- 列名

/** 列名规范化：小写、全角转半角、去掉空白与分隔符、去掉括号里的单位 */
export function normalizeHeader(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[（(【[][^）)】\]]*[）)】\]]/g, "")
    .replace(/[\s_\-./:：、·・]+/g, "")
    .trim();
}

const UNIT_RE = /[（(【[]\s*([^）)】\]]{1,8})\s*[）)】\]]\s*$/;
const UNIT_CURRENCY: [RegExp, string][] = [
  [/^(?:元|人民币|rmb|cny|¥|￥)$/i, "CNY"],
  [/^(?:円|日元|jpy)$/i, "JPY"],
  [/^(?:美元|usd|\$|us\$)$/i, "USD"],
  [/^(?:eur|€|欧元)$/i, "EUR"],
];
function unitOf(header: string): string | undefined {
  const m = UNIT_RE.exec(header.normalize("NFKC"));
  const u = m?.[1].trim() ?? (/%\s*$/.test(header) ? "%" : undefined);
  if (!u) return undefined;
  for (const [re, code] of UNIT_CURRENCY) if (re.test(u)) return code;
  return u;
}

const DATE_NAME = /(date|日期|日付|^日$|^day$|^天$|时间|時間|^time$|週|^周|周$|week|月份|^month$)/i;
/** 编号类的列（「订单号」「campaign_id」）：数字也按编号读，不算值域 */
const ID_NAME = /(^id$|_id$|\bid\b|编号|編號|番号|单号|订单号|コード|\bcode\b|^no\.?$)/i;
const isIdName = (column: string) => ID_NAME.test(column) || /[a-z]Id$/.test(column);
const MONEY_NAME = /(spend|cost|revenue|sales|gmv|amount|price|budget|value|金额|金額|花费|消耗|费用|費用|收入|销售|売上|成交|预算|予算|价|価|広告費|消化)/i;
/** 计数类的列（「成交单数」「到店人数」「下单数」）：名字里带「成交」「销售」也不是金额（真实模型走查 9：「成交单数」认成了金额） */
const COUNT_NAME = /(数$|数量|人数|单数|次数|件数|个数|笔数|单量|件$|回数|count|qty|quantity|number of|\bnum\b|_num$|orders$|^orders?\b)/i;
const isMoneyName = (column: string) => MONEY_NAME.test(column) && !COUNT_NAME.test(column);

// ---------------------------------------------------------------- 个人信息

// i18n-ignore：按列名认个人信息（快路：命中即确定，只升；没命中交给决策服务 pii_columns 与模型声明，决策服务没答的列标未判定、导入前要所有者同意）
const PII_NAME_RULES: [RegExp, PiiGuess["level"], string][] = [
  [/(健康|病历|病歴|诊断|診断|疾病|宗教|信仰|政治|性取向|民族|障害|health|diagnos|religio|ethnic|sexual)/i, "sensitive", msg("build::健康、宗教等敏感信息")],
  [/(邮箱|邮件|郵件|電子郵件|メール|e-?mail)/i, "contact", msg("build::邮箱")],
  [/(手机|手機|电话|電話|携帯|phone|mobile|tel\b|telephone)/i, "contact", msg("build::电话")],
  [/(微信|wechat|weixin|openid|unionid|line\s*id)/i, "contact", msg("build::社交账号")],
  [/(地址|住所|住址|address|zip|postcode|邮编|郵便番号)/i, "personal", msg("build::地址")],
  [/(生日|出生|誕生日|生年月日|birthday|birthdate|\bdob\b)/i, "personal", msg("build::生日")],
  [/(身份证|证件|マイナンバー|passport|idcard|\bssn\b)/i, "personal", msg("build::证件号")],
  [/(姓名|名字|氏名|名前|联系人|收件人|收货人|顧客名|客户名|お客様名|会員名|店长|店長|full\s*name|first\s*name|last\s*name|nickname|realname|contact\s*name|store\s*manager)/i, "personal", msg("build::姓名")],
  [/(性别|性別|gender)/i, "personal", msg("build::性别")],
];

/**
 * 按列名猜个人信息（typeName：类型是「人」时裸的 name 也算）。快路：命中即确定是个人信息；没命中不代表不是——
 * 由决策服务 pii_columns 与模型声明补上（shared/pii-columns.ts 三方取并集、只升不降，没答的列标未判定）。
 */
export function piiByName(header: string, typeName = ""): Omit<PiiGuess, "by"> | null {
  for (const [re, level, what] of PII_NAME_RULES) if (re.test(header)) return { level, what };
  if (nameLooksPersonal(header.replace(/\s+/g, "_"), typeName)) return { level: "personal", what: msg("build::姓名") };
  return null;
}

const JUDGED_WHAT: Record<"contact" | "identity" | "sensitive", string> = { contact: msg("build::联系方式"), identity: msg("build::身份信息"), sensitive: msg("build::健康、宗教等敏感信息") };
const columnPiiRank = (l: PiiGuess["level"] | undefined) => piiRank(l ? columnPiiOf(l) : "none");

// ---------------------------------------------------------------- 画像

type Parsed = { row: number; raw: Cell };

const textOf = (v: Cell) => (v === null ? "" : String(v));

/** 一列的画像。values 已去掉合计行；rowNos 是对应的数据行号 */
export function profileColumn(column: string, index: number, values: Parsed[], o: { duplicateOf?: string; samples?: number; typeName?: string; decimal?: ColumnDecimal; pii?: ColumnPii; region?: string } = {}): ColumnProfile {
  const count = values.length;
  // 「- / — / N/A」这类占位也算空（values.ts 的 isBlankCell）
  const present = values.filter((v) => !isBlankCell(v.raw));
  const nulls = count - present.length;
  const unit = unitOf(column);
  const dateName = DATE_NAME.test(column) && !MONEY_NAME.test(column);
  const notes: BuildNote[] = [];
  const base = {
    column,
    index,
    count,
    nulls,
    nullRate: count ? round4(nulls / count) : 0,
    mismatched: 0,
    mismatchedRows: [] as number[],
    formats: {} as Partial<Record<FormatTag, number>>,
    ...(o.duplicateOf ? { duplicateOf: o.duplicateOf } : {}),
    ...(unit ? { unit } : {}),
  };
  const distinctSet = new Set(present.map((v) => (typeof v.raw === "string" ? v.raw.trim() : String(v.raw))));
  const distinct = distinctSet.size;
  const unique = present.length >= 2 && distinct === present.length;
  if (o.duplicateOf) notes.push({ message: msg("表头里有两列都叫「{name}」，这一列改名为「{column}」：确认要用哪一列"), params: { name: o.duplicateOf, column } });
  if (!present.length) {
    notes.push({ message: count ? msg("这一列全是空的") : msg("没有数据行") });
    return { ...base, kind: "empty", propertyType: null, distinct: 0, unique: false, notes };
  }

  // 每个值能读成什么
  const n = present.length;
  const dec = o.decimal ?? columnDecimal(present.map((v) => v.raw));
  const nums = present.map((v) => parseNumberLike(v.raw, { decimal: dec.decimal }));
  const numOk = nums.filter(Boolean).length;
  // 日期：先看有没有能确定「月/日」顺序的值
  const firstPass = present.map((v) => parseDateLike(v.raw, { allowSerial: dateName }));
  const monthFirst = !firstPass.some((d) => d?.format === "day_first" && !d.ambiguous);
  const dates = present.map((v) => parseDateLike(v.raw, { allowSerial: dateName, monthFirst }));
  const strongDates = dates.filter((d) => d && (dateName || (d.format !== "compact" && d.format !== "excel_serial"))).length;
  const bools = present.map((v) => (typeof v.raw === "number" ? null : parseBooleanLike(v.raw)));
  const boolOk = bools.filter((b) => b !== null).length;
  const fmtOfNumber = (x: number) => {
    const f = formatOf(String(x), { region: o.region });
    return f === "phone" || f === "national_id" ? f : null;
  };
  const fmts = present.map((v) => (typeof v.raw === "number" && Number.isInteger(v.raw) ? fmtOfNumber(v.raw) : formatOf(v.raw, { region: o.region })));
  for (const f of fmts) if (f) base.formats[f] = (base.formats[f] ?? 0) + 1;
  const fmtCount = (...fs: FormatTag[]) => fmts.filter((f) => f && fs.includes(f)).length;

  const MAJ = 0.8;
  let kind: ValueKind;
  let ok: (i: number) => boolean;
  if (fmtCount("phone") / n >= MAJ) {
    kind = "phone";
    ok = (i) => fmts[i] === "phone";
  } else if (strongDates / n >= MAJ) {
    kind = dates.some((d) => d?.to) ? "date_range" : dates.some((d) => d?.time) ? "datetime" : "date";
    ok = (i) => !!dates[i];
  } else if (numOk / n >= MAJ && !isIdName(column)) {
    const ns = nums.filter(Boolean) as NonNullable<(typeof nums)[number]>[];
    const pct = ns.filter((x) => x.kind === "percent").length;
    const cur = ns.filter((x) => x.kind === "currency").length;
    kind = pct / ns.length >= 0.5 || unit === "%" ? "percent" : cur > 0 || (unit && unit.length === 3 && /^[A-Z]{3}$/.test(unit)) || isMoneyName(column) ? "currency" : "number";
    ok = (i) => !!nums[i];
  } else if (boolOk / n >= MAJ && distinct <= 4) {
    kind = "boolean";
    ok = (i) => bools[i] !== null;
  } else if (fmtCount("email") / n >= MAJ) {
    kind = "email";
    ok = (i) => fmts[i] === "email";
  } else if (fmtCount("url", "utm") / n >= MAJ) {
    kind = "url";
    ok = (i) => fmts[i] === "url" || fmts[i] === "utm";
  } else {
    kind = "text";
    ok = () => true;
  }
  for (let i = 0; i < n; i++)
    if (!ok(i)) {
      base.mismatched++;
      if (base.mismatchedRows.length < 5) base.mismatchedRows.push(present[i].row);
    }

  const out: ColumnProfile = { ...base, kind, propertyType: null, distinct, unique, notes };
  if (kind === "number" || kind === "currency" || kind === "percent") {
    const ns = nums.filter(Boolean) as NonNullable<(typeof nums)[number]>[];
    const vals = ns.map((x) => x.value);
    const currencies = [...new Set([...ns.map((x) => x.currency).filter((c): c is string => !!c), ...(unit && /^[A-Z]{3}$/.test(unit) ? [unit] : [])])].sort();
    out.numeric = { min: Math.min(...vals), max: Math.max(...vals), sum: round4(vals.reduce((a, b) => a + b, 0)), integer: vals.every(Number.isInteger), thousands: ns.some((x) => x.kind === "thousands" || x.kind === "currency"), currencies };
    if (dec.decimal === "," || dec.ambiguous || dec.by === "table")
      out.numberFormat = { decimal: dec.decimal, ...(dec.ambiguous ? { ambiguous: true as const } : {}), ...(dec.by ? { by: dec.by } : {}), ...(dec.example ? { example: dec.example } : {}) };
  }
  if (kind === "date" || kind === "datetime" || kind === "date_range") {
    const ds = dates.filter(Boolean) as NonNullable<(typeof dates)[number]>[];
    const ymds = ds.flatMap((d) => (d.to ? [d.ymd, d.to] : [d.ymd])).sort();
    out.dates = { from: ymds[0], to: ymds[ymds.length - 1], formats: [...new Set(ds.map((d) => d.format))].sort(), ambiguous: ds.every((d) => d.ambiguous || (d.format !== "month_first" && d.format !== "day_first")) && ds.some((d) => d.ambiguous), time: ds.some((d) => !!d.time), monthFirst };
  }
  if (kind === "text" || kind === "email" || kind === "url" || kind === "phone") {
    const lens = present.map((v) => [...textOf(v.raw).trim()].length);
    out.length = { min: Math.min(...lens), max: Math.max(...lens), avg: round4(lens.reduce((a, b) => a + b, 0) / lens.length) };
  }
  // 个人信息：列名或值像（先认个人信息再定属性类型：人名不当「编号」，真实模型走查 9）
  const byName = piiByName(column, o.typeName);
  const valueShare = fmtCount("email", "phone") / n;
  const byValues: Omit<PiiGuess, "by"> | null =
    fmtCount("national_id") / n >= 0.3 ? { level: "personal", what: msg("build::证件号") } : valueShare >= 0.3 ? { level: "contact", what: fmtCount("email") >= fmtCount("phone") ? msg("build::邮箱") : msg("build::电话") } : null;
  const byRule = byName && byValues && columnPiiRank(byValues.level) > columnPiiRank(byName.level) ? byValues : (byName ?? byValues);
  if (byRule) out.pii = { ...byRule, by: byName && byValues ? "both" : byName ? "name" : "values" };
  // 决策服务 / 模型声明（只升不降）：比规则认得高才换；都没说是、决策服务又没答 → 未判定
  if (isPersonal(o.pii) && piiRank(o.pii) > columnPiiRank(out.pii?.level)) out.pii = { level: ontologyPiiOf(o.pii) as PiiGuess["level"], by: "judged", what: JUDGED_WHAT[o.pii] };
  else if (o.pii === "unverified" && !out.pii) out.piiUnverified = true;
  out.propertyType = propertyTypeOf(out);

  // 说明
  notes.push(kindNote(out));
  if (nulls) notes.push({ message: msg("{n} 行是空的（占 {pct}）"), params: { n: nulls, pct: pctText(out.nullRate) } });
  if (out.mismatched) notes.push({ message: msg("{n} 个值和这一列的其他值不一样，没法按{kind}读（第 {rows} 行）"), params: { n: out.mismatched, kind: KIND_WORD[kind], rows: out.mismatchedRows.join("、") } });
  if (unique && kind !== "date" && kind !== "datetime") notes.push({ message: msg("每行的值都不一样，可以当编号") });
  if (out.numberFormat?.ambiguous) notes.push({ message: msg("数字写法分不清：「{example}」可能是带三位小数的数，也可能是用「.」分千位的整数；先按小数读，导入前要确认"), params: { example: out.numberFormat.example ?? "" } });
  else if (out.numberFormat?.decimal === ",") notes.push({ message: msg("数字用「,」作小数点、「.」或空格分千位（例如 1.234,56），已按这种写法读") });
  if (out.dates?.ambiguous) notes.push({ message: msg("日期分不清月和日在前，按「月/日/年」读；不对的话告诉我") });
  if (out.pii) notes.push({ message: out.pii.level === "sensitive" ? msg("看起来是{what}：本体不能存这类信息") : msg("看起来是个人信息（{what}）：标成个人信息后，导入前要由工作空间所有者确认，Agent 只能看到打码后的值"), params: { what: out.pii.what } });
  else if (out.piiUnverified) notes.push({ message: msg("这次没能确认这一列是不是个人信息：导入前要由工作空间所有者确认") });
  if (o.samples) out.samples = present.slice(0, o.samples).map((v) => sampleText(v.raw, out));
  return out;
}

const KIND_WORD: Record<ValueKind, string> = {
  empty: msg("build::空"),
  number: msg("build::数字"),
  currency: msg("build::金额"),
  percent: msg("build::百分比"),
  date: msg("build::日期"),
  datetime: msg("build::日期时间"),
  date_range: msg("build::日期区间"),
  boolean: msg("build::是 / 否"),
  email: msg("build::邮箱"),
  url: msg("build::网址"),
  phone: msg("build::电话"),
  text: msg("build::文字"),
};
export const kindWord = (k: ValueKind) => KIND_WORD[k];

function kindNote(c: ColumnProfile): BuildNote {
  if (c.numeric && c.kind === "currency")
    return c.numeric.currencies.length ? { message: msg("金额（{currency}），从 {min} 到 {max}"), params: { currency: c.numeric.currencies.join("、"), min: c.numeric.min, max: c.numeric.max } } : { message: msg("金额，从 {min} 到 {max}"), params: { min: c.numeric.min, max: c.numeric.max } };
  if (c.numeric && c.kind === "percent") return { message: msg("百分比，从 {min} 到 {max}"), params: { min: pctText(c.numeric.min), max: pctText(c.numeric.max) } };
  if (c.numeric) return { message: c.numeric.integer ? msg("整数，从 {min} 到 {max}") : msg("数字，从 {min} 到 {max}"), params: { min: c.numeric.min, max: c.numeric.max } };
  if (c.dates) return { message: c.kind === "date_range" ? msg("日期区间，从 {from} 到 {to}") : msg("日期，从 {from} 到 {to}"), params: { from: c.dates.from, to: c.dates.to } };
  if (c.propertyType === "single_select") return { message: msg("文字，只有 {n} 种取值，适合做选项"), params: { n: c.distinct } };
  return { message: msg("{kind}，{n} 种不同的值"), params: { kind: KIND_WORD[c.kind], n: c.distinct } };
}

const pctText = (r: number) => `${Math.round(r * 1000) / 10}%`;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

function propertyTypeOf(c: ColumnProfile): PropertyType | null {
  switch (c.kind) {
    case "empty":
      return null;
    case "number":
      return "number";
    case "currency":
      return "currency";
    case "percent":
      return "percentage";
    case "date":
    case "date_range":
      return "date";
    case "datetime":
      return "datetime";
    case "boolean":
      return "boolean";
    case "email":
      return "email";
    case "phone":
      return "phone";
    case "url":
      return "text";
  }
  const present = c.count - c.nulls;
  if ((c.length?.avg ?? 0) > 200) return "long_text";
  if (present >= 4 && c.distinct <= 20 && c.distinct < present && (c.distinct <= 5 || c.distinct <= present / 2)) return "single_select";
  if (c.unique && (c.length?.max ?? 0) <= 64 && !c.pii) return "identifier";
  return "text";
}

function sampleText(v: Cell, c: ColumnProfile): string {
  const s = textOf(v).trim().slice(0, 80);
  if (c.piiUnverified) return String(maskByFormat(s));
  if (!c.pii) return s;
  return String(maskPii({ pii: c.pii.level === "contact" ? "contact" : "personal", type: c.kind === "email" ? "email" : c.kind === "phone" ? "phone" : "text" }, s));
}

const DUP_RE = /^(.*)_(\d+)$/;

/**
 * 一张表的画像。table 是 readTable 的结果（{ columns, rows }）或任何同形状的对象。
 * 合计行不进统计；samples 给了就每列附前 N 个值（打码），只在会话里用。
 */
export function profileTable(table: { columns: string[]; rows: Record<string, Cell>[] }, o: { samples?: number; typeName?: string; /** 决策服务 / 模型声明的档位（列名 → 档位；只升不降），server/ontology/pii-columns.ts */ pii?: Record<string, ColumnPii>; /** 工作空间所在地区（电话按它先认） */ region?: string } = {}): TableProfile {
  const columns = table.columns ?? [];
  const rows = table.rows ?? [];
  const notes: BuildNote[] = [];
  if (!columns.length) return { rows: 0, columns: [], totalRows: [], empty: true, notes: [{ message: msg("文件是空的：没有表头，也没有数据") }] };
  // 小数点按整列推断，拿不准的参考同一张表别的列
  const decimals = resolveTableDecimals(Object.fromEntries(columns.map((c) => [c, columnDecimal(rows.map((r) => r[c]))])) as Record<string, ColumnDecimal>);
  const numOf = (c: string, v: unknown) => (typeof v === "string" || typeof v === "number" ? (parseNumberLike(v, { decimal: decimals[c]?.decimal })?.value ?? null) : null);
  const totalSet = new Set(detectTotalRows(columns, rows, numOf));
  const totalRows: number[] = [];
  const dataRows: { row: number; r: Record<string, Cell> }[] = [];
  rows.forEach((r, i) => {
    if (totalSet.has(i)) totalRows.push(i + 1);
    else dataRows.push({ row: i + 1, r });
  });
  const lower = new Set(columns);
  const profiles = columns.map((c, i) => {
    const dup = DUP_RE.exec(c);
    const duplicateOf = dup && lower.has(dup[1]) ? dup[1] : undefined;
    return profileColumn(c, i, dataRows.map((d) => ({ row: d.row, raw: d.r[c] ?? null })), { duplicateOf, samples: o.samples, typeName: o.typeName, decimal: decimals[c], ...(o.pii?.[c] ? { pii: o.pii[c] } : {}), ...(o.region ? { region: o.region } : {}) });
  });
  let totals: Record<string, number> | undefined;
  if (totalRows.length) {
    const last = rows[totalRows[totalRows.length - 1] - 1];
    totals = {};
    for (const p of profiles) {
      if (p.dates || (p.kind !== "empty" && !p.numeric)) continue;
      const v = parseNumberLike(last[p.column] ?? null, { decimal: decimals[p.column]?.decimal });
      if (v) totals[p.column] = v.value;
    }
    notes.push({ message: msg("第 {rows} 行是合计行，没算进统计"), params: { rows: totalRows.join("、") } });
  }
  if (!rows.length) notes.push({ message: msg("只有表头，没有数据行") });
  const dups = profiles.filter((p) => p.duplicateOf);
  if (dups.length) notes.push({ message: msg("有重名的列：{columns}"), params: { columns: dups.map((p) => `${p.duplicateOf} → ${p.column}`).join("、") } });
  return { rows: dataRows.length, columns: profiles, totalRows, ...(totals ? { totals } : {}), empty: !rows.length, notes };
}

/** 画像 → 存进草稿 profiles 的形状（去掉样例与合计数值） */
export function storedProfile(p: TableProfile, source: string, at = Date.now()): StoredProfile {
  const fields: StoredProfile["fields"] = {};
  for (const c of p.columns) {
    const { samples: _s, column: _c, index: _i, ...rest } = c;
    fields[c.column] = rest;
  }
  return { source, at, rows: p.rows, fields };
}

// ---------------------------------------------------------------- 平台样本

/** 平台记录 → 一层的「路径 → 标量」（最多 4 层；对象数组只看第一个元素；标量数组拼成文字） */
export function flattenRecord(rec: unknown, prefix = "", depth = 0, out: Record<string, Cell> = {}): Record<string, Cell> {
  if (rec === null || rec === undefined) {
    if (prefix) out[prefix] = null;
    return out;
  }
  if (typeof rec !== "object") {
    out[prefix || "/"] = typeof rec === "string" || typeof rec === "number" || typeof rec === "boolean" ? rec : String(rec);
    return out;
  }
  if (depth >= 4) {
    out[prefix] = JSON.stringify(rec).slice(0, 200);
    return out;
  }
  if (Array.isArray(rec)) {
    if (rec.every((x) => x === null || typeof x !== "object")) out[prefix] = rec.map(String).join(", ");
    else if (rec.length) flattenRecord(rec[0], `${prefix}/0`, depth + 1, out);
    return out;
  }
  for (const [k, v] of Object.entries(rec as Record<string, unknown>)) flattenRecord(v, `${prefix}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, depth + 1, out);
  return out;
}

/**
 * 平台样本（一页记录）的画像（计划 M2-3 profileSample）：给了 map 就按属性算（map 的键 = 属性名），没给就按原始字段路径算。
 * 返回存进草稿的形状（只有聚合统计）。
 */
export function profileSample(records: unknown[], map?: Record<string, MapExpr>, o: { source?: string; setting?: Record<string, unknown>; at?: number; typeName?: string } = {}): StoredProfile {
  let table: { columns: string[]; rows: Record<string, Cell>[] };
  if (map) {
    const columns = Object.keys(map);
    const rows = records.map((r) => {
      const { value } = applyMap(r, map, { setting: o.setting });
      return Object.fromEntries(columns.map((c) => [c, toCell(value[c])]));
    });
    table = { columns, rows };
  } else {
    const flat = records.map((r) => flattenRecord(r));
    const columns: string[] = [];
    for (const r of flat) for (const k of Object.keys(r)) if (!columns.includes(k) && columns.length < 200) columns.push(k);
    table = { columns, rows: flat.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? null]))) };
  }
  return storedProfile(profileTable(table, { typeName: o.typeName }), o.source ?? "", o.at);
}

const toCell = (v: unknown): Cell => (v === undefined ? null : v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : JSON.stringify(v));
