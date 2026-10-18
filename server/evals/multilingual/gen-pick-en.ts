// E-decide-pick 用的候选英文写法：评估目录（catalog.ts 的 12 个场景）按线上同一个提示词（server/ontology/candidate-en.ts 的 CANDIDATE_EN_SYSTEM）
// 与同一组条目（candidateItem：名称、一句话说明、叫法）请模型译一次，存进 results/pick-candidates-en.json（提交进仓库，评估可复现，不在 CI 里重新生成）。
// 线上是场景发布后用 Kumi 助手的模型连接生成、按版本存进 onto_versions.candidateEn；这里用评估连接的 deepseek-flash（稳定性用的同一个模型）。
// 用法：DATA_DIR=<3008 库只读副本> npx tsx server/evals/multilingual/with-backup-key.ts server/evals/multilingual/gen-pick-en.ts [--model ~deepseek/deepseek-flash-latest]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CANDIDATE_EN_SYSTEM, candidateItem, cleanEn, parseCandidateEnReply } from "../../ontology/candidate-en.ts";
import { catalog } from "./catalog.ts";
import { DIR } from "./schema.ts";

export const PICK_EN_FILE = join(DIR, "results", "pick-candidates-en.json");

if (import.meta.url === `file://${process.argv[1]}`) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("要在环境变量 OPENROUTER_API_KEY 里放评估用的 OpenRouter Key（用 with-backup-key.ts 跑）");
  const i = process.argv.indexOf("--model");
  const model = i >= 0 ? process.argv[i + 1] : "~deepseek/deepseek-flash-latest";
  const items = catalog().map(candidateItem);
  const body = { model, temperature: 0, max_tokens: 4000, messages: [{ role: "system", content: CANDIDATE_EN_SYSTEM }, { role: "user", content: JSON.stringify(items) }] };
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`模型调用失败：${res.status}`);
  const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const raw = parseCandidateEnReply(String(j.choices?.[0]?.message?.content ?? ""));
  const out = Object.fromEntries(items.map((x) => [x.slug, cleanEn(raw[x.slug])]).filter(([, v]) => !!v));
  writeFileSync(PICK_EN_FILE, JSON.stringify({ model, items: out }, null, 1) + "\n");
  console.log(`${Object.keys(out).length}/${items.length} 个场景 → ${PICK_EN_FILE}`);
}
