// 三侧每次运行第一次模型请求的缓存命中：node first3.mjs <rounds>
import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync } from "node:fs";
const rounds = process.argv[2].split(",");
const roots = { base: "/tmp/wp18-stab-base", baseu: "/tmp/wp18-stab-baseu", branch: "/tmp/wp18-stab-branch" };
for (const [side, root] of Object.entries(roots)) {
  const db = new DatabaseSync(`${root}/data/kumi.sqlite`, { readOnly: true });
  let hit = 0, low = 0;
  for (const r of rounds) {
    const f = `/tmp/wp18-scratch/m-r${r}-${side}.jsonl`;
    if (!existsSync(f)) continue;
    for (const l of readFileSync(f, "utf8").trim().split("\n")) {
      const x = JSON.parse(l);
      const id = x.runIds.at(-1);
      if (!id) continue;
      const u = db.prepare("SELECT inputTokens i, cacheReadTokens c FROM usage_events WHERE runId = ? AND source = 'conversation' ORDER BY at LIMIT 1").get(id);
      if (!u) continue;
      if (u.c >= 20000) hit++; else low++;
    }
  }
  console.log(`${side}: 首个请求命中缓存 ${hit}，没命中（< 20k）${low}`);
}
