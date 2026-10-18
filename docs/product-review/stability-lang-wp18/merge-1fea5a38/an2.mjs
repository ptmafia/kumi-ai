// 一轮里每个首个主请求：和之前任一请求的最长公共前缀（系统提示词 + 工具，字符），以及上游报的缓存 token；统计不同的「系统 + 工具」组合
import { readdirSync, readFileSync } from "node:fs";
const dir = process.argv[2];
const usage = Object.fromEntries(readFileSync(`${dir}/usage.txt`, "utf8").trim().split("\n").map((l) => { const [id, st, ...u] = l.split(" "); return [id, u.join(" ")]; }));
const seen = [];
const combos = new Map();
const rows = [];
for (const f of readdirSync(dir).filter((x) => x.startsWith("req-")).sort()) {
  const id = f.slice(4, 9);
  const j = JSON.parse(readFileSync(`${dir}/${f}`, "utf8"));
  const m = j.messages ?? [];
  const sys = m.filter((x) => x.role === "system").map((x) => (typeof x.content === "string" ? x.content : JSON.stringify(x.content))).join("\n");
  if (sys.length < 5000) continue;
  const head = sys + "\u0000" + JSON.stringify(j.tools ?? []);
  const first = !m.some((x) => x.role === "assistant");
  let best = 0;
  for (const p of seen) { let i = 0; const n = Math.min(p.length, head.length); while (i < n && p[i] === head[i]) i++; if (i > best) best = i; }
  seen.push(head);
  const cached = Number(/cached_tokens":\s*(\d+)/.exec(usage[id] ?? "")?.[1] ?? NaN);
  if (first) {
    const k = head.length + ":" + head.slice(-200);
    combos.set(head, (combos.get(head) ?? 0) + 1);
    rows.push({ id, best, len: head.length, full: best === head.length, cached, tools: (j.tools ?? []).map((t) => t.function.name).join(",").length });
  }
}
const miss = rows.filter((r) => r.cached < 20000);
console.log(`首个主请求 ${rows.length}，不同的「系统 + 工具」组合 ${combos.size}，前缀和之前完全相同的 ${rows.filter((r) => r.full).length}`);
console.log(`没命中缓存（< 20k）${miss.length}：其中前缀和之前完全相同 ${miss.filter((r) => r.full).length}，前缀是新的 ${miss.filter((r) => !r.full).length}`);
const novel = rows.filter((r) => !r.full);
console.log("前缀是新的请求：", novel.map((r) => `${r.id}（公共 ${r.best}/${r.len} 字，缓存 ${r.cached}）`).join("  "));
