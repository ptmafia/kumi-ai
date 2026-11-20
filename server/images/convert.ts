/**
 * 服务端来源的图片转 WebP（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3：Figma 导出、外链下载、粘贴地址、AI 生成）。
 * 规则同浏览器端上传管线：gif 原样；jpeg / png → WebP q0.95、长边 ≤ 4096、保留透明；webp / avif 原样。
 * 编解码用纯 wasm 的 @jsquash/*（不引入原生模块），在 worker 线程里跑（不占主线程）：最多 2 个 worker、多的排队，
 * 每张最多 20 秒，超时就结束那个 worker。转换失败、超时、像素太多（解码要占大量内存）时保留原图，不报错。
 * worker 代码以字符串内联（eval worker）：生产构建只打包 server/index.ts 一个文件，单独的 worker 文件不会进 dist。
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { imageSize } from "../../shared/images.ts";

const LONG_EDGE_MAX = 4096;
const QUALITY = 95;
/** 解码前按文件头看像素数：超过这个就不转（RGBA 一像素 4 字节，2500 万像素约 100MB） */
const PIXELS_MAX = 25_000_000;
const POOL_MAX = 2;
const JOB_TIMEOUT_MS = 20_000;

/** 按长边缩到 max 以内的尺寸（不放大） */
export function fitLongEdge(width: number, height: number, max = LONG_EDGE_MAX): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= max) return { width, height };
  const k = max / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

// worker 里跑的代码（CommonJS 脚本；包是 ESM，用 import() 按文件地址加载；wasm 从包目录读文件编译——包默认用 fetch，Node 里不可用）
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { readFileSync } = require("node:fs");
const p = workerData;
let ready = null;
async function init() {
  if (!globalThis.ImageData) globalThis.ImageData = class ImageData { constructor(data, width, height) { this.data = data; this.width = width; this.height = height; } };
  const [png, jpeg, webp, resize, pngEnc, webpDec] = await Promise.all([import(p.png), import(p.jpeg), import(p.webp), import(p.resize), import(p.pngEnc), import(p.webpDec)]);
  const wasm = (f) => WebAssembly.compile(readFileSync(f));
  const pngWasm = await wasm(p.pngWasm);
  await png.init(pngWasm);
  await pngEnc.init(pngWasm);
  await jpeg.init(await wasm(p.jpegWasm));
  await webp.init(await wasm(p.webpWasm));
  await webpDec.init(await wasm(p.webpDecWasm));
  await resize.initResize(await wasm(p.resizeWasm));
  return { png, jpeg, webp, resize, pngEnc, webpDec };
}
// 网站图标：居中裁成正方形，缩到每个尺寸，编码成 PNG
async function icons(c, img, sizes) {
  const side = Math.min(img.width, img.height);
  const x0 = Math.floor((img.width - side) / 2), y0 = Math.floor((img.height - side) / 2);
  const data = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y++) data.set(img.data.subarray(((y + y0) * img.width + x0) * 4, ((y + y0) * img.width + x0 + side) * 4), y * side * 4);
  const square = new ImageData(data, side, side);
  const out = [];
  for (const n of sizes) {
    const r = side === n ? square : await c.resize.default(square, { width: n, height: n });
    out.push(new Uint8Array(await c.pngEnc.default(r)));
  }
  return out;
}
// 分享图等定尺寸的图：居中裁成目标比例，缩放到目标尺寸，编码成 WebP
async function cover(c, img, w, h) {
  const target = w / h;
  const cw = img.width / img.height > target ? Math.floor(img.height * target) : img.width;
  const ch = img.width / img.height > target ? img.height : Math.floor(img.width / target);
  const x0 = Math.floor((img.width - cw) / 2), y0 = Math.floor((img.height - ch) / 2);
  const data = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) data.set(img.data.subarray(((y + y0) * img.width + x0) * 4, ((y + y0) * img.width + x0 + cw) * 4), y * cw * 4);
  const cropped = new ImageData(data, cw, ch);
  const r = cw === w && ch === h ? cropped : await c.resize.default(cropped, { width: w, height: h });
  return new Uint8Array(await c.webp.default(r, { quality: p.quality }));
}
function fit(w, h) { const long = Math.max(w, h); if (long <= p.longEdge) return null; const k = p.longEdge / long; return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) }; }
parentPort.on("message", async (job) => {
  try {
    ready = ready || init();
    const c = await ready;
    if (job.op === "cover") {
      const src = job.mime === "image/png" ? await c.png.default(job.bytes) : job.mime === "image/webp" ? await c.webpDec.default(job.bytes) : await c.jpeg.default(job.bytes);
      const out = await cover(c, src, job.w, job.h);
      parentPort.postMessage({ ok: true, bytes: out, width: job.w, height: job.h }, [out.buffer]);
      return;
    }
    if (job.op === "icon") {
      const src = job.mime === "image/png" ? await c.png.default(job.bytes) : job.mime === "image/webp" ? await c.webpDec.default(job.bytes) : await c.jpeg.default(job.bytes);
      const [s32, s180] = await icons(c, src, [32, 180]);
      parentPort.postMessage({ ok: true, icons: [s32, s180] }, [s32.buffer, s180.buffer]);
      return;
    }
    let img = job.mime === "image/png" ? await c.png.default(job.bytes) : await c.jpeg.default(job.bytes);
    const f = fit(img.width, img.height);
    if (f) img = await c.resize.default(img, f);
    const out = new Uint8Array(await c.webp.default(img, { quality: p.quality }));
    parentPort.postMessage({ ok: true, bytes: out, width: img.width, height: img.height }, [out.buffer]);
  } catch (e) {
    ready = null;
    parentPort.postMessage({ ok: false, error: String((e && e.message) || e) });
  }
});
`;

let paths: Record<string, string | number> | null = null;
function workerData(): Record<string, string | number> {
  if (paths) return paths;
  const require = createRequire(import.meta.url);
  const root = (p: string) => dirname(require.resolve(`@jsquash/${p}/package.json`));
  const url = (f: string) => pathToFileURL(f).href;
  paths = {
    png: url(join(root("png"), "decode.js")),
    jpeg: url(join(root("jpeg"), "decode.js")),
    webp: url(join(root("webp"), "encode.js")),
    webpDec: url(join(root("webp"), "decode.js")),
    pngEnc: url(join(root("png"), "encode.js")),
    resize: url(join(root("resize"), "index.js")),
    pngWasm: join(root("png"), "codec/pkg/squoosh_png_bg.wasm"),
    jpegWasm: join(root("jpeg"), "codec/dec/mozjpeg_dec.wasm"),
    // Node 都支持 wasm SIMD：编码器按 SIMD 版加载
    webpWasm: join(root("webp"), "codec/enc/webp_enc_simd.wasm"),
    webpDecWasm: join(root("webp"), "codec/dec/webp_dec.wasm"),
    resizeWasm: join(root("resize"), "lib/resize/pkg/squoosh_resize_bg.wasm"),
    longEdge: LONG_EDGE_MAX,
    quality: QUALITY,
  };
  return paths;
}

type Result = { ok: true; bytes: Uint8Array; width: number; height: number; icons?: undefined } | { ok: true; icons: [Uint8Array, Uint8Array]; bytes?: undefined } | { ok: false; error: string };
type Job = { op: "webp" | "icon" | "cover"; bytes: ArrayBuffer; mime: string; size?: { w: number; h: number }; resolve: (r: Result) => void };

const idle: Worker[] = [];
let live = 0;
const queue: Job[] = [];
let timeoutMs = JOB_TIMEOUT_MS;
/** 测试用：改单张的超时（null 恢复） */
export function _setConvertTimeoutForTests(ms: number | null): void {
  timeoutMs = ms ?? JOB_TIMEOUT_MS;
}

function spawnWorker(): Worker {
  live++;
  const w = new Worker(WORKER_SOURCE, { eval: true, workerData: workerData() });
  w.once("exit", () => {
    live--;
    const i = idle.indexOf(w);
    if (i >= 0) idle.splice(i, 1);
    pump();
  });
  w.on("error", () => undefined);
  w.unref();
  return w;
}

function pump(): void {
  while (queue.length && (idle.length || live < POOL_MAX)) run(idle.pop() ?? spawnWorker(), queue.shift()!);
}

function run(w: Worker, job: Job): void {
  let done = false;
  const finish = (r: Result, healthy: boolean) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    w.off("message", onMessage);
    w.off("exit", onExit);
    w.unref();
    if (healthy) idle.push(w);
    job.resolve(r);
    pump();
  };
  const onMessage = (r: Result) => finish(r, true);
  const onExit = () => finish({ ok: false, error: "worker exited" }, false);
  // 超时：结束这个 worker（wasm 里卡住时不能中断，只能整个结束），exit 时从池里去掉
  const timer = setTimeout(() => {
    finish({ ok: false, error: "timeout" }, false);
    void w.terminate();
  }, timeoutMs);
  w.ref();
  w.on("message", onMessage);
  w.once("exit", onExit);
  w.postMessage({ op: job.op, bytes: job.bytes, mime: job.mime, ...(job.size ? { w: job.size.w, h: job.size.h } : {}) }, [job.bytes]);
}

function convertInWorker(bytes: Uint8Array, mime: string, op: Job["op"] = "webp", size?: Job["size"]): Promise<Result> {
  const copy = bytes.slice().buffer as ArrayBuffer;
  return new Promise((resolve) => {
    queue.push({ op, bytes: copy, mime, ...(size ? { size } : {}), resolve });
    pump();
  });
}

export type Converted = { bytes: Uint8Array; mime: string; width: number; height: number; converted: boolean };

/** jpeg / png → WebP（缩到长边 ≤ 4096）；其余类型、转换失败或超时、像素太多原样返回 */
export async function toWebp(bytes: Uint8Array, mime: string): Promise<Converted> {
  const size = imageSize(bytes);
  const keep: Converted = { bytes, mime, width: size?.width ?? 0, height: size?.height ?? 0, converted: false };
  if (mime !== "image/png" && mime !== "image/jpeg") return keep;
  if (!size || size.width * size.height > PIXELS_MAX) return keep;
  try {
    const r = await convertInWorker(bytes, mime);
    return r.ok && r.bytes ? { bytes: r.bytes, mime: "image/webp", width: r.width, height: r.height, converted: true } : keep;
  } catch {
    return keep;
  }
}

/**
 * 服务端转 WebP，放在 worker 角色上做（server/cluster/heavy.ts）：本节点有 worker 角色（默认 all）时就地转，和 toWebp 完全一样；
 * 否则原图先存进对象存储，交给 worker 节点转，结果从对象存储取回。
 */
export async function convertForStore(workspaceId: string, bytes: Uint8Array, mime: string): Promise<Converted> {
  const { heavyHere, runHeavy } = await import("../cluster/heavy.ts");
  if (heavyHere() || (mime !== "image/png" && mime !== "image/jpeg")) return toWebp(bytes, mime);
  const { putBlob, getBlob } = await import("../blobs/store.ts");
  const src = await putBlob(workspaceId, bytes);
  const r = await runHeavy<WebpWireOut>("image_webp", workspaceId, { sha: src.sha, mime } satisfies WebpWireIn);
  return { bytes: r.converted ? new Uint8Array(await getBlob(workspaceId, r.sha)) : bytes, mime: r.mime, width: r.width, height: r.height, converted: r.converted };
}

type WebpWireIn = { sha: string; mime: string };
type WebpWireOut = { sha: string; mime: string; width: number; height: number; converted: boolean };

/** worker 节点上的转换（server/cluster/heavy.ts 的 image_webp）：原图与结果都经对象存储 */
export async function toWebpWire(workspaceId: string, i: WebpWireIn): Promise<WebpWireOut> {
  const { putBlob, getBlob } = await import("../blobs/store.ts");
  const r = await toWebp(new Uint8Array(await getBlob(workspaceId, i.sha)), i.mime);
  const sha = r.converted ? (await putBlob(workspaceId, r.bytes)).sha : i.sha;
  return { sha, mime: r.mime, width: r.width, height: r.height, converted: r.converted };
}

// ── 网站图标两档（落地页 SEO，设计 2026-11-19 §2「网站图标默认取设计规范的 Logo 生成 32/180 两档」） ──

/** png / jpeg / webp → 32 与 180 两档 PNG（居中裁成正方形）；像素太多、类型不支持、失败或超时时 null */
export async function toIcons(bytes: Uint8Array, mime: string): Promise<[Uint8Array, Uint8Array] | null> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(mime)) return null;
  const size = imageSize(bytes);
  if (size && size.width * size.height > PIXELS_MAX) return null;
  try {
    const r = await convertInWorker(bytes, mime, "icon");
    return r.ok && r.icons ? r.icons : null;
  } catch {
    return null;
  }
}

type IconsWireIn = { sha: string; mime: string };
type IconsWireOut = { s32: string; s180: string } | null;

/** worker 节点上生成两档图标（server/cluster/heavy.ts 的 image_icon）：原图与结果都经对象存储 */
export async function iconsWire(workspaceId: string, i: IconsWireIn): Promise<IconsWireOut> {
  const { putBlob, getBlob } = await import("../blobs/store.ts");
  const r = await toIcons(new Uint8Array(await getBlob(workspaceId, i.sha)), i.mime);
  if (!r) return null;
  return { s32: (await putBlob(workspaceId, r[0])).sha, s180: (await putBlob(workspaceId, r[1])).sha };
}

/** 原图（已在对象存储里，按 sha）→ 两档图标的 sha；本节点有 worker 角色时就地做，否则交给 worker 节点 */
export async function iconsForStore(workspaceId: string, sha: string, mime: string): Promise<IconsWireOut> {
  const { heavyHere, runHeavy } = await import("../cluster/heavy.ts");
  if (heavyHere()) return iconsWire(workspaceId, { sha, mime });
  return runHeavy<IconsWireOut>("image_icon", workspaceId, { sha, mime } satisfies IconsWireIn);
}

// ── 定尺寸裁切（分享图 1200×630，设计 2026-11-19 §6「AI 生成分享图」） ──

/**
 * png / jpeg / webp → 居中裁成 width:height 再缩放到这个尺寸的 WebP；类型不支持、像素太多、失败或超时时 null（调用方用原图）。
 * 只在 worker 角色上调用（出图本身是后台任务，已经在 worker 节点上跑），所以不经 heavy 转发。
 */
export async function toCover(bytes: Uint8Array, mime: string, width: number, height: number): Promise<Uint8Array | null> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(mime)) return null;
  const size = imageSize(bytes);
  if (!size || size.width * size.height > PIXELS_MAX) return null;
  try {
    const r = await convertInWorker(bytes, mime, "cover", { w: width, h: height });
    return r.ok && r.bytes ? r.bytes : null;
  } catch {
    return null;
  }
}
