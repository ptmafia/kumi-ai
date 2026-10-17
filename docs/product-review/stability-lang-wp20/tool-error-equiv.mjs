// WP20 稳定性对照（确定性部分）：工具失败人话（shared/tool-error.ts）main 6d72a9a7 与分支逐条比。
// 语料 = 3008 只读副本 events 里所有出错的 tool_finished（真实工具错误原文），每条按「内容块文字」与「内容块 JSON」两种写法各比一次。
// 比：toolFailure 种类、toolFailureView 的人话（zh / en / ja）、connectionFailureView（MCP 连接失败给人 / 给模型的一句）、firstSentence。
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const W = process.argv[2];
const OUT = process.argv[3];
const now = await import(join(W, "shared/tool-error.ts"));
const base = await import("/tmp/wp20-stab/tool-error.base.ts");
const { translate } = await import(join(W, "shared/i18n/index.ts"));

const view = (m, raw, loc) => {
  const v = m.toolFailureView(m.toolFailure(raw));
  const p = { ...(v.params ?? {}) };
  if (p.reason && typeof p.reason === "string") p.reason = translate(loc, p.reason);
  return translate(loc, v.key, p);
};
const conn = (m, raw) => { const v = m.connectionFailureView(raw); return translate("zh", v.key, v.params); };

const db = new DatabaseSync("/tmp/wp20-stab/kumi.sqlite", { readOnly: true });
const rows = [];
let n = 0;
const diffs = [];
for (const r of db.prepare("select id, data from events where type='tool_finished' and data like '%isError\":true%'").iterate()) {
  const d = JSON.parse(r.data);
  const content = d.result?.content ?? [];
  const text = content.filter((c) => c?.type === "text").map((c) => c.text).join("\n");
  for (const raw of [text, JSON.stringify(content)]) {
    n++;
    const a = { kind: base.toolFailure(raw).kind, zh: view(base, raw, "zh"), en: view(base, raw, "en"), ja: view(base, raw, "ja"), conn: conn(base, raw), first: base.firstSentence(raw) };
    const b = { kind: now.toolFailure(raw).kind, zh: view(now, raw, "zh"), en: view(now, raw, "en"), ja: view(now, raw, "ja"), conn: conn(now, raw), first: now.firstSentence(raw) };
    const row = { event: r.id, tool: d.name, raw: raw.slice(0, 300), base: a, branch: b, same: JSON.stringify(a) === JSON.stringify(b) };
    rows.push(row);
    if (!row.same) diffs.push(row);
  }
}
// MCP 报错归类（server/ontology/mcp-source.ts errorStatus）：同一批原文按 isError 的 MCP 结果比状态码
const { toCallResult } = await import(join(W, "server/ontology/mcp-source.ts"));
const { readFileSync } = await import("node:fs");
const mcpBase = readFileSync("/tmp/wp20-stab/mcp-source.base.ts.txt", "utf8");
const esBody = /function errorStatus\(text: string\): number \{([\s\S]*?)\n\}/.exec(mcpBase)[1];
const baseErrorStatus = new Function("text", esBody);
let mcpN = 0;
const mcpDiffs = [];
for (const r of db.prepare("select id, data from events where type='tool_finished' and data like '%isError\":true%'").iterate()) {
  const d = JSON.parse(r.data);
  const content = d.result?.content ?? [];
  const text = content.filter((c) => c?.type === "text").map((c) => c.text).join("\n");
  mcpN++;
  const a = baseErrorStatus(text);
  const b = toCallResult({ isError: true, content }, 1e7).status;
  if (a !== b) mcpDiffs.push({ tool: d.name, text: text.slice(0, 200), base: a, branch: b });
}
rows.push({ mcpErrorStatus: { compared: mcpN, different: mcpDiffs.length, diffs: mcpDiffs.slice(0, 50) } });
writeFileSync(OUT, rows.map((x) => JSON.stringify(x)).join("\n") + "\n");
console.log(JSON.stringify({ mcpErrorStatus: { compared: mcpN, different: mcpDiffs.length, examples: mcpDiffs.slice(0, 8) } }, null, 1));
const byField = {};
for (const x of diffs) for (const k of Object.keys(x.base)) if (x.base[k] !== x.branch[k]) byField[k] = (byField[k] ?? 0) + 1;
console.log(JSON.stringify({ compared: n, identical: n - diffs.length, different: diffs.length, byField, examples: diffs.slice(0, 12).map((x) => ({ tool: x.tool, raw: x.raw.slice(0, 160), base: x.base, branch: x.branch })) }, null, 1));
