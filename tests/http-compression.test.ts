/**
 * 传输压缩（规模化审查 S-80）：JSON 接口与静态资源按 Accept-Encoding 用 br / gzip 压缩（≥ 1KB 才压），带 Vary: Accept-Encoding；
 * SSE 事件流不压缩（压缩会把事件攒在缓冲里，前端收不到实时进度）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http, { createServer, type Server } from "node:http";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("http-compression");
const { handleApi } = await import("../server/api.ts");
const { serveStatic } = await import("../server/http-static.ts");
const root = mkdtempSync(join(tmpdir(), "static-gz-"));
mkdirSync(join(root, "assets"));
writeFileSync(join(root, "index.html"), "<h1>app</h1>");
const BIG_JS = "console.log('kumi');\n".repeat(2000);
writeFileSync(join(root, "assets", "app-1.js"), BIG_JS);
writeFileSync(join(root, "assets", "tiny-1.js"), "1");
const app: Server = createServer((req, res) => (req.url?.startsWith("/api/") ? void handleApi(req, res) : serveStatic(req, res, root)));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const port = (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  rmSync(root, { recursive: true, force: true });
  await teardownTestDb();
});
const { sha, addResource } = await import("../server/store");
const { defaultAgent } = await import("../shared/types");
const ws = "ws_gzip";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_gz", name: "GZ" });
await insertRow("auth_sessions", { token: sha("tok_gz"), userId: "u_gz", expiresAt: Date.now() + 3600_000 });
for (let i = 0; i < 20; i++) await addResource(owner, "agent", "Agent " + i, { ...defaultAgent, providerId: "demo", description: "描述".repeat(40) });

/** 原始响应（不自动解压），读完整个 body，或者读到第一块就停（SSE） */
function raw(path: string, encoding: string | null, o: { firstChunk?: boolean } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path, headers: { cookie: "kumi_session=tok_gz", "x-workspace-id": ws, ...(encoding ? { "accept-encoding": encoding } : {}) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => {
          chunks.push(c);
          if (o.firstChunk) {
            req.destroy();
            resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) });
          }
        });
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on("error", (e) => (o.firstChunk ? undefined : reject(e)));
    req.end();
  });
}

test("JSON 接口：br 优先，其次 gzip；不支持就不压；都带 Vary", async () => {
  const br = await raw("/api/bootstrap", "gzip, deflate, br");
  assert.equal(br.status, 200);
  assert.equal(br.headers["content-encoding"], "br");
  assert.match(String(br.headers.vary), /Accept-Encoding/i);
  const boot = JSON.parse(brotliDecompressSync(br.body).toString());
  assert.equal(boot.workspace.id, ws);
  const gz = await raw("/api/bootstrap", "gzip");
  assert.equal(gz.headers["content-encoding"], "gzip");
  assert.equal(JSON.parse(gunzipSync(gz.body).toString()).workspace.id, ws);
  const plain = await raw("/api/bootstrap", null);
  assert.equal(plain.headers["content-encoding"], undefined);
  assert.equal(JSON.parse(plain.body.toString()).workspace.id, ws);
  assert.ok(br.body.length < plain.body.length / 3, `${br.body.length} vs ${plain.body.length}`);
});

test("小响应（< 1KB）不压缩", async () => {
  const r = await raw("/api/sessions/active", "br, gzip");
  assert.equal(r.status, 200);
  assert.equal(r.headers["content-encoding"], undefined);
});

test("SSE 事件流不压缩", async () => {
  const { createSession } = await import("../server/engine/sessions.ts");
  const agentId = (await addResource(owner, "agent", "SSE", { ...defaultAgent, providerId: "demo" })).id;
  const s = await createSession(owner, agentId, "x");
  await insertRow("runs", { id: "run_sse", workspaceId: ws, sessionId: s.id, status: "completed", mode: "demo", snapshot: "{}", createdAt: Date.now() });
  const r = await raw("/api/runs/run_sse/events", "br, gzip", { firstChunk: true });
  assert.equal(r.status, 200);
  assert.match(String(r.headers["content-type"]), /text\/event-stream/);
  assert.equal(r.headers["content-encoding"], undefined);
});

test("静态资源：大的 JS 按 br / gzip 压缩并带 Vary；小文件不压；内容不变", async () => {
  const br = await raw("/assets/app-1.js", "br");
  assert.equal(br.headers["content-encoding"], "br");
  assert.match(String(br.headers.vary), /Accept-Encoding/i);
  assert.match(String(br.headers["cache-control"]), /immutable/);
  assert.equal(brotliDecompressSync(br.body).toString(), BIG_JS);
  const gz = await raw("/assets/app-1.js", "gzip");
  assert.equal(gz.headers["content-encoding"], "gzip");
  assert.equal(gunzipSync(gz.body).toString(), BIG_JS);
  assert.equal((await raw("/assets/app-1.js", null)).body.toString(), BIG_JS);
  assert.equal((await raw("/assets/tiny-1.js", "br")).headers["content-encoding"], undefined);
});
