// E-decide-pick 用的候选英文写法：评估目录（catalog.ts 的 12 个场景）按线上同一个提示词与请求体（server/ontology/name-labels.ts 的 SYSTEM：
// 本体发布后把名字译成产品支持的语言、场景说明译成英文一句），生成每个场景那一版的多语言叫法（OntologyLabels），
// 存进 results/pick-labels.json（提交进仓库，评估可复现，不在 CI 里重新生成）。候选的英文写法再由 server/ontology/candidate-en.ts 从叫法里取，与线上同一读法。
// 条目同线上 labelSources 的形状：scenario（场景名）、describe:scenario（说明，只要英文）、trigger:<触发词>、其余叫法各一条（线上是 metric: / type:，
// 一条里是标题与同义词；评估目录没有分开，按一词一条）；分群的叫法线上不生成，这里也不生成（照用原文）。
// 用法：DATA_DIR=<3008 库只读副本> npx tsx server/evals/multilingual/with-backup-key.ts server/evals/multilingual/gen-pick-en.ts [--model ~deepseek/deepseek-flash-latest]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DESCRIBE_MAX, SYSTEM } from "../../ontology/name-labels.ts";
import { cleanLabels, parseModelJson, DESCRIBE_REF, LABEL_LANGS, sourceKey, type OntologyLabels } from "../../../shared/ontology/name-labels.ts";
import { SCENARIOS } from "./catalog.ts";
import { DIR } from "./schema.ts";

export const PICK_LABELS_FILE = join(DIR, "results", "pick-labels.json");

type Item = { ref: string; text: string[]; enOnly?: boolean };
export function labelItemsOf(s: (typeof SCENARIOS)[number]): Item[] {
  const words = [...new Set(s.words)].filter((w) => !s.triggers.includes(w));
  return [{ ref: "scenario", text: [s.title] }, ...s.triggers.map((t) => ({ ref: `trigger:${t}`, text: [t] })), ...words.map((w) => ({ ref: `term:${w}`, text: [w] })), { ref: DESCRIBE_REF, text: [s.description], enOnly: true }];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("要在环境变量 OPENROUTER_API_KEY 里放评估用的 OpenRouter Key（用 with-backup-key.ts 跑）");
  const i = process.argv.indexOf("--model");
  const model = i >= 0 ? process.argv[i + 1] : "~deepseek/deepseek-flash-latest";
  const ask = async (items: Item[]): Promise<Record<string, unknown>> => {
    const payload = { languages: LABEL_LANGS, items: Object.fromEntries(items.map((x) => [x.ref, x.text])) };
    const body = { model, temperature: 0, max_tokens: 8000, reasoning: { enabled: false }, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: JSON.stringify(payload) }] };
    for (let attempt = 0; ; attempt++) {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = res.ok ? ((await res.json()) as { choices?: { finish_reason?: string; message?: { content?: string } }[] }) : null;
      const text = String(j?.choices?.[0]?.message?.content ?? "");
      try {
        return parseModelJson(text);
      } catch {
        console.error(`第 ${attempt + 1} 次没解析出来：${res.status} ${j?.choices?.[0]?.finish_reason ?? ""} ${text.length} 字`);
        if (attempt >= 4) throw new Error(`模型没给出能解析的叫法（${res.status}）`);
        await new Promise((r) => setTimeout(r, res.ok ? 2000 : 60_000));
      }
    }
  };
  const out: Record<string, OntologyLabels> = {};
  for (const s of SCENARIOS) {
    const items = labelItemsOf(s);
    const raw: Record<string, unknown> = {};
    // 同线上：一次最多 25 条
    for (let k = 0; k < items.length; k += 25) Object.assign(raw, await ask(items.slice(k, k + 25)));
    const full = cleanLabels(raw, new Set(items.filter((x) => !x.enOnly).map((x) => x.ref)), LABEL_LANGS);
    const en = cleanLabels(raw, new Set(items.filter((x) => x.enOnly).map((x) => x.ref)), ["en"], { max: DESCRIBE_MAX });
    out[s.slug] = { langs: [...LABEL_LANGS], at: Date.now(), items: { ...full, ...en }, src: Object.fromEntries(items.map((x) => [x.ref, sourceKey(x)])) };
  }
  writeFileSync(PICK_LABELS_FILE, JSON.stringify({ model, items: out }, null, 1) + "\n");
  console.log(`${Object.keys(out).length}/${SCENARIOS.length} 个场景 → ${PICK_LABELS_FILE}`);
}
