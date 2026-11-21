/**
 * 发布时的字体子集化（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「发布时服务端子集化（按页面实际用字 + 语言包，纯 wasm 库）」）。
 *
 * - 子集：HarfBuzz 的 hb-subset（harfbuzzjs 1.6.4 自带的 harfbuzz-subset.wasm，独立 wasm、没有导入，直接实例化调 C 接口）；
 *   出来的 sfnt 再用 woff2-encoder 2.0.0（Google woff2 的 wasm）压成 WOFF2。WOFF2 输入先解压；WOFF 1 在主线程用 fflate 解开（shared/fonts/sfnt.ts）。
 * - 在 worker 线程里跑（不占主线程）：最多 2 个 worker、多的排队，每个字体最多 30 秒，超时结束那个 worker。
 *   worker 代码以字符串内联（eval worker）：生产构建只打包 server/index.ts 一个文件（与 server/images/convert.ts 同一做法）。
 * - 失败（坏字体、超时、子集出错）返回 null：调用方回退为整字体并记日志，不挡发布。
 * - 多节点：放在 worker 角色上做（server/cluster/heavy.ts 的 font_subset，入参 / 结果都是对象存储里的 sha）。
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { sniffFont, woffToSfnt } from "../../shared/fonts/sfnt.ts";

const POOL_MAX = 2;
const JOB_TIMEOUT_MS = 30_000;

const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { readFileSync } = require("node:fs");
const p = workerData;
let ready = null;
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
    let sfnt = new Uint8Array(job.bytes);
    if (job.woff2) sfnt = (await c.woff2.decompress(sfnt)).slice();
    const out = await c.woff2.compress(subset(c.hb, sfnt, job.cps));
    const bytes = out.slice();
    parentPort.postMessage({ ok: true, bytes }, [bytes.buffer]);
  } catch (e) {
    ready = null;
    parentPort.postMessage({ ok: false, error: String((e && e.message) || e) });
  }
});
`;

let paths: { hb: string; woff2: string } | null = null;
function workerData() {
  if (paths) return paths;
  const require = createRequire(import.meta.url);
  paths = {
    hb: join(dirname(require.resolve("harfbuzzjs")), "harfbuzz-subset.wasm"),
    woff2: pathToFileURL(require.resolve("woff2-encoder")).href,
  };
  return paths;
}

type Result = { ok: true; bytes: Uint8Array } | { ok: false; error: string };
type Job = { bytes: ArrayBuffer; woff2: boolean; cps: number[]; resolve: (r: Result) => void };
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
  w.postMessage({ bytes: job.bytes, woff2: job.woff2, cps: job.cps }, [job.bytes]);
}

/**
 * 字体字节（ttf / otf / woff / woff2）→ 只含 codepoints 的 WOFF2 子集；失败 null（原因进日志）。
 */
export async function subsetFont(bytes: Uint8Array, codepoints: number[]): Promise<Uint8Array | null> {
  const kind = sniffFont(bytes);
  if (!kind || !codepoints.length) return null;
  let input: Uint8Array;
  try {
    input = kind === "woff" ? woffToSfnt(bytes) : bytes;
  } catch {
    return null;
  }
  const copy = input.slice().buffer as ArrayBuffer;
  const r = await new Promise<Result>((resolve) => {
    queue.push({ bytes: copy, woff2: kind === "woff2", cps: codepoints, resolve });
    pump();
  });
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
