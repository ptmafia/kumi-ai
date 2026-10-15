// 性能与资源（长时间运行）：混合并发压测 + 每 30 秒采样 RSS / 句柄 / 事件循环 / 接口延迟 / 库文件；结束后观察回落；另做 3 轮短压测。
// 用法：node perf.mjs soak   （SOAK_MIN=35 COOL_MIN=3；结束后自动跑 burst；HEAP=1 开头与结尾各拍一次堆快照）
//       node perf.mjs heapdiff a.heapsnapshot b.heapsnapshot
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, mkdirSync } from "node:fs";
import { connect } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { Client, PROOT, Server, WS, dbAll, log, makeCopy, record, roles, seed, sleep } from "./plib.mjs";

const FILE = process.env.PERF_FILE || join(PROOT, "runs-perf.jsonl");
const MOD = "perf";
const mode = process.argv[2] || "soak";
const SOAK_MIN = Number(process.env.SOAK_MIN || 35);
const COOL_MIN = Number(process.env.COOL_MIN || 3);
const BURST_MIN = Number(process.env.BURST_MIN || 3);
const MODEL_EVERY_MIN = Number(process.env.MODEL_EVERY_MIN || 5);
const MODEL_BUDGET = 150_000;
const TOKEN = randomBytes(16).toString("hex");

// ───────── 统计 ─────────
const pct = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
function linfit(xs, ys) {
  const n = xs.length;
  if (n < 2) return { slope: 0, r2: 0 };
  const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
  const slope = sxx ? sxy / sxx : 0;
  return { slope, r2: sxx && syy ? (sxy * sxy) / (sxx * syy) : 0 };
}
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

class Stats {
  constructor() { this.win = new Map(); this.all = new Map(); }
  add(op, ms, ok, status, err) {
    for (const m of [this.win, this.all]) {
      const s = m.get(op) ?? { lat: [], n: 0, err: 0, statuses: {}, samples: [] };
      m.set(op, s);
      s.lat.push(ms); s.n++; s.statuses[status] = (s.statuses[status] ?? 0) + 1;
      if (!ok) { s.err++; if (s.samples.length < 5) s.samples.push(err); }
    }
  }
  flush() {
    const out = {};
    for (const [op, s] of this.win) out[op] = { n: s.n, err: s.err, p50: pct(s.lat, 50), p95: pct(s.lat, 95), p99: pct(s.lat, 99), st: s.statuses, ...(s.err ? { samples: s.samples } : {}) };
    this.win = new Map();
    return out;
  }
}

// ───────── 进程资源 ─────────
function procSample(pid) {
  let rss = 0;
  try { rss = Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)]).toString().trim()) * 1024; } catch {}
  const fds = { total: 0, TCP: 0, REG: 0, PIPE: 0, other: 0, tcpEstab: 0, tcpCloseWait: 0 };
  try {
    const out = execFileSync("lsof", ["-n", "-P", "-p", String(pid)], { maxBuffer: 64 << 20 }).toString().trim().split("\n").slice(1);
    for (const line of out) {
      fds.total++;
      const c = line.split(/\s+/);
      const type = c[4];
      if (/TCP/.test(line) && /IPv[46]/.test(type)) { fds.TCP++; if (/ESTABLISHED/.test(line)) fds.tcpEstab++; if (/CLOSE_WAIT/.test(line)) fds.tcpCloseWait++; }
      else if (type === "REG") fds.REG++;
      else if (type === "PIPE" || /unix/i.test(type)) fds.PIPE++;
      else fds.other++;
    }
  } catch {}
  return { rss, fds };
}
async function metrics(base) {
  try {
    const r = await fetch(base + "/api/metrics", { headers: { authorization: "Bearer " + TOKEN }, signal: AbortSignal.timeout(15000) });
    const t = await r.text();
    const g = (k) => { const m = t.match(new RegExp("^" + k + "(?:\\{[^}]*\\})? ([0-9.e+-]+)$", "m")); return m ? Number(m[1]) : null; };
    const sum = (k) => [...t.matchAll(new RegExp("^" + k + "\\{[^}]*\\} ([0-9.e+-]+)$", "gm"))].reduce((a, m) => a + Number(m[1]), 0);
    const st5 = [...t.matchAll(/^kumi_http_requests_total\{[^}]*status="5xx"[^}]*\} ([0-9.]+)$/gm)].reduce((a, m) => a + Number(m[1]), 0);
    return { loopP99: g("nodejs_eventloop_lag_p99_seconds"), heapUsed: g("nodejs_heap_used_bytes"), rssM: g("process_resident_memory_bytes"), runsInFlight: g("kumi_runs_in_flight"), sse: g("kumi_sse_streams_open"), http: sum("kumi_http_requests_total"), http5xx: st5 };
  } catch (e) { return { error: String(e) }; }
}
const fsize = (f) => { try { return statSync(f).size; } catch { return 0; } };
const du = (d) => { try { return Number(execFileSync("du", ["-sk", d]).toString().split(/\s/)[0]) * 1024; } catch { return 0; } };

// 事件循环探针：每秒打一次最轻的接口，按 30 秒窗口取 P99（/api/metrics 的 P99 是启动以来累计的）
function startProbe(base, sink) {
  let stop = false;
  (async () => {
    while (!stop) {
      const t0 = performance.now();
      try { await fetch(base + "/api/auth/status", { signal: AbortSignal.timeout(10000) }).then((r) => r.arrayBuffer()); sink.push(performance.now() - t0); } catch { sink.push(10000); }
      await sleep(1000);
    }
  })();
  return () => { stop = true; };
}

// ───────── 被测接口 ─────────
async function discover(R, base, copy = "perf") {
  const s = seed();
  const ctx = { R, base, sessions: {}, ontologies: Object.values(s.ontologies).map((o) => o.id), metric: null, metricOnt: "core", runs: [], publicToken: null, assets: Object.values(s.assets) };
  for (const [role, c] of Object.entries(R)) {
    const l = await c.ok("/sessions?limit=50");
    ctx.sessions[role] = (l.items ?? l.sessions ?? l).map((x) => x.id).filter(Boolean);
  }
  const db = join(PROOT, copy, "data", "kumi.sqlite");
  ctx.runs = dbAll(db, "select r.id, count(e.id) c from runs r join sessions s on s.id=r.sessionId join events e on e.runId=r.id where r.workspaceId=? and s.createdBy=? and r.status in ('completed','failed','cancelled') group by r.id order by c desc limit 6", WS, s.users.owner.id).map((r) => r.id);
  // 公共本体里的一个指标
  const core = await R.owner.ok("/ontology/core");
  const findMetrics = (o, depth = 0) => {
    if (!o || typeof o !== "object" || depth > 6) return null;
    if (Array.isArray(o.metrics) && o.metrics.length && o.metrics[0]?.name) return o.metrics;
    for (const v of Object.values(o)) { const r = findMetrics(v, depth + 1); if (r) return r; }
    return null;
  };
  const ms = findMetrics(core) ?? [];
  const names = [...new Set(ms.map((m) => m.name))];
  ctx.metrics = ["spend", "platform_roas", "orders", "collab_spend", "aov"].filter((n) => names.includes(n));
  if (!ctx.metrics.length) ctx.metrics = names.slice(0, 3);
  ctx.metric = ctx.metrics[0] ?? null;
  // 公开链接（工作空间允许才行）
  await R.owner.api("/settings/sharing", "PATCH", { publicLinks: true }).catch(() => {});
  const lk = await R.owner.api(`/assets/${s.assets["品牌语气指南"]}/links`, "POST", { audience: "public" });
  const url = lk.body?.url ?? lk.body?.token ?? "";
  ctx.publicToken = String(url).split("/").filter(Boolean).at(-1) || null;
  ctx.publicLinkStatus = lk.status;
  ctx.publicLinkBody = JSON.stringify(lk.body).slice(0, 300);
  return ctx;
}

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const roleNames = ["owner", "editor", "member", "viewer"];

async function timed(c, path, method = "GET", body, o = {}) {
  const ac = AbortSignal.timeout(o.timeout ?? 30000);
  try { return await c.api(path, method, body, { ...o, signal: ac, keepCookie: true }); } catch (e) { return { status: 0, body: String(e?.name === "TimeoutError" ? "timeout" : e) }; }
}

/** 每个操作：返回 [status, okStatuses]；ok 判定 = status 在期望集合内 */
function ops(ctx, { burst = false } = {}) {
  const { R, base } = ctx;
  const S = (role) => ctx.sessions[role]?.length ? pick(ctx.sessions[role]) : null;
  const list = [
    ["bootstrap", 8, async (c) => [await timed(c, "/bootstrap"), [200]]],
    ["sessions.list", 8, async (c) => [await timed(c, "/sessions?limit=30"), [200]]],
    ["sessions.active", 6, async (c) => [await timed(c, "/sessions/active"), [200]]],
    ["sessions.detail", 6, async (c) => { const id = S(c.role); return id ? [await timed(c, `/sessions/${id}`), [200]] : [{ status: -1 }, [-1]]; }],
    ["sessions.tree", 2, async (c) => { const id = S(c.role); return id ? [await timed(c, `/sessions/${id}/tree`), [200]] : [{ status: -1 }, [-1]]; }],
    ["cmdk.search", 5, async (c) => [await timed(c, `/sessions?${new URLSearchParams({ kind: "conversation", archived: "all", limit: "5", q: pick(["双11", "ROAS", "会员", "投放", "花了多少", "zz"]) })}`), [200]]],
    ["assets.list", 6, async (c) => [await timed(c, "/assets?limit=50"), [200]]],
    ["assets.search", 4, async (c) => [await timed(c, `/assets?q=${encodeURIComponent(pick(["投放", "复盘", "会员", "指南"]))}`), [200]]],
    ["assets.detail", 3, async (c) => [await timed(c, `/resources/${pick(ctx.assets)}`), [200, 403, 404]]],
    ["upload+delete", 4, async (c) => {
      if (c.role === "viewer") return [await timed(c, "/uploads?name=x.txt", "POST", "hello", { rawBody: true, headers: { "content-type": "text/plain" } }), [403]];
      const up = await timed(c, `/uploads?name=perf-${Date.now()}.txt`, "POST", "perf ".repeat(200), { rawBody: true, headers: { "content-type": "text/plain" } });
      if (up.status !== 201) return [up, [201]];
      return [await timed(c, `/uploads/${up.body.id}`, "DELETE"), [200]];
    }],
    ["notifications", 5, async (c) => [await timed(c, "/notifications?limit=30"), [200]]],
    ["notifications.unread", 4, async (c) => [await timed(c, "/notifications/unread-count"), [200]]],
    ["notifications.read", 1, async (c) => [await timed(c, "/notifications/read", "POST", {}), [200]]],
    ["ontology.list", 4, async (c) => [await timed(c, "/ontology"), [200]]],
    ["ontology.detail", 4, async (c) => [await timed(c, `/ontology/${pick(ctx.ontologies)}`), [200, 403, 404]]],
    ["ontology.map", 3, async (c) => { const id = pick(ctx.ontologies); const r = await Promise.all([timed(c, `/ontology/${id}`), timed(c, `/ontology/${id}/usage`), timed(c, `/ontology/${id}/violations`)]); return [r.find((x) => ![200, 403, 404].includes(x.status)) ?? r[0], [200, 403, 404]]; }],
    ["metric.try", burst ? 1 : 2, async (c) => ctx.metric ? [await timed(c, `/ontology/metrics/${encodeURIComponent(pick(ctx.metrics))}/try`, "POST", { period: pick(["last_7_days", "last_30_days", "this_month"]) }, { timeout: 65000 }), [200]] : [{ status: -1 }, [-1]]],
    ["automations", 4, async (c) => [await timed(c, "/automations"), [200]]],
    ["settings", 4, async (c) => { const p = pick(["/settings/assistant", "/settings/sharing", "/me/memory", "/members", "/integrations/connections"]); const r = await timed(c, p); return [r, p === "/settings/sharing" || p === "/members" ? [200, 403] : [200, 403]]; }],
    ["sse.abort", 3, async (c) => sse(c, ctx, "abort")],
    ["public.link", 2, async () => {
      if (!ctx.publicToken) return [{ status: -1 }, [-1]];
      const anon = new Client(base);
      const xff = Math.random() < 0.5 ? { "x-forwarded-for": `10.${Math.random() * 255 | 0}.${Math.random() * 255 | 0}.${Math.random() * 255 | 0}` } : {};
      return [await timed(anon, `/public/links/${ctx.publicToken}`, "GET", undefined, { headers: xff }), [200, 429]];
    }],
    ["err.404", 2, async (c) => [await timed(c, pick(["/nope-" + Date.now(), "/resources/artifact_doesnotexist0000", "/sessions/session_doesnotexist"])), [404]]],
    ["err.401", 2, async () => [await timed(new Client(base), "/bootstrap"), [401]]],
    ["err.400", 2, async (c) => [await timed(c, "/ontology/metrics/x/try", "POST", { period: "never" }), [400]]],
    ["err.413", 1, async (c) => [await timed(c, "/sessions", "POST", { name: "x".repeat(8000) }), c.role === "viewer" ? [403] : [413]]],
  ];
  if (burst) list.push(["sessions.create+delete", 3, async (c) => {
    if (c.role === "viewer") return [{ status: -1 }, [-1]];
    const r = await timed(c, "/sessions", "POST", { name: "perf burst" });
    if (r.status !== 201 && r.status !== 200) return [r, [201]];
    return [await timed(c, `/sessions/${r.body.id}`, "DELETE"), [200]];
  }]);
  const total = list.reduce((a, x) => a + x[1], 0);
  return () => { let x = Math.random() * total; for (const o of list) { x -= o[1]; if (x <= 0) return o; } return list[0]; };
}

/** 运行事件流：abort = 开了 0.1–1 秒就断；noread = 开了不读，拿着 20–60 秒再断 */
async function sse(c, ctx, how) {
  const runId = pick(ctx.runs);
  if (!runId) return [{ status: -1 }, [-1]];
  const owner = ctx.R.owner;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), how === "abort" ? 100 + Math.random() * 900 : 20000 + Math.random() * 40000);
  try {
    const r = await fetch(owner.base + `/api/runs/${runId}/events?after=0`, { headers: owner.headers(), signal: ac.signal });
    const st = r.status;
    if (how === "abort" && Math.random() < 0.5) { try { const rd = r.body.getReader(); await rd.read(); } catch {} }
    if (!ac.signal.aborted) await new Promise((res) => ac.signal.addEventListener("abort", res, { once: true }));
    return [{ status: st }, [200]];
  } catch (e) {
    if (e?.name === "AbortError") return [{ status: 200 }, [200]];
    return [{ status: 0, body: String(e) }, [200]];
  } finally { clearTimeout(t); }
}
/** 半开连接：只发一半请求头，然后什么都不做，10–40 秒后断开（看服务端 headersTimeout / 句柄回收） */
function halfOpen(base) {
  const { port } = new URL(base);
  return new Promise((resolve) => {
    const s = connect(Number(port), "127.0.0.1");
    let closedByServer = false;
    s.on("connect", () => s.write("GET /api/bootstrap HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Slow: 1\r\n"));
    s.on("close", () => { closedByServer = true; });
    s.on("error", () => {});
    s.on("data", () => {});
    setTimeout(() => { s.destroy(); resolve([{ status: closedByServer ? 408 : 200 }, [200, 408]]); }, 10000 + Math.random() * 30000);
  });
}

/** 长连接旁路池：固定 holders 个「开了不读的事件流」与「只发一半请求头的半开连接」，不占压测并发 */
async function holdersLoop(ctx, stats, { holders, until }) {
  const one = async (i) => {
    while (Date.now() < until()) {
      const name = i % 2 ? "sse.noread" : "sse.halfopen";
      const t0 = performance.now();
      const [r, okSt] = i % 2 ? await sse(ctx.R.owner, ctx, "noread") : await halfOpen(ctx.base);
      if (r.status === -1) return;
      const ok = okSt.includes(r.status);
      stats.add(name, Math.round(performance.now() - t0), ok, r.status, ok ? undefined : `${r.status} ${JSON.stringify(r.body ?? "").slice(0, 160)}`);
    }
  };
  await Promise.all(Array.from({ length: holders }, (_, i) => one(i)));
}

async function loadLoop(ctx, stats, { conc, until, burst = false, holders = 4 }) {
  const side = holdersLoop(ctx, stats, { holders, until });
  const next = ops(ctx, { burst });
  let target = typeof conc === "function" ? conc() : conc;
  const workers = new Set();
  const worker = async (id) => {
    while (Date.now() < until() && id < target) {
      const [name, , fn] = next();
      const c = ctx.R[pick(roleNames)];
      const t0 = performance.now();
      let r, okSt;
      try { [r, okSt] = await fn(c); } catch (e) { r = { status: 0, body: String(e) }; okSt = [200]; }
      if (r.status === -1) continue;
      const ok = okSt.includes(r.status);
      stats.add(name, Math.round(performance.now() - t0), ok, r.status, ok ? undefined : `${r.status} ${JSON.stringify(r.body ?? "").slice(0, 160)}`);
    }
  };
  const spawnUpTo = () => { for (let i = 0; i < target; i++) if (![...workers].some((w) => w.id === i)) { const p = worker(i).finally(() => workers.delete(p)); p.id = i; workers.add(p); } };
  spawnUpTo();
  while (Date.now() < until()) {
    await sleep(60000 > until() - Date.now() ? Math.max(500, until() - Date.now()) : 60000);
    if (typeof conc === "function") { target = conc(); spawnUpTo(); }
  }
  await Promise.all([...workers, side]);
}

// ───────── 真实模型：每 5 分钟一条「今天花了多少」 ─────────
function modelUsage(db, since) {
  const r = dbAll(db, "select count(*) n, coalesce(sum(inputTokens),0) inp, coalesce(sum(cacheReadTokens),0) cr, coalesce(sum(outputTokens),0) outp from runs where createdAt >= ?", since)[0];
  return { runs: r.n, input: r.inp, cacheRead: r.cr, output: r.outp, uncached: r.inp };
}
async function modelTurn(ctx, i, db, since) {
  const c = ctx.R.owner;
  const t0 = Date.now();
  const u0 = modelUsage(db, since);
  if (u0.uncached + (ctx.lastTurnCost ?? 0) > MODEL_BUDGET * 0.9) return { ok: true, detail: { skipped: "接近预算", usage: u0 } };
  const s = await c.ok("/sessions", "POST", { name: `perf 花费 ${i}` });
  const r = await c.api(`/sessions/${s.id}/runs`, "POST", { input: pick(["今天花了多少？", "今天花了多少钱", "今天花费多少"]) });
  if (r.status >= 300) return { ok: false, detail: `发消息失败 ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`, ids: { session: s.id } };
  const runId = r.body.runId;
  ctx.runs.push(runId);
  // 跟到结束（SSE），最多 4 分钟
  const ac = AbortSignal.timeout(240000);
  let finished = null, after = 0;
  try {
    while (!finished) {
      const res = await fetch(c.base + `/api/runs/${runId}/events?after=${after}`, { headers: c.headers(), signal: ac });
      const dec = new TextDecoder();
      let buf = "";
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let k;
        while ((k = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, k); buf = buf.slice(k + 2);
          const idm = block.match(/^id: (\d+)/m); if (idm) after = Number(idm[1]);
          const dm = block.match(/^data: (.*)$/m);
          if (!dm) continue;
          const e = JSON.parse(dm[1]);
          if (["run_finished", "run_failed", "run_cancelled"].includes(e.type) || e.type === "input_required" || e.type === "approval_required") finished = e.type;
        }
        if (finished) break;
      }
      if (!finished) await sleep(500);
    }
  } catch (e) { finished = finished ?? "timeout:" + e?.name; }
  if (finished === "input_required" || finished === "approval_required" || String(finished).startsWith("timeout")) await c.api(`/runs/${runId}/cancel`, "POST", {}).catch(() => {});
  const run = (await c.api(`/runs/${runId}`)).body;
  await sleep(2000);
  ctx.lastTurnCost = modelUsage(db, since).uncached - u0.uncached;
  return { ok: run?.status === "completed" || finished === "input_required", detail: { end: finished, status: run?.status, ms: Date.now() - t0, error: run?.error ?? null, usageAfter: modelUsage(db, since) }, ids: { session: s.id, run: runId } };
}

// ───────── 堆快照 ─────────
async function heapSnap(pid, dir, label) {
  const before = new Set(readdirSync(dir));
  process.kill(pid, "SIGUSR2");
  for (let i = 0; i < 240; i++) {
    await sleep(1000);
    const f = readdirSync(dir).find((x) => !before.has(x) && x.endsWith(".heapsnapshot"));
    if (f) {
      let last = -1;
      for (let j = 0; j < 120; j++) { const sz = fsize(join(dir, f)); if (sz === last && sz > 0) break; last = sz; await sleep(1000); }
      log("堆快照", label, f, fsize(join(dir, f)));
      return join(dir, f);
    }
  }
  return null;
}
function heapAgg(file) {
  const snap = JSON.parse(readFileSync(file, "utf8"));
  const m = snap.snapshot.meta, F = m.node_fields.length, nodes = snap.nodes, strings = snap.strings;
  const types = m.node_types[0], ti = m.node_fields.indexOf("type"), ni = m.node_fields.indexOf("name"), si = m.node_fields.indexOf("self_size");
  const agg = new Map();
  for (let i = 0; i < nodes.length; i += F) {
    const type = types[nodes[i + ti]];
    const name = type === "object" || type === "closure" || type === "native" ? strings[nodes[i + ni]] : `(${type})`;
    const a = agg.get(name) ?? { n: 0, size: 0 };
    a.n++; a.size += nodes[i + si];
    agg.set(name, a);
  }
  return agg;
}
function heapDiff(a, b) {
  const A = heapAgg(a), B = heapAgg(b);
  const rows = [];
  for (const [k, v] of B) { const u = A.get(k) ?? { n: 0, size: 0 }; rows.push({ ctor: k.slice(0, 60), dn: v.n - u.n, dsize: v.size - u.size, n: v.n, size: v.size }); }
  const tot = (M) => [...M.values()].reduce((x, y) => x + y.size, 0);
  return { totalA: tot(A), totalB: tot(B), topSize: rows.sort((x, y) => y.dsize - x.dsize).slice(0, 15), topCount: [...rows].sort((x, y) => y.dn - x.dn).slice(0, 10) };
}

// 金副本里有 2 个 status=running 的运行：起服务时「启动接管」会把它们跑完（真实调用模型，约 8–11 万输入）。副本里先标成 cancelled。
function makeQuietCopy(name) {
  const dir = makeCopy(name);
  const db = new DatabaseSync(join(dir, "data", "kumi.sqlite"));
  const n = db.prepare("update runs set status='cancelled', finishedAt=? where status in ('running','queued')").run(Date.now()).changes;
  db.close();
  log("副本里标成 cancelled 的运行", n);
  return dir;
}

// ───────── 主流程 ─────────
async function soak() {
  const dir = makeCopy("perf");
  const heapDir = join(dir, "heap");
  mkdirSync(heapDir, { recursive: true });
  const srv = new Server(dir, { METRICS_TOKEN: TOKEN, TRUST_PROXY: "1" }, "server");
  const startMs = await srv.start({ nodeArgs: ["--heapsnapshot-signal=SIGUSR2", `--diagnostic-dir=${heapDir}`] });
  const pid = srv.pid;
  log("服务起来了", srv.base, "pid", pid, startMs + "ms");
  const db = join(dir, "data", "kumi.sqlite");
  const since = Date.now();
  const R = await roles(srv.base);
  const ctx = await discover(R, srv.base);
  log("发现", { sessions: Object.fromEntries(Object.entries(ctx.sessions).map(([k, v]) => [k, v.length])), runs: ctx.runs.length, metrics: ctx.metrics, publicLink: ctx.publicLinkStatus, token: !!ctx.publicToken, body: ctx.publicLinkBody });
  record({ module: MOD, case: "setup", iter: 1, ok: !!ctx.publicToken && !!ctx.metric && ctx.runs.length > 0, ms: startMs, detail: { pid, base: srv.base, metric: ctx.metric, runs: ctx.runs, publicLink: ctx.publicLinkStatus, publicLinkBody: ctx.publicLinkBody } }, FILE);

  const stats = new Stats();
  const probe = [];
  const stopProbe = startProbe(srv.base, probe);
  const samples = [];
  const t0 = Date.now();
  let phase = "load", heapA = null, heapB = null, snapping = false;
  const sample = async () => {
    const p = procSample(pid);
    const m = await metrics(srv.base);
    const probeP99 = pct(probe.splice(0), 99);
    const s = { t: Math.round((Date.now() - t0) / 1000), phase, snapping, rss: p.rss, fds: p.fds, metrics: m, probeP99, db: fsize(db), wal: fsize(db + "-wal"), dataDir: du(join(dir, "data")), ops: stats.flush() };
    samples.push(s);
    record({ module: MOD, case: "sample", iter: samples.length, ok: true, ms: 0, detail: s }, FILE);
    log(`#${samples.length} t=${s.t}s ${phase} rss=${(s.rss / 1e6).toFixed(0)}MB fd=${p.fds.total}(tcp ${p.fds.TCP}/reg ${p.fds.REG}/pipe ${p.fds.PIPE}) loopP99=${m.loopP99} probeP99=${probeP99?.toFixed(0)} sse=${m.sse} heap=${(m.heapUsed / 1e6).toFixed(0)}MB wal=${(s.wal / 1e6).toFixed(1)}MB`);
  };
  const timer = setInterval(() => void sample(), 30000);
  await sample();

  // 堆快照 A：热身 3 分钟后
  const heapOn = process.env.HEAP !== "0";
  const end = t0 + SOAK_MIN * 60000;
  let concNow = 8;
  const concFn = () => (concNow = 8 + Math.floor(Math.random() * 9));
  const load = loadLoop(ctx, stats, { conc: concFn, until: () => end });
  // 模型消息
  const modelRes = [];
  const modelLoop = (async () => {
    let i = 0;
    while (process.env.MODEL !== "0" && Date.now() < end - 60000) {
      i++;
      const r = await modelTurn(ctx, i, db, since).catch((e) => ({ ok: false, detail: "异常 " + String(e?.stack ?? e).slice(0, 400) }));
      record({ module: MOD, case: "model.turn（今天花了多少）", iter: i, ms: 0, ...r }, FILE);
      log("模型消息", i, JSON.stringify(r).slice(0, 300));
      modelRes.push(r);
      await sleep(Math.max(0, i * MODEL_EVERY_MIN * 60000 - (Date.now() - t0)));
    }
  })();
  if (heapOn) {
    await sleep(3 * 60000);
    snapping = true; heapA = await heapSnap(pid, heapDir, "A"); snapping = false;
  }
  await load;
  await modelLoop;
  if (heapOn) { snapping = true; heapB = await heapSnap(pid, heapDir, "B（压力结束）"); snapping = false; }
  phase = "cool";
  const coolEnd = Date.now() + COOL_MIN * 60000;
  while (Date.now() < coolEnd) await sleep(1000);
  clearInterval(timer);
  await sample();
  stopProbe();
  let heapC = null;
  if (heapOn) { heapC = await heapSnap(pid, heapDir, "C（回落后）"); }

  judge(samples, stats, modelUsage(db, since));
  if (heapA && heapB) {
    try {
      const d = heapDiff(heapA, heapC ?? heapB);
      record({ module: MOD, case: "heap.diff A→" + (heapC ? "C" : "B"), iter: 1, ok: d.totalB - d.totalA < 50e6, ms: 0, detail: d }, FILE);
      log("堆差异", JSON.stringify(d).slice(0, 3000));
    } catch (e) { log("堆分析失败", String(e)); }
  }

  // 3 轮短压测
  if (process.env.BURST !== "0") await burst(ctx, srv, dir, db);
  const usage = modelUsage(db, since);
  record({ module: MOD, case: "model.usage", iter: 1, ok: usage.uncached <= MODEL_BUDGET, ms: 0, detail: usage }, FILE);
  log("模型用量", usage);
  await srv.stop();
  log("服务已停", "日志", srv.logFile);
}

function judge(samples, stats, usage) {
  const load = samples.filter((s) => s.phase === "load" && s.t >= 180 && !s.snapping);
  const cool = samples.filter((s) => s.phase === "cool").at(-1);
  const xs = load.map((s) => s.t / 60);
  const first = load.filter((s) => s.t < 180 + 300), last = load.filter((s) => s.t > load.at(-1).t - 300);
  const series = {
    rssMB: (s) => s.rss / 1e6, heapMB: (s) => (s.metrics.heapUsed ?? 0) / 1e6, fdTotal: (s) => s.fds.total, fdTCP: (s) => s.fds.TCP, fdREG: (s) => s.fds.REG, fdPIPE: (s) => s.fds.PIPE,
    loopP99ms: (s) => (s.metrics.loopP99 ?? 0) * 1000, probeP99ms: (s) => s.probeP99 ?? 0, walMB: (s) => s.wal / 1e6, dataDirMB: (s) => s.dataDir / 1e6,
  };
  for (const [k, f] of Object.entries(series)) {
    const fit = linfit(xs, load.map(f));
    const a = avg(first.map(f)), b = avg(last.map(f)), c = cool ? f(cool) : null;
    const grow = a ? (b - a) / a : 0;
    // 判定：斜率显著（r²>0.6）且首末 5 分钟增长 >15% 视为单调增长
    const bad = fit.r2 > 0.6 && grow > 0.15 && !["walMB", "dataDirMB"].includes(k);
    record({ module: MOD, case: "judge." + k, iter: 1, ok: !bad, ms: 0, detail: { slopePerMin: +fit.slope.toFixed(3), r2: +fit.r2.toFixed(2), first5: a && +a.toFixed(2), last5: b && +b.toFixed(2), afterCool: c && +c.toFixed(2), grow: +(grow * 100).toFixed(1) + "%" } }, FILE);
    log("判定", k, bad ? "失败" : "ok", fit.slope.toFixed(3), "/min r2", fit.r2.toFixed(2), a?.toFixed(1), "→", b?.toFixed(1), "回落", c?.toFixed(1));
  }
  // 各接口：错误率、延迟漂移（首末 5 分钟 P95）
  const opsOf = (arr) => { const m = {}; for (const s of arr) for (const [op, v] of Object.entries(s.ops)) (m[op] ??= []).push(v); return m; };
  const F = opsOf(first), L = opsOf(last);
  for (const [op, s] of stats.all) {
    const p95f = pct(F[op]?.map((v) => v.p95).filter((x) => x != null) ?? [], 50), p95l = pct(L[op]?.map((v) => v.p95).filter((x) => x != null) ?? [], 50);
    const drift = p95f && p95l ? p95l / p95f : 1;
    const ok = s.err === 0 && !(drift > 2 && p95l > 200);
    record({ module: MOD, case: "judge.op." + op, iter: 1, ok, ms: 0, detail: { n: s.n, err: s.err, errRate: +(s.err / s.n * 100).toFixed(2) + "%", p50: pct(s.lat, 50), p95: pct(s.lat, 95), p99: pct(s.lat, 99), p95first5: p95f, p95last5: p95l, drift: +drift.toFixed(2), statuses: s.statuses, samples: s.samples } }, FILE);
    log("接口", op, ok ? "ok" : "失败", `n=${s.n} err=${s.err} p50=${pct(s.lat, 50)} p95=${pct(s.lat, 95)} p99=${pct(s.lat, 99)} drift=${drift.toFixed(2)}`, s.samples.slice(0, 2).join(" | "));
  }
}

async function burst(ctx, srv, dir, db) {
  for (let round = 1; round <= 3; round++) {
    const stats = new Stats();
    const logBefore = fsize(srv.logFile);
    const m0 = await metrics(srv.base);
    const p0 = procSample(srv.pid);
    const end = Date.now() + BURST_MIN * 60000;
    await loadLoop(ctx, stats, { conc: 32, until: () => end, burst: true, holders: 8 });
    const m1 = await metrics(srv.base);
    const p1 = procSample(srv.pid);
    const logTail = readFileSync(srv.logFile).subarray(logBefore).toString();
    const busy = (logTail.match(/SQLITE_BUSY|database is locked/g) ?? []).length;
    let n = 0, err = 0, s5 = 0, timeouts = 0, worst = [];
    const opRows = {};
    for (const [op, s] of stats.all) {
      n += s.n; err += s.err;
      for (const [st, c] of Object.entries(s.statuses)) { if (Number(st) >= 500) s5 += c; if (st === "0") timeouts += c; }
      opRows[op] = { n: s.n, err: s.err, p95: pct(s.lat, 95), p99: pct(s.lat, 99) };
      if (s.err) worst.push(`${op}: ${s.samples.slice(0, 2).join(" | ")}`);
    }
    const detail = { requests: n, errors: err, http5xx: s5, timeoutsOrNetErr: timeouts, sqliteBusyInLog: busy, server5xxDelta: (m1.http5xx ?? 0) - (m0.http5xx ?? 0), loopP99After: m1.loopP99, rssMB: [p0.rss / 1e6, p1.rss / 1e6].map(Math.round), fd: [p0.fds.total, p1.fds.total], ops: opRows, errSamples: worst.slice(0, 8) };
    record({ module: MOD, case: "burst（并发 32 × 3 分钟）", iter: round, ok: s5 === 0 && timeouts === 0 && busy === 0 && err === 0, ms: BURST_MIN * 60000, detail }, FILE);
    log("短压测", round, JSON.stringify(detail).slice(0, 1500));
    await sleep(20000);
  }
}

if (mode === "soak") soak().then(() => process.exit(0), (e) => { log("失败", e?.stack ?? e); process.exit(1); });
else if (mode === "heapdiff") console.log(JSON.stringify(heapDiff(process.argv[3], process.argv[4]), null, 1));

// 事后复算（压测进程卡在一个测法 bug 上、没走到自带判定时用）：node perf.mjs analyze <起算秒=240> <压力结束秒=2100> <回落末点秒>
// 240：避开堆快照 A 让 RSS 一次性抬高的那一跳；压力结束后的采样算回落期
if (mode === "analyze") {
  const from = Number(process.argv[3] || 240), loadEnd = Number(process.argv[4] || 2100), coolEnd = Number(process.argv[5] || 1e9);
  const all = readFileSync(FILE, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const rows = all.filter((r) => r.case === "sample").map((r) => r.detail).filter((s) => s.t <= coolEnd);
  const load = rows.filter((s) => s.t >= from && s.t <= loadEnd && !s.snapping);
  const cool = rows.filter((s) => s.t > loadEnd);
  const first = load.filter((s) => s.t < from + 300), last = load.filter((s) => s.t > loadEnd - 300);
  const f = { rssMB: (s) => s.rss / 1e6, heapMB: (s) => s.metrics.heapUsed / 1e6, fdTotal: (s) => s.fds.total, fdTCP: (s) => s.fds.TCP, fdREG: (s) => s.fds.REG, fdPIPE: (s) => s.fds.PIPE, loopP99ms_cumulative: (s) => s.metrics.loopP99 * 1000, probeP99ms: (s) => s.probeP99, walMB: (s) => s.wal / 1e6, dbMB: (s) => s.db / 1e6, dataDirMB: (s) => s.dataDir / 1e6 };
  const at = (t) => rows.reduce((b, s) => (Math.abs(s.t - t) < Math.abs(b.t - t) ? s : b));
  const pts = { start: rows[0], "t=15min": at(900), loadEnd: at(loadEnd), "cool+3min": at(loadEnd + 180), coolEnd: rows.at(-1) };
  const out = {};
  for (const [k, g] of Object.entries(f)) {
    const fit = linfit(load.map((s) => s.t / 60), load.map(g));
    const a = avg(first.map(g)), b = avg(last.map(g));
    const grow = a ? (b - a) / a : 0;
    const bad = fit.r2 > 0.6 && fit.slope > 0 && grow > 0.15 && !/wal|db|dataDir/.test(k);
    out[k] = { ok: !bad, slopePerMin: +fit.slope.toFixed(3), r2: +fit.r2.toFixed(2), first5: +a.toFixed(1), last5: +b.toFixed(1), grow: +(grow * 100).toFixed(1) + "%", ...Object.fromEntries(Object.entries(pts).map(([n, s]) => [n, +g(s).toFixed(1)])) };
    if (process.env.RECORD === "1") record({ module: MOD, case: "judge." + k, iter: 1, ok: !bad, ms: 0, detail: { window: `${from}-${loadEnd}s`, ...out[k] } }, FILE);
  }
  // 各接口：错误数与延迟漂移（首末 5 分钟每窗 P95 的中位数）
  const ops = {};
  for (const s of load.concat(cool)) for (const [op, v] of Object.entries(s.ops)) { const o = (ops[op] ??= { n: 0, err: 0, st: {}, samples: [], f: [], l: [], p50: [], p95: [], p99: [] }); o.n += v.n; o.err += v.err; for (const [k2, c2] of Object.entries(v.st)) o.st[k2] = (o.st[k2] ?? 0) + c2; if (v.samples) o.samples.push(...v.samples); if (s.t >= from && s.t < from + 300) o.f.push(v.p95); if (s.t > loadEnd - 300 && s.t <= loadEnd) o.l.push(v.p95); o.p50.push(v.p50); o.p95.push(v.p95); o.p99.push(v.p99); }
  const opOut = {};
  for (const [op, o] of Object.entries(ops)) {
    const pf = pct(o.f, 50), pl = pct(o.l, 50), drift = pf && pl ? pl / pf : 1;
    const ok = o.err === 0 && !(drift > 2 && pl > 200);
    opOut[op] = { ok, n: o.n, err: o.err, p50med: pct(o.p50, 50), p95med: pct(o.p95, 50), p99max: Math.max(...o.p99), p95first5: pf, p95last5: pl, drift: +drift.toFixed(2), statuses: o.st, samples: o.samples.slice(0, 3) };
    if (process.env.RECORD === "1") record({ module: MOD, case: "judge.op." + op, iter: 1, ok, ms: 0, detail: opOut[op] }, FILE);
  }
  console.log(JSON.stringify({ from, loadEnd, nLoad: load.length, nCool: cool.length, out, ops: opOut }, null, 1));
}

// 日志管道断开（日志采集 / 父进程挂掉）后的行为：epipe-child 起服务并把 stdout/stderr 接在自己身上；epipe 把它 SIGKILL 掉，
// 变体 A：之后只有正常请求（产生日志）；变体 B：再给服务发 SIGTERM。观察服务是退出、正常服务还是空转。
if (mode === "epipe-child") {
  const dir = makeQuietCopy("perf-epipe-" + process.argv[3]);
  const s = new Server(dir, { METRICS_TOKEN: TOKEN }, "server");
  await s.start();
  console.log(JSON.stringify({ pid: s.pid, base: s.base }));
  await new Promise(() => {});
}
if (mode === "epipe") {
  const results = [];
  for (const variant of ["A", "B"]) {
    for (let iter = 1; iter <= Number(process.env.EPIPE_N || 1); iter++) {
      const child = spawn(process.execPath, [new URL(import.meta.url).pathname, "epipe-child", variant + iter], { stdio: ["ignore", "pipe", "inherit"] });
      const info = await new Promise((res) => child.stdout.once("data", (d) => res(JSON.parse(String(d)))));
      const c = new Client(info.base);
      const t0 = Date.now();
      child.kill("SIGKILL");
      await sleep(1000);
      if (variant === "B") process.kill(info.pid, "SIGTERM");
      const obs = [];
      let alive = true;
      for (let i = 0; i < 26 && alive; i++) {
        let cpu = null;
        try { cpu = Number(execFileSync("ps", ["-o", "pcpu=", "-p", String(info.pid)]).toString().trim()); } catch { alive = false; }
        let st = null;
        try { st = (await fetch(info.base + "/api/auth/status", { signal: AbortSignal.timeout(3000) })).status; } catch (e) { st = "ERR"; }
        obs.push({ s: Math.round((Date.now() - t0) / 1000), alive, cpu, status: st });
        if (alive) await sleep(i < 6 ? 5000 : 30000);
      }
      if (alive) { try { process.kill(info.pid, "SIGKILL"); } catch {} }
      const spun = obs.filter((o) => o.alive && o.cpu > 80).length;
      const r = { variant, iter, exitedAfterS: alive ? null : obs.at(-1).s, spinningSamples: spun, obs };
      results.push(r);
      record({ module: MOD, case: `logpipe-closed.${variant}（${variant === "A" ? "只断日志管道" : "断管道后 SIGTERM"}）`, iter, ok: spun <= 1, ms: Date.now() - t0, detail: r }, FILE);
      log("日志管道", variant, iter, JSON.stringify(r).slice(0, 800));
      rmSync(join(PROOT, "perf-epipe-" + variant + iter), { recursive: true, force: true });
    }
  }
  process.exit(0);
}

if (mode === "burst") {
  const dir = makeQuietCopy("perf-burst");
  const srv = new Server(dir, { METRICS_TOKEN: TOKEN, TRUST_PROXY: "1" }, "server");
  await srv.start();
  const db = join(dir, "data", "kumi.sqlite");
  const since = Date.now();
  const R = await roles(srv.base);
  const ctx = await discover(R, srv.base, "perf-burst");
  await burst(ctx, srv, dir, db);
  record({ module: MOD, case: "model.usage（burst）", iter: 1, ok: true, ms: 0, detail: modelUsage(db, since) }, FILE);
  await srv.stop();
  log("burst 结束", srv.logFile);
  process.exit(0);
}
