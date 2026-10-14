/**
 * 稳定性 P1-2（/tmp/stab-3008 report）：预览开着约 2 分钟就被回收、心跳续不住；回收后每次心跳都拉起一个空容器；
 * 「重新打开预览」后 Kumi 凭记忆重写了源码。服务端：
 *   - 心跳先调执行器的 /env/keepalive（续期，不新建容器）：gone → recycled，且不再 /env/open（open 会拉起空容器）；
 *   - 旧执行器（没有 keepalive，404）：记住「不支持」（不每次先 404），退回旧探测；探测到回收后对这个预览记住结果，
 *     后续心跳不再探测（旧执行器上任何探测都会拉起容器）；Kumi 重新 preview_app 后清掉；
 *   - preview_app 时把项目源码存一份快照（凭据里带快照）；回收后「重新打开预览」先 POST /apps/preview/restore
 *     把源码从快照还原到原目录（项目还在就不动），再请 Kumi 重启服务。
 * 执行器：本地执行器（sandbox/local-executor，新协议）前面加一层记录 / 改写的代理，模拟回收与旧执行器。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("preview-keepalive");
const { createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
const { resetSandboxCapabilityCache } = await import("../server/engine/sandbox-env");
const { keepaliveSandbox, resetKeepaliveCache } = await import("../server/engine/sandbox-keepalive.ts");

const rootDir = mkdtempSync(join(tmpdir(), "kumi-preview-keepalive-"));
const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  after(() => new Promise<void>((r) => s.close(() => r())));
  return `http://127.0.0.1:${(s.address() as { port: number }).port}/`;
};
const realBase = await listen(createLocalExecutor({ rootDir, authToken: "tok" }));

/** 代理：记录路径；legacy = 旧版执行器（没有 /env/keepalive，回 404）；gone = 容器已回收（keepalive 回 gone） */
const mode = { legacy: false, gone: false };
const seen: string[] = [];
const proxyBase = await listen(
  createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const path = (req.url || "/").split("?")[0];
      seen.push(path);
      if (path === "/env/keepalive" && (mode.legacy || mode.gone)) {
        res.writeHead(mode.legacy ? 404 : 200, { "content-type": "application/json" });
        return res.end(JSON.stringify(mode.legacy ? { error: "envId 不存在" } : { status: "gone", timeoutApplied: false }));
      }
      const u = new URL(path, realBase);
      const p = httpRequest(u, { method: req.method, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode || 500, r.headers);
        r.pipe(res);
      });
      p.on("error", (e) => {
        res.writeHead(502);
        res.end(String(e));
      });
      p.end(Buffer.concat(chunks));
    });
  }),
);
process.env.CF_SANDBOX_URL = proxyBase;
process.env.CF_SANDBOX_TOKEN = "tok";

const model = await startScriptedModel();
const app = await startApp();
const pids: number[] = [];
after(async () => {
  for (const p of pids) {
    try {
      process.kill(p);
    } catch {
      /* 已退出 */
    }
  }
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const boot = (await app.request("/bootstrap")).body;
const ws: string = boot.workspace.id;
assert.equal((await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-keepalive", contextWindow: 32000, maxRetries: 0 }, secret: "k" })).status, 201);

const MANIFEST = { manifestVersion: 2, name: "保活测试", permissions: ["user.read"] };
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createNetServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });

/** 会话里放一个小项目、由模型起静态服务并 preview_app；返回状态凭据与项目目录 */
async function openPreview() {
  resetSandboxCapabilityCache();
  resetKeepaliveCache();
  assert.equal((await app.request("/settings/assistant", "PUT", { permissions: { approval: "sandbox" } })).status, 200);
  const s = await app.request("/sessions", "POST", { approvalMode: "sandbox" });
  assert.equal(s.status, 201, s.text);
  const sessionId: string = s.body.id;
  const proj = join(rootDir, ws, sessionId, "projects", "board");
  mkdirSync(join(proj, "src"), { recursive: true });
  mkdirSync(join(proj, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(proj, "kumi-app.json"), JSON.stringify(MANIFEST));
  writeFileSync(join(proj, "index.html"), "<!doctype html><title>保活测试</title><p>v1</p>");
  writeFileSync(join(proj, "src", "main.js"), "console.log('main')\n");
  writeFileSync(join(proj, ".env"), "SECRET=1\n");
  writeFileSync(join(proj, "node_modules", "dep", "index.js"), "module.exports = 1\n");
  const port = await freePort();
  const steps = [
    { name: "bash", args: { command: `cd projects/board && (nohup python3 -m http.server ${port} --bind 0.0.0.0 > ../pv.log 2>&1 < /dev/null & echo $! > ../pv.pid)` } },
    { name: "preview_app", args: { port, title: "保活测试", wait_seconds: 15, project: "projects/board" } },
  ];
  const results: string[] = [];
  model.setScript("kumi-keepalive", (i) => {
    if (!/起预览/.test(i.lastUser)) return { text: "标题" };
    const n = i.toolResults.length;
    results.splice(0, results.length, ...i.toolResults.map((r) => r.content));
    if (n < steps.length) return { calls: [{ id: `c${n}`, ...steps[n] }] };
    return { text: "预览好了" };
  });
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "起预览" });
  assert.equal(r.status, 201, r.text);
  const run = await app.waitRun(r.body.runId);
  const pidFile = join(rootDir, ws, sessionId, "projects", "pv.pid");
  if (existsSync(pidFile)) pids.push(Number(readFileSync(pidFile, "utf8").trim()));
  assert.equal(run.status, "completed", JSON.stringify(run) + results.join("\n"));
  const { eventsOfRun } = await import("./helpers/db.ts");
  const finished = (await eventsOfRun(r.body.runId, "tool_finished")).map((e: any) => JSON.parse(e.data)).find((d: any) => d.name === "preview_app" || d.name === "预览应用");
  const handle: string = finished?.result?.details?.previewStatus?.handle;
  assert.match(String(handle), /^kpv1\./, JSON.stringify(finished));
  return { sessionId, handle, proj, resultText: results[1] ?? "" };
}

const status = (handle: string) => app.request("/apps/preview/status", "POST", { handle });
const restore = (handle: string) => app.request("/apps/preview/restore", "POST", { handle });

test("keepaliveSandbox：新执行器 alive / gone；旧执行器 404 → unsupported 并缓存（不每次先 404）；5xx 抛错", async () => {
  resetKeepaliveCache();
  mode.legacy = false;
  mode.gone = false;
  const o = { baseUrl: proxyBase, token: "tok", key: `${ws}/k1` };
  // 本地执行器：还没 open 过、目录也不存在 → gone
  assert.equal(await keepaliveSandbox(o), "gone");
  mode.gone = true;
  assert.equal(await keepaliveSandbox(o), "gone");
  mode.gone = false;
  mode.legacy = true;
  seen.length = 0;
  assert.equal(await keepaliveSandbox(o), "unsupported");
  assert.equal(await keepaliveSandbox(o), "unsupported");
  assert.deepEqual(seen, ["/env/keepalive"], "不支持记住了：第二次不再请求");
  mode.legacy = false;
  resetKeepaliveCache();
  const bad = await listen(
    createServer((_q, s) => {
      s.writeHead(503);
      s.end("{}");
    }),
  );
  await assert.rejects(keepaliveSandbox({ ...o, baseUrl: bad }));
});

test("心跳：先续期；容器已回收（gone）→ recycled，且不再 /env/open（不拉起空容器）", { timeout: 120_000 }, async () => {
  mode.legacy = false;
  mode.gone = false;
  const p = await openPreview();
  seen.length = 0;
  const live = await status(p.handle);
  assert.equal(live.status, 200, live.text);
  assert.deepEqual(live.body, { alive: true });
  assert.equal(seen[0], "/env/keepalive", "心跳第一步是续期");
  mode.gone = true;
  seen.length = 0;
  for (let i = 0; i < 3; i++) assert.deepEqual((await status(p.handle)).body, { alive: false, reason: "recycled" });
  assert.deepEqual(seen, ["/env/keepalive", "/env/keepalive", "/env/keepalive"], "回收后只续期探测，不 open / 不读文件");
  mode.gone = false;
});

test("旧执行器：退回旧探测；探测到回收后记住，后续心跳不再碰执行器；Kumi 重新 preview_app 后恢复探测", { timeout: 120_000 }, async () => {
  mode.legacy = false;
  mode.gone = false;
  const p = await openPreview();
  mode.legacy = true;
  seen.length = 0;
  assert.deepEqual((await status(p.handle)).body, { alive: true }, "旧执行器上预览还在时照常报 alive");
  assert.ok(seen.includes("/env/open"), "旧执行器退回旧探测");
  // 回收：项目目录没了
  rmSync(p.proj, { recursive: true, force: true });
  assert.deepEqual((await status(p.handle)).body, { alive: false, reason: "recycled" });
  seen.length = 0;
  for (let i = 0; i < 3; i++) assert.deepEqual((await status(p.handle)).body, { alive: false, reason: "recycled" });
  assert.deepEqual(seen, [], "记住了回收：不再续期（已知不支持）也不再探测（旧执行器上探测会拉起空容器）");
  // Kumi 在这个会话里重新 preview_app（签新凭据）：记住的回收作废，重新探测
  const { previewHandle } = await import("../server/engine/apps/preview-app.ts");
  previewHandle({ workspaceId: ws, userId: boot.user.id, role: "owner" } as any, { sessionId: p.sessionId, dir: "", bindings: {} });
  seen.length = 0;
  await status(p.handle);
  assert.ok((seen as string[]).includes("/env/open"), "重新预览后恢复探测：" + seen.join(","));
  mode.legacy = false;
});

test("回收后恢复：preview_app 存了源码快照（不含依赖目录与 .env）；restore 把源码还原到原目录；项目还在时不动", { timeout: 120_000 }, async () => {
  mode.legacy = false;
  mode.gone = false;
  const p = await openPreview();
  assert.match(p.resultText, /快照/, "工具结果告诉模型源码存了快照、回收后会从快照恢复");
  // 项目还在：不动
  const present = await restore(p.handle);
  assert.equal(present.status, 200, present.text);
  assert.deepEqual(present.body, { restored: false, reason: "present" });
  // 执行环境被回收：磁盘是空的
  rmSync(p.proj, { recursive: true, force: true });
  const r = await restore(p.handle);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.restored, true);
  assert.ok(r.body.files >= 3, JSON.stringify(r.body));
  assert.equal(readFileSync(join(p.proj, "index.html"), "utf8"), "<!doctype html><title>保活测试</title><p>v1</p>");
  assert.equal(readFileSync(join(p.proj, "src", "main.js"), "utf8"), "console.log('main')\n");
  assert.deepEqual(JSON.parse(readFileSync(join(p.proj, "kumi-app.json"), "utf8")), MANIFEST);
  assert.equal(existsSync(join(p.proj, ".env")), false, "快照不带 .env");
  assert.equal(existsSync(join(p.proj, "node_modules")), false, "快照不带依赖目录");
  // 只给发起人
  const member = await app.addMember("editor");
  assert.equal((await app.request("/apps/preview/restore", "POST", { handle: p.handle }, member)).status, 403);
  assert.equal((await restore("kpv1.bad.sig")).status, 400);
});
