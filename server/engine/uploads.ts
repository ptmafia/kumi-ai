// 任意文件附件：用户随消息上传的文件（pdf / docx / xlsx / csv / 代码 / 压缩包 / 图片……）。
//
//   - 按会话存盘：DATA_DIR/uploads/<workspaceId>/<sessionId>/<uploadId>，元数据在同目录 index.json；
//   - 会话页先单独上传（POST /sessions/:id/uploads，saveUpload）：存成「待发送」（pending），输入框里显示进度，
//     发消息时按 upload id 认领（claimUploads）；待发送的不进沙箱、可以删除。API 仍可随运行请求带 base64（saveUploads）。
//   - 首页（还没有会话）先上传（POST /uploads，saveHomeUpload）：存在 DATA_DIR/uploads/<workspaceId>/.pending/<userId>/，
//     只属于上传人、24 小时有效；首页发送时 POST /sessions 带 attachments，claimHomeUploads 把它们搬进新会话、仍是待发送，
//     之后与会话里上传的完全一样。过期没认领的由保留期任务清掉（pruneHomeUploads，server/engine/retention.ts）。
//   - 开了沙箱工具的 Agent：沙箱在后台打开，打开后把会话已发送的附件同步到 /home/user/uploads/（不阻塞这一轮开始；
//     沙箱工具第一次执行前等它完成），模型用 bash / python 自己处理（解析 pdf、读表格、解压……）；
//   - 文本类文件（≤ 64 KB）内容直接内联进提示；
//   - 提示里附一段 <attachments> 清单（名称 / 类型 / 大小 / 沙箱路径），前端据此显示附件、并从展示文本里剥掉。
//   - 图片：模型连接支持图片时照旧另作为图片块发给模型（wiring.ts）；不支持时只当普通文件，不再 400。
import { maskPersonalText, maskPersonalValues, maxMask, ruleMaskOf, type ColumnMask } from "../../shared/pii-text.ts";
import { readMasks } from "../ontology/pii-columns.ts";
import { type ChordContext, BACKGROUND_CONTEXT } from "./agent-types.ts";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { dataDir, fail, type Context } from "../store";
import type { SandboxEnv } from "./sandbox";
import { inlineTableStats, parseTableFile, tableFormatOf, type ParsedTableFile } from "./tabular";
import { docxText, isDocx } from "./docx-text.ts";

export type RunFile = { name: string; mimeType: string; data: string };
/** pending：已上传、还没随消息发出（输入框里的附件）；发出时 claimUploads 去掉这个标记 */
export type UploadMeta = { id: string; name: string; sandboxName: string; mimeType: string; size: number; createdAt: number; pending?: boolean };
export type { AttachmentRef } from "../../shared/attachments";

export const FILE_MAX_COUNT = 8;
export const FILE_MAX_BYTES = 20 * 1024 * 1024;
export const FILE_MAX_TOTAL_BYTES = 40 * 1024 * 1024;
export const SANDBOX_UPLOADS_DIR = "/home/user/uploads";
const INLINE_MAX_BYTES = 64 * 1024;
const INLINE_TOTAL_MAX_BYTES = 160 * 1024;
/** Word 文档多大以内读正文内联（解压后另有上限，server/engine/docx-text.ts） */
const DOCX_INLINE_MAX_BYTES = 10 * 1024 * 1024;
const PENDING_MAX_COUNT = 32;
/** 首页附件（还没有会话时上传的）多久不认领就过期 */
export const HOME_UPLOAD_TTL_MS = 24 * 3600_000;
/** 首页附件目录名：以点开头，不可能与会话 ID 重名 */
const HOME_DIR = ".pending";

const base64Bytes = (b64: string) => Math.floor((b64.replace(/=+$/, "").length * 3) / 4);

/** 文件名清洗：只留最后一段，去掉控制字符与 shell / 路径危险字符，不以点开头，最长 120（保留扩展名）。 */
export function sanitizeFileName(raw: string): string {
  let name = String(raw ?? "").split(/[\\/]+/).filter(Boolean).pop() ?? "";
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*`$'\\]/g, "_").trim();
  if (name.startsWith(".")) name = "_" + name.slice(1);
  if (!name) return "file";
  if (name.length > 120) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    name = name.slice(0, 120 - ext.length) + ext;
  }
  return name;
}

/** 运行请求里的附件校验（建 run 行之前）。 */
export function validateRunFiles(files: RunFile[] | undefined): void {
  if (!files?.length) return;
  if (files.length > FILE_MAX_COUNT) fail(400, "一条消息最多 {n} 个附件", { n: FILE_MAX_COUNT });
  let total = 0;
  for (const f of files) {
    if (typeof f?.data !== "string" || !f.data) fail(400, "附件「{name}」内容为空", { name: f?.name ?? "" });
    const bytes = base64Bytes(f.data);
    if (bytes > FILE_MAX_BYTES) fail(400, "单个文件不能超过 {mb} MB（{name}）", { mb: FILE_MAX_BYTES / 1024 / 1024, name: f.name });
    total += bytes;
  }
  if (total > FILE_MAX_TOTAL_BYTES) fail(400, "附件合计不能超过 {mb} MB", { mb: FILE_MAX_TOTAL_BYTES / 1024 / 1024 });
}

const SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;
function dirOf(ctx: Context, sessionId: string): string {
  if (!SEGMENT.test(ctx.workspaceId) || !SEGMENT.test(sessionId)) fail(400, "会话 ID 无效");
  return join(dataDir, "uploads", ctx.workspaceId, sessionId);
}

/** 当前用户的首页附件目录（工作空间级、按上传人分开） */
function homeDirOf(ctx: Context): string {
  if (!SEGMENT.test(ctx.workspaceId) || !SEGMENT.test(ctx.userId)) fail(400, "用户 ID 无效");
  return join(dataDir, "uploads", ctx.workspaceId, HOME_DIR, ctx.userId);
}

/**
 * 同一目录的 index.json 读改写串行化：进程内按目录排队，再拿一把跨进程的文件锁（多实例共用 DATA_DIR 时，
 * 两个进程同时读改写会互相覆盖、越过待发送上限——稳定性审查 M2）。文件锁是 <目录>.lock（mkdir 是原子的）；
 * 持有者崩溃留下的锁超过 LOCK_STALE_MS 视为过期、拆掉重来。
 */
const locks = new Map<string, Promise<unknown>>();
const LOCK_STALE_MS = 30_000;
async function withFileLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const lock = `${dir}.lock`;
  await mkdir(dirname(lock), { recursive: true, mode: 0o700 });
  // 一直等到拿到：持有者的临界区很短（读清单、写一个文件、写清单）；崩溃留下的锁 LOCK_STALE_MS 后拆掉，不会永远等
  for (;;) {
    try {
      await mkdir(lock, { mode: 0o700 });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const held = await stat(lock).then((x) => Date.now() - x.mtimeMs, () => 0);
      if (held > LOCK_STALE_MS) {
        await rm(lock, { recursive: true, force: true });
        continue;
      }
      await new Promise((r) => setTimeout(r, 5 + Math.random() * 20));
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}
async function withLock<T>(key: string, fn0: () => Promise<T>): Promise<T> {
  const fn = () => withFileLock(key, fn0);
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  locks.set(key, settled);
  try {
    return await run;
  } finally {
    if (locks.get(key) === settled) locks.delete(key);
  }
}

async function readIndex(dir: string): Promise<UploadMeta[]> {
  try {
    return JSON.parse(await readFile(join(dir, "index.json"), "utf8")) as UploadMeta[];
  } catch {
    return [];
  }
}

function uniqueSandboxName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; ; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** 存盘并返回元数据（按传入顺序）。check：在锁里、写入之前看一眼现有清单（待发送上限：计数与写入同一把锁，稳定性审查 M2） */
async function storeFiles(dir: string, files: { name: string; mimeType: string; bytes: Buffer }[], pending: boolean, check?: (index: UploadMeta[]) => void): Promise<UploadMeta[]> {
  return withLock(dir, async () => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const index = await readIndex(dir);
    check?.(index);
    const taken = new Set(index.map((u) => u.sandboxName));
    const out: UploadMeta[] = [];
    for (const f of files) {
      const name = sanitizeFileName(f.name);
      const meta: UploadMeta = {
        id: "up_" + randomBytes(10).toString("hex"),
        name,
        sandboxName: uniqueSandboxName(name, taken),
        mimeType: String(f.mimeType || "application/octet-stream").slice(0, 200),
        size: f.bytes.length,
        createdAt: Date.now(),
        ...(pending ? { pending: true } : {}),
      };
      taken.add(meta.sandboxName);
      await writeFile(join(dir, meta.id), f.bytes, { mode: 0o600 });
      out.push(meta);
      index.push(meta);
    }
    await writeFile(join(dir, "index.json"), JSON.stringify(index), { mode: 0o600 });
    return out;
  });
}

/** 随运行请求带来的 base64 附件（API 调用方）：校验后直接存成已发送。 */
export async function saveUploads(ctx: Context, sessionId: string, files: RunFile[]): Promise<UploadMeta[]> {
  validateRunFiles(files);
  const decoded = files.map((f) => ({ name: f.name, mimeType: f.mimeType, bytes: Buffer.from(f.data, "base64") }));
  const metas = await storeFiles(dirOf(ctx, sessionId), decoded, false);
  // 随消息一起发的表格附件：和运行的准备工作同时问决策服务（WP3），内联打码时多半已经有结果
  metas.forEach((m, i) => decoded[i] && prefetchUploadPii(ctx, m, decoded[i].bytes));
  return metas;
}

/** 会话页单独上传的一个附件：存成待发送（pending），发消息时再认领。 */
export async function saveUpload(ctx: Context, sessionId: string, file: { name: string; mimeType: string; bytes: Buffer }): Promise<UploadMeta> {
  return savePending(dirOf(ctx, sessionId), file);
}

async function savePending(dir: string, file: { name: string; mimeType: string; bytes: Buffer }, alive: (u: UploadMeta) => boolean = () => true): Promise<UploadMeta> {
  if (!file.bytes.length) fail(400, "附件「{name}」内容为空", { name: file.name });
  if (file.bytes.length > FILE_MAX_BYTES) fail(400, "单个文件不能超过 {mb} MB（{name}）", { mb: FILE_MAX_BYTES / 1024 / 1024, name: file.name });
  // 待发送的附件有上限：防止反复上传不发、把磁盘塞满（发出去的随会话保留）。在写入的同一把锁里数（并发上传不会一起越过上限）
  const check = (index: UploadMeta[]) => {
    if (index.filter((u) => u.pending && alive(u)).length >= PENDING_MAX_COUNT) fail(400, "待发送的附件太多了，请先发送或移除一些");
  };
  return (await storeFiles(dir, [file], true, check))[0];
}

// ---- 首页附件（还没有会话时上传的）

const homeAlive = (u: UploadMeta, at = Date.now()) => u.createdAt + HOME_UPLOAD_TTL_MS > at;
export type HomeUploadMeta = UploadMeta & { expiresAt: number };
const withExpiry = (u: UploadMeta): HomeUploadMeta => ({ ...u, expiresAt: u.createdAt + HOME_UPLOAD_TTL_MS });

/** 首页上传的一个附件：存进当前用户的首页附件目录（待发送，24 小时内认领） */
export async function saveHomeUpload(ctx: Context, file: { name: string; mimeType: string; bytes: Buffer }): Promise<HomeUploadMeta> {
  return withExpiry(await savePending(homeDirOf(ctx), file, (u) => homeAlive(u)));
}

/** 当前用户还没过期的首页附件（按上传顺序） */
export async function listHomeUploads(ctx: Context): Promise<HomeUploadMeta[]> {
  return (await readIndex(homeDirOf(ctx))).filter((u) => homeAlive(u)).map(withExpiry);
}

/** 读当前用户的一个首页附件（预览用）；别人的、过期的一律 404 */
export async function readHomeUpload(ctx: Context, uploadId: string): Promise<{ meta: UploadMeta; bytes: Buffer }> {
  if (!/^up_[a-f0-9]{20}$/.test(uploadId)) fail(404, "附件不存在");
  const dir = homeDirOf(ctx);
  const meta = (await readIndex(dir)).find((u) => u.id === uploadId && homeAlive(u));
  if (!meta || !existsSync(join(dir, uploadId))) fail(404, "附件不存在");
  return { meta: meta!, bytes: await readFile(join(dir, uploadId)) };
}

/** 移除当前用户的一个首页附件 */
export async function deleteHomeUpload(ctx: Context, uploadId: string): Promise<void> {
  const dir = homeDirOf(ctx);
  await withLock(dir, async () => {
    const index = await readIndex(dir);
    if (!index.some((x) => x.id === uploadId)) fail(404, "附件不存在");
    await rm(join(dir, uploadId), { force: true });
    await writeFile(join(dir, "index.json"), JSON.stringify(index.filter((x) => x.id !== uploadId)), { mode: 0o600 });
  });
}

/** 校验这些首页附件都是当前用户的、没过期，数量与合计大小在上限内（建会话之前调，不改状态） */
export async function peekHomeUploads(ctx: Context, ids: string[]): Promise<UploadMeta[]> {
  if (ids.length > FILE_MAX_COUNT) fail(400, "一条消息最多 {n} 个附件", { n: FILE_MAX_COUNT });
  if (new Set(ids).size !== ids.length) fail(400, "附件重复了");
  const index = await readIndex(homeDirOf(ctx));
  const out = ids.map((id) => {
    const u = index.find((x) => x.id === id);
    if (!u || !homeAlive(u)) fail(400, "附件不存在或已过期，请重新添加");
    return u!;
  });
  if (out.reduce((n, u) => n + u.size, 0) > FILE_MAX_TOTAL_BYTES) fail(400, "附件合计不能超过 {mb} MB", { mb: FILE_MAX_TOTAL_BYTES / 1024 / 1024 });
  return out;
}

/**
 * 把首页附件认领进一个会话：复制进会话目录（仍是待发送、id 不变，沙箱文件名按会话里已有的去重），
 * 会话清单写好后才从首页目录删掉——中途失败时首页那份还在，调用方删掉新会话即可（复制进会话的随会话清掉）。
 */
export async function claimHomeUploads(ctx: Context, sessionId: string, ids: string[]): Promise<UploadMeta[]> {
  if (!ids.length) return [];
  const home = homeDirOf(ctx);
  const dir = dirOf(ctx, sessionId);
  return withLock(home, () =>
    withLock(dir, async () => {
      const metas = await peekHomeUploads(ctx, ids);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const index = await readIndex(dir);
      const taken = new Set(index.map((u) => u.sandboxName));
      const out: UploadMeta[] = [];
      for (const m of metas) {
        if (index.some((u) => u.id === m.id)) fail(409, "附件已经在这个会话里了");
        await copyFile(join(home, m.id), join(dir, m.id));
        const meta: UploadMeta = { ...m, sandboxName: uniqueSandboxName(m.name, taken), pending: true };
        taken.add(meta.sandboxName);
        index.push(meta);
        out.push(meta);
      }
      await writeFile(join(dir, "index.json"), JSON.stringify(index), { mode: 0o600 });
      const rest = (await readIndex(home)).filter((u) => !ids.includes(u.id));
      await writeFile(join(home, "index.json"), JSON.stringify(rest), { mode: 0o600 });
      for (const id of ids) await rm(join(home, id), { force: true });
      return out;
    }),
  );
}

/** 保留期清理：删掉所有工作空间里过期的首页附件；某个用户的全过期了就删掉整个目录。返回删掉的附件数。 */
export async function pruneHomeUploads(at = Date.now()): Promise<number> {
  const root = join(dataDir, "uploads");
  let removed = 0;
  for (const ws of await readdir(root).catch(() => [] as string[])) {
    if (!SEGMENT.test(ws)) continue;
    const pending = join(root, ws, HOME_DIR);
    for (const user of await readdir(pending).catch(() => [] as string[])) {
      if (!SEGMENT.test(user)) continue;
      const dir = join(pending, user);
      await withLock(dir, async () => {
        const index = await readIndex(dir);
        const keep = index.filter((u) => homeAlive(u, at));
        if (keep.length === index.length && index.length) return;
        removed += index.length - keep.length;
        if (!keep.length) return void (await rm(dir, { recursive: true, force: true }));
        for (const u of index) if (!homeAlive(u, at)) await rm(join(dir, u.id), { force: true });
        await writeFile(join(dir, "index.json"), JSON.stringify(keep), { mode: 0o600 });
      });
    }
  }
  return removed;
}

/** 校验这些待发送附件（存在、还没发出、数量与合计大小在上限内），不改状态。 */
export async function peekPendingUploads(ctx: Context, sessionId: string, ids: string[]): Promise<UploadMeta[]> {
  if (ids.length > FILE_MAX_COUNT) fail(400, "一条消息最多 {n} 个附件", { n: FILE_MAX_COUNT });
  if (new Set(ids).size !== ids.length) fail(400, "附件重复了");
  const index = await readIndex(dirOf(ctx, sessionId));
  const out = ids.map((id) => {
    const u = index.find((x) => x.id === id);
    if (!u || !u.pending) fail(400, "附件不存在或已经发送过，请重新添加");
    return u!;
  });
  if (out.reduce((n, u) => n + u.size, 0) > FILE_MAX_TOTAL_BYTES) fail(400, "附件合计不能超过 {mb} MB", { mb: FILE_MAX_TOTAL_BYTES / 1024 / 1024 });
  return out;
}

/** 发消息时认领待发送附件：去掉 pending 标记，按传入顺序返回元数据。 */
export async function claimUploads(ctx: Context, sessionId: string, ids: string[]): Promise<UploadMeta[]> {
  const dir = dirOf(ctx, sessionId);
  return withLock(dir, async () => {
    await peekPendingUploads(ctx, sessionId, ids);
    const index = await readIndex(dir);
    for (const u of index) if (ids.includes(u.id)) delete u.pending;
    await writeFile(join(dir, "index.json"), JSON.stringify(index), { mode: 0o600 });
    return ids.map((id) => index.find((u) => u.id === id)!);
  });
}

/** 移除一个待发送附件（输入框里点移除）；已经发出去的不能删。 */
export async function deletePendingUpload(ctx: Context, sessionId: string, uploadId: string): Promise<void> {
  const dir = dirOf(ctx, sessionId);
  await withLock(dir, async () => {
    const index = await readIndex(dir);
    const u = index.find((x) => x.id === uploadId);
    if (!u) fail(404, "附件不存在");
    if (!u!.pending) fail(400, "附件已经随消息发出，不能移除");
    await rm(join(dir, uploadId), { force: true });
    await writeFile(join(dir, "index.json"), JSON.stringify(index.filter((x) => x.id !== uploadId)), { mode: 0o600 });
  });
}

export async function listUploads(ctx: Context, sessionId: string): Promise<UploadMeta[]> {
  return readIndex(dirOf(ctx, sessionId));
}

export async function readUpload(ctx: Context, sessionId: string, uploadId: string): Promise<{ meta: UploadMeta; bytes: Buffer }> {
  if (!/^up_[a-f0-9]{20}$/.test(uploadId)) fail(404, "附件不存在");
  const dir = dirOf(ctx, sessionId);
  const meta = (await readIndex(dir)).find((u) => u.id === uploadId);
  if (!meta || !existsSync(join(dir, uploadId))) fail(404, "附件不存在");
  return { meta: meta!, bytes: await readFile(join(dir, uploadId)) };
}

export async function deleteSessionUploads(ctx: Context, sessionId: string): Promise<void> {
  await rm(dirOf(ctx, sessionId), { recursive: true, force: true });
}

/** 把会话已发送的附件写进沙箱 uploads 目录（待发送的不写）；已存在且大小一致的跳过。 */
export async function syncUploadsToEnv(
  env: SandboxEnv,
  ctx: Context,
  sessionId: string,
  context: ChordContext = BACKGROUND_CONTEXT,
): Promise<{ dir: string; written: number }> {
  const uploads = await listUploads(ctx, sessionId);
  let written = 0;
  for (const u of uploads) {
    if (u.pending) continue;
    const target = `${SANDBOX_UPLOADS_DIR}/${u.sandboxName}`;
    const info = await env.fileInfo(target, context);
    if (info.ok && info.value.kind === "file" && info.value.size === u.size) continue;
    const { bytes } = await readUpload(ctx, sessionId, u.id);
    const w = await env.writeFile(target, new Uint8Array(bytes), context);
    if (!w.ok) throw new Error(`同步附件 ${u.name} 到沙箱失败：${w.error.message}`);
    written++;
  }
  return { dir: SANDBOX_UPLOADS_DIR, written };
}

const TEXT_MIME = /^(text\/|application\/(json|xml|x-yaml|yaml|javascript|typescript|x-sh|sql|csv|x-ndjson|toml)\b)/i;
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ndjson|xml|ya?ml|toml|ini|cfg|conf|log|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sh|bash|zsh|sql|r|ipynb|env\.example)$/i;
export function isTextLike(u: { name: string; mimeType: string }): boolean {
  return TEXT_MIME.test(u.mimeType) || TEXT_EXT.test(u.name);
}

const attr = (s: string | number) =>
  String(s).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** 一格写成 CSV / TSV 的样子（有分隔符、引号、换行时加引号） */
const csvCell = (v: unknown, sep: string) => {
  const s = v === null || v === undefined ? "" : String(v);
  return s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * 内联的表格附件（CSV / TSV）按列打码（WP3；门槛 I07）：列名规则（快路）∪ 决策服务 pii_columns（按表头 + 形状缓存，上传时已预先问过）∪
 * 没答的列逐格按格式打码。没有要打码的列返回 null（照原文内联，只按整段文字的格式打码）。
 */
async function maskedInlineTable(ctx: Context, u: UploadMeta, bytes: Uint8Array): Promise<{ text: string; parsed: ParsedTableFile; masked: Set<string> } | null> {
  const fmt = tableFormatOf(u);
  if (fmt !== "csv" && fmt !== "tsv") return null;
  let parsed: ParsedTableFile;
  try {
    parsed = parseTableFile({ name: u.name, mimeType: u.mimeType, bytes });
  } catch {
    return null;
  }
  if (parsed.type !== "table") return null;
  const t = parsed.table;
  const judged = (await readMasks({ ctx }, { columns: t.columns, rows: t.rows })) ?? {};
  const masks: Record<string, ColumnMask> = {};
  for (const c of t.columns) {
    const m = maxMask(ruleMaskOf(c), judged[c]);
    if (m) masks[c] = m;
  }
  if (!Object.keys(masks).length) return null;
  const out = maskPersonalValues({ columns: t.columns, rows: t.rows }, { masks });
  const sep = fmt === "tsv" ? "\t" : ",";
  const lines = [t.columns.map((c) => csvCell(c, sep)).join(sep), ...out.rows.map((r) => t.columns.map((c) => csvCell(r[c], sep)).join(sep))];
  return { text: lines.join("\n"), parsed, masked: new Set(Object.entries(masks).filter(([, m]) => m !== "format").map(([c]) => c)) };
}

/** 上传表格附件时（会话里、首页）先问一次决策服务（结果按表头 + 形状缓存），发消息时内联打码不用再等。不抛错、不等结果 */
export function prefetchUploadPii(ctx: Context, u: UploadMeta, bytes: Uint8Array): void {
  if (!tableFormatOf(u) || !isTextLike(u) || u.size > INLINE_MAX_BYTES) return;
  void maskedInlineTable(ctx, u, bytes).catch(() => {});
}

/**
 * 附件清单块（追加在用户消息正文之后）。
 *   sandboxDir 有值 = 这次运行的 Agent 能在沙箱里访问附件；lazySandbox = 沙箱还在后台打开，首次调用沙箱工具时附件才放好；
 *   seenImages = 已作为图片内容直接发给模型的附件 id。
 */
export async function attachmentsBlock(
  ctx: Context,
  sessionId: string,
  uploads: UploadMeta[],
  o: { sandboxDir?: string; lazySandbox?: boolean; seenImages?: ReadonlySet<string>; onTableStats?: (result: unknown) => void },
): Promise<string> {
  const lines: string[] = ["<attachments>"];
  let inlined = 0;
  const lazy = o.lazySandbox ? "，首次调用沙箱工具时会先放好" : "";
  let docx: string | null = null;
  for (const u of uploads) {
    const head = `<file id="${attr(u.id)}" name="${attr(u.name)}" type="${attr(u.mimeType)}" size="${u.size}"${o.sandboxDir ? ` path="${attr(`${o.sandboxDir}/${u.sandboxName}`)}"` : ""}>`;
    let body = "";
    if (o.seenImages?.has(u.id)) {
      body = `（${fmtSize(u.size)}，已作为图片内容直接发给你${o.sandboxDir ? `；需要用工具处理（裁剪、转换、识别文字等）时，文件在 path 所示的沙箱路径${lazy}` : ""}）`;
    } else if (isTextLike(u) && u.size <= INLINE_MAX_BYTES && inlined + u.size <= INLINE_TOTAL_MAX_BYTES) {
      // 个人信息打码（手机号、邮箱、身份证号；shared/pii-text.ts）：内联进用户消息的文本附件与读资产的工具同一套，模型拿不到原值
      const { bytes } = await readUpload(ctx, sessionId, u.id);
      // 表格附件：有个人信息列（列名规则、决策服务 pii_columns、没答的列按格式）时按列打码后重新写成 CSV / TSV（WP3，与 read_attachment 同一套）
      const table = await maskedInlineTable(ctx, u, bytes);
      body = table?.text ?? maskPersonalText(bytes.toString("utf8"));
      inlined += u.size;
      // 表格附件原文内联时附全表数值列统计（稳定性审查 I2：模型自己把行加起来常加错），并交给运行保护核对回答里的合计
      const stats = inlineTableStats({ name: u.name, mimeType: u.mimeType, bytes }, table ? { parsed: table.parsed, exclude: table.masked } : {});
      if (stats) {
        body += `\n${stats.text}`;
        o.onTableStats?.(stats.result);
      }
    } else if (isDocx(u) && u.size <= DOCX_INLINE_MAX_BYTES && inlined < INLINE_TOTAL_MAX_BYTES && (docx = docxText((await readUpload(ctx, sessionId, u.id)).bytes))) {
      // Word 文档（学一下，docs/superpowers/specs/2026-10-26-l-design.md §1）：正文按段落内联（与文本类同一个总量上限），打码同文本类
      const room = Math.min(INLINE_MAX_BYTES, INLINE_TOTAL_MAX_BYTES - inlined);
      const text = maskPersonalText(docx);
      const cut = Buffer.byteLength(text) > room ? Buffer.from(text).subarray(0, room).toString("utf8").replace(/\uFFFD+$/, "") : text;
      body = cut === text ? text : `${cut}\n（正文太长，只放了前一部分）`;
      inlined += Buffer.byteLength(cut);
    } else if (o.sandboxDir) {
      body = `（${fmtSize(u.size)}，文件在 path 所示的沙箱路径${lazy}，可用 bash / read 等工具按路径处理）`;
    } else if (tableFormatOf(u)) {
      body = `（${fmtSize(u.size)}，表格文件，没有内联；用 read_attachment 读成结构化的行）`;
    } else {
      body = `（${fmtSize(u.size)}，二进制或较大的文件；当前 Agent 不能运行代码、处理文件，无法读取该文件内容。可以告诉用户在 Agent 设置里开启「代码执行」）`;
    }
    lines.push(`${head}\n${body}\n</file>`);
  }
  // 表格类附件：read_attachment / query_table 不需要沙箱，读出来的结果才能当卡片数字的出处（附件本身不算）
  if (uploads.some((u) => tableFormatOf(u))) lines.push("（表格类附件（CSV / TSV / XLSX / JSON）用 read_attachment 读成结构化的行；按列分组、筛选、汇总用 query_table（id 填附件的 id）；卡片里的数字要用 $ref 引用那次结果，附件本身不算出处）");
  lines.push("</attachments>");
  return lines.join("\n");
}

export { stripAttachmentsBlock } from "../../shared/attachments";
