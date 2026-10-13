// 发布门槛表 N 类（性能与规模）的自动行：N01 首字 p95、N02 长会话打开、N03 长会话发新消息的启动开销、N06 并发 50 吞吐。
// 做法同性能基准（/tmp/kumi-perf，报告 2026-10-13）：生产构建 + 临时数据目录 + 随机端口 + 本地假模型（OpenAI 兼容流式），
// 量的是 Kumi 自己的开销；sqlite。被 scripts/release-gate.mjs 调用，也能单跑：
//   node scripts/gate/perf.mjs --server <dist/server.js> [--only n01,n02,n03,n06] [--out <json>]
import { spawn } from "node:child_process";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowMs = () => performance.timeOrigin + performance.now();

/** 门槛（设计 §1.5 N 类） */
export const PERF_LIMITS = {
  n01: { p95: 600 },
  n02: { p50: 30 },
  n03: { p50: 20, spread: 5 },
  // 迁移前 sqlite 并发 50 吞吐 30.5 运行/秒（性能报告 §2），门槛 ≥ 95%
  n06: { baseline: 30.5, ratio: 0.95 },
};

// ---- 假模型 ----
// 首字前等 fake.first ms，然后 fake.parts 块、每块间隔 fake.gap ms；用户消息里有 [工具] 时先调一次计算器
function startFakeModel() {
  const fake = { first: 200, gap: 30, parts: 20, log: [] };
  let seq = 0;
  const server = createHttp((rq, res) => {
    const bufs = [];
    rq.on("data", (d) => bufs.push(d));
    rq.on("end", async () => {
      const arrive = nowMs();
      const j = JSON.parse(Buffer.concat(bufs).toString("utf8") || "{}");
      const msgs = j.messages ?? [];
      const textOf = (m) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
      const sys = msgs.filter((m) => m.role === "system" || m.role === "developer").map(textOf).join("");
      const isTitle = /起标题|write titles|タイトル|标题/.test(sys) && !j.tools?.length;
      const lastUserIdx = msgs.map((m) => m.role).lastIndexOf("user");
      const after = msgs.slice(lastUserIdx + 1);
      const toolsDone = after.filter((m) => m.role === "tool").length;
      const entry = { arrive, isTitle, firstContent: 0 };
      if (!isTitle) fake.log.push(entry);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const ow = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      const end = (reason) => {
        ow({}, reason);
        res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })}\n\n`);
        res.end("data: [DONE]\n\n");
      };
      const last = textOf(msgs[lastUserIdx]);
      if (!isTitle && /\[工具\]/.test(last) && toolsDone === 0) {
        const calc = (j.tools ?? []).find((t) => (t.function?.description ?? "").includes("计算器"))?.function?.name;
        if (calc) {
          await sleep(fake.first);
          ow({ role: "assistant" });
          entry.firstContent = nowMs();
          ow({ tool_calls: [{ index: 0, id: `call_${++seq}`, type: "function", function: { name: calc, arguments: JSON.stringify({ a: 1, b: 2, operation: "add" }) } }] });
          return end("tool_calls");
        }
      }
      ow({ role: "assistant" });
      const parts = isTitle ? ["门槛基准"] : Array.from({ length: fake.parts }, (_, i) => `第${i}块：本周总访问量比上周增长百分之五点六。`);
      if (!isTitle && fake.first) await sleep(fake.first);
      for (let i = 0; i < parts.length; i++) {
        if (i === 0) entry.firstContent = nowMs();
        ow({ content: parts[i] });
        if (!isTitle && fake.gap) await sleep(fake.gap);
      }
      end("stop");
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ ...fake, fake, base: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((q) => server.close(q)) })));
}

async function freePort() {
  const p = createServer();
  await new Promise((r) => p.listen(0, "127.0.0.1", r));
  const port = p.address().port;
  await new Promise((r) => p.close(r));
  return port;
}

const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TZ", "TERM"];
async function startServer(serverJs, dataDir) {
  const port = await freePort();
  const env = {};
  for (const k of SYSTEM) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, {
    KUMI_SKIP_DOTENV: "1", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0",
    ALLOW_PRIVATE_INTEGRATIONS: "true", ALLOW_PRIVATE_NETWORK: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
    MAX_CONCURRENT_RUNS: "200", MAX_RUNS_PER_WORKSPACE: "200", RATE_LIMIT_DISABLED: "1",
  });
  const child = spawn(process.execPath, [serverJs, "--production"], { cwd: dirname(dirname(serverJs)), env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stdout.on("data", (d) => (logs = (logs + d).slice(-20000)));
  child.stderr.on("data", (d) => (logs = (logs + d).slice(-20000)));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 6000; i++) {
    if (child.exitCode !== null) throw new Error("服务退出：" + logs.slice(-2000));
    try {
      if ((await fetch(base + "/api/auth/status")).ok) break;
    } catch {}
    await sleep(20);
  }
  return {
    base,
    stop: async () => {
      if (child.exitCode !== null) return;
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await Promise.race([exited, sleep(10000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    },
  };
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookie = "";
    this.workspace = "";
  }
  headers() {
    return { "content-type": "application/json", origin: this.base, cookie: this.cookie, "x-workspace-id": this.workspace };
  }
  async api(path, method = "GET", body) {
    const r = await fetch(this.base + "/api" + path, { method, headers: this.headers(), body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.headers.get("set-cookie")) this.cookie = r.headers.get("set-cookie").split(";")[0];
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }
}

async function setup(srv, fake) {
  const c = new Client(srv.base);
  await c.api("/auth/setup", "POST", { name: "Gate", email: "gate-perf@example.test", password: "gate-perf-password-1" });
  c.workspace = (await c.api("/bootstrap")).workspace.id;
  const prov = await c.api("/resources", "POST", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: fake.base, model: "fake-main", supportsReasoning: false, maxRetries: 0 }, secret: "sk-gate" });
  const calc = await c.api("/resources", "POST", { kind: "tool", name: "计算器", data: { description: "计算器：两数运算", type: "builtin", builtin: "calculator", url: "", method: "POST", schema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" }, operation: { type: "string" } }, required: ["a", "b", "operation"] }, headers: {}, approval: false } });
  const agent = await c.api("/resources", "POST", { kind: "agent", name: "基准助手", data: { description: "基准", prompt: "你是基准助手。", providerId: prov.id, model: "fake-main", sandboxTools: false, reasoningLevel: "off", memoryEnabled: false, toolIds: [calc.id], mcpIds: [] } });
  await c.api(`/agents/${agent.id}/publish`, "POST", {});
  return { c, agentId: agent.id };
}

/** 发一条消息、跟 SSE 到 run_finished：返回客户端首字（ms）与启动开销（发出 → 假模型收到第一个请求） */
async function runOnce(c, fake, sid, input) {
  const from = fake.log.length;
  const t0 = nowMs();
  const r = await c.api(`/sessions/${sid}/runs`, "POST", { input });
  const res = await fetch(c.base + `/api/runs/${r.runId}/events`, { headers: c.headers(), signal: AbortSignal.timeout(120000) });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let firstText = 0;
  let finished = 0;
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
      if (d.type === "text_delta" && !firstText) firstText = nowMs();
      if (d.type === "run_finished") {
        finished = nowMs();
        break outer;
      }
    }
  }
  reader.cancel().catch(() => {});
  const req = fake.log.slice(from)[0];
  return { firstText: firstText ? firstText - t0 : NaN, start: req ? req.arrive - t0 : NaN, total: finished ? finished - t0 : NaN };
}

export function stats(xs) {
  const a = xs.filter((x) => Number.isFinite(x)).sort((p, q) => p - q);
  if (!a.length) return { n: 0 };
  const q = (p) => a[Math.min(a.length - 1, Math.max(0, Math.ceil(p * a.length) - 1))];
  const r = (x) => Math.round(x * 10) / 10;
  return { n: a.length, p50: r(q(0.5)), p95: r(q(0.95)), min: r(a[0]), max: r(a.at(-1)) };
}

async function timed(c, path, n) {
  const ms = [];
  for (let i = 0; i < n; i++) {
    const t = nowMs();
    await c.api(path);
    ms.push(nowMs() - t);
  }
  return stats(ms);
}

/**
 * 跑选中的性能行。返回 { n01: { pass, actual, detail }, … }。每一项各用一个全新的数据目录。
 * @param {{ serverJs: string, only?: string[], log?: (s: string) => void }} o
 */
export async function runPerf(o) {
  const want = new Set(o.only ?? ["n01", "n02", "n03", "n06"]);
  const log = o.log ?? (() => {});
  const out = {};
  const fake = await startFakeModel();
  const fresh = async () => {
    const dir = mkdtempSync(join(tmpdir(), "kumi-gate-perf-"));
    const srv = await startServer(resolve(o.serverJs), dir);
    const w = await setup(srv, fake.fake);
    return { dir, srv, ...w };
  };
  const done = async (env) => {
    await env.srv.stop();
    rmSync(env.dir, { recursive: true, force: true });
  };
  const F = fake.fake;
  try {
    if (want.has("n01")) {
      log("N01 简单问答首字");
      const env = await fresh();
      try {
        Object.assign(F, { first: 200, gap: 30, parts: 20 });
        for (let i = 0; i < 3; i++) await runOnce(env.c, F, (await env.c.api("/sessions", "POST", { agentId: env.agentId })).id, "预热 [工具]");
        const xs = [];
        for (let i = 0; i < 30; i++) {
          const s = await env.c.api("/sessions", "POST", { agentId: env.agentId });
          xs.push((await runOnce(env.c, F, s.id, `你好，第 ${i} 个问题`)).firstText);
          await sleep(50);
        }
        const st = stats(xs);
        out.n01 = { pass: st.n >= 25 && st.p95 <= PERF_LIMITS.n01.p95, actual: `客户端首字 p95 ${st.p95}ms（p50 ${st.p50}，n=${st.n}）`, detail: st };
      } finally {
        await done(env);
      }
    }
    if (want.has("n02") || want.has("n03")) {
      log("N02/N03 长会话（造 500 轮）");
      const env = await fresh();
      try {
        const S = (await env.c.api("/sessions", "POST", { agentId: env.agentId })).id;
        let turns = 0;
        const points = [];
        for (const cp of [50, 200, 500]) {
          Object.assign(F, { first: 0, gap: 0, parts: 3 });
          while (turns < cp) {
            await runOnce(env.c, F, S, turns % 5 === 4 ? `第 ${turns} 轮 [工具]` : `第 ${turns} 轮：本周的数据怎么样？`);
            turns++;
          }
          await sleep(300);
          const detail = await timed(env.c, `/sessions/${S}`, 20);
          Object.assign(F, { first: 200, gap: 30, parts: 20 });
          const warm = [];
          for (let i = 0; i < 5; i++) {
            warm.push((await runOnce(env.c, F, S, `检查点 ${cp} 热 ${i}`)).start);
            turns++;
            await sleep(100);
          }
          points.push({ turns: cp, detail, warm: stats(warm) });
          log(`  ${cp} 轮：详情 p50 ${detail.p50}ms，热启动 p50 ${stats(warm).p50}ms`);
        }
        const p500 = points.at(-1);
        out.n02 = { pass: p500.detail.p50 <= PERF_LIMITS.n02.p50, actual: `500 轮打开 p50 ${p500.detail.p50}ms`, detail: points.map((p) => ({ turns: p.turns, detail: p.detail })) };
        const warms = points.map((p) => p.warm.p50);
        const spread = Math.round((Math.max(...warms) - Math.min(...warms)) * 10) / 10;
        out.n03 = {
          pass: warms.every((x) => x <= PERF_LIMITS.n03.p50) && spread <= PERF_LIMITS.n03.spread,
          actual: `热路径启动 p50：50 轮 ${warms[0]}ms / 200 轮 ${warms[1]}ms / 500 轮 ${warms[2]}ms（相差 ${spread}ms）`,
          detail: points.map((p) => ({ turns: p.turns, warm: p.warm })),
        };
      } finally {
        await done(env);
      }
    }
    if (want.has("n06")) {
      log("N06 并发 50");
      const env = await fresh();
      try {
        const sids = [];
        for (let i = 0; i < 50; i++) sids.push((await env.c.api("/sessions", "POST", { agentId: env.agentId })).id);
        Object.assign(F, { first: 0, gap: 0, parts: 3 });
        for (let i = 0; i < 50; i += 10) await Promise.all(sids.slice(i, i + 10).map((s) => runOnce(env.c, F, s, "第一轮")));
        Object.assign(F, { first: 200, gap: 30, parts: 20 });
        await sleep(1000);
        const tps = [];
        for (let w = 0; w < 3; w++) {
          const t0 = nowMs();
          await Promise.all(sids.map((s, i) => runOnce(env.c, F, s, `并发 50 第 ${w} 波 ${i} [工具]`)));
          tps.push(50 / ((nowMs() - t0) / 1000));
          await sleep(500);
        }
        const mid = [...tps].sort((a, b) => a - b)[1];
        const need = PERF_LIMITS.n06.baseline * PERF_LIMITS.n06.ratio;
        out.n06 = { pass: mid >= need, actual: `吞吐 ${mid.toFixed(1)} 运行/秒（门槛 ≥ ${need.toFixed(1)}，迁移前 ${PERF_LIMITS.n06.baseline}）`, detail: { waves: tps.map((x) => Math.round(x * 10) / 10) } };
      } finally {
        await done(env);
      }
    }
  } finally {
    await fake.close();
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (k) => {
    const i = process.argv.indexOf(k);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const r = await runPerf({ serverJs: arg("--server") ?? "dist/server.js", only: arg("--only")?.split(","), log: (s) => console.error(s) });
  const json = JSON.stringify(r, null, 1);
  if (arg("--out")) writeFileSync(arg("--out"), json);
  console.log(json);
}
