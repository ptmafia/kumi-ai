/**
 * AI 读区块数据给可撤回改动（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 16；设计 2026-11-22-ptengine-native-design.md §3.4）。
 *
 * 两个 Agent 工具（只在落地页搭建里，compileModuleTools 的 lpTools 编译；跟着技能 landing-page-analysis 按需激活——
 * 用户点了输入框的芯片「根据区块数据给建议」/「让 AI 改这块」（斜杠命令选这个技能，首轮就有），或模型自己判断要用、load_skill 加载它时才加上；
 * 平时不进首轮工具，落地页搭建的首轮工具数不变。server/engine/deferred-tools.ts family "skill"）：
 *   ptengine_page_blocks  只读：这一页每个区块的上线数据（block-metrics.ts blockMetrics，权限同编辑器数据层：页面 view + 档案 view），
 *                         带证据字段——与全页平均、与上一版同一块的差（百分点 / 秒），模型照着写诊断，不自己算。
 *   lp_block_suggest      把 2–3 条有证据的改动方案交给用户：不改页面。服务端校验每条改动（与 module_edit 同一套 applyOps）、
 *                         证据的数字从区块数据里取（模型只指出哪块、哪项、跟谁比），结果 details 是建议卡（对话里 TOOL_CARDS 挂出来）。
 * 用法写在内置技能 landing-page-analysis（按需加载），系统提示词不加说明。
 *
 * 卡上的动作（用户点，不经模型）：
 *   采用 = POST /landing-pages/:id/block-suggestions/adopt → adoptBlockSuggestion：一笔 module_edit 同形状的修订（source ai、记会话、
 *          标签「区块数据建议：标题（依据：…）」、origin 记这条建议），编辑器照返回的 ops 在画布上应用（进撤销栈），toast「已改 · 撤回」；
 *          撤回走已有的 POST /landing-pages/:id/revisions/:rev/undo（再写一笔「撤回：…」，两笔都在历史里，origin 相同）。不会自动发布。
 *   状态 = GET /landing-pages/:id/block-suggestions?session=&step= → blockSuggestionStates：已采用 / 已撤回 / 碰到的块被改过（stale）。
 * 碰到的块：基线里每个被改到的顶层区块的指纹（插入 / 移到页面顶层时还有区块顺序）；采用时修订号变了也没关系，只要这几块没被改过——
 * 先采用第 1 条再采用不相干的第 2 条照常可以；碰到的块被人改过就拒绝（suggestion_stale），不悄悄覆盖人的改动。
 */
import { createHash } from "node:crypto";
import { Type } from "typebox";
import type { KumiTool, ChordContext, AgentToolResult } from "../engine/agent-types.ts";
import type { ToolContext } from "../engine/tools.ts";
import { ApiError, fail, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { LP_ANALYSIS_NAME } from "../../shared/builtin-skills.ts";
import type { BlockDevice, BlockMetricValues, BlockMetricsResult, BlockRangeKind, PageMetricValues } from "../../shared/landing-pages/block-metrics.ts";
import {
  BLOCK_SUGGEST_TOOL,
  BLOCK_SUGGESTIONS_MAX,
  PAGE_BLOCKS_TOOL,
  SUGGESTION_BLOCK_METRICS,
  SUGGESTION_EVIDENCE_MAX,
  SUGGESTION_PAGE_METRICS,
  suggestionOrigin,
  isBlockSuggestionsDetails,
  type AdoptSuggestionResult,
  type BlockSuggestion,
  type BlockSuggestionStates,
  type BlockSuggestionsDetails,
  type SuggestionBlockMetric,
  type SuggestionChange,
  type SuggestionEvidence,
  type SuggestionPageMetric,
  type SuggestionState,
} from "../../shared/landing-pages/block-suggestions.ts";

/** 服务端步骤名（审批、事件用；会话里的步骤名由前端 conversation/labels.ts 生成） */
// i18n-ignore：服务端步骤名
export const BLOCK_TOOL_LABELS = { [PAGE_BLOCKS_TOOL]: "读取区块数据", [BLOCK_SUGGEST_TOOL]: "给出区块数据建议" } as Record<string, string>;

type Kit = {
  check(tc: ToolContext, context: ChordContext): Promise<void>;
  markIdempotent(tc: ToolContext, name: string, value: boolean): void;
  textResult(value: unknown): AgentToolResult<Record<string, never>>;
};

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const zh = (e: ApiError) => translate("zh", e.source, e.params as never);
const userLocale = async (userId: string): Promise<Locale> => (await import("../forms/service.ts")).userLocale(userId);

/** 工具结果里的拒绝：不抛异常，模型看到原因与错误码照着改 */
class Refusal extends Error {
  constructor(
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

// ── 指纹：被改到的顶层区块 ─────────────────────────────

/** 区块顺序这个「块」的 id（插入 / 移动到页面顶层时） */
const ORDER = "$order";
const sha = (s: string) => createHash("sha1").update(s).digest("hex");
const sel = (id: string) => `[data-pt-id="${id.replace(/["\\]/g, "\\$&")}"]`;

/** 元素所在的顶层区块（body 的直接子元素）；元素就是 body 时是区块顺序 */
function topOf(doc: Document, id: string): string | null {
  const el = doc.querySelector(sel(id));
  if (!el) return null;
  if (el === doc.body) return ORDER;
  let cur: Element = el;
  while (cur.parentElement && cur.parentElement !== doc.body) cur = cur.parentElement;
  return cur.parentElement === doc.body ? (cur.getAttribute("data-pt-id") ?? null) : null;
}

/** 一个顶层区块（或区块顺序）现在的指纹；不在了是 "missing" */
function printOf(doc: Document, id: string): string {
  if (id === ORDER) return sha(Array.from(doc.body.children).map((c) => c.getAttribute("data-pt-id") ?? "").join("|"));
  const el = doc.querySelector(sel(id));
  return el ? sha(el.outerHTML) : "missing";
}

type Op = { op: string; id?: string; parentId?: string; html?: string; text?: string; attrs?: unknown; classes?: unknown };

/** 一笔改动碰到的顶层区块（按基线文档）与它们的指纹 */
function touchedOf(doc: Document, ops: Op[]): { id: string; sha: string }[] {
  const ids = new Set<string>();
  for (const o of ops) for (const ref of [o.id, o.parentId]) {
    if (!ref) continue;
    const top = topOf(doc, ref);
    if (top) ids.add(top);
  }
  return [...ids].map((id) => ({ id, sha: printOf(doc, id) }));
}

const textOf = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
const firstId = (html: string | undefined) => /data-pt-id="([^"]+)"/.exec(html ?? "")?.[1] ?? null;
function blockNameOf(doc: Document, id: string | null): string | null {
  if (!id) return null;
  const top = topOf(doc, id);
  if (!top || top === ORDER) return null;
  return doc.querySelector(sel(top))?.getAttribute("data-pt-name") || null;
}

/** 改动里的每一处（「看改动」逐处对照）：改前按基线，改后按应用后的文档 */
function changesOf(before: Document, after: Document, ops: Op[]): SuggestionChange[] {
  return ops.slice(0, 40).map((o): SuggestionChange => {
    if (o.op === "set") {
      const el = before.querySelector(sel(o.id!));
      const block = blockNameOf(before, o.id!);
      return o.text !== undefined ? { id: o.id!, block, kind: "text", before: textOf(el), after: o.text.replace(/\s+/g, " ").trim().slice(0, 140) } : { id: o.id!, block, kind: "style" };
    }
    if (o.op === "insert") {
      const id = firstId(o.html);
      const el = id ? after.querySelector(sel(id)) : null;
      return { id, block: (id && blockNameOf(after, id)) || el?.getAttribute("data-pt-name") || null, kind: "insert", after: textOf(el) };
    }
    if (o.op === "delete") return { id: null, block: blockNameOf(before, o.id!), kind: "delete", before: textOf(before.querySelector(sel(o.id!))) };
    if (o.op === "move") {
      // 移到哪：改后紧跟在它后面的那一块（顶层区块写块名，块内写那一处的文字）；后面没有了是 null（移到最后）
      const moved = after.querySelector(sel(o.id!));
      const next = moved?.nextElementSibling ?? null;
      const to = next ? next.getAttribute("data-pt-name") || textOf(next).slice(0, 40) || null : null;
      return { id: o.id!, block: blockNameOf(before, o.id!) ?? before.querySelector(sel(o.id!))?.getAttribute("data-pt-name") ?? null, kind: "move", to };
    }
    // replace：根沿用被替换元素的 id
    return { id: o.id!, block: blockNameOf(before, o.id!), kind: "replace", before: textOf(before.querySelector(sel(o.id!))), after: textOf(after.querySelector(sel(o.id!))) };
  });
}

// ── 给模型看的区块数据（带证据字段） ─────────────────────────

const pct = (r: number | null | undefined) => (r === null || r === undefined ? null : Math.round(r * 1000) / 10);
const sec = (s: number | null | undefined) => (s === null || s === undefined ? null : Math.round(s * 10) / 10);
const diffPt = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || b === null || b === undefined ? null : Math.round((a - b) * 1000) / 10);
const diffSec = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || b === null || b === undefined ? null : Math.round((a - b) * 10) / 10);
const compact = <T extends Record<string, unknown>>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as Partial<T>;

function blockVals(m: BlockMetricValues | null) {
  if (!m) return null;
  return compact({ impressions: m.impressions, impressionRatePct: pct(m.impressionRate), avgStaySec: sec(m.avgStaySec), exitRatePct: pct(m.exitRate), conversionRatePct: pct(m.conversionRate) });
}
function vsOf(m: BlockMetricValues | null, base: BlockMetricValues | null) {
  if (!m || !base) return null;
  return compact({ impressionRate: diffPt(m.impressionRate, base.impressionRate), avgStaySec: diffSec(m.avgStaySec, base.avgStaySec), exitRate: diffPt(m.exitRate, base.exitRate), conversionRate: diffPt(m.conversionRate, base.conversionRate) });
}
function pageVals(p: PageMetricValues | null) {
  if (!p) return null;
  return compact({ visitors: p.visitors, pv: p.pv, avgDurationSec: sec(p.avgDurationSec), bounceRatePct: pct(p.bounceRate), exitRatePct: pct(p.exitRate), conversionRatePct: pct(p.conversionRate) });
}

// i18n-ignore：给模型看的状态说明（level none 时告诉用户的方向；回答时用用户的语言转述）
const NONE_NEXT: Record<string, string> = {
  not_published: "页面还没发布：没有访问数据。告诉用户点编辑器区块数据层空状态框里的按钮（「发布」），发布到自己的域名后就有数。",
  kumi_address: "页面发在 Kumi 地址上：Ptengine 只采集客户自己域名上的页面。告诉用户点区块数据层空状态框里已有的「发布到我的域名」按钮（不用去别的页面）。",
  domain_issue: "页面所在的域名现在不可用：请用户到资产库的域名里处理。",
  no_profile: "页面所在的域名没绑 Ptengine 档案：请用户在落地页「数据」或「优化」页签顶部的「先接上 Ptengine」卡里点「选择档案」。",
  reconnect: "Ptengine 档案需要重新连接：请档案的管理者在档案详情里重新连接。",
  awaiting_registration: "还在等 Ptengine 登记这个域名：请用户在 Ptengine 档案设置里加上主域，再到落地页「数据」或「优化」页签的「先接上 Ptengine」卡里点重新检查。",
  v5_not_enabled: "档案还没开通新版分析：请用户到 Ptengine 开通后，在落地页「数据」页签的「Ptengine 分析」或编辑器数据层点「重新检查」。",
};

/** ptengine_page_blocks 的结果（给模型）：比率是百分数（24.1 = 24.1%），vsPage / vsPrevious 是差值（百分点 / 秒），n 是第几块 */
function blocksForModel(pageId: string, name: string, r: BlockMetricsResult) {
  const s = r.state;
  if (r.level === "none") {
    return {
      ok: true,
      page: { id: pageId, name },
      state: s.state,
      level: "none",
      actions: s.actions.map((a) => a.kind),
      // i18n-ignore：给模型看的说明
      next: `${NONE_NEXT[s.state] ?? "现在取不到区块数据（状态 " + s.state + "）：照编辑器数据层 / 落地页「数据」页签「Ptengine 分析」里的下一步告诉用户。"}没有数据时不要编数字；用户愿意的话可以先按页面内容给建议（lp_block_suggest 的 evidence 留空）。`,
    };
  }
  const blocks = r.blocks.map((b, i) =>
    compact({
      n: i + 1,
      id: b.id,
      name: b.name,
      section: b.section,
      isNew: b.isNew || undefined,
      status: b.status,
      ...(blockVals(b.metrics) ?? {}),
      vsPage: vsOf(b.metrics, r.average),
      previous: blockVals(b.previous),
      vsPrevious: vsOf(b.metrics, b.previous),
    }),
  );
  const notes: string[] = [];
  // i18n-ignore：给模型看的说明
  if (r.level === "page") notes.push(`只有整页数据（原因 ${r.fallback ?? s.state}）：区块级数字取不到，证据用页面级指标（lp_block_suggest 的 evidence 不写 block）。`);
  // i18n-ignore：给模型看的说明
  if (r.insufficient) notes.push("样本不足（曝光都不到 100 次）：数字仅供参考，诊断里要说明。");
  // i18n-ignore：给模型看的说明
  if (r.draftChanged) notes.push("草稿有没发布的改动：数据是线上那一版的，画布上改过的块数字可能对不上。");
  // i18n-ignore：给模型看的说明
  if (r.range?.spansVersions) notes.push("时间范围早于这一版上线：更早的访问也按这一版的区块位置算。");
  return compact({
    ok: true,
    page: { id: pageId, name },
    state: s.state,
    level: r.level,
    device: r.device,
    range: r.range ? { kind: r.range.kind, from: r.range.from, to: r.range.to } : null,
    version: r.version,
    goal: r.goal,
    pageMetrics: pageVals(r.page),
    average: blockVals(r.average),
    previous: r.previous ? compact({ version: r.previous.version, from: r.previous.from, to: r.previous.to, page: pageVals(r.previous.page), average: blockVals(r.previous.average) }) : null,
    blocks: r.level === "blocks" ? blocks : undefined,
    notes: notes.length ? notes : undefined,
    // i18n-ignore：给模型看的说明
    next: "按技能 landing-page-analysis 写 2–3 条诊断（每条指出区块、指标、与全页或上一版的差），先 module_read 看结构，再用 lp_block_suggest 一次交出（不要直接 module_edit）。",
  });
}

// ── why 里的数字核对（语言无关：只按数字认） ─────────────────

/** 一段文字里的数字（全角先折成半角；千分位逗号去掉），统一成最多一位小数的字符串 */
export function numbersIn(text: string): string[] {
  const t = text.normalize("NFKC").replace(/(\d),(\d{3})/g, "$1$2");
  return [...t.matchAll(/\d+(?:\.\d+)?/g)].map((m) => norm(Number(m[0])));
}
const norm = (n: number) => String(Math.round(n * 10) / 10);
/** 一个比率 / 秒数在界面与工具结果里可能的写法（百分数一位小数或取整、秒取整或一位小数） */
function variants(v: number, rate: boolean): string[] {
  const x = rate ? v * 100 : v;
  return [norm(x), norm(Math.round(x))];
}
/** 本条证据里的数字（数值、对比值、第几块、第几版、两者的差） */
function evidenceNumbers(ev: SuggestionEvidence[]): Set<string> {
  const out = new Set<string>();
  for (const e of ev) {
    const rate = !(e.metric === "avgStaySec" || e.metric === "avgDurationSec");
    for (const v of variants(e.value, rate)) out.add(v);
    if (e.block) out.add(String(e.block.n));
    if (e.compare) {
      for (const v of variants(e.compare.value, rate)) out.add(v);
      for (const v of variants(Math.abs(e.value - e.compare.value), rate)) out.add(v);
      if (e.compare.version) out.add(String(e.compare.version));
    }
  }
  return out;
}
/** 区块数据（给模型的那份结果里的所有数）与页面原文里的数 */
function knownNumbers(r: BlockMetricsResult | null, doc: Document): Set<string> {
  const out = new Set<string>(numbersIn(doc.body?.textContent ?? ""));
  if (!r) return out;
  for (const n of numbersIn(JSON.stringify(blocksForModel("", "", r)))) out.add(n);
  return out;
}

// ── 证据（数字由服务端取） ─────────────────────────────

type EvidenceInput = { block?: string; metric: string; against?: "page" | "previous" };

function resolveEvidence(r: BlockMetricsResult, e: EvidenceInput, i: number, j: number): SuggestionEvidence {
  const where = `第 ${i + 1} 条建议的第 ${j + 1} 条证据`;
  if (e.block) {
    // i18n-ignore：给模型看的拒绝原因
    if (r.level !== "blocks") throw new Refusal(`${where}写了区块，但这一页现在只有${r.level === "page" ? "整页" : "没有"}数据：证据去掉 block，用页面级指标（bounceRate / avgDurationSec / exitRate / conversionRate）。`, { error: "no_block_data" });
    const idx = r.blocks.findIndex((b) => b.id === e.block || b.name === e.block);
    // i18n-ignore：给模型看的拒绝原因
    if (idx < 0) throw new Refusal(`${where}的区块「${e.block}」不在区块数据里：block 用 ptengine_page_blocks 结果里的 id。`, { error: "unknown_block" });
    const b = r.blocks[idx]!;
    const metric = e.metric as SuggestionBlockMetric;
    // i18n-ignore：给模型看的拒绝原因
    if (!(SUGGESTION_BLOCK_METRICS as readonly string[]).includes(metric)) throw new Refusal(`${where}：区块指标只能是 ${SUGGESTION_BLOCK_METRICS.join(" / ")}。`, { error: "invalid_metric" });
    const value = b.metrics?.[metric];
    // i18n-ignore：给模型看的拒绝原因
    if (value === null || value === undefined) throw new Refusal(`${where}：第 ${idx + 1} 块「${b.name}」没有${metric === "conversionRate" ? "转化率（页面没选转化目标）" : "这项数据"}，换一项证据。`, { error: "no_value" });
    let compare: SuggestionEvidence["compare"] = null;
    if (e.against === "page") {
      const v = r.average?.[metric];
      if (v !== null && v !== undefined) compare = { against: "page", value: v };
    } else if (e.against === "previous") {
      const v = b.previous?.[metric];
      // i18n-ignore：给模型看的拒绝原因
      if (v === null || v === undefined || !r.previous) throw new Refusal(`${where}：第 ${idx + 1} 块没有上一版的数据，against 改用 page（全页平均）。`, { error: "no_previous" });
      compare = { against: "previous", value: v, version: r.previous.version };
    }
    return { block: { id: b.id, n: idx + 1, name: b.name }, metric, value, compare, ...(b.status === "low_sample" ? { lowSample: true } : {}) };
  }
  const metric = e.metric as SuggestionPageMetric;
  // i18n-ignore：给模型看的拒绝原因
  if (!(SUGGESTION_PAGE_METRICS as readonly string[]).includes(metric)) throw new Refusal(`${where}：页面级指标只能是 ${SUGGESTION_PAGE_METRICS.join(" / ")}（区块指标要写 block）。`, { error: "invalid_metric" });
  const value = r.page?.[metric];
  // i18n-ignore：给模型看的拒绝原因
  if (value === null || value === undefined) throw new Refusal(`${where}：页面没有这项数据，换一项证据。`, { error: "no_value" });
  let compare: SuggestionEvidence["compare"] = null;
  if (e.against === "previous") {
    const v = r.previous?.page?.[metric];
    // i18n-ignore：给模型看的拒绝原因
    if (v === null || v === undefined) throw new Refusal(`${where}：没有上一版的页面数据，去掉 against。`, { error: "no_previous" });
    compare = { against: "previous", value: v, version: r.previous!.version };
  }
  return { block: null, metric, value, compare };
}

// 修订标签里的依据（界面语言）
const METRIC_NAME: Record<string, string> = {
  impressionRate: msg("曝光率"),
  avgStaySec: msg("平均停留"),
  exitRate: msg("流失率"),
  conversionRate: msg("转化率"),
  bounceRate: msg("跳出率"),
  avgDurationSec: msg("平均停留"),
};
const isSeconds = (m: string) => m === "avgStaySec" || m === "avgDurationSec";
function valueText(ui: Locale, metric: string, v: number): string {
  return isSeconds(metric) ? translate(ui, msg("{n} 秒"), { n: Math.round(v) }) : `${Math.round(v * 1000) / 10}%`;
}
export function evidenceText(ui: Locale, e: SuggestionEvidence): string {
  const name = translate(ui, METRIC_NAME[e.metric] ?? e.metric);
  const head = e.block
    ? translate(ui, msg("第 {n} 块「{block}」{metric} {value}"), { n: e.block.n, block: e.block.name, metric: name, value: valueText(ui, e.metric, e.value) })
    : translate(ui, msg("整页{metric} {value}"), { metric: name, value: valueText(ui, e.metric, e.value) });
  if (!e.compare) return head;
  const cmp = e.compare.against === "page" ? translate(ui, msg("全页平均 {value}"), { value: valueText(ui, e.metric, e.compare.value) }) : translate(ui, msg("第 {v} 版 {value}"), { v: e.compare.version ?? "", value: valueText(ui, e.metric, e.compare.value) });
  return translate(ui, msg("{head}（{compare}）"), { head, compare: cmp });
}
/** 采用那一笔修订的标签：来源「区块数据建议」+ 标题 + 依据（最多两条证据） */
export function adoptLabel(ui: Locale, s: Pick<BlockSuggestion, "title" | "evidence">): string {
  if (!s.evidence.length) return translate(ui, msg("区块数据建议：{title}（依据：页面内容）"), { title: s.title });
  return translate(ui, msg("区块数据建议：{title}（依据：{evidence}）"), { title: s.title, evidence: s.evidence.slice(0, 2).map((e) => evidenceText(ui, e)).join(translate(ui, msg("；"))) });
}

// ── 工具 ─────────────────────────────────────────────

// i18n-ignore：给模型看的参数说明
const rangeParam = Type.Optional(Type.Union([Type.Literal("since_version"), Type.Literal("7d"), Type.Literal("30d"), Type.Literal("custom")], { description: "时间范围：since_version 这一版上线以来（默认）/ 7d / 30d / custom（带 from、to）。照用户消息里写的范围" }));
// i18n-ignore：给模型看的参数说明
const deviceParam = Type.Optional(Type.Union([Type.Literal("pc"), Type.Literal("phone")], { description: "设备：pc / phone（手机）。照用户消息里写的设备；不写是 pc" }));
const dayParam = Type.Optional(Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }));
// i18n-ignore：给模型看的参数说明
const idParam = Type.String({ maxLength: 80, description: "落地页的资产 id（搭建目标）" });

type ReadP = { id: string; device?: BlockDevice; range?: BlockRangeKind; from?: string; to?: string };
type SuggestP = ReadP & { baseRev: number; suggestions: { title: string; why?: string; evidence?: EvidenceInput[]; change: unknown }[] };

export async function compileBlockTools(tc: ToolContext, kit: Kit): Promise<KumiTool<ToolContext>[]> {
  for (const name of [PAGE_BLOCKS_TOOL, BLOCK_SUGGEST_TOOL]) {
    tc.labels.set(name, BLOCK_TOOL_LABELS[name]!);
    tc.approvalPolicy.set(name, () => false);
    kit.markIdempotent(tc, name, name === PAGE_BLOCKS_TOOL);
  }
  const ok = (v: unknown) => kit.textResult({ ok: true, ...(v as object) });
  const refused = (message: string, extra: Record<string, unknown> = {}) => ({ ...kit.textResult({ ok: false, ...extra, message }), isError: true }) as AgentToolResult<Record<string, never>>;
  const guarded =
    <P,>(fn: (p: P, t: ToolContext, callId: string) => Promise<AgentToolResult<unknown>>) =>
    async (id: string, p: P, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) => {
      await kit.check(t, context);
      try {
        return await fn(p, t, id);
      } catch (e) {
        if (e instanceof Refusal) return refused(e.message, e.extra);
        if (e instanceof ApiError) return refused(zh(e), { ...(e.code ? { error: e.code } : {}), ...(e.details ?? {}) });
        throw e;
      }
    };

  /** 页面（要能看 / 能改）与它的数据：权限同编辑器数据层（blockMetrics 自己按页面 view + 档案 view） */
  const fetchMetrics = async (ctx: Context, p: ReadP, analysisGoal: string | null): Promise<BlockMetricsResult> => {
    const { blockMetrics } = await import("./block-metrics.ts");
    const r = await blockMetrics(asUser(ctx), p.id, { device: p.device === "phone" ? "phone" : "pc", range: p.range ?? "since_version", ...(p.range === "custom" ? { from: p.from, to: p.to } : {}), goal: analysisGoal });
    if (r.state.state === "no_access") {
      const owner = r.state.actions.find((a) => a.kind === "request_access")?.contact?.name;
      // i18n-ignore：给模型看的拒绝原因
      throw new Refusal(`你（这次对话的用户）看不到这个页面所在域名绑定的 Ptengine 档案，读不了区块数据。告诉用户请档案的所有者${owner ? `（${owner}）` : ""}在资产库里把档案分享给他（至少查看）。`, { error: "no_access", state: "no_access", ...(owner ? { contact: owner } : {}) });
    }
    return r;
  };
  const loadRow = async (ctx: Context, id: string, need: "view" | "edit") => {
    const { loadPage } = await import("./service.ts");
    const { row, asset } = await loadPage(asUser(ctx), id, need);
    const { settingsOf } = await import("./seo.ts");
    // 转化目标与界面同一套（shared defaultGoal：存着的还在就用它，否则档案的 kumi_form_submit）
    const { pageGoalFor } = await import("./block-metrics.ts");
    return { row, name: asset.name, goal: await pageGoalFor(asUser(ctx), row.id, settingsOf(row).analysisGoal ?? null) };
  };

  const readParams = Type.Object({ id: idParam, device: deviceParam, range: rangeParam, from: dayParam, to: dayParam });
  const read = {
    name: PAGE_BLOCKS_TOOL,
    label: BLOCK_TOOL_LABELS[PAGE_BLOCKS_TOOL],
    // i18n-ignore：给模型看的工具说明
    description: "只读：这个落地页上线后每个区块的数据（曝光率、平均停留、流失率、转化率，与全页平均、上一版的差）。用户要按数据改页面、问哪块有问题时用；做法见技能 landing-page-analysis。",
    parameters: readParams,
    executionMode: "sequential",
    execute: guarded<ReadP>(async (p, t) => {
      const { row, name, goal } = await loadRow(t.ctx, p.id, "view");
      const r = await fetchMetrics(t.ctx, p, goal);
      return ok(blocksForModel(row.id, name, r));
    }),
  };

  const evidenceSchema = Type.Object({
    // i18n-ignore：给模型看的参数说明
    block: Type.Optional(Type.String({ maxLength: 80, description: "区块 id（ptengine_page_blocks 结果里 blocks[].id）；页面级证据不写" })),
    // i18n-ignore：给模型看的参数说明
    metric: Type.String({ maxLength: 40, description: "区块：impressionRate / avgStaySec / exitRate / conversionRate；页面级：bounceRate / avgDurationSec / exitRate / conversionRate" }),
    // i18n-ignore：给模型看的参数说明
    against: Type.Optional(Type.Union([Type.Literal("page"), Type.Literal("previous")], { description: "跟谁比：page 全页平均 / previous 上一版；不写不比" })),
  });
  const suggestParams = Type.Object({
    id: idParam,
    // i18n-ignore：给模型看的参数说明
    baseRev: Type.Integer({ minimum: 0, description: "这些改动基于的修订号：刚 module_read 读到的 rev" }),
    device: deviceParam,
    range: rangeParam,
    from: dayParam,
    to: dayParam,
    suggestions: Type.Array(
      Type.Object({
        // i18n-ignore：给模型看的参数说明
        title: Type.String({ minLength: 1, maxLength: 80, description: "一句话的改法（用户的语言），例如「中段按钮补上退款承诺」" }),
        // i18n-ignore：给模型看的参数说明
        why: Type.Optional(Type.String({ maxLength: 240, description: "为什么这么改：只写推断（用户的语言），不写数字——数字由 evidence 显示；写了找不到出处的数字会被退回" })),
        // i18n-ignore：给模型看的参数说明
        evidence: Type.Optional(Type.Array(evidenceSchema, { maxItems: SUGGESTION_EVIDENCE_MAX, description: "证据（数字由平台从区块数据里取，你只指出哪块、哪项、跟谁比）；没有区块数据、按页面内容给的建议留空" })),
        // i18n-ignore：给模型看的参数说明
        change: Type.Unknown({ description: "改动：与 module_edit 的落地页 op 数组同形状（基于 baseRev 的内容）" }),
      }),
      { minItems: 1, maxItems: BLOCK_SUGGESTIONS_MAX },
    ),
  });
  const suggest = {
    name: BLOCK_SUGGEST_TOOL,
    label: BLOCK_TOOL_LABELS[BLOCK_SUGGEST_TOOL],
    // i18n-ignore：给模型看的工具说明
    description: "把 1–3 条有证据的改动方案交给用户（不改页面）：对话里出建议卡，用户逐条看改动、采用（一笔可撤回的修订）。按区块数据给建议时用它，不要直接 module_edit；做法见技能 landing-page-analysis。",
    parameters: suggestParams,
    executionMode: "sequential",
    execute: guarded<SuggestP>(async (p, t, callId) => {
      const { requireEdit, authorize } = await import("../store");
      requireEdit(t.ctx.apiKeyId ? t.ctx : await authorize(t.ctx.userId, t.ctx.workspaceId));
      const { row, name, goal } = await loadRow(t.ctx, p.id, "edit");
      // i18n-ignore：给模型看的拒绝原因
      if (row.draftRev !== p.baseRev) throw new Refusal(`baseRev 不是现在的修订号（现在是 ${row.draftRev}，用户在编辑器里改过）：先 module_read 重读，在新内容上重写这些改动。`, { error: "stale_rev", currentRev: row.draftRev });
      const list = Array.isArray(p.suggestions) ? p.suggestions.slice(0, BLOCK_SUGGESTIONS_MAX) : [];
      // i18n-ignore：给模型看的拒绝原因
      if (!list.length) throw new Refusal("suggestions 至少一条。", { error: "invalid_suggestions" });
      const anyEvidence = list.some((s) => Array.isArray(s.evidence) && s.evidence.length);
      const metrics = anyEvidence ? await fetchMetrics(t.ctx, p, goal) : null;
      // i18n-ignore：给模型看的拒绝原因
      if (metrics && metrics.level === "none") throw new Refusal(`这一页现在没有区块数据（${metrics.state.state}）：evidence 留空、按页面内容给建议，并告诉用户怎么接上数据。`, { error: "no_data", state: metrics.state.state });
      const { core } = await import("./core.ts");
      const { applyOps, OPS_SHAPE } = await import("./ops.ts");
      const { opsOf, opsSummary } = await import("./adapter.ts");
      const ui = await userLocale(t.ctx.userId);
      const base = core.parse(row.draft);
      const suggestions: BlockSuggestion[] = list.map((s, i) => {
        const evidence = (Array.isArray(s.evidence) ? s.evidence : []).slice(0, SUGGESTION_EVIDENCE_MAX).map((e, j) => resolveEvidence(metrics!, e, i, j));
        const r = applyOps(row.draft, opsOf(s.change));
        if (!r.ok)
          // i18n-ignore：给模型看的拒绝原因
          throw new Refusal(`第 ${i + 1} 条建议的改动没通过校验：第 ${r.index + 1} 步（${r.code}${r.ptId ? `，${r.ptId}` : ""}）。按 module_edit 的规则改好再交（整次都没有交给用户）。`, { error: "invalid_ops", suggestion: i + 1, index: r.index, rule: r.code, ...(r.code === "INVALID_OPS" || r.code === "INVALID_OP" ? { expected: OPS_SHAPE } : {}) });
        // i18n-ignore：给模型看的拒绝原因
        if (!r.ops.length) throw new Refusal(`第 ${i + 1} 条建议没有改动：change 写要改的 op。`, { error: "empty_change", suggestion: i + 1 });
        const ops = r.ops as unknown as Op[];
        const after = core.parse(r.source);
        return {
          key: `s${i + 1}`,
          title: String(s.title).trim().slice(0, 80),
          why: s.why ? String(s.why).trim().slice(0, 240) : null,
          evidence,
          ops: r.ops as unknown[],
          changes: changesOf(base, after, ops),
          summary: opsSummary(ui, r.ops),
          touched: touchedOf(base, ops),
        };
      });
      // why 只写推断：里面出现的数字（与语言无关地按数字认）要能在本条证据、区块数据或页面原文里找到，不让模型自己编数
      const known = knownNumbers(metrics, base);
      suggestions.forEach((sg, i) => {
        const bad = numbersIn(sg.why ?? "").filter((n) => !known.has(n) && !evidenceNumbers(sg.evidence).has(n));
        // i18n-ignore：给模型看的拒绝原因
        if (bad.length) throw new Refusal(`第 ${i + 1} 条建议的 why 里的数字「${bad.slice(0, 3).join("、")}」在证据、区块数据和页面内容里都找不到：why 只写推断（为什么这么改），数字放进 evidence（平台写出准确的数）。改好再交（整次都没有交给用户）。`, { error: "why_numbers", suggestion: i + 1, numbers: bad.slice(0, 5) });
      });
      const details: BlockSuggestionsDetails = {
        kind: "lp_block_suggestions",
        v: 1,
        pageId: row.id,
        pageName: name,
        sessionId: t.sessionId,
        baseRev: row.draftRev,
        device: metrics?.device ?? (p.device === "phone" ? "phone" : "pc"),
        range: metrics?.range ? { kind: metrics.range.kind, from: metrics.range.from, to: metrics.range.to } : null,
        version: metrics?.version ?? null,
        level: metrics?.level ?? "none",
        suggestions,
        createdAt: Date.now(),
      };
      // i18n-ignore：给模型看的说明
      const result = ok({
        shown: suggestions.length,
        suggestions: suggestions.map((s) => ({ key: s.key, title: s.title, changes: s.summary.join("，") })),
        next: "建议卡已经显示在对话里（每条有证据、改动摘要，用户可以看改动、采用，采用后可撤回；不会自动发布）。回复里不要逐条复述卡上的内容，用一两句说总体判断与先采用哪条；引用数字照 ptengine_page_blocks 的结果原样写。用户明确说「按第 N 条改」时直接 module_edit { id, baseRev, suggestion: { step: 这一步的编号, key: \"sN\" } }（与卡上的「采用」同一笔、可撤回），不要重写改动。",
      });
      return { ...result, details };
    }),
  };
  // 按需：没显式选这个技能时记成跟着技能来的一组（load_skill landing-page-analysis 时激活）
  if (tc.invokedSkill !== LP_ANALYSIS_NAME)
    tc.deferred = [
      ...(tc.deferred ?? []).filter((g) => !(g.family === "skill" && g.key === LP_ANALYSIS_NAME)),
      { family: "skill", key: LP_ANALYSIS_NAME, name: LP_ANALYSIS_NAME, description: "", tools: [read, suggest].map((x) => ({ name: x.name, title: x.label, description: x.description })) },
    ];
  return [read, suggest] as unknown as KumiTool<ToolContext>[];
}

// ── 卡上的动作（用户点） ─────────────────────────────

/** 会话里这次 lp_block_suggest 调用的建议（看得到这个会话才行） */
export async function findSuggestions(ctx: Context, pageId: string, sessionId: string, stepId: string): Promise<BlockSuggestionsDetails> {
  const { ownSession } = await import("../store");
  await ownSession(ctx, sessionId, "view");
  // 只读这一条工具结果（从最新往前扫、找到就停），不读整段会话
  const { findToolResult } = await import("../engine/durable/read.ts");
  let d = (await findToolResult({ workspaceId: ctx.workspaceId, sessionId }, stepId)) as { toolName?: string; isError?: boolean; details?: unknown } | undefined;
  // 主分支自己的条目里没有（例如在分支继承来的历史里）：退回按会话详情找
  if (!d) {
    const { readSessionDetail } = await import("../engine/session-read.ts");
    const m = (await readSessionDetail(ctx, sessionId)).messages.find((x) => x.role === "toolResult" && (x.data as { toolCallId?: string })?.toolCallId === stepId);
    d = m?.data as typeof d;
  }
  if (!d || d.toolName !== BLOCK_SUGGEST_TOOL || d.isError || !isBlockSuggestionsDetails(d.details) || d.details.pageId !== pageId)
    fail(404, "找不到这组建议，刷新页面后再试", undefined, { code: "suggestion_not_found" });
  return d!.details as BlockSuggestionsDetails;
}

/** 碰到的块里，现在和建议时不一样的（块名；区块顺序变了写「区块顺序」） */
export function staleBlocksOf(ui: Locale, base: Document | null, cur: Document, s: BlockSuggestion): string[] {
  return s.touched
    .filter((x) => printOf(cur, x.id) !== x.sha)
    .map((x) => (x.id === ORDER ? translate(ui, msg("区块顺序")) : cur.querySelector(sel(x.id))?.getAttribute("data-pt-name") || base?.querySelector(sel(x.id))?.getAttribute("data-pt-name") || x.id));
}

/** 卡上每条建议现在的状态（页面 view + 会话 view） */
export async function blockSuggestionStates(ctx: Context, pageId: string, sessionId: string, stepId: string, ui: Locale): Promise<BlockSuggestionStates> {
  const { loadPage } = await import("./service.ts");
  const { row } = await loadPage(ctx, pageId, "view");
  const d = await findSuggestions(ctx, row.id, sessionId, stepId);
  const { revisionsByOrigin, isUndoRevision } = await import("../modules/revisions.ts");
  const revs = await revisionsByOrigin(ctx.workspaceId, row.id, d.suggestions.map((s) => suggestionOrigin(stepId, s.key)));
  const { core } = await import("./core.ts");
  const cur = core.parse(row.draft);
  const states: SuggestionState[] = d.suggestions.map((s) => {
    const last = revs.filter((r) => r.origin === suggestionOrigin(stepId, s.key)).at(-1);
    if (last && !isUndoRevision(last)) return { key: s.key, status: "adopted", rev: last.rev };
    const stale = row.draftRev === d.baseRev ? [] : staleBlocksOf(ui, null, cur, s);
    if (stale.length) return { key: s.key, status: "stale", staleBlocks: stale };
    return { key: s.key, status: last ? "undone" : "open" };
  });
  return { draftRev: row.draftRev, states };
}

/**
 * 采用一条建议（POST /landing-pages/:id/block-suggestions/adopt；编辑者以上、页面 edit、看得到这个会话）：
 * 碰到的块在建议之后被改过 → 409 suggestion_stale（块名）；已经采用过 → 409 suggestion_adopted；否则在现在的草稿上应用这组 op，
 * 记一笔修订（source ai、会话、标签带来源与依据、origin），返回 ops 给编辑器应用。不发布。
 */
export async function adoptBlockSuggestion(ctx: Context, pageId: string, input: { sessionId: string; stepId: string; key: string }, ui: Locale): Promise<AdoptSuggestionResult> {
  const { requireEdit, authorize } = await import("../store");
  requireEdit(ctx.apiKeyId ? ctx : await authorize(ctx.userId, ctx.workspaceId));
  const { loadPage } = await import("./service.ts");
  const { row } = await loadPage(ctx, pageId, "edit");
  const d = await findSuggestions(ctx, row.id, input.sessionId, input.stepId);
  const s = d.suggestions.find((x) => x.key === input.key);
  if (!s) fail(404, "找不到这条建议，刷新页面后再试", undefined, { code: "suggestion_not_found" });
  const origin = suggestionOrigin(input.stepId, s!.key);
  const { revisionsByOrigin, isUndoRevision, recordRevision } = await import("../modules/revisions.ts");
  const last = (await revisionsByOrigin(ctx.workspaceId, row.id, [origin])).at(-1);
  if (last && !isUndoRevision(last)) fail(409, "这条建议已经采用了", undefined, { code: "suggestion_adopted", details: { rev: last.rev } });
  if (row.draftRev !== d.baseRev) {
    const { core } = await import("./core.ts");
    const stale = staleBlocksOf(ui, null, core.parse(row.draft), s!);
    if (stale.length) fail(409, "建议之后这些地方被改过了：{blocks}。这条是按旧内容写的，没有采用", { blocks: stale.join(translate(ui, msg("、"))) }, { code: "suggestion_stale", details: { blocks: stale } });
  }
  const { landingPageAdapter } = await import("./adapter.ts");
  const label = adoptLabel(ui, s!);
  const before = await landingPageAdapter.snapshot(ctx, row.id);
  const r = await landingPageAdapter.applyChange(ctx, row.id, before.rev, s!.ops, label, { sessionId: input.sessionId });
  await recordRevision(ctx, { assetId: row.id, rev: r.rev, label, source: "ai", snapshot: before.snapshot, sessionId: input.sessionId, origin });
  const { audit } = await import("../store");
  await audit(ctx, "landing_page.suggestion_adopt", row.id, { stepId: input.stepId, key: s!.key, rev: r.rev }).catch(() => undefined);
  return { rev: r.rev, baseRev: before.rev, label, ops: ((r.event as { ops?: unknown[] }).ops ?? s!.ops) as unknown[] };
}
