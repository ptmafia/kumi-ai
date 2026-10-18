// 离线度量（可丢弃原型）：同一张卡片四种写法的输出 token，以及按 token 逐个「流进来」时，
// 卡片骨架（类型 + 标题 + 列）/ 第一行（第一项）完整 / 整张完成分别在第几个 token 出现。
//   A  现行 show_card JSON（模型常见写法：", " 与 ": " 带空格）
//   A0 同一份 JSON 去掉空格（模型能做到的最紧 JSON）
//   C  JSON 瘦身：不换语法，步骤编号写一次（steps 别名表）、表格 / 图表的行写成按列顺序的数组
//   B  OpenUI Lang 风格紧凑语法（kumi-lang.mjs，用 @openuidev/lang-core 流式解析）
// 流式里程碑：A / A0 用 Kumi 运行时已经在发的 toolcall_delta 同款解析（pi-ai 的 parseStreamingJson），B 用 createStreamingParser。
// 分词：DeepSeek V3 分词器（@lenml/tokenizer-deepseek_v3）为主，o200k（js-tiktoken）对照。
// 用法：PROTO_DIR=/tmp/openui-proto OPENUI_TELEMETRY_DISABLED=1 node docs/product-review/openui-eval/measure.mjs > docs/product-review/openui-eval/measure.out.md
import { createRequire } from "node:module";
import { join } from "node:path";
import { CARDS } from "./samples.mjs";
import { streamingParser, toCard, toKumiLang } from "./kumi-lang.mjs";

const PROTO = process.env.PROTO_DIR || "/tmp/openui-proto";
const req = createRequire(join(PROTO, "package.json"));
const { fromPreTrained } = req("@lenml/tokenizer-deepseek_v3");
const { getEncoding } = req("js-tiktoken");
const MAIN = process.env.KUMI_MAIN || "/Users/nathan/Downloads/pi-agent-studio-local";
const { parseStreamingJson } = await import(join(MAIN, "node_modules/@earendil-works/pi-ai/dist/utils/json-parse.js"));

const ds = fromPreTrained();
const o200k = getEncoding("o200k_base");
const dsIds = (t) => ds.encode(t, { add_special_tokens: false });

// ---------------------------------------------------------------- 写法
const spaced = (v) =>
  Array.isArray(v) ? `[${v.map(spaced).join(", ")}]` : v && typeof v === "object" ? `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${spaced(x)}`).join(", ")}}` : JSON.stringify(v);

function slim(card, positional = true) {
  const steps = new Map();
  const alias = (id) => (steps.has(id) || steps.set(id, `s${steps.size + 1}`), steps.get(id));
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      if (typeof v.$ref === "string") {
        const [id, p] = v.$ref.split("#");
        return { ...v, $ref: `${alias(id)}#${p}` };
      }
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  const out = walk(card);
  if (out.sources) out.sources = out.sources.map((s) => alias(s.stepId));
  const d = out.data;
  const keys = card.type === "table" ? d.columns?.map((c) => c.key) : card.type === "chart" ? [d.x.key, ...d.series.map((s) => s.key)] : null;
  if (positional && keys && Array.isArray(d.rows))
    d.rows = d.rows.map((r) => {
      const cells = keys.map((k) => r[k] ?? null);
      return r._date || r._role ? { c: cells, ...(r._date ? { _date: r._date } : {}), ...(r._role ? { _role: r._role } : {}) } : cells;
    });
  // 别名表放最前，流式时后面的引用一到就能解析
  const { type, ...rest } = out;
  return { type, steps: Object.fromEntries([...steps].map(([id, a]) => [a, id])), ...rest };
}

const FORMS = {
  A: (c) => spaced(c),
  A0: (c) => JSON.stringify(c),
  C: (c) => spaced(slim(c)),
  C1: (c) => spaced(slim(c, false)),
  B: (c) => toKumiLang(c),
  // Bt：紧凑语法仍走 show_card 工具，放进一个字符串参数（{"ui": "…"}）——换行、引号要转义
  Bt: (c) => JSON.stringify({ ui: toKumiLang(c) }),
};

// ---------------------------------------------------------------- 流式里程碑
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const firstUnit = (card) => (card?.type === "kpi" ? card.data?.items?.[0] : card?.data?.rows && Array.isArray(card.data.rows) ? card.data.rows[0] : card?.data?.rows);
/** 骨架：类型、标题完整，表格的列 / 图表的轴与系列都到了（界面能画出空表头） */
function skeleton(card, final) {
  if (!card || card.type !== final.type || card.title !== final.title) return false;
  if (final.type === "table") return same(card.data?.columns, final.data.columns);
  if (final.type === "chart") return same(card.data?.x, final.data.x) && same(card.data?.series, final.data.series);
  return true;
}
/** 卡片 JSON 的「第一行 / 第一项」：C 写法的行是数组，先还原 */
function unslim(c, final) {
  if (!c || !c.steps || !c.data) return c;
  const map = (v) => (Array.isArray(v) ? v.map(map) : v && typeof v === "object" ? (typeof v.$ref === "string" ? { ...v, $ref: v.$ref.replace(/^(s\d+)#/, (_, a) => `${c.steps[a] ?? a}#`) } : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, map(x)]))) : v);
  const data = map(c.data);
  const keys = final.type === "table" ? final.data.columns.map((x) => x.key) : final.type === "chart" ? [final.data.x.key, ...final.data.series.map((s) => s.key)] : null;
  if (keys && Array.isArray(data.rows))
    data.rows = data.rows.map((r) => {
      if (!Array.isArray(r) && !Array.isArray(r?.c)) return r; // C1：行仍是对象
      const cells = Array.isArray(r) ? r : r.c;
      const o = Object.fromEntries(keys.map((k, i) => [k, cells[i]]).filter(([, x]) => x !== null && x !== undefined));
      if (!Array.isArray(r) && r?._date) o._date = r._date;
      if (!Array.isArray(r) && r?._role) o._role = r._role;
      return o;
    });
  return { ...c, data };
}

function milestones(form, text, final) {
  const ids = dsIds(text);
  // 逐 token 的字符边界
  const cuts = [];
  for (let i = 1; i <= ids.length; i++) cuts.push(ds.decode(ids.slice(0, i), { skip_special_tokens: true }).length);
  const sp = form === "B" || form === "Bt" ? streamingParser() : null;
  let prev = 0;
  let sk = null;
  let first = null;
  for (let i = 0; i < cuts.length; i++) {
    const prefix = text.slice(0, cuts[i]);
    let card;
    if (sp && form === "Bt") card = toCard(sp.set(String(parseStreamingJson(prefix).ui ?? "")).root);
    else if (sp) {
      card = toCard(sp.push(text.slice(prev, cuts[i])).root);
      prev = cuts[i];
    } else {
      const raw = parseStreamingJson(prefix);
      card = form === "C" ? unslim(raw, final) : raw;
    }
    if (sk === null && skeleton(card, final)) sk = i + 1;
    // 第一行要「完整」：和最终的第一行逐字段相同（写到一半的字符串、编号和最终值不同，不会提前算到）
    if (first === null && same(firstUnit(card), firstUnit(final))) first = i + 1;
    if (sk !== null && first !== null) break;
  }
  if (sp) {
    const end = toCard(form === "Bt" ? sp.set(JSON.parse(text).ui, true).root : sp.push(text.slice(prev), true).root);
    if (!same(canon(end), canon(final))) throw new Error(`${form} 流式结束后的卡片和原卡片不同`);
  }
  return { tokens: ids.length, sk, first };
}
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);

// ---------------------------------------------------------------- 输出
const rows = [];
for (const [name, card] of Object.entries(CARDS)) {
  const r = { name };
  for (const [f, fn] of Object.entries(FORMS)) {
    const text = fn(card);
    const m = milestones(f, text, card);
    r[f] = { ...m, o200k: o200k.encode(text).length, chars: text.length };
  }
  rows.push(r);
}

const pct = (a, b) => `${(((b - a) / a) * 100).toFixed(1)}%`;
const F = ["A", "A0", "C1", "C", "B", "Bt"];
console.log("## 输出 token（DeepSeek V3 分词；括号里是 o200k）\n");
console.log("C1 = 只把步骤编号换成别名（s1）；C = 别名 + 行写成按列顺序的数组。\n");
console.log("Bt = 紧凑语法放进 show_card 的一个字符串参数（要转义换行与引号）。\n");
console.log("| 卡片 | A 现行 JSON | A0 去空格 | C1 只换别名 | C JSON 瘦身 | B 紧凑语法 | Bt 紧凑语法进工具参数 | C1 对 A | C 对 A | B 对 A | B 对 A0 |");
console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
const tot = {};
for (const r of rows) {
  for (const f of F) {
    tot[f] = (tot[f] ?? 0) + r[f].tokens;
    tot[`o${f}`] = (tot[`o${f}`] ?? 0) + r[f].o200k;
  }
  console.log(`| ${r.name} | ${F.map((f) => `${r[f].tokens} (${r[f].o200k})`).join(" | ")} | ${pct(r.A.tokens, r.C1.tokens)} | ${pct(r.A.tokens, r.C.tokens)} | ${pct(r.A.tokens, r.B.tokens)} | ${pct(r.A0.tokens, r.B.tokens)} |`);
}
console.log(`| **合计** | ${F.map((f) => `**${tot[f]}** (${tot[`o${f}`]})`).join(" | ")} | **${pct(tot.A, tot.C1)}** | **${pct(tot.A, tot.C)}** | **${pct(tot.A, tot.B)}** | **${pct(tot.A0, tot.B)}** |`);

console.log("\n## 流式里程碑（第几个 token 时出现；DeepSeek V3 分词）\n");
console.log("骨架 = 类型 + 标题 + 列 / 轴与系列都到了；首行 = 第一行（指标卡第一项）逐字段完整。\n");
console.log("| 卡片 | A 骨架 / 首行 / 全部 | C 骨架 / 首行 / 全部 | B 骨架 / 首行 / 全部 | Bt 骨架 / 首行 / 全部 |");
console.log("|---|---|---|---|---|");
for (const r of rows) {
  const cell = (m) => `${m.sk ?? "—"} / ${m.first ?? "—"} / ${m.tokens}（首行在 ${m.first ? Math.round((m.first / m.tokens) * 100) : "—"}%）`;
  console.log(`| ${r.name} | ${cell(r.A)} | ${cell(r.C)} | ${cell(r.B)} | ${cell(r.Bt)} |`);
}

// 换算成秒：只算 show_card 参数这一段的解码时间（不含它之前的取数轮次、首 token 等待与核对），按 80 / 160 token/s 两档
console.log("\n## 换算成解码时间（秒；80 / 160 token/s 两档）\n");
console.log("A 全部 = 现在卡片出来前要等的参数解码；A 首行 = 只做流式（不换语法）时第一行能先显示；B 全部 = 换紧凑语法后整张卡片；B 首行 = 紧凑语法 + 流式。\n");
console.log("| 卡片 | A 全部 | A 首行（只做流式） | C 全部（JSON 瘦身） | B 全部（紧凑语法） | B 首行 | Bt 全部（紧凑语法进工具参数） |");
console.log("|---|---|---|---|---|---|---|");
const sec = (n) => `${(n / 80).toFixed(1)} / ${(n / 160).toFixed(1)}`;
for (const r of rows) console.log(`| ${r.name} | ${sec(r.A.tokens)} | ${sec(r.A.first)} | ${sec(r.C.tokens)} | ${sec(r.B.tokens)} | ${sec(r.B.first)} | ${sec(r.Bt.tokens)} |`);
console.log("\n```json");
console.log(JSON.stringify(rows));
console.log("```");
