// 往返检查：样本卡片 JSON → 紧凑语法 → @openuidev/lang-core 解析 → 卡片 JSON，和原来逐字段相同。
// 用法：PROTO_DIR=/tmp/openui-proto OPENUI_TELEMETRY_DISABLED=1 node docs/product-review/openui-eval/roundtrip.mjs [--print]
import { CARDS } from "./samples.mjs";
import { parseKumiLang, toKumiLang } from "./kumi-lang.mjs";

const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
let bad = 0;
for (const [name, card] of Object.entries(CARDS)) {
  const text = toKumiLang(card);
  const r = parseKumiLang(text);
  const same = JSON.stringify(canon(r.card)) === JSON.stringify(canon(card));
  if (!same) bad++;
  console.log(`${name}: 往返${same ? "一致" : "不一致"}；解析错误 ${r.errors.length}；未解析引用 ${r.unresolved.length}`);
  if (!same || process.argv.includes("--print")) {
    console.log(text);
    if (!same) console.log(JSON.stringify(r.card));
  }
}
process.exit(bad ? 1 : 0);
