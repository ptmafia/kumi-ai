// 稳定性对照汇总（feat/card-speed）：成功率、首字 / 首个看得见的卡片元素 / 首张完整卡片、show_card 退回（按种类）、卡片参数 token。
// 用法：PROTO_DIR=/tmp/openui-proto node docs/product-review/stability-card-speed/agg.mjs <基线 jsonl> <分支 jsonl>
// 卡片参数 token：每次 show_card 的参数（会话记录里的对象，紧凑 JSON）用 DeepSeek V3 分词器数（与 openui-eval 同一个分词器）。
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const req = createRequire(join(process.env.PROTO_DIR || "/tmp/openui-proto", "package.json"));
const { fromPreTrained } = req("@lenml/tokenizer-deepseek_v3");
const ds = fromPreTrained();
const tok = (s) => ds.encode(s, { add_special_tokens: false }).length;

const load = (f) => readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const [baseFile, newFile] = process.argv.slice(2);
const sides = { 基线: load(baseFile), 分支: load(newFile) };

const group = (r) => (r.caseId.startsWith("S-") ? "S-*" : r.caseId.startsWith("ML-card") ? "ML-card" : r.caseId.startsWith("T-") ? "T-*" : r.cap === 8 ? "能力 8" : "能力 1");
const q = (xs, p) => {
  const a = xs.filter((x) => typeof x === "number").sort((x, y) => x - y);
  if (!a.length) return null;
  return a[Math.min(a.length - 1, Math.floor(p * (a.length - 1) + 0.5))];
};
const med = (xs) => q(xs, 0.5);
const fmt = (v) => (v == null ? "—" : Math.round(v).toLocaleString("en-US"));

// 退回种类：编号抄错（引用的不是取数结果 / 找不到这次调用 / 无效出处）、参数格式、结构声明（期间、日期、合计、Top N、字段）、其他
function kind(text) {
  const t = String(text ?? "");
  if (/不是取数结果|这一轮没有这次调用|编号多半抄成|出处无效|找不到要评审的卡片/.test(t)) return "编号";
  if (/卡片参数不对|不是合法 JSON|请直接传/.test(t)) return "格式";
  if (/期间|日期|合计|limit|行数|字段|_role|compare/.test(t)) return "声明";
  return "其他";
}

const out = [];
const p = (s = "") => out.push(s);

p("## 成功率");
p();
const groups = ["能力 1", "能力 8", "T-*", "ML-card", "S-*"];
p(`| 组 | ${Object.keys(sides).join(" | ")} |`);
p(`|---|${Object.keys(sides).map(() => "---").join("|")}|`);
for (const g of [...groups, "合计"]) {
  const cells = Object.values(sides).map((rs) => {
    const xs = g === "合计" ? rs : rs.filter((r) => group(r) === g);
    const ok = xs.filter((r) => r.pass).length;
    return `${ok}/${xs.length}（${xs.length ? ((ok / xs.length) * 100).toFixed(1) : "—"}%）`;
  });
  p(`| ${g} | ${cells.join(" | ")} |`);
}

p();
p("## 耗时（毫秒）");
p();
p("P50 / P90 按全部有值的运行算；「逐用例中位数之差」= 每个用例分支中位数 − 基线中位数，再取这些差的中位数（同一用例才相比，排除用例构成的差别）。");
p();
p("| 指标 | 基线 P50 | 分支 P50 | 基线 P90 | 分支 P90 | 逐用例中位数之差 | 有值的运行 基线 / 分支 |");
p("|---|---|---|---|---|---|---|");
for (const [key, label] of [["firstTextMs", "首字"], ["firstCardVisibleMs", "首个看得见的卡片元素"], ["firstCardMs", "首张完整卡片"], ["totalMs", "总耗时"]]) {
  const b = sides.基线.map((r) => r[key]);
  const n = sides.分支.map((r) => r[key]);
  const ids = [...new Set(sides.基线.map((r) => r.caseId))];
  const diffs = ids.map((id) => {
    const mb = med(sides.基线.filter((r) => r.caseId === id).map((r) => r[key]));
    const mn = med(sides.分支.filter((r) => r.caseId === id).map((r) => r[key]));
    return mb != null && mn != null ? mn - mb : null;
  });
  p(`| ${label} | ${fmt(q(b, 0.5))} | ${fmt(q(n, 0.5))} | ${fmt(q(b, 0.9))} | ${fmt(q(n, 0.9))} | ${fmt(med(diffs))} | ${b.filter((x) => x != null).length} / ${n.filter((x) => x != null).length} |`);
}

p();
p("### 出卡片的运行：首个看得见的卡片元素比首张完整卡片早多少");
p();
p("| | 基线 | 分支 |");
p("|---|---|---|");
const lead = (rs) => rs.filter((r) => r.firstCardMs != null && r.firstCardVisibleMs != null).map((r) => r.firstCardMs - r.firstCardVisibleMs);
p(`| 提前量 P50 | ${fmt(q(lead(sides.基线), 0.5))} | ${fmt(q(lead(sides.分支), 0.5))} |`);
p(`| 提前量 P90 | ${fmt(q(lead(sides.基线), 0.9))} | ${fmt(q(lead(sides.分支), 0.9))} |`);
p(`| 运行数 | ${lead(sides.基线).length} | ${lead(sides.分支).length} |`);

p();
p("### S-* 速度用例（逐用例中位数）");
p();
p("| 用例 | 首字 基线 → 分支 | 首个看得见的卡片元素 基线 → 分支 | 首张完整卡片 基线 → 分支 | 次数 |");
p("|---|---|---|---|---|");
for (const id of [...new Set(sides.基线.filter((r) => r.caseId.startsWith("S-")).map((r) => r.caseId))]) {
  const b = sides.基线.filter((r) => r.caseId === id);
  const n = sides.分支.filter((r) => r.caseId === id);
  const c = (k) => `${fmt(med(b.map((r) => r[k])))} → ${fmt(med(n.map((r) => r[k])))}`;
  p(`| ${id} | ${c("firstTextMs")} | ${c("firstCardVisibleMs")} | ${c("firstCardMs")} | ${b.length} / ${n.length} |`);
}

p();
p("## show_card：退回与参数 token");
p();
p("| | 基线 | 分支 |");
p("|---|---|---|");
const stats = Object.fromEntries(
  Object.entries(sides).map(([k, rs]) => {
    // 系统代写的卡片（快速通道 call_kf…、首页「今天」call_kt…）两侧一样，不算进模型写的卡片
    const cards = rs.flatMap((r) => (r.cards ?? []).map((c) => ({ ...c, caseId: r.caseId }))).filter((c) => !/^call_k[ft]/.test(c.id ?? ""));
    const rejected = cards.filter((c) => c.isError);
    const kinds = {};
    for (const c of rejected) kinds[kind(c.result)] = (kinds[kind(c.result)] ?? 0) + 1;
    const toks = cards.map((c) => tok(JSON.stringify(JSON.parse(c.args))));
    const okToks = cards.filter((c) => !c.isError).map((c) => tok(JSON.stringify(JSON.parse(c.args))));
    return [k, { cards, rejected, kinds, toks, okToks, realigned: cards.filter((c) => /自动对正/.test(c.result ?? "")).length, degraded: cards.filter((c) => c.status === "degraded" || c.status === "no_numbers").length, longIds: cards.filter((c) => /call_[A-Za-z0-9]{6,}/.test(c.args)).length }];
  }),
);
const row = (label, f) => p(`| ${label} | ${Object.values(stats).map(f).join(" | ")} |`);
row("模型写的 show_card 调用（不含系统代写的卡片）", (s) => s.cards.length);
row("退回（次 / 调用）", (s) => `${s.rejected.length} / ${s.cards.length}（${s.cards.length ? ((s.rejected.length / s.cards.length) * 100).toFixed(1) : "—"}%）`);
for (const k of ["编号", "格式", "声明", "其他"]) row(`　其中「${k}」`, (s) => s.kinds[k] ?? 0);
row("自动对正（编号抄成别的调用、服务端改指）", (s) => s.realigned);
row("降级 / 没显示出数", (s) => s.degraded);
row("参数里写了长调用号的调用", (s) => s.longIds);
row("每次调用的参数 token：平均", (s) => fmt(s.toks.reduce((a, b) => a + b, 0) / (s.toks.length || 1)));
row("每次调用的参数 token：P50 / P90", (s) => `${fmt(q(s.toks, 0.5))} / ${fmt(q(s.toks, 0.9))}`);
row("通过的卡片参数 token：平均", (s) => fmt(s.okToks.reduce((a, b) => a + b, 0) / (s.okToks.length || 1)));

p();
p("### 同一用例通过的卡片参数 token（逐用例中位数）");
p();
p("| 用例 | 基线 | 分支 | 变化 |");
p("|---|---|---|---|");
const perCase = (s, id) => med(s.cards.filter((c) => c.caseId === id && !c.isError).map((c) => tok(JSON.stringify(JSON.parse(c.args)))));
const ratios = [];
for (const id of [...new Set(stats.基线.cards.map((c) => c.caseId))].sort()) {
  const b = perCase(stats.基线, id);
  const n = perCase(stats.分支, id);
  if (b == null || n == null) continue;
  ratios.push(n / b - 1);
  p(`| ${id} | ${fmt(b)} | ${fmt(n)} | ${(((n - b) / b) * 100).toFixed(1)}% |`);
}
p(`| 逐用例变化的中位数 | | | ${(med(ratios) * 100).toFixed(1)}% |`);

p();
p("## 每次运行的输出 token（含正文与全部调用）");
p();
p(`| | 基线 | 分支 |`);
p(`|---|---|---|`);
p(`| P50 | ${fmt(q(sides.基线.map((r) => r.tokens?.output), 0.5))} | ${fmt(q(sides.分支.map((r) => r.tokens?.output), 0.5))} |`);

p();
p("## 失败明细");
p();
for (const [k, rs] of Object.entries(sides)) {
  p(`- ${k}：`);
  for (const r of rs.filter((x) => !x.pass)) p(`  - ${r.tag} ${r.caseId}：${r.reason.slice(0, 160)}`);
}
console.log(out.join("\n"));
