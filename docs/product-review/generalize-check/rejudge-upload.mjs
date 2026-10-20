// 上传人名用例的回答语言离线重判（第 1 轮现场判分时把回答里原样引用的外文名字也算进了文字系统：日文名多的中文回答被判成 kana）。
// 规则与 scripts/stability/cases.mjs 的 H-upload 现在的判法相同：先去掉表里原样的格子（hStripCells），再看文字系统（shared/eval-gate.ts detectScript）。
// 用法（cwd = worktree）：STAB_T0=1 node --import tsx docs/product-review/generalize-check/rejudge-upload.mjs <目录> → 改写目录里的 *-r*.jsonl 为 *-r*.rejudged.jsonl
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const { H_UPLOAD, hStripCells } = await import("../../../scripts/stability/cases.mjs");
const { detectScript } = await import("../../../shared/eval-gate.ts");
const dir = process.argv[2];
const byTag = new Map(H_UPLOAD.map((m) => [m.tag, m]));
const firstLine = (s) => String(s ?? "").replace(/\{\{next:[^}]*\}\}/g, " ").split(/\n/).find((l) => l.trim()) ?? "";
const wrong = (text, csv) => {
  const body = hStripCells(String(text ?? "").replace(/\{\{next:[^}]*\}\}/g, " "), csv).trim();
  const got = detectScript(body);
  const first = detectScript(hStripCells(firstLine(text), csv));
  return (got && got !== "han") || (first && first !== "han") ? `${got}/${first}` : null;
};
for (const f of readdirSync(dir).filter((x) => /-r\d+\.jsonl$/.test(x))) {
  const out = [];
  for (const line of readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(line);
    if (r.caseId.startsWith("H-upload@")) {
      const m = byTag.get(r.extra?.table);
      const types = r.failTypes.filter((t) => t !== "回答语言不对");
      const w1 = wrong(r.extra?.reply1, m.csv);
      const w2 = wrong(r.extra?.reply2, m.csv);
      if (w1 || w2) types.push("回答语言不对");
      r.liveReason = r.reason;
      r.reason = [...types.filter((t) => t !== "回答语言不对"), ...(w1 ? [`回答语言不对：第一轮（去掉表里原样的格子后）${w1}`] : []), ...(w2 ? [`回答语言不对：第二轮（去掉表里原样的格子后）${w2}`] : [])].join("；");
      r.failTypes = types;
      r.pass = !types.length;
      r.rejudged = true;
    }
    out.push(JSON.stringify(r));
  }
  writeFileSync(join(dir, f.replace(/\.jsonl$/, ".rejudged.jsonl")), out.join("\n") + "\n");
}
console.log("done");
