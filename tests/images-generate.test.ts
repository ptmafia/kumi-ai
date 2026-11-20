/**
 * 出图（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §1「生图」、§6）：模型连接的能力位、后台出图任务（假 images 服务）、
 * 入库为图片资产（origin ai、归发起人、用上才登记引用）、计量、平台托管兜底与积分闸、读参考图的权限、内网地址、总时限、商品图保真规则、比例取最近、分享图裁成 1200×630、重跑不重复入库、备用路径、权限。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
// 托管 Key 先不配（平台托管出图的用例里再配）
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_") || k === "KUMI_IMAGE_MODEL" || k === "KUMI_IMAGE_PRICE_MICROS") delete process.env[k];
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { deflateSync } from "node:zlib";
import { findRow, insertRow, setupTestDb, teardownTestDb, updateRows } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("images-generate");
await import("../server/assets/hooks");
const app = await startApp();
const { registerImageGenJob, IMAGE_GEN_JOB, _setImageGenBudgetForTests } = await import("../server/images/generate.ts");
await registerImageGenJob();
const { _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
const { _setAutoDescribeForTests, _waitImageTasks } = await import("../server/images/service.ts");
_setAutoDescribeForTests(false);
const { repo } = await import("../server/db/data-source.ts");
const { AssetProviders, Assets, CreditBalances, ModuleMedia, ScheduledJobs, UsageEvents } = await import("../server/db/entities.ts");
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
let mode: "ok" | "error" | "short" | "url" | "slow" | "nocost" = "ok";
let imageSizeOut = { w: 16, h: 12 };
const fake = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    seen.push({ path: req.url ?? "", auth: String(req.headers.authorization ?? ""), body });
    if (req.url === "/legacy/images") return void res.writeHead(404).end("not found");
    if (mode === "error") return void res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "upstream broke" } }));
    // 服务回一个指向内网的图片地址：Kumi 不去取（safeFetch 拦下）
    if (mode === "url") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ url: "https://10.1.2.3/x.png" }] }));
    if (mode === "slow") return void setTimeout(() => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ b64_json: png().toString("base64") }] })), 1500);
    const n = mode === "short" ? 1 : Number(body.n) || 1;
    const data = Array.from({ length: n }, () => ({ b64_json: png(imageSizeOut.w, imageSizeOut.h).toString("base64") }));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data, usage: mode === "nocost" ? { input_tokens: 12, output_tokens: 300 } : { input_tokens: 12, output_tokens: 300, cost: 0.04 } }));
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

/** 一份最小的 v4 落地页草稿（里面放一张图） */
const pageSource = (img: string) =>
  `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="lpx-format" content="4"><style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head>` +
  `<body data-pt-id="root"><section><div data-pt-type="container" class="px-6 py-12"><h1 data-pt-type="text">标题</h1><img data-pt-type="media" src="${img}" alt="" class="w-full"></div></section></body></html>`;
const uploadPng = async (as?: { cookie: string }) =>
  (await (await fetch(app.base + "/api/images", { method: "POST", headers: { cookie: as?.cookie ?? app.cookie, origin: app.base, "x-workspace-id": app.workspace, "content-type": "image/png" }, body: new Uint8Array(png()) })).json()) as { assetId: string; url: string };

test("no capability explains", async () => {
  const cap = await app.request("/images/generate");
  assert.deepEqual(cap.body, { available: false, canConfigure: true });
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
  assert.deepEqual((await app.request("/images/generate")).body, { available: false, canConfigure: true });
  // 别人私有的出图连接不被选中（调用人看不到）；沿用来的连接不出图
  const editorC = await app.addMember("editor");
  // 只有所有者能建连接：建好后改成 C 的私有连接
  const priv = await app.request("/resources", "POST", { kind: "provider", name: "C 的", data: { protocol: "openai", baseUrl: fakeBase + "/v1", model: "c", imageGeneration: true, imageModel: "img-c" }, secret: "k" });
  assert.equal(priv.status, 201, priv.text);
  const cId = (await app.request("/bootstrap", "GET", undefined, editorC)).body.user.id;
  await repo(Assets).update({ id: priv.body.id }, { visibility: "private", ownerId: cId });
  const editorD = await app.addMember("editor");
  assert.deepEqual((await app.request("/images/generate", "GET", undefined, editorD)).body, { available: false, canConfigure: false }, "别人私有的连接不被选中");
  assert.equal((await app.request("/images/generate", "GET", undefined, editorC)).body.available, true, "连接的所有者自己能用");
  await repo(Assets).delete({ id: priv.body.id });
  const inh = await app.request("/resources", "POST", { kind: "provider", name: "沿用", data: { protocol: "openai", baseUrl: fakeBase + "/v1", model: "c", imageGeneration: true, imageModel: "img-i" }, secret: "k" });
  assert.equal(inh.status, 201, inh.text);
  const inhRow = await repo(Assets).findOneByOrFail({ id: inh.body.id });
  const cfg = await repo(AssetProviders).findOneByOrFail({ id: inhRow.locatorId! });
  await repo(AssetProviders).update({ id: cfg.id }, { config: JSON.stringify({ ...JSON.parse(cfg.config), inherited: { workspaceName: "别处", available: true } }) });
  assert.deepEqual((await app.request("/images/generate")).body, { available: false, canConfigure: true });
  await app.request(`/resources/${inh.body.id}`, "DELETE");
  await repo(Assets).delete({ id: inh.body.id }).catch(() => undefined);
  const anth = await app.request("/resources", "POST", { kind: "provider", name: "A", data: { protocol: "anthropic", baseUrl: "https://api.anthropic.com", model: "c", imageGeneration: true, imageModel: "x" }, secret: "k" });
  assert.equal(anth.status, 400);
  const noModel = await app.request("/resources", "POST", { kind: "provider", name: "B", data: { protocol: "openai", baseUrl: fakeBase + "/v1", model: "c", imageGeneration: true }, secret: "k" });
  assert.equal(noModel.status, 400);
  // 打开出图后有了
  const p = await app.request("/resources", "POST", { kind: "provider", name: "能出图", data: { protocol: "openrouter", baseUrl: fakeBase + "/v1", model: "chat-1", imageGeneration: true, imageModel: "img-1" }, secret: "sk-test" });
  assert.equal(p.status, 201, p.text);
  providerId = p.body.id;
  assert.deepEqual((await app.request("/images/generate")).body, { available: true, canConfigure: true });
  // 查看者：入口说明不能用，发起 403
  const viewer = await app.addMember("viewer");
  assert.deepEqual((await app.request("/images/generate", "GET", undefined, viewer)).body, { available: false, canConfigure: false });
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
  // 入库：3 份图片资产，origin ai，归发起人；生成时不登记为页面的引用（没用上的候选不挂在页面上）
  const ids = task.items.map((i: any) => i.image.assetId);
  const rows = await repo(Assets).findBy(ids.map((id: string) => ({ id })));
  assert.equal(rows.length, 3);
  for (const r of rows) assert.equal(JSON.parse(r.summary).origin, "ai");
  assert.equal(await repo(ModuleMedia).countBy({ ownerAssetId: page.id }), 0);
  // 用上（保存草稿）之后才登记，只登记用上的那张
  const cur = (await app.request(`/landing-pages/${page.id}`)).body;
  const saved = await app.request(`/landing-pages/${page.id}/draft`, "PUT", { baseRev: cur.draftRev, source: pageSource(task.items[1].image.url) });
  assert.ok(saved.status < 300, saved.text);
  const refs = await repo(ModuleMedia).find({ where: { ownerAssetId: page.id } });
  assert.deepEqual(refs.map((r) => r.fileAssetId), [ids[1]]);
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

test("collaborator can reference the page owner's image", async () => {
  // A 的页面里用着 A 自己的（私有）图；编辑者 B 能改这个页面 → 「参考当前图」能读（与 /api/files 同一条读权限）
  const page = (await app.request("/landing-pages", "POST", { name: "协作页" })).body;
  const mine = await uploadPng();
  const unrelated = await uploadPng();
  const saved = await app.request(`/landing-pages/${page.id}/draft`, "PUT", { baseRev: page.draftRev, source: pageSource(mine.url) });
  assert.ok(saved.status < 300, saved.text);
  await repo(Assets).update({ id: page.id }, { visibility: "edit" });
  const b = await app.addMember("editor");
  seen = [];
  const ok = await generate({ prompt: "参考当前图", count: 1, aspect: "1:1", reference: { assetId: mine.assetId }, ownerAssetId: page.id }, { as: b });
  assert.equal(ok.task.status, "done", JSON.stringify(ok.task));
  assert.equal(seen[0]!.body.input_references.length, 1);
  // 生成的图归 B（发起人）
  const row = await repo(Assets).findOneByOrFail({ id: ok.task.items[0].image.assetId });
  const me = (await app.request("/bootstrap", "GET", undefined, b)).body.user.id;
  assert.equal(row.ownerId, me);
  // A 没用在任何地方的私有图：B 读不到 → reference_unusable
  const bad = await generate({ prompt: "x", count: 1, aspect: "1:1", reference: { assetId: unrelated.assetId } }, { as: b });
  assert.equal(bad.task.code, "reference_unusable");
});

test("private network urls are refused", async () => {
  // 外链参考图指向内网：读不到 → 整轮失败、不调服务
  seen = [];
  const ref = await generate({ prompt: "x", count: 1, aspect: "1:1", reference: { url: "https://10.1.2.3/ref.png" } });
  assert.equal(ref.task.code, "reference_unusable");
  assert.equal(seen.length, 0);
  // 服务回的图片地址指向内网：不去取，当作没出图
  mode = "url";
  const r = await generate({ prompt: "y", count: 1, aspect: "1:1" });
  mode = "ok";
  assert.equal(r.task.status, "failed");
  assert.equal(r.task.code, "image_gen_no_image");
});

test("generation budget fails the task without retrying", async () => {
  _setImageGenBudgetForTests(300);
  mode = "slow";
  const before = await repo(UsageEvents).countBy({ source: "image_gen" });
  const r = await generate({ prompt: "慢", count: 1, aspect: "1:1" });
  mode = "ok";
  _setImageGenBudgetForTests(null);
  assert.equal(r.task.status, "failed");
  assert.match(r.task.error, /超时/);
  // 写进了任务、不会被定时任务当出错重跑（结果保留，不是 1 分钟后重试）
  const job = await repo(ScheduledJobs).findOneByOrFail({ kind: IMAGE_GEN_JOB, key: r.start.id });
  assert.equal(job.lastError, null);
  assert.ok(Number(job.nextRunAt) > Date.now() + 30 * 60_000);
  assert.equal(await repo(UsageEvents).countBy({ source: "image_gen" }), before, "超时没出图，不计量");
  await new Promise((res) => setTimeout(res, 1500));
});

test("hosted image generation meters credits and stops at zero", async () => {
  // 去掉工作空间自带的出图连接
  const list = (await app.request("/resources?kind=provider")).body as any[];
  for (const p of (Array.isArray(list) ? list : []).filter((x) => x.data?.imageGeneration)) await app.request(`/resources/${p.id}`, "DELETE");
  for (const a of await repo(Assets).findBy({ kind: "provider" })) {
    const cfg = a.locatorId ? await repo(AssetProviders).findOneBy({ id: a.locatorId }) : null;
    if (cfg && JSON.parse(cfg.config).imageGeneration) await repo(Assets).delete({ id: a.id });
  }
  assert.equal((await app.request("/images/generate")).body.available, false);
  // 平台配了托管 Key 与出图模型、但没配单价 → 不开放（服务不返回成本时会变成免费）
  const { _setUpstreamBaseUrlForTests } = await import("../server/billing/kumi-catalog.ts");
  const { _setImageMeterForTests } = await import("../server/engine/images-gen.ts");
  process.env.KUMI_MODEL_KEY_OPENROUTER = "or-hosted-key-123456";
  process.env.KUMI_IMAGE_MODEL = "hosted/image-1";
  _setUpstreamBaseUrlForTests("openrouter", fakeBase + "/v1");
  try {
    assert.equal((await app.request("/images/generate")).body.available, false);
    process.env.KUMI_IMAGE_PRICE_MICROS = "30000";
    assert.equal((await app.request("/images/generate")).body.available, true);
    seen = [];
    const { task } = await generate({ prompt: "托管出图", count: 2, aspect: "1:1" });
    assert.equal(task.status, "done", JSON.stringify(task));
    assert.equal(seen[0]!.path, "/v1/images");
    assert.equal(seen[0]!.auth, "Bearer or-hosted-key-123456");
    assert.equal(seen[0]!.body.model, "hosted/image-1");
    const ev = (await repo(UsageEvents).find({ where: { source: "image_gen", model: "hosted/image-1" } }))[0]!;
    assert.equal(Number(ev.managed), 1);
    assert.equal(ev.providerId, null);
    assert.equal(Number(ev.costMicros), 60000, "取 max(服务成本 40000, 2 张 × 30000)");
    assert.ok(Number(ev.credits) > 0, "按成本换算积分");
    assert.ok(ev.meterKey?.startsWith("image_gen:"), "带计量幂等键");
    // 服务不返回成本：按张数 × 单价计，照样扣积分
    mode = "nocost";
    const nc = await generate({ prompt: "不报成本", count: 1, aspect: "1:1" });
    mode = "ok";
    assert.equal(nc.task.status, "done");
    const ev2 = (await repo(UsageEvents).find({ where: { source: "image_gen", model: "hosted/image-1" }, order: { at: "DESC" } }))[0]!;
    assert.equal(Number(ev2.costMicros), 30000);
    assert.ok(Number(ev2.credits) > 0);
    // 托管时计量写不进去：这一轮失败、不交图（不入库）
    _setImageMeterForTests(async () => {
      throw new Error("db down");
    });
    const filesBefore = await repo(Assets).countBy({ kind: "file" });
    const mf = await generate({ prompt: "计量失败", count: 1, aspect: "1:1" });
    _setImageMeterForTests(null);
    assert.equal(mf.task.status, "failed");
    assert.match(mf.task.error, /用量没记上/);
    assert.equal(await repo(Assets).countBy({ kind: "file" }), filesBefore, "没有交图");
    // 积分用完（免费版、余额 0）：发起就 402
    const sub = await findRow("billing_subscriptions", { workspaceId: app.workspace });
    if (sub) await updateRows("billing_subscriptions", { workspaceId: app.workspace }, { plan: "free", interval: "none" });
    else
      await insertRow("billing_subscriptions", {
        id: `bsub_ig_${Date.now()}`, workspaceId: app.workspace, plan: "free", planVersion: "2026-10", status: "active", interval: "none", currency: "USD", seats: 0, price: null, overrides: null, periodStart: Date.now() - 1000,
        periodEnd: null, trialEndsAt: null, cancelAt: null, scheduled: null, channel: "none", customerRef: null, subscriptionRef: null, paymentMethod: null, billingDetails: null, pastDueSince: null, freeMailTrial: 0, createdAt: Date.now(), updatedAt: Date.now(),
      });
    (await import("../server/billing/subscriptions.ts")).invalidateEntitlements(app.workspace);
    await (await import("../server/billing/credits.ts")).ensurePeriod(app.workspace);
    await repo(CreditBalances).update({ workspaceId: app.workspace }, { included: 0, purchased: 0, overdraftLimit: 0 });
    const out = await app.request("/images/generate", "POST", { prompt: "再来", count: 1, aspect: "1:1" });
    assert.equal(out.status, 402, out.text);
    assert.equal(out.body.code, "credits_exhausted");
  } finally {
    delete process.env.KUMI_MODEL_KEY_OPENROUTER;
    delete process.env.KUMI_IMAGE_MODEL;
    delete process.env.KUMI_IMAGE_PRICE_MICROS;
    _setUpstreamBaseUrlForTests("openrouter", undefined);
    _setImageMeterForTests(null);
  }
});
