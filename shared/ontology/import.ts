/**
 * 上传文件导入成团队维护的对象（计划 §F.2「缺什么传什么」，M2-10）：纯函数部分，前后端共用。
 * 列的画像、「列 → 属性」的映射建议与映射检查一律用 M2-3 的 shared/ontology/build/（profileTable / suggestColumnMapping / checkMapping），
 * 这里不另打分。这里只有导入自己的部分：
 * - 单元格 → 属性值（coerceCell / convertRow）：识别数字、日期、真假用 build/values.ts，选项用 build/column-map.ts 的 optionMatcher；
 *   没带时区的时间按本体时区补上；整理后的值再交给服务端 normalizeObject 做最终校验；
 * - 个人信息列（piiColumnsOf）：映射到 contact / personal 属性的列，或者画像判断像个人信息、映射了的列——导入前要工作空间所有者同意；
 * - 同意书的范围与正文（ConsentScope / consentText，写进 onto_consents）。
 */
import { msg } from "../i18n/index.ts";
import { optionMatcher, type MappingProblem } from "./build/column-map.ts";
import type { TableProfile } from "./build/profile.ts";
import { blankTokenSet, excelSerialDate, isBlankCell, parseBooleanLike, parseDateLike, parseNumberLike, type Cell, type Decimal } from "./build/values.ts";
import type { ColumnRule, ColumnRules } from "./build/column-decl.ts";

export type { ColumnRule, ColumnRules };
import type { ObjectTypeDef, PropertyDef } from "./types.ts";

export type { Cell };

/** 一次导入最多多少行（超出的拒绝，提示拆成几个文件） */
export const IMPORT_MAX_ROWS = 5000;
/** 预览给多少行（转换后的值 + 每行的校验结果） */
export const IMPORT_PREVIEW_ROWS = 20;
/** 每批写多少行（每批之后记下进度，失败从下一批续传） */
export const IMPORT_BATCH_ROWS = 200;
/** 错误样例最多留几条 */
export const IMPORT_ERROR_SAMPLES = 50;

/** 要导入的文件：首页 / 本体页上传的（POST /uploads）、会话附件、资产库里的表格文件 */
export type ImportFileRef =
  | { kind: "upload"; id: string }
  | { kind: "attachment"; id: string; sessionId?: string }
  | { kind: "asset"; id: string }
  /** 服务端内部：等所有者同意期间转存进文件存储的副本（不接受客户端传入） */
  | { kind: "stored"; sha: string; name: string; mimeType: string };

/** 列名 → 属性名；null / 空串 = 这一列不导入 */
export type ImportMapping = Record<string, string | null>;

/**
 * 列名 → 这一列数字的小数点（「.」或「,」）：画像拿不准的列（只有「1.234」这种两种读法都通的值）由用户确认后传进来
 * （审计 2026-10-17 第 2 项：「1.234」在德 / 西 / 葡 / 印尼的表里是一千二百三十四，读错就差 1000 倍写进库）
 */
export type NumberFormats = Record<string, Decimal>;

/** 映射里真正要导入的（去掉不导入的列），给 checkMapping 用 */
export const activeMapping = (m: ImportMapping): Record<string, string> => Object.fromEntries(Object.entries(m).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1].trim()));

/** 映射里的问题哪些挡住整次导入：error，且不是只影响个别行的（选项、唯一由逐行校验拦下那几行） */
export const isBlockingProblem = (p: Pick<MappingProblem, "severity" | "code">) => p.severity !== "warn" && p.code !== "options" && p.code !== "unique";

/** 空单元格（M2-3 的 isBlankCell：空串、空白、「- / — / N/A / 无」这类占位） */
export const isBlank = isBlankCell;

const pad = (n: number) => String(n).padStart(2, "0");

/** 时区在某一刻的偏移（分钟） */
function zoneOffset(tz: string, utcMs: number): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(utcMs));
    const get = (k: string) => Number(parts.find((p) => p.type === k)?.value);
    const local = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
    return Math.round((local - utcMs) / 60_000);
  } catch {
    return 0;
  }
}
const offsetText = (min: number) => (min === 0 ? "Z" : `${min < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(min) / 60))}:${pad(Math.abs(min) % 60)}`);

/** 时间：带时区的 ISO 原样；没带时区的「2026-11-11 10:00」按本体时区 */
export function parseDatetime(s: string, tz: string): string | null {
  const t = s.trim();
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(t);
  if (!m) return null;
  const ymd = parseDateLike(`${m[1]}/${m[2]}/${m[3]}`)?.ymd;
  if (!ymd || +m[4] > 23 || +m[5] > 59 || +(m[6] ?? 0) > 59) return null;
  const hms = `${pad(+m[4])}:${m[5]}:${pad(+(m[6] ?? 0))}`;
  if (m[7]) return `${ymd}T${hms}${m[7].toUpperCase() === "Z" ? "Z" : m[7].includes(":") ? m[7] : `${m[7].slice(0, 3)}:${m[7].slice(3)}`}`;
  const naive = Date.parse(`${ymd}T${hms}Z`);
  const off = zoneOffset(tz, naive - zoneOffset(tz, naive) * 60_000);
  return `${ymd}T${hms}${offsetText(off)}`;
}

/**
 * 电话：中国大陆手机号没写国家码（13812345678、86 13812345678）自动补上 +86，其余去掉空格、横线、括号后原样（真实模型走查 10：
 * 会员表 20 个纯数字手机号全被「要是国际格式」拒收）。服务端 normalizeProp 用同一个函数。
 */
export function phoneValue(raw: unknown): unknown {
  if (typeof raw !== "string" && typeof raw !== "number") return raw;
  const s = String(raw).trim().replace(/[\s\-().]/g, "");
  const cn = /^(?:\+?86|0086)?(1[3-9]\d{9})$/.exec(s);
  if (cn) return `+86${cn[1]}`;
  return typeof raw === "number" ? s : String(raw).trim();
}

/** 这些值里有中国大陆手机号没写国家码（导入时会补 +86）：预览里写明 */
export const isBareCnMobile = (raw: unknown): boolean => (typeof raw === "string" || typeof raw === "number") && /^(?:86|0086)?1[3-9]\d{9}$/.test(String(raw).trim().replace(/[\s\-().]/g, ""));

/**
 * 一个单元格 → 属性值（整理脏数据，最终校验交给服务端 normalizeObject）：
 * 空白与「- / N/A / 无」当空；数字、金额、百分比（12% → 0.12）、日期、是 / 否按 build/values.ts 识别；
 * 日期列里的数字按 Excel 日期序号读；选项按值、标题、平台别名对上；多选按逗号、顿号、分号拆；标识与电话里的数字原样当文字。
 * decimal：这一列数字的小数点（画像整列推断或用户确认的；不给时「12,5」「1.234,56」这种只有一种读法的照读，「1.234」按「.」作小数）。
 * rule：模型给这一列的声明（WP11，已核对）——blankTokens 当空、boolMap 读是 / 否、optionMap 把原值对到选项。
 * 整理不了的原样返回（由服务端给出「要是数字」之类的错误）。
 */
export function coerceCell(p: Pick<PropertyDef, "type" | "options">, raw: Cell | undefined, tz = "UTC", decimal?: Decimal | null, rule?: ColumnRule): unknown {
  if (isBlankCell(raw ?? null, blankTokenSet(rule?.blankTokens))) return null;
  const s = typeof raw === "string" ? raw.trim() : (raw as Cell);
  switch (p.type) {
    case "number":
    case "currency":
    case "percentage": {
      const n = parseNumberLike(s, { decimal });
      if (!n) return s;
      // 百分比属性：写了 % 的已经是小数；金额 / 数字属性里写了 % 的保留原数
      return n.kind === "percent" && p.type !== "percentage" ? Number((n.value * 100).toPrecision(12)) : n.value;
    }
    case "boolean": {
      if (s === 1 || s === "1") return true;
      if (s === 0 || s === "0") return false;
      return parseBooleanLike(s, rule?.boolMap) ?? s;
    }
    case "date": {
      const d = parseDateLike(s, { allowSerial: true });
      return d ? d.ymd : typeof s === "number" ? String(s) : s;
    }
    case "datetime": {
      if (typeof s === "number") {
        const d = excelSerialDate(s);
        if (!d) return String(s);
        const secs = Math.round((s - Math.floor(s)) * 86400);
        return parseDatetime(`${d} ${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`, tz) ?? d;
      }
      const str = String(s);
      const full = parseDatetime(str, tz);
      if (full) return full;
      const d = parseDateLike(str);
      return d && !d.time ? parseDatetime(`${d.ymd} 00:00`, tz) : str;
    }
    case "single_select":
      return optionMatcher(p.options ?? [], rule?.optionMap)(String(s)) ?? s;
    case "multi_select": {
      const match = optionMatcher(p.options ?? [], rule?.optionMap);
      return String(s)
        .split(/[,，;；、|]/)
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => match(x) ?? x);
    }
    case "email":
      return String(s).toLowerCase();
    case "phone":
      return phoneValue(s);
    case "identifier":
    case "text":
    case "long_text":
    case "link":
      return typeof s === "number" ? String(s) : s;
    default:
      return s;
  }
}

/** 一行 → 属性值（按映射；没映射的列丢掉；空值不写，按「没给」处理）。decimals：每列数字的小数点；rules：每列的声明（columnRules） */
export function convertRow(row: Record<string, Cell>, mapping: ImportMapping, props: Map<string, PropertyDef>, tz = "UTC", decimals: Record<string, Decimal | null | undefined> = {}, rules: ColumnRules = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [col, prop] of Object.entries(mapping)) {
    if (!prop) continue;
    const p = props.get(prop);
    if (!p) continue;
    const v = coerceCell(p, row[col] ?? null, tz, decimals[col], rules[col]);
    if (v === null || v === undefined || (Array.isArray(v) && !v.length)) continue;
    out[prop] = v;
  }
  return out;
}

// ---------------------------------------------------------------- 个人信息

export type PiiColumn = {
  column: string;
  property: string;
  propertyTitle: string;
  /**
   * contact / personal：属性标了个人信息（Agent 只看到打码后的值）；looks：属性没标，但画像判断这一列像个人信息（会按原样保存）；
   * unverified：属性没标，这次没能确认这一列是不是个人信息（决策服务没答，按安全一侧要所有者同意；会按原样保存）
   */
  level: "contact" | "personal" | "looks" | "unverified";
};

/** 要导入的列里哪些是个人信息（映射了的才算；没映射的不保存，不需要同意）。画像用 build/profile.ts 的 pii 判断 */
export function piiColumnsOf(mapping: ImportMapping, t: Pick<ObjectTypeDef, "properties">, profile: Pick<TableProfile, "columns">): PiiColumn[] {
  const props = new Map(t.properties.filter((p) => !p.retired).map((p) => [p.name, p]));
  const out: PiiColumn[] = [];
  for (const [col, prop] of Object.entries(mapping)) {
    if (!prop) continue;
    const p = props.get(prop);
    if (!p) continue;
    const prof = profile.columns.find((x) => x.column === col);
    if (p.pii === "contact" || p.pii === "personal") out.push({ column: col, property: p.name, propertyTitle: p.title || p.name, level: p.pii });
    else if (prof?.pii && prof.pii.level !== "sensitive") out.push({ column: col, property: p.name, propertyTitle: p.title || p.name, level: "looks" });
    else if (prof?.piiUnverified) out.push({ column: col, property: p.name, propertyTitle: p.title || p.name, level: "unverified" });
  }
  return out;
}

/** 画像判断是健康、宗教这类敏感信息的列：本体不存，导入时不管映射成什么都跳过 */
export const sensitiveColumns = (profile: Pick<TableProfile, "columns">) => profile.columns.filter((c) => c.pii?.level === "sensitive").map((c) => c.column);

/** 同意书的范围（写进 onto_consents.scope）：上传导入或类型定义；哪个本体、哪个类型、哪些属性 */
export type ConsentScope = {
  kind: "upload_import" | "type";
  ontologyId: string;
  type: string;
  typeTitle: string;
  /** 同意存的属性（个人信息属性 + 看起来像个人信息的属性） */
  properties: string[];
  /** 上传导入：文件名、列、行数、导入记录 id */
  file?: string;
  columns?: string[];
  rows?: number;
  importId?: string;
};

/** 同意书正文（写进 onto_consents.text 的快照，中文源文案 + 参数；界面按语言翻译） */
export type ConsentText = { key: string; params?: Record<string, string | number> }[];

export function consentText(s: ConsentScope, columns: PiiColumn[], ontologyTitle: string): ConsentText {
  // 列名和属性名一样时不画箭头（走查 12：「姓名」→「姓名」）
  const pair = (c: PiiColumn) => (c.column === c.propertyTitle ? `「${c.column}」` : `「${c.column}」→「${c.propertyTitle}」`);
  const masked = columns.filter((c) => c.level === "contact" || c.level === "personal").map(pair);
  const looks = columns.filter((c) => c.level === "looks").map(pair);
  const unsure = columns.filter((c) => c.level === "unverified").map(pair);
  const out: ConsentText = [];
  if (s.kind === "upload_import") out.push({ key: msg("把文件「{file}」的 {rows} 行导入「{type}」"), params: { file: s.file ?? "", rows: s.rows ?? 0, type: s.typeTitle } });
  else out.push({ key: msg("允许「{type}」保存个人信息"), params: { type: s.typeTitle } });
  if (masked.length) out.push({ key: msg("含个人信息的列：{list}"), params: { list: masked.join("、") } });
  if (looks.length) out.push({ key: msg("看起来像个人信息、但对应的属性没标成个人信息的列：{list}。这些值会按原样保存，Agent 能看到原值；要打码，请先在类型里把属性标成个人信息"), params: { list: looks.join("、") } });
  if (unsure.length) out.push({ key: msg("这次没能确认是不是个人信息的列：{list}。这些值会按原样保存，Agent 能看到原值；是个人信息的话，请先在类型里把属性标成个人信息"), params: { list: unsure.join("、") } });
  out.push({ key: msg("存在哪里：Kumi 的数据库，本体「{ontology}」里的「{type}」"), params: { ontology: ontologyTitle, type: s.typeTitle } });
  // 只有「看起来像、但属性没标」的列时这些值按原样保存、Agent 能看到原值：不能再写「只显示打码后的值」（走查 11 S5）
  if (masked.length) {
    out.push({ key: msg("谁能看：能查看这个本体的工作空间成员；个人信息在界面、导出和 Agent 里都只显示打码后的值") });
    out.push({ key: msg("Agent 只能看到打码后的值（例如 a***@example.com、手机只留后 4 位）") });
  } else out.push({ key: msg("谁能看：能查看这个本体的工作空间成员") });
  out.push({ key: msg("撤回同意后：这些属性的值立即从全部对象里清掉，Agent 再也看不到；其余业务数据保留") });
  return out;
}
