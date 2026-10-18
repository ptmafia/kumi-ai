/**
 * 与语言无关的个人信息格式（语言无关设计 §3.1 列的 pii；计划 WP3，审计 #6 #65）：电话、证件号按值的结构认，不看列名。
 * - 电话：libphonenumber-js（max 元数据，带号码类型）。带 + 的按国际号码认；本地写法按地区认——工作空间所在地区排第一，
 *   再试产品覆盖的地区（PHONE_REGIONS）。为了不把金额、日期、编号认成电话，本地写法还要满足：
 *     · 只有数字、空格、- . ( )，8–15 位数字，不是日期的样子；
 *     · 号码类型是手机 / 固话；
 *     · 这个地区拨本地号码要加 0 的（KR JP CN DE FR GB ID VN TH），值必须以 0 开头；不加 0 的（ES PT IT US BR MX），值里要有分隔或括号。
 *   原来按结构认的三种写法（大陆 11 位手机号、日式 0x-xxxx-xxxx、带 + 的国际号码）照旧算电话（只升不降）。
 * - 证件号：带校验位或日期结构的才算——中国 18 位身份证（校验码）、巴西 CPF（两位校验码）、韩国주민등록번호（出生日期 + 性别位；
 *   不带「-」的再要校验位）、印尼 NIK（16 位，省码 + 出生日期）。
 * 只做确定性判断，不调模型。用在：上传画像的格式标签（build/values.ts formatOf）、整段文字的打码（pii-text.ts）、
 * 决策服务没答的列逐格按格式打码（pii-text.ts maskByFormat）。
 */
import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";

/** 产品覆盖的地区：本地写法的电话按这些地区试 */
export const PHONE_REGIONS: readonly CountryCode[] = ["CN", "JP", "KR", "US", "GB", "DE", "FR", "ES", "IT", "PT", "BR", "MX", "ID", "VN", "TH", "TW", "HK", "SG", "MY", "PH", "IN", "AU", "CA"];
/** 本地号码以 0 开头（拨本地号码要加 0）的地区 */
const TRUNK_ZERO = new Set<CountryCode>(["CN", "JP", "KR", "GB", "DE", "FR", "ID", "VN", "TH", "TW", "MY", "AU", "IN", "PH"]);
const PHONE_TYPES = new Set(["MOBILE", "FIXED_LINE", "FIXED_LINE_OR_MOBILE"]);

const PHONE_CHARS = /^\+?[\d\s().-]+$/;
const DATE_LIKE = /^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})$/;
const THOUSANDS = /^\d{1,3}(?:[ .,]\d{3})+$/;
// 原来按结构认的三种写法（照旧算电话）
const CN_MOBILE = /^(?:\+?86)?1[3-9]\d{9}$/;
const JP_PHONE = /^0\d{1,4}-\d{1,4}-\d{3,4}$/;
const INTL_PHONE = /^\+\d[\d\s-]{6,18}$/;

/** 时区 → 地区（只列常见的；认不出返回 undefined，电话照样按 PHONE_REGIONS 试） */
const TZ_REGION: Record<string, CountryCode> = {
  "Asia/Shanghai": "CN", "Asia/Chongqing": "CN", "Asia/Urumqi": "CN", "Asia/Hong_Kong": "HK", "Asia/Taipei": "TW", "Asia/Tokyo": "JP", "Asia/Seoul": "KR",
  "Asia/Singapore": "SG", "Asia/Kuala_Lumpur": "MY", "Asia/Jakarta": "ID", "Asia/Makassar": "ID", "Asia/Jayapura": "ID", "Asia/Bangkok": "TH",
  "Asia/Ho_Chi_Minh": "VN", "Asia/Saigon": "VN", "Asia/Manila": "PH", "Asia/Kolkata": "IN", "Europe/London": "GB", "Europe/Berlin": "DE",
  "Europe/Paris": "FR", "Europe/Madrid": "ES", "Europe/Rome": "IT", "Europe/Lisbon": "PT", "America/Sao_Paulo": "BR", "America/Mexico_City": "MX",
  "America/New_York": "US", "America/Chicago": "US", "America/Denver": "US", "America/Los_Angeles": "US", "America/Toronto": "CA", "Australia/Sydney": "AU",
};
export const regionOfTimezone = (tz: string | undefined): CountryCode | undefined => (tz ? TZ_REGION[tz] : undefined);

const regionsFor = (region?: string): CountryCode[] => {
  const r = region?.toUpperCase() as CountryCode | undefined;
  return r && !PHONE_REGIONS.includes(r) ? [r, ...PHONE_REGIONS] : r ? [r, ...PHONE_REGIONS.filter((x) => x !== r)] : [...PHONE_REGIONS];
};

/** 这个值整格是不是电话号码（region：工作空间所在地区，ISO 3166 两位） */
export function isPhoneNumber(v: string, region?: string): boolean {
  const s = v.trim();
  if (!s || s.length > 24) return false;
  const compact = s.replace(/[\s()-]/g, "");
  if (CN_MOBILE.test(compact) || JP_PHONE.test(s) || INTL_PHONE.test(s)) return true;
  if (!PHONE_CHARS.test(s) || DATE_LIKE.test(s)) return false;
  const digits = s.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return false;
  if (s.startsWith("+")) {
    const p = parsePhoneNumberFromString(s);
    return !!p && p.isValid() && PHONE_TYPES.has(p.getType() ?? "");
  }
  const separated = /[\s().-]/.test(s);
  // 三位一组的写法（612 345 678）也可能是金额：只认手机号
  const grouped = THOUSANDS.test(s);
  for (const r of regionsFor(region)) {
    if (TRUNK_ZERO.has(r) ? !digits.startsWith("0") : !separated) continue;
    const p = parsePhoneNumberFromString(s, r);
    if (p && p.isValid() && (grouped ? p.getType() === "MOBILE" : PHONE_TYPES.has(p.getType() ?? ""))) return true;
  }
  return false;
}

// ---------------------------------------------------------------- 证件号

export type NationalIdKind = "cn_id" | "br_cpf" | "kr_rrn" | "id_nik";

const ID18 = /^\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]$/;
const CPF = /^(\d{3})\.?(\d{3})\.?(\d{3})-?(\d{2})$/;
const RRN = /^(\d{2})(\d{2})(\d{2})(-?)([1-8])(\d{6})$/;
const NIK = /^(\d{2})(\d{4})(\d{2})(\d{2})(\d{2})(\d{4})$/;
/** 印尼的省码 */
const NIK_PROVINCES = new Set([11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 31, 32, 33, 34, 35, 36, 51, 52, 53, 61, 62, 63, 64, 65, 71, 72, 73, 74, 75, 76, 81, 82, 91, 92, 93, 94, 95, 96, 97]);

const validDay = (mm: number, dd: number) => mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;

function cnIdOk(s: string): boolean {
  if (!ID18.test(s)) return false;
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const sum = w.reduce((a, x, i) => a + x * Number(s[i]), 0);
  return "10X98765432"[sum % 11] === s[17].toUpperCase();
}

function cpfOk(s: string): boolean {
  const m = CPF.exec(s);
  if (!m) return false;
  // 不带分隔的 11 位数字只在校验位对得上时算；带了「.」「-」的也要校验位对
  const d = (m[1] + m[2] + m[3] + m[4]).split("").map(Number);
  if (d.every((x) => x === d[0])) return false;
  const check = (n: number) => {
    const sum = d.slice(0, n).reduce((a, x, i) => a + x * (n + 1 - i), 0);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return check(9) === d[9] && check(10) === d[10];
}

function rrnOk(s: string): boolean {
  const m = RRN.exec(s);
  if (!m) return false;
  if (!validDay(Number(m[2]), Number(m[3]))) return false;
  if (m[4] === "-") return true;
  // 不带「-」的 13 位数字：再要校验位（2020 年 10 月以后新发的号码没有校验位，只认带「-」的写法）
  const d = (m[1] + m[2] + m[3] + m[5] + m[6]).split("").map(Number);
  const w = [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5];
  const sum = w.reduce((a, x, i) => a + x * d[i], 0);
  return (11 - (sum % 11)) % 10 === d[12];
}

function nikOk(s: string): boolean {
  const m = NIK.exec(s);
  if (!m) return false;
  if (!NIK_PROVINCES.has(Number(m[1]))) return false;
  const dd = Number(m[3]);
  // 女性的出生日加 40
  return validDay(Number(m[4]), dd > 40 ? dd - 40 : dd) && m[6] !== "0000";
}

/** 整格是不是证件号（带校验位或日期结构），是哪一种 */
export function nationalIdOf(v: string): NationalIdKind | null {
  const s = v.trim();
  if (s.length < 11 || s.length > 18) return null;
  if (cnIdOk(s)) return "cn_id";
  if (cpfOk(s)) return "br_cpf";
  if (rrnOk(s)) return "kr_rrn";
  if (nikOk(s)) return "id_nik";
  return null;
}

/**
 * 一段文字里写法明确的证件号的位置：带「.」「-」的 CPF（123.456.789-09）、带「-」的주민등록번호（900101-1234567）。
 * 不带分隔的长数字不在整段文字里认（广告 id、订单号常常也是 11–16 位），只在整格判断（nationalIdOf）里认。
 */
export const ID_IN_TEXT = /(?<![\d*.-])(?:\d{3}\.\d{3}\.\d{3}-\d{2}|\d{6}-[1-8]\d{6})(?![\d-])/g;
export const idInTextOk = (s: string): boolean => nationalIdOf(s) !== null;
