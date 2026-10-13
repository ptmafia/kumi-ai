// 不重跑模型、按当前的判定规则重判一份报告里的真实模型行（判定规则或 gate.ts 的测法改了之后用）：
//   node --import tsx scripts/gate/rejudge.mjs <report.json> [--drop judge] [--replace <attempts.jsonl>]…
// --drop：去掉某类检查（例如已不再判的 judge）后重算每次是否通过；--replace：用另一份明细里同题同次的结果替换（--only 重跑后合并）。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { judgeRealRow } from "./real-env.mjs";
import { renderHtml, renderMarkdown, summarize } from "./report.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { GATE_ROWS } = await import(join(REPO, "server/evals/gate.ts"));
const argv = process.argv.slice(2);
const file = argv[0];
const multi = (k) => argv.flatMap((a, i) => (a === k ? [argv[i + 1]] : []));
const drop = new Set(multi("--drop"));
const report = JSON.parse(readFileSync(file, "utf8"));
let attempts = report.real ?? [];
for (const f of multi("--replace")) {
  const fresh = readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  // 同题同次以新的为准（补跑的第 3 轮替换上次「预算未跑」的占位）；--replace-rows 时整行替换
  if (argv.includes("--replace-rows")) {
    const ids = new Set(fresh.map((a) => a.gateId));
    attempts = [...attempts.filter((a) => !ids.has(a.gateId)), ...fresh];
  } else {
    const key = (a) => `${a.caseId}#${a.repeat}`;
    const keys = new Set(fresh.map(key));
    attempts = [...attempts.filter((a) => !keys.has(key(a))), ...fresh];
  }
}
attempts = attempts.map((a) => {
  if (a.skipped || !a.checks?.length || !drop.size) return a;
  const checks = a.checks.filter((c) => !drop.has(c.key));
  const failed = checks.filter((c) => !c.pass);
  const timeout = /运行超时/.test(a.reason ?? "");
  return { ...a, checks, pass: !failed.length && !timeout && !a.error, reason: timeout ? a.reason : failed.map((c) => `${c.key}：${c.reason}`).join("；") || "通过" };
});
const repeats = report.env?.repeats ?? 3;
report.real = attempts;
report.rows = report.rows.map((r) => {
  const def = GATE_ROWS.find((x) => x.id === r.id);
  if (!def || !def.source.some((s) => s.kind === "real") || r.verdict === "skip") return r;
  const v = judgeRealRow(def, attempts.filter((a) => a.gateId === r.id), attempts);
  const todo = def.source.filter((s) => s.kind === "todo");
  const other = String(r.actual ?? "").split("；").filter((x) => !x.startsWith("真实×") && !/^[A-Z]\d\d-|^测法还没写/.test(x));
  const actual = [`真实×${repeats}：${v.actual}`, ...other].join("；");
  const base = { ...r, source: def.source };
  if (v.pass === false) return { ...base, verdict: "red", noMethod: false, actual, evidence: v.evidence ?? r.evidence };
  if (todo.length) return { ...base, verdict: "red", noMethod: true, actual: `测法还没写：${todo.map((t) => t.note).join("；")}（已有部分：${actual}）`, reason: "设计状态「新」，计划 G3 / G4 要写的测法尚未实现" };
  if (v.pass === null) return { ...base, verdict: "notrun", actual };
  return { ...base, verdict: r.verdict === "red" && !/^真实×/.test(String(r.actual)) ? "red" : "green", noMethod: false, actual };
});
report.summary = summarize(report.rows);
writeFileSync(file, JSON.stringify(report, null, 1));
writeFileSync(file.replace(/\.json$/, ".md"), renderMarkdown(report));
writeFileSync(file.replace(/\.json$/, ".html"), renderHtml(report));
const s = report.summary;
console.log(`重判：绿 ${s.green} / 红 ${s.red}（阻塞红 ${s.blockRed}，无测法 ${s.noMethod}）/ 待功能 ${s.pending} / 未跑 ${s.notRun}`);
