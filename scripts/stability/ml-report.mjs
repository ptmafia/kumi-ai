// 多语言用例（ML-*）的汇总：语言 × 用例的成功率、去掉「回答语言不对」后的功能成功率、首字 P50 / P90、失败类型，
// 以及 E-stab 的门槛「各语言成功率 ≥ 中文同题成功率 − 5 个百分点」（混写单独计）。有 judge-lang 合并结果时一并统计评委认定的语言正确率。
// 用法：node scripts/stability/ml-report.mjs <runs.jsonl> [--tag base-f4ef952c] [--json out.json]
import { readFileSync, writeFileSync } from "node:fs";

const [path] = process.argv.slice(2);
const flag = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const tag = flag("--tag");
const runs = readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.extra?.ml && (!tag || r.tag === tag));
const LANGS = ["zh", "en", "ja", "ko", "es", "de", "fr", "pt-BR", "th", "vi", "id", "zh-en", "ja-en", "ko-en", "es-en"];
const MLS = ["ML-today", "ML-d11", "ML-rank", "ML-ask", "ML-pause", "ML-build"];
const q = (xs, p) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const rate = (rs, f) => (rs.length ? +((100 * rs.filter(f).length) / rs.length).toFixed(1) : null);
const functional = (r) => r.failTypes.every((t) => t === "回答语言不对");

const out = { tag, runs: runs.length, langs: {}, cases: {}, failTypes: {} };
for (const r of runs) for (const t of r.failTypes) out.failTypes[t] = (out.failTypes[t] ?? 0) + 1;
const zh = runs.filter((r) => r.extra.lang === "zh");
const zhRate = rate(zh, (r) => r.pass);
for (const lang of LANGS) {
  const rs = runs.filter((r) => r.extra.lang === lang);
  if (!rs.length) continue;
  const judged = rs.filter((r) => r.extra.langJudge?.ok != null);
  const pass = rate(rs, (r) => r.pass);
  out.langs[lang] = {
    n: rs.length, pass, functional: rate(rs, functional), scriptOk: rate(rs, (r) => !r.failTypes.includes("回答语言不对")),
    ...(judged.length ? { judgeLangOk: rate(judged, (r) => r.extra.langJudge.ok) } : {}),
    firstTextP50: q(rs.map((r) => r.firstTextMs), 0.5), firstTextP90: q(rs.map((r) => r.firstTextMs), 0.9), totalP50: q(rs.map((r) => r.totalMs), 0.5),
    byCase: Object.fromEntries(MLS.map((m) => { const x = rs.filter((r) => r.extra.ml === m); return [m, `${x.filter((r) => r.pass).length}/${x.length}`]; })),
    gateVsZh: lang === "zh" || pass == null || zhRate == null ? null : pass >= zhRate - 5,
  };
}
for (const m of MLS) { const rs = runs.filter((r) => r.extra.ml === m); out.cases[m] = { n: rs.length, pass: rate(rs, (r) => r.pass), functional: rate(rs, functional) }; }
if (flag("--json")) writeFileSync(flag("--json"), JSON.stringify(out, null, 1) + "\n");
console.log(`| 写法 | ${MLS.map((m) => m.slice(3)).join(" | ")} | 成功率 | 功能成功率（不计语言） | 文字系统对 |${runs.some((r) => r.extra.langJudge) ? " 评委：语言对 |" : ""} 首字 P50 / P90 ms | ≥ 中文 − 5pp |`);
console.log(`|---|${MLS.map(() => "---").join("|")}|---|---|---|${runs.some((r) => r.extra.langJudge) ? "---|" : ""}---|---|`);
for (const [lang, v] of Object.entries(out.langs))
  console.log(`| ${lang} | ${MLS.map((m) => v.byCase[m]).join(" | ")} | ${v.pass}% | ${v.functional}% | ${v.scriptOk}% |${v.judgeLangOk != null ? ` ${v.judgeLangOk}% |` : runs.some((r) => r.extra.langJudge) ? " — |" : ""} ${v.firstTextP50} / ${v.firstTextP90} | ${v.gateVsZh == null ? "—" : v.gateVsZh ? "是" : "否"} |`);
console.log("\n失败类型：" + JSON.stringify(out.failTypes));
