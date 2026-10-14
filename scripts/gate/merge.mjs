// 合并几份门槛表报告（例如先 --skip-real 跑完自动 / 走查 / 性能行，再单独跑真实行）：
//   node scripts/gate/merge.mjs <report1.json> <report2.json> … [--out /tmp/kumi-gate]
// 同一行：任何一份红就红（这次结果拼在一起）；都没跑的仍是「未跑」；其余取跑了的那份。环境里的 tokens、模型取有真实行的那份。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { renderHtml, renderMarkdown, summarize } from "./report.mjs";

const argv = process.argv.slice(2);
const outIdx = argv.indexOf("--out");
const out = outIdx >= 0 ? argv[outIdx + 1] : "/tmp/kumi-gate";
const annIdx = argv.indexOf("--annotate");
// 没带 --out / --annotate 时 outIdx / annIdx 是 -1，不能把第 0 个参数（第一份报告）当成它们的值去掉
const files = argv.filter((a, i) => a !== "--out" && !(outIdx >= 0 && i === outIdx + 1) && a !== "--annotate" && !(annIdx >= 0 && i === annIdx + 1));
// --annotate <json>：{ "<行编号>": { "suspect": "疑似代码位置", "reason": "原因分析" } }——人工排查后补进红行（不改判定）
const ann = annIdx >= 0 ? JSON.parse(readFileSync(argv[annIdx + 1], "utf8")) : {};
const reports = files.map((f) => JSON.parse(readFileSync(f, "utf8")));

const rank = { red: 3, green: 2, skip: 1, notrun: 0 };
const rows = reports[0].rows.map((r0) => {
  const all = reports.map((rep) => rep.rows.find((x) => x.id === r0.id)).filter(Boolean);
  let ran = all.filter((x) => x.verdict !== "notrun");
  // 「无测法」是写那份报告时的状态：别的报告里这一行已经按测法跑过了，就以跑过的为准
  if (ran.some((x) => !x.noMethod)) ran = ran.filter((x) => !x.noMethod);
  if (!ran.length) return all.find((x) => !/这次没(选|跑)/.test(String(x.actual))) ?? r0;
  const reds = ran.filter((x) => x.verdict === "red");
  if (reds.length) {
    const greens = ran.filter((x) => x.verdict === "green");
    const realRed = reds.filter((x) => !x.noMethod);
    const main = realRed[0] ?? reds[0];
    return {
      ...main,
      noMethod: !realRed.length,
      actual: [...realRed, ...reds.filter((x) => x.noMethod), ...greens].map((x) => x.actual).filter((v, i, a) => a.indexOf(v) === i).join("；"),
      reason: reds.map((x) => x.reason).filter(Boolean).join("；") || undefined,
      repro: reds.map((x) => x.repro).filter(Boolean).join("；") || undefined,
      evidence: reds.map((x) => x.evidence).filter(Boolean).join("；") || undefined,
      suspect: reds.map((x) => x.suspect).filter(Boolean).join("；") || undefined,
    };
  }
  return ran.sort((a, b) => rank[b.verdict] - rank[a.verdict])[0];
});
for (const r of rows) if (r.verdict === "red" && ann[r.id]) Object.assign(r, { ...(ann[r.id].suspect ? { suspect: ann[r.id].suspect } : {}), ...(ann[r.id].reason ? { reason: ann[r.id].reason } : {}) });
const withReal = reports.find((r) => r.env?.tokens) ?? reports[0];
const env = {
  ...withReal.env,
  commit: [...new Set(reports.map((r) => r.env.commit))].join(" + "),
  startedAt: reports.map((r) => r.env.startedAt).sort()[0],
  finishedAt: reports.map((r) => r.env.finishedAt).sort().at(-1),
  notes: Object.assign({}, ...reports.map((r) => r.env.notes ?? {}), { 合并自: files.join("、") }),
};
// 几份都有真实行时 tokens 相加
const tk = reports.map((r) => r.env?.tokens).filter(Boolean);
if (tk.length > 1) env.tokens = Object.fromEntries(["input", "cacheRead", "cacheWrite", "output", "requests"].map((k) => [k, tk.reduce((a, t) => a + (t[k] ?? 0), 0)]));
const report = { version: 1, generatedAt: new Date().toISOString(), env, categories: reports[0].categories, summary: summarize(rows), rows, real: reports.flatMap((r) => r.real ?? []) };
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 1));
writeFileSync(join(out, "report.md"), renderMarkdown(report));
writeFileSync(join(out, "report.html"), renderHtml(report));
const s = report.summary;
console.log(`合并：绿 ${s.green} / 红 ${s.red}（阻塞红 ${s.blockRed}，无测法 ${s.noMethod}）/ 待功能 ${s.pending} / 未跑 ${s.notRun} → ${join(out, "report.html")}`);
