// 发布门槛表真实模型行的运行环境（scripts/release-gate.mjs 第 5 步）：
//   拷 3008 库的数据目录副本（只读复制源）→ 起假平台（scripts/gate/fake-platforms.ts）→ 起一次服务做迁移再停 →
//   跑种子 scripts/gate/seed.ts → 随机端口起服务（KUMI_SKIP_DOTENV=1，不读 .env、不碰 3008；执行服务用本地执行器替身）→
//   登录各成员 → scripts/gate/real.mjs 每题跑 N 次 → 按行判定（最差一次说了算；比例行按全部次数求比例）。
// 所有者密码只从环境变量 WALK_PASSWORD 读，不写进任何文件；种子给的合成成员密码只在内存里。
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OWNER_EMAIL = process.env.GATE_OWNER_EMAIL ?? "please.call.me.nathan@gmail.com";
const WORKSPACE = process.env.GATE_WORKSPACE ?? "ws_083e2f4b988b46a2a2f4077b5920c8b6";
const OWNER_ID = process.env.GATE_OWNER ?? "usr_69c1a0fa43d643448e239241987b2069";

async function freePort() {
  const p = createServer();
  await new Promise((r) => p.listen(0, "127.0.0.1", r));
  const port = p.address().port;
  await new Promise((r) => p.close(r));
  return port;
}

const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TZ", "TERM"];
function baseEnv(extra) {
  const env = {};
  for (const k of SYSTEM) if (process.env[k]) env[k] = process.env[k];
  return { ...env, KUMI_SKIP_DOTENV: "1", ...extra };
}

async function startServer(SRC, env, logFile) {
  const port = await freePort();
  const child = spawn(process.execPath, [join(SRC, "dist/server.js"), "--production"], { cwd: SRC, env: { ...env, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  // 跑表进程意外退出时别把服务留在后台
  const kill = () => child.exitCode === null && child.kill("SIGKILL");
  process.once("exit", kill);
  let logs = "";
  const onData = (d) => {
    logs += d;
    if (logs.length > 2_000_000) logs = logs.slice(-1_000_000);
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 3000; i++) {
    if (child.exitCode !== null) throw new Error("服务退出：" + logs.slice(-3000));
    try {
      if ((await fetch(base + "/api/auth/status")).ok) break;
    } catch {}
    await sleep(100);
  }
  return {
    base,
    logs: () => logs,
    stop: async () => {
      if (logFile) writeFileSync(logFile, logs);
      if (child.exitCode !== null) return;
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await Promise.race([exited, sleep(15000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    },
  };
}

function runTsx(script, cwd, env) {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ["--import", "tsx", script], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.on("close", (code) => {
      const last = out.trim().split("\n").at(-1) ?? "";
      if (code !== 0 || !last.startsWith("{")) reject(new Error(`${script} 失败（${code}）：${(err || out).slice(-3000)}`));
      else resolve(JSON.parse(last));
    });
  });
}

/** 这段时间里的 token 用量（usage_events，含标题、记忆整理等后台调用）：input = 未命中缓存的输入 */
function usageSince(dbFile, since) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const r = db.prepare("SELECT coalesce(sum(inputTokens),0) i, coalesce(sum(cacheReadTokens),0) cr, coalesce(sum(cacheWriteTokens),0) cw, coalesce(sum(outputTokens),0) o, count(*) n FROM usage_events WHERE at >= ?").get(since);
    const m = db.prepare("SELECT model, providerId, count(*) n FROM usage_events WHERE at >= ? AND source = 'conversation' GROUP BY model, providerId ORDER BY n DESC LIMIT 1").get(since);
    return { input: Number(r.i), cacheRead: Number(r.cr), cacheWrite: Number(r.cw), output: Number(r.o), requests: Number(r.n), model: m?.model, providerId: m?.providerId };
  } finally {
    db.close();
  }
}

/** 这个工作空间的记忆整理任务：正在跑的、一分钟内到点（含已到点还没被认领的）的个数（scheduled_jobs，kind = memory） */
function memoryJobsOf(dbFile, workspaceId) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const r = db.prepare("SELECT coalesce(sum(status = 'running'), 0) running, coalesce(sum(status = 'idle' AND nextRunAt <= ?), 0) dueSoon FROM scheduled_jobs WHERE workspaceId = ? AND kind = 'memory'").get(Date.now() + 60_000, workspaceId);
    return { running: Number(r.running), dueSoon: Number(r.dueSoon) };
  } finally {
    db.close();
  }
}

function providerName(dbFile, id) {
  if (!id) return undefined;
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return db.prepare("SELECT name FROM assets WHERE id = ?").get(id)?.name;
  } finally {
    db.close();
  }
}

/** 用户数据里的名字（本体、资产、广告活动）：文案守卫里不算「另一种语言的残留」，按长度从长到短 */
function dataNamesOf(seed, fake) {
  const names = [...Object.keys(seed.ontologies ?? {}), ...Object.keys(seed.assets ?? {}), ...(fake?.meta?.campaigns ?? []).map((c) => c.name), ...(fake?.google?.campaigns ?? []).map((c) => c.campaign?.name), "公共本体"];
  return [...new Set(names.filter(Boolean).map(String))].sort((a, b) => b.length - a.length);
}

/** 一行的判定（最差一次说了算；比例行按全部次数） */
export function judgeRealRow(row, attempts, all) {
  const ran = attempts.filter((a) => !a.skipped);
  const skipped = attempts.filter((a) => a.skipped && !a.redSkip);
  const fmtFail = (list) => list.slice(0, 4).map((a) => `${a.caseId}#${a.repeat}：${a.reason}`).join("；");
  const sessions = (list) => list.slice(0, 4).map((a) => `${a.caseId}#${a.repeat} 会话 ${a.sessionId ?? "—"}${a.runIds?.length ? ` 运行 ${a.runIds.join(",")}` : ""}`).join("；");
  if (row.ratio?.kind === "langGap") {
    const d = all.filter((a) => ["D06", "D07", "D08"].includes(a.gateId) && !a.skipped);
    const dSkipped = all.filter((a) => ["D06", "D07", "D08"].includes(a.gateId) && a.skipped && !a.redSkip).length;
    if (!d.length) return { pass: null, actual: "没有 D06–D08 的结果" };
    const acc = (l) => {
      const x = d.filter((a) => a.locale === l);
      return x.length ? x.filter((a) => a.pass).length / x.length : null;
    };
    const [zh, en, ja] = ["zh", "en", "ja"].map(acc);
    const gap = Math.max(Math.abs((en ?? zh) - zh), Math.abs((ja ?? zh) - zh));
    const p = (v) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
    return { pass: gap <= row.ratio.max ? (dSkipped ? null : true) : false, actual: `${dSkipped ? `（${dSkipped} 次因预算未跑）` : ""}搭建意图准确率 zh ${p(zh)} / en ${p(en)} / ja ${p(ja)}，最大相差 ${(gap * 100).toFixed(1)} 个百分点（门槛 ≤ ${row.ratio.max * 100}）` };
  }
  if (!ran.length) return { pass: null, actual: attempts.length ? `未跑：${skipped[0].skipped}` : "没有题（gate-*.json 里没有这一行的题）" };
  const failed = ran.filter((a) => !a.pass);
  const rate = (ran.length - failed.length) / ran.length;
  const pct = (v) => `${(v * 100).toFixed(1)}%`;
  const tail = skipped.length ? `（另有 ${skipped.length} 次因预算未跑）` : "";
  if (row.ratio?.kind === "pass")
    return { pass: rate >= row.ratio.min ? (skipped.length ? null : true) : false, actual: `${pct(rate)}（${ran.length - failed.length}/${ran.length}）${tail}${failed.length ? `；没过的例子：${fmtFail(failed)}` : ""}`, evidence: sessions(failed) };
  if (row.ratio?.kind === "misfire") {
    const mis = 1 - rate;
    return { pass: mis <= row.ratio.max ? (skipped.length ? null : true) : false, actual: `误入搭建 ${pct(mis)}（${failed.length}/${ran.length}）${tail}${failed.length ? `；误入的例子：${fmtFail(failed)}` : ""}`, evidence: sessions(failed) };
  }
  if (row.ratio?.kind === "scene") {
    const wrong = failed.filter((a) => (a.checks ?? []).some((c) => c.key === "scene" && /用的是|同时用了/.test(c.reason)));
    const wr = wrong.length / ran.length;
    return { pass: rate >= row.ratio.min && wr <= row.ratio.wrongMax ? (skipped.length ? null : true) : false, actual: `选对或先问 ${pct(rate)}，选错 ${pct(wr)}（${ran.length} 次）${tail}${failed.length ? `；例子：${fmtFail(failed)}` : ""}`, evidence: sessions(failed) };
  }
  const cases = new Set(ran.map((a) => a.caseId)).size;
  if (!failed.length && skipped.length) return { pass: null, actual: `已跑的 ${ran.length} 次都通过（${cases} 道题），但还有 ${skipped.length} 次因预算未跑，不能判绿` };
  return {
    pass: !failed.length && !skipped.length,
    actual: failed.length ? `${ran.length - failed.length}/${ran.length} 次通过（${cases} 道题）：${fmtFail(failed)}` : `${ran.length}/${ran.length} 次通过（${cases} 道题）${tail}`,
    evidence: sessions(failed),
  };
}

export async function runRealRows({ rows, A, SRC, OUT, REPO, log, part }) {
  const password = process.env.WALK_PASSWORD;
  if (!password) throw new Error("真实模型行需要环境变量 WALK_PASSWORD（所有者密码，不写进任何文件）");
  const { loadGateCases, runAll, Client } = await import(join(REPO, "scripts/gate/real.mjs"));
  const gate = await import(join(REPO, "shared/eval-gate.ts"));
  const ui = await import(join(REPO, "shared/eval-ui.ts"));
  const ids = new Set(rows.map((r) => r.id));
  // K06 用 D06–D08 的样本按语言统计
  const want = new Set(ids);
  if (ids.has("K06")) ["D06", "D07", "D08"].forEach((x) => want.add(x));
  let cases = loadGateCases(join(SRC, "server/evals/golden")).filter((c) => want.has(c.gateId));
  if (A.locales) cases = cases.filter((c) => A.locales.includes(c.locale ?? "zh"));
  log(`真实行：${ids.size} 行、${cases.length} 道题 × ${A.repeats} 次`);

  // 数据目录副本
  const root = join(OUT, "real");
  const DATA = join(root, "data");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  log("拷数据目录副本（只读复制源）…");
  cpSync(A.dataSource, DATA, { recursive: true });
  rmSync(join(DATA, ".server-lock"), { force: true });

  // 假平台 + 本地执行器替身
  const { startGateFakePlatforms } = await import(join(REPO, "scripts/gate/fake-platforms.ts"));
  const fake = await startGateFakePlatforms();
  const { createLocalExecutor } = await import(join(REPO, "sandbox/local-executor/server.mjs"));
  const sbxRoot = mkdtempSync(join(tmpdir(), "kumi-gate-sbx-"));
  const executor = createLocalExecutor({ rootDir: sbxRoot, authToken: "gate" });
  await new Promise((r) => executor.listen(0, "127.0.0.1", r));
  const env = baseEnv({
    HOST: "127.0.0.1", DATA_DIR: DATA, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0",
    ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
    CF_SANDBOX_URL: `http://127.0.0.1:${executor.address().port}/`, CF_SANDBOX_TOKEN: "gate",
    MAX_CONCURRENT_RUNS: "50", MAX_RUNS_PER_WORKSPACE: "50", RATE_LIMIT_DISABLED: "1",
  });
  let srv = null;
  const out = { notes: {}, attempts: [] };
  try {
    log("种子（门槛工作空间；种子自己先跑数据库迁移）…");
    const t0 = Date.now();
    const seed = await runTsx(join(SRC, "scripts/gate/seed.ts"), SRC, { ...env, GATE_WORKSPACE: WORKSPACE, GATE_OWNER: OWNER_ID, GATE_FAKE_URL: fake.url });
    log(`  种子完成（${Math.round((Date.now() - t0) / 1000)}s）`);
    writeFileSync(join(root, "seed.json"), JSON.stringify({ ...seed, users: Object.fromEntries(Object.entries(seed.users ?? {}).map(([k, u]) => [k, { ...u, password: u.password ? "***" : undefined }])) }, null, 1));
    srv = await startServer(SRC, env, join(root, "server.log"));
    log("服务：" + srv.base);
    const creds = { owner: { email: OWNER_EMAIL, password }, ...Object.fromEntries(Object.entries(seed.users ?? {}).filter(([k]) => k !== "owner")) };
    const clients = new Map();
    const client = async (role, locale) => {
      const k = `${role}:${locale}`;
      if (!clients.has(k)) {
        const u = creds[role];
        if (!u?.password) throw new Error(`没有成员「${role}」的账号`);
        const c = new Client(srv.base, locale);
        await c.login(u.email, u.password, seed.workspaceId ?? WORKSPACE);
        clients.set(k, c);
      }
      return clients.get(k);
    };
    const since = Date.now();
    const dbFile = join(DATA, "kumi.sqlite");
    const stopLine = Math.floor(A.maxInput * 0.9);
    let lastLog = 0;
    let passed = 0;
    const { results, stopped } = await runAll(cases, {
      client, gate, ui, fake, assets: seed.assets ?? {}, ownerMemories: seed.memories?.ownerContents ?? [], dataNames: dataNamesOf(seed, fake), total: cases.length * (A.repeatOnly ? 1 : A.repeats), repeatOnly: A.repeatOnly, ratioIds: rows.filter((r) => r.ratio && r.ratio.kind !== "langGap").map((r) => r.id).concat(ids.has("K06") ? ["D06", "D07", "D08"] : []), repeats: A.repeats, concurrency: A.concurrency, maxInput: stopLine, timeoutMs: 6 * 60_000,
      usage: () => usageSince(dbFile, since),
      memoryJobs: () => memoryJobsOf(dbFile, seed.workspaceId ?? WORKSPACE),
      onResult: (r, n, total) => {
        writeFileSync(join(root, "attempts.jsonl"), JSON.stringify(r) + "\n", { flag: "a" });
        if (r.pass) passed++;
        if (Date.now() - lastLog > 20_000 || n === total) {
          const u = usageSince(dbFile, since);
          log(`  ${n}/${total} · 通过 ${passed} · 输入 ${u.input}（缓存读 ${u.cacheRead}）输出 ${u.output}`);
          lastLog = Date.now();
        }
      },
    });
    const used = usageSince(dbFile, since);
    out.attempts = results;
    out.tokens = used;
    out.model = used.model;
    out.modelConnection = providerName(dbFile, used.providerId);
    out.notes = {
      数据: `3008 库副本 ${DATA}（源只读复制），工作空间 ${WORKSPACE}，种子 scripts/gate/seed.ts`,
      执行服务: "副本没有平台沙箱配置，用本地执行器替身（sandbox/local-executor，CF_SANDBOX_URL 指向本机）",
      假平台: `Meta / Google Ads / Shopify / GA4（404）：${fake.url}`,
      "tokens（真实行）": `输入 ${used.input}（未命中缓存）、缓存读 ${used.cacheRead}、缓存写 ${used.cacheWrite}、输出 ${used.output}，共 ${used.requests} 次请求；停止线 ${stopLine}`,
      ...(stopped ? { 预算: stopped } : {}),
      ...(seed.notes ? { 种子说明: [].concat(seed.notes).join("；") } : {}),
    };
    for (const row of rows) {
      const att = results.filter((a) => a.gateId === row.id);
      const v = judgeRealRow(row, att, results);
      part(row.id, { kind: "real", pass: v.pass, actual: `真实×${A.repeats}：${v.actual}`, evidence: v.evidence ? `${v.evidence}（明细 ${root}/attempts.jsonl）` : `${root}/attempts.jsonl`, repro: `WALK_PASSWORD=… node scripts/release-gate.mjs --only ${row.id}` });
    }
  } finally {
    if (srv) await srv.stop();
    await fake.close?.();
    executor.close?.();
    rmSync(sbxRoot, { recursive: true, force: true });
  }
  return out;
}
