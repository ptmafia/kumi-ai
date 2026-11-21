/**
 * 发布时的字体子集化（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「发布时服务端子集化（按页面实际用字 + 语言包，纯 wasm 库）」）。
 *
 * - 子集：HarfBuzz 的 hb-subset（harfbuzzjs 1.6.4 自带的 harfbuzz-subset.wasm，独立 wasm、没有导入，直接实例化调 C 接口）；
 *   出来的 sfnt 再用 woff2-encoder 2.0.0（Google woff2 的 wasm）压成 WOFF2。WOFF2 / WOFF 1 输入在 worker 里先解开（解开大小按头部声明设上限，防解压炸弹）。
 * - 上传解析元信息时的 WOFF / WOFF2 解开也走这里（sfntInWorker）。
 * - 在 worker 线程里跑（不占主线程）：最多 2 个 worker、多的排队，每个字体最多 30 秒，超时结束那个 worker。
 *   worker 代码以字符串内联（eval worker）：生产构建只打包 server/index.ts 一个文件（与 server/images/convert.ts 同一做法）。
 * - 失败（坏字体、超时、子集出错）返回 null：调用方回退为整字体并记日志，不挡发布。
 * - 多节点：放在 worker 角色上做（server/cluster/heavy.ts 的 font_subset，入参 / 结果都是对象存储里的 sha）。
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { SFNT_MAX_BYTES, checkWoff2, sniffFont, type FontKind } from "../../shared/fonts/sfnt.ts";

const POOL_MAX = 2;
const JOB_TIMEOUT_MS = 30_000;

const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { readFileSync } = require("node:fs");
const p = workerData;
let ready = null;
const SFNT_MAX = p.sfntMax;
// WOFF 1 → sfnt：先按目录校验（表数、偏移越界、解开大小之和 ≤ 头部 totalSfntSize 且 ≤ 上限），每张表只解到声明的大小（与 shared/fonts/sfnt.ts woffToSfnt 同一规则）
function woff1(b) {
  const { unzlibSync } = require(p.fflate);
  if (b.length < 44) throw new Error("woff header too short");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const num = v.getUint16(12), total = v.getUint32(16);
  if (!num || num > 256 || 44 + num * 20 > b.length) throw new Error("woff table directory out of range");
  if (!total || total > SFNT_MAX) throw new Error("woff sfnt too large");
  let sum = 12 + num * 16;
  const ts = [];
  for (let i = 0; i < num; i++) {
    const o = 44 + i * 20, off = v.getUint32(o + 4), comp = v.getUint32(o + 8), orig = v.getUint32(o + 12);
    if (off < 44 + num * 20 || off + comp > b.length || comp > orig) throw new Error("woff table out of range");
    sum += (orig + 3) & ~3;
    if (sum > total + 4 * num || sum > SFNT_MAX) throw new Error("woff sfnt too large");
    ts.push({ tag: v.getUint32(o), sum: v.getUint32(o + 16), off, comp, orig });
  }
  const out = new Uint8Array(sum), w = new DataView(out.buffer);
  let es = 0; while (1 << (es + 1) <= num) es++;
  const sr = (1 << es) * 16;
  w.setUint32(0, v.getUint32(4)); w.setUint16(4, num); w.setUint16(6, sr); w.setUint16(8, es); w.setUint16(10, num * 16 - sr);
  let at = 12 + num * 16;
  ts.forEach((t, i) => {
    const raw = b.subarray(t.off, t.off + t.comp);
    const data = t.comp < t.orig ? unzlibSync(raw, { out: new Uint8Array(t.orig) }) : raw;
    if (data.length !== t.orig) throw new Error("woff table size mismatch");
    const o = 12 + i * 16;
    w.setUint32(o, t.tag); w.setUint32(o + 4, t.sum); w.setUint32(o + 8, at); w.setUint32(o + 12, t.orig);
    out.set(data, at);
    at += (t.orig + 3) & ~3;
  });
  return out;
}
async function toSfnt(c, b, kind) {
  if (kind === "woff") return woff1(b);
  if (kind === "woff2") {
    if (b.length < 48) throw new Error("woff2 header too short");
    const total = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(16);
    if (!total || total > SFNT_MAX) throw new Error("woff2 sfnt too large");
    const out = (await c.woff2.decompress(b)).slice();
    if (out.byteLength > SFNT_MAX) throw new Error("woff2 sfnt too large");
    return out;
  }
  return b;
}
async function init() {
  const woff2 = await import(p.woff2);
  const mod = await WebAssembly.instantiate(readFileSync(p.hb));
  return { woff2, hb: mod.instance.exports };
}
function subset(hb, sfnt, cps) {
  const heap = () => new Uint8Array(hb.memory.buffer);
  const ptr = hb.malloc(sfnt.byteLength);
  if (!ptr) throw new Error("malloc failed");
  heap().set(sfnt, ptr);
  const blob = hb.hb_blob_create(ptr, sfnt.byteLength, 2, 0, 0);
  const face = hb.hb_face_create(blob, 0);
  hb.hb_blob_destroy(blob);
  const input = hb.hb_subset_input_create_or_fail();
  if (!input) { hb.hb_face_destroy(face); hb.free(ptr); throw new Error("subset input failed"); }
  const set = hb.hb_subset_input_unicode_set(input);
  for (const cp of cps) hb.hb_set_add(set, cp);
  const sub = hb.hb_subset_or_fail(face, input);
  hb.hb_subset_input_destroy(input);
  if (!sub) { hb.hb_face_destroy(face); hb.free(ptr); throw new Error("subset failed"); }
  const rb = hb.hb_face_reference_blob(sub);
  const off = hb.hb_blob_get_data(rb, 0);
  const len = hb.hb_blob_get_length(rb);
  const out = heap().slice(off, off + len);
  hb.hb_blob_destroy(rb);
  hb.hb_face_destroy(sub);
  hb.hb_face_destroy(face);
  hb.free(ptr);
  if (!len) throw new Error("empty subset");
  return out;
}
parentPort.on("message", async (job) => {
  try {
    ready = ready || init();
    const c = await ready;
    const sfnt = await toSfnt(c, new Uint8Array(job.bytes), job.kind);
    // 只要解成 sfnt（上传时解析元信息）：不子集
    if (job.op === "sfnt") {
      const bytes = sfnt === job.bytes ? sfnt.slice() : sfnt;
      parentPort.postMessage({ ok: true, bytes }, [bytes.buffer]);
      return;
    }
    const out = await c.woff2.compress(subset(c.hb, sfnt, job.cps));
    const bytes = out.slice();
    parentPort.postMessage({ ok: true, bytes }, [bytes.buffer]);
  } catch (e) {
    ready = null;
    parentPort.postMessage({ ok: false, error: String((e && e.message) || e) });
  }
});
`;

let paths: { hb: string; woff2: string; fflate: string; sfntMax: number } | null = null;
function workerData() {
  if (paths) return paths;
  const require = createRequire(import.meta.url);
  paths = {
    hb: join(dirname(require.resolve("harfbuzzjs")), "harfbuzz-subset.wasm"),
    woff2: pathToFileURL(require.resolve("woff2-encoder")).href,
    fflate: require.resolve("fflate"),
    sfntMax: SFNT_MAX_BYTES,
  };
  return paths;
}

type Result = { ok: true; bytes: Uint8Array } | { ok: false; error: string };
type Job = { op: "subset" | "sfnt"; bytes: ArrayBuffer; kind: FontKind; cps: number[]; resolve: (r: Result) => void };
const idle: Worker[] = [];
let live = 0;
const queue: Job[] = [];
let timeoutMs = JOB_TIMEOUT_MS;
/** 测试用：改单个字体的超时（null 恢复） */
export function _setSubsetTimeoutForTests(ms: number | null): void {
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
  const timer = setTimeout(() => {
    finish({ ok: false, error: "timeout" }, false);
    void w.terminate();
  }, timeoutMs);
  w.ref();
  w.on("message", onMessage);
  w.once("exit", onExit);
  w.postMessage({ op: job.op, bytes: job.bytes, kind: job.kind, cps: job.cps }, [job.bytes]);
}

function inWorker(op: Job["op"], bytes: Uint8Array, kind: FontKind, cps: number[] = []): Promise<Result> {
  // WOFF2：解压器按表目录分配内存（wasm 里，worker 的 resourceLimits 管不到），先按表目录算解开大小，超了不进 worker
  if (kind === "woff2") {
    try {
      checkWoff2(bytes);
    } catch (e) {
      return Promise.resolve({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  const copy = bytes.slice().buffer as ArrayBuffer;
  return new Promise<Result>((resolve) => {
    queue.push({ op, bytes: copy, kind, cps, resolve });
    pump();
  });
}

/**
 * 字体字节 → sfnt（WOFF / WOFF2 在 worker 里解开：有上限、有超时，解压炸弹只会让那个 worker 被结束）；不是字体或解不开 null。
 * 上传时解析元信息用（server/fonts/service.ts），主线程只读解开后的 sfnt 的几张表。
 */
export async function sfntInWorker(bytes: Uint8Array): Promise<{ kind: FontKind; sfnt: Uint8Array } | null> {
  const kind = sniffFont(bytes);
  if (!kind) return null;
  if (kind === "ttf" || kind === "otf") return { kind, sfnt: bytes };
  const r = await inWorker("sfnt", bytes, kind);
  return r.ok ? { kind, sfnt: r.bytes } : null;
}

/**
 * 字体字节（ttf / otf / woff / woff2）→ 只含 codepoints 的 WOFF2 子集；失败 null（原因进日志）。解开与子集都在 worker 里。
 */
export async function subsetFont(bytes: Uint8Array, codepoints: number[]): Promise<Uint8Array | null> {
  const kind = sniffFont(bytes);
  if (!kind || !codepoints.length) return null;
  const r = await inWorker("subset", bytes, kind, codepoints);
  if (!r.ok) {
    const { log } = await import("../log");
    log.warn("字体子集化失败，改用整个字体", { error: r.error });
    return null;
  }
  return r.bytes;
}

type SubsetWireIn = { sha: string; cps: number[] };
type SubsetWireOut = { sha: string; bytes: number } | null;

/** worker 节点上的子集化（server/cluster/heavy.ts 的 font_subset）：原字体与结果都经对象存储 */
export async function subsetWire(workspaceId: string, i: SubsetWireIn): Promise<SubsetWireOut> {
  const { getBlob, putBlob } = await import("../blobs/store.ts");
  const out = await subsetFont(new Uint8Array(await getBlob(workspaceId, i.sha)), i.cps);
  return out ? { sha: (await putBlob(workspaceId, out)).sha, bytes: out.byteLength } : null;
}

/** 原字体（对象存储里，按 sha）→ 子集（存进对象存储）的 sha 与大小；本节点有 worker 角色时就地做，否则交给 worker 节点；失败 null */
export async function subsetForPublish(workspaceId: string, sha: string, codepoints: number[]): Promise<SubsetWireOut> {
  const { heavyHere, runHeavy } = await import("../cluster/heavy.ts");
  if (heavyHere()) return subsetWire(workspaceId, { sha, cps: codepoints });
  try {
    return await runHeavy<SubsetWireOut>("font_subset", workspaceId, { sha, cps: codepoints } satisfies SubsetWireIn);
  } catch (e) {
    const { log } = await import("../log");
    log.warn("字体子集化任务失败，改用整个字体", { error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}
