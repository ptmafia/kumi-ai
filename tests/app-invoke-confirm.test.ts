/**
 * 宿主桥 invokeApp 的确认流程（src/features/apps/api.ts）：服务端第一次返回 { confirm } 时弹 Kumi 的确认卡（与界面 tools/call 同一个 confirmTool）；
 * 拒绝 → 抛 403 rejected、不再发请求；允许 → 把（可能改过的）参数放回 args[field]、带 confirmed: true 再发；不需要确认的调用只发一次、不带 confirmed。
 */
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { invokeApp } from "../src/features/apps/api.ts";

type Sent = { url: string; body: any };
const realFetch = globalThis.fetch;
let sent: Sent[] = [];
const respond = (replies: unknown[]) => {
  sent = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    const next = replies.shift();
    return new Response(JSON.stringify(next), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
};
afterEach(() => {
  globalThis.fetch = realFetch;
});
const signal = new AbortController().signal;
const args = { integration: "items", action: "create_item", input: { title: "原标题" } };
const confirmReply = { confirm: { label: "应用 · 平台 · 新建条目", args: { title: "原标题" }, field: "input" } };

test("不需要确认：只发一次，不带 confirmed，返回 value", async () => {
  respond([{ value: { ok: true } }]);
  let asked = 0;
  const v = await invokeApp("res:a1", "integrations.call", { integration: "items", action: "get_item", input: { id: "1" } }, () => {}, signal, async () => (asked++, {}));
  assert.deepEqual(v, { ok: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.confirmed, undefined);
  assert.equal(asked, 0);
});

test("需要确认、使用者拒绝：抛 403 rejected，不再发请求", async () => {
  respond([confirmReply]);
  let req: any = null;
  await assert.rejects(
    invokeApp("res:a1", "integrations.call", args, () => {}, signal, async (r) => ((req = r), null)),
    (e: any) => e.status === 403 && e.code === "rejected",
  );
  assert.equal(req.label, "应用 · 平台 · 新建条目");
  assert.deepEqual(req.args, { title: "原标题" });
  assert.equal(sent.length, 1, "拒绝后没有第二次请求");
});

test("需要确认、使用者改了参数后允许：第二次带 confirmed: true，改过的参数放回 input", async () => {
  respond([confirmReply, { value: { ok: true, status: 201 } }]);
  const v = await invokeApp("res:a1", "integrations.call", args, () => {}, signal, async () => ({ title: "改过的" }));
  assert.deepEqual(v, { ok: true, status: 201 });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].body, { capability: "integrations.call", args: { integration: "items", action: "create_item", input: { title: "改过的" } }, confirmed: true });
  assert.match(sent[1].url, /\/api\/apps\/res%3Aa1\/invoke$/);
});

test("没有确认卡（宿主没给 confirm）：报 confirmation_required，不执行", async () => {
  respond([confirmReply]);
  await assert.rejects(invokeApp("res:a1", "integrations.call", args, () => {}, signal), (e: any) => e.code === "confirmation_required");
  assert.equal(sent.length, 1);
});
