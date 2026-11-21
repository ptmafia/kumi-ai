// 实体解析（设计 §4.3 resolve_entity；计划 M1-6）：用户说的「双 11」「#1001」→ 本体里的对象。
// 1. 类型：文本里有类型的名称 / 同义词（「双 11 营销活动」）→ 只在这个类型里找，并把类型词去掉；
// 2. 团队维护（stored）：按标题属性匹配（扫描最多 2,000 条，按规范化文本比，所以「双十一」能对上「双 11」）；
// 3. 来源（live）：标题能下推 contains 时下推，否则取一页（≤ 200 条）在内存里匹配；只看实体类型、调用不需要日期的；
// 4. 标识：订单号、外部 ID（identifier 属性、主键）精确匹配；live 时能下推 eq 的下推（事件类型也能查）。
// 规范化：全角转半角、小写、去掉空白与标点、中文数字转阿拉伯数字（十一 → 11）。
// 5. 整句一个也没对上时按词找相近的（wordMatches：换了语言的商品名、带了系统同名后缀的活动名），一律 partial、要用户确认。
// 排序：精确命中（标题等于原文、规范化后相等，或标识相等）排在只是子串命中的前面；只有一个精确命中时 confident: true
// （Agent 直接用它、在回答里说明选了哪个，不追问；计划 M1-8 主会话裁定：「双 11」命中十几个子串候选时每次都被追问，不好用）。
// P1 E4（设计 §12.4）：
// - 对象别名：先查 onto_aliases（规范化后相等，绑定的本体里）→ matchedBy alias、精确命中；
// - 三档 coverage：full = 唯一精确命中，或只有一个候选，或最高一档的候选用上下文分出了唯一一个；partial = 分不出（ambiguous）；none = 没有候选；
// - 上下文消歧（确定性）：最高一档 = 精确命中的那些；没有精确命中时全部包含式候选算同一档（分数差只来自位置，不代表更可能）。
//   画像文字 = 标题 + 类型标题 + 平台（值与选项名）+ 行里已有的一跳 many_to_one 目标标题；上下文去掉要找的文字本身的词后，
//   按中文二字组 / 拉丁字母与数字整词算重合数，唯一最大且 > 0 选它。
import { ApiError, type Context } from "../store";
import { msg, type Params } from "../../shared/i18n/index.ts";
import { templateVars } from "../../shared/ontology/template.ts";
import { scanRaw } from "../engine/tables/query.ts";
import { storedTarget } from "./objects.ts";
import { fetchLive } from "./live.ts";
import type { OntologyRuntime, RuntimeType } from "./runtime.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { OntoAliases } from "../db/entities.ts";
import { getObject } from "./objects.ts";

export type Candidate = {
  _oid: string;
  type: string;
  typeTitle: string;
  title: string;
  score: number;
  /** alias：onto_aliases 的别名命中（P1 E1）；segment：分群名命中（P1 N1） */
  /** context：团队记下的背景记录（本月主推）指向的对象 */
  matchedBy: "name" | "synonym" | "identifier" | "alias" | "segment" | "context";
  mode: "live" | "stored";
  /** 精确命中：标题等于原文、规范化后相等，或标识相等（不是只包含） */
  exact: boolean;
  /** 同名的候选才有：区分它们的字段（属性标题 → 值：编号、链接名、状态、库存……），提问卡的选项照写 */
  detail?: Record<string, unknown>;
};
/** 解析三档（P1 E4）：full = 整句都对上了；partial = 只对上一部分；none = 一个也没对上 */
export type Coverage = "full" | "partial" | "none";
/**
 * confident：coverage 为 full（第一个候选就是要找的）——直接用它，不用问。
 * ambiguous：最高一档有多个候选、上下文也分不出（要追问；记缺口 resolve_partial）。
 */
/**
 * words：整句没有对上任何对象，只按其中的几个词对上的（「Regina Pro 短靴」→ 标题是日文的「[Regina Pro] スクエアトゥ … ショートブーツ」；
 * 模型把排名里的「（同名 · 第 8 个）」改写成「 第 8 个」再查）。这时一律是 partial，要用户确认，words 是对上的那几个词
 */
/**
 * sameName：按词对上时，排在最前的连着几个是同一类型、同一个名字（同一款的几个颜色）——整组的编号（不受 limit 截断）；
 * 原话里没对上的词有数字时不给（「…【商详】 第 8 个」指的是同名里的某一个，不是整组）
 */
export type ResolveResult = { candidates: Candidate[]; confident: boolean; coverage: Coverage; ambiguous: boolean; warnings: { message: string; params?: Params }[]; words?: string[]; sameName?: { title: string; type: string; typeTitle: string; oids: string[] } };
/** 上下文最多看多少字 */
export const RESOLVE_CONTEXT_MAX = 300;

export const RESOLVE_SCAN_MAX = 2000;
const LIVE_PAGE = 200;
const LIVE_PAGE_BIG = 1000;

// normalizeText / cnNumber 挪到了 shared/ontology/normalize-text.ts（P1：缺口、别名、前端共用），这里再导出
export { normalizeText };

/**
 * 消歧用的词：先按空白与标点切开，每段规范化（中文数字转阿拉伯数字），再把拉丁字母与数字的连续段当一个词，
 * 其余文字（中文、日文）取相邻二字组。exclude 里的词去掉（要找的文字本身每个候选都有，不能用来区分）。
 */
export function contextTokens(s: string, exclude?: string): Set<string> {
  const out = new Set<string>();
  for (const piece of String(s ?? "").normalize("NFKC").split(/[\s\p{P}\p{S}_]+/u)) {
    for (const run of normalizeText(piece).match(/[a-z0-9]+|[^a-z0-9]+/g) ?? []) {
      if (/^[a-z0-9]/.test(run)) out.add(run);
      else {
        const ch = [...run];
        for (let i = 0; i + 1 < ch.length; i++) out.add(ch[i] + ch[i + 1]);
      }
    }
  }
  if (exclude) for (const w of contextTokens(exclude)) out.delete(w);
  return out;
}

/**
 * 上下文消歧（纯函数）：top 是最高一档的候选，profiles 是 _oid → 画像文字，context 是用户原话。
 * 重合词数唯一最大且 > 0 时返回那个候选；并列、都是 0、少于两个候选时返回 null。
 */
export function disambiguate(top: Candidate[], profiles: Map<string, string>, context: string, exclude?: string): Candidate | null {
  if (top.length < 2) return null;
  const words = contextTokens(String(context ?? "").slice(0, RESOLVE_CONTEXT_MAX), exclude);
  if (!words.size) return null;
  let best: Candidate | null = null;
  let bestN = 0;
  let tie = false;
  for (const c of top) {
    let n = 0;
    for (const w of contextTokens(profiles.get(c._oid) ?? c.title)) if (words.has(w)) n++;
    if (n > bestN) [best, bestN, tie] = [c, n, false];
    else if (n === bestN && n > 0) tie = true;
  }
  return best && !tie ? best : null;
}

/**
 * 整句没对上时按词找（3008 真实缺口：没解析出的 26 次里 10 次是换了语言的商品名「Regina Pro 短靴」，6 次是带了系统同名后缀的活动名）：
 * 词的切法和上下文消歧同一套（拉丁字母与数字整词、其余文字二字组，contextTokens），只看共有的词，不猜语言、不认关键词。
 * 共有的词里除去纯数字至少 2 个才算；按「原话的词对上了几成」排、其次「标题的词对上了几成」；只留不低于最好一档一半的。
 */
const WORDS_MIN = 2;
export function wordMatches<T extends { title: string }>(text: string, items: T[]): { item: T; score: number; shared: string[] }[] {
  const q = contextTokens(text);
  if (q.size < 2) return [];
  const out: { item: T; score: number; shared: string[] }[] = [];
  for (const item of items) {
    const tw = contextTokens(item.title);
    if (!tw.size) continue;
    const shared = [...q].filter((w) => tw.has(w));
    if (shared.filter((w) => !/^\d+$/.test(w)).length < WORDS_MIN) continue;
    const qc = shared.length / q.size;
    const tc = shared.length / tw.size;
    out.push({ item, score: 0.7 * (0.6 * qc + 0.4 * tc), shared });
  }
  out.sort((a, b) => b.score - a.score);
  const best = out[0]?.score ?? 0;
  return out.filter((x) => x.score >= best / 2);
}

// 带数字的编号（订单号、外部 ID），或链接名这类用连字符 / 下划线连起来的英数串（boots-reginapro-black）
const looksLikeId = (s: string) => /^#?[A-Za-z0-9_\-:/.]{2,80}$/.test(s.trim()) && (/\d/.test(s) || /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)+$/.test(s.trim()));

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

/** scanMax：每个团队维护的类型最多扫多少行（默认 RESOLVE_SCAN_MAX；企划新建页边打字边搜时传得小一些） */
export async function resolveEntity(ctx: Context, rt: OntologyRuntime, q: { text: string; type?: string; limit?: number; context?: string; signal?: AbortSignal; scanMax?: number }): Promise<ResolveResult> {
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
  const profiles = new Map<string, string>();
  /** 候选的原始行（同名时取区分字段） */
  const rows = new Map<string, { t: RuntimeType; r: Record<string, unknown> }>();
  const profileOf = (t: RuntimeType, r: Record<string, unknown>, title: string) => {
    const parts = [title, t.title];
    const platform = r.platform ?? r._platform;
    if (platform !== null && platform !== undefined && platform !== "") {
      parts.push(String(platform));
      const label = t.properties.find((p) => p.name === "platform")?.options?.find((o) => o.value === platform)?.label;
      if (label) parts.push(label);
    }
    // 行里已有的一跳 many_to_one 目标标题（例如每日花费行的 campaign_name），不额外查询
    for (const l of rt.links.values()) {
      if (l.fromType !== t.name || l.cardinality !== "many_to_one") continue;
      const to = rt.types.get(l.toType);
      const v = to ? r[`${to.name.split(".").pop()}_${to.titleProperty}`] : undefined;
      if (typeof v === "string" && v) parts.push(v);
    }
    return parts.join(" ");
  };
  const typeNames = new Set(types.map((t) => t.name));
  /** 名字没对上的行（整句没对上任何对象时按词找，wordMatches） */
  const misses: { t: RuntimeType; r: Record<string, unknown>; title: string; mode: "live" | "stored" }[] = [];

  // 对象别名：规范化后相等（原文和去掉类型词后的文字都试）
  const unitIds = [...(rt.core ? [rt.core.id] : []), ...rt.scenarios.map((u) => u.id)];
  const aliasNorms = [...new Set([normalizeText(raw), norm].filter(Boolean))];
  const aliases = unitIds.length && aliasNorms.length ? await repo(OntoAliases).find({ where: { workspaceId: ctx.workspaceId, ontologyId: In(unitIds), aliasNorm: In(aliasNorms) } }) : [];
  for (const a of aliases) {
    const t = rt.types.get(a.type);
    if (!t || !typeNames.has(t.name) || out.has(a.objectId)) continue;
    try {
      const r: Record<string, unknown> | null =
        t.origin === "native" ? await getObject(ctx, rt, a.objectId) : ((await fetchLive(ctx, rt, t.name, { where: { _oid: a.objectId }, limit: 1, signal: q.signal })).rows[0] ?? null);
      if (!r) continue;
      const title = String(r[t.titleProperty] ?? r._key ?? "");
      put({ _oid: a.objectId, type: t.name, typeTitle: t.title, title, score: 1, matchedBy: "alias", mode: t.origin === "native" ? "stored" : "live", exact: true });
      profiles.set(a.objectId, profileOf(t, r, title));
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      warnings.push({ message: e.source, params: e.params });
    }
  }

  // 分群（P1 N1）：标题、同义词命中 → _oid 写「segment:<分群名>」，Agent 拿它作 query_objects / compute_metric 的 segment
  const rawNorm = normalizeText(raw);
  for (const seg of rt.segments?.values() ?? []) {
    if (q.type && seg.on !== q.type) continue;
    const t = rt.types.get(seg.on);
    if (!t) continue;
    const hits = [seg.def.title, ...(seg.def.synonyms ?? [])].map((w) => score(w, raw, rawNorm)).filter((x): x is NonNullable<typeof x> => !!x);
    const best = hits.sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score)[0];
    if (best) put({ _oid: `segment:${seg.name}`, type: t.name, typeTitle: t.title, title: seg.def.title, score: best.score, matchedBy: "segment", mode: t.origin === "native" ? "stored" : "live", exact: best.exact });
  }

  // 像编号 / 链接名：主键能下推的实时类型先查（商品按链接名一次就取到）；主键精确命中以后，别的实时类型不再按名称翻页（不限类型时省下十几秒）
  const pkPushable = (t: RuntimeType) => t.origin !== "native" && t.primaryKey.some((p) => (t.sources ?? []).some((s) => (s.filters ?? []).some((f) => f.property === p && (f.ops.includes("eq") || f.ops.includes("in")))));
  const ordered0 = idText ? [...types].sort((a, b) => Number(pkPushable(b)) - Number(pkPushable(a))) : types;
  const scanMax = Math.max(1, Math.min(RESOLVE_SCAN_MAX, Math.floor(q.scanMax ?? RESOLVE_SCAN_MAX)));
  for (const t of ordered0) {
    // 调用方不要了（换了搜索词、请求断开）：不再往下扫
    if (q.signal?.aborted) break;
    if (idText && t.origin !== "native" && !pkPushable(t) && [...out.values()].some((c) => c.exact && c.matchedBy === "identifier")) continue;
    const titleOf = (r: Record<string, unknown>) => String(r[t.titleProperty] ?? r._key ?? "");
    const fkProps = new Set([...rt.links.values()].flatMap((l) => (l.fromType === t.name && l.basis === "foreign_key" ? (l.foreignKey?.from ?? []) : [])));
    const idProps = [...new Set([...t.primaryKey.filter((k) => k !== "_auto"), ...t.properties.filter((p) => p.type === "identifier" && !p.retired).map((p) => p.name)])];
    const consider = (r: Record<string, unknown>, mode: "live" | "stored") => {
      const title = titleOf(r);
      const idHit = idText ? idProps.find((p) => r[p] !== null && r[p] !== undefined && String(r[p]).toLowerCase() === idText.toLowerCase()) : undefined;
      if (idHit) {
        // 相等的是指向别的对象的外键（款式的「商品链接名」）时不算精确命中、排在后面，不和那个对象本身（商品）抢
        const byKey = !fkProps.has(idHit);
        put({ _oid: String(r._oid), type: t.name, typeTitle: t.title, title, score: byKey ? 1 : 0.9, matchedBy: "identifier", mode, exact: byKey });
        profiles.set(String(r._oid), profileOf(t, r, title));
        rows.set(String(r._oid), { t, r });
        return;
      }
      const s = score(title, text, norm);
      if (s) {
        put({ _oid: String(r._oid), type: t.name, typeTitle: t.title, title, ...s, mode });
        profiles.set(String(r._oid), profileOf(t, r, title));
        rows.set(String(r._oid), { t, r });
      } else if (title && misses.length < RESOLVE_SCAN_MAX * 4) misses.push({ t, r, title, mode });
    };
    if (t.origin === "native") {
      for await (const r of scanRaw(storedTarget(ctx, rt, t.name), {}, scanMax)) {
        if (q.signal?.aborted) break;
        consider(r, "stored");
      }
      continue;
    }
    // live：标识能下推 eq 的下推（订单号）；名称能下推 contains 的下推；否则实体类型取一页
    try {
      const idPush = idText ? idProps.find((p) => (t.sources ?? []).some((s) => (s.filters ?? []).some((f) => f.property === p && f.ops.includes("eq")))) : undefined;
      // 标识下推：主键能下推时按主键（商品按链接名一次就取到），否则按第一个能下推的标识
      const pkPush = idText ? t.primaryKey.find((p) => (t.sources ?? []).some((s) => (s.filters ?? []).some((f) => f.property === p && (f.ops.includes("eq") || f.ops.includes("in"))))) : undefined;
      const push = pkPush ?? idPush;
      if (push) {
        const r = await fetchLive(ctx, rt, t.name, { where: { [push]: idText }, limit: 20, signal: q.signal });
        for (const row of r.rows) consider(row, "live");
        // 按标识找到了就不再按名称翻；没找到（不是这个类型的编号）照旧按名称找
        if (r.rows.length || t.kind !== "entity" || [...out.values()].some((c) => c.exact && c.matchedBy === "identifier")) continue;
      }
      if (t.kind !== "entity" || needsRange(t)) continue;
      const namePush = (t.sources ?? []).some((s) => (s.filters ?? []).some((f) => f.property === t.titleProperty && f.ops.includes("contains")));
      // 一页就很大的（Shopify 商品一页 250 件）多看几页：大店的商品不在第一页时也找得到
      const big = (t.sources ?? []).some((x) => (x.page?.size?.value ?? 0) >= 200);
      const r = await fetchLive(ctx, rt, t.name, { ...(namePush ? { where: { [t.titleProperty]: { contains: text } } } : {}), limit: big ? LIVE_PAGE_BIG : LIVE_PAGE, signal: q.signal });
      for (const row of r.rows) consider(row, "live");
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      warnings.push({ message: e.source, params: e.params });
    }
  }
  // 整句一个也没对上：按词找相近的（只算 partial，要用户确认）
  let words: string[] | undefined;
  let missed: string[] = [];
  if (!out.size && misses.length) {
    const hits = wordMatches(text, misses);
    for (const h of hits) {
      const { t, r, title, mode } = h.item;
      put({ _oid: String(r._oid), type: t.name, typeTitle: t.title, title, score: h.score, matchedBy: "name", mode, exact: false });
      profiles.set(String(r._oid), profileOf(t, r, title));
      rows.set(String(r._oid), { t, r });
    }
    if (hits.length) {
      words = [...new Set(hits.flatMap((h) => h.shared))];
      // 原话里一个候选都没对上的词（「短靴」「8」）
      missed = [...contextTokens(text)].filter((w) => !words!.includes(w));
    }
  }
  const all = [...out.values()].sort(
    (a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || (a.mode === b.mode ? 0 : a.mode === "stored" ? -1 : 1) || a.title.localeCompare(b.title),
  );
  // 三档：唯一精确命中 / 只有一个候选 → full；最高一档用上下文分出唯一一个 → full（排到第一）；分不出 → partial；没有 → none
  const exact = all.filter((c) => c.exact);
  let chosen: Candidate | null = exact.length === 1 ? exact[0] : all.length === 1 ? all[0] : null;
  if (!chosen && all.length > 1 && q.context) chosen = disambiguate(exact.length ? exact : all, profiles, q.context, raw);
  if (words) chosen = null;
  const coverage: Coverage = !all.length ? "none" : chosen ? "full" : "partial";
  const ordered = chosen ? [chosen, ...all.filter((c) => c !== chosen)] : all;
  const sameTitle = new Map<string, number>();
  for (const c of ordered.slice(0, limit)) sameTitle.set(`${c.type}\u0000${normalizeText(c.title)}`, (sameTitle.get(`${c.type}\u0000${normalizeText(c.title)}`) ?? 0) + 1);
  const candidates = ordered.slice(0, limit).map((c) => {
    const row = rows.get(c._oid);
    const dup = (sameTitle.get(`${c.type}\u0000${normalizeText(c.title)}`) ?? 0) > 1;
    return { ...c, score: Math.round(c.score * 100) / 100, ...(dup && row ? { detail: detailOf(row.t, row.r) } : {}) };
  });
  // 按词对上、排在最前的连着几个同名同类型：整组给出（候选只列前几个，整组按全部算）
  let sameName: ResolveResult["sameName"];
  if (words && all.length > 1 && !missed.some((w) => /^\d+$/.test(w))) {
    const head = all[0];
    const key = (c: Candidate) => `${c.type}\u0000${normalizeText(c.title)}`;
    const end = all.findIndex((c) => key(c) !== key(head));
    const group = end < 0 ? all : all.slice(0, end);
    if (group.length > 1) sameName = { title: head.title, type: head.type, typeTitle: head.typeTitle, oids: group.map((c) => c._oid) };
  }
  return { candidates, confident: coverage === "full", coverage, ambiguous: coverage === "partial", warnings, ...(words ? { words } : {}), ...(sameName ? { sameName } : {}) };
}

/** 同名对象的区分字段：主键 / 编号（最多 2 个）、单选（按选项名，最多 2 个）、数值（最多 2 个）、短文字（最多 1 个）；不含个人信息与标题 */
export function detailOf(t: RuntimeType, r: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const props = t.properties.filter((p) => !p.retired && p.name !== t.titleProperty && (!p.pii || p.pii === "none"));
  const has = (v: unknown) => v !== null && v !== undefined && v !== "";
  const take = (list: typeof props, n: number, value: (p: (typeof props)[number]) => unknown) => {
    for (const p of list.filter((x) => has(r[x.name])).slice(0, n)) out[p.title || p.name] = value(p);
  };
  take(props.filter((p) => t.primaryKey.includes(p.name) || p.type === "identifier"), 2, (p) => r[p.name]);
  take(props.filter((p) => p.type === "single_select"), 2, (p) => p.options?.find((o) => o.value === r[p.name])?.label ?? r[p.name]);
  take(props.filter((p) => p.type === "number" || p.type === "currency"), 2, (p) => r[p.name]);
  take(props.filter((p) => p.type === "text" && !(p.title in out)), 1, (p) => String(r[p.name]).slice(0, 60));
  return out;
}
