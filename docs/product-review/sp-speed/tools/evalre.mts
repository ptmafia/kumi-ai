const { wordMatches } = await import("/tmp/kumi-sp/server/ontology/resolve.ts");
const pool: string[] = JSON.parse((await import("node:fs")).readFileSync("/tmp/kumi-sp-tools/pool.json","utf8"));
const re = JSON.parse((await import("node:fs")).readFileSync("/tmp/kumi-sp-tools/re.json","utf8"));
const none = re.filter((o: any) => /"coverage": "none"/.test(o.txt)).map((o: any) => o.args.text);
for (const t of none) { const h = wordMatches(t, pool.map((title) => ({ title }))); console.log(h.length ? "→ " + h.slice(0,3).map((x: any) => x.item.title + "@" + x.score.toFixed(2)).join(" | ") : "→ (none)", " ⟵ ", t); }
