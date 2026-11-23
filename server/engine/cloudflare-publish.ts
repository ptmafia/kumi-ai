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
import { zipSync } from "fflate";
import { safeUnzip, safeUnzipFiles, ZipLimitError } from "./safe-zip.ts";
import { randomBytes } from "node:crypto";
import { LessThan } from "typeorm";
import { repo, isUniqueViolation } from "../db/data-source.ts";
import { PublishLocks, Users, Workspaces } from "../db/entities.ts";
import { INSTANCE_ID } from "./instance";
import { addResource, audit, fail, requireAppSlot, resource, resources, sha, toResource, updateResource, type Context } from "../store";
import { updateAsset } from "../assets/repo";
import { readAssetFile, mimeOfFile, PROJECT_SKIP_DIRS, readStoredBytes, storeAssetBytes } from "./assets";
import { withoutSecrets } from "./apps/project";
import { platformPublishConfig } from "./cloudflare-platform";
import { posix } from "node:path";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { ChordContext } from "./agent-types.ts";
import { defaultManifest, parseManifest, type AppManifest } from "./apps/manifest";
import { checkTablesForPublish } from "./tables/store";
import { TOOL_WRAPPER_SOURCE } from "./apps/tool-wrapper";
import { autoInstallForCreator, refOf, workspaceAppAssets } from "./apps/installs";
import type { ArtifactConfig, Resource } from "../../shared/types";
import { msg } from "../../shared/i18n/index.ts";
import { isPlaceholderIcon } from "../../shared/app-icon.ts";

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
  const boundary = "----kumi" + createHash("sha1").update(String(Math.random())).digest("hex").slice(0, 24);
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
      if (attempt >= CF_NETWORK_RETRIES) {
        // 用户看到的只说「发布服务」（不提供应商名），细节进服务端日志
        console.warn(`[publish] 连接 Cloudflare API 失败：${(e as Error).message}`);
        throw Object.assign(new Error(`连接发布服务失败：${(e as Error).message}`), { status: 502 });
      }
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
    // 用户看到的只说「发布服务」与 HTTP 状态（不提供应商名与接口路径），细节进服务端日志
    console.warn(`[publish] Cloudflare API 调用失败（${init.method} ${path.replace(/\/accounts\/[^/]+/, "/accounts/…")}）：${msg}`);
    throw Object.assign(new Error(`发布服务调用失败（HTTP ${r.status}）`), {
      status: r.status === 401 || r.status === 403 ? 400 : 502,
      cfStatus: r.status,
    });
  }
  return json.result as T;
}

/** 应用工具的实现（项目里的 tools.js）在构建产物里的位置 */
export const TOOLS_PATH = "/.kumi/tools.js";

/** 把一组静态文件（路径以 / 开头）发布成 dispatch namespace 里的一个 Worker；带 /.kumi/tools.js 时一并上传工具后端。 */
export async function publishStaticSite(
  cfg: PublishConfig,
  scriptName: string,
  files: Record<string, Uint8Array>,
  o: { spa?: boolean; signal?: AbortSignal },
): Promise<{ url: string; scriptName: string; fileCount: number }> {
  // /.kumi/ 下是给 Kumi 用的文件（应用的 tools.js），不作为静态资源对外暴露
  const toolsSource = files[TOOLS_PATH] ? Buffer.from(files[TOOLS_PATH]).toString("utf8") : undefined;
  const paths = Object.keys(files).filter((p) => !p.startsWith("/.kumi/"));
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
        if (!f) throw new Error(`发布服务要求上传未知的文件 ${hash}`);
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
    tags: ["kumi"],
  };
  // 带工具的应用：Kumi 的包装器做 worker.js，应用的 tools.js 作为第二个模块（spec 2026-10-06 §8.2）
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
    "export default { async fetch() { return new Response('应用已停用', { status: 410, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } }); } };\n";
  const metadata = { main_module: "worker.js", compatibility_date: COMPATIBILITY_DATE, tags: ["kumi", "unpublished"] };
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
  const first = (await resource(ctx, assetId, "artifact")) as Resource<AppAssetData>;
  if (first.data.format !== "app") fail(400, "这不是已发布的应用");
  // 与发布同一把锁：并发的「编辑者发布新版本」不会在下线之后又把线上改回来，库与线上不会不一致（终审 I2）
  await withPublishLock(appLockKey(ctx.workspaceId, first), undefined, () => unpublishAppLocked(ctx, assetId));
}

async function unpublishAppLocked(ctx: Context, assetId: string): Promise<void> {
  const a = (await resource(ctx, assetId, "artifact")) as Resource<AppAssetData>;
  if (!a.data.scriptName.startsWith(scriptPrefixOf(ctx.workspaceId))) fail(400, "这个应用不属于当前工作空间，不能停用");
  // 下线不看工作空间开关：关掉发布后已发布的应用仍要能下线
  const cfg = platformPublishConfig();
  if (!cfg) fail(400, "平台已关闭应用发布，无法停用，请联系平台管理员");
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

/** 发布历史的一条：回滚时用这一版的构建产物、manifest（权限与工具要与 tools.js 对得上）、SPA 设置与源码快照重新发布 */
/** changes：这一版改了什么（Agent 发布时写，一两句话）——新会话接着迭代时据此了解来龙去脉 */
export type AppVersionEntry = { version: number; bundleSha: string; sourceSha?: string; manifest?: AppManifest; spa?: boolean; publishedAt: number; publishedBy: string; sessionId: string; note?: string; changes?: string };
export const HISTORY_MAX = 50;

/** 某一版生效的 manifest：历史里只在 manifest 变了的那一版存，往前找最近的一条（终审 I4：不让每条历史都带一份完整 manifest） */
export function manifestAt(history: AppVersionEntry[], index: number): AppManifest | undefined {
  for (let i = index; i >= 0; i--) if (history[i].manifest) return history[i].manifest;
  return undefined;
}

/** 追加一版并截到 HISTORY_MAX：manifest 与上一版相同就不重复存；截掉之后，留下的第一条补上它生效的 manifest */
export function appendHistory(history: AppVersionEntry[], entry: AppVersionEntry): AppVersionEntry[] {
  const prev = history.length ? manifestAt(history, history.length - 1) : undefined;
  const e: AppVersionEntry = { ...entry };
  if (prev && e.manifest && JSON.stringify(prev) === JSON.stringify(e.manifest)) delete e.manifest;
  const all: AppVersionEntry[] = [...history, e];
  const cut = Math.max(0, all.length - HISTORY_MAX);
  if (!cut) return all;
  const kept = all.slice(cut);
  if (!kept[0].manifest) {
    const m = manifestAt(all, cut);
    if (m) kept[0] = { ...kept[0], manifest: m };
  }
  return kept;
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
  visibility: "private" | "workspace" | "folder";
  version: number;
  /** manifest.icon 内联成的 data URL（主应用 CSP 的 img-src 只允许 'self' 与 data:）；在应用设置里换过图标时是换的那个 */
  iconData?: string;
  /**
   * 应用设置里换的图标（server/engine/apps/settings.ts）：内置图标 / 表情记下选了什么（设置页据此回显），上传图片只记 kind。
   * 有它时之后发布新版本、回滚都保留这个图标，不再用构建产物里的 manifest.icon；在设置里「用应用自带的图标」时清掉。
   */
  customIcon?: { kind: "glyph"; glyph: string; color: string } | { kind: "emoji"; emoji: string; color: string } | { kind: "image" };
  /** 在应用设置里改过一句话介绍：之后发布新版本保留它（项目 kumi-app.json 里的 description 不再覆盖） */
  descriptionCustom?: boolean;
  /** 同名判断用的规范化应用名（作者 + nameKey 决定「是不是同一个应用」）；也是访问地址里的「地址标识」（K-14） */
  nameKey?: string;
  /** 改地址之前用过的标识（K-14）：按旧标识再次发布仍更新这个应用（同一会话里的 Agent 还记着旧名字） */
  formerNameKeys?: string[];
  /** 这一版的构建产物（zip，存在资产文件库）：商店上架快照从它重新发布（spec 2026-10-06 §7） */
  bundleSha: string;
  /** 这一版的项目源码（zip）：在新会话里恢复到沙箱接着改（docs/superpowers/specs/2026-10-07-app-creation-design.md §2）。
   * 从资产发布、或源码过大时没有 */
  sourceSha?: string;
  /** 发布历史（新的在后，最多 HISTORY_MAX 条）：版本号、构建产物、源码、谁在哪个会话发布的；回滚按它重新发布 */
  history?: AppVersionEntry[];
  description: string;
  agentId: string;
  sessionId: string;
};

const ICON_MIME: Record<string, string> = { svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
const ICON_MAX = 64 * 1024;
/** manifest.icon 对应的发布文件 → data URL；没有、太大（> 64 KB）、格式不认识或是模板的占位图标时 undefined。 */
export function iconDataOf(m: AppManifest, files: Record<string, Uint8Array>): string | undefined {
  if (!m.icon) return undefined;
  const bytes = files[`/${m.icon.replace(/^\.?\//, "")}`];
  const mime = ICON_MIME[m.icon.split(".").pop()?.toLowerCase() ?? ""];
  if (!bytes || !mime || bytes.byteLength > ICON_MAX) return undefined;
  // 模板自带的中性占位图标：不当成应用图标，界面画首字 + 底色（shared/app-icon.ts）
  if (mime === "image/svg+xml" && isPlaceholderIcon(bytes)) return undefined;
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

/**
 * 发布并记成一条 app 资产（同一个脚本名再次发布更新同一条，留版本）。
 * 脚本名按「空间 + 作者 + 应用名」生成（publishScriptName），同名再次发布更新同一个应用。
 * 新发布的应用私有（作者可见），更新时保留分享状态，版本 +1。
 */
/**
 * 发布的附加信息。appId：更新指定的应用（需要对它有编辑权限，作者不变）——团队成员接着迭代同一个应用；
 * 不给时按「作者 + 规范化名字」找已有应用。source：项目源码（存成快照，下次恢复到沙箱接着改）；
 * sourceSha：直接沿用已存的源码快照（回滚）。note：写进发布历史（例如回滚到哪一版）。
 */
export type PublishMeta = {
  /** 显示名（K-14，可以是中文 / 日文）：资产名、侧边栏、卡片、商店都用它；不给时新应用用地址标识，已有应用沿用原显示名 */
  title?: string;
  description?: string;
  agentId?: string;
  sessionId?: string;
  sourceAssetId?: string;
  spa?: boolean;
  manifest?: AppManifest;
  signal?: AbortSignal;
  appId?: string;
  source?: Record<string, Uint8Array>;
  sourceSha?: string;
  note?: string;
  changes?: string;
  /** 回滚：页面上看到的当前版本；锁里发现应用已经是别的版本（重复提交、别人刚发布）就不发，409 */
  expectVersion?: number;
};

export async function publishFilesAsApp(
  ctx: Context,
  cfg: PublishConfig,
  name: string,
  files: Record<string, Uint8Array>,
  meta: PublishMeta,
): Promise<Resource<AppAssetData>> {
  // 工具界面（manifest v2，交互卡片 §5.8）：ui.entry 必须是构建产物里的页面
  for (const tool of meta.manifest?.tools ?? []) {
    if (!tool.ui) continue;
    const path = tool.ui.entry.split(/[?#]/)[0];
    const key = path.endsWith("/") ? `${path}index.html` : path;
    if (!files[key] && !files[`${key}/index.html`])
      fail(400, "工具「{tool}」的界面 {entry} 不在构建产物里：先构建，确认多页面构建配置把它打进了产物目录", { tool: tool.name, entry: tool.ui.entry });
  }
  // 同一个应用的并发发布（双击、Agent 重试、按名字与按 appId 同时发、回滚、下线）排队执行：锁键只由「应用」决定——
  // 作者 + 规范化名字（按 appId 发布时先查出目标应用的作者与名字），两种发布方式落到同一把锁上（终审 I1）。
  let lockKey = publishLockKey(ctx.workspaceId, ctx.userId, name);
  if (meta.appId) {
    const target = (await resource(ctx, meta.appId, "artifact")) as Resource<AppAssetData>;
    if (target.data.format !== "app") fail(400, "appId 不是应用");
    lockKey = appLockKey(ctx.workspaceId, target);
  }
  return withPublishLock(lockKey, meta.signal, () => publishFilesAsAppLocked(ctx, cfg, name, files, meta));
}

/** 应用的发布锁键（与按名字发布的键一致） */
const appLockKey = (workspaceId: string, app: Resource<AppAssetData>) => publishLockKey(workspaceId, app.data.ownerId, app.data.nameKey ?? nameKeyOf(app.name));

/** 锁的有效期、等多久、等不到时抛什么（缺省：应用发布的 10 分钟 / PUBLISH_LOCK_WAIT_MS / 409「这个应用正在发布中」） */
export type PublishLockOptions = { ttlMs?: number; waitMs?: number; busy?: () => never };

/**
 * 进程内先排队（不用轮询数据库），再拿跨实例的数据库锁（多实例部署下另一个实例也可能在处理同一个应用）。
 * 客户域名的路径表同步（server/domains/routes.ts）也用它按域名串行写 KV，锁键加前缀 domain-routes: 与应用的哈希键分开。
 */
export async function withPublishLock<T>(lockKey: string, signal: AbortSignal | undefined, fn: () => Promise<T>, opts: PublishLockOptions = {}): Promise<T> {
  const prev = publishLocks.get(lockKey) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    const release = await acquirePublishLock(lockKey, signal, opts);
    try {
      return await fn();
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
async function acquirePublishLock(lockKey: string, signal?: AbortSignal, opts: PublishLockOptions = {}): Promise<() => Promise<void>> {
  const holder = `${INSTANCE_ID}:${randomBytes(6).toString("hex")}`;
  const waitMs = opts.waitMs ?? (Number(process.env.PUBLISH_LOCK_WAIT_MS) > 0 ? Number(process.env.PUBLISH_LOCK_WAIT_MS) : 2 * 60_000);
  const ttlMs = opts.ttlMs ?? PUBLISH_LOCK_TTL_MS;
  const deadline = Date.now() + waitMs;
  for (;;) {
    signal?.throwIfAborted();
    const t = Date.now();
    await repo(PublishLocks).delete({ lockKey, expiresAt: LessThan(t) });
    try {
      await repo(PublishLocks).insert({ lockKey, holder, expiresAt: t + ttlMs });
      return async () => {
        await repo(PublishLocks)
          .delete({ lockKey, holder })
          .then(() => undefined)
          .catch((e) => console.warn(`[publish] 释放发布锁失败（${Math.ceil(ttlMs / 60_000)} 分钟后自动过期）：` + (e instanceof Error ? e.message : String(e))));
      };
    } catch (e) {
      // 撞主键 = 别人持有；其它错误（库不可用等）原样抛出
      if (!isUniqueViolation(e) && !(await repo(PublishLocks).findOne({ where: { lockKey } }))) throw e;
    }
    if (Date.now() >= deadline) {
      opts.busy?.();
      fail(409, "这个应用正在发布中（可能在另一个窗口），请稍后重试");
    }
    await sleep(150 + Math.floor(Math.random() * 150), signal);
  }
}
/** 同名判断用的规范化名字：大小写与首尾空白不敏感 */
const nameKeyOf = (name: string) => String(name).trim().toLowerCase();

/**
 * 一次发布会落到哪里（确认卡的预览与真正发布用同一个判定）：
 * - 传了 appId：更新这个应用，要有编辑权限（别人的应用也可以，作者不变）；
 * - 按地址标识：自己用过这个标识（含改地址前的旧标识）的应用 → 更新它；没有 → 新建；
 *   标识被工作空间里别人的应用用着 → 拒绝（不悄悄另建一个同标识的应用，也不覆盖别人的应用）：
 *   能编辑那个应用时告诉 Agent 传 appId，看不到那个应用时不透露它的名字。
 * 显示名：给了 title 用 title；已有应用沿用原显示名；新应用用 manifest 里的 name，再没有才用地址标识。
 */
export type PublishPlan = {
  mode: "create" | "update";
  existing?: Resource<AppAssetData>;
  /** 地址标识（规范化后） */
  address: string;
  scriptName: string;
  /** 发布后的显示名 */
  title: string;
};
export async function planAppPublish(ctx: Context, name: string, o: { appId?: string; title?: string; manifestName?: string }): Promise<PublishPlan> {
  let existing: Resource<AppAssetData> | undefined;
  if (o.appId) {
    // 按应用发布新版本：要能编辑这个应用；作者、脚本名、名字都沿用原应用
    const target = (await resource(ctx, o.appId, "artifact")) as Resource<AppAssetData>;
    if (target.data.format !== "app") fail(400, "appId 不是应用");
    if (target.permission !== "edit" && target.permission !== "manage") fail(403, "你对这个应用只有查看权限，不能发布新版本");
    // 下线只有作者能做，重新上线也只能是作者（终审 I2）
    if (target.data.unpublishedAt && target.data.ownerId !== ctx.userId) fail(409, "应用已被作者停用，只有作者能重新发布");
    existing = target;
  }
  const key = existing?.data.nameKey ?? nameKeyOf(name);
  const fresh = publishScriptName(ctx.workspaceId, ctx.userId, name);
  if (!existing) {
    // 按「作者 + 规范化的应用名」找已有应用（不依赖脚本名格式：命名规则变了也会更新原应用、沿用原脚本名）
    const apps = await workspaceAppAssets(ctx);
    const usesKey = (a: Resource<AppAssetData>) => a.data.nameKey === key || !!a.data.formerNameKeys?.includes(key);
    existing = apps.find((a) => a.data.ownerId === ctx.userId && (usesKey(a) || a.data.scriptName === fresh));
    // 脚本名撞上别人的应用（作者哈希碰撞等）：上传之前就拒绝，不覆盖别人的线上内容
    if (apps.some((a) => a.data.scriptName === (existing?.data.scriptName ?? fresh) && a.data.ownerId !== ctx.userId)) fail(409, "应用「{name}」与这个工作空间里其他成员的应用冲突，请换个名字", { name });
    const taken = existing ? undefined : apps.find((a) => a.data.ownerId !== ctx.userId && usesKey(a));
    if (taken) {
      if (!taken.visible) fail(409, "地址标识「{address}」已经被工作空间里其他成员的应用用了：这次不会发布。新应用请换一个地址标识（name）", { address: key });
      const owner = await repo(Users).findOne({ where: { id: taken.data.ownerId }, select: { id: true, name: true, email: true } });
      const params = { address: key, app: taken.name, owner: owner?.name || owner?.email || "?", id: taken.id };
      if (taken.permission === "edit" || taken.permission === "manage")
        fail(409, "地址标识「{address}」已经被{owner}的应用「{app}」用了：这次不会发布，也不会覆盖它。要更新那个应用，传 appId: \"{id}\" 再发布；要做新应用，换一个地址标识（name）", params);
      fail(409, "地址标识「{address}」已经被{owner}的应用「{app}」用了，你不能编辑那个应用：这次不会发布。新应用请换一个地址标识（name）", params);
    }
  }
  // 新应用：先按套餐查应用数（计费 B4），到了上限在上传之前就 402，确认卡预览也会提前看到
  if (!existing) await requireAppSlot(ctx);
  const scriptName = existing?.data.scriptName ?? fresh;
  // 显示名与地址标识分开（K-14）：给了 title 用 title；没给时已有应用保留原显示名（用户可能改过），新应用用 manifest 里的名字，再没有用标识
  const title = (o.title?.trim() || (existing ? existing.name : o.manifestName?.trim() || name.trim())).slice(0, 120) || scriptName;
  return { mode: existing ? "update" : "create", ...(existing ? { existing } : {}), address: key, scriptName, title };
}

async function publishFilesAsAppLocked(
  ctx: Context,
  cfg: PublishConfig,
  name: string,
  files: Record<string, Uint8Array>,
  meta: PublishMeta,
): Promise<Resource<AppAssetData>> {
  // 新建还是更新哪个应用、能不能发：与确认卡上的预览同一个判定（planAppPublish），在锁里再算一次
  const plan = await planAppPublish(ctx, name, { appId: meta.appId, title: meta.title, manifestName: meta.manifest?.name });
  const existing = plan.existing;
  if (meta.expectVersion !== undefined && existing && existing.data.version !== meta.expectVersion)
    fail(409, "应用已经是 v{version} 了（可能刚有人发布或回滚过），请刷新后再操作", { version: existing.data.version });
  const key = plan.address;
  const scriptName = plan.scriptName;
  // 沿用旧 manifest（资产库「发布为应用」）且它声明了工具时，从旧构建产物带上 tools.js，不让 manifest 与实现脱节（审查 I3）
  if (!meta.manifest && existing?.data.manifest.tools.length && !files[TOOLS_PATH]) {
    const old = await readAppBundle(ctx, existing.id).catch(() => ({}) as Record<string, Uint8Array>);
    if (old[TOOLS_PATH]) files = { ...files, [TOOLS_PATH]: old[TOOLS_PATH] };
  }
  const title = plan.title;
  // 没给 manifest（资产库「发布为应用」）时沿用已有的，不把 publish_app 发布的权限与插槽清空。
  // manifest.name 跟显示名走：用户起的名字就是应用里各处看到的名字（会话名、「由应用「…」保存」），不留项目里的技术名
  const base = meta.manifest ?? existing?.data.manifest ?? defaultManifest(title, meta.description);
  // 在应用设置里改过的一句话介绍：新版本保留它（项目里 kumi-app.json 的 description 不覆盖）
  const keptDescription = existing?.data.descriptionCustom ? existing.data.description : undefined;
  const manifest: AppManifest = { ...base, name: title.slice(0, 60), ...(keptDescription !== undefined ? { description: keptDescription } : {}) };
  // 数据表结构的变更（docs/superpowers/specs/2026-10-09-app-tables-design.md §5）：会让已有数据不合法的变更不发布（上传之前就拒绝）
  if (existing && manifest.tables?.length) await checkTablesForPublish(`res:${existing.id}`, manifest.tables, { workspaceId: ctx.workspaceId, userId: ctx.userId });
  // 在应用设置里换过图标：新版本、回滚都保留它
  const customIcon = existing?.data.customIcon && existing.data.iconData ? { customIcon: existing.data.customIcon, iconData: existing.data.iconData } : undefined;
  const iconData = customIcon ? customIcon.iconData : iconDataOf(manifest, files);
  // 顺序：先存构建产物（本地，失败就不动线上）→ 上传 Cloudflare → 最后写库
  const bundleSha = await storeAssetBytes(ctx, zipSync(Object.fromEntries(Object.entries(files).map(([p, b]) => [p.replace(/^\//, ""), b])), { level: 6 }));
  // 源码快照：存不下（过大）时照常发布，只是这一版不能在新会话里恢复
  let sourceSha = meta.sourceSha;
  if (!sourceSha && meta.source && Object.keys(meta.source).length) {
    sourceSha = await storeAssetBytes(ctx, zipSync(Object.fromEntries(Object.entries(meta.source).map(([p, b]) => [p.replace(/^\//, ""), b])), { level: 6 })).catch((e) => {
      console.warn("[publish] 源码快照没有保存：" + (e instanceof Error ? e.message : String(e)));
      return undefined;
    });
  }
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
    ...(existing?.data.formerNameKeys?.length ? { formerNameKeys: existing.data.formerNameKeys } : {}),
    ...(iconData ? { iconData } : {}),
    ...(customIcon ? { customIcon: customIcon.customIcon } : {}),
    ...(keptDescription !== undefined ? { descriptionCustom: true } : {}),
    bundleSha,
    ...(sourceSha ? { sourceSha } : {}),
    ownerId: existing?.data.ownerId ?? ctx.userId,
    visibility: existing?.data.visibility ?? "private",
    version: (existing?.data.version ?? 0) + 1,
    // 迭代时没给说明就沿用原来的，不把应用简介清空；在设置里改过的介绍优先
    description: (keptDescription ?? meta.description ?? existing?.data.description ?? "").slice(0, 500),
    agentId: meta.agentId ?? "",
    sessionId: meta.sessionId ?? "",
  };
  data.history = appendHistory(existing?.data.history ?? [], {
    version: data.version,
    bundleSha,
    ...(sourceSha ? { sourceSha } : {}),
    manifest,
    spa: meta.spa ?? true,
    publishedAt: data.publishedAt,
    publishedBy: ctx.userId,
    sessionId: meta.sessionId ?? "",
    ...(meta.note ? { note: meta.note } : {}),
    ...(meta.changes?.trim() ? { changes: meta.changes.trim().slice(0, 1000) } : {}),
  });
  try {
    if (!existing) return (await addResource(ctx, "artifact", title, data)) as Resource<AppAssetData>;
    // 更新：作者本人走常规更新；有编辑权限的成员（按 appId 发布）直接写资产——作者、脚本名不变，分享设置不动
    if (existing.data.ownerId === ctx.userId) return (await updateResource(ctx, existing.id, title, data)) as Resource<AppAssetData>;
    const updated = toResource(await updateAsset(ctx, existing.id, { name: title, data, kind: "app" })) as Resource<AppAssetData>;
    // 别人的应用发了新版本（会以每个安装者已授予的权限运行）：单独记审计，作者能查到是谁、哪一版
    await audit(ctx, "app.publish", existing.id, { version: data.version, owner: existing.data.ownerId });
    return updated;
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

/** 地址标识：小写英文字母、数字和 -，以字母或数字开头，2–40 个字符（会出现在访问地址里） */
export const APP_ADDRESS_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

/**
 * 修改应用的地址标识（K-14）：当前版本的构建产物发布到新地址，记录改成新的脚本名、地址与标识，再删掉旧地址上的脚本
 * （旧地址失效）。显示名、版本、分享、安装都不变；旧标识记进 formerNameKeys，之后按旧标识发布仍更新这个应用。
 * 要对应用有编辑权限；与发布同一把锁（不和正在进行的发布交错）。
 */
export async function changeAppAddress(ctx: Context, assetId: string, address: string): Promise<Resource<AppAssetData>> {
  const cfg = await requirePublishSettings(ctx);
  const a = (await resource(ctx, assetId, "artifact")) as Resource<AppAssetData>;
  if (a.data.format !== "app") fail(400, "这不是应用");
  if (a.permission !== "edit" && a.permission !== "manage") fail(403, "你对这个应用只有查看权限，不能修改地址");
  const slug = address.trim().toLowerCase();
  if (!APP_ADDRESS_RE.test(slug)) fail(400, "地址标识只能用小写英文字母、数字和 -，2–40 个字符");
  return withPublishLock(appLockKey(ctx.workspaceId, a), undefined, async () => {
    const cur = (await resource(ctx, assetId, "artifact")) as Resource<AppAssetData>;
    if (cur.data.unpublishedAt) fail(400, "应用已停用，不能修改地址");
    const oldKey = cur.data.nameKey ?? nameKeyOf(cur.name);
    if (oldKey === slug) fail(400, "新地址和现在的一样");
    const scriptName = publishScriptName(ctx.workspaceId, cur.data.ownerId, slug);
    const apps = await workspaceAppAssets(ctx);
    const taken = apps.some(
      (x) => x.id !== cur.id && (x.data.scriptName === scriptName || (x.data.ownerId === cur.data.ownerId && (x.data.nameKey === slug || x.data.formerNameKeys?.includes(slug)))),
    );
    if (taken) fail(409, "地址「{address}」已经被另一个应用用了，请换一个", { address: slug });
    const files = await readAppBundle(ctx, cur.id);
    const latest = cur.data.history?.at(-1);
    const r = await publishStaticSite(cfg, scriptName, files, { spa: latest?.spa ?? true });
    const data: AppAssetData = {
      ...cur.data,
      scriptName,
      url: r.url,
      nameKey: slug,
      formerNameKeys: [...new Set([...(cur.data.formerNameKeys ?? []), oldKey])].filter((k) => k !== slug).slice(-20),
    };
    let updated: Resource<AppAssetData>;
    try {
      // 不走 updateResource：它的应用不变量禁止改脚本名（防止借下线覆盖别的空间的线上应用）；这里的新脚本名由本空间前缀
      // + 作者 + 新标识生成，权限上面已经查过
      updated = toResource(await updateAsset(ctx, cur.id, { name: cur.name, data, kind: "app" })) as Resource<AppAssetData>;
    } catch (e) {
      // 记录没改成：新地址上的脚本撤掉，旧地址照常可用
      await deletePublishedScript(cfg, scriptName).catch(() => undefined);
      throw e;
    }
    await deletePublishedScript(cfg, cur.data.scriptName).catch((err) =>
      console.warn(`[publish] 改地址后删除旧脚本 ${cur.data.scriptName} 失败：` + (err instanceof Error ? err.message : String(err))),
    );
    await audit(ctx, "app.address", cur.id, { from: oldKey, to: slug });
    return updated;
  });
}

/** 应用某一版的构建产物（发布时存的 zip）还原成 { "/路径": 内容 }；sha 缺省为当前版本。 */
export async function readAppBundle(ctx: Context, assetId: string, sha?: string): Promise<Record<string, Uint8Array>> {
  const a = (await resource(ctx, assetId, "artifact", { includeHidden: true })) as Resource<AppAssetData>;
  if (a.data.format !== "app") fail(400, "这不是应用");
  const zip = await readStoredBytes(ctx, sha ?? a.data.bundleSha, msg("找不到应用的构建产物"));
  return safeUnzipFiles(zip);
}

/**
 * 回滚（spec 2026-10-07-app-creation-design.md §2.4）：把历史里某一版的构建产物、manifest 与源码快照重新发布成新版本，
 * 历史记 note = rollback:vN。要对应用有编辑权限；工作空间关了发布时不能回滚。
 */
export async function rollbackApp(ctx: Context, assetId: string, version: number, signal?: AbortSignal, expectVersion?: number): Promise<Resource<AppAssetData>> {
  const cfg = await requirePublishSettings(ctx);
  const a = (await resource(ctx, assetId, "artifact")) as Resource<AppAssetData>;
  if (a.data.format !== "app") fail(400, "这不是应用");
  if (a.permission !== "edit" && a.permission !== "manage") fail(403, "你对这个应用只有查看权限，不能发布新版本");
  if (a.data.unpublishedAt) fail(400, "应用已停用，不能回到旧版本");
  const history = a.data.history ?? [];
  const index = history.findIndex((h) => h.version === version);
  const entry = index >= 0 ? history[index] : undefined;
  if (!entry) fail(404, "找不到版本 v{version}（只保留最近 {max} 个版本）", { version, max: HISTORY_MAX });
  if (version === a.data.version) fail(400, "已经是这个版本");
  const files = await readAppBundle(ctx, a.id, entry!.bundleSha);
  return publishFilesAsApp(ctx, cfg, a.name, files, {
    appId: a.id,
    manifest: manifestAt(history, index) ?? a.data.manifest,
    spa: entry!.spa ?? true,
    sourceSha: entry!.sourceSha,
    note: `rollback:v${version}`,
    description: a.data.description,
    agentId: a.data.agentId,
    sessionId: a.data.sessionId,
    signal,
    ...(expectVersion !== undefined ? { expectVersion } : {}),
  });
}

/** 应用的发布锁（与发布、回滚、下线、改地址同一把）：应用设置的保存、重新启用在锁里做，不和正在进行的发布交错、互相覆盖 */
export async function withAppLock<T>(ctx: Context, assetId: string, fn: () => Promise<T>): Promise<T> {
  const a = (await resource(ctx, assetId, "artifact", { includeHidden: true })) as Resource<AppAssetData>;
  if (a.data.format !== "app") fail(400, "这不是应用");
  return withPublishLock(appLockKey(ctx.workspaceId, a), undefined, fn);
}

/**
 * 重新启用（应用设置「停用与删除」）：停用 = 下线（脚本换成墓碑，unpublishedAt）；重新启用把当前版本的构建产物原样发布回同一个地址，
 * 清掉 unpublishedAt。不产生新版本，安装、授权、数据、分享都不变。要是作者（与下线同一规则）；工作空间关了发布时不能启用。
 */
export async function enableApp(ctx: Context, assetId: string): Promise<Resource<AppAssetData>> {
  const cfg = await requirePublishSettings(ctx);
  return withAppLock(ctx, assetId, async () => {
    const a = (await resource(ctx, assetId, "artifact")) as Resource<AppAssetData>;
    if (a.data.format !== "app") fail(400, "这不是应用");
    if (a.data.ownerId !== ctx.userId) fail(403, "只有应用作者可以停用或重新启用");
    if (!a.data.unpublishedAt) return a;
    if (!a.data.scriptName.startsWith(scriptPrefixOf(ctx.workspaceId))) fail(400, "这个应用不属于当前工作空间");
    const files = await readAppBundle(ctx, a.id);
    await publishStaticSite(cfg, a.data.scriptName, files, { spa: a.data.history?.at(-1)?.spa ?? true });
    const { unpublishedAt: _gone, ...rest } = a.data;
    return (await updateResource(ctx, a.id, a.name, rest)) as Resource<AppAssetData>;
  });
}

/** 发布配置；没开通 / 没开启时 400 并说明原因 */
export async function requirePublishSettings(ctx: Context): Promise<PublishConfig> {
  const cfg = await publishSettingsFor(ctx);
  if (!cfg) {
    if (platformPublishConfig()) fail(400, "应用发布还没开启：在「工作空间设置 → 应用发布」里打开");
    fail(400, "还没有开通应用发布，请联系平台管理员");
  }
  return cfg!;
}

/** 资产库里的「发布」：HTML 资产直接发布；项目 zip 取其中可直接发布的静态目录。 */
export async function publishAsset(ctx: Context, assetId: string, o: { name?: string }): Promise<Resource<AppAssetData>> {
  const cfg = await requirePublishSettings(ctx);
  const a = (await resource(ctx, assetId, "artifact")) as Resource<ArtifactConfig>;
  const name = o.name?.trim() || a.name.replace(/\.zip$/i, "");
  let files: Record<string, Uint8Array>;
  // 源码快照：HTML 页面就是它自己；项目包是包里除构建目录以外的全部文件——之后能在会话里恢复接着改
  let source: Record<string, Uint8Array> | undefined;
  if (a.data.format === "html") source = files = { "/index.html": Buffer.from(a.data.content, "utf8") };
  else if (a.data.format === "file" && a.data.mimeType === "application/zip") {
    const zipBytes = new Uint8Array((await readAssetFile(ctx, assetId)).bytes);
    let unzipped: Record<string, Uint8Array>;
    try {
      unzipped = safeUnzip(zipBytes);
    } catch (e) {
      if (e instanceof ZipLimitError) fail(400, "这个压缩包太大或格式异常，没法发布");
      throw e;
    }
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
    const built = ["dist/", "build/", "out/"].find((p) => rel[`${p}index.html`]);
    source = {};
    for (const [p, b] of Object.entries(rel)) {
      if ((built && p.startsWith(built)) || p.split("/").some((seg) => PROJECT_SKIP_DIRS.has(seg) || seg.startsWith("."))) continue;
      source[`/${p}`] = b;
    }
    source = withoutSecrets(source);
  } else fail(400, "只有 HTML 资产和项目包（zip）可以发布");
  const app = await publishFilesAsApp(ctx, cfg, name, files!, { description: a.data.description, agentId: a.data.agentId, sessionId: a.data.sessionId, sourceAssetId: a.id, source });
  await autoInstallForCreator(ctx, refOf(app.id), {});
  return app;
}

/**
 * 沙箱里项目的 kumi-app.json：先找发布目录，再找上一级、上两级（Vite 的 dist 在项目根目录下）。没有返回 undefined；不合法抛 400。
 * 声明了工具时，同目录必须有 tools.js（应用工具后端，spec 2026-10-06 §8.2）。
 */
export async function readSandboxManifest(
  env: ExecutionEnv,
  dir: string,
  context: ChordContext,
): Promise<{ manifest: AppManifest; tools?: string; dir: string } | undefined> {
  let d = dir.replace(/\/+$/, "") || "/";
  for (let i = 0; i < 3; i++) {
    const r = await env.readTextFile(posix.join(d, "kumi-app.json"), context);
    if (r.ok) {
      let raw: unknown;
      try {
        raw = JSON.parse(r.value);
      } catch {
        fail(400, "kumi-app.json 不是合法的 JSON（{path}）", { path: posix.join(d, "kumi-app.json") });
      }
      const manifest = parseManifest(raw);
      if (!manifest.tools.length) return { manifest, dir: d };
      const t = await env.readTextFile(posix.join(d, "tools.js"), context);
      if (!t.ok) fail(400, "kumi-app.json 声明了工具，但 {path} 不存在：工具实现要写在 kumi-app.json 旁的 tools.js 里", { path: posix.join(d, "tools.js") });
      return { manifest, tools: t.value, dir: d };
    }
    const up = posix.dirname(d);
    if (up === d) break;
    d = up;
  }
  return undefined;
}
