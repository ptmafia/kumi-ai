/** 能力清单与调用管线（spec 2026-10-06 §4.2）：user / data / assets。agents.chat 见 apps-agents-chat.test.ts。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRows } from "./helpers/db.ts";

process.env.APP_DATA_MAX_BYTES = "4096";
process.env.APP_INVOKE_PER_MINUTE = "30";
await setupTestDb("apps-capabilities");
const { startAppsPlatform, addMember, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
after(async () => {
  await platform.close();
  await teardownTestDb();
});
const { addResource } = await import("../server/store");
const apps = await import("../server/engine/apps/installs");
const { invokeCapability, capabilityNames, _resetInvokeRateForTests } = await import("../server/engine/apps/capabilities");

const workspaceId = "ws_apps_cap";
const { ctx: a } = await seedWorkspace({ workspaceId, userId: "u_cap_a", name: "Cap" });
const b = await addMember(workspaceId, "u_cap_b");
const viewer = await addMember(workspaceId, "u_cap_v", "viewer");

const ALL = ["user.read", "data.user", "data.shared", "assets.read", "assets.write"];
async function sharedApp(name: string, permissions = ALL) {
  const app = await publishTestApp(a, name, { permissions });
  const ref = apps.refOf(app.id);
  await apps.setVisibility(a, ref, "workspace");
  return ref;
}
const call = (ctx: any, ref: string, cap: string, args: unknown = {}) => invokeCapability(ctx, ref as any, cap, args, () => {});

test("注册了 v1 能力", () => {
  for (const n of ["user.get", "data.get", "data.set", "data.list", "data.delete", "assets.list", "assets.search", "assets.read", "assets.query", "assets.file", "assets.save"]) assert.ok(capabilityNames().includes(n), n);
});

test("未知能力 400；未安装 403；缺权限 403（说明缺哪个）", async () => {
  const ref = await sharedApp("cap-gates", ["data.user"]);
  await assert.rejects(call(b, ref, "nope.nope"), (e: any) => e.status === 400);
  await assert.rejects(call(b, ref, "data.get", { scope: "user", key: "k" }), (e: any) => e.status === 403 && /安装/.test(e.message));
  await apps.install(b, ref, {});
  assert.equal(await call(b, ref, "data.get", { scope: "user", key: "k" }), null);
  await assert.rejects(call(b, ref, "user.get"), (e: any) => e.status === 403 && /读取你的名字/.test(e.message));
  await assert.rejects(call(b, ref, "data.get", { bad: true }), (e: any) => e.status === 400);
});

test("user.get：名字、空间、角色，不给邮箱", async () => {
  const ref = await sharedApp("cap-user");
  await apps.install(b, ref, {});
  const me: any = await call(b, ref, "user.get");
  assert.deepEqual(me.user, { id: "u_cap_b", name: "u_cap_b" });
  assert.equal(me.workspace.id, workspaceId);
  assert.equal(me.role, "editor");
  assert.ok(!JSON.stringify(me).includes("@"));
});

test("data：user 按人隔离、shared 全空间共享；list / delete；超单值与总量上限 413", async () => {
  const ref = await sharedApp("cap-data");
  await apps.install(a, ref, {});
  await apps.install(b, ref, {});
  await call(a, ref, "data.set", { scope: "user", key: "note", value: { text: "A 的" } });
  await call(b, ref, "data.set", { scope: "user", key: "note", value: { text: "B 的" } });
  await call(a, ref, "data.set", { scope: "shared", key: "board", value: [1, 2] });
  assert.deepEqual(await call(a, ref, "data.get", { scope: "user", key: "note" }), { text: "A 的" });
  assert.deepEqual(await call(b, ref, "data.get", { scope: "user", key: "note" }), { text: "B 的" });
  assert.deepEqual(await call(b, ref, "data.get", { scope: "shared", key: "board" }), [1, 2]);
  assert.deepEqual(await call(a, ref, "data.list", { scope: "user" }), [{ key: "note", size: Buffer.byteLength(JSON.stringify({ text: "A 的" })) }]);
  await call(a, ref, "data.delete", { scope: "user", key: "note" });
  assert.equal(await call(a, ref, "data.get", { scope: "user", key: "note" }), null);
  await assert.rejects(call(a, ref, "data.set", { scope: "user", key: "big", value: "x".repeat(5000) }), (e: any) => e.status === 413);
  for (let i = 0; i < 3; i++) await call(a, ref, "data.set", { scope: "shared", key: `k${i}`, value: "y".repeat(1200) });
  await assert.rejects(call(a, ref, "data.set", { scope: "shared", key: "k9", value: "y".repeat(1200) }), (e: any) => e.status === 413 && /总量/.test(e.message));
  await assert.rejects(call(a, ref, "data.set", { scope: "user", key: "z".repeat(201), value: 1 }), (e: any) => e.status === 400);
});

test("assets：list / read 只看得到可见资产；save 存成新资产；查看者不能 save", async () => {
  const ref = await sharedApp("cap-assets");
  await apps.install(b, ref, {});
  await apps.install(viewer, ref, {});
  const page = await addResource(a, "artifact", "周报", { format: "html", content: "<h1>周报</h1>", description: "", agentId: "", sessionId: "" });
  // 资产模型：新页面默认私有，分享给全体成员后别人（以及以别人身份运行的应用）才看得到
  await (await import("../server/assets/repo")).shareAsset(a, page.id, { visibility: "view" });
  const privateApp = await publishTestApp(a, "cap-private");
  const list: any[] = (await call(b, ref, "assets.list")) as any[];
  assert.ok(list.some((x) => x.id === page.id && x.format === "html"));
  assert.ok(!list.some((x) => x.id === privateApp.id));
  assert.deepEqual(await call(b, ref, "assets.file", { id: page.id }), { id: page.id, name: "周报", format: "html", content: "<h1>周报</h1>" });
  assert.equal(((await call(b, ref, "assets.read", { id: page.id })) as any).content, "# 周报", "assets.read 与 Agent 的 read_reference 一样，页面转成文本");
  await assert.rejects(call(b, ref, "assets.file", { id: privateApp.id }), (e: any) => e.status === 404);
  await assert.rejects(call(b, ref, "assets.read", { id: privateApp.id }), (e: any) => e.status === 404);
  const saved: any = await call(b, ref, "assets.save", { name: "结果", html: "<p>ok</p>" });
  assert.ok(saved.id);
  const file: any = await call(b, ref, "assets.save", { name: "数据.csv", file: { mimeType: "text/csv", base64: Buffer.from("a,b").toString("base64") } });
  assert.equal(((await call(b, ref, "assets.file", { id: file.id })) as any).base64, Buffer.from("a,b").toString("base64"));
  await assert.rejects(call(viewer, ref, "assets.save", { name: "x", html: "<p/>" }), (e: any) => e.status === 403 && /查看/.test(e.message));
});

test("取消分享后安装者调用被拒（说明原因）；作者照常", async () => {
  const ref = await sharedApp("cap-unshare", ["data.user"]);
  await apps.install(b, ref, {});
  await apps.install(a, ref, {});
  await apps.setVisibility(a, ref as any, "private");
  await assert.rejects(call(b, ref, "data.get", { scope: "user", key: "k" }), (e: any) => e.status === 403 && /不再分享/.test(e.message));
  assert.equal(await call(a, ref, "data.get", { scope: "user", key: "k" }), null);
});

test("速率限制 429（只读调用不写审计，见下一条）", async () => {
  await _resetInvokeRateForTests();
  const ref = await sharedApp("cap-rate", ["data.user"]);
  await apps.install(b, ref, {});
  for (let i = 0; i < 30; i++) await call(b, ref, "data.get", { scope: "user", key: "k" });
  await assert.rejects(call(b, ref, "data.get", { scope: "user", key: "k" }), (e: any) => e.status === 429);
});

test("并发：同一个 key 同时首写不报 500；同一个人同时安装两次不报 500", async () => {
  const ref = await sharedApp("cap-concurrent", ["data.user"]);
  const results = await Promise.allSettled([apps.install(b, ref as any, {}), apps.install(b, ref as any, {})]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "fulfilled"]);
  const writes = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => call(b, ref, "data.set", { scope: "user", key: "same", value: i })));
  assert.ok(writes.every((w) => w.status === "fulfilled"), JSON.stringify(writes.filter((w) => w.status === "rejected")));
});

test("审计只记有副作用的调用与被拒的调用（只读调用不刷审计表）", async () => {
  await _resetInvokeRateForTests();
  const ref = await sharedApp("cap-audit", ["data.user"]);
  await apps.install(b, ref as any, {});
  for (let i = 0; i < 5; i++) await call(b, ref, "data.get", { scope: "user", key: "k" });
  await call(b, ref, "data.set", { scope: "user", key: "k", value: 1 });
  await assert.rejects(call(b, ref, "user.get"));
  const rows = await findRows("audit", { action: "app.invoke", target: ref });
  assert.deepEqual(rows.map((r: any) => JSON.parse(r.detail).capability).sort(), ["data.set", "user.get"]);
});

test("assets.save 走资产的统一校验：名字长度与正文上限与其他入口一致", async () => {
  const ref = await sharedApp("cap-save-validate");
  await apps.install(b, ref as any, {});
  await assert.rejects(call(b, ref, "assets.save", { name: "x".repeat(121), html: "<p/>" }), (e: any) => e.status === 400);
});

test("分享到空间需要编辑权限：作者被降为查看者后不能分享出去", async () => {
  const app = await publishTestApp(b, "demoted-author");
  await assert.rejects(apps.setVisibility({ ...b, role: "viewer" }, apps.refOf(app.id), "workspace"), (e: any) => e.status === 403 && /查看/.test(e.message));
});

test("审查 I3：缺权限的调用同样受限流，审计不会被刷爆；令牌造成的拒绝也记审计", async () => {
  await _resetInvokeRateForTests();
  const ref = await sharedApp("cap-deny-flood", ["data.user"]);
  await apps.install(b, ref as any, {});
  let limited = 0;
  for (let i = 0; i < 40; i++) {
    try {
      await call(b, ref, "user.get");
    } catch (e: any) {
      if (e.status === 429) limited++;
    }
  }
  assert.ok(limited > 0, "缺权限的调用也会被限流");
  const rows = await findRows("audit", { action: "app.invoke", target: ref });
  assert.ok(rows.length <= 30, `审计 ${rows.length} 行`);
  await _resetInvokeRateForTests();
  await assert.rejects(invokeCapability(b, ref as any, "data.set", { scope: "user", key: "k", value: 1 }, () => {}, undefined, { scopes: ["data.user"], readOnly: true }));
  const after = await findRows("audit", { action: "app.invoke", target: ref });
  assert.ok(after.some((r: any) => /只读/.test(JSON.parse(r.detail).error ?? "")), "只读令牌写入被拒也记审计");
});

test("审查 M8：作者被降为查看者后，仍能把自己的应用撤回为私有（收紧），但不能分享出去", async () => {
  const app = await publishTestApp(b, "demoted-unshare");
  const ref = apps.refOf(app.id);
  await apps.setVisibility(b, ref, "workspace");
  await apps.setVisibility({ ...b, role: "viewer" }, ref, "private");
  await assert.rejects(apps.setVisibility({ ...b, role: "viewer" }, ref, "workspace"), (e: any) => e.status === 403);
});
