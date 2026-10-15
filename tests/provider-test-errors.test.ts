/**
 * 稳定性反馈 2026-10-14 I7：模型连接「测试」失败时把上游原文（401 JSON、网关的 HTML 页、模型不存在）直接给人看，
 * 露出服务商名与 HTML、动辄两三百字。改成：错误是一句人话（指出该改哪一项），原文去标签、脱敏、截断后进 details.detail
 * （界面「详情」里可展开）与服务端日志；details.kind 给程序判断类别。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

// 假上游：按 Bearer 决定回什么（照审查记录里的三种原文）
const HTML502 = "<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>openresty/1.21 upstream deepseek-gw-03.internal:8443</center></body></html>";
const upstream = createServer(async (req, res) => {
  for await (const _ of req);
  const key = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
  if (key === "sk-401") {
    res.writeHead(401, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: { message: "Incorrect API key provided: sk-401. You can find your API key at https://platform.openai.com/account/api-keys.", type: "invalid_request_error", code: "invalid_api_key" } }));
  }
  if (key === "sk-502") {
    res.writeHead(502, { "content-type": "text/html" });
    return res.end(HTML502);
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { message: "The model `gpt-9-ultra` does not exist or you do not have access to it.", type: "invalid_request_error", code: "model_not_found" } }));
});
await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
const upstreamUrl = `http://127.0.0.1:${(upstream.address() as any).port}/v1`;

await setupTestDb("provider-test-errors");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  upstream.close();
  await teardownTestDb();
});
const ws = "ws_provider_err";
const { sha } = await import("../server/store");
await seedWorkspace({ workspaceId: ws, userId: "u_pe_owner", name: "PE" });
await insertRow("auth_sessions", { token: sha("tok_pe"), userId: "u_pe_owner", expiresAt: Date.now() + 3600_000 });
const call = async (path: string, body: unknown, lang = "zh") => {
  const r = await fetch(base + "/api" + path, { method: "POST", headers: { cookie: "kumi_session=tok_pe", "x-workspace-id": ws, "content-type": "application/json", origin: base, "accept-language": lang }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const data = (over: Record<string, unknown> = {}) => ({ protocol: "openai", baseUrl: upstreamUrl, model: "gpt-9-ultra", contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0, ...over });
const LEAK = /openai|deepseek|openresty|Incorrect API key|does not exist|<html|<\/|invalid_request_error|\{"/i;

for (const [label, secret, human, kind] of [
  ["401 密钥错", "sk-401", /API Key/, "auth"],
  ["502 网关 HTML 页", "sk-502", /网关.*502|502.*网关/, "gateway"],
  ["模型不存在", "sk-404", /模型 ID/, "model"],
] as const) {
  test(`测试失败（${label}）：人话、不露原文与厂商名；原文去标签后进 details.detail`, async () => {
    const r = await call("/providers/test", { kind: "provider", name: label, data: data(), secret });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    const err: string = r.body.error;
    assert.match(err, human);
    assert.doesNotMatch(err, LEAK, err);
    assert.ok(err.length <= 80, `太长：${err.length} 字 ${err}`);
    assert.equal(r.body.code, "provider_test_failed");
    assert.equal(r.body.details?.kind, kind);
    const detail: string = r.body.details?.detail ?? "";
    assert.ok(detail.length > 0 && detail.length <= 300, detail);
    assert.doesNotMatch(detail, /<[a-z/]/i, "详情里不该有 HTML 标签");
    assert.doesNotMatch(detail, /sk-401/, "详情里的密钥要脱敏");
  });
}

test("测试失败：英文界面也是人话", async () => {
  const r = await call("/providers/test", { kind: "provider", name: "en", data: data(), secret: "sk-401" }, "en");
  assert.equal(r.status, 400);
  assert.match(r.body.error, /API key/i);
  assert.doesNotMatch(r.body.error, /[一-鿿]/);
});

test("连不上：说连不上，不露英文原文", async () => {
  const r = await call("/providers/test", { kind: "provider", name: "down", data: data({ baseUrl: "http://127.0.0.1:9/v1" }), secret: "sk-x" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /连不上模型服务/);
  assert.equal(r.body.details?.kind, "network");
});

test("providerTestErrorView / errorDetailText：分类与清洗", async () => {
  const { providerTestErrorView, errorDetailText } = await import("../shared/run-error.ts");
  assert.equal(providerTestErrorView("Connection error.")?.kind, "network");
  assert.equal(providerTestErrorView("Request timed out.")?.kind, "timeout");
  assert.equal(providerTestErrorView("429 Too Many Requests")?.kind, "rate");
  assert.equal(providerTestErrorView('402: {"error":"insufficient_quota"}')?.kind, "quota");
  assert.equal(providerTestErrorView("这个地址在本地或内网，不能直接访问。"), null, "Kumi 自己的中文提示照原样");
  assert.equal(errorDetailText("502 " + HTML502).includes("<"), false);
  assert.ok(errorDetailText("x".repeat(1000)).length <= 300);
});

test("界面：testFailureText 只包一层人话，不再拼「请检查 Base URL…」长尾", async () => {
  const { testFailureText } = await import("../src/features/settings/providers/providerForm.ts");
  assert.equal(testFailureText("模型服务不认这个模型 ID"), "连接测试失败：模型服务不认这个模型 ID");
});
