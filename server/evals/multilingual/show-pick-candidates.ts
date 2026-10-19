// 打印评估目录的候选写法（意图判断看到的那几行；--cand orig 时照用原文）：npx tsx server/evals/multilingual/show-pick-candidates.ts
import { candidateLine } from "../../engine/decide/kinds/ontology-pick.ts";
import { pickCandidatesFor } from "./run-decide.ts";

for (const c of pickCandidatesFor(!process.argv.includes("--cand") || process.argv[process.argv.indexOf("--cand") + 1] !== "orig")) console.log(`${c.slug}: ${candidateLine(c)}`);
