/**
 * 出图（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §1「生图」、§6）：模型连接的能力位、后台出图任务（假 images 服务）、
 * 入库为图片资产（origin ai、登记引用）、计量、商品图保真规则、比例取最近、分享图裁成 1200×630、重跑不重复入库、备用路径、权限。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { deflateSync } from "node:zlib";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("images-generate");
await import("../server/assets/hooks");
const app = await startApp();
const { registerImageGenJob, IMAGE_GEN_JOB } = await import("../server/images/generate.ts");
await registerImageGenJob();
const { _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
const { _setAutoDescribeForTests, _waitImageTasks } = await import("../server/images/service.ts");
_setAutoDescribeForTests(false);
const { repo } = await import("../server/db/data-source.ts");
const { Assets, ModuleMedia, ScheduledJobs, UsageEvents } = await import("../server/db/entities.ts");
const { nearestAspect, sizeForAspect, withProductFidelity, buildImagePrompt, orderInputImages, wireframePrompt, PEOPLE_RULE } = await import("../shared/images-gen.ts");
const { imageSize } = await import("../shared/images.ts");

// ── 一张能解码的 PNG（每次颜色不同：同一张图会被资产库复用成一份） ─────────
function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
let shade = 0;
function png(w = 16, h = 12): Buffer {
  shade = (shade + 37) % 256;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) rows.push(Buffer.from([0, ...Array.from({ length: w }, (_, x) => [shade, (x * 13) % 256, (y * 29) % 256]).flat()]));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

// ── 假 images 服务（OpenAI 兼容 / OpenRouter 的 POST /images；/legacy 下只有 /images/generations） ──
type Seen = { path: string; auth: string; body: any };
let seen: Seen[] = [];
let mode: "ok" | "error" | "short" = "ok";
let imageSizeOut = { w: 16, h: 12 };
const fake = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    seen.push({ path: req.url ?? "", auth: String(req.headers.authorization ?? ""), body });
    if (req.url === "/legacy/images") return void res.writeHead(404).end("not found");
    if (mode === "error") return void res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "upstream broke" } }));
    const n = mode === "short" ? 1 : Number(body.n) || 1;
    const data = Array.from({ length: n }, () => ({ b64_json: png(imageSizeOut.w, imageSizeOut.h).toString("base64") }));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data, usage: { input_tokens: 12, output_tokens: 300, cost: 0.04 } }));
  });
});
await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
const fakeBase = `http://127.0.0.1:${(fake.address() as any).port}`;

after(async () => {
  await _waitImageTasks();
  await app.close();
  await new Promise<void>((r) => fake.close(() => r()));
  await teardownTestDb();
});

/** 发起并跑完一次出图，返回任务 */
async function generate(body: Record<string, unknown>, o: { as?: { cookie: string } } = {}) {
  const r = await app.request("/images/generate", "POST", body, o.as);
  assert.equal(r.status, 202, r.text);
  await _tickSchedulerOnce();
  const s = await app.request(`/images/generate/${r.body.id}`, "GET", undefined, o.as);
  assert.equal(s.status, 200, s.text);
  return { start: r.body, task: s.body };
}

let providerId = "";

test("no capability explains", async () => {
  const cap = await app.request("/images/generate");
  assert.deepEqual(cap.body, { available: false });
  const r = await app.request("/images/generate", "POST", { prompt: "晨光里的精华瓶", count: 1, aspect: "1:1" });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, "image_gen_unavailable");
  assert.match(r.body.error, /模型连接/);
  // 英文界面同样有说明
  const en = await app.request("/images/generate", "POST", { prompt: "x", count: 1, aspect: "1:1" }, { headers: { "x-locale": "en" } });
  assert.match(en.body.error, /model connection/i);
  // 只开对话、不开出图的连接不算；Anthropic 协议不能开出图；开了出图必须填出图模型
  const chat = await app.request("/resources", "POST", { kind: "provider", name: "对话", data: { protocol: "openai", baseUrl: fakeBase + "/v1", model: "chat-1" }, secret: "k" });
  assert.equal(chat.status, 201, chat.text);
  assert.deepEqual((await app.request("/images/generate")).body, { available: false });
  const anth = await app.request("/resources", "POST", { kind: "provider", name: "A", data: { protocol: "anthropic", baseUrl: "https://api.anthropic.com", model: "c", imageGeneration: true, imageModel: "x" }, secret: "k" });
  assert.equal(anth.status, 400);
  const noModel = await app.request("/resources", "POST", { kind: "provider", name: "B", data: { protocol: "openai", baseUrl: fakeBase + "/v1", model: "c", imageGeneration: true }, secret: "k" });
  assert.equal(noModel.status, 400);
  // 打开出图后有了
  const p = await app.request("/resources", "POST", { kind: "provider", name: "能出图", data: { protocol: "openrouter", baseUrl: fakeBase + "/v1", model: "chat-1", imageGeneration: true, imageModel: "img-1" }, secret: "sk-test" });
  assert.equal(p.status, 201, p.text);
  providerId = p.body.id;
  assert.deepEqual((await app.request("/images/generate")).body, { available: true });
  // 查看者：入口说明不能用，发起 403
  const viewer = await app.addMember("viewer");
  assert.deepEqual((await app.request("/images/generate", "GET", undefined, viewer)).body, { available: false });
  assert.equal((await app.request("/images/generate", "POST", { prompt: "x", count: 1, aspect: "1:1" }, viewer)).status, 403);
});

test("generate stores assets and meters", async () => {
  const page = (await app.request("/landing-pages", "POST", { name: "首屏页" })).body;
  seen = [];
  const { start, task } = await generate({ prompt: "代言人手持精华瓶，柔和晨光，浅金色背景", count: 3, aspect: "4:3", ownerAssetId: page.id });
  assert.equal(start.status, "running");
  assert.equal(start.items.length, 3);
  assert.equal(task.status, "done");
  assert.equal(task.items.filter((i: any) => i.status === "done").length, 3);
  // 请求：主路径 /images，一次要 n 张，比例、jpeg、模型、密钥
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.path, "/v1/images");
  assert.equal(seen[0]!.auth, "Bearer sk-test");
  assert.equal(seen[0]!.body.model, "img-1");
  assert.equal(seen[0]!.body.n, 3);
  assert.equal(seen[0]!.body.aspect_ratio, "4:3");
  assert.equal(seen[0]!.body.output_format, "jpeg");
  assert.equal(seen[0]!.body.input_references, undefined);
  assert.ok(seen[0]!.body.prompt.includes(PEOPLE_RULE), "人像规则带上");
  // 入库：3 份图片资产，origin ai，归页面所有者，登记为页面的引用
  const ids = task.items.map((i: any) => i.image.assetId);
  const rows = await repo(Assets).findBy(ids.map((id: string) => ({ id })));
  assert.equal(rows.length, 3);
  for (const r of rows) assert.equal(JSON.parse(r.summary).origin, "ai");
  const refs = await repo(ModuleMedia).find({ where: { ownerAssetId: page.id } });
  assert.deepEqual(new Set(refs.map((r) => r.fileAssetId)), new Set(ids));
  // 资产库「AI 生成」筛选里有它们
  const lib = await app.request("/images?source=ai");
  assert.ok(ids.every((id: string) => lib.body.items.some((i: any) => i.id === id)));
  // 图能读（转成了 WebP）
  const file = await fetch(app.base + task.items[0].image.url, { headers: { cookie: app.cookie } });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("content-type"), "image/webp");
  // 计量：一次调用一行，来源 image_gen，成本按服务给的 usage.cost
  const usage = await repo(UsageEvents).find({ where: { source: "image_gen" } });
  assert.equal(usage.length, 1);
  assert.equal(usage[0]!.providerId, providerId);
  assert.equal(usage[0]!.model, "img-1");
  assert.equal(Number(usage[0]!.costMicros), 40000);
  assert.equal(Number(usage[0]!.outputTokens), 300);
  assert.equal(usage[0]!.sourceRef, page.id);
  // 任务只给发起人看
  const editor = await app.addMember("editor");
  assert.equal((await app.request(`/images/generate/${start.id}`, "GET", undefined, editor)).status, 404);
  // 没有编辑权的资产不能当归属
  const other = await app.request("/images/generate", "POST", { prompt: "x", count: 1, aspect: "1:1", ownerAssetId: page.id }, editor);
  assert.ok([403, 404].includes(other.status), other.text);
  // 服务少给了：缺的格写明，可以单格重试
  mode = "short";
  const short = await generate({ prompt: "第二轮", count: 3, aspect: "1:1" });
  mode = "ok";
  assert.equal(short.task.status, "done");
  assert.equal(short.task.items.filter((i: any) => i.status === "failed").length, 2);
  assert.match(short.task.items[2].error, /少给了 2 张/);
  // 服务出错：整轮失败、说清楚，不计量
  mode = "error";
  const bad = await generate({ prompt: "第三轮", count: 2, aspect: "1:1" });
  mode = "ok";
  assert.equal(bad.task.status, "failed");
  assert.equal(bad.task.code, "image_gen_failed");
  assert.match(bad.task.error, /出图服务出错了（500）/);
  assert.equal((await repo(UsageEvents).find({ where: { source: "image_gen" } })).length, 2);
  // 做完的结果留一小时，到点删掉
  await _tickSchedulerOnce(Date.now() + 61 * 60_000);
  assert.equal(await repo(ScheduledJobs).countBy({ kind: IMAGE_GEN_JOB, key: start.id }), 0);
});

test("product image fidelity prompt appended", async () => {
  // 纯函数：没有商品图原样返回；有时说明位置与保真要求；顺序 = [商品图…, 风格参考]
  assert.equal(withProductFidelity("a cup", 0, true), "a cup");
  const one = withProductFidelity("a cup", 1, false);
  assert.match(one, /PRODUCT IMAGES — Input image 1 is the merchant's actual product/);
  assert.doesNotMatch(one, /STYLE reference/);
  const two = withProductFidelity("a cup", 2, true);
  assert.match(two, /Input images 1–2 are/);
  assert.match(two, /Input image 3 is a STYLE reference only/);
  assert.deepEqual(orderInputImages(["p1", "p2"], "ref"), ["p1", "p2", "ref"]);
  assert.ok(!buildImagePrompt({ prompt: "x", productCount: 0, hasStyleReference: false }).includes("PRODUCT IMAGES"));
  // 线框风格：画风与墨线规则，不带人像 / 商品规则
  const wf = wireframePrompt("洗面台上的化妆水", "ui");
  assert.match(wf, /clean-up line art/);
  assert.match(wf, /wireframe mock-up of an application screen/);
  assert.match(wf, /Subject: 洗面台上的化妆水/);

  // 端到端：两张商品图（资产库）+ 当前图当参考 → input_references 3 张、商品在前；提示词追加保真段
  const up = async () => (await fetch(app.base + "/api/images", { method: "POST", headers: { cookie: app.cookie, origin: app.base, "x-workspace-id": app.workspace, "content-type": "image/png" }, body: new Uint8Array(png()) })).json();
  const [p1, p2, ref] = [await up(), await up(), await up()];
  seen = [];
  const { task } = await generate({ prompt: "浴室台面上的商品", count: 1, aspect: "1:1", products: [{ assetId: p1.assetId }, { assetId: p2.assetId }], reference: { assetId: ref.assetId } });
  assert.equal(task.status, "done", JSON.stringify(task));
  const refs = seen[0]!.body.input_references;
  assert.equal(refs.length, 3);
  assert.ok(refs.every((r: any) => r.type === "image_url" && /^data:image\/(png|webp|jpeg);base64,/.test(r.image_url.url)));
  assert.match(seen[0]!.body.prompt, /PRODUCT IMAGES — Input images 1–2 are the merchant's actual product/);
  assert.match(seen[0]!.body.prompt, /Input image 3 is a STYLE reference only/);
  // 参考图读不了：整轮失败（不降级成纯文生图、不调服务）
  seen = [];
  const badRef = await generate({ prompt: "x", count: 1, aspect: "1:1", reference: { assetId: "artifact_nope" } });
  assert.equal(badRef.task.status, "failed");
  assert.equal(badRef.task.code, "reference_unusable");
  assert.equal(seen.length, 0);
  const badProduct = await generate({ prompt: "x", count: 1, aspect: "1:1", products: [{ assetId: "artifact_nope" }] });
  assert.equal(badProduct.task.code, "product_image_unusable");
  // 商品图最多 3 张
  assert.equal((await app.request("/images/generate", "POST", { prompt: "x", count: 1, aspect: "1:1", products: [1, 2, 3, 4].map(() => ({ assetId: p1.assetId })) })).status, 400);
});

test("aspect nearest", async () => {
  assert.equal(nearestAspect(800, 800), "1:1");
  assert.equal(nearestAspect(1200, 900), "4:3");
  assert.equal(nearestAspect(1280, 720), "16:9");
  assert.equal(nearestAspect(1920, 600), "16:9");
  assert.equal(nearestAspect(375, 667), "9:16");
  assert.equal(nearestAspect(600, 760), "3:4");
  assert.equal(nearestAspect(0, 0), "1:1");
  assert.equal(sizeForAspect("16:9"), "1536x1024");
  assert.equal(sizeForAspect("3:4"), "1024x1536");
  assert.equal(sizeForAspect("1:1"), "1024x1024");
  // 分享图：按 16:9 要，存成 1200×630
  imageSizeOut = { w: 64, h: 36 };
  seen = [];
  const { task } = await generate({ prompt: "分享图", count: 1, aspect: "og" });
  imageSizeOut = { w: 16, h: 12 };
  assert.equal(seen[0]!.body.aspect_ratio, "16:9");
  assert.equal(task.items[0].image.width, 1200);
  assert.equal(task.items[0].image.height, 630);
  const bytes = Buffer.from(await (await fetch(app.base + task.items[0].image.url, { headers: { cookie: app.cookie } })).arrayBuffer());
  assert.deepEqual(imageSize(new Uint8Array(bytes)), { width: 1200, height: 630 });
  // 线框风格请求 quality low
  seen = [];
  await generate({ prompt: "线框图位", count: 1, aspect: "4:3", style: "wireframe", wireframeKind: "draw" });
  assert.equal(seen[0]!.body.quality, "low");
  assert.match(seen[0]!.body.prompt, /clean-up line art/);
});

test("interrupted job reruns without duplicate assets", async () => {
  // 模拟上一个节点存好第 1 张后挂了：第 1 格已 done（图已入库），其余还 pending，任务被放回空闲
  const first = await generate({ prompt: "先存的一张", count: 1, aspect: "1:1" });
  seen = [];
  const r = await app.request("/images/generate", "POST", { prompt: "重跑", count: 3, aspect: "1:1" });
  assert.equal(r.status, 202);
  const job = await repo(ScheduledJobs).findOneByOrFail({ kind: IMAGE_GEN_JOB, key: r.body.id });
  const p = JSON.parse(job.payload);
  p.task.items[0] = { status: "done", image: first.task.items[0].image };
  await repo(ScheduledJobs).update({ id: job.id }, { payload: JSON.stringify(p), attempts: 1 });
  const before = await repo(Assets).countBy({ kind: "file" });
  seen = [];
  await _tickSchedulerOnce();
  const s = (await app.request(`/images/generate/${r.body.id}`)).body;
  assert.equal(s.status, "done");
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.body.n, 2, "只为还没出的两格出图");
  assert.equal(s.items[0].image.assetId, first.task.items[0].image.assetId);
  assert.equal((await repo(Assets).countBy({ kind: "file" })) - before, 2, "只新增两张");
  // 再被认领一次（结果保留期内重复认领也不会再出图）
  seen = [];
  await repo(ScheduledJobs).update({ kind: IMAGE_GEN_JOB, key: r.body.id }, { nextRunAt: 0 });
  await _tickSchedulerOnce();
  assert.equal(seen.length, 0);
});

test("openai compatible fallback path and limits", async () => {
  // 只有 /images/generations 的兼容服务：退到备用路径，size 按比例取
  const p = await app.request("/resources", "POST", { kind: "provider", name: "兼容", data: { protocol: "openai", baseUrl: fakeBase + "/legacy", model: "c", imageGeneration: true, imageModel: "gpt-image-x" }, secret: "k2" });
  assert.equal(p.status, 201, p.text);
  // 设为默认模型 → 优先用它
  const { setDefaultProviderId } = await import("../server/default-model.ts");
  await setDefaultProviderId(app.workspace, p.body.id);
  seen = [];
  const { task } = await generate({ prompt: "横幅", count: 1, aspect: "16:9" });
  assert.equal(task.status, "done", JSON.stringify(task));
  assert.deepEqual(seen.map((s) => s.path), ["/legacy/images", "/legacy/images/generations"]);
  assert.equal(seen[1]!.body.size, "1536x1024");
  assert.equal(seen[1]!.body.model, "gpt-image-x");
  // 备用路径不收参考图：说清楚，不悄悄去掉
  const up = await (await fetch(app.base + "/api/images", { method: "POST", headers: { cookie: app.cookie, origin: app.base, "x-workspace-id": app.workspace, "content-type": "image/png" }, body: new Uint8Array(png()) })).json();
  const refd = await generate({ prompt: "带参考", count: 1, aspect: "1:1", reference: { assetId: up.assetId } });
  assert.equal(refd.task.status, "failed");
  assert.match(refd.task.error, /不收参考图/);
  await setDefaultProviderId(app.workspace, null);
  // 提示词必填、张数 1–3
  assert.equal((await app.request("/images/generate", "POST", { prompt: " ", count: 1, aspect: "1:1" })).status, 400);
  assert.equal((await app.request("/images/generate", "POST", { prompt: "x", count: 4, aspect: "1:1" })).status, 400);
});
