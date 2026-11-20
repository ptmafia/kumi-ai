/**
 * 统一对象存储层（server/blobs/*，设计 §11、§13）：
 * - fs 与 s3 两个驱动往返、去重（同内容一份）、读缺失、列举、删除；
 * - s3 驱动对着本地假 S3 服务：服务端用独立实现（aws4）按收到的请求重算 SigV4 签名，并核对 x-amz-content-sha256 与请求体一致；
 * - 读缓存：读过一次的内容再读不打存储；
 * - 保留期回收（s3 驱动）：没有引用且最后写入超过 7 天的删除，有引用的、刚写入的保留；重复写入超过 1 天的内容会刷新最后写入时间；
 * - 启动校验：BLOB_STORE 写错、选 s3 缺配置时报错。
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

const aws4: any = createRequire(import.meta.url)("aws4");

await setupTestDb("blobs-store");
const { ctx, workspaceId: ws } = await seedWorkspace({ workspaceId: "ws_blob", userId: "u_blob" });
const blobs = await import("../server/blobs/store.ts");
const { fsDriver } = await import("../server/blobs/fs.ts");
const { s3Driver, blobConfigErrors } = await import("../server/blobs/s3.ts");
const { _resetBlobCacheForTests } = await import("../server/blobs/cache.ts");
const { dataDir } = await import("../server/store.ts");
const { join } = await import("node:path");

const DAY = 86_400_000;
const CREDS = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "fake-secret-for-tests" };
const REGION = "us-east-1";

// ── 假 S3：内存里存对象，每个请求都验签 ─────────────────────────────────
type Obj = { body: Buffer; mtime: number };
const objects = new Map<string, Obj>();
const calls: string[] = [];
let badSignatures = 0;

const readBody = (req: IncomingMessage) =>
  new Promise<Buffer>((r) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => r(Buffer.concat(chunks)));
  });

function verify(req: IncomingMessage, body: Buffer): boolean {
  const auth = String(req.headers.authorization ?? "");
  const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(auth);
  if (!m || m[1] !== CREDS.accessKeyId || m[3] !== REGION) return false;
  if (req.headers["x-amz-content-sha256"] !== createHash("sha256").update(body).digest("hex")) return false;
  const headers: Record<string, string> = {};
  for (const h of m[4]!.split(";")) {
    const v = req.headers[h];
    if (v === undefined) return false;
    headers[h] = Array.isArray(v) ? v.join(",") : v;
  }
  const signer = new aws4.RequestSigner({ host: req.headers.host, path: req.url, method: req.method, headers, body, service: "s3", region: REGION, doNotModifyHeaders: true }, CREDS);
  signer.datetime = String(req.headers["x-amz-date"]);
  return signer.authHeader() === auth;
}

const fake: Server = createServer(async (req, res) => {
  const body = await readBody(req);
  if (!verify(req, body)) {
    badSignatures++;
    res.writeHead(403).end("<Error><Code>SignatureDoesNotMatch</Code></Error>");
    return;
  }
  const u = new URL(req.url!, "http://x");
  const [, bucket, ...rest] = u.pathname.split("/");
  assert.equal(bucket, "kumi-test");
  const key = rest.map(decodeURIComponent).join("/");
  calls.push(`${req.method} ${key}`);
  if (req.method === "GET" && !key && u.searchParams.get("list-type") === "2") {
    const prefix = u.searchParams.get("prefix") ?? "";
    const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    // 每页两个，验证续页
    const start = Number(u.searchParams.get("continuation-token") ?? 0);
    const page = all.slice(start, start + 2);
    const more = start + 2 < all.length;
    const xml = `<?xml version="1.0"?><ListBucketResult>${page.map((k) => `<Contents><Key>${k}</Key><LastModified>${new Date(objects.get(k)!.mtime).toISOString()}</LastModified></Contents>`).join("")}<IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ""}</ListBucketResult>`;
    res.writeHead(200, { "content-type": "application/xml" }).end(xml);
    return;
  }
  const o = objects.get(key);
  if (req.method === "PUT") {
    objects.set(key, { body, mtime: Date.now() });
    res.writeHead(200).end();
  } else if (req.method === "GET" || req.method === "HEAD") {
    if (!o) res.writeHead(404).end(req.method === "GET" ? "<Error><Code>NoSuchKey</Code></Error>" : undefined);
    else res.writeHead(200, { "last-modified": new Date(o.mtime).toUTCString(), "content-length": o.body.byteLength }).end(req.method === "GET" ? o.body : undefined);
  } else if (req.method === "DELETE") {
    objects.delete(key);
    res.writeHead(204).end();
  } else res.writeHead(405).end();
});

let endpoint = "";
before(async () => {
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  endpoint = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
});
after(async () => {
  blobs._setBlobDriverForTests(null);
  fake.close();
  await teardownTestDb();
});

const s3 = () => s3Driver({ endpoint, bucket: "kumi-test", region: REGION, ...CREDS, pathStyle: true, timeoutMs: 5000 });

for (const kind of ["fs", "s3"] as const) {
  test(`blob store ${kind}：往返、去重、读缺失、列举、删除`, async () => {
    blobs._setBlobDriverForTests(kind === "fs" ? fsDriver(join(dataDir, "artifacts")) : s3());
    _resetBlobCacheForTests();
    const a = await blobs.putBlob(ws, `<p>你好 ${kind}</p>`);
    assert.equal(a.sha, createHash("sha256").update(`<p>你好 ${kind}</p>`).digest("hex"));
    assert.equal(a.size, Buffer.byteLength(`<p>你好 ${kind}</p>`));
    const again = await blobs.putBlob(ws, new TextEncoder().encode(`<p>你好 ${kind}</p>`));
    assert.deepEqual(again, a, "字节与文本同内容 → 同一份");
    _resetBlobCacheForTests();
    assert.equal(await blobs.getBlobText(ws, a.sha), `<p>你好 ${kind}</p>`);
    assert.equal(await blobs.hasBlob(ws, a.sha), true);
    const missing = "0".repeat(64);
    assert.equal(await blobs.hasBlob(ws, missing), false);
    await assert.rejects(blobs.getBlob(ws, missing), (e: any) => e.code === "blob_missing");
    await assert.rejects(blobs.getBlob(ws, "../etc/passwd"), (e: any) => e.code === "blob_missing");
    await assert.rejects(blobs.putBlob("../x", "y"), /工作空间标识不合法/);
    const b = await blobs.putBlob(ws, Buffer.from([0, 1, 2, 255]));
    const c = await blobs.putBlob("ws_other", "别的空间");
    const listed = [];
    for await (const it of blobs.listBlobs(ws)) listed.push(it.sha);
    assert.deepEqual(listed.sort(), [a.sha, b.sha].sort(), "按工作空间列举");
    const everything = [];
    for await (const it of blobs.listBlobs()) everything.push(`${it.workspaceId}/${it.sha}`);
    assert.ok(everything.includes(`ws_other/${c.sha}`) && everything.includes(`${ws}/${a.sha}`), "列举全部（含续页）");
    await blobs.deleteBlob(ws, b.sha);
    assert.equal(await blobs.hasBlob(ws, b.sha), false);
    await assert.rejects(blobs.getBlob(ws, b.sha), (e: any) => e.code === "blob_missing", "删除后缓存里也没有");
    await blobs.deleteWorkspaceBlobs("ws_other");
    assert.equal(await blobs.hasBlob("ws_other", c.sha), false, "删工作空间删掉它的全部内容");
    assert.equal(await blobs.hasBlob(ws, a.sha), true, "别的空间不受影响");
    if (kind === "s3") assert.equal(badSignatures, 0, "每个请求的签名都被独立实现认可");
  });
}

test("blob store s3：读缓存——读过的内容再读不打存储；去重时不重复上传", async () => {
  blobs._setBlobDriverForTests(s3());
  _resetBlobCacheForTests();
  const r = await blobs.putBlob(ws, "热页面成品");
  calls.length = 0;
  await blobs.putBlob(ws, "热页面成品");
  assert.deepEqual(calls, [], "本进程几分钟内刚写过：不查也不上传（锁里重复存同样内容不碰存储）");
  blobs._forgetRecentPutsForTests();
  await blobs.putBlob(ws, "热页面成品");
  assert.deepEqual(calls, [`HEAD ${ws}/${r.sha}`], "已存在（不是本进程刚写的）：只查一次、不再上传");
  calls.length = 0;
  _resetBlobCacheForTests();
  for (let i = 0; i < 5; i++) assert.equal(await blobs.getBlobText(ws, r.sha), "热页面成品");
  assert.deepEqual(calls, [`GET ${ws}/${r.sha}`], "五次读只打一次存储");
});

test("文件资产字节走对象存储（s3）：storeAssetBytes / readStoredBytes / storedBytesExist", async () => {
  blobs._setBlobDriverForTests(s3());
  const { storeAssetBytes, readStoredBytes, storedBytesExist } = await import("../server/engine/assets.ts");
  const sha = await storeAssetBytes(ctx, new Uint8Array([9, 8, 7]));
  assert.ok(objects.has(`${ws}/${sha}`), "字节在桶里");
  _resetBlobCacheForTests();
  assert.deepEqual([...(await readStoredBytes(ctx, sha))], [9, 8, 7]);
  assert.equal(await storedBytesExist(ctx, sha), true);
  await assert.rejects(readStoredBytes(ctx, "1".repeat(64)), (e: any) => e.status === 404);
});

test("retention collects unreferenced blobs（s3）：无引用且超过 7 天的删，有引用的、刚写入的不删；重复写入会刷新", async () => {
  blobs._setBlobDriverForTests(s3());
  const { storeAssetBytes } = await import("../server/engine/assets.ts");
  const { addResource } = await import("../server/store.ts");
  const { runRetention } = await import("../server/engine/retention.ts");
  const kept = await storeAssetBytes(ctx, Buffer.from("被文件资产引用"));
  await addResource(ctx, "artifact", "报告.pdf", { format: "file", content: "", fileName: "报告.pdf", mimeType: "application/pdf", size: 3, sha: kept, description: "", agentId: "", sessionId: "" } as any);
  const orphan = await storeAssetBytes(ctx, Buffer.from("没人引用"));
  const fresh = await storeAssetBytes(ctx, Buffer.from("刚写入还没登记"));
  const reput = await storeAssetBytes(ctx, Buffer.from("旧的但又被写了一次"));
  const age = (sha: string, days: number) => (objects.get(`${ws}/${sha}`)!.mtime = Date.now() - days * DAY);
  age(kept, 30);
  age(orphan, 30);
  age(reput, 30);
  // 再写同样内容：超过 1 天的会刷新最后写入时间，回收按新时间算（测试里直接把时间改旧，先忘掉本进程「刚写过」）
  blobs._forgetRecentPutsForTests();
  await storeAssetBytes(ctx, Buffer.from("旧的但又被写了一次"));
  assert.ok(objects.get(`${ws}/${reput}`)!.mtime > Date.now() - 60_000, "重复写入刷新了最后写入时间");
  const r = await runRetention({ days: 90 });
  assert.ok(r.blobs >= 1, JSON.stringify(r));
  assert.ok(objects.has(`${ws}/${kept}`), "有引用的保留");
  assert.ok(!objects.has(`${ws}/${orphan}`), "无引用且超过 7 天的删除");
  assert.ok(objects.has(`${ws}/${fresh}`), "刚写入的保留");
  assert.ok(objects.has(`${ws}/${reput}`), "刷新过的保留");
});

test("启动校验：BLOB_STORE 写错、选 s3 缺配置时报错", () => {
  assert.deepEqual(blobConfigErrors({}), []);
  assert.deepEqual(blobConfigErrors({ BLOB_STORE: "fs" }), []);
  assert.match(blobConfigErrors({ BLOB_STORE: "r2" })[0]!, /只能是 fs \/ s3/);
  assert.match(blobConfigErrors({ BLOB_STORE: "s3", BLOB_S3_ENDPOINT: "https://x" })[0]!, /BLOB_S3_BUCKET/);
  assert.match(blobConfigErrors({ BLOB_STORE: "s3", BLOB_S3_ENDPOINT: "ftp://x", BLOB_S3_BUCKET: "b", BLOB_S3_ACCESS_KEY_ID: "k", BLOB_S3_SECRET_ACCESS_KEY: "s" })[0]!, /http\(s\)/);
  assert.deepEqual(blobConfigErrors({ BLOB_STORE: "s3", BLOB_S3_ENDPOINT: "https://acc.r2.cloudflarestorage.com", BLOB_S3_BUCKET: "b", BLOB_S3_ACCESS_KEY_ID: "k", BLOB_S3_SECRET_ACCESS_KEY: "s" }), []);
});
