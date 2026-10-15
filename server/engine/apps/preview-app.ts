// 发布前的应用预览里调 Kumi（docs/APPS.md「预览里的 SDK」）：与发布后同一套身份与权限。
//
// 发布后的应用在 Kumi 页面的 iframe 里，SDK 经 postMessage 交给 Kumi 页面（宿主），宿主以当前登录用户的身份调
// POST /api/apps/:ref/invoke。预览也走同一条路，只是还没有应用资产与安装记录，所以：
//   - preview_app 在沙箱里找到项目的 kumi-app.json 时，给这次预览签一个**预览凭据**（handle：发起人、工作空间、会话、
//     项目目录、插槽绑定；HMAC 签名，不含权限本身），放进工具结果的 details（给 Kumi 页面，不给模型）。
//   - Kumi 页面打开预览时用 handle 换**预览令牌**（POST /api/apps/preview/grant）：必须是登录用户本人（handle 的发起人）、
//     同一工作空间、会话仍可编辑；令牌短期有效（默认 15 分钟，宿主过期前自动再换）。
//   - 宿主把 kumi/invoke 转到 POST /api/apps/preview/invoke { token, capability, args }：令牌与登录态双重核对后，
//     按项目当前的 kumi-app.json 组出应用与「安装」——授权 = manifest 申请的全部权限（与作者发布后自动安装相同），
//     插槽 = 与 publish_app 同一规则算出的绑定——再走与发布后同一条能力管线（invokeLoaded）。
// 预览的应用标识是 preview:<哈希>（工作空间 + 会话 + 项目目录）：应用数据与数据表与已发布的应用分开，只归预览者本人。
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { posix } from "node:path";
import { BACKGROUND_CONTEXT } from "../agent-types.ts";
import { derivedKey, fail, ownSession, resources, sha, type Context } from "../../store";
import { isKumi } from "../kumi.ts";
import { readSandboxManifest } from "../cloudflare-publish";
import { keepaliveSessionSandbox, openSandboxFor } from "../sandbox";
import { restorePreviewSource, type RestoreResult } from "./preview-source";
import { waitForHttp } from "../preview";
import type { AppManifest } from "./manifest";
import type { AppInstallState, LoadedApp } from "./installs";

export type PreviewRef = `preview:${string}`;
export const isPreviewRef = (ref: string): ref is PreviewRef => ref.startsWith("preview:");

/**
 * 预览凭据里的内容：发起人、工作空间、会话、项目目录（kumi-app.json 所在；普通网页预览为空串）、插槽绑定、预览的端口（状态检查用）、
 * 源码快照（r = 项目根目录，z = 快照正文的 sha；preview_app 存的，回收后「重新打开预览」用它还原，server/engine/apps/preview-source.ts）
 */
type HandleBody = { u: string; w: string; s: string; d: string; b: Record<string, string>; p?: number; r?: string; z?: string };
type Signed = ({ k: "h" } & HandleBody) | ({ k: "t"; exp: number; j: string } & HandleBody);

const PREFIX = "kpv1";
const key = () => derivedKey("app-preview");
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");
const mac = (body: string) => createHmac("sha256", key()).update(`${PREFIX}.${body}`).digest();

function sign(p: Signed): string {
  const body = b64(JSON.stringify(p));
  return `${PREFIX}.${body}.${b64(mac(body))}`;
}

function verify(s: unknown): Signed | null {
  if (typeof s !== "string" || s.length > 8000) return null;
  const [prefix, body, sig] = s.split(".");
  if (prefix !== PREFIX || !body || !sig) return null;
  const want = mac(body);
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Signed;
  } catch {
    return null;
  }
}

/** 预览令牌的有效期（APP_PREVIEW_TOKEN_TTL_MS，默认 15 分钟，至少 10 秒） */
export const previewTokenTtlMs = () => Math.max(10_000, Number(process.env.APP_PREVIEW_TOKEN_TTL_MS) || 15 * 60_000);

export const previewRefOf = (workspaceId: string, sessionId: string, dir: string): PreviewRef => `preview:${sha(`${workspaceId}\0${sessionId}\0${dir}`).slice(0, 32)}`;

/** preview_app 用：给这次预览签凭据。Kumi 应用（找到 kumi-app.json）给 dir 与插槽，能换令牌；普通网页预览 dir 为空串，只用来查状态、保活 */
export function previewHandle(ctx: Context, o: { sessionId: string; dir: string; bindings: Record<string, string>; port?: number; snapshot?: { root: string; sha: string } }): string {
  // 这个会话刚起好一个预览：之前在旧执行器上记住的「已回收」作废（凭据内容相同时字符串也相同）
  forgetRecycled(ctx.workspaceId, o.sessionId);
  return sign({ k: "h", u: ctx.userId, w: ctx.workspaceId, s: o.sessionId, d: o.dir, b: o.bindings, ...(o.port ? { p: o.port } : {}), ...(o.snapshot ? { r: o.snapshot.root, z: o.snapshot.sha } : {}) });
}

// ---- 旧执行器（不支持续期）上记住的「已回收」：旧执行器收到任何探测都会先拉起容器，回收后每分钟心跳就会拉起一个空容器。
//      探测到回收后对这个预览记住结果，后续心跳直接回 recycled、不再碰执行器；这个会话再 preview_app 时作废。
//      这样一个回收的预览在旧执行器上最多拉起一个容器——就是之后「重新打开预览」要用的那个（同一个会话沙箱）。 ----
const recycledPreviews = new Map<string, Set<string>>();
const sessionKey = (w: string, s: string) => `${w}\0${s}`;
function forgetRecycled(w: string, s: string) {
  recycledPreviews.delete(sessionKey(w, s));
}
function rememberRecycled(w: string, s: string, handle: string) {
  if (recycledPreviews.size > 1000) recycledPreviews.clear();
  const k = sessionKey(w, s);
  const set = recycledPreviews.get(k) ?? new Set<string>();
  set.add(sha(handle));
  recycledPreviews.set(k, set);
}
const knownRecycled = (w: string, s: string, handle: string) => !!recycledPreviews.get(sessionKey(w, s))?.has(sha(handle));

export type PreviewStatus = { alive: true } | { alive: false; reason: "recycled" | "stopped" | "unavailable" };

/**
 * 预览打开期间的心跳（走查 s4c：首次握手成功，约 2 分钟后执行环境被回收，iframe 只剩浏览器错误页并露出供应商域名）：
 * 页面每分钟调一次。第一步是执行服务的续期（/env/keepalive，2026-10-15 稳定性 P1-2：只读一次文件续不住容器，
 * 回收后还会拉起空容器）：容器在跑 → 续上空闲回收时长；已回收 → recycled，不新建容器、不再往下探测。
 * 容器在跑时再看预览还在不在：项目目录没了 = recycled，端口没有服务 = stopped；执行服务打不开 = unavailable。
 * 执行服务是旧版（不支持续期）时退回旧的只读探测，探测到回收后记住（见 recycledPreviews）。
 * 页面据此换成 Kumi 自己的说明页，而不是让浏览器显示错误页。
 */
export async function previewStatus(ctx: Context, handle: unknown): Promise<PreviewStatus> {
  const p = verify(handle);
  if (!p || p.k !== "h") fail(400, "预览凭据无效");
  checkOwner(ctx, p!);
  await ownSession(ctx, p!.s, "edit");
  let kept;
  try {
    kept = await keepaliveSessionSandbox(ctx, p!.s);
  } catch (e) {
    if ((e as { status?: number }).status === 402) throw e;
    return { alive: false, reason: "unavailable" };
  }
  if (kept === "gone") return { alive: false, reason: "recycled" };
  const legacy = kept === "unsupported";
  if (legacy && knownRecycled(p!.w, p!.s, handle as string)) return { alive: false, reason: "recycled" };
  let env;
  try {
    env = await openSandboxFor(ctx, p!.s);
  } catch (e) {
    if ((e as { status?: number }).status === 402) throw e;
    return { alive: false, reason: "unavailable" };
  }
  if (p!.d) {
    const found = await readSandboxManifest(env, p!.d, BACKGROUND_CONTEXT).catch(() => undefined);
    if (!found || posix.normalize(found.dir) !== posix.normalize(p!.d)) {
      if (legacy) rememberRecycled(p!.w, p!.s, handle as string);
      return { alive: false, reason: "recycled" };
    }
  }
  if (p!.p && !(await waitForHttp(env, p!.p, 0, BACKGROUND_CONTEXT))) return { alive: false, reason: "stopped" };
  return { alive: true };
}

/**
 * 回收后「重新打开预览」的第一步（POST /apps/preview/restore）：把 preview_app 存的源码快照还原到原目录，Kumi 只需重启服务，
 * 不用凭记忆重写。项目还在（没被回收）就不动；没有快照 / 快照已过保留期如实返回。会打开会话沙箱（用户点了按钮，要恢复的就是它）。
 */
export async function restorePreview(ctx: Context, handle: unknown): Promise<RestoreResult> {
  const p = verify(handle);
  if (!p || p.k !== "h") fail(400, "预览凭据无效");
  checkOwner(ctx, p!);
  await ownSession(ctx, p!.s, "edit");
  if (!p!.r) return { restored: false, reason: "no_snapshot" };
  let env;
  try {
    env = await openSandboxFor(ctx, p!.s);
  } catch (e) {
    if ((e as { status?: number }).status === 402) throw e;
    fail(409, "执行环境暂时连不上，请稍后重试");
  }
  try {
    const r = await restorePreviewSource(ctx, env!, { root: p!.r, sha: p!.z }, BACKGROUND_CONTEXT);
    // 还原了：之前记住的「已回收」作废，心跳重新探测
    if (r.restored) forgetRecycled(p!.w, p!.s);
    return r;
  } catch (e) {
    if ((e as { status?: number }).status === 409) fail(409, "没能从快照还原源码，请稍后重试");
    throw e;
  }
}

/** 发起人、工作空间与登录态一致：别的工作空间、别人都不能用 */
function checkOwner(ctx: Context, p: HandleBody) {
  if (p.w !== ctx.workspaceId) fail(403, "这个预览不属于当前工作空间");
  if (p.u !== ctx.userId) fail(403, "这个预览只给发起预览的人用；要看效果请让对方发布应用");
}

// ---- 项目的 kumi-app.json：从会话沙箱里读，按 (预览, 目录) 缓存几秒（一次界面加载会连发多个调用） ----
const MANIFEST_CACHE_MS = 5_000;
const manifests = new Map<string, { at: number; manifest: AppManifest }>();
export function _resetPreviewCacheForTests() {
  manifests.clear();
}

async function readManifest(ctx: Context, p: HandleBody, fresh = false): Promise<AppManifest> {
  const k = `${p.w}\0${p.s}\0${p.d}`;
  const hit = manifests.get(k);
  if (!fresh && hit && Date.now() - hit.at < MANIFEST_CACHE_MS) return hit.manifest;
  let env;
  try {
    env = await openSandboxFor(ctx, p.s);
  } catch (e) {
    if ((e as { status?: number }).status === 402) throw e;
    fail(409, "预览所在的执行环境暂时不可用，请让 Kumi 重新启动预览");
  }
  const found = await readSandboxManifest(env!, p.d, BACKGROUND_CONTEXT);
  // 只认 handle 里记下的那个目录（readSandboxManifest 会往上找两级，换了位置说明项目不是这次预览的）
  if (!found || posix.normalize(found.dir) !== posix.normalize(p.d)) fail(409, "预览的项目里找不到 kumi-app.json（执行环境可能已被回收），请让 Kumi 重新启动预览");
  if (manifests.size > 500) manifests.clear();
  manifests.set(k, { at: Date.now(), manifest: found!.manifest });
  return found!.manifest;
}

/** 预览的应用与「安装」：授权 = manifest 申请的全部权限（作者发布后自动安装就是这样）；插槽绑定只留仍存在的 Agent，其余由 Kumi 回答（与发布后相同） */
async function previewApp(ctx: Context, p: HandleBody, manifest: AppManifest): Promise<{ app: LoadedApp; install: AppInstallState }> {
  const ref = previewRefOf(p.w, p.s, p.d);
  const agents = await resources(ctx, "agent");
  const usable = new Set(agents.map((a) => a.id));
  const kumiId = agents.find((a) => isKumi(a))?.id;
  const bindings = Object.fromEntries(
    Object.keys(manifest.agents)
      .map((slot) => [slot, p.b[slot] && usable.has(p.b[slot]) ? p.b[slot] : kumiId] as const)
      .filter((e): e is readonly [string, string] => !!e[1]),
  );
  const app: LoadedApp = {
    ref,
    source: "preview",
    name: `${manifest.name}（预览）`,
    description: manifest.description,
    manifest,
    url: "",
    scriptName: "",
    version: 0,
    ownerId: ctx.userId,
    visibility: "private",
    available: true,
  };
  const install: AppInstallState = {
    installed: true,
    pinned: false,
    position: 0,
    grantedScopes: [...manifest.permissions],
    pendingScopes: [],
    revokedScopes: [],
    agentBindings: bindings,
    unboundSlots: Object.keys(manifest.agents).filter((slot) => !bindings[slot]),
    toolAgents: [],
    toolsChanged: false,
  };
  return { app, install };
}

export type PreviewGrant = { token: string; expiresAt: number; ref: PreviewRef; name: string; appVersion: 0; scopes: string[] };

/** Kumi 页面打开预览时换令牌：登录用户本人、同一工作空间、会话仍可编辑；每次都重新读 kumi-app.json */
export async function grantPreview(ctx: Context, handle: unknown): Promise<PreviewGrant> {
  const p = verify(handle);
  if (!p || p.k !== "h") fail(400, "预览凭据无效");
  checkOwner(ctx, p!);
  await ownSession(ctx, p!.s, "edit");
  const manifest = await readManifest(ctx, p!, true);
  const expiresAt = Date.now() + previewTokenTtlMs();
  const { k: _k, ...body } = p as { k: "h" } & HandleBody;
  const token = sign({ k: "t", ...body, exp: expiresAt, j: randomBytes(9).toString("base64url") });
  return { token, expiresAt, ref: previewRefOf(p!.w, p!.s, p!.d), name: manifest.name, appVersion: 0, scopes: [...manifest.permissions] };
}

/** 能力调用：核对令牌（签名、有效期、本人、工作空间）后给出预览的应用与「安装」 */
export async function resolvePreview(ctx: Context, token: unknown): Promise<{ app: LoadedApp; install: AppInstallState }> {
  const p = verify(token);
  if (!p || p.k !== "t") fail(401, "预览令牌无效", undefined, { code: "preview_token_invalid" });
  if (p!.k === "t" && p!.exp <= Date.now()) fail(401, "预览令牌已过期", undefined, { code: "preview_token_expired" });
  checkOwner(ctx, p!);
  // 每次调用都复核会话仍可编辑（安全复审 O）：令牌有效期内会话被删、被收回编辑权、发起人被降成查看者，预览里的 SDK 立即失效
  await ownSession(ctx, p!.s, "edit");
  return previewApp(ctx, p!, await readManifest(ctx, p!));
}

/** 插槽绑定（预览与发布同一规则）：模型明确指定的优先，其余绑发布 / 预览它的 Agent（Kumi 发起时就是 Kumi，2026-10-14 起插槽默认 Kumi） */
export function slotBindings(slots: string[], given: Record<string, string> | undefined, agentId: string): Record<string, string> {
  return Object.fromEntries(slots.map((slot) => [slot, given?.[slot] || agentId] as const).filter(([, id]) => !!id));
}

/**
 * 在端口上监听的进程的工作目录（preview_app 没给 project 时用来找 kumi-app.json）：先用 lsof（本地执行器、装了 lsof 的环境），
 * 再用 Linux 的 /proc（平台执行环境）。找不到返回 undefined。
 */
export async function servedDir(env: import("../sandbox").SandboxEnv, port: number, context: import("../agent-types.ts").ChordContext): Promise<string | undefined> {
  const { captureExec } = await import("../sandbox-env");
  const py = [
    "import os,sys",
    `port=${port}`,
    "inodes=set()",
    "for f in ('/proc/net/tcp','/proc/net/tcp6'):",
    "    try:",
    "        for line in open(f).read().splitlines()[1:]:",
    "            p=line.split()",
    "            if int(p[1].split(':')[1],16)==port and p[3]=='0A': inodes.add(p[9])",
    "    except Exception: pass",
    "for pid in os.listdir('/proc') if inodes else []:",
    "    if not pid.isdigit(): continue",
    "    try:",
    "        for fd in os.listdir('/proc/%s/fd'%pid):",
    "            l=os.readlink('/proc/%s/fd/%s'%(pid,fd))",
    "            if l.startswith('socket:[') and l[8:-1] in inodes:",
    "                print(os.readlink('/proc/%s/cwd'%pid)); sys.exit(0)",
    "    except Exception: pass",
  ].join("\n");
  const cmd =
    `pid=$(lsof -nP -iTCP:${port} -sTCP:LISTEN -t 2>/dev/null | head -n 1); ` +
    `if [ -n "$pid" ]; then lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1; else python3 -c '${py.replaceAll("'", `'\\''`)}' 2>/dev/null; fi`;
  const r = await captureExec(env, cmd, { timeout: 15, maxBytes: 4000, maxLines: 5 }, context);
  if (!r.ok || r.value.exitCode !== 0) return undefined;
  const dir = r.value.output.trim().split("\n").pop()?.trim();
  return dir && dir.startsWith("/") ? dir : undefined;
}
