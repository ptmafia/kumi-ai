// 复核 OpenUI 官方 token 基准（thesysdev/openui benchmarks/，提交 8d9c4c3b，2026-10-16）：
// 官方的 C1 JSON 样本是 2 空格缩进的格式化 JSON、Vercel 是 RFC 6902 补丁流（每个元素带 op/path/id），模型真正写工具参数时不会缩进。
// 这里用同样的 o200k 分词（官方用 tiktoken gpt-5 = o200k_base）重数，并把 C1 JSON 压成一行再比。
// 用法：PROTO_DIR=/tmp/openui-proto node docs/product-review/openui-eval/bench-recheck.mjs /tmp/openui-src/repo/benchmarks/samples
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const req = createRequire(join(process.env.PROTO_DIR || "/tmp/openui-proto", "package.json"));
const { getEncoding } = req("js-tiktoken");
const { fromPreTrained } = req("@lenml/tokenizer-deepseek_v3");
const enc = getEncoding("o200k_base");
const ds = fromPreTrained();
const dir = process.argv[2];
const S = ["simple-table", "chart-with-data", "contact-form", "dashboard", "pricing-page", "settings-panel", "e-commerce-product"];
const n = (t) => enc.encode(t).length;
const d = (t) => ds.encode(t, { add_special_tokens: false }).length;
const tot = { oui: 0, c1: 0, c1min: 0, vercel: 0, ouiDs: 0, c1minDs: 0 };
console.log("| 场景 | OpenUI Lang | C1 JSON（官方，缩进） | C1 JSON 压成一行 | Vercel JSONL | OpenUI 对缩进 C1 | OpenUI 对一行 C1 | DeepSeek 分词：OpenUI 对一行 C1 |");
console.log("|---|---:|---:|---:|---:|---:|---:|---:|");
for (const s of S) {
  const oui = readFileSync(join(dir, `${s}.oui`), "utf8");
  const c1 = readFileSync(join(dir, `${s}.c1.json`), "utf8");
  const c1min = JSON.stringify(JSON.parse(c1));
  const vercel = readFileSync(join(dir, `${s}.vercel.jsonl`), "utf8");
  const r = { oui: n(oui), c1: n(c1), c1min: n(c1min), vercel: n(vercel), ouiDs: d(oui), c1minDs: d(c1min) };
  for (const k of Object.keys(tot)) tot[k] += r[k];
  const p = (a, b) => `${(((b - a) / a) * 100).toFixed(1)}%`;
  console.log(`| ${s} | ${r.oui} | ${r.c1} | ${r.c1min} | ${r.vercel} | ${p(r.c1, r.oui)} | ${p(r.c1min, r.oui)} | ${p(r.c1minDs, r.ouiDs)} |`);
}
const p = (a, b) => `${(((b - a) / a) * 100).toFixed(1)}%`;
console.log(`| **合计** | **${tot.oui}** | **${tot.c1}** | **${tot.c1min}** | **${tot.vercel}** | **${p(tot.c1, tot.oui)}** | **${p(tot.c1min, tot.oui)}** | **${p(tot.c1minDs, tot.ouiDs)}** |`);
