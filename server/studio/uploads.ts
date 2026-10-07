// 任意文件附件：用户随消息上传的文件（pdf / docx / xlsx / csv / 代码 / 压缩包 / 图片……）。
//
//   - 按会话存盘：DATA_DIR/uploads/<workspaceId>/<sessionId>/<uploadId>，元数据在同目录 index.json；
//   - 开了沙箱工具的 Agent：运行开始时把会话的全部附件同步到沙箱 /home/user/uploads/，模型用 bash / python
//     自己处理（解析 pdf、读表格、解压……）；
//   - 文本类文件（≤ 64 KB）内容直接内联进提示；
//   - 提示里附一段 <attachments> 清单（名称 / 类型 / 大小 / 沙箱路径），前端据此显示附件、并从展示文本里剥掉。
//   - 图片：模型连接支持图片时照旧另作为图片块发给模型（wiring.ts）；不支持时只当普通文件，不再 400。
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Context as ChordContext } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core";
import { dataDir, fail, type Context } from "../store";
import type { SandboxEnv } from "./sandbox";

export type RunFile = { name: string; mimeType: string; data: string };
export type UploadMeta = { id: string; name: string; sandboxName: string; mimeType: string; size: number; createdAt: number };
export type { AttachmentRef } from "../../shared/attachments";

export const FILE_MAX_COUNT = 8;
export const FILE_MAX_BYTES = 20 * 1024 * 1024;
export const FILE_MAX_TOTAL_BYTES = 40 * 1024 * 1024;
export const SANDBOX_UPLOADS_DIR = "/home/user/uploads";
const INLINE_MAX_BYTES = 64 * 1024;
const INLINE_TOTAL_MAX_BYTES = 160 * 1024;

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
  if (!SEGMENT.test(ctx.workspaceId) || !SEGMENT.test(sessionId)) fail(400, "会话 id 非法");
  return join(dataDir, "uploads", ctx.workspaceId, sessionId);
}

/** 同一会话的 index.json 读改写串行化 */
const locks = new Map<string, Promise<unknown>>();
async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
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

/** 存盘并返回元数据（按传入顺序）。 */
export async function saveUploads(ctx: Context, sessionId: string, files: RunFile[]): Promise<UploadMeta[]> {
  validateRunFiles(files);
  const dir = dirOf(ctx, sessionId);
  return withLock(dir, async () => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const index = await readIndex(dir);
    const taken = new Set(index.map((u) => u.sandboxName));
    const out: UploadMeta[] = [];
    for (const f of files) {
      const bytes = Buffer.from(f.data, "base64");
      const name = sanitizeFileName(f.name);
      const meta: UploadMeta = {
        id: "up_" + randomBytes(10).toString("hex"),
        name,
        sandboxName: uniqueSandboxName(name, taken),
        mimeType: String(f.mimeType || "application/octet-stream").slice(0, 200),
        size: bytes.length,
        createdAt: Date.now(),
      };
      taken.add(meta.sandboxName);
      await writeFile(join(dir, meta.id), bytes, { mode: 0o600 });
      out.push(meta);
      index.push(meta);
    }
    await writeFile(join(dir, "index.json"), JSON.stringify(index), { mode: 0o600 });
    return out;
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

/** 把会话的全部附件写进沙箱 uploads 目录；已存在且大小一致的跳过。 */
export async function syncUploadsToEnv(
  env: SandboxEnv,
  ctx: Context,
  sessionId: string,
  context: ChordContext = BACKGROUND_CONTEXT,
): Promise<{ dir: string; written: number }> {
  const uploads = await listUploads(ctx, sessionId);
  let written = 0;
  for (const u of uploads) {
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

/**
 * 附件清单块（追加在用户消息正文之后）。sandboxDir 有值 = 这次运行的 Agent 能在沙箱里访问附件。
 */
export async function attachmentsBlock(ctx: Context, sessionId: string, uploads: UploadMeta[], o: { sandboxDir?: string }): Promise<string> {
  const lines: string[] = ["<attachments>"];
  let inlined = 0;
  for (const u of uploads) {
    const head = `<file id="${attr(u.id)}" name="${attr(u.name)}" type="${attr(u.mimeType)}" size="${u.size}"${o.sandboxDir ? ` path="${attr(`${o.sandboxDir}/${u.sandboxName}`)}"` : ""}>`;
    let body = "";
    if (isTextLike(u) && u.size <= INLINE_MAX_BYTES && inlined + u.size <= INLINE_TOTAL_MAX_BYTES) {
      body = (await readUpload(ctx, sessionId, u.id)).bytes.toString("utf8");
      inlined += u.size;
    } else if (o.sandboxDir) {
      body = `（${fmtSize(u.size)}，已放进沙箱，可用 bash / read 等工具按路径处理）`;
    } else {
      body = `（${fmtSize(u.size)}，二进制或较大的文件；当前 Agent 未开启沙箱工具，无法读取该文件内容。可以告诉用户在 Agent 设置里开启「沙箱工具」）`;
    }
    lines.push(`${head}\n${body}\n</file>`);
  }
  lines.push("</attachments>");
  return lines.join("\n");
}

export { stripAttachmentsBlock } from "../../shared/attachments";
