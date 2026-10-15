// 资产库里的文件资产（format: "file"）：沙箱里产出的 pdf / 图片 / 代码 / 项目 zip 等。
//
//   - 正文按 sha256 内容寻址存在 DATA_DIR/artifacts/<workspaceId>/<sha>：资产更新（新版本）不覆盖旧文件，
//     版本历史里的每一版都能下载；同样内容只存一份。
//   - 资源 data 只记元数据（文件名 / MIME / 大小 / sha / zip 清单），资源表不膨胀。
//   - 读取必须经过资产资源本身（readAssetFile）：sha 必须是该资产当前或历史版本里出现过的，防止拿任意 sha 读别的资产；
//     且这一版的作者里要有这份正文的持有人（server/assets/blobs.ts），借壳登记的记录读不到。
import { type ChordContext } from "./agent-types.ts";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zipSync } from "fflate";
import { repo } from "../db/data-source.ts";
import { assetVersions } from "../assets/repo";
import { assertBlobReadable, recordBlobHolder } from "../assets/blobs";
import { dataDir, fail, resource, type Context } from "../store";
import type { ArtifactConfig, Resource } from "../../shared/types";
import { msg } from "../../shared/i18n/index.ts";
import type { SandboxEnv } from "./sandbox";

export const ASSET_FILE_MAX_BYTES = Math.max(1024 * 1024, Number(process.env.ASSET_FILE_MAX_BYTES) || 100 * 1024 * 1024);
export const ASSET_ZIP_MAX_FILES = 2000;
/** 打包项目目录时跳过的目录（依赖、缓存、版本库） */
export const PROJECT_SKIP_DIRS = new Set(["node_modules", ".git", "__pycache__", ".venv", "venv", ".next", ".cache", ".pytest_cache", ".mypy_cache"]);
export const PROJECT_SKIP_FILES = new Set([".DS_Store"]);
/** .html 小于这个大小时存成可直接预览的 HTML 资产（与 artifactSchema 的 1MB 上限一致） */
const HTML_INLINE_MAX = 1_000_000;

const MIME: Record<string, string> = {
  pdf: "application/pdf",
  zip: "application/zip",
  json: "application/json",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  txt: "text/plain",
  log: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  ts: "text/x-typescript",
  tsx: "text/x-typescript",
  jsx: "text/javascript",
  py: "text/x-python",
  sh: "text/x-sh",
  sql: "text/x-sql",
  yaml: "text/yaml",
  yml: "text/yaml",
  toml: "text/plain",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  wav: "audio/wav",
};
export function mimeOfFile(name: string): string {
  const dot = name.lastIndexOf(".");
  return (dot > 0 && MIME[name.slice(dot + 1).toLowerCase()]) || "application/octet-stream";
}

const dirOf = (ctx: Context) => join(dataDir, "artifacts", ctx.workspaceId);

/** 存一份文件正文，返回 sha256。 */
export async function storeAssetBytes(ctx: Context, bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength > ASSET_FILE_MAX_BYTES) fail(400, "资产文件不能超过 {mb} MB", { mb: Math.round(ASSET_FILE_MAX_BYTES / 1024 / 1024) });
  const sha = createHash("sha256").update(bytes).digest("hex");
  const dir = dirOf(ctx);
  const target = join(dir, sha);
  if (existsSync(target)) {
    // 内容相同的正文已经在了：刷新修改时间，保留期回收以修改时间判断「新写入、可能还没登记到资产」（资产终审 I3）
    const t = new Date();
    await utimes(target, t, t).catch(() => undefined);
  } else {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // 临时文件名要带随机串：同一毫秒里并发写同样的内容时，只用 pid + 时间戳会撞名，后一个 rename 报 ENOENT
    const tmp = `${target}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
    await writeFile(tmp, bytes, { mode: 0o600 });
    await rename(tmp, target);
  }
  // 记下持有人：之后登记 / 读取文件资产时，凭这个确认 sha 不是猜来或记下来的（产品稳定性审查 C1，server/assets/blobs.ts）
  await recordBlobHolder(ctx, sha);
  return sha;
}

/** 存过的正文还在不在（应用版本「回到这个版本」要用那一版的构建产物：被清掉了就不给这个按钮） */
export function storedBytesExist(ctx: Context, sha: string): boolean {
  return /^[a-f0-9]{64}$/.test(sha) && existsSync(join(dirOf(ctx), sha));
}

/** 按 sha 读存过的正文（storeAssetBytes 的反操作）；不存在 404。 */
export async function readStoredBytes(ctx: Context, sha: string, missing: string = msg("资产文件不存在")): Promise<Buffer> {
  const path = join(dirOf(ctx), sha);
  if (!/^[a-f0-9]{64}$/.test(sha) || !existsSync(path)) fail(404, missing);
  return readFile(path);
}

/** 按资产读文件正文；sha 缺省为当前版本，给了就必须是该资产当前或历史版本里的。 */
export async function readAssetFile(ctx: Context, assetId: string, sha?: string): Promise<{ bytes: Buffer; fileName: string; mimeType: string }> {
  const a = (await resource(ctx, assetId, "artifact")) as Resource<ArtifactConfig>;
  let meta: ArtifactConfig | undefined;
  if (!sha || a.data.sha === sha) meta = a.data;
  else {
    const versions = await assetVersions(ctx, a.id);
    meta = versions.map((v) => v.data as ArtifactConfig).find((d) => d.format === "file" && d.sha === sha);
  }
  if (!meta || meta.format !== "file" || !meta.sha) fail(404, "资产文件不存在");
  // 纵深防御：这一版的作者里要有人真的存过这份正文，库里万一有借壳登记的记录也读不到别人的文件
  await assertBlobReadable(ctx.workspaceId, a.id, meta!.sha!);
  return { bytes: await readStoredBytes(ctx, meta!.sha!), fileName: meta!.fileName || a.name, mimeType: meta!.mimeType || "application/octet-stream" };
}

export type SandboxAssetPayload =
  | { format: "html"; name: string; content: string }
  | { format: "file"; name: string; fileName: string; mimeType: string; bytes: Uint8Array; entries?: { path: string; size: number }[] };

/** 从沙箱里取出一个文件或整个目录（目录打成 zip，跳过依赖与缓存目录）。 */
export async function readSandboxPath(env: SandboxEnv, path: string, context: ChordContext): Promise<SandboxAssetPayload> {
  const absR = await env.absolutePath(path, context);
  if (!absR.ok) fail(400, "沙箱路径无效：{error}", { error: absR.error.message });
  const abs = absR.value.replace(/\/+$/, "");
  const info = await env.fileInfo(abs, context);
  if (!info.ok) {
    if (info.error.code === "not_found") fail(404, "沙箱里不存在 {path}", { path: abs });
    fail(404, "读取 {path} 失败：{error}", { path: abs, error: info.error.message });
  }
  const base = abs.split("/").filter(Boolean).pop() || "project";
  if (info.value.kind === "file") {
    if (info.value.size > ASSET_FILE_MAX_BYTES) fail(400, "文件超过 {mb} MB", { mb: Math.round(ASSET_FILE_MAX_BYTES / 1024 / 1024) });
    const b = await env.readBinaryFile(abs, context);
    if (!b.ok) fail(400, "读取 {path} 失败：{error}", { path: abs, error: b.error.message });
    const mime = mimeOfFile(base);
    if (mime === "text/html" && b.value.byteLength <= HTML_INLINE_MAX)
      return { format: "html", name: base, content: Buffer.from(b.value).toString("utf8") };
    return { format: "file", name: base, fileName: base, mimeType: mime, bytes: b.value };
  }
  if (info.value.kind !== "directory") fail(400, "{path} 不是普通文件或目录", { path: abs });
  const files: Record<string, Uint8Array> = {};
  const entries: { path: string; size: number }[] = [];
  let total = 0;
  const walk = async (dir: string): Promise<void> => {
    const list = await env.listDir(dir, context);
    if (!list.ok) fail(400, "读取目录 {path} 失败：{error}", { path: dir, error: list.error.message });
    for (const e of list.value) {
      if (e.kind === "directory") {
        if (!PROJECT_SKIP_DIRS.has(e.name)) await walk(e.path);
        continue;
      }
      if (e.kind !== "file" || PROJECT_SKIP_FILES.has(e.name)) continue;
      if (entries.length >= ASSET_ZIP_MAX_FILES) fail(400, "目录里的文件超过 {n} 个，请先清理构建产物或只保存需要的子目录", { n: ASSET_ZIP_MAX_FILES });
      total += e.size;
      if (total > ASSET_FILE_MAX_BYTES) fail(400, "目录合计超过 {mb} MB，请先清理构建产物或只保存需要的子目录", { mb: Math.round(ASSET_FILE_MAX_BYTES / 1024 / 1024) });
      const b = await env.readBinaryFile(e.path, context);
      if (!b.ok) fail(400, "读取 {path} 失败：{error}", { path: e.path, error: b.error.message });
      const rel = e.path.slice(abs.length + 1);
      files[`${base}/${rel}`] = b.value;
      entries.push({ path: rel, size: b.value.byteLength });
    }
  };
  await walk(abs);
  if (!entries.length) fail(400, "目录 {path} 是空的（或只有被跳过的依赖 / 缓存目录）", { path: abs });
  entries.sort((x, y) => x.path.localeCompare(y.path));
  return { format: "file", name: `${base}.zip`, fileName: `${base}.zip`, mimeType: "application/zip", bytes: zipSync(files, { level: 6 }), entries };
}

/** 读出沙箱里一个目录下的全部文件（路径以 / 开头，相对该目录），跳过依赖与缓存目录。发布应用用。 */
/** skip：不读的子目录（绝对路径），例如存源码快照时跳过已经单独存了的构建目录 */
export async function readSandboxDirFiles(env: SandboxEnv, path: string, context: ChordContext, o: { skip?: string[] } = {}): Promise<Record<string, Uint8Array>> {
  const absR = await env.absolutePath(path, context);
  if (!absR.ok) fail(400, "沙箱路径无效：{error}", { error: absR.error.message });
  const abs = absR.value.replace(/\/+$/, "");
  const info = await env.fileInfo(abs, context);
  if (!info.ok || info.value.kind !== "directory") fail(400, "沙箱里没有目录 {path}", { path: abs });
  const files: Record<string, Uint8Array> = {};
  const skip = new Set((o.skip ?? []).map((p) => p.replace(/\/+$/, "")));
  let total = 0;
  const walk = async (dir: string): Promise<void> => {
    const list = await env.listDir(dir, context);
    if (!list.ok) fail(400, "读取目录 {path} 失败：{error}", { path: dir, error: list.error.message });
    for (const e of list.value) {
      if (e.kind === "directory") {
        if (!PROJECT_SKIP_DIRS.has(e.name) && !e.name.startsWith(".") && !skip.has(e.path.replace(/\/+$/, ""))) await walk(e.path);
        continue;
      }
      if (e.kind !== "file" || PROJECT_SKIP_FILES.has(e.name)) continue;
      if (Object.keys(files).length >= ASSET_ZIP_MAX_FILES) fail(400, "目录里的文件超过 {n} 个", { n: ASSET_ZIP_MAX_FILES });
      total += e.size;
      if (total > ASSET_FILE_MAX_BYTES) fail(400, "目录合计超过 {mb} MB", { mb: Math.round(ASSET_FILE_MAX_BYTES / 1024 / 1024) });
      const b = await env.readBinaryFile(e.path, context);
      if (!b.ok) fail(400, "读取 {path} 失败：{error}", { path: e.path, error: b.error.message });
      files[e.path.slice(abs.length)] = b.value;
    }
  };
  await walk(abs);
  return files;
}
