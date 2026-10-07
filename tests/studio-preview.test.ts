/**
 * 项目预览（2026-10-06 用户需求：项目像复杂 artifact 一样有预览环境）。
 *   - planPreview：按项目文件判断怎么跑（静态 index.html / npm build 后静态 / npm start|dev）；
 *   - preview_app 工具：Agent 在会话沙箱里起好服务后，等端口就绪、给出公网预览地址并发 preview_ready；
 *   - 资产预览：已保存的项目 zip 单开一个沙箱解压、按计划启动，返回预览地址。
 * 后端用假 E2B（临时目录 + 本机 bash / python3），预览地址是 http://127.0.0.1:<port>。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { zipSync, strToU8 } from "fflate";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows, eventsOfRun } from "./helpers/db.ts";

await setupTestDb("preview");
after(async () => {
  await teardownTestDb();
});
const { addResource, now, encrypt } = await import("../server/store");
const { planPreview, startAssetPreview, assetPreviewStatus, _resetPreviewsForTests } = await import("../server/studio/preview");
const { storeAssetBytes } = await import("../server/studio/assets");
const { compileTools } = await import("../server/studio/tools");
const { _setE2bBackendForTests, _resetE2bPoolsForTests, prepareSandbox } = await import("../server/studio/sandbox");
const { fakeE2bBackend } = await import("./helpers/fake-e2b");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { StudioToolContext } from "../server/studio/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

const workspaceId = "ws_preview";
await seedWorkspace({ workspaceId, userId: "u_pv", name: "Preview" });
const ctx: Context = { workspaceId, userId: "u_pv", role: "owner" };
const cc = BACKGROUND_CONTEXT;
const agent = await addResource(ctx, "agent", "前端 Agent", {
  description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [], integrationIds: [],
  memoryEnabled: false, memoryWrite: false, artifactEnabled: true, sandboxTools: true, maxTurns: 12, maxTokens: 4096,
  timeoutSeconds: 180, approvalTimeoutSeconds: 300, autoApprove: [], subAgentIds: [], reasoningLevel: "off",
  temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
} as AgentConfig);
const sessionId = "session_pv";
await insertRow("sessions", { id: sessionId, workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_pv", workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
const invocation: AgentHarnessToolInvocation = { invocationId: "inv", operationId: "run_pv", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
const textOf = (r: any) => (r.content as any[]).map((c) => c.text ?? "").join("");
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as any).port;
      s.close(() => resolve(p));
    });
  });
const setMode = (mode: "e2b" | "external") =>
  updateRows("workspaces", { id: workspaceId }, { settings: JSON.stringify(mode === "e2b" ? { sandboxMode: "e2b" } : { sandboxMode: "external", sandboxUrl: "http://127.0.0.1:9/" }), secret: encrypt("k") });

test("planPreview：静态 index.html（根目录 / dist / build / public）、npm build、npm start / dev，找不到入口时报原因", () => {
  assert.deepEqual(planPreview(["index.html", "app.js"]), { kind: "static", dir: "." });
  assert.deepEqual(planPreview(["dist/index.html", "src/main.ts", "package.json"], { scripts: { build: "vite build" } }), { kind: "static", dir: "dist" });
  assert.deepEqual(planPreview(["src/main.ts", "package.json", "index.html"], { scripts: { build: "vite build", dev: "vite" } }), { kind: "build", script: "build" });
  assert.deepEqual(planPreview(["server.js", "package.json"], { scripts: { start: "node server.js" } }), { kind: "start", script: "start" });
  assert.deepEqual(planPreview(["src/App.tsx", "package.json"], { scripts: { dev: "vite" } }), { kind: "start", script: "dev" });
  const none = planPreview(["main.py", "README.md"]);
  assert.equal(none.kind, "none");
  assert.match((none as any).reason, /index\.html|package\.json/);
});

test("preview_app：服务已在会话沙箱里跑起来时，返回预览地址并发 preview_ready；端口没在监听时报错", async () => {
  await setMode("e2b");
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  const port = await freePort();
  try {
    const tc: StudioToolContext = { ctx, agentId: agent.id, runId: "run_pv", sessionId, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent.id], mcpServers: [], mcpConnections: [] };
    const setup = await prepareSandbox(ctx, sessionId, []);
    assert.ok("env" in setup);
    tc.env = setup.env;
    const tool = (await compileTools(tc)).find((t) => t.name === "preview_app");
    assert.ok(tool, "E2B 模式 + 沙箱工具时应编译出 preview_app");
    assert.equal(tc.approvalPolicy.get("preview_app")?.(), false);
    await assert.rejects(tool!.execute("c0", { port, wait_seconds: 1 }, () => {}, tc, invocation, cc), /没有服务|监听/);
    await setup.env.writeFile("/home/user/projects/site/index.html", "<h1>预览</h1>", cc);
    const started = await setup.env.exec(`cd /home/user/projects/site && (nohup python3 -m http.server ${port} --bind 127.0.0.1 > /tmp/pv.log 2>&1 < /dev/null &)`, { timeout: 10 }, cc);
    assert.ok(started.ok, JSON.stringify(started));
    const out = JSON.parse(textOf(await tool!.execute("c1", { port, title: "站点", wait_seconds: 15 }, () => {}, tc, invocation, cc)));
    assert.equal(out.preview, true);
    assert.equal(out.url, `http://127.0.0.1:${port}/`);
    const html = await (await fetch(out.url)).text();
    assert.match(html, /预览/);
    const ev = (await eventsOfRun("run_pv")).find((e: any) => e.type === "preview_ready");
    assert.ok(ev, "应发 preview_ready");
    assert.equal(JSON.parse(ev!.data).url, out.url);
    await setup.env.exec(`pkill -f "http.server ${port}" || true`, { timeout: 10 }, cc);

  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
});

test("preview_app：开发服务器按主机名拦截公网访问（Vite 6 的 allowedHosts）时报错并给出改法，而不是给出打不开的预览", async () => {
  await setMode("e2b");
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  const port = await freePort();
  try {
    const tc: StudioToolContext = { ctx, agentId: agent.id, runId: "run_pv", sessionId, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent.id], mcpServers: [], mcpConnections: [] };
    const setup = await prepareSandbox(ctx, sessionId, []);
    assert.ok("env" in setup);
    tc.env = setup.env;
    const tool = (await compileTools(tc)).find((t) => t.name === "preview_app")!;
    // 只放行 localhost 的服务（与 Vite 一样：其他主机名回 403「Blocked request ... allowedHosts」）
    const server = `import http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get('Host','').startswith('localhost'):
            self.send_response(200); self.end_headers(); self.wfile.write(b'ok'); return
        self.send_response(403); self.end_headers()
        self.wfile.write(b'Blocked request. This host ("x") is not allowed. To allow this host, add "x" to preview.allowedHosts in vite.config.js.')
http.server.HTTPServer(('127.0.0.1', ${port}), H).serve_forever()
`;
    await setup.env.writeFile("/home/user/blocker.py", server, cc);
    const started = await setup.env.exec(`(nohup python3 /home/user/blocker.py > /tmp/blk.log 2>&1 < /dev/null &)`, { timeout: 10 }, cc);
    assert.ok(started.ok, JSON.stringify(started));
    await assert.rejects(tool.execute("c2", { port, wait_seconds: 15 }, () => {}, tc, invocation, cc), (e: any) => /allowedHosts/.test(e.message) && /vite\.config/.test(e.message));
    await setup.env.exec(`pkill -f "blocker.py" || true`, { timeout: 10 }, cc);
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
});

test("资产预览：静态站点项目 zip → 单开沙箱解压、启动静态服务，状态从 starting 到 ready 并给出地址；同一资产重复启动复用", async () => {
  await setMode("e2b");
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  const port = await freePort();
  try {
    const zip = zipSync({ "site/index.html": strToU8("<h1>资产里的站点</h1>"), "site/app.js": strToU8("console.log(1)") });
    const sha = await storeAssetBytes(ctx, zip);
    const asset = await addResource(ctx, "artifact", "site.zip", { format: "file", content: "", fileName: "site.zip", mimeType: "application/zip", size: zip.byteLength, sha, entries: [{ path: "index.html", size: 1 }, { path: "app.js", size: 1 }], description: "", agentId: "", sessionId: "" });
    const first = await startAssetPreview(ctx, asset.id, { port });
    assert.ok(first.status === "starting" || first.status === "ready", JSON.stringify(first));
    let s = first;
    const t0 = Date.now();
    while (s.status === "starting" && Date.now() - t0 < 20_000) {
      await new Promise((r) => setTimeout(r, 200));
      s = await assetPreviewStatus(ctx, asset.id);
    }
    assert.equal(s.status, "ready", JSON.stringify(s));
    assert.equal(s.url, `http://127.0.0.1:${port}/`);
    assert.match(await (await fetch(s.url!)).text(), /资产里的站点/);
    const again = await startAssetPreview(ctx, asset.id, { port });
    assert.equal(again.url, s.url);
    assert.equal(backend.created.length, 1, "同一资产复用同一个预览沙箱");
    const sb = backend.created[0];
    await sb.commands.run(`pkill -f "http.server ${port}" || true`);
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
    _resetPreviewsForTests();
  }
});

test("资产预览：非 zip 资产、找不到入口的项目、没配置执行服务都给出明确原因", async () => {
  await setMode("e2b");
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const pdfSha = await storeAssetBytes(ctx, strToU8("%PDF"));
    const pdf = await addResource(ctx, "artifact", "a.pdf", { format: "file", content: "", fileName: "a.pdf", mimeType: "application/pdf", size: 4, sha: pdfSha, description: "", agentId: "", sessionId: "" });
    await assert.rejects(startAssetPreview(ctx, pdf.id), /项目包/);
    const zip = zipSync({ "py/main.py": strToU8("print(1)") });
    const sha = await storeAssetBytes(ctx, zip);
    const py = await addResource(ctx, "artifact", "py.zip", { format: "file", content: "", fileName: "py.zip", mimeType: "application/zip", size: zip.byteLength, sha, entries: [{ path: "main.py", size: 8 }], description: "", agentId: "", sessionId: "" });
    let s = await startAssetPreview(ctx, py.id);
    const t0 = Date.now();
    while (s.status === "starting" && Date.now() - t0 < 10_000) {
      await new Promise((r) => setTimeout(r, 100));
      s = await assetPreviewStatus(ctx, py.id);
    }
    assert.equal(s.status, "failed");
    assert.match(String(s.error), /index\.html|package\.json/);
    await updateRows("workspaces", { id: workspaceId }, { settings: "{}", secret: null });
    await assert.rejects(startAssetPreview(ctx, py.id), /执行服务|E2B|Cloudflare/);
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
    _resetPreviewsForTests();
  }
});

test("preview_app：自建 / Cloudflare 执行服务通过 /env/expose 拿预览地址（本地执行器给 http://127.0.0.1:<port>/）", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
  process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
  process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
  const exec = createLocalExecutor({ rootDir: mkdtempSync(join(tmpdir(), "pv-local-")), authToken: "tok" });
  await new Promise<void>((r) => exec.listen(0, "127.0.0.1", r));
  const port = await freePort();
  try {
    process.env.CF_SANDBOX_URL = `http://127.0.0.1:${(exec.address() as any).port}/`;
    process.env.CF_SANDBOX_TOKEN = "tok";
    await updateRows("workspaces", { id: workspaceId }, { settings: JSON.stringify({ sandboxMode: "cloudflare" }), secret: null });
    const tc: StudioToolContext = { ctx, agentId: agent.id, runId: "run_pv", sessionId, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent.id], mcpServers: [], mcpConnections: [] };
    const setup = await prepareSandbox(ctx, sessionId, []);
    assert.ok("env" in setup, JSON.stringify(setup));
    tc.env = setup.env;
    await setup.env.writeFile("site/index.html", "<h1>本地桥</h1>", cc);
    const st = await setup.env.exec(`cd site && (nohup python3 -m http.server ${port} --bind 127.0.0.1 > /dev/null 2>&1 < /dev/null &)`, { timeout: 10 }, cc);
    assert.ok(st.ok, JSON.stringify(st));
    const tool = (await compileTools(tc)).find((t) => t.name === "preview_app");
    assert.ok(tool, "Cloudflare 模式也应编译出 preview_app");
    const out = JSON.parse(textOf(await tool!.execute("c9", { port, wait_seconds: 15 }, () => {}, tc, invocation, cc)));
    assert.equal(out.url, `http://127.0.0.1:${port}/`);
    assert.match(await (await fetch(out.url)).text(), /本地桥/);
    await setup.env.exec(`pkill -f "http.server ${port}" || true`, { timeout: 10 }, cc);
    await setup.env.close();
  } finally {
    delete process.env.CF_SANDBOX_URL;
    delete process.env.CF_SANDBOX_TOKEN;
    await new Promise<void>((r) => exec.close(() => r()));
  }
});
