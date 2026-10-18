// 核对等价：样本卡片的现行 JSON 与「紧凑语法 → lang-core 解析 → 卡片 JSON」走同一套 prepareCardArgs → parseCardSpec → resolveCard，
// 结构校验与数字核对结果相同。另外演示「流式中途」：只拿到前几行时，已到的格子用 $ref 就能取出真实值（核对前的占位展示）。
// 用法（cwd = worktree；依赖从上层主仓库的 node_modules 解析，不安装）：
//   PROTO_DIR=/tmp/openui-proto OPENUI_TELEMETRY_DISABLED=1 /Users/nathan/Downloads/pi-agent-studio-local/node_modules/.bin/tsx docs/product-review/openui-eval/verify.ts
import { parseCardSpec, prepareCardArgs } from "../../../shared/cards/schema.ts";
import { resolveCard, type StepSource } from "../../../shared/cards/resolve.ts";
// @ts-expect-error 原型模块是 .mjs
import { CARDS, STEPS } from "./samples.mjs";
// @ts-expect-error 原型模块是 .mjs
import { parseKumiLang, toKumiLang, streamingParser, toCard } from "./kumi-lang.mjs";

const lookup = (stepId: string): StepSource | undefined => {
  const value = (STEPS as Record<string, unknown>)[stepId];
  return value === undefined ? undefined : { stepId, label: "compute_metric", ok: true, value, text: JSON.stringify(value), tool: "compute_metric" };
};

function check(raw: unknown) {
  const parsed = parseCardSpec(prepareCardArgs(raw));
  if (!parsed.ok) return { ok: false as const, error: parsed.error };
  const { verification } = resolveCard(parsed.spec, lookup);
  return { ok: true as const, status: verification.status, checked: verification.checked, unverified: verification.unverified.length, invalid: verification.invalidSources.length };
}

let mismatch = 0;
console.log("| 卡片 | 现行 JSON | 紧凑语法解析后 | 相同 |");
console.log("|---|---|---|---|");
for (const [name, card] of Object.entries(CARDS as Record<string, unknown>)) {
  const a = check(card);
  const b = check(parseKumiLang(toKumiLang(card)).card);
  const same = JSON.stringify(a) === JSON.stringify(b);
  if (!same) mismatch++;
  const fmt = (r: ReturnType<typeof check>) => (r.ok ? `${r.status}，核对 ${r.checked} 个，没核对上 ${r.unverified}，无效出处 ${r.invalid}` : `结构错误：${r.error}`);
  console.log(`| ${name} | ${fmt(a)} | ${fmt(b)} | ${same ? "是" : "否"} |`);
}

// 流式中途：两周逐日表只到第 3 行时，已经到的格子能不能先取出真实值
const text = toKumiLang((CARDS as Record<string, unknown>)["table-weekpair"]);
const cut = text.indexOf("\nr4 = ");
const partial = toCard(streamingParser().push(text.slice(0, cut + 1)).root) as { data: { rows: Record<string, unknown>[] } } & Record<string, unknown>;
const p = check(partial);
console.log(`\n流式中途（table-weekpair 只到第 3 行）：行数 ${partial.data.rows.length}；${p.ok ? `${p.status}，核对 ${p.checked} 个，没核对上 ${p.unverified}` : `结构错误：${p.error}`}`);
process.exit(mismatch ? 1 : 0);
