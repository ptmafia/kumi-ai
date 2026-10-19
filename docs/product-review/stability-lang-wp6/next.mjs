// 下一步按钮（{{next:…}}）的使用情况：每侧最终回答里声明了几次按钮、正文最后一句是不是在问用户（以 ？ / ? 结尾，没有调 ask_user）。
// 「正文问下一步」按句末问号认，只作对照两侧的度量（产品里不按措辞判断）。
// 用法：node --import tsx docs/product-review/stability-lang-wp6/next.mjs <name>=<runs.jsonl>:<kumi.sqlite> …
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { nextLabels } from "../../../shared/next-steps.ts";
import { humanText } from "../../../shared/human-text.ts";

console.log("| 侧 | 回答 | 带下一步按钮的回答 | 按钮数 | 正文以问句结尾（没调 ask_user） |\n|---|---|---|---|---|");
for (const arg of process.argv.slice(2)) {
  const [name, rest] = arg.split("=");
  const [file, dbFile] = rest.split(":");
  const db = new DatabaseSync(dbFile, { readOnly: true });
  let answers = 0, withNext = 0, buttons = 0, asks = 0;
  for (const line of readFileSync(file, "utf8").trim().split("\n")) {
    const r = JSON.parse(line);
    const texts = [];
    let asked = false;
    for (const id of r.runIds ?? []) for (const e of db.prepare("SELECT data FROM events WHERE runId = ? AND type = 'message_saved'").all(id)) {
      const d = JSON.parse(e.data);
      if (d.role !== "assistant") continue;
      for (const b of d.data?.content ?? []) {
        if (b?.type === "text" && b.text.trim()) texts.push(b.text);
        if (b?.type === "toolCall" && b.name === "ask_user") asked = true;
      }
    }
    const last = texts.at(-1);
    if (!last) continue;
    answers++;
    const n = nextLabels(last).length;
    if (n) withNext++;
    buttons += n;
    if (!asked && /[?？]\s*$/.test(humanText(last))) asks++;
  }
  console.log(`| ${name} | ${answers} | ${withNext} | ${buttons} | ${asks} |`);
}
