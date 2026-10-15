// multi 组公用：pg 空库初始化（所有者、工作空间、模型连接从金副本复制密文行）、两实例起停、跟运行事件。
// 不读 .env；模型连接的密钥只在进程内按密文行原样复制（同一个 .encryption-key），不解密、不打印。
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import { Client, GOLD, Server, log, sleep, testPw } from "./plib.mjs";

export const PG = (db) => `postgres://postgres:postgres@127.0.0.1:5433/${db}`;
export const ALLOWED_DBS = new Set(["kumi_stabp", "kumi_stabp_mi"]);
export const SETUP_TOKEN = "stabp-setup-" + Math.random().toString(36).slice(2);
export const OWNER = { email: "owner@stabp.test", password: testPw("owner"), name: "所有者" };
const GOLD_PROVIDER = "provider_617f8b25af064e0a95283d3ad53f2b04";

export function resetDb(db) {
  if (!ALLOWED_DBS.has(db)) throw new Error("只允许动 kumi_stabp / kumi_stabp_mi");
  execFileSync("docker", ["exec", "pi-studio-pg", "psql", "-U", "postgres", "-c", `drop database if exists ${db} with (force)`], { stdio: "pipe" });
  execFileSync("docker", ["exec", "pi-studio-pg", "psql", "-U", "postgres", "-c", `create database ${db}`], { stdio: "pipe" });
}

export async function pgq(db, sql, args = []) {
  const c = new pg.Client({ connectionString: PG(db) });
  await c.connect();
  try { return (await c.query(sql, args)).rows; } finally { await c.end(); }
}

/** 空库初始化：建所有者 → 工作空间（setup 自动建）→ 从金副本复制 deepseek 连接（密文原样）→ 设为 Kumi 的模型。返回 { owner(Client), ws } */
export async function initPg(db, server) {
  const st = await (await fetch(server.base + "/api/auth/status")).json();
  if (!st.setupRequired) throw new Error("库不是空的：" + JSON.stringify(st));
  const owner = new Client(server.base);
  const r = await owner.api("/auth/setup", "POST", { ...OWNER, setupToken: SETUP_TOKEN });
  if (r.status >= 300) throw new Error("setup 失败 " + r.status + JSON.stringify(r.body));
  const boot = await owner.ok("/bootstrap");
  owner.workspace = boot.workspace.id;
  owner.userId = boot.user?.id ?? r.body.user.id;
  // 复制模型连接：assets 行 + asset_providers 行（secret 列原样搬，不解密）
  const g = new DatabaseSync(join(GOLD, "kumi.sqlite"), { readOnly: true });
  let a, d;
  try {
    a = g.prepare("SELECT * FROM assets WHERE id = ?").get(GOLD_PROVIDER);
    d = g.prepare("SELECT id, config, secret FROM asset_providers WHERE id = ?").get(a.locatorId);
  } finally { g.close(); }
  const c = new pg.Client({ connectionString: PG(db) });
  await c.connect();
  const pid = GOLD_PROVIDER; // 复用 id（新库里不冲突）
  try {
    await c.query("INSERT INTO asset_providers (id, config, secret) VALUES ($1, $2, $3)", [d.id, d.config, d.secret]);
    await c.query(
      `INSERT INTO assets ("id","workspaceId","kind","locatorId","parentId","name","description","ownerId","visibility","summary","size","hasSecret","version","createdBy","updatedBy","createdAt","updatedAt","deletedAt")
       VALUES ($1,$2,'provider',$3,NULL,$4,$5,$6,$7,$8,0,$9,1,$6,$6,$10,$10,NULL)`,
      [pid, owner.workspace, d.id, "DeepSeek（复制）", a.description ?? "", owner.userId, a.visibility, a.summary, a.hasSecret, Date.now()],
    );
  } finally { await c.end(); }
  const view = await owner.ok("/settings/assistant");
  await owner.ok("/settings/assistant", "PUT", { providerId: pid, ...(view.version != null ? { baseVersion: view.version } : {}) });
  return { owner, ws: owner.workspace, providerId: pid };
}

/** 一个 pg 实例：dir 是 makeCopy 的目录（日志、DATA_DIR、.encryption-key 共用） */
export function pgServer(dir, db, instanceId, tag, extra = {}) {
  return new Server(dir, { DATABASE_URL: PG(db), SETUP_TOKEN, METRICS_TOKEN: "stabp-metrics", ...(instanceId ? { INSTANCE_ID: instanceId } : {}), ...extra }, tag);
}

export async function loginAs(base, email, password, ws) {
  const c = new Client(base);
  await c.login(email, password, ws);
  return c;
}
/** 同一账号在另一实例上的客户端：复用 cookie（会话存库里，跨实例有效） */
export function cloneTo(c, base) {
  const x = new Client(base);
  x.cookie = c.cookie; x.workspace = c.workspace; x.user = c.user; x.userId = c.userId;
  return x;
}

/** 读 SSE：/runs/:id/events?after=…，回调每个事件；返回 { events, lastId, finished, error } 。opts.stopAfter(e) 返回 true 时主动断开 */
export async function readSse(c, runId, after = 0, { stopAfter, onEvent, timeoutMs = 8 * 60_000 } = {}) {
  const out = { events: [], lastId: after, finished: false, reconnect: false, error: null, status: 0 };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(c.base + `/api/runs/${runId}/events?after=${after}`, { headers: c.headers(), signal: ac.signal });
    out.status = res.status;
    if (!res.ok) { out.error = "HTTP " + res.status + " " + (await res.text()).slice(0, 200); return out; }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (!data) continue;
        let e;
        try { e = JSON.parse(data); } catch { continue; }
        if (e.type === "reconnect") { out.reconnect = true; ac.abort(); return out; }
        if (typeof e.id === "number") out.lastId = e.id;
        out.events.push(e);
        onEvent?.(e);
        if (e.type === "run_finished") { out.finished = true; ac.abort(); return out; }
        if (stopAfter?.(e)) { ac.abort(); return out; }
      }
    }
  } catch (e) {
    if (e?.name !== "AbortError") out.error = String(e?.message ?? e);
  } finally { clearTimeout(timer); }
  return out;
}

/** 等运行结束（轮询 GET /runs/:id，可指定多个客户端轮流问） */
export async function waitRun(clients, runId, timeoutMs = 6 * 60_000, okStatuses = null) {
  const t0 = Date.now();
  let last = null;
  for (let i = 0; Date.now() - t0 < timeoutMs; i++) {
    const c = clients[i % clients.length];
    const r = await c.api(`/runs/${runId}`).catch(() => null);
    if (r?.status === 200) {
      last = r.body;
      if (okStatuses ? okStatuses.includes(last.status) : !["running", "awaiting_approval", "queued"].includes(last.status)) return { run: last, ms: Date.now() - t0 };
    }
    await sleep(500);
  }
  return { run: last, ms: Date.now() - t0, timeout: true };
}

export { log, sleep };
