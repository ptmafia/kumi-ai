// 任意文件附件：用户随消息上传的文件（pdf / docx / xlsx / csv / 代码 / 压缩包 / 图片……）。
//
//   - 按会话存：一行一个附件（表 session_uploads，迁移 1758000081100），字节在对象存储（server/blobs/store.ts，按 sha），不依赖本机磁盘，
//     所有节点都读得到（按角色部署时 web 节点收的附件在 worker 节点的运行里照样能读）；
//   - 会话页先单独上传（POST /sessions/:id/uploads，saveUpload）：存成「待发送」（pending），输入框里显示进度，
//     发消息时按 upload id 认领（claimUploads）；待发送的不进沙箱、可以删除。API 仍可随运行请求带 base64（saveUploads）。
//   - 首页（还没有会话）先上传（POST /uploads，saveHomeUpload）：同一张表里 sessionId 为空的行，
//     只属于上传人、24 小时有效；首页发送时 POST /sessions 带 attachments，claimHomeUploads 把它们改归新会话、仍是待发送，
//     之后与会话里上传的完全一样。过期没认领的由保留期任务清掉（pruneHomeUploads，server/engine/retention.ts）。
//   - 开了沙箱工具的 Agent：沙箱在后台打开，打开后把会话已发送的附件同步到 /home/user/uploads/（不阻塞这一轮开始；
//     沙箱工具第一次执行前等它完成），模型用 bash / python 自己处理（解析 pdf、读表格、解压……）；
//   - 文本类文件（≤ 64 KB）内容直接内联进提示；
//   - 提示里附一段 <attachments> 清单（名称 / 类型 / 大小 / 沙箱路径），前端据此显示附件、并从展示文本里剥掉。
//   - 图片：模型连接支持图片时照旧另作为图片块发给模型（wiring.ts）；不支持时只当普通文件，不再 400。
import { maskPersonalText, maskPersonalValues, maxMask, ruleMaskOf, type ColumnMask } from "../../shared/pii-text.ts";
import { readMasks } from "../ontology/pii-columns.ts";
import { type ChordContext, BACKGROUND_CONTEXT } from "./agent-types.ts";
import { randomBytes } from "node:crypto";
import { In, IsNull, LessThanOrEqual } from "typeorm";
import { fail, transaction, type Context } from "../store";
import { getDataSource, repo, tx } from "../db/data-source.ts";
import { SessionUploads, type SessionUploadRow } from "../db/entities.ts";
import { BlobMissingError, getBlob, putBlob } from "../blobs/store.ts";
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
function checkSession(ctx: Context, sessionId: string): void {
  if (!SEGMENT.test(ctx.workspaceId) || !SEGMENT.test(sessionId)) fail(400, "会话 ID 无效");
}
/** 当前用户的首页附件（工作空间级、按上传人分开） */
function checkHome(ctx: Context): void {
  if (!SEGMENT.test(ctx.workspaceId) || !SEGMENT.test(ctx.userId)) fail(400, "用户 ID 无效");
}

/** 一组附件：某个会话的，或某人首页上的（sessionId 为 null） */
type Scope = { workspaceId: string; sessionId: string | null; userId: string };
const sessionScope = (ctx: Context, sessionId: string): Scope => (checkSession(ctx, sessionId), { workspaceId: ctx.workspaceId, sessionId, userId: ctx.userId });
const homeScope = (ctx: Context): Scope => (checkHome(ctx), { workspaceId: ctx.workspaceId, sessionId: null, userId: ctx.userId });
const scopeKey = (s: Scope) => `uploads:${s.workspaceId}:${s.sessionId ?? `home:${s.userId}`}`;
const scopeWhere = (s: Scope) => (s.sessionId ? { workspaceId: s.workspaceId, sessionId: s.sessionId } : { workspaceId: s.workspaceId, sessionId: IsNull(), userId: s.userId });

const metaOf = (r: SessionUploadRow): UploadMeta => ({ id: r.id, name: r.name, sandboxName: r.sandboxName, mimeType: r.mimeType, size: Number(r.size), createdAt: Number(r.createdAt), ...(r.pending ? { pending: true } : {}) });

/** 这一组附件（按上传顺序） */
async function rowsOf(s: Scope): Promise<SessionUploadRow[]> {
  return repo(SessionUploads).find({ where: scopeWhere(s), order: { seq: "ASC", id: "ASC" } });
}

/**
 * 同一组附件的「读清单 → 检查 → 写」串行化（待发送上限、沙箱文件名去重，稳定性审查 M2）：一个事务里，pg 先拿每组的事务级 advisory lock
 * （按键排序，多个节点同时改同一组也不会越过上限；提交 / 回滚时自动释放）；sqlite 的事务本就整段串行。
 */
async function locked<T>(scopes: Scope[], fn: () => Promise<T>): Promise<T> {
  return transaction(async () => {
    if (getDataSource().options.type === "postgres")
      for (const k of [...new Set(scopes.map(scopeKey))].sort()) await tx((m) => m.query("SELECT pg_advisory_xact_lock(hashtext($1))", [k]));
    return fn();
  });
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

/** 读一个附件的字节（在对象存储里；不见了按附件不存在） */
async function bytesOf(r: SessionUploadRow): Promise<Buffer> {
  try {
    return await getBlob(r.workspaceId, r.sha);
  } catch (e) {
    if (e instanceof BlobMissingError) fail(404, "附件不存在");
    throw e;
  }
}

/**
 * 存附件并返回元数据（按传入顺序）：字节先进对象存储（事务外），再在锁里登记（check：写入之前看一眼现有清单，待发送上限与写入同一把锁）。
 */
async function storeFiles(s: Scope, files: { name: string; mimeType: string; bytes: Buffer }[], pending: boolean, check?: (index: UploadMeta[]) => void): Promise<UploadMeta[]> {
  const shas: string[] = [];
  for (const f of files) shas.push((await putBlob(s.workspaceId, f.bytes)).sha);
  return locked([s], async () => {
    const rows = await rowsOf(s);
    check?.(rows.map(metaOf));
    const taken = new Set(rows.map((u) => u.sandboxName));
    let seq = rows.reduce((n, r) => Math.max(n, Number(r.seq)), 0);
    const out: UploadMeta[] = [];
    for (const [i, f] of files.entries()) {
      const name = sanitizeFileName(f.name);
      const row: SessionUploadRow = {
        id: "up_" + randomBytes(10).toString("hex"),
        workspaceId: s.workspaceId,
        sessionId: s.sessionId,
        userId: s.userId,
        name,
        sandboxName: uniqueSandboxName(name, taken),
        mimeType: String(f.mimeType || "application/octet-stream").slice(0, 200),
        size: f.bytes.length,
        sha: shas[i]!,
        pending: pending ? 1 : 0,
        seq: ++seq,
        createdAt: Date.now(),
      };
      taken.add(row.sandboxName);
      await repo(SessionUploads).insert(row);
      out.push(metaOf(row));
    }
    return out;
  });
}

/** 随运行请求带来的 base64 附件（API 调用方）：校验后直接存成已发送。 */
export async function saveUploads(ctx: Context, sessionId: string, files: RunFile[]): Promise<UploadMeta[]> {
  validateRunFiles(files);
  const decoded = files.map((f) => ({ name: f.name, mimeType: f.mimeType, bytes: Buffer.from(f.data, "base64") }));
  const metas = await storeFiles(sessionScope(ctx, sessionId), decoded, false);
  // 随消息一起发的表格附件：和运行的准备工作同时问决策服务（WP3），内联打码时多半已经有结果
  metas.forEach((m, i) => decoded[i] && prefetchUploadPii(ctx, m, decoded[i].bytes));
  return metas;
}

/** 会话页单独上传的一个附件：存成待发送（pending），发消息时再认领。 */
export async function saveUpload(ctx: Context, sessionId: string, file: { name: string; mimeType: string; bytes: Buffer }): Promise<UploadMeta> {
  return savePending(sessionScope(ctx, sessionId), file);
}

async function savePending(s: Scope, file: { name: string; mimeType: string; bytes: Buffer }, alive: (u: UploadMeta) => boolean = () => true): Promise<UploadMeta> {
  if (!file.bytes.length) fail(400, "附件「{name}」内容为空", { name: file.name });
  if (file.bytes.length > FILE_MAX_BYTES) fail(400, "单个文件不能超过 {mb} MB（{name}）", { mb: FILE_MAX_BYTES / 1024 / 1024, name: file.name });
  // 待发送的附件有上限：防止反复上传不发（发出去的随会话保留）。在写入的同一把锁里数（并发上传不会一起越过上限）
  const check = (index: UploadMeta[]) => {
    if (index.filter((u) => u.pending && alive(u)).length >= PENDING_MAX_COUNT) fail(400, "待发送的附件太多了，请先发送或移除一些");
  };
  return (await storeFiles(s, [file], true, check))[0]!;
}

// ---- 首页附件（还没有会话时上传的）

const homeAlive = (u: { createdAt: number }, at = Date.now()) => Number(u.createdAt) + HOME_UPLOAD_TTL_MS > at;
export type HomeUploadMeta = UploadMeta & { expiresAt: number };
const withExpiry = (u: UploadMeta): HomeUploadMeta => ({ ...u, expiresAt: u.createdAt + HOME_UPLOAD_TTL_MS });

/** 首页上传的一个附件：存进当前用户的首页附件（待发送，24 小时内认领） */
export async function saveHomeUpload(ctx: Context, file: { name: string; mimeType: string; bytes: Buffer }): Promise<HomeUploadMeta> {
  return withExpiry(await savePending(homeScope(ctx), file, (u) => homeAlive(u)));
}

/** 当前用户还没过期的首页附件（按上传顺序） */
export async function listHomeUploads(ctx: Context): Promise<HomeUploadMeta[]> {
  return (await rowsOf(homeScope(ctx))).filter((u) => homeAlive(u)).map(metaOf).map(withExpiry);
}

/** 读当前用户的一个首页附件（预览用）；别人的、过期的一律 404 */
export async function readHomeUpload(ctx: Context, uploadId: string): Promise<{ meta: UploadMeta; bytes: Buffer }> {
  if (!/^up_[a-f0-9]{20}$/.test(uploadId)) fail(404, "附件不存在");
  const r = await repo(SessionUploads).findOne({ where: { ...scopeWhere(homeScope(ctx)), id: uploadId } });
  if (!r || !homeAlive(r)) fail(404, "附件不存在");
  return { meta: metaOf(r!), bytes: await bytesOf(r!) };
}

/** 移除当前用户的一个首页附件 */
export async function deleteHomeUpload(ctx: Context, uploadId: string): Promise<void> {
  const s = homeScope(ctx);
  await locked([s], async () => {
    const gone = await repo(SessionUploads).delete({ ...scopeWhere(s), id: uploadId });
    if (!gone.affected) fail(404, "附件不存在");
  });
}

/** 校验这些首页附件都是当前用户的、没过期，数量与合计大小在上限内（建会话之前调，不改状态） */
export async function peekHomeUploads(ctx: Context, ids: string[]): Promise<UploadMeta[]> {
  if (ids.length > FILE_MAX_COUNT) fail(400, "一条消息最多 {n} 个附件", { n: FILE_MAX_COUNT });
  if (new Set(ids).size !== ids.length) fail(400, "附件重复了");
  const index = await rowsOf(homeScope(ctx));
  const out = ids.map((id) => {
    const u = index.find((x) => x.id === id);
    if (!u || !homeAlive(u)) fail(400, "附件不存在或已过期，请重新添加");
    return metaOf(u!);
  });
  if (out.reduce((n, u) => n + u.size, 0) > FILE_MAX_TOTAL_BYTES) fail(400, "附件合计不能超过 {mb} MB", { mb: FILE_MAX_TOTAL_BYTES / 1024 / 1024 });
  return out;
}

/**
 * 把首页附件认领进一个会话：同一行改归这个会话（仍是待发送、id 与字节不变，沙箱文件名按会话里已有的去重）。一个事务里做完：
 * 中途失败整体回滚，首页那份还在。
 */
export async function claimHomeUploads(ctx: Context, sessionId: string, ids: string[]): Promise<UploadMeta[]> {
  if (!ids.length) return [];
  const home = homeScope(ctx);
  const s = sessionScope(ctx, sessionId);
  return locked([home, s], async () => {
    const metas = await peekHomeUploads(ctx, ids);
    const rows = await rowsOf(s);
    const taken = new Set(rows.map((u) => u.sandboxName));
    let seq = rows.reduce((n, r) => Math.max(n, Number(r.seq)), 0);
    const out: UploadMeta[] = [];
    for (const m of metas) {
      const meta: UploadMeta = { ...m, sandboxName: uniqueSandboxName(m.name, taken), pending: true };
      taken.add(meta.sandboxName);
      await repo(SessionUploads).update({ id: m.id, workspaceId: ctx.workspaceId }, { sessionId, sandboxName: meta.sandboxName, pending: 1, seq: ++seq });
      out.push(meta);
    }
    return out;
  });
}

/** 保留期清理：删掉所有工作空间里过期的首页附件（字节没人引用后由对象存储回收）。返回删掉的附件数。任一 worker 节点都能清 */
export async function pruneHomeUploads(at = Date.now()): Promise<number> {
  const r = await repo(SessionUploads).delete({ sessionId: IsNull(), createdAt: LessThanOrEqual(at - HOME_UPLOAD_TTL_MS) });
  return r.affected ?? 0;
}

/** 校验这些待发送附件（存在、还没发出、数量与合计大小在上限内），不改状态。 */
export async function peekPendingUploads(ctx: Context, sessionId: string, ids: string[]): Promise<UploadMeta[]> {
  if (ids.length > FILE_MAX_COUNT) fail(400, "一条消息最多 {n} 个附件", { n: FILE_MAX_COUNT });
  if (new Set(ids).size !== ids.length) fail(400, "附件重复了");
  const index = await rowsOf(sessionScope(ctx, sessionId));
  const out = ids.map((id) => {
    const u = index.find((x) => x.id === id);
    if (!u || !u.pending) fail(400, "附件不存在或已经发送过，请重新添加");
    return metaOf(u!);
  });
  if (out.reduce((n, u) => n + u.size, 0) > FILE_MAX_TOTAL_BYTES) fail(400, "附件合计不能超过 {mb} MB", { mb: FILE_MAX_TOTAL_BYTES / 1024 / 1024 });
  return out;
}

/** 发消息时认领待发送附件：去掉 pending 标记，按传入顺序返回元数据。 */
export async function claimUploads(ctx: Context, sessionId: string, ids: string[]): Promise<UploadMeta[]> {
  const s = sessionScope(ctx, sessionId);
  return locked([s], async () => {
    const metas = await peekPendingUploads(ctx, sessionId, ids);
    if (ids.length) await repo(SessionUploads).update({ ...scopeWhere(s), id: In(ids) }, { pending: 0 });
    return metas.map(({ pending: _p, ...m }) => m);
  });
}

/** 移除一个待发送附件（输入框里点移除）；已经发出去的不能删。 */
export async function deletePendingUpload(ctx: Context, sessionId: string, uploadId: string): Promise<void> {
  const s = sessionScope(ctx, sessionId);
  await locked([s], async () => {
    const u = await repo(SessionUploads).findOne({ where: { ...scopeWhere(s), id: uploadId } });
    if (!u) fail(404, "附件不存在");
    if (!u!.pending) fail(400, "附件已经随消息发出，不能移除");
    await repo(SessionUploads).delete({ ...scopeWhere(s), id: uploadId });
  });
}

export async function listUploads(ctx: Context, sessionId: string): Promise<UploadMeta[]> {
  return (await rowsOf(sessionScope(ctx, sessionId))).map(metaOf);
}

export async function readUpload(ctx: Context, sessionId: string, uploadId: string): Promise<{ meta: UploadMeta; bytes: Buffer }> {
  if (!/^up_[a-f0-9]{20}$/.test(uploadId)) fail(404, "附件不存在");
  const r = await repo(SessionUploads).findOne({ where: { ...scopeWhere(sessionScope(ctx, sessionId)), id: uploadId } });
  if (!r) fail(404, "附件不存在");
  return { meta: metaOf(r!), bytes: await bytesOf(r!) };
}

/** 删会话时一并删掉它的附件登记（字节没人引用后由保留期按对象存储规则回收） */
export async function deleteSessionUploads(ctx: Context, sessionId: string): Promise<void> {
  checkSession(ctx, sessionId);
  await repo(SessionUploads).delete({ workspaceId: ctx.workspaceId, sessionId });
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
