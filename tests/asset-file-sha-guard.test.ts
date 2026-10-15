/**
 * 文件资产的内容寻址越权（产品稳定性审查 C1，main 64f2df1b）：
 *   以前 POST /api/resources {kind:"artifact",data:{format:"file",sha,…}} 直接 201，再 GET /api/assets/<新id>/file 就读到别人私有文件的正文，
 *   撤销授权也挡不住（记下 sha 就行）。修法：
 *   1. 通用资源接口不接受新建文件资产；修改时 sha 只能等于原值或该资产历史版本里的，大小 / 类型以那一版为准（服务端定）。
 *   2. 写入层（createAsset / updateAsset）：新出现的 sha 必须是写入者自己存过的正文（storeAssetBytes 记下持有人），任何路径都绕不过去。
 *   3. 读取层（纵深防御）：读文件时这一版的作者里要有人真的存过这份正文；否则 404。
 * 下面每条是一种绕过尝试，全部应被挡住；正常路径（Agent 保存、同内容各自保存、历史版本下载、回滚）照常。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows } from "./helpers/db.ts";

await setupTestDb("sha-guard");
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha, addResource, updateResource, now } = await import("../server/store");
const { storeAssetBytes, readAssetFile } = await import("../server/engine/assets");
const repo = await import("../server/assets/repo");
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_shaguard";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_sg_owner", name: "SG" });
const alice = await addMember(ws, "u_sg_alice", "editor");
const bob = await addMember(ws, "u_sg_bob", "editor");
const cookieOf = async (userId: string) => {
  const token = "tok_" + userId;
  await insertRow("auth_sessions", { token: sha(token), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=${token}`;
};
const BOB = await cookieOf("u_sg_bob");
const ALICE = await cookieOf("u_sg_alice");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const buf = Buffer.from(await r.arrayBuffer());
  let json: any = null;
  try {
    json = JSON.parse(buf.toString("utf8"));
  } catch {}
  return { status: r.status, body: json, bytes: buf };
};

/** 服务端路径（与 save_asset 相同）：先存正文、再登记资产 */
async function saveFile(ctx: typeof owner, name: string, text: string, o: { mimeType?: string } = {}) {
  const bytes = Buffer.from(text);
  const s = await storeAssetBytes(ctx, bytes);
  return addResource(ctx, "artifact", name, { format: "file", content: "", fileName: name, mimeType: o.mimeType ?? "text/csv", size: bytes.byteLength, sha: s, description: "", agentId: "", sessionId: "" });
}
const SECRET = "姓名,工资\n张三,30000\n";
const secret = await saveFile(alice, "工资表.csv", SECRET + randomUUID());
const secretSha = secret.data.sha as string;

test("绕过 1：知道 sha 经 POST /resources 登记文件资产 → 400，什么也没建", async () => {
  const before = await countRows("assets", { workspaceId: ws });
  const r = await call(BOB, "/resources", "POST", { kind: "artifact", name: "借壳", data: { format: "file", fileName: "x.csv", mimeType: "text/csv", size: 1, sha: secretSha } });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body?.code, "file_asset_server_only");
  assert.equal(await countRows("assets", { workspaceId: ws }), before);
});

test("绕过 2：随便编一个 sha 新建文件资产同样 400（通用接口不登记文件）", async () => {
  const r = await call(BOB, "/resources", "POST", { kind: "artifact", name: "空壳", data: { format: "file", fileName: "x.bin", mimeType: "application/octet-stream", size: 0, sha: "a".repeat(64) } });
  assert.equal(r.status, 400);
});

test("绕过 3：把自己的文件资产 PUT 成别人的 sha → 400，内容不变", async () => {
  const mine = await saveFile(bob, "我的.csv", "a,b\n1,2\n");
  const r = await call(BOB, `/resources/${mine.id}`, "PUT", { kind: "artifact", name: mine.name, data: { ...mine.data, sha: secretSha } });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal((await readAssetFile(bob, mine.id)).bytes.toString(), "a,b\n1,2\n");
  assert.equal((await call(BOB, `/assets/${mine.id}/file?sha=${secretSha}`)).status, 404);
});

test("绕过 4：把自己的页面 PUT 成文件资产并带上别人的 sha → 400", async () => {
  const p = await addResource(bob, "artifact", "页面", { format: "html", content: "<p>x</p>", description: "", agentId: "", sessionId: "" });
  const r = await call(BOB, `/resources/${p.id}`, "PUT", { kind: "artifact", name: "页面", data: { format: "file", fileName: "x.csv", mimeType: "text/csv", size: 10, sha: secretSha } });
  assert.equal(r.status, 400);
  assert.equal((await call(BOB, `/assets/${p.id}/file`)).status, 404);
});

test("改名 / 改描述保留原 sha；客户端给的大小、类型、清单不算数（以那一版为准）", async () => {
  const mine = await saveFile(bob, "清单.csv", "x,y\n");
  const r = await call(BOB, `/resources/${mine.id}`, "PUT", { kind: "artifact", name: "清单（改）", data: { ...mine.data, description: "改过", size: 1, mimeType: "text/html", entries: [{ path: "evil", size: 1 }] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.description, "改过");
  assert.equal(r.body.data.size, 4);
  assert.equal(r.body.data.mimeType, "text/csv");
  assert.equal(r.body.data.entries, undefined);
});

test("PUT 回到自己的历史版本 sha 可以（同回滚）；大小跟着那一版", async () => {
  const mine = await saveFile(bob, "版本.txt", "第一版内容");
  const v2 = Buffer.from("第二版");
  const s2 = await storeAssetBytes(bob, v2);
  await updateResource(bob, mine.id, mine.name, { ...mine.data, sha: s2, size: v2.byteLength });
  const r = await call(BOB, `/resources/${mine.id}`, "PUT", { kind: "artifact", name: mine.name, data: { ...mine.data, size: 999 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.sha, mine.data.sha);
  assert.equal(r.body.data.size, Buffer.byteLength("第一版内容"));
  assert.equal((await call(BOB, `/assets/${mine.id}/file`)).bytes.toString(), "第一版内容");
});

test("绕过 5：服务端写入层同样把关——没存过这份正文的人 addResource / updateResource 带别人的 sha → 400", async () => {
  await assert.rejects(
    addResource(bob, "artifact", "内部借壳", { format: "file", content: "", fileName: "x", mimeType: "text/plain", size: 1, sha: secretSha, description: "", agentId: "", sessionId: "" }),
    (e: any) => e.status === 400,
  );
  const mine = await saveFile(bob, "内部.csv", "q\n");
  await assert.rejects(updateResource(bob, mine.id, mine.name, { ...mine.data, sha: secretSha }), (e: any) => e.status === 400);
});

test("撤销授权后：原资产 404，记下的 sha 新建 / 改写都挡住", async () => {
  const f = await saveFile(alice, "机密名单.csv", "名单\n" + randomUUID());
  await repo.shareAsset(alice, f.id, { grants: [{ userId: bob.userId, permission: "view" }] });
  const seen = await call(BOB, `/assets/${f.id}`);
  assert.equal(seen.status, 200);
  const s = seen.body.data?.sha ?? f.data.sha;
  assert.equal((await call(BOB, `/assets/${f.id}/file`)).status, 200);
  await repo.shareAsset(alice, f.id, { grants: [] });
  assert.equal((await call(BOB, `/assets/${f.id}/file`)).status, 404);
  const forged = await call(BOB, "/resources", "POST", { kind: "artifact", name: "拷贝", data: { format: "file", fileName: "x.csv", mimeType: "text/csv", size: 1, sha: s } });
  assert.equal(forged.status, 400);
});

/** 模拟以前漏洞期间留下的借壳记录：绕开写入层，直接插资产行与文件明细行 */
async function forgeRow(ctx: typeof owner, name: string, s: string): Promise<string> {
  const id = `artifact_${randomUUID().replaceAll("-", "")}`;
  const loc = `file_${randomUUID().replaceAll("-", "")}`;
  await insertRow("asset_files", { id: loc, fileName: name, mimeType: "text/csv", size: 1, sha: s, entries: null, agentId: "", sessionId: "" });
  await insertRow("assets", {
    id, workspaceId: ws, kind: "file", locatorId: loc, parentId: null, name, description: "", ownerId: ctx.userId, visibility: "private",
    summary: "{}", size: 1, hasSecret: false, version: 0, createdBy: ctx.userId, updatedBy: ctx.userId, createdAt: now(), updatedAt: now(), deletedAt: null,
  });
  return id;
}

test("纵深防御：库里已有的借壳记录（作者没存过这份正文）读文件 404；原作者照常 200", async () => {
  const id = await forgeRow(bob, "旧借壳.csv", secretSha);
  const r = await call(BOB, `/assets/${id}/file`);
  assert.equal(r.status, 404);
  assert.ok(!r.bytes.toString().includes("张三"));
  await assert.rejects(readAssetFile(bob, id), (e: any) => e.status === 404);
  const own = await call(ALICE, `/assets/${secret.id}/file`);
  assert.equal(own.status, 200);
  assert.ok(own.bytes.toString().startsWith(SECRET));
});

test("纵深防御：等所有者同意的导入文件（只存了正文、没有资产）也读不到", async () => {
  const pending = await storeAssetBytes(alice, Buffer.from("手机号\n13800000000\n" + randomUUID()));
  const id = await forgeRow(bob, "导入借壳.csv", pending);
  assert.equal((await call(BOB, `/assets/${id}/file`)).status, 404);
});

test("同样内容各自保存：别人更早存过同内容的私有文件，不影响我读自己的", async () => {
  const text = "同一份公开报表\n" + randomUUID();
  await saveFile(alice, "报表（alice 私有）.csv", text);
  const mine = await saveFile(bob, "报表（bob）.csv", text);
  const r = await call(BOB, `/assets/${mine.id}/file`);
  assert.equal(r.status, 200);
  assert.equal(r.bytes.toString(), text);
});

test("别人替换出的新版本：有权限的人能下当前与历史版本", async () => {
  const f = await saveFile(alice, "协作.txt", "alice 写的");
  await repo.shareAsset(alice, f.id, { grants: [{ userId: bob.userId, permission: "edit" }] });
  const v2 = Buffer.from("bob 改的");
  await updateResource(bob, f.id, f.name, { ...f.data, sha: await storeAssetBytes(bob, v2), size: v2.byteLength });
  assert.equal((await call(ALICE, `/assets/${f.id}/file`)).bytes.toString(), "bob 改的");
  assert.equal((await call(ALICE, `/assets/${f.id}/file?sha=${f.data.sha}`)).bytes.toString(), "alice 写的");
  assert.equal((await call(BOB, `/assets/${f.id}/file?sha=${f.data.sha}`)).bytes.toString(), "alice 写的");
});
