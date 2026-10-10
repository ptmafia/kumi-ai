// 实体解析（设计 §4.3 resolve_entity；计划 M1-6）：用户说的「双 11」「#1001」→ 本体里的对象。
// 1. 类型：文本里有类型的名称 / 同义词（「双 11 营销活动」）→ 只在这个类型里找，并把类型词去掉；
// 2. 人工维护（stored）：按标题属性匹配（扫描最多 2,000 条，按规范化文本比，所以「双十一」能对上「双 11」）；
// 3. 来源（live）：标题能下推 contains 时下推，否则取一页（≤ 200 条）在内存里匹配；只看实体类型、调用不需要日期的；
// 4. 标识：订单号、外部 ID（identifier 属性、主键）精确匹配；live 时能下推 eq 的下推（事件类型也能查）。
// 规范化：全角转半角、小写、去掉空白与标点、中文数字转阿拉伯数字（十一 → 11）。
// 排序：精确命中（标题等于原文、规范化后相等，或标识相等）排在只是子串命中的前面；只有一个精确命中时 confident: true
// （Agent 直接用它、在回答里说明选了哪个，不追问；计划 M1-8 主会话裁定：「双 11」命中十几个子串候选时每次都被追问，不好用）。
import { ApiError, type Context } from "../store";
import { msg, type Params } from "../../shared/i18n/index.ts";
import { templateVars } from "../../shared/ontology/template.ts";
import { scanRaw } from "../engine/tables/query.ts";
import { storedTarget } from "./objects.ts";
import { fetchLive } from "./live.ts";
import type { OntologyRuntime, RuntimeType } from "./runtime.ts";

export type Candidate = {
  _oid: string;
  type: string;
  typeTitle: string;
  title: string;
  score: number;
  matchedBy: "name" | "synonym" | "identifier";
  mode: "live" | "stored";
  /** 精确命中：标题等于原文、规范化后相等，或标识相等（不是只包含） */
  exact: boolean;
};
/** confident：只有一个精确命中（它排第一）——直接用它，不用问 */
export type ResolveResult = { candidates: Candidate[]; confident: boolean; warnings: { message: string; params?: Params }[] };

export const RESOLVE_SCAN_MAX = 2000;
const LIVE_PAGE = 200;

const DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 一段中文数字（< 1000）→ 数字 */
function cnNumber(s: string): number | null {
  let total = 0;
  let cur = 0;
  let seen = false;
  for (const ch of s) {
    if (ch in DIGIT) {
      cur = cur * 10 + DIGIT[ch];
      seen = true;
    } else if (ch === "十") {
      total += (cur || 1) * 10;
      cur = 0;
      seen = true;
    } else if (ch === "百") {
      total += (cur || 1) * 100;
      cur = 0;
      seen = true;
    } else return null;
  }
  return seen ? total + cur : null;
}

/** 比较用的规范化文本 */
export function normalizeText(s: string): string {
  return String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[零〇一二两三四五六七八九十百]+/g, (m) => {
      const n = cnNumber(m);
      return n === null ? m : String(n);
    })
    .replace(/[\s\p{P}\p{S}]+/gu, (m) => (m.includes("#") ? "#" : ""));
}

const looksLikeId = (s: string) => /^#?[A-Za-z0-9_\-:/.]{2,80}$/.test(s.trim()) && /\d/.test(s);

function score(title: string, raw: string, norm: string): { score: number; matchedBy: "name" | "synonym"; exact: boolean } | null {
  const t = title.toLowerCase();
  const r = raw.trim().toLowerCase();
  const nt = normalizeText(title);
  if (r && t.includes(r)) return { score: t === r ? 1 : t.startsWith(r) ? 0.9 : 0.8, matchedBy: "name", exact: t === r || (!!norm && nt === norm) };
  if (!norm || !nt.includes(norm)) return null;
  return { score: nt === norm ? 0.95 : nt.startsWith(norm) ? 0.85 : 0.75, matchedBy: "synonym", exact: nt === norm };
}

/** 类型的名字（标题、同义词、名字），规范化 */
const typeWords = (t: RuntimeType) => [t.title, t.name, ...(t.synonyms ?? [])].map(normalizeText).filter((w) => w.length >= 2);

/** 来源调用要不要日期（要的话不拿来做名称搜索） */
const needsRange = (t: RuntimeType) => (t.sources ?? []).some((s) => templateVars(s.input ?? {}).some((v) => v.startsWith("range.")));

export async function resolveEntity(ctx: Context, rt: OntologyRuntime, q: { text: string; type?: string; limit?: number; signal?: AbortSignal }): Promise<ResolveResult> {
  const raw = String(q.text ?? "").trim().slice(0, 200);
  if (!raw) throw new ApiError(400, msg("要查找的文字是空的"), { code: "bad_query" });
  const limit = Math.max(1, Math.min(20, Math.floor(q.limit ?? 5)));
  const warnings: ResolveResult["warnings"] = [];
  let text = raw;
  let types: RuntimeType[];
  if (q.type) {
    const t = rt.types.get(q.type);
    if (!t) throw new ApiError(400, msg("没有对象类型「{type}」"), { params: { type: q.type.slice(0, 80) }, code: "unknown_type" });
    types = [t];
  } else {
    // 文本里带了类型词：只在这个类型里找
    const norm = normalizeText(raw);
    const hit = [...rt.types.values()].map((t) => ({ t, w: typeWords(t).filter((w) => norm.includes(w)).sort((a, b) => b.length - a.length)[0] })).filter((x) => x.w);
    if (hit.length === 1 && norm !== hit[0].w) {
      types = [hit[0].t];
      // 去掉类型词（按原文里的写法去不掉时，用规范化后的文本找）
      const words = [hit[0].t.title, ...(hit[0].t.synonyms ?? [])];
      const stripped = words.reduce((s, w) => s.replace(w, ""), raw).trim();
      text = stripped && stripped !== raw ? stripped : norm.replace(hit[0].w, "");
    } else types = [...rt.types.values()];
  }
  const norm = normalizeText(text);
  const out = new Map<string, Candidate>();
  const put = (c: Candidate) => {
    const prev = out.get(c._oid);
    if (!prev || Number(prev.exact) < Number(c.exact) || (prev.exact === c.exact && prev.score < c.score)) out.set(c._oid, c);
  };
  const idText = looksLikeId(text) ? text.trim() : null;

  for (const t of types) {
    const titleOf = (r: Record<string, unknown>) => String(r[t.titleProperty] ?? r._key ?? "");
    const idProps = [...new Set([...t.primaryKey.filter((k) => k !== "_auto"), ...t.properties.filter((p) => p.type === "identifier" && !p.retired).map((p) => p.name)])];
    const consider = (r: Record<string, unknown>, mode: "live" | "stored") => {
      const title = titleOf(r);
      if (idText && idProps.some((p) => r[p] !== null && r[p] !== undefined && String(r[p]).toLowerCase() === idText.toLowerCase())) {
        put({ _oid: String(r._oid), type: t.name, typeTitle: t.title, title, score: 1, matchedBy: "identifier", mode, exact: true });
        return;
      }
      const s = score(title, text, norm);
      if (s) put({ _oid: String(r._oid), type: t.name, typeTitle: t.title, title, ...s, mode });
    };
    if (t.origin === "native") {
      for await (const r of scanRaw(storedTarget(ctx, rt, t.name), {}, RESOLVE_SCAN_MAX)) consider(r, "stored");
      continue;
    }
    // live：标识能下推 eq 的下推（订单号）；名称能下推 contains 的下推；否则实体类型取一页
    try {
      const idPush = idText ? idProps.find((p) => (t.sources ?? []).some((s) => (s.filters ?? []).some((f) => f.property === p && f.ops.includes("eq")))) : undefined;
      if (idPush) {
        const r = await fetchLive(ctx, rt, t.name, { where: { [idPush]: idText }, limit: 20, signal: q.signal });
        for (const row of r.rows) consider(row, "live");
        continue;
      }
      if (t.kind !== "entity" || needsRange(t)) continue;
      const namePush = (t.sources ?? []).some((s) => (s.filters ?? []).some((f) => f.property === t.titleProperty && f.ops.includes("contains")));
      const r = await fetchLive(ctx, rt, t.name, { ...(namePush ? { where: { [t.titleProperty]: { contains: text } } } : {}), limit: LIVE_PAGE, signal: q.signal });
      for (const row of r.rows) consider(row, "live");
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      warnings.push({ message: e.source, params: e.params });
    }
  }
  const all = [...out.values()];
  const candidates = all
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || (a.mode === b.mode ? 0 : a.mode === "stored" ? -1 : 1) || a.title.localeCompare(b.title))
    .slice(0, limit)
    .map((c) => ({ ...c, score: Math.round(c.score * 100) / 100 }));
  return { candidates, confident: all.filter((c) => c.exact).length === 1, warnings };
}
