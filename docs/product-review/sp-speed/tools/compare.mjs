// 流 sp 真实模型对照：3008 原话「Regina Pro 短靴现在库存怎么样？」与实测原话「新客复购率怎么样？」。基线 main / 修后各跑一遍。
// 不碰 3008、不读 .env：3008 库只读副本 + 门槛种子 + 本目录 fake-sp.mjs。模型：sonnet-5-5（sub2api）、gemini-2.5-flash（tokenops）。
import { readFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
const W = process.env.STAB_W;
const { Server, Client, log, seedInfo, turn, ROOT, DB, WS } = await import(W + "/scripts/stability/lib.mjs");
const OUT = process.env.OUT, SIDE = process.env.SIDE;
const RUNS = Number(process.env.RUNS ?? 2);
const MODELS = (process.env.MODELS ?? "gemini,sonnet").split(",");
const CASES = (process.env.CASES ?? "regina,repeat").split(",");
const PROVIDERS = { sonnet: "provider_783d893213474f6d8cafea9441ce6e51", gemini: "provider_30e99b44c9e840f8944cdc251bce16e9" };
const QUESTIONS = { regina: "Regina Pro 短靴现在库存怎么样？", repeat: "新客复购率怎么样？" };
function setModel(m) {
  const db = new DatabaseSync(DB);
  try {
    const s = JSON.parse(db.prepare("SELECT settings FROM workspaces WHERE id = ?").get(WS).settings);
    s.assistant.providerId = PROVIDERS[m];
    delete s.assistant.model;
    db.prepare("UPDATE workspaces SET settings = ? WHERE id = ?").run(JSON.stringify(s), WS);
  } finally { db.close(); }
}
const seed = seedInfo();
const pw = readFileSync(join(ROOT, ".onetime-pw"), "utf8").trim();
const textOf = (m) => (Array.isArray(m?.data?.content) ? m.data.content.filter((b) => b.type === "text").map((b) => b.text).join("") : typeof m?.data?.content === "string" ? m.data.content : "");
for (const model of MODELS) {
  setModel(model);
  const srv = new Server();
  log(SIDE, model, "服务", await srv.start(), "ms", srv.base);
  const owner = new Client(srv.base, "zh");
  await owner.login(seed.users.owner.email, pw, seed.workspaceId);
  for (let r = 1; r <= RUNS; r++)
    for (const k of CASES)
      for (let attempt = 1; attempt <= 15; attempt++) {
        const s = await owner.api("/sessions", "POST", {});
        const t0 = Date.now();
        let st = null, err = null;
        try { st = await turn(owner, s.id, QUESTIONS[k], { onAsk: "stop", onApproval: "stop", timeoutMs: 12 * 60_000 }); } catch (e) { err = String(e?.message ?? e); }
        const ms = Date.now() - t0;
        const d = await owner.api(`/sessions/${s.id}`);
        const msgs = (d.messages ?? []).filter((m) => m.runId === st?.runId);
        const calls = [];
        for (const m of msgs) for (const b of Array.isArray(m?.data?.content) ? m.data.content : []) if (b?.type === "toolCall") calls.push({ name: b.name, args: b.arguments });
        const results = msgs.filter((m) => m.role === "toolResult").map((m) => ({ name: m.data.toolName, isError: !!m.data.isError, text: (Array.isArray(m.data.content) ? m.data.content.map((c) => c.text ?? "").join("") : "").slice(0, 1500) }));
        const reply = msgs.filter((m) => m.role === "assistant").map(textOf).join("\n").trim();
        const runErr = st?.runId ? String((await owner.api(`/runs/${st.runId}`, "GET", undefined, { raw: true })).body?.error ?? "") : "";
        if (/concurrency_limit|rate_limit|overloaded|529|503|unavailable|超过 120000ms/i.test(runErr)) { log(SIDE, model, r, k, "网关限流，1 分钟后重来", attempt); await new Promise((res) => setTimeout(res, 60_000)); continue; }
        const resolve = results.filter((x) => x.name === "resolve_entity").map((x) => (/"coverage": "(\w+)"/.exec(x.text)?.[1] ?? "?"));
        const metric = results.filter((x) => x.name === "compute_metric").map((x) => ({ truncated: /"truncated": true/.test(x.text), total: /"total": \{\s*"value": ([\d.null]+)/.exec(x.text)?.[1] ?? null, err: x.isError ? x.text.slice(0, 160) : undefined }));
        const rec = { side: SIDE, model, run: r, case: k, attempt, ms, status: st?.status ?? null, err, tools: calls.map((c) => c.name), resolve, metric, asks: (st?.asks ?? []).map((a) => ({ title: a.title, options: JSON.stringify(a.data).match(/Regina[^"]{0,60}|boots-reginapro-\w+/g)?.slice(0, 6) })), reply: reply.slice(0, 2000) };
        appendFileSync(OUT, JSON.stringify(rec) + "\n");
        log(SIDE, model, r, k, `${rec.status}/${Math.round(ms / 1000)}s resolve[${resolve.join("|")}] metric[${metric.map((m) => (m.err ? "ERR" : `${m.total}${m.truncated ? "(截断)" : ""}`)).join("|")}] asks=${rec.asks.length}`);
        break;
      }
  await srv.stop();
}
process.exit(0);
