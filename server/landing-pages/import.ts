/**
 * 导入网页（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「导入」、§8、§11、§13；类型与纯函数在 shared/landing-pages/import.ts）。
 *
 * 流程（照 Ptengine 导入的检查与审阅，产物是 v4 可编辑页）：
 *   1. 发起（POST /api/landing-pages/imports）：上传 HTML（看前 4KB）/ ZIP（≤ 50MB）的字节先存进对象存储，或给网址；
 *      建一条后台任务（scheduled_jobs 种类 lp_import，键 = 导入 id；任务行的 payload 就是这次导入的状态，多节点由 worker 认领）。
 *   2. 解析（worker 节点上的任务）：取网页（与 web_fetch 同一条 safeFetch 链路）/ 解包（先读中央目录：路径穿越、符号链接、加密、ZIP64、
 *      条目数、单条与合计解压上限、压缩比，一个字节都不解就拒；通过后限量解压）→ worker 线程里的 jsdom 找出样式表与图片 → 取样式表、图片、字体
 *      （外链一律 safeFetch + 上限）→ 图片转 WebP 存进对象存储 → worker 线程里转成 v4 初稿、精简结构、预览（server/landing-pages/import-core.ts）
 *      → 识别第三方脚本 → 结果整份存对象存储（payload 只记 sha），状态 ready。进度（取图片 done / total）条件写进任务行，可离开再回来。
 *   3. 审阅（新建落地页的「导入网页」）：来源、预览（沙箱、不执行脚本、图片内联成 data:）、脚本逐个保留 / 丢弃、警告与还原风险、版权确认。
 *   4. 提交（POST …/imports/:id/commit）：图片存成图片资产（origin import）、能取到的字体存成字体资产、初稿一次写进新页面（建页时字体按字体库 → Google 补上），
 *      保留的脚本进页面「代码」（GTM 认出容器 ID 用 gtm 类型），还原风险记进页面设置（页面检查里列出，非阻止），开场指令存进对象存储：
 *      编辑器打开时直接发给落地页搭建会话，Agent 用 import_page 读原页精简结构、对照补齐与润色（统一的进编辑器交互：AI 锁定 + 进度、可停止）。
 *   导入只给发起的人看与提交；24 小时后过期删掉（失败的可以重试、换来源）。
 */
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { In, Like } from "typeorm";
import { repo } from "../db/data-source.ts";
import { ScheduledJobs } from "../db/entities.ts";
import { fail, now, requireEdit, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { IMAGE_EXT, imageSize, sniffImage } from "../../shared/images.ts";
import { FONT_MAX_BYTES, sniffFont } from "../../shared/fonts/sfnt.ts";
import { checkSnippets, CODE_LIMITS, type CodeSnippet } from "../../shared/landing-pages/code.ts";
import {
  classifyScripts,
  IMPORT_LIMITS,
  isZipHead,
  looksLikeHtml,
  snippetOf,
  zipPathProblem,
  type ImportCommitBody,
  type ImportErrorCode,
  type ImportPhase,
  type ImportResultView,
  type ImportRisk,
  type ImportRiskKind,
  type ImportScript,
  type ImportSourceInfo,
  type ImportStatus,
  type ImportView,
  type LandingPageImportLink,
  type RawScript,
} from "../../shared/landing-pages/import.ts";
import type { ImportDomainSuggestion } from "../../shared/landing-pages/import.ts";
import { isPlainWrapperStyle } from "./wrapper.ts";
import { importCore, type UnzipInput, type ConvertInput, type ConvertOutput, type CoreAsset, type DiscoverInput, type DiscoverOutput, type StructureSection } from "./import-core.ts";

export const IMPORT_JOB = "lp_import";
/** 导入留多久（过期删掉；已经转成页面的也一样，页面自己记着来源） */
export const IMPORT_TTL_MS = 24 * 60 * 60_000;
/** 一次解析的时间预算（到点按超时失败；任务本身的超时更长一点，留出写结果的时间） */
const PIPELINE_BUDGET_MS = 4 * 60_000;
const JOB_TIMEOUT_MS = 6 * 60_000;
/** 每个工作空间发起导入的频率（跨节点共享计数） */
const START_LIMIT = { n: 20, windowMs: 10 * 60_000 };
/** 预览里内联成 data: 的图片合计上限（超出的显示成空白） */
const PREVIEW_INLINE_BYTES = 12 * 1024 * 1024;
const ZIP_HOST = "zip.kumi-import.invalid";
const UPLOAD_HOST = "upload.kumi-import.invalid";

// ── worker：jsdom 解析与转换（超时整个结束） ─────────────────────────────

type CoreJob = { op: "discover" | "convert" | "unzip"; input: DiscoverInput | ConvertInput | UnzipInput; resolve: (r: { ok: true; out: unknown } | { ok: false; error: string }) => void };
const WORKER_POOL = 2;
const DISCOVER_TIMEOUT_MS = 20_000;
let convertTimeoutMs = 60_000;
/** 测试用：改转换的时限（null 恢复） */
export function _setConvertTimeoutForTests(ms: number | null): void {
  convertTimeoutMs = ms ?? 60_000;
}
let workerSource: string | null = null;
const coreWorkerSource = () =>
  (workerSource ??= `var __name = (f) => f;
const { parentPort, workerData } = require("node:worker_threads");
const { JSDOM } = require(workerData.jsdom);
const fflate = require(workerData.fflate);
const core = (${importCore.toString()})(JSDOM, fflate, ${isPlainWrapperStyle.toString()});
parentPort.on("message", (m) => {
  try { parentPort.postMessage({ ok: true, out: core[m.op](m.input) }); }
  catch (e) { parentPort.postMessage({ ok: false, error: String(e && e.message || e) }); }
});`);
const idle: Worker[] = [];
let live = 0;
const queue: CoreJob[] = [];
function spawn(): Worker {
  live++;
  const w = new Worker(coreWorkerSource(), { eval: true, workerData: { jsdom: createRequire(import.meta.url).resolve("jsdom"), fflate: createRequire(import.meta.url).resolve("fflate") }, resourceLimits: { maxOldGenerationSizeMb: 768, maxYoungGenerationSizeMb: 64, stackSizeMb: 8 } });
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
  while (queue.length && (idle.length || live < WORKER_POOL)) runCore(idle.pop() ?? spawn(), queue.shift()!);
}
function runCore(w: Worker, job: CoreJob): void {
  let done = false;
  const finish = (r: Parameters<CoreJob["resolve"]>[0], healthy: boolean) => {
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
  const onMessage = (r: Parameters<CoreJob["resolve"]>[0]) => finish(r, true);
  const onExit = () => finish({ ok: false, error: "crashed" }, false);
  const timer = setTimeout(() => {
    finish({ ok: false, error: "timeout" }, false);
    void w.terminate();
  }, job.op === "convert" ? convertTimeoutMs : DISCOVER_TIMEOUT_MS);
  w.ref();
  w.on("message", onMessage);
  w.once("exit", onExit);
  w.postMessage({ op: job.op, input: job.input });
}
function inWorker<O>(op: CoreJob["op"], input: DiscoverInput | ConvertInput | UnzipInput): Promise<{ ok: true; out: O } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    queue.push({ op, input, resolve: resolve as CoreJob["resolve"] });
    pump();
  });
}

// ── 任务行（payload 就是导入的状态） ───────────────────────────────────

type Payload = {
  v: 1;
  userId: string;
  ui: Locale;
  status: ImportStatus;
  phase?: ImportPhase;
  progress?: { done: number; total: number };
  source: ImportSourceInfo;
  /** 上传的原始字节（对象存储） */
  inputSha?: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  error?: { code: ImportErrorCode; detail?: string };
  /** 解析结果（对象存储，Manifest） */
  resultSha?: string;
  /** 结果摘要（GET 时不用读整份结果） */
  result?: ImportResultView;
  /** 正在提交（时间）：并发点两下只有一个建页 */
  committing?: number;
  pageId?: string;
  /** 每次重新开始 +1（重试时任务行换了 payload，在跑的那一趟写进度时发现不是自己的就收手） */
  run: number;
};

/** 解析结果的整份（对象存储） */
type Manifest = {
  title: string;
  lang: string;
  description: string;
  draft: string;
  previewSha: string | null;
  structure: ConvertOutput["structure"];
  assets: Record<string, { sha: string; mime: string; ext: string; width: number; height: number; bytes: number; name: string }>;
  /** 内联的 SVG（预览里当图片显示；页面里已经内联进初稿） */
  svgs?: Record<string, string>;
  fonts: { family: string; weight: number; style: "normal" | "italic"; sha: string; name: string }[];
  scripts: { item: ImportScript; parts: RawScript[]; noscripts: string[] }[];
  /** 每个区块里原页面脚本的标识（内联开头 80 字 / 外链地址）：页面脚本没保留时风险挂到区块上 */
  sectionScripts?: { ptId: string; name: string; keys: string[] }[];
  /** 服务端降级处理过的区块（开场指令列出来让 AI 逐个看） */
  degraded?: string[];
  risks: ImportRisk[];
  pageHost: string | null;
};

const parsePayload = (raw: string): Payload | null => {
  try {
    const p = JSON.parse(raw) as Payload;
    return p && p.v === 1 && typeof p.userId === "string" && typeof p.status === "string" ? p : null;
  } catch {
    return null;
  }
};

const newId = () => `imp_${randomBytes(12).toString("hex")}`;

async function loadOwn(ctx: Context, id: string): Promise<{ p: Payload; text: string; jobId: string }> {
  if (!/^imp_[a-f0-9]{24}$/.test(String(id ?? ""))) fail(404, "找不到这次导入（可能已过期）", undefined, { code: "import_missing" });
  const { getJob } = await import("../engine/scheduler.ts");
  const job = await getJob(ctx.workspaceId, IMPORT_JOB, id);
  const p = job ? parsePayload(job.payload) : null;
  // 只给发起的人看（别人的导入当作不存在）
  if (!job || !p || p.userId !== ctx.userId || p.expiresAt <= now()) fail(404, "找不到这次导入（可能已过期）", undefined, { code: "import_missing" });
  return { p: p!, text: job!.payload, jobId: job!.id };
}

/** 条件写（payload 还是读到的那份才写）；写成功返回新的文本，否则 null */
async function casPayload(jobId: string, oldText: string, next: Payload): Promise<string | null> {
  const text = JSON.stringify(next);
  const r = await repo(ScheduledJobs).createQueryBuilder().update().set({ payload: text }).where("id = :id AND payload = :old", { id: jobId, old: oldText }).execute();
  return r.affected ? text : null;
}

// ── 对外：发起、查看、列表、重试、删除、预览 ─────────────────────────────

export type StartInput = { kind: "html" | "zip"; bytes: Uint8Array; name: string } | { kind: "url"; url: string };

/** 网址规整：补 https://、只收 http(s)、去掉 # */
export function normalizeImportUrl(raw: string): string {
  let v = String(raw ?? "").trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = `https://${v}`;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    fail(400, "网址不对：填一个以 https:// 开头的网页地址", undefined, { code: "import_bad_url" });
  }
  if (u!.protocol !== "https:" && u!.protocol !== "http:") fail(400, "网址不对：填一个以 https:// 开头的网页地址", undefined, { code: "import_bad_url" });
  if (u!.username || u!.password) fail(400, "网址里不能带账号密码", undefined, { code: "import_bad_url" });
  u!.hash = "";
  if (u!.href.length > 2000) fail(400, "网址太长了", undefined, { code: "import_bad_url" });
  return u!.href;
}

/** 发起一次导入（编辑者以上）：字节先存进对象存储，建后台任务；立即返回 */
export async function startImport(ctx: Context, input: StartInput, ui: Locale): Promise<ImportView> {
  requireEdit(ctx);
  const { getModuleSettings } = await import("../modules/settings.ts");
  if (!(await getModuleSettings(ctx.workspaceId)).landing_page) fail(403, "工作空间没有开启落地页", undefined, { code: "module_disabled" });
  const { rateLimit } = await import("../cluster/ratelimit.ts");
  const rate = await rateLimit(`lp_import:${ctx.workspaceId}`, START_LIMIT.n, START_LIMIT.windowMs);
  if (!rate.ok) fail(429, "导入太频繁了，{n} 秒后再试", { n: rate.retryAfter }, { code: "rate_limited" });
  let source: ImportSourceInfo;
  let inputSha: string | undefined;
  if (input.kind === "url") {
    const url = normalizeImportUrl(input.url);
    source = { kind: "url", name: new URL(url).hostname, url };
  } else {
    const max = input.kind === "zip" ? IMPORT_LIMITS.zipBytes : IMPORT_LIMITS.htmlBytes;
    if (input.bytes.byteLength > max) {
      if (input.kind === "zip") fail(413, "ZIP 不能超过 50MB", undefined, { code: "too_large" });
      fail(413, "HTML 文件不能超过 10MB", undefined, { code: "too_large" });
    }
    if (!input.bytes.byteLength) fail(400, "文件是空的", undefined, { code: "not_html" });
    if (input.kind === "zip" && !isZipHead(input.bytes)) fail(400, "这不是 ZIP 文件", undefined, { code: "zip_unsupported" });
    if (input.kind === "html" && !looksLikeHtml(headText(input.bytes))) fail(400, "不是有效的 HTML 文件，请确认文件完整后重试", undefined, { code: "not_html" });
    const { putBlob } = await import("../blobs/store.ts");
    inputSha = (await putBlob(ctx.workspaceId, input.bytes)).sha;
    source = { kind: input.kind, name: String(input.name || (input.kind === "zip" ? "page.zip" : "index.html")).replace(/[\\/\u0000-\u001f]/g, "_").slice(0, 200), bytes: input.bytes.byteLength };
  }
  const id = newId();
  const t = now();
  const p: Payload = { v: 1, userId: ctx.userId, ui, status: "queued", source, ...(inputSha ? { inputSha } : {}), createdAt: t, updatedAt: t, expiresAt: t + IMPORT_TTL_MS, run: 1 };
  const { ensureJob, schedulerNow } = await import("../engine/scheduler.ts");
  await ensureJob(ctx.workspaceId, IMPORT_JOB, id, schedulerNow(), p);
  log.info("[lp-import] 发起导入", { id, kind: source.kind });
  return viewOf(id, p, ui);
}

/** 文件头 4KB 按文本看（UTF-16 带 BOM 的先按 UTF-16 解） */
function headText(b: Uint8Array): string {
  const head = b.subarray(0, 4096);
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder("utf-16le").decode(head);
  if (head[0] === 0xfe && head[1] === 0xff) return new TextDecoder("utf-16be").decode(head);
  return new TextDecoder("utf-8", { fatal: false }).decode(head);
}

function errorMessage(ui: Locale, e: NonNullable<Payload["error"]>): string {
  const M: Record<ImportErrorCode, string> = {
    not_html: msg("不是有效的 HTML 文件，请确认文件完整后重试"),
    no_html_entry: msg("ZIP 里没有找到 HTML 文件：请把整个网页（含 index.html）一起压缩后上传"),
    zip_unsupported: msg("不支持这种 ZIP（加密、ZIP64 或不认得的压缩方式），换一种方式重新压缩后再试"),
    zip_too_large: msg("ZIP 解压后太大或文件已损坏（单个文件 ≤ 30MB、合计 ≤ 200MB、文件数 ≤ 3000）"),
    zip_path: msg("ZIP 里有不安全的文件路径或符号链接，已拒绝"),
    too_large: msg("文件太大了"),
    fetch_refused: msg("这个网址不能读取（内网地址或不合规的地址）"),
    fetch_failed: msg("网页打不开：确认地址能在浏览器里正常访问后再试"),
    fetch_http: msg("网站返回了错误（{detail}），确认地址后再试"),
    too_complex: msg("网页能打开，但结构太复杂或太大，没能解析"),
    timeout: msg("处理超时了：网页太大或网站太慢，可以重试，或改成上传 ZIP"),
    expired: msg("导入已过期，请重新开始"),
    internal: msg("导入没有成功，可以重试"),
  };
  return translate(ui, M[e.code] ?? M.internal, { detail: e.detail ?? "" });
}

function viewOf(id: string, p: Payload, ui: Locale): ImportView {
  return {
    id,
    status: p.status,
    ...(p.phase ? { phase: p.phase } : {}),
    ...(p.progress ? { progress: p.progress } : {}),
    source: p.source,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    expiresAt: p.expiresAt,
    ...(p.error ? { error: { code: p.error.code, message: errorMessage(ui, p.error) } } : {}),
    ...(p.result && (p.status === "ready" || p.status === "committed") ? { result: p.result } : {}),
    ...(p.pageId ? { pageId: p.pageId } : {}),
  };
}

export async function getImport(ctx: Context, id: string, ui: Locale): Promise<ImportView> {
  const { p } = await loadOwn(ctx, id);
  const suggestion = await domainSuggestionFor(ctx, p).catch((e) => void log.warn("[lp-import] 域名建议没算出来", { err: e instanceof Error ? e.message : String(e) }));
  return { ...viewOf(id, p, ui), ...(suggestion ? { domainSuggestion: suggestion } : {}) };
}

/**
 * 导入网页审阅：源网址的主机就是工作空间的某个客户域名（或与它同一个主域）时，建议发到那里、沿用原路径（审阅页预选，转成页面后记在页面上）。
 * 只看调用人看得到的、没过期的域名；同一主域有多个时先挑已连接的。原路径去掉结尾的 index.html，不合路径规则时 path 为 null。
 */
async function domainSuggestionFor(ctx: Context, p: Payload): Promise<ImportDomainSuggestion | null> {
  if (p.source.kind !== "url" || !p.source.url || p.status !== "ready") return null;
  let u: URL;
  try {
    u = new URL(p.source.url);
  } catch {
    return null;
  }
  const { listDomains } = await import("../domains/service.ts");
  const list = await listDomains(ctx);
  if (!list.enabled) return null;
  const live = list.items.filter((d) => d.status !== "expired");
  if (!live.length) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const { registrableDomain } = await import("../domains/host.ts");
  const exact = live.find((d) => d.host === host) ?? null;
  const reg = registrableDomain(host);
  const pick =
    exact ??
    live
      .filter((d) => registrableDomain(d.host) === reg)
      .sort((a, b) => Number(b.status === "active") - Number(a.status === "active") || a.host.localeCompare(b.host))[0] ??
    null;
  if (!pick) return null;
  const { normalizePath, validatePath } = await import("../../shared/domains/path.ts");
  // i18n-ignore：结构 · 网址路径结尾的首页文件名 index.html（没命中就按原路径建议）
  const path = normalizePath(u.pathname.replace(/\/index\.html?$/i, "/"));
  return { domainId: pick.id, host: pick.host, unicode: pick.unicode, status: pick.status, exact: !!exact, path: validatePath(path) ? null : path };
}

/** 我最近的导入（没转成页面、没过期的；最多 10 条） */
export async function listImports(ctx: Context, ui: Locale): Promise<ImportView[]> {
  // 只取我的（payload 里的 userId；JSON 写法固定），再按导入自己的更新时间排
  const rows = await repo(ScheduledJobs).find({ where: { workspaceId: ctx.workspaceId, kind: IMPORT_JOB, payload: Like(`%"userId":${JSON.stringify(ctx.userId)}%`) }, select: { id: true, key: true, payload: true } });
  const t = now();
  return rows
    .map((r) => ({ id: r.key, p: parsePayload(r.payload) }))
    .filter((x): x is { id: string; p: Payload } => !!x.p && x.p.userId === ctx.userId && x.p.expiresAt > t && x.p.status !== "committed")
    .sort((a, b) => b.p.updatedAt - a.p.updatedAt)
    .slice(0, 10)
    .map((x) => viewOf(x.id, x.p, ui));
}

/** 重试（失败的，或想重新取一遍网页）：状态回到排队，从头再来 */
export async function retryImport(ctx: Context, id: string, ui: Locale): Promise<ImportView> {
  requireEdit(ctx);
  const { p, text, jobId } = await loadOwn(ctx, id);
  if (p.status === "committed") fail(409, "这次导入已经转成页面了", undefined, { code: "import_committed" });
  if (p.status === "queued" || p.status === "running") return viewOf(id, p, ui);
  if (p.committing && now() - p.committing < 120_000) fail(409, "正在转成页面，请稍候", undefined, { code: "import_busy" });
  const t = now();
  const { error: _e, result: _r, resultSha: _s, phase: _ph, progress: _pr, committing: _c, ...rest } = p;
  const next: Payload = { ...rest, status: "queued", updatedAt: t, expiresAt: Math.max(p.expiresAt, t + IMPORT_TTL_MS), run: p.run + 1 };
  const written = await casPayload(jobId, text, next);
  if (!written) fail(409, "这次导入刚被别处改过，请刷新再试", undefined, { code: "import_busy" });
  await repo(ScheduledJobs).update({ id: jobId }, { nextRunAt: Date.now(), status: "idle" });
  const { kickScheduler } = await import("../engine/scheduler.ts");
  kickScheduler();
  return viewOf(id, next, ui);
}

/** 删掉一次导入（取消正在处理的、清掉不要的）；已转成的页面不受影响 */
export async function deleteImport(ctx: Context, id: string): Promise<void> {
  await loadOwn(ctx, id);
  const { removeJob } = await import("../engine/scheduler.ts");
  await removeJob(ctx.workspaceId, IMPORT_JOB, id);
}

async function manifestOf(workspaceId: string, sha: string): Promise<Manifest> {
  const { getBlobText } = await import("../blobs/store.ts");
  return JSON.parse(await getBlobText(workspaceId, sha)) as Manifest;
}

const PIXEL = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

/** 审阅页的预览：原页（已去掉脚本等）里的图片换成 data:（合计 12MB 以内，超出的显示成空白） */
export async function importPreview(ctx: Context, id: string): Promise<{ html: string }> {
  const { p } = await loadOwn(ctx, id);
  if (!p.resultSha || (p.status !== "ready" && p.status !== "committed")) fail(409, "还在处理，预览稍后就有", undefined, { code: "import_not_ready" });
  const m = await manifestOf(ctx.workspaceId, p.resultSha!);
  if (!m.previewSha) return { html: "" };
  const { getBlob, getBlobText } = await import("../blobs/store.ts");
  let html = await getBlobText(ctx.workspaceId, m.previewSha);
  let budget = PREVIEW_INLINE_BYTES;
  const cache = new Map<string, string>();
  const keys = [...new Set([...html.matchAll(/kumi-asset:(\w+)/g)].map((x) => x[1]!))];
  for (const k of keys) {
    const a = m.assets[k];
    const svg = m.svgs?.[k];
    if (svg && svg.length <= budget) {
      // 预览里的 SVG 当图片显示（<img> 里的 SVG 不执行脚本）
      budget -= svg.length;
      cache.set(k, `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
      continue;
    }
    if (!a || a.bytes > budget) {
      cache.set(k, PIXEL);
      continue;
    }
    const bytes = await getBlob(ctx.workspaceId, a.sha).catch(() => null);
    if (!bytes) {
      cache.set(k, PIXEL);
      continue;
    }
    budget -= bytes.byteLength;
    cache.set(k, `data:${a.mime};base64,${bytes.toString("base64")}`);
  }
  html = html.replace(/kumi-asset:(\w+)/g, (_m, k: string) => cache.get(k) ?? PIXEL);
  return { html };
}

// ── 解析（后台任务） ───────────────────────────────────────────────────

class ImportFailure extends Error {
  constructor(
    public readonly code: ImportErrorCode,
    public readonly detail?: string,
  ) {
    super(code);
  }
}

type Progress = (phase: ImportPhase, progress?: { done: number; total: number }) => Promise<void>;

const decodeUtf16 = (b: Uint8Array): string | null => (b[0] === 0xff && b[1] === 0xfe ? new TextDecoder("utf-16le").decode(b) : b[0] === 0xfe && b[1] === 0xff ? new TextDecoder("utf-16be").decode(b) : null);

/** 压缩包：先读中央目录核对（不解压任何字节），再限量解压要用的条目 */
export async function unpackZip(bytes: Uint8Array): Promise<{ files: Map<string, Uint8Array>; entry: string; count: number }> {
  const { zipDirectory, ZipLimitError } = await import("../engine/safe-zip.ts");
  let dir;
  try {
    dir = zipDirectory(bytes, IMPORT_LIMITS.zipEntries);
  } catch (e) {
    if (e instanceof ZipLimitError) throw new ImportFailure(e.reason === "entries" ? "zip_too_large" : "zip_unsupported");
    throw new ImportFailure("zip_unsupported");
  }
  // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
  const WANTED = /\.(?:html?|css|png|jpe?g|gif|webp|avif|svg|woff2?|ttf|otf|js)$/i;
  let total = 0;
  /** 中央目录里的每个名字：要解的给目录里写的大小，不要的给 -1（本地头里出现目录里没有的名字 = 两处不一致，拒） */
  // 键是 fflate 解压时用的名字（没有 UTF-8 标志按 latin1），不用普通对象（名字可能是 __proto__ 之类）
  const allowed: Record<string, number> = Object.create(null);
  const names = new Set<string>();
  /** fflate 的名字 → 给页面用的名字（没标志的包里的 UTF-8 / Shift_JIS 名字，HTML 里引用的是它） */
  const display = new Map<string, string>();
  for (const e of dir) {
    if (zipPathProblem(e.name) || zipPathProblem(e.displayName)) throw new ImportFailure("zip_path", e.displayName.slice(0, 120));
    // 重复的文件名（解压时后一个会悄悄盖掉前一个）
    if (names.has(e.name) || names.has(`\u0000${e.displayName}`)) throw new ImportFailure("zip_path", e.displayName.slice(0, 120));
    names.add(e.name);
    names.add(`\u0000${e.displayName}`);
    display.set(e.name, e.displayName);
    allowed[e.name] = -1;
    if (e.symlink) throw new ImportFailure("zip_path", e.name.slice(0, 120));
    if (e.directory) continue;
    if (e.encrypted) throw new ImportFailure("zip_unsupported");
    if (e.compression !== 0 && e.compression !== 8) throw new ImportFailure("zip_unsupported");
    if (!WANTED.test(e.displayName) || e.displayName.startsWith("__MACOSX/") || /(?:^|\/)\._/.test(e.displayName)) continue;
    if (e.size > IMPORT_LIMITS.zipEntryBytes) throw new ImportFailure("zip_too_large");
    // 压缩比：解压后超过 1MB 的条目，比压缩后大 100 倍以上按压缩炸弹拒
    if (e.size > 1024 * 1024 && e.size > Math.max(1, e.compressedSize) * IMPORT_LIMITS.zipRatio) throw new ImportFailure("zip_too_large");
    total += e.size;
    if (total > IMPORT_LIMITS.zipTotalBytes) throw new ImportFailure("zip_too_large");
    allowed[e.name] = e.size;
  }
  // 解压在 worker 线程里（有超时，可整体结束）
  const r = await inWorker<Record<string, Uint8Array>>("unzip", { bytes, allowed, maxEntry: IMPORT_LIMITS.zipEntryBytes, maxTotal: IMPORT_LIMITS.zipTotalBytes });
  if (!r.ok) throw new ImportFailure(r.error === "format" ? "zip_unsupported" : r.error === "timeout" ? "timeout" : "zip_too_large");
  const raw = r.out;
  const files = new Map<string, Uint8Array>();
  for (const [name, b] of Object.entries(raw)) files.set(display.get(name) ?? name, b);
  // 入口：最浅一层的 index.html，没有就最浅一层里最大的 .html
  const htmls = [...files.keys()].filter((n) => /\.html?$/i.test(n));
  if (!htmls.length) throw new ImportFailure("no_html_entry");
  const depth = (n: string) => n.split("/").length;
  const min = Math.min(...htmls.map(depth));
  const shallow = htmls.filter((n) => depth(n) === min);
  // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
  const entry = shallow.find((n) => /(?:^|\/)index\.html?$/i.test(n)) ?? shallow.sort((a, b) => files.get(b)!.byteLength - files.get(a)!.byteLength)[0]!;
  return { files, entry, count: dir.filter((e) => !e.directory).length };
}

/** 样式表里的 url() / @import 改成绝对地址（相对样式表自己的地址） */
export function absolutizeCss(text: string, base: string): string {
  const fix = (u: string) => {
    const v = u.trim();
    if (!v || v.startsWith("data:") || v.startsWith("#")) return v;
    try {
      return new URL(v, base).href;
    } catch {
      return v;
    }
  };
  return text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (_m, q: string, u: string) => `url(${q}${fix(u)}${q})`).replace(/@import\s+(['"])([^'"]+)\1/gi, (_m, q: string, u: string) => `@import ${q}${fix(u)}${q}`);
}

type FontFaceRef = { family: string; weight: number; style: "normal" | "italic"; url: string };
/** 样式里的图片地址（不含字体）与 @font-face（每个取一个最好的格式） */
export function cssRefs(text: string): { images: string[]; fonts: FontFaceRef[]; imports: string[] } {
  const images: string[] = [];
  const fonts: FontFaceRef[] = [];
  const imports: string[] = [];
  const faces = text.match(/@font-face\s*\{[^}]*\}/gi) ?? [];
  const faceUrls = new Set<string>();
  for (const f of faces) {
    // 家族名与转换里同一规则：只留字母、数字、空格、点、下划线、连字符
    const family = (/font-family\s*:\s*(['"]?)([^;'"}]+)\1/i.exec(f)?.[2] ?? "").replace(/[^\p{L}\p{N} _.-]+/gu, " ").replace(/\s+/g, " ").trim();
    const urls = [...f.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)(?:\s*format\(\s*['"]?([\w-]+)['"]?\s*\))?/gi)].map((m) => ({ url: m[2]!.trim(), format: (m[3] ?? "").toLowerCase() }));
    for (const u of urls) faceUrls.add(u.url);
    if (!family || !urls.length) continue;
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    const rank = (u: { url: string; format: string }) => (u.format === "woff2" || /\.woff2(?:$|\?)/i.test(u.url) ? 4 : u.format === "woff" || /\.woff(?:$|\?)/i.test(u.url) ? 3 : /truetype|opentype/.test(u.format) || /\.(?:ttf|otf)(?:$|\?)/i.test(u.url) ? 2 : 0);
    const best = urls.filter((u) => rank(u) > 0 && /^https?:\/\//.test(u.url)).sort((a, b) => rank(b) - rank(a))[0];
    if (!best) continue;
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    const w = /font-weight\s*:\s*(\d{3}|bold|normal)/i.exec(f)?.[1] ?? "400";
    const weight = w === "bold" ? 700 : w === "normal" ? 400 : Math.min(900, Math.max(100, Math.round(Number(w) / 100) * 100));
    fonts.push({ family: family.slice(0, 100), weight, style: /font-style\s*:\s*italic/i.test(f) ? "italic" : "normal", url: best.url });
  }
  for (const m of text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) {
    const u = m[2]!.trim();
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    if (faceUrls.has(u) || !/^https?:\/\//.test(u) || /\.(?:woff2?|ttf|otf|eot)(?:$|\?)/i.test(u)) continue;
    images.push(u);
  }
  for (const m of text.matchAll(/@import\s+(?:url\(\s*)?(['"])([^'"]+)\1/gi)) imports.push(m[2]!);
  return { images: [...new Set(images)], fonts, imports };
}

/** 并发跑（最多 n 个） */
async function pool<T>(items: T[], n: number, fn: (x: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i]!, i);
      }
    }),
  );
}

const labelsFor = (ui: Locale) => ({
  header: translate(ui, msg("页头")),
  footer: translate(ui, msg("页脚")),
  nav: translate(ui, msg("导航")),
  hero: translate(ui, msg("首屏")),
  section: translate(ui, msg("区块 {n}")),
  imageFrom: translate(ui, msg("原图：{name}")),
});

/** 一次解析（worker 节点上）：结果写进对象存储，返回结果的 sha 与摘要 */
export async function runImport(workspaceId: string, p: Payload, progress: Progress, signal: AbortSignal): Promise<{ resultSha: string; result: ImportResultView }> {
  const started = Date.now();
  const left = () => PIPELINE_BUDGET_MS - (Date.now() - started);
  const checkTime = () => {
    if (signal.aborted) throw signal.reason ?? new Error("aborted");
    if (left() <= 0) throw new ImportFailure("timeout");
  };
  const { fetchResource, decodeHtml } = await import("../engine/web-tools.ts");
  const { getBlob, putBlob } = await import("../blobs/store.ts");
  let html: string;
  let baseUrl: string;
  let pageHost: string | null = null;
  let files: Map<string, Uint8Array> | null = null;
  let entry: string | undefined;
  let fileCount: number | undefined;
  const risks: ImportRisk[] = [];
  const addRisk = (kind: ImportRiskKind, detail?: string) => {
    const cur = risks.find((r) => r.kind === kind && !r.ptId);
    if (cur) cur.count++;
    else risks.push({ kind, count: 1, ...(detail ? { detail } : {}) });
  };

  // 1. 取到入口 HTML
  if (p.source.kind === "url") {
    await progress("fetch");
    const r = await fetchResource(p.source.url!, { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", max: IMPORT_LIMITS.parseHtmlBytes, timeoutMs: 20_000, accepts: (t) => !t || t === "text/html" || t === "application/xhtml+xml", signal });
    if (!r.ok) {
      if (r.code === "refused") throw new ImportFailure("fetch_refused");
      if (r.code === "http_error") throw new ImportFailure("fetch_http", `HTTP ${r.status}`);
      if (r.code === "bad_type") throw new ImportFailure("not_html");
      if (r.code === "timeout") throw new ImportFailure("timeout");
      throw new ImportFailure("fetch_failed");
    }
    html = decodeHtml(r.bytes, r.contentType ? `${r.contentType}` : "");
    if (r.truncated) addRisk("truncated");
    baseUrl = r.url;
    pageHost = new URL(r.url).hostname.toLowerCase();
  } else {
    await progress("unpack");
    const bytes = new Uint8Array(await getBlob(workspaceId, p.inputSha!));
    if (p.source.kind === "zip") {
      const z = await unpackZip(bytes);
      files = z.files;
      entry = z.entry;
      fileCount = z.count;
      const eb = files.get(entry)!;
      html = decodeUtf16(eb) ?? decodeHtml(Buffer.from(eb), "");
      baseUrl = `https://${ZIP_HOST}/${entry.split("/").map(encodeURIComponent).join("/")}`;
    } else {
      html = decodeUtf16(bytes) ?? decodeHtml(Buffer.from(bytes), "");
      baseUrl = `https://${UPLOAD_HOST}/${encodeURIComponent(p.source.name || "index.html")}`;
    }
    if (!looksLikeHtml(html.slice(0, 4096))) throw new ImportFailure("not_html");
  }
  if (html.length > IMPORT_LIMITS.parseHtmlBytes) {
    html = html.slice(0, IMPORT_LIMITS.parseHtmlBytes);
    addRisk("truncated");
  }
  const { nestingDepth, DEPTH_MAX } = await import("../engine/web-tools.ts");
  if (nestingDepth(html) > DEPTH_MAX) throw new ImportFailure("too_complex");
  checkTime();

  // 2. 找出样式表与图片
  const disc = await inWorker<DiscoverOutput>("discover", { html, baseUrl });
  if (!disc.ok) throw new ImportFailure(disc.error === "timeout" ? "timeout" : "too_complex");
  const d = disc.out;
  const zipPath = (url: string): string | null => {
    try {
      const u = new URL(url);
      return u.hostname === ZIP_HOST ? decodeURIComponent(u.pathname.slice(1)) : null;
    } catch {
      return null;
    }
  };
  const isLocal = (url: string) => {
    try {
      const h = new URL(url).hostname;
      return h === ZIP_HOST || h === UPLOAD_HOST;
    } catch {
      return true;
    }
  };
  /** 取一份资源：压缩包里的直接读，外链走 safeFetch（上传的单个 HTML 里的相对地址取不到） */
  const load = async (url: string, o: { accept: string; max: number; timeoutMs: number; accepts?: (t: string) => boolean }): Promise<{ bytes: Uint8Array; type: string } | null> => {
    const zp = zipPath(url);
    if (zp !== null) {
      const b = files?.get(zp) ?? files?.get(zp.replace(/^\.\//, ""));
      return b && b.byteLength <= o.max ? { bytes: b, type: "" } : null;
    }
    if (isLocal(url)) return null;
    checkTime();
    const r = await fetchResource(url, { ...o, timeoutMs: Math.min(o.timeoutMs, Math.max(1000, left())), signal });
    return r.ok && !r.truncated ? { bytes: new Uint8Array(r.bytes), type: r.contentType } : null;
  };
  await progress("assets", { done: 0, total: 0 });
  const css: ConvertInput["css"] = [];
  let cssTotal = 0;
  const fontFaces: FontFaceRef[] = [];
  const cssImages: string[] = [];
  // 样式表并发取（最多 6 个同时），按页面里的顺序拼
  const cssLoads = new Map<string, Promise<{ bytes: Uint8Array; type: string } | null>>();
  const loadCss = (href: string) => {
    let pr = cssLoads.get(href);
    if (!pr) {
      pr = load(href, { accept: "text/css,*/*;q=0.1", max: 1024 * 1024, timeoutMs: 12_000, accepts: (t) => !t || t === "text/css" || t === "text/plain" }).catch(() => null);
      cssLoads.set(href, pr);
    }
    return pr;
  };
  const sheets = d.stylesheets.slice(0, IMPORT_LIMITS.stylesheets);
  if (Math.max(d.stylesheetCount ?? 0, d.stylesheets.length) > sheets.length) addRisk("styles_partial");
  void pool(sheets, 6, async (s) => void (await loadCss(s.href)));
  const takeCss = async (href: string, media: string, depth: number) => {
    if (css.length >= IMPORT_LIMITS.stylesheets || cssTotal >= IMPORT_LIMITS.cssBytes) return;
    const got = await loadCss(href);
    if (!got) return;
    let text = absolutizeCss(new TextDecoder("utf-8", { fatal: false }).decode(got.bytes), href);
    const refs = cssRefs(text);
    // @import 一层：先取被引的，再放自己
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    if (depth < 2) for (const imp of refs.imports.slice(0, 8)) if (!/fonts\.googleapis\.com/.test(imp)) await takeCss(imp, media, depth + 1);
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    text = text.replace(/@import[^;]+;/g, (m) => (/fonts\.googleapis\.com/.test(m) ? m : ""));
    if (cssTotal + text.length > IMPORT_LIMITS.cssBytes) {
      addRisk("styles_partial");
      return;
    }
    cssTotal += text.length;
    css.push({ href, text, media });
    fontFaces.push(...refs.fonts);
    cssImages.push(...refs.images);
  };
  for (const s of sheets) await takeCss(s.href, s.media, 0);
  const inline = cssRefs(absolutizeCss(d.inlineCss, baseUrl));
  fontFaces.push(...inline.fonts);
  cssImages.push(...inline.images);
  checkTime();

  // 3. 图片（HTML 里的在前，样式里的在后）与字体
  const imageUrls = [...new Set([...d.images, ...cssImages])].slice(0, IMPORT_LIMITS.images);
  const assets: Manifest["assets"] = {};
  const coreAssets: Record<string, CoreAsset> = {};
  let n = 0;
  let totalBytes = 0;
  let done = 0;
  let failed = 0;
  const { toWebp } = await import("../images/convert.ts");
  await progress("assets", { done: 0, total: imageUrls.length });
  let lastBeat = Date.now();
  await pool(imageUrls, 6, async (url) => {
    try {
      if (left() <= 30_000) return void failed++;
      const got = await load(url, { accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml;q=0.9,*/*;q=0.1", max: IMPORT_LIMITS.imageBytes, timeoutMs: 12_000, accepts: (t) => !t || t.startsWith("image/") || t === "application/octet-stream" || t === "binary/octet-stream" || t === "text/plain" || t === "text/xml" });
      if (!got || totalBytes + got.bytes.byteLength > IMPORT_LIMITS.imagesTotalBytes) return void failed++;
      const name = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "").slice(0, 100) || "image";
      const head = new TextDecoder("utf-8", { fatal: false }).decode(got.bytes.subarray(0, 512)).trimStart();
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      if (got.type === "image/svg+xml" || /^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)?(?:<!doctype svg[^>]*>\s*)?<svg[\s>]/i.test(head)) {
        // SVG 不收成图片资产（能带脚本）：小的内联进页面（转换时去掉脚本、事件、外链）
        if (got.bytes.byteLength > 100 * 1024) return void failed++;
        coreAssets[url] = { key: `k${++n}`, kind: "svg", svg: new TextDecoder("utf-8", { fatal: false }).decode(got.bytes) };
        totalBytes += got.bytes.byteLength;
        return;
      }
      const mime = sniffImage(got.bytes);
      if (!mime) return void failed++;
      const conv = await toWebp(got.bytes, mime);
      const ref = await putBlob(workspaceId, conv.bytes);
      const key = `k${++n}`;
      const size = imageSize(conv.bytes);
      assets[key] = { sha: ref.sha, mime: conv.mime, ext: IMAGE_EXT[conv.mime]!, width: conv.width || size?.width || 0, height: conv.height || size?.height || 0, bytes: conv.bytes.byteLength, name };
      coreAssets[url] = { key, kind: "image", width: assets[key]!.width, height: assets[key]!.height };
      totalBytes += conv.bytes.byteLength;
    } catch (e) {
      if (signal.aborted) throw e;
      failed++;
    } finally {
      done++;
      // 进度最多每 400ms 写一次
      if (Date.now() - lastBeat > 400 || done === imageUrls.length) {
        lastBeat = Date.now();
        await progress("assets", { done, total: imageUrls.length });
      }
    }
  });
  checkTime();
  const fonts: Manifest["fonts"] = [];
  const seenFont = new Set<string>();
  for (const f of fontFaces) {
    if (fonts.length >= IMPORT_LIMITS.fonts || left() <= 30_000) break;
    const k = `${f.family}|${f.weight}|${f.style}`;
    if (seenFont.has(k)) continue;
    seenFont.add(k);
    const got = await load(f.url, { accept: "font/woff2,font/woff,font/ttf,font/otf,*/*;q=0.1", max: FONT_MAX_BYTES, timeoutMs: 15_000 }).catch(() => null);
    if (!got || !sniffFont(got.bytes)) continue;
    const ref = await putBlob(workspaceId, got.bytes);
    fonts.push({ family: f.family, weight: f.weight, style: f.style, sha: ref.sha, name: decodeURIComponent(new URL(f.url).pathname.split("/").pop() ?? "").slice(0, 100) || `${f.family}.woff2` });
  }
  checkTime();

  // 4. 转换（样式太多算不完时退一步：不算样式，只按结构转）
  await progress("convert");
  const input: ConvertInput = { html, baseUrl, css, assets: coreAssets, keepRemote: p.source.kind === "url", labels: labelsFor(p.ui), maxSections: IMPORT_LIMITS.sections };
  let conv = await inWorker<ConvertOutput>("convert", input);
  if (!conv.ok) {
    log.warn("[lp-import] 按样式转换失败，改成只按结构转", { error: conv.error });
    checkTime();
    conv = await inWorker<ConvertOutput>("convert", { ...input, noStyles: true });
  }
  if (!conv.ok) throw new ImportFailure(conv.error === "timeout" ? "timeout" : "too_complex");
  const out = conv.out;
  if (!out.stats.sections) throw new ImportFailure("too_complex");

  // 5. 脚本、风险、结果
  // 压缩包 / 上传页面里的本地脚本：地址写成 zip:<路径>，内容从包里带上（上传的单个 HTML 引用的本地文件取不到）
  const scripts: RawScript[] = d.scripts.map((s) => {
    if (!s.src || !isLocal(s.src)) return s as RawScript;
    const zp = zipPath(s.src);
    const b = zp !== null ? files?.get(zp) : undefined;
    const name = zp ?? decodeURIComponent(new URL(s.src).pathname.slice(1));
    return { ...s, src: `zip:${name}`, ...(b && b.byteLength <= 64 * 1024 ? { code: new TextDecoder("utf-8", { fatal: false }).decode(b) } : {}) } as RawScript;
  });
  const cls = classifyScripts(scripts, d.noscripts, pageHost);
  for (const r of out.risks) risks.push({ kind: r.kind as ImportRiskKind, count: r.count, ...(r.detail ? { detail: r.detail } : {}), ...(r.ptId ? { ptId: r.ptId } : {}), ...(r.section ? { section: r.section } : {}) });
  if (failed && !risks.some((r) => r.kind === "image_missing")) risks.push({ kind: "image_missing", count: failed });
  const previewSha = out.preview ? (await putBlob(workspaceId, out.preview)).sha : null;
  const usedImages = out.usedAssets.filter((k) => assets[k]);
  const manifest: Manifest = {
    title: d.title,
    lang: d.lang,
    description: d.description,
    draft: out.draft,
    previewSha,
    structure: { ...out.structure, title: d.title, description: d.description },
    assets: Object.fromEntries(usedImages.map((k) => [k, assets[k]!])),
    svgs: Object.fromEntries(Object.values(coreAssets).filter((a) => a.kind === "svg" && a.svg).map((a) => [a.key, a.svg!])),
    fonts,
    scripts: [...cls.groups.values()],
    sectionScripts: out.sectionScripts,
    degraded: out.degraded,
    risks,
    pageHost,
  };
  const ref = await putBlob(workspaceId, JSON.stringify(manifest));
  const pageScripts = cls.scripts.filter((s) => s.kind === "page");
  const result: ImportResultView = {
    title: d.title,
    lang: d.lang,
    sections: out.stats.sections,
    images: { stored: usedImages.length, failed: out.missingImages.length },
    fonts: { families: [...new Set([...out.fonts, ...fonts.map((f) => f.family)])].slice(0, 12), files: fonts.length },
    scripts: cls.scripts.filter((s) => s.kind !== "page"),
    pageScripts: { count: pageScripts.length, keepable: pageScripts.filter((s) => s.keepable).length },
    risks,
    ...(entry ? { entry, files: fileCount } : {}),
  };
  log.info("[lp-import] 解析完成", { sections: out.stats.sections, images: usedImages.length, failed, ms: Date.now() - started, styles: out.stats.styles });
  return { resultSha: ref.sha, result };
}

/** 登记任务种类 lp_import（server/index.ts 启动时调用；worker 节点认领） */
export async function registerImportJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(IMPORT_JOB, {
    timeoutMs: JOB_TIMEOUT_MS,
    async handler(sys, job, o) {
      const p = parsePayload(job.payload);
      if (!p) return { nextRunAt: null };
      // 做完的（ready / failed / committed）：留到过期再删
      if (p.status !== "queued" && p.status !== "running") return p.expiresAt <= o.now ? { nextRunAt: null } : { nextRunAt: p.expiresAt, expectPayload: job.payload };
      let text = job.payload;
      let cur: Payload = { ...p, status: "running", updatedAt: now() };
      /** 条件写进度：任务行被重试 / 删除顶掉了就收手 */
      const save = async (next: Payload): Promise<void> => {
        const w = await casPayload(job.id, text, next);
        if (!w) throw new Superseded();
        text = w;
        cur = next;
      };
      try {
        await save(cur);
        const progress: Progress = async (phase, prog) => save({ ...cur, phase, ...(prog ? { progress: prog } : {}), updatedAt: now() });
        const r = await runImport(sys.workspaceId, cur, progress, o.signal);
        const { phase: _ph, progress: _pr, ...rest } = cur;
        await save({ ...rest, status: "ready", resultSha: r.resultSha, result: r.result, updatedAt: now() });
      } catch (e) {
        if (e instanceof Superseded) return { nextRunAt: o.now };
        // 停机中止（不是我们自己的超时）：放回去，别的节点接着做
        if (o.signal.aborted && !(e instanceof ImportFailure)) throw e;
        const f = e instanceof ImportFailure ? e : null;
        if (!f) log.warn("[lp-import] 解析出错", { key: job.key, err: e instanceof Error ? e.message : String(e) });
        const { phase: _ph, progress: _pr, ...rest } = cur;
        try {
          await save({ ...rest, status: "failed", error: { code: f?.code ?? "internal", ...(f?.detail ? { detail: f.detail } : {}) }, updatedAt: now() });
        } catch (e2) {
          if (e2 instanceof Superseded) return { nextRunAt: o.now };
          throw e2;
        }
      }
      return { nextRunAt: cur.expiresAt, expectPayload: text };
    },
  });
}
class Superseded extends Error {}

// ── 提交：转成可编辑页面 ───────────────────────────────────────────────

const RISK_TEXT: Record<ImportRiskKind, string> = {
  iframe: msg("嵌入内容（视频、地图等）{n} 处没有还原"),
  canvas: msg("画布动画 {n} 处没有还原"),
  form: msg("表单 {n} 个已留成 Kumi 表单区块：在页面检查里选一份表单"),
  video: msg("压缩包里的视频 {n} 个没有带过来"),
  carousel: msg("轮播 {n} 处按静态排列还原：可以换成内置轮播组件"),
  animation: msg("页面的动画效果没有还原"),
  fixed: msg("悬浮固定的元素 {n} 处按普通位置放了"),
  image_missing: msg("图片 {n} 张没取到，用了占位或原地址"),
  styles_partial: msg("样式太多，只按结构还原了一部分"),
  truncated: msg("页面太长，后面的内容没有全部转换"),
  page_scripts: msg("页面自己的脚本没有保留：原来的交互（折叠、切换等）需要重新做"),
  code_budget: msg("保留的代码超出页面代码上限，{n} 条没有放进去"),
  gradient: msg("渐变背景 {n} 处没有还原"),
};
export const importRiskText = (ui: Locale, r: Pick<ImportRisk, "kind" | "count">): string => translate(ui, RISK_TEXT[r.kind] ?? RISK_TEXT.animation, { n: r.count });

/** 开场指令（新建的页：编辑器直接发出，Agent 补齐与润色） */
export function importKickoff(ui: Locale, o: { source: ImportSourceInfo; sections: number; images: number; risks: ImportRisk[]; code: number; sectionNo: (ptId: string | undefined) => number | null; todo: number[] }): string {
  // 以用户的名义发出：只写人话，不写工具名，也不把原页面上的外部文字（区块名、图片文件名、主机）写进来，区块用序号
  const lines = [
    translate(ui, msg("这页是从「{source}」导入的：已经按原页转成了可编辑的初稿（{sections} 个区块、{images} 张图片），文字与图片都在。"), { source: o.source.url ?? o.source.name, sections: o.sections, images: o.images }),
    translate(ui, msg("请对照原页把这页补齐、润色：先看整页，找出需要补的区块（内容缺了、排版明显不对、手机上不好看、图片太大），只改这些，改动尽量合并；不要整页重做，文字逐字保留。区块名和按钮的埋点名也改成看得懂的。")),
  ];
  // 服务端算出的待处理清单：有还原风险或被降级处理过的区块
  if (o.todo.length) lines.push(translate(ui, msg("需要处理的区块：第 {list} 个。这些都处理完再结束；结束时用一句话说改了哪些、还剩哪些。"), { list: o.todo.join(", ") }));
  const rest = o.risks.filter((r) => r.kind !== "page_scripts" && r.kind !== "code_budget" && r.kind !== "form");
  if (rest.length)
    lines.push(
      translate(ui, msg("还原不了的地方：{list}。"), {
        // 同一类合成一句（计数相加、区块序号列在一起）
        list: [...new Set(rest.map((r) => r.kind))]
          .map((kind) => {
            const same = rest.filter((r) => r.kind === kind);
            const nos = [...new Set(same.map((r) => o.sectionNo(r.ptId)).filter((n): n is number => !!n))].sort((x, y) => x - y);
            const text = importRiskText(ui, { kind, count: same.reduce((sum, r) => sum + r.count, 0) });
            return text + (nos.length ? translate(ui, msg("（第 {n} 个区块）"), { n: nos.join(", ") }) : "");
          })
          .join("；"),
      }),
    );
  // 表单：原位置已经留了 Kumi 表单区块，页面检查里会提示选一份，不在这一轮里问
  if (o.code) lines.push(translate(ui, msg("原页面的 {n} 段追踪代码已放进页面的「代码」，不用再加。"), { n: o.code }));
  return lines.join("\n");
}

/** 把保留的脚本放进页面代码：逐条按代码规则校验（head 里放不下的改到 body 结尾），超出上限的记风险 */
function snippetsFor(m: Manifest, body: ImportCommitBody, headCloses: (code: string) => boolean): { snippets: CodeSnippet[]; dropped: number } {
  const keep = m.scripts.filter((g) => g.item.keepable && (g.item.kind === "page" ? !!body.keepPageScripts : (body.decisions?.[g.item.id] ?? g.item.keepDefault)));
  const out: CodeSnippet[] = [];
  let dropped = 0;
  let i = 0;
  const idOf = () => `imp_${(++i).toString(36)}_${randomBytes(3).toString("hex")}`;
  for (const g of keep) {
    let s = snippetOf(g, idOf);
    let r = checkSnippets([...out, s], out, headCloses);
    if (!r.ok && r.problem.rule === "head_unsafe" && s.type === "custom") {
      s = { ...s, position: "bodyEnd" };
      r = checkSnippets([...out, s], out, headCloses);
    }
    if (!r.ok || out.length >= CODE_LIMITS.snippets) {
      dropped++;
      continue;
    }
    out.push(s);
  }
  return { snippets: out, dropped };
}

/**
 * 提交：建页（初稿一次写进去）、图片 / 字体入库、保留的脚本进页面代码、风险与开场指令记进页面设置。
 * 并发提交只有一个建页（任务行条件写 committing）；已经提交过的返回同一页。中途失败把刚建的页彻底删掉，导入回到可提交。
 */
export async function commitImport(ctx: Context, id: string, body: ImportCommitBody, ui: Locale, base?: string): Promise<{ pageId: string }> {
  requireEdit(ctx);
  const { p, text, jobId } = await loadOwn(ctx, id);
  if (p.status === "committed" && p.pageId) return { pageId: p.pageId };
  if (p.status !== "ready" || !p.resultSha) fail(409, "这次导入还没处理完，或者失败了", undefined, { code: "import_not_ready" });
  if (body.copyright !== true) fail(400, "请先勾选版权确认", undefined, { code: "copyright_required" });
  // 正在提交（2 分钟内）：别的请求不再建页
  if (p.committing && now() - p.committing < 120_000) fail(409, "正在转成页面，请稍候", undefined, { code: "import_busy" });
  const lock = await casPayload(jobId, text, { ...p, committing: now() });
  if (!lock) fail(409, "正在转成页面，请稍候", undefined, { code: "import_busy" });
  let locked = lock!;
  const release = async () => {
    const cur = parsePayload(locked);
    if (cur) await casPayload(jobId, locked, { ...cur, committing: undefined } as Payload).catch(() => null);
  };
  let pageId: string | null = null;
  /** 这次新建的图片 / 字体资产（失败时一起删掉，不留孤儿；复用已有的不删） */
  const createdAssets: string[] = [];
  try {
    const m = await manifestOf(ctx.workspaceId, p.resultSha!);
    const { getBlob, putBlob } = await import("../blobs/store.ts");
    const { createPage, checkedSource } = await import("./service.ts");
    // 先在占位地址上过一遍结构校验：不合格就不建任何资产
    try {
      checkedSource(m.draft.replace(/kumi-asset:\w+/g, `/api/files/import_check/${"0".repeat(64)}.webp`));
    } catch {
      fail(409, "导入的页面结构有问题，没能转成页面：请重新导入或换一个来源", undefined, { code: "import_invalid" });
    }
    // 图片：存成图片资产（origin import，归导入的人；建页时按源登记成这页的引用）
    const { storeImage } = await import("../images/service.ts");
    const urls: Record<string, string> = {};
    await pool(Object.entries(m.assets), 4, async ([key, a]) => {
      const bytes = await getBlob(ctx.workspaceId, a.sha).catch(() => null);
      if (!bytes) return;
      try {
        const s = await storeImage(ctx, { bytes: new Uint8Array(bytes), origin: "import", name: a.name });
        urls[key] = s.url;
        if (!s.reused) createdAssets.push(s.assetId);
      } catch (e) {
        log.warn("[lp-import] 图片存成资产失败", { key, err: e instanceof Error ? e.message : String(e) });
      }
    });
    // 字体：能取到的存成字体资产（进字体库；建页时字体按字体库 → Google 补上）
    const { storeFont } = await import("../fonts/service.ts");
    for (const f of m.fonts) {
      const bytes = await getBlob(ctx.workspaceId, f.sha).catch(() => null);
      if (!bytes) continue;
      const st = await storeFont(ctx, { bytes: new Uint8Array(bytes), name: f.name, override: { family: f.family, weight: f.weight, style: f.style }, origin: "import", ...(base ? { base } : {}) }).catch((e) => void log.warn("[lp-import] 字体存成资产失败", { family: f.family, err: e instanceof Error ? e.message : String(e) }));
      if (st && !st.reused) createdAssets.push(st.assetId);
    }
    const swap = (s: string) => s.replace(/kumi-asset:(\w+)/g, (_m, k: string) => urls[k] ?? "");
    // 没存成的图（极少）：换成占位，不留 kumi-asset 地址
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    const draft = swap(m.draft).replace(/<img data-pt-type="media" src="" alt="([^"]*)"/g, '<img data-pt-type="media" data-pt-placeholder data-pt-image-prompt="$1" src="" alt="$1"').replace(/bg-\[url\(\)\]/g, "");
    const name = String(body.name ?? "").trim().slice(0, 200) || m.title || translate(ui, msg("导入的页面"));
    const lang = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(m.lang) ? m.lang : undefined;
    const created = await createPage(ctx, { name, source: draft, ...(lang ? { lang } : {}), designSpecId: "none" }, ui);
    pageId = created.id;
    // 保留的脚本 → 页面代码
    const { headCloses, writePageCode } = await import("./code.ts");
    const code = snippetsFor(m, body, headCloses);
    const risks = [...m.risks];
    const pageScripts = m.scripts.filter((g) => g.item.kind === "page");
    if (pageScripts.length && !body.keepPageScripts) {
      // 能对上区块的挂到区块上（编辑器里点一下定位），其余记在整页
      let loose = 0;
      const bySection = new Map<string, { name: string; n: number }>();
      for (const g of pageScripts) {
        const keys = g.parts.map((x) => (x.src && !x.src.startsWith("zip:") ? x.src : (x.code ?? "").trim().slice(0, 80)));
        const hit = (m.sectionScripts ?? []).find((sc) => keys.some((k) => k && sc.keys.includes(k)));
        if (!hit) loose++;
        else bySection.set(hit.ptId, { name: hit.name, n: (bySection.get(hit.ptId)?.n ?? 0) + 1 });
      }
      for (const [ptId, v] of bySection) risks.push({ kind: "page_scripts", count: v.n, ptId, section: v.name });
      if (loose) risks.push({ kind: "page_scripts", count: loose });
    }
    if (code.dropped) risks.push({ kind: "code_budget", count: code.dropped });
    if (code.snippets.length) await writePageCode(ctx, pageId, { snippets: code.snippets }, { via: "user" });
    // 精简结构（import_page 读）：图片键换成资产地址
    const structure = { ...m.structure, source: p.source, sections: m.structure.sections.map((s) => ({ ...s, images: s.images.map((im) => ({ ...im, src: im.src.startsWith("kumi-asset:") ? (urls[im.src.slice(11)] ?? "") : im.src })) })) };
    const sref = await putBlob(ctx.workspaceId, JSON.stringify(structure));
    const noOf = new Map(m.structure.sections.map((x) => [x.ptId, x.index + 1]));
    const todo = [...new Set([...risks.map((r) => r.ptId), ...(m.degraded ?? [])].map((x) => (x ? noOf.get(x) : undefined)).filter((n): n is number => !!n))].sort((a, b) => a - b);
    const kick = await putBlob(ctx.workspaceId, importKickoff(ui, { source: p.source, sections: m.structure.sections.length, images: Object.keys(urls).length, risks, code: code.snippets.length, sectionNo: (ptId) => (ptId ? (noOf.get(ptId) ?? null) : null), todo }));
    const link: LandingPageImportLink = { importId: id, source: p.source, at: now(), structureSha: sref.sha, kickoffSha: kick.sha, kickoffFor: ctx.userId, kickoffMode: "send", risks: risks.slice(0, 50) };
    const { casSettings } = await import("./seo.ts");
    await casSettings(ctx, pageId, (cur) => ({ ...cur, import: link }), { touch: false });
    const cur = parsePayload(locked)!;
    const { committing: _c, ...rest } = cur;
    const written = await casPayload(jobId, locked, { ...rest, status: "committed", pageId, updatedAt: now() });
    if (written) locked = written;
    const { audit } = await import("../store");
    await audit(ctx, "landing_page.import", pageId, { source: { kind: p.source.kind, name: p.source.name, ...(p.source.url ? { url: p.source.url } : {}) }, copyright: true, images: Object.keys(urls).length, code: code.snippets.length, keepPageScripts: !!body.keepPageScripts });
    log.info("[lp-import] 转成页面", { id, pageId, images: Object.keys(urls).length, code: code.snippets.length, risks: risks.length });
    return { pageId };
  } catch (e) {
    if (pageId) {
      const { purgeAsset } = await import("../assets/repo.ts");
      const { asUser } = await import("./service.ts");
      await purgeAsset(asUser(ctx), pageId).catch((err) => log.warn("[lp-import] 回滚建页失败", { pageId, err: err instanceof Error ? err.message : String(err) }));
    }
    if (createdAssets.length) {
      const { purgeAsset } = await import("../assets/repo.ts");
      const { asUser } = await import("./service.ts");
      for (const a of createdAssets) await purgeAsset(asUser(ctx), a).catch((err) => log.warn("[lp-import] 回滚图片 / 字体资产失败", { a, err: err instanceof Error ? err.message : String(err) }));
    }
    await release();
    throw e;
  }
}

// ── 页面上：开场指令、风险、import_page ─────────────────────────────────

/** 编辑器第一次打开时读走开场指令（只给导入的那个人；条件更新清掉指针，并发只有一个拿到） */
export async function takeImportKickoff(ctx: Context, pageId: string): Promise<{ text: string | null; send: boolean }> {
  const { loadPage } = await import("./service.ts");
  const { settingsOf, casSettings } = await import("./seo.ts");
  const { row } = await loadPage(ctx, pageId, "edit");
  const link = settingsOf(row).import;
  if (!link?.kickoffSha || link.kickoffFor !== ctx.userId) return { text: null, send: false };
  const want = link.kickoffSha;
  const { getBlobText } = await import("../blobs/store.ts");
  const text = await getBlobText(ctx.workspaceId, want).catch(() => null);
  let won = false;
  await casSettings(
    ctx,
    row.id,
    (cur) => {
      won = cur.import?.kickoffSha === want;
      return won && cur.import ? { ...cur, import: { ...cur.import, kickoffSha: null, kickoffFor: null } } : cur;
    },
    { touch: false },
  );
  return won && text ? { text, send: link.kickoffMode === "send" } : { text: null, send: false };
}

/** 「知道了」：清掉导入的还原风险（页面检查里不再列） */
export async function dismissImportRisks(ctx: Context, pageId: string): Promise<void> {
  const { loadPage } = await import("./service.ts");
  const { casSettings } = await import("./seo.ts");
  const { row } = await loadPage(ctx, pageId, "edit");
  await casSettings(ctx, row.id, (cur) => (cur.import ? { ...cur, import: { ...cur.import, risks: [] } } : cur), { touch: false });
}

/** 结构太大时 import_page 一次给多少（序列化后的字符数） */
export const IMPORT_PAGE_MAX_CHARS = 14_000;

/**
 * import_page：读这页导入时的原页精简结构。不给 section → 概览（页面信息、主题、每个区块一行：名字、排版、文字开头、图片 / 按钮数、风险）；
 * 给 section（序号）→ 那个区块的全部文字、图片、按钮。超出上限截断并标 truncated。
 */
export async function readImportPage(ctx: Context, pageId: string, section?: number): Promise<Record<string, unknown>> {
  const { loadPage } = await import("./service.ts");
  const { settingsOf } = await import("./seo.ts");
  const { row } = await loadPage(ctx, pageId);
  const link = settingsOf(row).import;
  if (!link?.structureSha) fail(404, "这页不是导入的，没有原页结构可读", undefined, { code: "import_page_none" });
  const { getBlobText } = await import("../blobs/store.ts");
  const st = JSON.parse(await getBlobText(ctx.workspaceId, link!.structureSha!)) as Manifest["structure"] & { source?: ImportSourceInfo };
  const secs = st.sections as StructureSection[];
  if (section !== undefined) {
    const s = secs[section];
    if (!s) fail(404, "没有第 {n} 个区块（共 {total} 个，从 0 开始数）", { n: section, total: secs.length }, { code: "import_section_missing" });
    let out: Record<string, unknown> = { section: s, inPage: row.draft.includes(`"${s!.ptId}"`) };
    if (JSON.stringify(out).length > IMPORT_PAGE_MAX_CHARS) out = { section: { ...s, texts: s!.texts.slice(0, 15), images: s!.images.slice(0, 8) }, inPage: row.draft.includes(`"${s!.ptId}"`), truncated: true };
    return out;
  }
  const head = { title: st.title, lang: st.lang, ...(st.description ? { description: st.description } : {}), source: link!.source, theme: st.theme, sectionCount: secs.length, risks: link!.risks };
  const lines: Record<string, unknown>[] = [];
  let size = JSON.stringify(head).length;
  let truncated = false;
  for (const s of secs) {
    const line = { index: s.index, ptId: s.ptId, name: s.name, layout: s.layout, ...(s.background ? { background: s.background } : {}), text: s.texts.map((x) => x.text).join(" | ").slice(0, 160), images: s.images.length, buttons: s.buttons.map((b) => b.text).slice(0, 4), ...(s.risks.length ? { risks: s.risks } : {}), inPage: row.draft.includes(`"${s.ptId}"`) };
    size += JSON.stringify(line).length;
    if (size > IMPORT_PAGE_MAX_CHARS) {
      truncated = true;
      break;
    }
    lines.push(line);
  }
  return { ...head, sections: lines, ...(truncated ? { truncated: true, shown: lines.length } : {}) };
}

/** GET 落地页时带的「导入来源」 */
export function pageImportView(ctx: Context, link: LandingPageImportLink | null): import("../../shared/landing-pages/import.ts").LandingPageImportView | null {
  if (!link) return null;
  return { source: link.source, at: link.at, kickoffPending: !!link.kickoffSha && link.kickoffFor === ctx.userId, risks: link.risks };
}

/** 页面检查里的导入风险（非阻止；区块已经删掉的不再列） */
export function importIssues(link: LandingPageImportLink | null, draft: string): { rule: string; ptId?: string; params: Record<string, string | number>; blocking: false; severity: "warning" }[] {
  if (!link?.risks.length) return [];
  return link.risks
    .filter((r) => !r.ptId || draft.includes(`"${r.ptId}"`))
    .map((r) => ({ rule: "IMPORT_RISK", ...(r.ptId ? { ptId: r.ptId } : {}), params: { kind: r.kind, count: r.count, ...(r.detail ? { detail: r.detail } : {}), ...(r.section ? { section: r.section } : {}) }, blocking: false as const, severity: "warning" as const }));
}

/** 测试用：等在途的 worker 任务（无） */
export const _importJobIds = async (workspaceId: string): Promise<string[]> => (await repo(ScheduledJobs).find({ where: { workspaceId, kind: In([IMPORT_JOB]) }, select: { id: true, key: true } })).map((r) => r.key);
