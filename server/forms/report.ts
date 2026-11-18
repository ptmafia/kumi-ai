/**
 * AI 报告（设计 §7「分析」、§10）：用户说分析需求 → AI 只规划分析规格（shared/forms/aiReport.ts 的 AnalysisSpec，不碰数字）
 * → 程序按原始完成答卷计算（computeAnalysis）→ AI 只根据算好的结果写洞察。追问：只回答，或改规格后重算。
 * 每份报告存成表单分析页的一个页签（form_reports）；可导出成自包含的 HTML。照 survey-form backend/src/{aiReport,reports}.ts。
 *
 * form_reports 的列：title；spec = { request, specs }；result = { report: AiReport, chat }；markdown = 程序排好的文字版（Agent / 导出用）。
 * 权限：看 = 资产查看权限；生成 / 追问 = 资产查看权限 + 成员以上（会用模型）；删 = 资产编辑权限。
 */
import { repo } from "../db/data-source.ts";
import { FormReports, type FormReportRow } from "../db/entities.ts";
import { fail, id as newId, now, requireRun, type Context } from "../store";
import { msg, translate, type Locale as UiLocale } from "../../shared/i18n/index.ts";
import { tx, type FormDef } from "../../shared/forms/form.ts";
import { computeAnalysis, resultForModel, variablesOf, type AnalysisResult, type AnalysisSpec, type Row, type Variable } from "../../shared/forms/aiReport.ts";
import type { AiReport, SavedReport } from "../../shared/forms/api.ts";
import { pageThemeCss } from "../page-tokens.ts";
import { loadForm, type LoadedForm } from "./service.ts";
import { loadDefs, MAX_ROWS, selectRows } from "./analytics.ts";
import { ask, pickJson, pickTag, UI_LANGUAGE } from "./llm.ts";

const MAX_ANALYSES = 6;
const MAX_PER_FORM = 50;
const MIN_ROWS = 3;
type Turn = { role: "user" | "assistant"; content: string };

async function dataset(f: LoadedForm): Promise<{ def: FormDef; rows: Row[]; vars: Variable[] }> {
  const defs = await loadDefs(f);
  const { rows } = await selectRows(f, defs, {}, "complete", null, MAX_ROWS);
  const data: Row[] = rows.map((r) => ({ answers: r.answers, locale: r.locale, device: r.device, channel: r.source }));
  return { def: defs.current, rows: data, vars: variablesOf(defs.current, data) };
}

// ── 提示词（给模型看，不进界面） ───────────────────────────────────────

/** 给模型看的变量清单：一行一个 */
function describeVars(vars: Variable[]): string {
  return vars
    .map((v) => {
      const range = v.min !== undefined ? ` 范围${v.min}–${v.max}` : "";
      const opts = v.options && v.kind !== "number" ? ` 取值[${v.options.map((o) => o.label).join(" / ")}]` : "";
      const cols = v.kind === "number" && v.options ? ` 列[${v.options.map((o) => o.label).join(" < ")}]` : "";
      return `- ${v.id} | ${v.kind} | n=${v.n}${range}${opts}${cols} | ${v.label}`;
    })
    .join("\n");
}

const PLAN_RULES = `你是严谨的调研数据分析师。根据用户的分析需求，从问卷变量里规划 1–${MAX_ANALYSES} 项分析。你只决定「分析什么、怎么组织」，数字由程序计算，你不要编任何数字。

可用的分析类型（JSON）：
1. means：比较多个数值变量的均值，排成「类别 × 系列」的一张图。题目是按设计因素成组出现时（例如 价格档 × 折扣率、品牌 × 指标），一定要从题目文字里识别出因素，把它们排成 categories 与 series，这样才能看出交互作用。
   {"id":"a1","type":"means","title":"…","chart":"line"|"bar","xLabel":"x 轴含义","categories":["10%","33%","66%"],"series":[{"name":"冰淇淋","vars":["q3","q2","q1"]}]}
   每个系列的 vars 与 categories 一一对应、顺序一致；类别是有序的（折扣率、价格）用 line，无序的用 bar。
2. group：按一个分组变量比较数值变量的均值（如 按性别、按年龄段）。数值分组变量要给 bins（断点）。
   分类取值太散（如出身地、职业的自由填写）时，用 recode 把原值归成几组：没列出的值归到 other。
   {"id":"a2","type":"group","title":"…","by":"q39","vars":["q16","q19","q22"],"bins":[20,30,40]}
   {"id":"a2b","type":"group","title":"国内 vs 海外","by":"q40","vars":["q16"],"recode":{"map":{"中国":"海外","台湾":"海外","Taiwan":"海外"},"other":"日本国内"}}
3. crosstab：两个分类变量的交叉（卡方检验）。{"id":"a3","type":"crosstab","title":"…","row":"q39","col":"q35","rowBins":[可选],"rowRecode":{可选，同上}}
4. correlation：几个数值变量之间的相关。{"id":"a4","type":"correlation","title":"…","vars":["q1","q4","q7"]}
5. distribution：单个变量的分布。{"id":"a5","type":"distribution","title":"…","var":"q38","bins":[20,30,40,50]}

规划判据：
- 每项分析都要直接回答用户需求里的一个问题；不相关的不做。
- 变量 id 只能用清单里的；kind 不对的变量不能放进需要数值的位置。
- n 太小（少于 5）的变量不要用来分组或比较；矩阵行变量形如 key.行值（矩阵的「不知道」类列不计分）。
- 变量清单里列出了分类变量的全部取值；recode 的键必须是这些取值原文。
- 需求含糊时，按问卷的设计意图选最有价值的几项分析，并在 reply 里说明你的理解；只有完全无法判断要分析什么时，才设 clarify 先问用户（一句话，给出 2–3 个可选方向）。`;

const planPrompt = (lang: string) => `${PLAN_RULES}

reply、title 用${lang}写。输出格式（严格遵守，不要输出别的）：
<reply>一两句话、给普通人看：你打算怎么分析、为什么这样分组。用题目的说法，不写变量 id（如 q16）和统计术语。</reply>
<json>{"clarify": null 或 "要问用户的话", "title": "报告标题", "analyses": [ … ]}</json>`;

const insightPrompt = (lang: string) => `你是严谨的调研数据分析师。下面是程序按原始答卷算好的分析结果（均值、95% 置信区间、样本量、检验统计量与 p 值、效应量）。根据它们写洞察，用${lang}。

读者是营销和业务人员，大多没有统计学知识。每项分析写两段：
- plain：给普通人看的结论，2–3 句。只用日常说法：「平均高了 X 分」「差异明显」「看不出差异」「有差异但幅度很小」「人数少，仅供参考」。不出现任何统计术语（t 检验、p 值、显著性、效应量、置信区间、Cohen、η²、自由度等都不写）。
- technical：给想核对的人看的统计依据，1–3 句，写明用了什么检验、统计量、p 值和效应量，以及为什么这样判断。

判断标准（plain 与 technical 都要遵守）：
- p < 0.05 且效应量至少中等（d ≥ 0.5、η² ≥ 0.06、V ≥ 0.3）→ 差异明显；p < 0.05 但效应量小 → 有差异但幅度很小；p ≥ 0.05 → 看不出差异，不能当作结论。
- 任一组少于 30 人、或检验带 note 的，要说「人数少，仅供参考」。
- 数字只能来自结果，不能自己算新数或编数；只描述关联，不推断因果。
- 先说对业务最有用的发现。

summary 和 caveats 也给普通人看，同样不用统计术语。

输出格式（严格遵守，不要输出别的）：
<json>{"summary": ["3–5 条最重要的结论"], "insights": {"分析 id": {"plain": "…", "technical": "…"}}, "caveats": ["解读时要注意的限制，1–3 条"]}</json>`;

const REVISE_RULES = `你在和用户讨论一份已经做好的调研分析报告。用户可能是在追问（想弄明白某个结论、某个数字的意思），也可能是要修改报告（加一项分析、换分组方式、去掉某项、改标题等）。

判断：
- 只是提问、不需要改报告 → mode = "answer"，在 reply 里用普通人听得懂的话回答，只引用报告里已有的数字，不编数字。
- 要改报告 → mode = "revise"，给出修改后的完整分析清单 analyses（规格与规划时相同；没要求改的分析原样保留，id 不变），reply 里一两句话说明改了什么。新加的分析规格必须符合下面的规划规则。`;

const historyText = (chat: Turn[]) => (chat.length ? `之前的对话：\n${chat.slice(-12).map((t) => `${t.role === "user" ? "用户" : "你"}：${t.content.slice(0, 2000)}`).join("\n")}\n\n` : "");

const TYPES = ["means", "group", "crosstab", "correlation", "distribution"];
function sanitizeSpecs(raw: unknown): AnalysisSpec[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is AnalysisSpec => !!x && typeof x === "object" && TYPES.includes((x as { type?: string }).type ?? ""))
    .slice(0, MAX_ANALYSES)
    .map((x, i) => ({ ...x, id: typeof x.id === "string" && x.id ? x.id.slice(0, 40) : `a${i + 1}`, title: typeof x.title === "string" ? x.title.slice(0, 200) : `#${i + 1}` }));
}

const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 6).map((x) => x.slice(0, 1000)) : []);

/** 程序算 + AI 写解读，组装成一份报告（初次生成与修改共用） */
async function buildReport(ctx: Context, sourceRef: string, data: { def: FormDef; rows: Row[]; vars: Variable[] }, specs: AnalysisSpec[], title: string, request: string, lang: string): Promise<AiReport> {
  const { def, rows, vars } = data;
  const results = specs.map((s) => computeAnalysis(s, def, vars, rows));
  const text = await ask(ctx, insightPrompt(lang), `分析需求：${request}\n完成答卷：${rows.length} 份\n\n结果：\n${JSON.stringify(results.map(resultForModel))}`, { source: "form_report", sourceRef });
  const ins = pickJson(text) as { summary?: unknown; insights?: Record<string, unknown>; caveats?: unknown } | null;
  return {
    title: title.trim().slice(0, 200) || request.slice(0, 40),
    n: rows.length,
    summary: strs(ins?.summary),
    sections: results.map((r) => {
      const v = ins?.insights?.[r.id] as { plain?: unknown; technical?: unknown } | string | undefined;
      if (typeof v === "string") return { result: r, insight: v.slice(0, 2000) };
      return { result: r, insight: typeof v?.plain === "string" ? v.plain.slice(0, 2000) : "", ...(typeof v?.technical === "string" ? { technical: v.technical.slice(0, 2000) } : {}) };
    }),
    caveats: strs(ins?.caveats),
    specs,
    request,
  };
}

// ── 存取 ───────────────────────────────────────────────────────────────

function toSaved(r: FormReportRow): SavedReport {
  let result: { report: AiReport; chat: Turn[] };
  try {
    result = JSON.parse(r.result);
  } catch {
    fail(500, "报告数据损坏了");
  }
  return { id: r.id, title: r.title, report: result.report, chat: Array.isArray(result.chat) ? result.chat : [], createdAt: Number(r.createdAt) };
}

async function savedRow(f: LoadedForm, rid: string): Promise<FormReportRow> {
  const r = await repo(FormReports).findOneBy({ id: String(rid), formId: f.row.id, workspaceId: f.row.workspaceId });
  if (!r) fail(404, "这份报告不存在或已删除");
  return r;
}

function columns(report: AiReport, chat: Turn[], ui: UiLocale) {
  return {
    title: report.title,
    spec: JSON.stringify({ request: report.request, specs: report.specs }),
    result: JSON.stringify({ report, chat: chat.slice(-60) }),
    markdown: reportMarkdown(report, ui),
  };
}

export async function listReports(ctx: Context, id: string): Promise<SavedReport[]> {
  const f = await loadForm(ctx, id);
  const rows = await repo(FormReports).find({ where: { formId: f.row.id, workspaceId: f.row.workspaceId }, order: { createdAt: "ASC" } });
  return rows.map(toSaved);
}

export async function deleteReport(ctx: Context, id: string, rid: string): Promise<void> {
  const f = await loadForm(ctx, id, "edit");
  await repo(FormReports).delete({ id: String(rid), formId: f.row.id, workspaceId: f.row.workspaceId });
}

const cleanAsk = (s: unknown) => (typeof s === "string" ? s.trim().slice(0, 2000) : "");

/** 新报告：规划 → 计算 → 洞察，存成页签。AI 要先问清楚时不存，report 为 null */
export async function createReport(ctx: Context, id: string, askText: unknown, ui: UiLocale): Promise<{ reply: string; report: SavedReport | null }> {
  const f = await loadForm(ctx, id);
  requireRun(ctx);
  const request = cleanAsk(askText);
  if (!request) fail(400, "说说想分析什么");
  const data = await dataset(f);
  if (data.rows.length < MIN_ROWS) fail(400, "目前只有 {count} 份完成的答卷，至少要 {min} 份才能做分析", { count: data.rows.length, min: MIN_ROWS }, { code: "not_enough_data" });
  if ((await repo(FormReports).count({ where: { formId: f.row.id, workspaceId: f.row.workspaceId } })) >= MAX_PER_FORM)
    fail(400, "一份表单最多保存 {max} 份报告，请先删掉一些", { max: MAX_PER_FORM }, { code: "too_many_reports" });
  const lang = UI_LANGUAGE[ui];
  const sourceRef = `form:${f.row.id}`;
  const formTitle = tx(data.def.title, data.def.defaultLocale, data.def.defaultLocale) || f.asset.name;
  const planText = await ask(ctx, planPrompt(lang), `问卷：${formTitle}\n完成答卷：${data.rows.length} 份\n\n变量清单（id | 类型 | 作答人数 | 说明）：\n${describeVars(data.vars)}\n\n分析需求：${request}`, { source: "form_report", sourceRef });
  const plan = pickJson(planText) as { clarify?: unknown; title?: unknown; analyses?: unknown } | null;
  const reply = pickTag(planText, "reply")?.trim().slice(0, 2000) ?? "";
  if (typeof plan?.clarify === "string" && plan.clarify.trim()) return { reply: plan.clarify.trim().slice(0, 2000), report: null };
  const specs = sanitizeSpecs(plan?.analyses);
  if (!specs.length) fail(502, "AI 没能规划出可执行的分析，换个说法再试一次", undefined, { code: "ai_bad_output" });
  const report = await buildReport(ctx, sourceRef, data, specs, typeof plan?.title === "string" ? plan.title : "", request, lang);
  const finalReply = reply || translate(ui, REPLY_DONE);
  const chat: Turn[] = [{ role: "user", content: request }, { role: "assistant", content: finalReply }];
  const row: FormReportRow = { id: newId("frp"), formId: f.row.id, workspaceId: f.row.workspaceId, ...columns(report, chat, ui), createdAt: now() };
  await repo(FormReports).insert(row);
  return { reply: finalReply, report: toSaved(row) };
}

const REPLY_DONE = msg("分析做好了，结论在下面。");
const REPLY_REVISED = msg("报告改好了。");
const REPLY_EMPTY = msg("AI 没有给出回答，请换个说法再问。");

/** 追问：只回答（报告不变）或改规格重算；两种都记进对话 */
export async function followupReport(ctx: Context, id: string, rid: string, askText: unknown, ui: UiLocale): Promise<{ reply: string; report: SavedReport }> {
  const f = await loadForm(ctx, id);
  requireRun(ctx);
  const request = cleanAsk(askText);
  if (!request) fail(400, "说说想问什么或想怎么改");
  const row = await savedRow(f, rid);
  const saved = toSaved(row);
  const current = saved.report;
  const data = await dataset(f);
  const lang = UI_LANGUAGE[ui];
  const sourceRef = `form:${f.row.id}`;
  const brief = { title: current.title, summary: current.summary, sections: current.sections.map((s) => ({ insight: s.insight, result: resultForModel(s.result) })), analyses: current.specs };
  const text = await ask(
    ctx,
    `${REVISE_RULES}\n\n${planPrompt(lang)}\n\n本轮输出格式（覆盖上面的格式）：\n<reply>…</reply>\n<json>{"mode":"answer"|"revise","title":"修改后的标题（可选）","analyses":[ … ]}</json>`,
    `变量清单：\n${describeVars(data.vars)}\n\n当前报告：\n${JSON.stringify(brief)}\n\n${historyText(saved.chat)}用户：${request}`,
    { source: "form_report", sourceRef },
  );
  const out = pickJson(text) as { mode?: unknown; title?: unknown; analyses?: unknown } | null;
  let reply = pickTag(text, "reply")?.trim().slice(0, 2000) ?? "";
  let report = current;
  if (out?.mode === "revise") {
    const next = sanitizeSpecs(out.analyses);
    if (!next.length) fail(502, "AI 没能给出修改后的分析，换个说法再试一次", undefined, { code: "ai_bad_output" });
    if (data.rows.length < MIN_ROWS) fail(400, "目前只有 {count} 份完成的答卷，至少要 {min} 份才能做分析", { count: data.rows.length, min: MIN_ROWS }, { code: "not_enough_data" });
    report = await buildReport(ctx, sourceRef, data, next, typeof out.title === "string" && out.title.trim() ? out.title : current.title, current.request || request, lang);
    reply ||= translate(ui, REPLY_REVISED);
  } else reply ||= translate(ui, REPLY_EMPTY);
  const chat: Turn[] = [...saved.chat, { role: "user", content: request }, { role: "assistant", content: reply }];
  const cols = columns(report, chat, ui);
  await repo(FormReports).update({ id: row.id, formId: f.row.id, workspaceId: f.row.workspaceId }, cols);
  return { reply, report: { ...saved, title: cols.title, report, chat: chat.slice(-60) } };
}

// ── 文字版 / HTML（数字都来自 result，程序排版） ─────────────────────────

const fmt = (x: number | null | undefined, d = 2) => (x === null || x === undefined || !Number.isFinite(x) ? "—" : String(Math.round(x * 10 ** d) / 10 ** d));

/** 一项分析的数字表：表头 + 行 */
function tableOf(r: AnalysisResult, ui: UiLocale): { head: string[]; rows: string[][] } | null {
  const T = (s: string) => translate(ui, s);
  const meanN = (c: { mean: number | null; n: number }) => `${fmt(c.mean)} (n=${c.n})`;
  switch (r.type) {
    case "means":
      return { head: ["", ...r.series.map((s) => s.name)], rows: r.categories.map((c, i) => [c, ...r.series.map((s) => (s.cells[i] ? meanN(s.cells[i]!) : "—"))]) };
    case "group":
      return { head: [r.byLabel, ...r.vars.map((v) => v.label)], rows: r.groups.map((g, i) => [g, ...r.vars.map((v) => (v.cells[i] ? meanN(v.cells[i]!) : "—"))]) };
    case "crosstab":
      return { head: [`${r.rowLabel} \\ ${r.colLabel}`, ...r.cols], rows: r.rows.map((row, i) => [row, ...(r.counts[i] ?? []).map(String)]) };
    case "correlation":
      return { head: ["", ...r.vars], rows: r.vars.map((v, i) => [v, ...r.r[i]!.map((x) => fmt(x))]) };
    case "distribution":
      return { head: [r.varLabel, T(COL_COUNT)], rows: r.buckets.map((b) => [b.label, String(b.count)]) };
    case "error":
      return null;
  }
}

const COL_COUNT = msg("人数");
const H_SUMMARY = msg("要点");
const H_CAVEATS = msg("解读时注意");
const H_BASIS = msg("统计依据");
const N_LINE = msg("基于 {count} 份完成的答卷");
const ERR_LINE = msg("这项分析没能算出来：{message}");

export function reportMarkdown(rep: AiReport, ui: UiLocale): string {
  const T = (s: string, v?: Record<string, string | number>) => translate(ui, s, v);
  const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const out = [`# ${rep.title}`, "", T(N_LINE, { count: rep.n }), ""];
  if (rep.summary.length) out.push(`## ${T(H_SUMMARY)}`, "", ...rep.summary.map((s) => `- ${s}`), "");
  for (const s of rep.sections) {
    out.push(`## ${s.result.title}`, "");
    if (s.insight) out.push(s.insight, "");
    if (s.result.type === "error") out.push(T(ERR_LINE, { message: s.result.message }), "");
    const t = tableOf(s.result, ui);
    if (t) out.push(`| ${t.head.map(cell).join(" | ")} |`, `|${t.head.map(() => " --- ").join("|")}|`, ...t.rows.map((r) => `| ${r.map(cell).join(" | ")} |`), "");
    if (s.technical) out.push(`*${T(H_BASIS)}：${s.technical}*`, "");
  }
  if (rep.caveats.length) out.push(`## ${T(H_CAVEATS)}`, "", ...rep.caveats.map((s) => `- ${s}`), "");
  return out.join("\n");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** 自包含的 HTML（内联样式、不带脚本、所有文字转义） */
export function reportHtml(rep: AiReport, ui: UiLocale): string {
  const T = (s: string, v?: Record<string, string | number>) => translate(ui, s, v);
  const parts: string[] = [`<h1>${esc(rep.title)}</h1>`, `<p class="n">${esc(T(N_LINE, { count: rep.n }))}</p>`];
  if (rep.summary.length) parts.push(`<h2>${esc(T(H_SUMMARY))}</h2><ul>${rep.summary.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`);
  for (const s of rep.sections) {
    parts.push(`<section><h2>${esc(s.result.title)}</h2>`);
    if (s.insight) parts.push(`<p>${esc(s.insight)}</p>`);
    if (s.result.type === "error") parts.push(`<p class="muted">${esc(T(ERR_LINE, { message: s.result.message }))}</p>`);
    const t = tableOf(s.result, ui);
    if (t) parts.push(`<table><thead><tr>${t.head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${t.rows.map((r) => `<tr>${r.map((c, i) => (i ? `<td>${esc(c)}</td>` : `<th>${esc(c)}</th>`)).join("")}</tr>`).join("")}</tbody></table>`);
    if (s.technical) parts.push(`<p class="muted">${esc(T(H_BASIS))}：${esc(s.technical)}</p>`);
    parts.push("</section>");
  }
  if (rep.caveats.length) parts.push(`<h2>${esc(T(H_CAVEATS))}</h2><ul>${rep.caveats.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`);
  const lang = ui === "zh" ? "zh-CN" : ui;
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(rep.title)}</title>
<style>${pageThemeCss()}
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--canvas);color:var(--ink);max-width:860px;margin:40px auto;padding:0 20px;line-height:1.6}
h1{font-size:26px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 8px}.n,.muted{color:var(--ink-3);font-size:14px}
table{border-collapse:collapse;margin:12px 0;font-size:14px;width:100%}th,td{border:1px solid var(--border-soft);padding:6px 10px;text-align:left}thead th{background:var(--surface-2)}
td{font-variant-numeric:tabular-nums}
</style></head><body>
${parts.join("\n")}
</body></html>
`;
}

export async function reportHtmlFor(ctx: Context, id: string, rid: string, ui: UiLocale): Promise<{ title: string; html: string }> {
  const f = await loadForm(ctx, id);
  const saved = toSaved(await savedRow(f, rid));
  return { title: saved.title, html: reportHtml(saved.report, ui) };
}
