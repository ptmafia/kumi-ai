// 资产库 + 附件里需要真实模型的环节（工作空间默认连接 = deepseek flash）：每条 3 次。
//   1) 会话附件 CSV：Kumi 用 read_attachment 读出行数与合计；之后把这条回答「存到资产库」
//   2) 会话附件 XLSX：同上（行数与合计）
//   3) @ 一个页面资产问其内容（暗号与预算）
//   4) @ 一个 CSV 文件资产问行数
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { makeCopy, Server, roles, runCase, dbAll, log, sleep, WS } from "./plib.mjs";
import { FILE, makeCsv, makeXlsx, mkPage, mkFileAsset, closeFixtures, mimeOf } from "./assets-lib.mjs";

const ONLY = process.argv[2] || "";
const dir = makeCopy("assets-m");
const DATA = join(dir, "data");
const DB = join(DATA, "kumi.sqlite");
const srv = new Server(dir);
log("起服务", await srv.start(), srv.base, "pid", srv.pid);
const R = await roles(srv.base);
const o = R.owner;
const enc = encodeURIComponent;
const runIds = [];

async function turn(sid, body) {
  const r = await o.api(`/sessions/${sid}/runs`, "POST", body);
  if (r.status >= 300) throw new Error(`发消息失败 ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  const runId = r.body.runId ?? r.body.id;
  runIds.push(runId);
  const t0 = Date.now();
  let st;
  while (Date.now() - t0 < 6 * 60_000) {
    await sleep(2000);
    st = (await o.api(`/runs/${runId}`)).body;
    if (st && !["running", "queued", "awaiting_approval", "pending"].includes(st.status)) break;
  }
  const d = (await o.ok(`/sessions/${sid}`));
  const msgs = d.messages.filter((m) => m.runId === runId);
  const answer = msgs.filter((m) => m.role === "assistant").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
  const blob = JSON.stringify(msgs);
  const tools = [...new Set([...blob.matchAll(/"(?:toolName|name)":"([a-z_]+)"/g)].map((m) => m[1]))];
  return { runId, status: st?.status, ms: Date.now() - t0, answer, tools, msgs, lastAssistant: [...msgs].reverse().find((m) => m.role === "assistant") };
}
const nums = (t) => [...String(t).replace(/(\d),(\d)/g, "$1$2").matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
const toks = (id) => dbAll(DB, "select inputTokens i, cacheReadTokens c, outputTokens o from runs where id=?", id)[0] ?? {};
const usage = () => runIds.reduce((s, id) => { const t = toks(id); return { input: s.input + (t.i ?? 0), cached: s.cached + (t.c ?? 0), out: s.out + (t.o ?? 0) }; }, { input: 0, cached: 0, out: 0 });
const go = (name) => !ONLY || name.includes(ONLY);

if (go("CSV")) await runCase("附件", "模型：read_attachment 读 CSV 附件回答行数与合计；回答存到资产库", 3, async (i) => {
  const sid = (await o.ok("/sessions", "POST", {})).id;
  const c = makeCsv(10 + i * 3);
  const up = await o.ok(`/sessions/${sid}/uploads?name=${enc(`九月渠道花费-${i}.csv`)}`, "POST", new Uint8Array(c.buf), { headers: { "content-type": "text/csv" } });
  const t = await turn(sid, { input: "附件这张表一共有多少行数据（不含表头）？「金额」列合计是多少？请读附件后回答，给出两个数字。", attachments: [up.id] });
  const idx = JSON.parse(readFileSync(join(DATA, "uploads", WS, sid, "index.json"), "utf8"));
  const claimed = idx.find((u) => u.id === up.id) && !idx.find((u) => u.id === up.id).pending;
  const n = nums(t.answer);
  const okRows = n.includes(c.rows), okSum = n.includes(c.sum);
  // 存到资产库：界面在回答气泡上调用 POST /assets/messages {sessionId, entryId}
  let saved = "未存";
  if (t.lastAssistant) {
    const s = await o.api("/assets/messages", "POST", { sessionId: sid, entryId: t.lastAssistant.id });
    const content = s.status === 201 ? (await o.ok(`/assets/${s.body.id}`)).data.content : "";
    saved = `${s.status} 含合计=${nums(content).includes(c.sum)} 含工具名=${/read_attachment|\[step:/.test(content)}`;
  }
  const tk = toks(t.runId);
  return { ok: t.status === "completed" && t.tools.includes("read_attachment") && okRows && okSum && claimed && /201 含合计=true 含工具名=false/.test(saved), detail: `运行=${t.status} ${t.ms}ms 工具=${t.tools.join(",")} 期望 行=${c.rows} 合计=${c.sum} 行对=${okRows} 合计对=${okSum} 附件已认领=${claimed} 存资产=${saved} 回答「${t.answer.replace(/\s+/g, " ").slice(0, 200)}」 tokens in=${tk.i} cache=${tk.c}`, ids: [sid, t.runId] };
}, FILE);

if (go("XLSX")) await runCase("附件", "模型：read_attachment 读 XLSX 附件回答行数与合计", 3, async (i) => {
  const sid = (await o.ok("/sessions", "POST", {})).id;
  const x = makeXlsx();
  const up = await o.ok(`/sessions/${sid}/uploads?name=${enc(`商品销量-${i}.xlsx`)}`, "POST", new Uint8Array(x.buf), { headers: { "content-type": mimeOf("a.xlsx") } });
  const t = await turn(sid, { input: "这个 Excel 附件有几行商品数据？「销量」列合计是多少？读附件后回答两个数字。", attachments: [up.id] });
  const n = nums(t.answer);
  const tk = toks(t.runId);
  return { ok: t.status === "completed" && t.tools.includes("read_attachment") && n.includes(x.rows) && n.includes(x.sum), detail: `运行=${t.status} ${t.ms}ms 工具=${t.tools.join(",")} 期望 行=${x.rows} 合计=${x.sum} 回答「${t.answer.replace(/\s+/g, " ").slice(0, 200)}」 tokens in=${tk.i} cache=${tk.c}`, ids: [sid, t.runId] };
}, FILE);

if (go("页面")) await runCase("附件", "模型：@ 页面资产问其内容（暗号、预算），会话引用范围记下", 3, async (i) => {
  const code = `青柠-${4700 + i * 13}`, budget = 38600 + i * 100;
  const p = await mkPage(o, `秋季活动口令卡-${i}`, `<h1>秋季活动口令卡</h1><p>本季度活动暗号是 ${code}，单场预算上限 ${budget} 元，负责人周岚。</p>`);
  const sid = (await o.ok("/sessions", "POST", {})).id;
  const t = await turn(sid, { input: `@秋季活动口令卡-${i} 里写的活动暗号是什么？单场预算上限是多少元？`, references: [p.id] });
  const refs = await o.ok(`/sessions/${sid}/references`);
  const inScope = JSON.stringify(refs).includes(p.id);
  const tk = toks(t.runId);
  return { ok: t.status === "completed" && t.answer.includes(code) && nums(t.answer).includes(budget) && inScope, detail: `运行=${t.status} 工具=${t.tools.join(",")} 暗号对=${t.answer.includes(code)} 预算对=${nums(t.answer).includes(budget)} 引用范围=${inScope} 回答「${t.answer.replace(/\s+/g, " ").slice(0, 160)}」 tokens in=${tk.i} cache=${tk.c}`, ids: [sid, t.runId, p.id] };
}, FILE);

if (go("文件资产")) await runCase("附件", "模型：@ CSV 文件资产问行数与合计", 3, async (i) => {
  const c = makeCsv(8 + i * 2);
  const a = await mkFileAsset(o, DATA, { fileName: `门店流水-${i}.csv`, buf: c.buf });
  const sid = (await o.ok("/sessions", "POST", {})).id;
  const t = await turn(sid, { input: `@门店流水-${i}.csv 这份表有多少行数据（不含表头）？「金额」合计多少？`, references: [a.id] });
  const n = nums(t.answer);
  const tk = toks(t.runId);
  return { ok: t.status === "completed" && n.includes(c.rows) && n.includes(c.sum), detail: `运行=${t.status} 工具=${t.tools.join(",")} 期望 行=${c.rows} 合计=${c.sum} 回答「${t.answer.replace(/\s+/g, " ").slice(0, 160)}」 tokens in=${tk.i} cache=${tk.c}`, ids: [sid, t.runId, a.id] };
}, FILE);

const u = usage();
log("模型用量", JSON.stringify(u), "未命中缓存输入≈", u.input - u.cached, "runs", runIds.join(","));
closeFixtures();
await srv.stop();
