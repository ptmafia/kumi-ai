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
  const [png, jpeg, webp, resize] = await Promise.all([import(p.png), import(p.jpeg), import(p.webp), import(p.resize)]);
  const wasm = (f) => WebAssembly.compile(readFileSync(f));
  await png.init(await wasm(p.pngWasm));
  await jpeg.init(await wasm(p.jpegWasm));
  await webp.init(await wasm(p.webpWasm));
  await resize.initResize(await wasm(p.resizeWasm));
  return { png, jpeg, webp, resize };
}
function fit(w, h) { const long = Math.max(w, h); if (long <= p.longEdge) return null; const k = p.longEdge / long; return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) }; }
parentPort.on("message", async (job) => {
  try {
    ready = ready || init();
    const c = await ready;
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
    resize: url(join(root("resize"), "index.js")),
    pngWasm: join(root("png"), "codec/pkg/squoosh_png_bg.wasm"),
    jpegWasm: join(root("jpeg"), "codec/dec/mozjpeg_dec.wasm"),
    // Node 都支持 wasm SIMD：编码器按 SIMD 版加载
    webpWasm: join(root("webp"), "codec/enc/webp_enc_simd.wasm"),
    resizeWasm: join(root("resize"), "lib/resize/pkg/squoosh_resize_bg.wasm"),
    longEdge: LONG_EDGE_MAX,
    quality: QUALITY,
  };
  return paths;
}

type Result = { ok: true; bytes: Uint8Array; width: number; height: number } | { ok: false; error: string };
type Job = { bytes: ArrayBuffer; mime: string; resolve: (r: Result) => void };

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
  w.postMessage({ bytes: job.bytes, mime: job.mime }, [job.bytes]);
}

function convertInWorker(bytes: Uint8Array, mime: string): Promise<Result> {
  const copy = bytes.slice().buffer as ArrayBuffer;
  return new Promise((resolve) => {
    queue.push({ bytes: copy, mime, resolve });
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
    return r.ok ? { bytes: r.bytes, mime: "image/webp", width: r.width, height: r.height, converted: true } : keep;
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
