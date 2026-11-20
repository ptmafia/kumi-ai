// node --import tsx inspect.mjs <sessionId> [all] ：列出工具调用（错误的打印结果）
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync((process.env.STAB_ROOT || "/tmp/stab") + "/data/kumi.sqlite", { readOnly: true });
const sid = process.argv[2];
const all = process.argv[3] === "all";
const { payloadText } = await import("./lib.mjs");
const rows = db.prepare("SELECT workspaceId, type, data FROM events WHERE runId IN (SELECT id FROM runs WHERE sessionId = ?) AND type IN ('tool_started','tool_finished','input_required','approval_required') ORDER BY id").all(sid);
for (const r of rows) {
  // 超过 64 KB 转存进对象存储的事件取回原文
  const d = JSON.parse(payloadText(r.workspaceId, r.data));
  if (r.type === "tool_started") { if (all) console.log("▶", d.name, JSON.stringify(d.args ?? {}).slice(0, 300)); continue; }
  if (r.type === "tool_finished") { if (d.isError || all) console.log(d.isError ? "✗" : "✓", d.name, JSON.stringify(d.result?.content ?? d.result ?? "").slice(0, all ? 300 : 900)); continue; }
  console.log("?", r.type, JSON.stringify(d).slice(0, 500));
}
