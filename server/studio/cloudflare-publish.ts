// 应用发布：Cloudflare Workers for Platforms（WfP）。
//
// 把静态站点（构建好的 index.html + 资源）作为一个"只有静态资源的 Worker"上传到平台的 dispatch namespace（凭据在服务端 env，
// 见 cloudflare-platform.ts），由分发 Worker（sandbox/cloudflare-dispatch）按子域名或路径转发，得到一个可以直接嵌入
// 用户自家应用的地址。流程按 Cloudflare 的静态资源直传 API：
//   1. POST .../dispatch/namespaces/:ns/scripts/:script/assets-upload-session  {manifest: {"/path": {hash, size}}}
//   2. POST .../workers/assets/upload?base64=true（Bearer 上传 JWT；multipart，字段名 = hash，值 = base64 内容）
//   3. PUT  .../dispatch/namespaces/:ns/scripts/:script（multipart：metadata + worker.js；metadata.assets.jwt = 完成令牌）
// 已上传过的文件 Cloudflare 不再要求上传（只返回缺的 bucket），重复发布只传变化的部分。
//
// Cloudflare API 地址是固定的官方域名（CF_API_BASE 只给测试用），不是租户可配置的 URL，所以直接用 fetch
// （safeFetch 的 2 MB 请求体上限也不适合上传静态资源）。脚本名按工作空间隔离（publishScriptName）。
import { createHash } from "node:crypto";
import { unzipSync, zipSync } from "fflate";
import { randomBytes } from "node:crypto";
import { LessThan } from "typeorm";
import { repo, isUniqueViolation } from "../db/data-source.ts";
import { PublishLocks, Workspaces } from "../db/entities.ts";
import { INSTANCE_ID } from "./instance";
import { addResource, fail, resource, resources, sha, updateResource, type Context } from "../store";
import { readAssetFile, mimeOfFile, PROJECT_SKIP_DIRS, readStoredBytes, storeAssetBytes } from "./assets";
import { platformPublishConfig } from "./cloudflare-platform";
import { posix } from "node:path";
import type { ExecutionEnv } from "@earendil-works/pi-agent-core";
import { defaultManifest, parseManifest, type AppManifest } from "./apps/manifest";
import { TOOL_WRAPPER_SOURCE } from "./apps/tool-wrapper";
import { autoInstallForCreator, refOf, workspaceAppAssets } from "./apps/installs";
import type { ArtifactConfig, Resource } from "../../shared/types";
import { msg } from "../../shared/i18n/index.ts";

export type PublishConfig = { accountId: string; namespace: string; apiToken: string; urlTemplate: string };

const apiBase = () => (process.env.CF_API_BASE || "https://api.cloudflare.com/client/v4").replace(/\/+$/, "");
export const COMPATIBILITY_DATE = "2025-09-01";
const PUBLISH_MAX_FILES = 2000;
const PUBLISH_MAX_BYTES = 100 * 1024 * 1024;

/**
 * 工作空间能用的发布配置：凭据来自平台 env（platformPublishConfig），工作空间只有 settings.publish.enabled 开关。
 * 平台没配齐或工作空间没开启返回 undefined。
 */
export async function publishSettingsFor(ctx: Context): Promise<PublishConfig | undefined> {
  const cfg = platformPublishConfig();
  if (!cfg) return undefined;
  const row = (await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } })) as { settings: string } | null;
  let enabled = false;
  try {
    enabled = JSON.parse(row?.settings || "{}").publish?.enabled === true;
  } catch {
    enabled = false;
  }
  return enabled ? cfg : undefined;
}

/** Cloudflare 静态资源直传的文件 hash：sha256(base64 内容 + 扩展名) 前 32 位（官方文档示例的算法）。 */
export function assetHashOf(path: string, bytes: Uint8Array): string {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1) : "";
  return createHash("sha256").update(Buffer.from(bytes).toString("base64") + ext).digest("hex").slice(0, 32);
}

/**
 * 脚本名：a-<工作空间短哈希>-<作者短哈希>-<应用名>，只含小写字母数字连字符，≤ 63。
 * 带作者：同空间两个人用同一个应用名各自发布、互不覆盖，也就没有「抢名字」的并发问题。
 * 名字里有 ASCII 以外的字符（中文名很常见）或标点时，可读部分会丢信息，再加名字的短哈希——
 * 否则「周报助手」「记账」都会变成同一个脚本名，后发布的被当成前一个应用的新版本（审查 I3）。
 */
export function publishScriptName(workspaceId: string, ownerId: string, name: string): string {
  const raw = String(name).trim().toLowerCase();
  const slug = raw
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const lossless = !!slug && /^[a-z0-9][a-z0-9 _-]*$/.test(raw) && raw.replace(/[ _]+/g, "-").replace(/-+/g, "-") === slug;
  const base = lossless ? slug : `${slug || "app"}-${sha(raw).slice(0, 6)}`.replace(/^-/, "");
  return `${scriptPrefixOf(workspaceId)}${sha(ownerId).slice(0, 8)}-${base}`.slice(0, 63).replace(/-+$/g, "");
}

/** 某个工作空间发布的脚本名前缀（下线时校验脚本属于本空间） */
export const scriptPrefixOf = (workspaceId: string) => `a-${sha(workspaceId).slice(0, 8)}-`;

export const publishedUrl = (cfg: Pick<PublishConfig, "urlTemplate">, scriptName: string) => cfg.urlTemplate.replaceAll("{name}", scriptName);

type Part = { name: string; filename?: string; type: string; data: Buffer | string };
function multipart(parts: Part[]): { body: Buffer; contentType: string } {
  const boundary = "----pistudio" + createHash("sha1").update(String(Math.random())).digest("hex").slice(0, 24);
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"${p.filename ? `; filename="${p.filename}"` : ""}\r\nContent-Type: ${p.type}\r\n\r\n`,
      ),
    );
    chunks.push(Buffer.isBuffer(p.data) ? p.data : Buffer.from(p.data));
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

const CF_NETWORK_RETRIES = 3;
/** 429 / 5xx 重试等待上限（Retry-After 再大也不等更久，交给上层报错） */
const CF_MAX_RETRY_DELAY_MS = 30_000;

/** Retry-After（秒数或 HTTP 日期）→ 毫秒；没有或认不出返回 undefined */
function retryAfterMs(r: Response): number | undefined {
  const v = r.headers.get("retry-after");
  if (!v) return undefined;
  const secs = Number(v);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

/** 可被中止的等待 */
function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function cfCall<T>(path: string, init: { method: string; token: string; body?: Buffer | string; contentType?: string; signal?: AbortSignal }): Promise<T> {
  // 发布的每一步重放都安全（上传会话、按 hash 上传、PUT 脚本都是覆盖式），所以这些情况都重试：
  //   - 网络层失败（连接断开、DNS、TLS；实测本机到 api.cloudflare.com 偶发 fetch failed）；
  //   - 429 限流与 5xx：指数退避 + 抖动，有 Retry-After 时按它等（上限 30s）。
  // 其余 HTTP 错误（4xx）不重试，原样报告。调用方的中止信号（运行取消）随时生效，等待中也一样。
  let r: Response | undefined;
  for (let attempt = 0; ; attempt++) {
    init.signal?.throwIfAborted();
    const backoff = 300 * 2 ** attempt + Math.floor(Math.random() * 250);
    try {
      r = await fetch(apiBase() + path, {
        method: init.method,
        headers: { Authorization: `Bearer ${init.token}`, ...(init.contentType ? { "Content-Type": init.contentType } : {}) },
        ...(init.body !== undefined ? { body: init.body as BodyInit } : {}),
        signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
      });
    } catch (e) {
      if (init.signal?.aborted) throw e;
      if (attempt >= CF_NETWORK_RETRIES) throw Object.assign(new Error(`连接 Cloudflare API 失败：${(e as Error).message}`), { status: 502 });
      await sleep(backoff, init.signal);
      continue;
    }
    if ((r.status === 429 || r.status >= 500) && attempt < CF_NETWORK_RETRIES) {
      const wait = retryAfterMs(r);
      await r.body?.cancel().catch(() => {});
      await sleep(Math.min(wait !== undefined ? wait + Math.floor(Math.random() * 250) : backoff, CF_MAX_RETRY_DELAY_MS), init.signal);
      continue;
    }
    break;
  }
  const json = (await r.json().catch(() => ({}))) as { success?: boolean; result?: T; errors?: { code: number; message: string }[] };
  if (!r.ok || json.success === false) {
    const msg = (json.errors ?? []).map((e) => `${e.code} ${e.message}`).join("；") || `HTTP ${r.status}`;
    throw Object.assign(new Error(`Cloudflare API 调用失败（${init.method} ${path.replace(/\/accounts\/[^/]+/, "/accounts/…")}）：${msg}`), {
      status: r.status === 401 || r.status === 403 ? 400 : 502,
      cfStatus: r.status,
    });
  }
  return json.result as T;
}

/** 应用工具的实现（项目里的 tools.js）在构建产物里的位置 */
export const TOOLS_PATH = "/.studio/tools.js";

/** 把一组静态文件（路径以 / 开头）发布成 dispatch namespace 里的一个 Worker；带 /.studio/tools.js 时一并上传工具后端。 */
export async function publishStaticSite(
  cfg: PublishConfig,
  scriptName: string,
  files: Record<string, Uint8Array>,
  o: { spa?: boolean; signal?: AbortSignal },
): Promise<{ url: string; scriptName: string; fileCount: number }> {
  // /.studio/ 下是给 Studio 用的文件（应用的 tools.js），不作为静态资源对外暴露
  const toolsSource = files[TOOLS_PATH] ? Buffer.from(files[TOOLS_PATH]).toString("utf8") : undefined;
  const paths = Object.keys(files).filter((p) => !p.startsWith("/.studio/"));
  if (!paths.includes("/index.html")) fail(400, "要发布的目录根部需要有 index.html（静态站点或构建产物）");
  if (paths.length > PUBLISH_MAX_FILES) fail(400, "文件超过 {n} 个", { n: PUBLISH_MAX_FILES });
  const total = paths.reduce((n, p) => n + files[p].byteLength, 0);
  if (total > PUBLISH_MAX_BYTES) fail(400, "文件合计超过 {mb} MB", { mb: PUBLISH_MAX_BYTES / 1024 / 1024 });
  const scriptPath = `/accounts/${cfg.accountId}/workers/dispatch/namespaces/${encodeURIComponent(cfg.namespace)}/scripts/${scriptName}`;
  const manifest: Record<string, { hash: string; size: number }> = {};
  const byHash = new Map<string, { path: string; bytes: Uint8Array }>();
  for (const p of paths) {
    const hash = assetHashOf(p, files[p]);
    manifest[p] = { hash, size: files[p].byteLength };
    byHash.set(hash, { path: p, bytes: files[p] });
  }
  const session = await cfCall<{ jwt: string; buckets?: string[][] }>(`${scriptPath}/assets-upload-session`, {
    method: "POST",
    token: cfg.apiToken,
    body: JSON.stringify({ manifest }),
    contentType: "application/json",
    signal: o.signal,
  });
  let completion = session.jwt;
  for (const bucket of session.buckets ?? []) {
    const { body, contentType } = multipart(
      bucket.map((hash) => {
        const f = byHash.get(hash);
        if (!f) throw new Error(`Cloudflare 要求上传未知的文件 ${hash}`);
        return { name: hash, filename: hash, type: mimeOfFile(f.path), data: Buffer.from(f.bytes).toString("base64") };
      }),
    );
    const up = await cfCall<{ jwt?: string }>(`/accounts/${cfg.accountId}/workers/assets/upload?base64=true`, {
      method: "POST",
      token: session.jwt,
      body,
      contentType,
      signal: o.signal,
    });
    if (up?.jwt) completion = up.jwt;
  }
  const metadata = {
    main_module: "worker.js",
    compatibility_date: COMPATIBILITY_DATE,
    bindings: [{ type: "assets", name: "ASSETS" }],
    assets: {
      jwt: completion,
      config: { html_handling: "auto-trailing-slash", not_found_handling: o.spa ? "single-page-application" : "404-page" },
    },
    tags: ["pi-agent-studio"],
  };
  // 带工具的应用：Studio 的包装器做 worker.js，应用的 tools.js 作为第二个模块（spec 2026-10-06 §8.2）
  const worker = toolsSource ? TOOL_WRAPPER_SOURCE : "export default { async fetch(request, env) { return env.ASSETS.fetch(request); } };\n";
  const { body, contentType } = multipart([
    { name: "metadata", type: "application/json", data: JSON.stringify(metadata) },
    { name: "worker.js", filename: "worker.js", type: "application/javascript+module", data: worker },
    ...(toolsSource ? [{ name: "tools.js", filename: "tools.js", type: "application/javascript+module", data: toolsSource }] : []),
  ]);
  await cfCall(scriptPath, { method: "PUT", token: cfg.apiToken, body, contentType, signal: o.signal });
  return { url: publishedUrl(cfg, scriptName), scriptName, fileCount: paths.length };
}

/**
 * 下线：把脚本覆盖成"墓碑"版本（不带静态资源，所有请求 410）。不直接删除——实测删除脚本后，旧内容会从
 * Cloudflare 边缘缓存继续返回 5 分钟以上；墓碑版本约 1–2 分钟在全部路径上生效。再次发布同名应用即恢复。
 */
export async function unpublishScript(cfg: PublishConfig, scriptName: string): Promise<void> {
  const worker =
    "export default { async fetch() { return new Response('应用已下线', { status: 410, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } }); } };\n";
  const metadata = { main_module: "worker.js", compatibility_date: COMPATIBILITY_DATE, tags: ["pi-agent-studio", "unpublished"] };
  const { body, contentType } = multipart([
    { name: "metadata", type: "application/json", data: JSON.stringify(metadata) },
    { name: "worker.js", filename: "worker.js", type: "application/javascript+module", data: worker },
  ]);
  await cfCall(`/accounts/${cfg.accountId}/workers/dispatch/namespaces/${encodeURIComponent(cfg.namespace)}/scripts/${scriptName}`, {
    method: "PUT",
    token: cfg.apiToken,
    body,
    contentType,
  });
}

/** 资产里的已发布应用下线：写墓碑并在资产上记 unpublishedAt。 */
export async function unpublishApp(ctx: Context, assetId: string): Promise<void> {
  const a = (await resource(ctx, assetId, "artifact")) as Resource<AppAssetData>;
  if (a.data.format !== "app") fail(400, "这不是已发布的应用");
  if (!a.data.scriptName.startsWith(scriptPrefixOf(ctx.workspaceId))) fail(400, "这个应用的脚本不属于当前工作空间，拒绝下线");
  // 下线不看工作空间开关：关掉发布后已发布的应用仍要能下线
  const cfg = platformPublishConfig();
  if (!cfg) fail(400, "平台的 Cloudflare 应用发布配置已被移除，无法下线");
  await unpublishScript(cfg!, a.data.scriptName);
  await updateResource(ctx, a.id, a.name, { ...a.data, unpublishedAt: Date.now() });
}

/** 彻底删除脚本（初始化脚本的 --teardown 与测试用；业务上的下线用 unpublishScript）。已经不存在时不报错。 */
export async function deletePublishedScript(cfg: PublishConfig, scriptName: string): Promise<void> {
  try {
    await cfCall(`/accounts/${cfg.accountId}/workers/dispatch/namespaces/${encodeURIComponent(cfg.namespace)}/scripts/${scriptName}?force=true`, {
      method: "DELETE",
      token: cfg.apiToken,
    });
  } catch (e) {
    if ((e as { cfStatus?: number }).cfStatus === 404) return;
    throw e;
  }
}

/** 从一组项目文件（项目根的相对路径）里挑出可直接发布的静态目录：dist / build / out / 根目录里有 index.html 的那个。 */
export function staticRootOf(files: Record<string, Uint8Array>): Record<string, Uint8Array> | undefined {
  for (const dir of ["dist", "build", "out", ""]) {
    const prefix = dir ? `${dir}/` : "";
    if (!files[`${prefix}index.html`]) continue;
    const out: Record<string, Uint8Array> = {};
    for (const [p, b] of Object.entries(files)) {
      if (!p.startsWith(prefix)) continue;
      const rel = p.slice(prefix.length);
      if (rel.split("/").some((seg) => PROJECT_SKIP_DIRS.has(seg) || seg.startsWith("."))) continue;
      out[`/${rel}`] = b;
    }
    return out;
  }
  return undefined;
}

export type AppAssetData = {
  format: "app";
  content: "";
  url: string;
  scriptName: string;
  provider: "cloudflare-wfp";
  namespace: string;
  fileCount: number;
  publishedAt: number;
  sourceAssetId?: string;
  /** 已下线（墓碑）的时间；再次发布时清除 */
  unpublishedAt?: number;
  /** 应用即扩展（spec 2026-10-06 §2.1）：manifest、作者、可见性、版本 */
  manifest: AppManifest;
  ownerId: string;
  visibility: "private" | "workspace";
  version: number;
  /** manifest.icon 内联成的 data URL（主应用 CSP 的 img-src 只允许 'self' 与 data:） */
  iconData?: string;
  /** 同名判断用的规范化应用名（作者 + nameKey 决定「是不是同一个应用」） */
  nameKey?: string;
  /** 这一版的构建产物（zip，存在资产文件库）：商店上架快照从它重新发布（spec 2026-10-06 §7） */
  bundleSha: string;
  description: string;
  agentId: string;
  sessionId: string;
};

const ICON_MIME: Record<string, string> = { svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
const ICON_MAX = 64 * 1024;
/** manifest.icon 对应的发布文件 → data URL；没有、太大（> 64 KB）或格式不认识时 undefined。 */
function iconDataOf(m: AppManifest, files: Record<string, Uint8Array>): string | undefined {
  if (!m.icon) return undefined;
  const bytes = files[`/${m.icon.replace(/^\.?\//, "")}`];
  const mime = ICON_MIME[m.icon.split(".").pop()?.toLowerCase() ?? ""];
  if (!bytes || !mime || bytes.byteLength > ICON_MAX) return undefined;
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

/**
 * 发布并记成一条 app 资产（同一个脚本名再次发布更新同一条，留版本）。
 * 脚本名按「空间 + 作者 + 应用名」生成（publishScriptName），同名再次发布更新同一个应用。
 * 新发布的应用私有（作者可见），更新时保留分享状态，版本 +1。
 */
export async function publishFilesAsApp(
  ctx: Context,
  cfg: PublishConfig,
  name: string,
  files: Record<string, Uint8Array>,
  meta: { description?: string; agentId?: string; sessionId?: string; sourceAssetId?: string; spa?: boolean; manifest?: AppManifest; signal?: AbortSignal },
): Promise<Resource<AppAssetData>> {
  // 同一作者同名并发发布（双击、Agent 重试）排队执行，不会各建一条应用。
  // 进程内先排队（不用轮询数据库），再拿跨实例的数据库锁（多实例部署下另一个实例也可能在发布同一个应用）。
  const lockKey = publishLockKey(ctx.workspaceId, ctx.userId, name);
  const prev = publishLocks.get(lockKey) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    const release = await acquirePublishLock(lockKey, meta.signal);
    try {
      return await publishFilesAsAppLocked(ctx, cfg, name, files, meta);
    } finally {
      await release();
    }
  });
  publishLocks.set(lockKey, run);
  try {
    return await run;
  } finally {
    if (publishLocks.get(lockKey) === run) publishLocks.delete(lockKey);
  }
}

const publishLocks = new Map<string, Promise<unknown>>();
/** 跨实例发布锁的键：sha256(空间 + 作者 + 规范化应用名)，与"是不是同一个应用"的判定一致 */
export const publishLockKey = (workspaceId: string, ownerId: string, name: string) => sha(`${workspaceId}\0${ownerId}\0${nameKeyOf(name)}`);
/** 锁的有效期：持锁实例崩溃后这么久自动失效（发布最长要传 100 MB，留足余量） */
const PUBLISH_LOCK_TTL_MS = 10 * 60_000;
/**
 * 拿跨实例发布锁（publish_locks 主键裁决）。别人持有未过期的锁时轮询等待（PUBLISH_LOCK_WAIT_MS，默认 2 分钟），
 * 等不到报 409；过期的锁（持锁实例崩溃）直接清掉接管。返回释放函数（只删自己持有的那一行）。
 */
async function acquirePublishLock(lockKey: string, signal?: AbortSignal): Promise<() => Promise<void>> {
  const holder = `${INSTANCE_ID}:${randomBytes(6).toString("hex")}`;
  const waitMs = Number(process.env.PUBLISH_LOCK_WAIT_MS) > 0 ? Number(process.env.PUBLISH_LOCK_WAIT_MS) : 2 * 60_000;
  const deadline = Date.now() + waitMs;
  for (;;) {
    signal?.throwIfAborted();
    const t = Date.now();
    await repo(PublishLocks).delete({ lockKey, expiresAt: LessThan(t) });
    try {
      await repo(PublishLocks).insert({ lockKey, holder, expiresAt: t + PUBLISH_LOCK_TTL_MS });
      return async () => {
        await repo(PublishLocks)
          .delete({ lockKey, holder })
          .then(() => undefined)
          .catch((e) => console.warn(`[publish] 释放发布锁失败（${PUBLISH_LOCK_TTL_MS / 60_000} 分钟后自动过期）：` + (e instanceof Error ? e.message : String(e))));
      };
    } catch (e) {
      // 撞主键 = 别人持有；其它错误（库不可用等）原样抛出
      if (!isUniqueViolation(e) && !(await repo(PublishLocks).findOne({ where: { lockKey } }))) throw e;
    }
    if (Date.now() >= deadline) fail(409, "这个应用正在发布中（可能在另一个窗口或实例），请稍后再试");
    await sleep(150 + Math.floor(Math.random() * 150), signal);
  }
}
/** 同名判断用的规范化名字：大小写与首尾空白不敏感 */
const nameKeyOf = (name: string) => String(name).trim().toLowerCase();

async function publishFilesAsAppLocked(
  ctx: Context,
  cfg: PublishConfig,
  name: string,
  files: Record<string, Uint8Array>,
  meta: { description?: string; agentId?: string; sessionId?: string; sourceAssetId?: string; spa?: boolean; manifest?: AppManifest; signal?: AbortSignal },
): Promise<Resource<AppAssetData>> {
  const key = nameKeyOf(name);
  const fresh = publishScriptName(ctx.workspaceId, ctx.userId, name);
  // 按「作者 + 规范化的应用名」找已有应用（不依赖脚本名格式：命名规则变了也会更新原应用、沿用原脚本名）
  const apps = await workspaceAppAssets(ctx);
  const existing = apps.find((a) => a.data.ownerId === ctx.userId && (a.data.nameKey === key || a.data.scriptName === fresh));
  const scriptName = existing?.data.scriptName ?? fresh;
  // 脚本名撞上别人的应用（作者哈希碰撞等）：上传之前就拒绝，不覆盖别人的线上内容
  if (apps.some((a) => a.data.scriptName === scriptName && a.data.ownerId !== ctx.userId)) fail(409, "应用「{name}」与同空间其他成员的应用冲突，换个名字", { name });
  // 沿用旧 manifest（资产库「发布为应用」）且它声明了工具时，从旧构建产物带上 tools.js，不让 manifest 与实现脱节（审查 I3）
  if (!meta.manifest && existing?.data.manifest.tools.length && !files[TOOLS_PATH]) {
    const old = await readAppBundle(ctx, existing.id).catch(() => ({}) as Record<string, Uint8Array>);
    if (old[TOOLS_PATH]) files = { ...files, [TOOLS_PATH]: old[TOOLS_PATH] };
  }
  const title = name.trim().slice(0, 120) || scriptName;
  // 没给 manifest（资产库「发布为应用」）时沿用已有的，不把 publish_app 发布的权限与插槽清空
  const manifest = meta.manifest ?? existing?.data.manifest ?? defaultManifest(title, meta.description);
  const iconData = iconDataOf(manifest, files);
  // 顺序：先存构建产物（本地，失败就不动线上）→ 上传 Cloudflare → 最后写库
  const bundleSha = await storeAssetBytes(ctx, zipSync(Object.fromEntries(Object.entries(files).map(([p, b]) => [p.replace(/^\//, ""), b])), { level: 6 }));
  const r = await publishStaticSite(cfg, scriptName, files, { spa: meta.spa ?? true, signal: meta.signal });
  const data: AppAssetData = {
    format: "app",
    content: "",
    url: r.url,
    scriptName,
    provider: "cloudflare-wfp",
    namespace: cfg.namespace,
    fileCount: r.fileCount,
    publishedAt: Date.now(),
    ...(meta.sourceAssetId ? { sourceAssetId: meta.sourceAssetId } : {}),
    manifest,
    nameKey: key,
    ...(iconData ? { iconData } : {}),
    bundleSha,
    ownerId: ctx.userId,
    visibility: existing?.data.visibility ?? "private",
    version: (existing?.data.version ?? 0) + 1,
    description: (meta.description ?? "").slice(0, 500),
    agentId: meta.agentId ?? "",
    sessionId: meta.sessionId ?? "",
  };
  try {
    return (existing ? await updateResource(ctx, existing.id, title, data) : await addResource(ctx, "artifact", title, data)) as Resource<AppAssetData>;
  } catch (e) {
    // 新应用的脚本已经上线、却没有记录：下线成墓碑，不留一个没人能管理的线上应用。
    // 更新已有应用时不动（线上是新版本、库里是旧版本，再发布一次即可对齐）。
    if (!existing)
      await unpublishScript(cfg, scriptName).catch((err) =>
        console.warn(`[publish] 写库失败后下线孤儿脚本 ${scriptName} 也失败了：` + (err instanceof Error ? err.message : String(err))),
      );
    throw e;
  }
}

/** 应用某一版的构建产物（发布时存的 zip）还原成 { "/路径": 内容 }；sha 缺省为当前版本。 */
export async function readAppBundle(ctx: Context, assetId: string, sha?: string): Promise<Record<string, Uint8Array>> {
  const a = (await resource(ctx, assetId, "artifact", { includeHidden: true })) as Resource<AppAssetData>;
  if (a.data.format !== "app") fail(400, "这不是应用");
  const zip = await readStoredBytes(ctx, sha ?? a.data.bundleSha, msg("找不到应用的构建产物"));
  return Object.fromEntries(Object.entries(unzipSync(zip)).filter(([p]) => !p.endsWith("/")).map(([p, b]) => [`/${p}`, b]));
}

/** 资产库里的「发布」：HTML 资产直接发布；项目 zip 取其中可直接发布的静态目录。 */
export async function publishAsset(ctx: Context, assetId: string, o: { name?: string }): Promise<Resource<AppAssetData>> {
  const cfg = await publishSettingsFor(ctx);
  if (!cfg) {
    if (platformPublishConfig()) fail(400, "应用发布还没开启：在「设置 → 应用发布」里打开");
    fail(400, "这个 Studio 还没有开通应用发布（服务端未配置 Cloudflare）");
  }
  const a = (await resource(ctx, assetId, "artifact")) as Resource<ArtifactConfig>;
  const name = o.name?.trim() || a.name.replace(/\.zip$/i, "");
  let files: Record<string, Uint8Array>;
  if (a.data.format === "html") files = { "/index.html": Buffer.from(a.data.content, "utf8") };
  else if (a.data.format === "file" && a.data.mimeType === "application/zip") {
    const unzipped = unzipSync(new Uint8Array((await readAssetFile(ctx, assetId)).bytes));
    // save_asset 打的包有一个顶层目录（<项目名>/...）
    const tops = new Set(Object.keys(unzipped).map((p) => p.split("/")[0]));
    const rel: Record<string, Uint8Array> = {};
    for (const [p, b] of Object.entries(unzipped)) {
      if (p.endsWith("/")) continue;
      rel[tops.size === 1 ? p.slice(p.indexOf("/") + 1) : p] = b;
    }
    const root = staticRootOf(rel);
    if (!root)
      fail(400, "这个项目里没有可直接发布的 index.html（dist / build / out / 根目录）。需要先构建：让 Agent 在沙箱里构建后用 publish_app 发布，或保存构建产物后再发布");
    files = root!;
  } else fail(400, "只有 HTML 资产和项目包（zip）可以发布");
  const app = await publishFilesAsApp(ctx, cfg!, name, files!, { description: a.data.description, agentId: a.data.agentId, sessionId: a.data.sessionId, sourceAssetId: a.id });
  await autoInstallForCreator(ctx, refOf(app.id), {});
  return app;
}

/**
 * 沙箱里项目的 studio-app.json：先找发布目录，再找上一级、上两级（Vite 的 dist 在项目根目录下）。没有返回 undefined；不合法抛 400。
 * 声明了工具时，同目录必须有 tools.js（应用工具后端，spec 2026-10-06 §8.2）。
 */
export async function readSandboxManifest(
  env: ExecutionEnv,
  dir: string,
  context: import("@earendil-works/pi-agent-core").Context,
): Promise<{ manifest: AppManifest; tools?: string; dir: string } | undefined> {
  let d = dir.replace(/\/+$/, "") || "/";
  for (let i = 0; i < 3; i++) {
    const r = await env.readTextFile(posix.join(d, "studio-app.json"), context);
    if (r.ok) {
      let raw: unknown;
      try {
        raw = JSON.parse(r.value);
      } catch {
        fail(400, "studio-app.json 不是合法的 JSON（{path}）", { path: posix.join(d, "studio-app.json") });
      }
      const manifest = parseManifest(raw);
      if (!manifest.tools.length) return { manifest, dir: d };
      const t = await env.readTextFile(posix.join(d, "tools.js"), context);
      if (!t.ok) fail(400, "studio-app.json 声明了工具，但 {path} 不存在：工具实现要写在 studio-app.json 旁的 tools.js 里", { path: posix.join(d, "tools.js") });
      return { manifest, tools: t.value, dir: d };
    }
    const up = posix.dirname(d);
    if (up === d) break;
    d = up;
  }
  return undefined;
}
