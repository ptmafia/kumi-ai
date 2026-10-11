// 存为评估报告：把一次评估任务的汇总存成页面资产（自包含的 HTML），之后像普通页面一样预览、分享、存档。
// 内容按「生成的人」能看到的范围：看不到的会话只有分数（与评估详情同一规则）。
import { createAsset } from "../assets/repo";
import { audit, requireEdit, toResource, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import type { Resource } from "../../shared/types";
import type { MetricResult } from "./metrics";
import { getEvalRun, type EvalResultView } from "./service";
import { factsReason } from "../../shared/eval-ui.ts";

const esc = (s: unknown) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const clip = (s: string, n: number) => (Array.from(s).length > n ? Array.from(s).slice(0, n - 1).join("") + "…" : s);
const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${Math.round(v * 100)}%`);
const score2 = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toFixed(2));
const METRIC_LABEL: Record<string, string> = {
  answer_relevancy: msg("回答相关性"),
  task_completion: msg("任务完成度"),
  correctness: msg("正确性"),
  faithfulness: msg("忠实度"),
  hallucination: msg("无幻觉"),
  tool_correctness: msg("工具调用正确"),
  ui_choice: msg("界面选择"),
  card_grounding: msg("卡片数字有出处"),
  metric_consistency: msg("指标口径一致"),
  expected_metrics: msg("期望数值"),
  expected_action: msg("期望动作"),
};
const DETAIL_MAX = 100;

/** 报告 HTML（纯函数，便于测试） */
export function reportHtml(run: Awaited<ReturnType<typeof getEvalRun>>, locale: Locale, generatedAt: Date): string {
  // 自定义指标显示名称本身（预置标准「写明假设」的名称是源文案，按语言显示）
  const label = (m: { key: string; name: string }) => (METRIC_LABEL[m.key] ? translate(locale, METRIC_LABEL[m.key]) : translate(locale, m.name));
  const tr = (source: string, params?: Record<string, string | number>) => translate(locale, source, params);
  const reasonOf = (m: MetricResult) => (m.facts ? factsReason(m.key, m.facts, tr) : m.reason ?? "");
  const kind = { records: translate(locale, "运行记录"), dataset: translate(locale, "评估集"), auto: translate(locale, "自动评估") }[run.kind] ?? run.kind;
  const prev = run.previous?.summary;
  const delta = (now: number | null | undefined, before: number | null | undefined) => {
    if (now === null || now === undefined || before === null || before === undefined) return "";
    const d = Math.round((now - before) * 100);
    return Math.abs(d) < 1 ? ` <span class="flat">${esc(translate(locale, "持平"))}</span>` : ` <span class="${d > 0 ? "up" : "down"}">${d > 0 ? "▲" : "▼"} ${Math.abs(d)}</span>`;
  };
  const metrics = Object.entries(run.summary.metrics ?? {});
  const notPassed = run.results.filter((r) => r.status === "error" || r.passed === false);
  const hiddenCount = run.results.filter((r) => r.hidden).length;
  const scoreLine = (m: MetricResult) =>
    m.skipped ? `${esc(label(m))} · ${esc(translate(locale, "不适用"))}` : m.error ? `${esc(label(m))} · ${esc(translate(locale, "出错"))}` : `${esc(label(m))} <b>${score2(m.score)}</b>${m.success ? "" : ` <span class="down">${esc(translate(locale, "未通过"))}</span>`}`;
  const item = (r: EvalResultView) => `
    <li class="case">
      <p class="q">${r.inputHidden ? `<span class="muted">${esc(translate(locale, "（看不到这条记录所在的会话）"))}</span>` : esc(clip(r.input, 1000))}</p>
      ${!r.hidden && r.actualOutput ? `<p class="a"><span class="tag">${esc(translate(locale, "回答"))}</span>${esc(clip(r.actualOutput, 2000))}</p>` : ""}
      ${!r.inputHidden && r.expectedOutput ? `<p class="a"><span class="tag">${esc(translate(locale, "期望输出"))}</span>${esc(clip(r.expectedOutput, 1000))}</p>` : ""}
      <p class="scores">${r.scores.map(scoreLine).join(" · ")}${r.error ? ` · <span class="down">${esc(translate(locale, r.error))}</span>` : ""}</p>
      ${!r.hidden ? r.scores.filter((m) => reasonOf(m) && !m.success && !m.skipped).map((m) => `<p class="reason">${esc(label(m))}：${esc(clip(reasonOf(m), 600))}</p>`).join("") : ""}
    </li>`;
  return `<!doctype html>
<html lang="${locale === "zh" ? "zh-CN" : locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(translate(locale, "评估报告"))} · ${esc(run.agentName)}</title>
<style>
  body{margin:0;font:14px/1.6 -apple-system,"Hiragino Sans","Noto Sans JP","PingFang SC","Noto Sans SC",sans-serif;color:#2b2a27;background:#faf8f3}
  main{max-width:860px;margin:0 auto;padding:32px 24px 48px}
  h1{font-size:22px;margin:0 0 4px} h2{font-size:15px;margin:28px 0 10px}
  .meta,.muted{color:#7a776f;font-size:13px}
  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-top:20px}
  .card{background:#fff;border:1px solid #e7e3da;border-radius:10px;padding:14px 16px}
  .big{font-size:28px;font-weight:600}
  table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e7e3da;border-radius:10px;overflow:hidden}
  th,td{text-align:left;padding:8px 12px;border-bottom:1px solid #efece5;font-variant-numeric:tabular-nums} th{color:#7a776f;font-weight:500;font-size:12px}
  ul{list-style:none;margin:0;padding:0} .case{background:#fff;border:1px solid #e7e3da;border-radius:10px;padding:12px 14px;margin-bottom:10px}
  .q{margin:0 0 6px;font-weight:500;overflow-wrap:anywhere} .a{margin:4px 0;white-space:pre-wrap;overflow-wrap:anywhere;color:#45433e}
  .tag{display:inline-block;font-size:11px;color:#7a776f;margin-right:6px} .scores{margin:6px 0 0;font-size:13px} .reason{margin:4px 0 0;font-size:12px;color:#5d5a53}
  .up{color:#2f7a4b} .down{color:#b0413e} .flat{color:#7a776f}
  footer{margin-top:32px;color:#9a968c;font-size:12px}
</style></head><body><main>
<h1>${esc(translate(locale, "评估报告"))}：${esc(run.agentName)}</h1>
<p class="meta">${esc(kind)}${run.config.setName ? ` · ${esc(run.config.setName)}` : ""}${run.day ? ` · ${esc(run.day)}` : ""} · ${esc(translate(locale, "评判模型：{model}", { model: run.config.judge.model || run.config.judge.providerId }))} · ${esc(new Date(run.createdAt).toISOString().slice(0, 16).replace("T", " "))} UTC</p>
<div class="cards">
  <div class="card"><div class="muted">${esc(translate(locale, "通过率"))}</div><div class="big">${pct(run.summary.passRate)}${delta(run.summary.passRate, prev?.passRate)}</div>
    <div class="muted">${esc(translate(locale, "{passed} / {done} 条通过", { passed: run.passed, done: run.done - (run.summary.errors ?? 0) }))}${run.summary.errors ? ` · ${esc(translate(locale, "{n} 条出错（不计入通过率）", { n: run.summary.errors }))}` : ""}</div></div>
  ${run.previous ? `<div class="card"><div class="muted">${esc(translate(locale, "上一次：{time}", { time: new Date(run.previous.createdAt).toISOString().slice(0, 16).replace("T", " ") + " UTC" }))}</div><div class="big">${pct(prev?.passRate)}</div></div>` : ""}
</div>
<h2>${esc(translate(locale, "各指标平均分（与上一次相比）"))}</h2>
${
  metrics.length
    ? `<table><thead><tr><th>${esc(translate(locale, "评估指标"))}</th><th>${esc(translate(locale, "平均分"))}</th><th>${esc(translate(locale, "通过率"))}</th><th>${esc(translate(locale, "条数"))}</th></tr></thead><tbody>${metrics
        .map(([id, m]) => `<tr><td>${esc(label(m))}</td><td>${score2(m.avg)}${delta(m.avg, prev?.metrics?.[id]?.avg)}</td><td>${pct(m.passRate)}</td><td>${m.n}</td></tr>`)
        .join("")}</tbody></table>`
    : `<p class="muted">—</p>`
}
<h2>${esc(translate(locale, "未通过与出错的条目（{n}）", { n: notPassed.length }))}</h2>
${notPassed.length ? `<ul>${notPassed.slice(0, DETAIL_MAX).map(item).join("")}</ul>${notPassed.length > DETAIL_MAX ? `<p class="muted">${esc(translate(locale, "只列出前 {n} 条", { n: DETAIL_MAX }))}</p>` : ""}` : `<p class="muted">${esc(translate(locale, "全部通过。"))}</p>`}
<footer>${esc(
  hiddenCount
    ? translate(locale, "生成于 {time}。报告只包含生成者当时能看到的内容；看不到的会话只列出分数（{n} 条）。", { time: generatedAt.toISOString().slice(0, 16).replace("T", " ") + " UTC", n: hiddenCount })
    : translate(locale, "生成于 {time}。报告只包含生成者当时能看到的内容。", { time: generatedAt.toISOString().slice(0, 16).replace("T", " ") + " UTC" }),
)}</footer>
</main></body></html>`;
}

/** 存为评估报告（页面资产，默认私有，之后可以像普通页面一样分享） */
export async function saveEvalReport(ctx: Context, runId: string, b: { name?: string }, locale: Locale): Promise<Resource> {
  requireEdit(ctx);
  const run = await getEvalRun(ctx, runId);
  const day = new Date(run.createdAt).toISOString().slice(0, 10);
  const name = (b.name?.trim() || translate(locale, "评估报告 · {agent} · {day}", { agent: run.agentName, day })).slice(0, 120);
  const a = await createAsset(ctx, "page", name, {
    content: reportHtml(run, locale, new Date()),
    description: translate(locale, "通过率 {rate}", { rate: pct(run.summary.passRate) }),
    agentId: run.agentId,
    sessionId: "",
  });
  await audit(ctx, "eval.report.save", a.id, { run: run.id });
  return toResource(a);
}
