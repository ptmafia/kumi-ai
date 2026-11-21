/**
 * 首页附件（还没有会话时上传）：POST /api/uploads 存成「工作空间级、属于上传人」的待发送附件（24 小时有效），
 * 首页发送时 POST /sessions 带 attachments 把它们认领进新会话（变成会话的待发送附件），随第一条消息发出；
 * 认领后与会话里上传的附件完全一样：附件块、read_attachment、沙箱 uploads 目录。只有上传人能认领 / 移除 / 预览；过期的由保留期任务清掉。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { zipSync, strToU8 } from "fflate";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows } from "./helpers/db.ts";

await setupTestDb("home-uploads");
await import("../server/assets/hooks");
const { addMember, addAgent } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, resource, updateResource } = await import("../server/store");
const { whenRunSettles } = await import("../server/engine/wiring");
const { listUploads, listHomeUploads, pruneHomeUploads, HOME_UPLOAD_TTL_MS, FILE_MAX_BYTES } = await import("../server/engine/uploads");
const { readAttachment } = await import("../server/engine/attachments-read");
const { runRetention } = await import("../server/engine/retention");
import type { Context } from "../server/store";

const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});

const ws = "ws_homeup";
await seedWorkspace({ workspaceId: ws, userId: "u_hu_alice", name: "HU" });
const alice: Context = { workspaceId: ws, userId: "u_hu_alice", role: "owner" };
await addMember(ws, "u_hu_bob", "member");
await addMember(ws, "u_hu_vera", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const ALICE = await cookieOf("u_hu_alice");
const BOB = await cookieOf("u_hu_bob");
const VERA = await cookieOf("u_hu_vera");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json };
};
const upload = async (cookie: string, name: string, type: string, body: Uint8Array | string) => {
  const r = await fetch(base + `/api/uploads?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { cookie, "x-workspace-id": ws, "content-type": type, origin: base },
    body: typeof body === "string" ? body : Buffer.from(body),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const agentId = await addAgent(alice, "附件助手");
{
  const a = await resource(alice, agentId, "agent");
  await updateResource(alice, agentId, a.name, { ...a.data, status: "ready" });
}
const xlsx = () =>
  zipSync({
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    ),
    "_rels/.rels": strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    "xl/workbook.xml": strToU8('<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    "xl/worksheets/sheet1.xml": strToU8(
      '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>city</t></is></c><c r="B1" t="inlineStr"><is><t>sales</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>SH</t></is></c><c r="B2"><v>42</v></c></row></sheetData></worksheet>',
    ),
  });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

test("首页上传 → 建会话认领 → 发送：附件进了新会话，模型收到附件块，read_attachment 读得到表格", async () => {
  const txt = await upload(ALICE, "说明.txt", "text/plain", "HOME-UPLOAD-MARK");
  assert.equal(txt.status, 201, JSON.stringify(txt.body));
  assert.match(txt.body.id, /^up_[a-f0-9]{20}$/);
  assert.equal(txt.body.name, "说明.txt");
  assert.ok(txt.body.expiresAt > Date.now() + HOME_UPLOAD_TTL_MS - 60_000, "响应里写明过期时间");
  const sheet = await upload(ALICE, "销售.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsx());
  assert.equal(sheet.status, 201);
  // 列出我的首页附件（离开首页再回来时恢复输入框）
  const mine = await call(ALICE, "/uploads");
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.body.map((u: any) => u.id).sort(), [txt.body.id, sheet.body.id].sort());

  const s = await call(ALICE, "/sessions", "POST", { agentId, attachments: [txt.body.id, sheet.body.id] });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const sid = s.body.id;
  // 认领后：首页列表里没了，会话里是待发送
  assert.deepEqual((await call(ALICE, "/uploads")).body, []);
  const inSession = await listUploads(alice, sid);
  assert.deepEqual(inSession.map((u) => [u.id, u.name, !!u.pending]), [
    [txt.body.id, "说明.txt", true],
    [sheet.body.id, "销售.xlsx", true],
  ]);
  // 会话页照常发送（与会话里上传的附件同一条路）
  const r = await call(ALICE, `/sessions/${sid}/runs`, "POST", { input: "看看附件", attachments: [txt.body.id, sheet.body.id] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await whenRunSettles(r.body.runId);
  const detail = await call(ALICE, `/sessions/${sid}`);
  const user = detail.body.messages.find((m: any) => m.role === "user");
  assert.match(user.content, /看看附件\n\n<attachments>[\s\S]*name="说明\.txt"[\s\S]*HOME-UPLOAD-MARK[\s\S]*name="销售\.xlsx"[\s\S]*read_attachment/);
  assert.ok((await listUploads(alice, sid)).every((u) => !u.pending), "发出后不再是待发送");
  const rows = await readAttachment(alice, sid, { id: sheet.body.id });
  assert.deepEqual((rows as any).rows, [{ city: "SH", sales: 42 }]);
  // 会话里能下载
  const dl = await fetch(base + `/api/sessions/${sid}/uploads/${txt.body.id}`, { headers: { cookie: ALICE, "x-workspace-id": ws } });
  assert.equal(dl.status, 200);
  assert.equal(await dl.text(), "HOME-UPLOAD-MARK");
});

test("首页附件：认领过的不能再认领；同一个 id 不能认领进第二个会话", async () => {
  const a = await upload(ALICE, "a.txt", "text/plain", "x");
  assert.equal((await call(ALICE, "/sessions", "POST", { agentId, attachments: [a.body.id] })).status, 201);
  const before = await countRows("sessions", { workspaceId: ws });
  const again = await call(ALICE, "/sessions", "POST", { agentId, attachments: [a.body.id] });
  assert.equal(again.status, 400);
  assert.match(again.body.error, /附件不存在或已过期/);
  assert.equal(await countRows("sessions", { workspaceId: ws }), before, "认领失败不留下空会话");
});

test("首页附件：移除（DELETE）后不能认领；再删 404；图片预览只给位图", async () => {
  const img = await upload(ALICE, "图.png", "image/png", PNG);
  const prev = await fetch(base + `/api/uploads/${img.body.id}/preview`, { headers: { cookie: ALICE, "x-workspace-id": ws } });
  assert.equal(prev.status, 200);
  assert.equal(prev.headers.get("content-type"), "image/png");
  assert.match(prev.headers.get("content-security-policy") ?? "", /sandbox/);
  const svg = await upload(ALICE, "x.svg", "image/svg+xml", "<svg/>");
  assert.equal((await fetch(base + `/api/uploads/${svg.body.id}/preview`, { headers: { cookie: ALICE, "x-workspace-id": ws } })).status, 404, "svg 不内联");
  assert.equal((await call(ALICE, `/uploads/${img.body.id}`, "DELETE")).status, 200);
  assert.equal((await call(ALICE, `/uploads/${img.body.id}`, "DELETE")).status, 404);
  assert.equal((await call(ALICE, "/sessions", "POST", { agentId, attachments: [img.body.id] })).status, 400);
  assert.equal((await call(ALICE, `/uploads/${svg.body.id}`, "DELETE")).status, 200);
  assert.deepEqual((await call(ALICE, "/uploads")).body, []);
});

test("首页附件只属于上传人：别人不能认领、移除、预览，也列不出来；查看者不能上传", async () => {
  const mine = await upload(BOB, "bob.png", "image/png", PNG);
  assert.equal(mine.status, 201);
  const before = await countRows("sessions", { workspaceId: ws });
  const steal = await call(ALICE, "/sessions", "POST", { agentId, attachments: [mine.body.id] });
  assert.equal(steal.status, 400);
  assert.equal(await countRows("sessions", { workspaceId: ws }), before);
  assert.equal((await call(ALICE, `/uploads/${mine.body.id}`, "DELETE")).status, 404);
  assert.equal((await fetch(base + `/api/uploads/${mine.body.id}/preview`, { headers: { cookie: ALICE, "x-workspace-id": ws } })).status, 404);
  assert.ok(!(await call(ALICE, "/uploads")).body.some((u: any) => u.id === mine.body.id));
  // 还在 Bob 那里，Bob 能认领
  const ok = await call(BOB, "/sessions", "POST", { agentId, attachments: [mine.body.id] });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const v = await upload(VERA, "v.txt", "text/plain", "x");
  assert.equal(v.status, 403);
});

test("首页附件超限：单个超过 20 MB 413、一次认领超过 8 个 400、空文件 400，提示写清楚", async () => {
  const big = await upload(ALICE, "big.bin", "application/octet-stream", new Uint8Array(FILE_MAX_BYTES + 1));
  assert.equal(big.status, 413);
  assert.match(big.body.error, /单个文件不能超过 20 MB（big\.bin）/);
  const empty = await upload(ALICE, "empty.txt", "text/plain", "");
  assert.equal(empty.status, 400);
  assert.match(empty.body.error, /内容为空/);
  const ids: string[] = [];
  for (let i = 0; i < 9; i++) ids.push((await upload(ALICE, `f${i}.txt`, "text/plain", "x")).body.id);
  const nine = await call(ALICE, "/sessions", "POST", { agentId, attachments: ids });
  assert.equal(nine.status, 400);
  assert.match(nine.body.error, /最多 8 个附件/);
  for (const id of ids) await call(ALICE, `/uploads/${id}`, "DELETE");
});

test("首页附件 24 小时过期：过期的不能认领；保留期任务清掉过期的文件与清单，没过期的留着", async () => {
  const old = await upload(ALICE, "old.txt", "text/plain", "old");
  const fresh = await upload(ALICE, "fresh.txt", "text/plain", "fresh");
  // 把 old 的上传时间改到 25 小时前（附件登记在表 session_uploads，字节在对象存储）
  const { repo } = await import("../server/db/data-source.ts");
  const { SessionUploads } = await import("../server/db/entities.ts");
  await repo(SessionUploads).update({ id: old.body.id }, { createdAt: Date.now() - HOME_UPLOAD_TTL_MS - 3600_000 });
  const has = async (id: string) => (await repo(SessionUploads).countBy({ id })) === 1;
  assert.deepEqual((await call(ALICE, "/uploads")).body.map((u: any) => u.id), [fresh.body.id], "过期的不再列出");
  const claim = await call(ALICE, "/sessions", "POST", { agentId, attachments: [old.body.id] });
  assert.equal(claim.status, 400);
  assert.match(claim.body.error, /附件不存在或已过期/);
  assert.ok(await has(old.body.id));
  const r = await runRetention();
  assert.ok(r.expired >= 1);
  assert.ok(!(await has(old.body.id)), "过期的删掉");
  assert.ok(await has(fresh.body.id), "没过期的留着");
  assert.deepEqual((await listHomeUploads(alice)).map((u) => u.id), [fresh.body.id]);
  // 全部过期后都删掉
  assert.equal(await pruneHomeUploads(Date.now() + HOME_UPLOAD_TTL_MS + 1000), 1);
  const { IsNull } = await import("typeorm");
  assert.equal(await repo(SessionUploads).countBy({ userId: "u_hu_alice", workspaceId: ws, sessionId: IsNull() }), 0);
});

test("首页附件随第一条输入放进 outbox：只带附件也会记下，会话页取一次就没了", async () => {
  const { setOutbox, takeOutbox, takeOutboxExtras } = await import("../src/features/conversation/outbox.ts");
  const a = { id: "l1", uploadId: "up_" + "a".repeat(20), name: "图.png", mimeType: "image/png", size: 70, status: "done" as const, previewUrl: "blob:x" };
  setOutbox("s_home_att", "看图", undefined, { attachments: [a] });
  assert.deepEqual(takeOutboxExtras("s_home_att")?.attachments, [a]);
  assert.equal(takeOutboxExtras("s_home_att"), null);
  assert.equal(takeOutbox("s_home_att"), "看图");
});
