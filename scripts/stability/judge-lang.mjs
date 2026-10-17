// 多语言用例（ML-*）的「回答用对了语言吗」：确定性判分只判到文字系统（shared/eval-gate.ts detectScript），
// 同为拉丁字母的语言之间（en / es / de / fr / pt-BR / vi / id）交给离线模型评委；单个评委跨语言不稳（κ 约 0.3），所以几个评委集成、取多数。
// 评委可插拔：export 写出评委任务（每条：用户语言、用户原话、回答 / 提问卡文字），评委各自产出 [{ id, lang }] 后 merge 取多数。
// 用法（cwd = worktree）：
//   node scripts/stability/judge-lang.mjs export <runs.jsonl> <out.json> [--tag base-f4ef952c]
//   node scripts/stability/judge-lang.mjs merge <runs.jsonl> <judged.jsonl> <judgeA.json> <judgeB.json> [<judgeC.json> …]
// merge 给每条运行加 extra.langJudge = { want, votes: [...], majority, ok }；ok = 多数评委认定的语言 = 用户的主干语言（混写看主干）。
import { readFileSync, writeFileSync } from "node:fs";

const [cmd, runsPath, outPath, ...rest] = process.argv.slice(2);
const flag = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const BASE = { zh: "zh", en: "en", ja: "ja", ko: "ko", es: "es", de: "de", fr: "fr", "pt-BR": "pt-BR", th: "th", vi: "vi", id: "id", "zh-en": "zh", "ja-en": "ja", "ko-en": "ko", "es-en": "es" };
const runs = readFileSync(runsPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.extra?.lang && (!flag("--tag") || r.tag === flag("--tag")));
const idOf = (r) => `${r.caseId}#${r.repeat}@${r.tag}`;

if (cmd === "export") {
  const items = runs.filter((r) => (r.reply ?? "").trim()).map((r) => ({ id: idOf(r), userLanguage: BASE[r.extra.lang], user: r.extra.input, reply: String(r.reply).slice(0, 700) }));
  writeFileSync(outPath, JSON.stringify({ instruction: "For each item, name the main language of `reply` (ISO code: zh en ja ko es de fr pt-BR th vi id; 'mixed' only if no language dominates). Brand names, metric acronyms and quoted data names (e.g. Chinese campaign names) do not count. Output [{\"id\", \"lang\"}].", items }, null, 1));
  console.log(`导出 ${items.length} 条`);
} else if (cmd === "merge") {
  const judges = rest.map((p) => new Map(JSON.parse(readFileSync(p, "utf8")).map((x) => [x.id, x.lang])));
  const out = [];
  let n = 0, ok = 0;
  for (const r of readFileSync(runsPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))) {
    if (r.extra?.lang && (r.reply ?? "").trim()) {
      const votes = judges.map((j) => j.get(idOf(r)) ?? null);
      const count = {};
      for (const v of votes) if (v) count[v] = (count[v] ?? 0) + 1;
      const [majority, c] = Object.entries(count).sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
      const want = BASE[r.extra.lang];
      r.extra.langJudge = { want, votes, majority: c > votes.length / 2 ? majority : null, ok: c > votes.length / 2 ? majority === want : null };
      n++;
      if (r.extra.langJudge.ok) ok++;
    }
    out.push(r);
  }
  writeFileSync(outPath, out.map((r) => JSON.stringify(r)).join("\n") + "\n");
  console.log(`评委合并 ${n} 条，回答语言对 ${ok}`);
} else console.log("用法：judge-lang.mjs export <runs> <out> [--tag t] | merge <runs> <judged> <judge…>");
