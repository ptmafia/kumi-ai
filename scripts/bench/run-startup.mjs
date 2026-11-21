// 运行启动基准：真实规模的工作空间里，从发送到第一条消息提交进 durable 会话（run_started → 提交）各阶段多久，以及客户端首字。
//
// 做法：复制一份数据库只读备份（例如主仓库执行 `sqlite3 -readonly data/kumi.sqlite ".backup /tmp/runstart.sqlite"`）到临时数据目录，
// 在副本上：给所有者加一个登录令牌；工作空间的模型连接全部改指本地假模型（OpenAI 兼容流式）；MCP 连接改指本地假 MCP
// （每个 HTTP 请求延迟 --mcp-latency 毫秒，模拟远端往返；工具清单用连接上缓存的那份）；在途运行收尾。服务用随机端口、
// KUMI_SKIP_DOTENV=1、DATA_DIR 指向副本、KUMI_RUN_TIMING=1 启动（tsx 跑当前工作树的源码），读服务日志里的
// [run-startup] 行（server/engine/run-startup.ts）。
//
//   node scripts/bench/run-startup.mjs --db /tmp/runstart.sqlite --workspace <ws> [--user <usr>] [--session <已有会话>]
//        [--runs 8] [--mcp-latency 300] [--model-first 200] [--out <json>]
//
// 不碰源库、不读 .env、不连外网（模型与 MCP 都是本地假服务）。
import { spawn } from "node:child_process";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowMs = () => performance.timeOrigin + performance.now();
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};

const opt = {
  db: arg("--db", "/tmp/runstart.sqlite"),
  workspace: arg("--workspace"),
  user: arg("--user"),
  session: arg("--session"),
  runs: Number(arg("--runs", "8")),
  mcpLatency: Number(arg("--mcp-latency", "300")),
  modelFirst: Number(arg("--model-first", "200")),
  out: arg("--out"),
  keep: process.argv.includes("--keep"),
};
if (!opt.workspace) throw new Error("要 --workspace");

// ---- 假模型：首字前等 modelFirst，再出 5 块 ----
function startFakeModel() {
  const log = [];
  const server = createHttp((rq, res) => {
    const bufs = [];
    rq.on("data", (d) => bufs.push(d));
    rq.on("end", async () => {
      const arrive = nowMs();
      let j = {};
      try {
        j = JSON.parse(Buffer.concat(bufs).toString("utf8") || "{}");
      } catch {}
      const tools = j.tools?.length ?? 0;
      log.push({ arrive, tools, stream: j.stream !== false });
      const chunk = (delta, finish = null) => ({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] });
      if (j.stream === false) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ id: "c", object: "chat.completion", created: 1, model: j.model, choices: [{ index: 0, message: { role: "assistant", content: "基准" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const w = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      w(chunk({ role: "assistant" }));
      if (tools) await sleep(opt.modelFirst);
      for (let i = 0; i < 5; i++) w(chunk({ content: `第${i}块：基准回答。` }));
      w(chunk({}, "stop"));
      w({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } });
      res.end("data: [DONE]\n\n");
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ log, base: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((q) => server.close(q)) })));
}

// ---- 假 MCP（streamable HTTP，JSON 响应）：每个请求延迟 mcpLatency；/mcp/<id> 回这个连接缓存的工具清单 ----
function startFakeMcp(toolsById) {
  const stats = { requests: 0 };
  const server = createHttp((rq, res) => {
    const bufs = [];
    rq.on("data", (d) => bufs.push(d));
    rq.on("end", async () => {
      stats.requests++;
      await sleep(opt.mcpLatency);
      if (rq.method !== "POST") {
        res.writeHead(rq.method === "DELETE" ? 200 : 405);
        return res.end();
      }
      const id = decodeURIComponent(rq.url.split("/").pop() ?? "");
      let m = {};
      try {
        m = JSON.parse(Buffer.concat(bufs).toString("utf8"));
      } catch {}
      if (m.id === undefined) {
        res.writeHead(202);
        return res.end();
      }
      const reply = (result) => {
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "bench" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
      };
      if (m.method === "initialize") return reply({ protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "bench", version: "1" } });
      if (m.method === "tools/list") return reply({ tools: toolsById.get(id) ?? [] });
      if (m.method === "tools/call") return reply({ content: [{ type: "text", text: "ok" }] });
      return reply({});
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ stats, base: `http://127.0.0.1:${server.address().port}/mcp`, close: () => new Promise((q) => server.close(q)) })));
}

// ---- 副本准备 ----
function encrypt(key, value) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([iv, c.update(value, "utf8"), c.final(), c.getAuthTag()]).toString("base64");
}
function prepareCopy(dir, fakeModel, fakeMcpBase) {
  const file = join(dir, "kumi.sqlite");
  copyFileSync(opt.db, file);
  // 大内容在对象存储（fs 驱动：数据目录下的 artifacts），副本一并带上
  const srcArtifacts = join(dirname(opt.db), "artifacts");
  if (existsSync(srcArtifacts)) cpSync(srcArtifacts, join(dir, "artifacts"), { recursive: true });
  const key = randomBytes(32);
  writeFileSync(join(dir, ".encryption-key"), key, { mode: 0o600 });
  const db = new Database(file);
  const ws = opt.workspace;
  const user = opt.user ?? db.prepare("select userId from memberships where workspaceId=? and role='owner' limit 1").get(ws)?.userId;
  if (!user) throw new Error("工作空间里没有所有者");
  const token = randomBytes(24).toString("base64url");
  // 副本用新主密钥：去掉旧密钥的指纹（启动时按新密钥重新记），旧密文用不上（模型 / MCP 已换成本地假服务）
  db.prepare("delete from system_meta where key='encryption_key_fingerprint'").run();
  db.prepare("insert into auth_sessions(token,userId,expiresAt) values (?,?,?)").run(createHash("sha256").update(token).digest("hex"), user, Date.now() + 86400000);
  // 模型连接 → 假模型（保留模型名、上下文窗口；新密钥加密的假 Key）
  const providers = db.prepare("select p.id as did, p.config from asset_providers p join assets a on a.locatorId=p.id where a.workspaceId=? and a.kind='provider'").all(ws);
  for (const p of providers) {
    const c = JSON.parse(p.config);
    Object.assign(c, { protocol: "openai", baseUrl: fakeModel.base, maxRetries: 0, supportsReasoning: false });
    db.prepare("update asset_providers set config=?, secret=? where id=?").run(JSON.stringify(c), encrypt(key, "sk-bench"), p.did);
  }
  // MCP 连接 → 假 MCP（不鉴权）；工具清单用缓存的
  const toolsById = new Map();
  const mcps = db.prepare("select m.id as did, m.config, a.id as aid from asset_mcps m join assets a on a.locatorId=m.id where a.workspaceId=? and a.kind='mcp'").all(ws);
  for (const m of mcps) {
    const c = JSON.parse(m.config);
    // 工具清单在对象存储里（config.toolsSha，迁移 1758000080800）
    toolsById.set(m.aid, c.tools ?? (c.toolsSha ? JSON.parse(readFileSync(join(dir, "artifacts", ws, c.toolsSha), "utf8")) : []));
    Object.assign(c, { url: `${fakeMcpBase}/${m.aid}`, auth: "none", headers: {} });
    db.prepare("update asset_mcps set config=?, secret=null where id=?").run(JSON.stringify(c), m.did);
  }
  // 在途运行收尾，免得启动恢复去续跑
  db.prepare("update runs set status='failed', finishedAt=? where status in ('running','awaiting_approval')").run(Date.now());
  db.prepare("update sessions set activeRun=null, needsResume=0").run();
  const kumi = db.prepare("select a.id from assets a join asset_agents g on g.id=a.locatorId where a.workspaceId=? and a.kind='agent' and json_extract(g.config,'$.system')='kumi' and a.deletedAt is null").get(ws)?.id;
  const scale = Object.fromEntries(db.prepare("select kind, count(*) n from assets where workspaceId=? and deletedAt is null group by kind").all(ws).map((r) => [r.kind, r.n]));
  db.close();
  return { token, user, kumi, toolsById, scale, mcpCount: mcps.length };
}

async function freePort() {
  const p = createServer();
  await new Promise((r) => p.listen(0, "127.0.0.1", r));
  const port = p.address().port;
  await new Promise((r) => p.close(r));
  return port;
}

const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TZ", "TERM"];
async function startServer(dataDir, fakeMcpHost) {
  const port = await freePort();
  const env = {};
  for (const k of SYSTEM) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, {
    KUMI_SKIP_DOTENV: "1", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0",
    ALLOW_PRIVATE_INTEGRATIONS: "true", ALLOW_PRIVATE_NETWORK: "true", PRIVATE_INTEGRATION_HOSTS: fakeMcpHost,
    MAX_CONCURRENT_RUNS: "200", MAX_RUNS_PER_WORKSPACE: "200", RATE_LIMIT_DISABLED: "1", KUMI_RUN_TIMING: "1", DRAIN_TIMEOUT_MS: "0", PRESTOP_DELAY_MS: "0",
  });
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts", "--production"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  const startup = [];
  let logs = "";
  const onData = (d) => {
    logs = (logs + d).slice(-40000);
    for (const line of String(d).split("\n")) {
      const i = line.indexOf("[run-startup] ");
      if (i >= 0) startup.push(JSON.parse(line.slice(i + 14)));
    }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 6000; i++) {
    if (child.exitCode !== null) throw new Error("服务退出：" + logs.slice(-3000));
    try {
      if ((await fetch(base + "/api/auth/status")).ok) break;
    } catch {}
    await sleep(50);
  }
  return {
    base,
    startup,
    logs: () => logs,
    stop: async () => {
      if (child.exitCode !== null) return;
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await Promise.race([exited, sleep(15000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    },
  };
}

async function api(srv, token, path, method = "GET", body) {
  const r = await fetch(srv.base + "/api" + path, {
    method,
    headers: { "content-type": "application/json", origin: srv.base, cookie: `kumi_session=${token}`, "x-workspace-id": opt.workspace },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

/** 发一条、跟事件流到结束：POST 返回、第一个「正在准备」类事件、首字、结束（ms，相对发出） */
async function runOnce(srv, token, sid, text) {
  const t0 = nowMs();
  const r = await api(srv, token, `/sessions/${sid}/runs`, "POST", { input: text });
  const posted = nowMs() - t0;
  const res = await fetch(srv.base + `/api/runs/${r.runId}/events`, { headers: { cookie: `kumi_session=${token}`, "x-workspace-id": opt.workspace, origin: srv.base }, signal: AbortSignal.timeout(180000) });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const at = {};
  outer: for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (!data) continue;
      let d;
      try {
        d = JSON.parse(data);
      } catch {
        continue;
      }
      at[d.type] ??= nowMs() - t0;
      if (d.type === "run_finished") break outer;
    }
  }
  reader.cancel().catch(() => {});
  return { runId: r.runId, posted, runStarted: at.run_started, userSaved: at.message_saved, firstText: at.text_delta, finished: at.run_finished };
}

const r1 = (x) => Math.round(x * 10) / 10;
function stats(xs) {
  const a = xs.filter((x) => Number.isFinite(x)).sort((p, q) => p - q);
  if (!a.length) return { n: 0 };
  const q = (p) => a[Math.min(a.length - 1, Math.max(0, Math.ceil(p * a.length) - 1))];
  return { n: a.length, p50: r1(q(0.5)), p95: r1(q(0.95)), max: r1(a.at(-1)) };
}

const fakeModel = await startFakeModel();
const dir = mkdtempSync(join(tmpdir(), "kumi-runstart-"));
let srv;
let fakeMcp;
try {
  // 先占个端口给假 MCP 再准备副本（MCP 地址要写进副本）
  const toolsHolder = new Map();
  fakeMcp = await startFakeMcp(toolsHolder);
  const prep = prepareCopy(dir, fakeModel, fakeMcp.base);
  for (const [k, v] of prep.toolsById) toolsHolder.set(k, v);
  console.error(`副本：${dir}；规模 ${JSON.stringify(prep.scale)}；MCP ${prep.mcpCount} 个，每请求 ${opt.mcpLatency}ms`);
  srv = await startServer(dir, "127.0.0.1");
  const kumi = prep.kumi;
  const sessions = { fresh: [], existing: [] };
  // 预热一次（模块加载、首次连库）
  const warm = await api(srv, prep.token, "/sessions", "POST", { agentId: kumi });
  await runOnce(srv, prep.token, warm.id, "预热");
  for (let i = 0; i < opt.runs; i++) {
    const s = await api(srv, prep.token, "/sessions", "POST", { agentId: kumi });
    sessions.fresh.push(await runOnce(srv, prep.token, s.id, `帮我看看本周的投放数据 ${i}`));
    if (opt.session) sessions.existing.push(await runOnce(srv, prep.token, opt.session, `接着说 ${i}`));
    await sleep(100);
  }
  await sleep(300);
  const byRun = new Map(srv.startup.map((s) => [s.runId, s]));
  const summarize = (rows) => {
    const traces = rows.map((r) => byRun.get(r.runId)).filter(Boolean);
    const steps = {};
    for (const t of traces) {
      const seen = {};
      for (const s of t.steps) seen[s.name] = (seen[s.name] ?? 0) + s.ms;
      for (const [k, v] of Object.entries(seen)) (steps[k] ??= []).push(v);
    }
    return {
      client: {
        posted: stats(rows.map((r) => r.posted)),
        runStarted: stats(rows.map((r) => r.runStarted)),
        userSaved: stats(rows.map((r) => r.userSaved)),
        firstText: stats(rows.map((r) => r.firstText)),
      },
      server: {
        requestToSubmit: stats(traces.map((t) => t.total)),
        runStartedToSubmit: stats(traces.map((t) => t.fromRunStarted)),
        requestToRunStarted: stats(traces.map((t) => t.startedAt)),
      },
      steps: Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, stats(v)]).sort((a, b) => (b[1].p50 ?? 0) - (a[1].p50 ?? 0))),
      sample: traces[0],
    };
  };
  const out = { opt: { ...opt, db: undefined }, scale: prep.scale, fresh: summarize(sessions.fresh), ...(opt.session ? { existing: summarize(sessions.existing) } : {}), mcpRequests: fakeMcp.stats.requests };
  const json = JSON.stringify(out, null, 1);
  if (opt.out) writeFileSync(opt.out, json);
  console.log(json);
} finally {
  await srv?.stop();
  await fakeModel.close();
  await fakeMcp?.close();
  if (!opt.keep) rmSync(dir, { recursive: true, force: true });
}
