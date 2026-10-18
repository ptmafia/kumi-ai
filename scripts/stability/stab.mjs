// 用法（cwd = worktree；环境搭建见 setup.mjs）：node --import tsx scripts/stability/stab.mjs --model ds|sonnet --repeats N [--cases id,id] [--caps 1,8] [--concurrency 3] [--max-input N]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Server, setModel, Client, log, appendRun, trash, fakeCtl, seedInfo, dbAll, sleep, clearMemory, W, ROOT } from "./lib.mjs";
import { CASES } from "./cases.mjs";

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const model = arg("--model", "ds");
const repeats = Number(arg("--repeats", model === "ds" ? 5 : 3));
const only = arg("--cases")?.split(",");
const caps = arg("--caps")?.split(",").map(Number);
const conc = Number(arg("--concurrency", 3));
const maxInput = Number(arg("--max-input", 1e12));
const tag = arg("--tag", "");

// only：触发场景的用例（要先打开假平台的场景），只在 --cases 点名时跑
const cases = CASES.filter((k) => (!only || only.includes(k.id)) && (!caps || caps.includes(k.cap)) && (!k.only || only?.includes(k.id)));
log(`模型 ${model}，${cases.length} 个用例 × ${repeats} 次`);

const srv = new Server();
setModel(model);
log(`服务起来了（${await srv.start()}ms）：${srv.base}`);
const seed = seedInfo();
const { restoreMemories } = await import(W + "/scripts/gate/real.mjs");
const pw = readFileSync(join(ROOT, ".onetime-pw"), "utf8").trim();
const creds = { owner: { email: seed.users.owner.email, password: pw }, editor: seed.users.editor, member: seed.users.member, viewer: seed.users.viewer };
class TzClient extends Client {
  headers() { return { ...super.headers(), "x-time-zone": "Asia/Shanghai" }; }
}
const clients = new Map();
const created = new Map(); // caseId → [{c, id}]
const ctx = {
  srv,
  get fakeInfo() { return ctx._fake; },
  async client(role, locale) {
    const k = `${role}:${locale}`;
    if (!clients.has(k)) {
      const c = new TzClient(srv.base, locale);
      await c.login(creds[role].email, creds[role].password, seed.workspaceId);
      clients.set(k, c);
    }
    const c = clients.get(k);
    c.base = srv.base;
    return c;
  },
  created(caseId, c, id) { if (!created.has(caseId)) created.set(caseId, []); created.get(caseId).push({ c, id }); },
};
const since = Date.now();
const usage = () => dbAll("SELECT coalesce(sum(inputTokens),0) i, coalesce(sum(cacheReadTokens),0) cr, coalesce(sum(outputTokens),0) o, count(*) n FROM usage_events WHERE at >= ?", since)[0];

function showCards(messages) {
  if (!Array.isArray(messages)) return [];
  const out = [];
  const byId = new Map();
  for (const m of messages) {
    const blocks = Array.isArray(m?.data?.content) ? m.data.content : [];
    if (m.role === "assistant") for (const b of blocks) if (b?.type === "toolCall" && b.name === "show_card") { const c = { id: b.id, args: JSON.stringify(b.arguments ?? {}) }; byId.set(b.id, c); out.push(c); }
    if (m.role === "toolResult" && m.data?.toolName === "show_card") {
      const c = byId.get(m.data.toolCallId);
      if (c) { c.isError = !!m.data.isError; c.result = blocks.filter((b) => b?.type === "text").map((b) => b.text).join("\n").slice(0, 600); c.status = m.data.details?.verification?.status ?? null; }
    }
  }
  return out;
}

async function attempt(k, r) {
  // 同一用例前几次建的会话移到回收站（门槛 runner 的做法）
  const prev = created.get(k.id) ?? [];
  created.set(k.id, []);
  for (const p of prev) await trash(p.c, [p.id]);
  // 编辑者 / 成员的个人记忆每次清空：上一次在口径卡上选的会被记成偏好，影响下一次（门槛 runner 同样做法）
  if (k.clearMem !== false && (k.user ?? "editor") !== "owner") await clearMemory(await ctx.client(k.user ?? "editor", "zh")).catch(() => {});
  if (k.user === "owner" || [2, 3, 5, 7].includes(k.cap)) { const note = await restoreMemories(await ctx.client("owner", "zh"), seed.memories.ownerContents).catch((e) => String(e)); if (note) log("所有者记忆：" + note); }
  ctx._fake = await fakeCtl("info");
  if (ctx._fake.today !== new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date())) ctx._fake = await fakeCtl("refresh").then(() => fakeCtl("info"));
  const t0 = Date.now();
  let res;
  try {
    res = await k.run(ctx);
  } catch (e) {
    res = { problems: [{ type: "跑题出错", msg: String(e?.stack ?? e).slice(0, 400) }], st: {} };
  }
  const p = res.problems ?? [];
  const tokens = res.col?.tokens ?? {};
  const rec = {
    at: new Date().toISOString(), tag, cap: k.cap, caseId: k.id, model, repeat: r, pass: !p.length,
    failTypes: [...new Set(p.map((x) => x.type))], reason: p.map((x) => `${x.type}：${x.msg}`).join("；").slice(0, 1200),
    firstTextMs: res.st?.firstTextMs ?? null, firstCardMs: res.st?.firstCardMs ?? null, firstCardVisibleMs: res.st?.firstCardVisibleMs ?? null,
    // 每次 show_card：参数原文（离线数卡片参数 token）、是否被退回、结果开头一段（退回种类）——feat/card-speed
    cards: showCards(res.col?.messages), totalMs: res.st?.totalMs ?? Date.now() - t0, wallMs: Date.now() - t0,
    tokens: { input: (tokens.input ?? 0) + (res.tokensExtra?.input ?? 0), cacheRead: (tokens.cacheRead ?? 0) + (res.tokensExtra?.cacheRead ?? 0), output: (tokens.output ?? 0) + (res.tokensExtra?.output ?? 0) },
    sessionId: res.sessionId ?? null, runIds: res.runIds ?? [], asks: (res.st?.asks ?? []).map((a) => a.n),
    tools: res.col?.trace?.tools?.map((x) => x.name + (x.isError ? "!" : "")).slice(0, 40) ?? [],
    reply: String(res.col?.trace?.answer || res.col?.trace?.reply || "").slice(0, 700), extra: res.extra ?? null,
  };
  // 运行保护补的轮（强制重写、提醒调用工具 / 提问、重发调用）：按 run_notice 事件数，与版本无关（WP15 起对照都看这一列）
  try {
    const ids = rec.runIds.length ? rec.runIds : rec.sessionId ? dbAll("SELECT id FROM runs WHERE sessionId = ?", rec.sessionId).map((x) => x.id) : [];
    const notes = ids.length ? dbAll(`SELECT data FROM events WHERE type = 'run_notice' AND runId IN (${ids.map(() => "?").join(",")})`, ...ids).map((x) => String(x.data)) : [];
    rec.nudges = { rewrite: notes.filter((d) => d.includes("重写回答")).length, tool: notes.filter((d) => d.includes("已提醒调用工具")).length, ask: notes.filter((d) => d.includes("已提醒提问")).length, resend: notes.filter((d) => d.includes("重发工具调用")).length };
  } catch (e) {
    rec.nudges = null;
  }
  appendRun(rec);
  const u = usage();
  log(`${rec.pass ? "通过" : "失败"} ${k.id}#${r} ${model} ${Math.round(rec.totalMs / 1000)}s 首字 ${rec.firstTextMs ?? "—"} 首卡 ${rec.firstCardMs ?? "—"} in ${rec.tokens.input} | 累计 in ${u.i} cr ${u.cr} out ${u.o}${rec.pass ? "" : " | " + rec.reason.slice(0, 300)}`);
  return u.i;
}

let stopped = false;
for (let r = 1; r <= repeats && !stopped; r++) {
  const par = cases.filter((k) => !k.serial);
  const ser = cases.filter((k) => k.serial);
  let i = 0;
  await Promise.all(Array.from({ length: conc }, async () => {
    while (i < par.length && !stopped) {
      const k = par[i++];
      if ((await attempt(k, r)) > maxInput) stopped = true;
    }
  }));
  for (const k of ser) {
    if (stopped) break;
    if ((await attempt(k, r)) > maxInput) stopped = true;
  }
}
const u = usage();
log(`结束：输入（未命中缓存）${u.i}、缓存读 ${u.cr}、输出 ${u.o}、请求 ${u.n}${stopped ? "（到预算停）" : ""}`);
const bySource = dbAll("SELECT source, coalesce(sum(inputTokens),0) i, count(*) n FROM usage_events WHERE at >= ? GROUP BY source", since);
log("按来源：" + JSON.stringify(bySource));
await srv.stop();
process.exit(0);
