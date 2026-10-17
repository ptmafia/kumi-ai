// WP20 稳定性对照（确定性部分）：模型可见的本体摘要只通过 estimateTokens 受影响。逐字比较 main 6d72a9a7 与分支的估算，
// 语料 = 3008 只读副本里所有本体版本的定义 + 界面词典（zh / en / ja 框架文字）。逐字一致 ⇒ 任意由这些字组成的文本估算一致 ⇒ 摘要逐字节一致。
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const W = process.argv[2];
const OUT = process.argv[3];
const { estimateTokens } = await import(join(W, "server/ontology/summary.ts"));
// main 6d72a9a7 的实现：从 `git show 6d72a9a7:server/ontology/summary.ts` 原文里取函数体（不手抄字符范围）
const baseSrc = readFileSync("/tmp/wp20-stab/summary.base.ts.txt", "utf8");
const body = /export function estimateTokens\(s: string\): number \{([\s\S]*?)\n\}/.exec(baseSrc)[1];
const oldEstimate = new Function("s", body);
console.error("base estimateTokens 函数体：", body.trim());
// 每个字的「权重」：用 4 个同样的字放大，比较两边估算
const weight = (f, ch) => f(ch.repeat(4));

const db = new DatabaseSync("/tmp/wp20-stab/kumi.sqlite", { readOnly: true });
const chars = new Map();
const add = (text, src) => { for (const ch of text) if (!chars.has(ch)) chars.set(ch, src); };
let defs = 0;
for (const r of db.prepare("select ontologyId, v, definition from onto_versions").iterate()) { add(r.definition, `onto ${r.ontologyId} v${r.v}`); defs++; }
const LOC = join(W, "shared/i18n/locales");
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
for (const f of walk(LOC)) add(readFileSync(f, "utf8"), f.slice(W.length + 1));
for (const f of ["scripts/gate/seed.ts", "scripts/gate/data.ts", "server/ontology/summary.ts","shared/ontology/readable.ts", "shared/ontology/labels.ts"]) add(readFileSync(join(W, f), "utf8"), f);

const diff = [];
for (const [ch, src] of chars) if (weight(oldEstimate, ch) !== weight(estimateTokens, ch)) diff.push({ ch, cp: "U+" + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, "0"), old: weight(oldEstimate, ch), now: weight(estimateTokens, ch), src });
// 整份定义也比一遍（不只是逐字）
let sameDefs = 0;
for (const r of db.prepare("select definition from onto_versions").iterate()) if (oldEstimate(r.definition) === estimateTokens(r.definition)) sameDefs++;
const samples = {
  ko: "광고 캠페인 · 지난주 매출 · 채널별 ROAS",
  th: "ยอดขายตามช่องทาง · แคมเปญโฆษณา",
  ru: "Продажи по каналам",
};
const sampleRows = Object.entries(samples).map(([lang, s]) => ({ lang, text: s, old: oldEstimate(s), now: estimateTokens(s) }));
const res = { base: "6d72a9a7", ontologyVersions: defs, distinctChars: chars.size, charsWithDifferentEstimate: diff.length, diff: diff.slice(0, 200), wholeDefinitionsIdentical: `${sameDefs}/${defs}`, samples: sampleRows };
writeFileSync(OUT, JSON.stringify(res, null, 2));
console.log(JSON.stringify({ ...res, diff: diff.slice(0, 30) }, null, 1));
