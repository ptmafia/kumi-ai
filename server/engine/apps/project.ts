// 应用的持续迭代（docs/superpowers/specs/2026-10-07-app-creation-design.md §2）：发布时取项目源码存快照，
// 在新会话里把应用（或团队模板）的源码恢复到沙箱接着改。
import { type ChordContext } from "../agent-types.ts";
import { posix } from "node:path";
import { safeUnzip } from "../safe-zip.ts";
import { fail, resource, type Context } from "../../store";
import { msg } from "../../../shared/i18n/index.ts";
import type { Resource } from "../../../shared/types.ts";
import { readSandboxDirFiles, readStoredBytes } from "../assets";
import { readAppBundle, TOOLS_PATH, type AppAssetData, type AppVersionEntry } from "../cloudflare-publish";
import { In } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Users } from "../../db/entities.ts";
import type { SandboxEnv } from "../sandbox";
import { workspaceAppAssets } from "./installs";

/** 沙箱里放项目的地方（app-creator 技能约定的目录） */
export const PROJECTS_ROOT = "/home/user/projects";
const BUILD_DIRS = new Set(["dist", "build", "out"]);

/**
 * 项目根目录：kumi-app.json 所在目录；没有 manifest 时，发布目录名是 dist / build / out 就取它的上级，否则就是发布目录本身。
 * 两个参数都是绝对路径。
 */
export function projectRootOf(publishDir: string, manifestDir?: string): string {
  const p = publishDir.replace(/\/+$/, "") || "/";
  if (manifestDir) return manifestDir.replace(/\/+$/, "") || "/";
  return BUILD_DIRS.has(posix.basename(p)) ? posix.dirname(p) : p;
}

/** 根目录范围太大（根、home、放所有项目的目录、沙箱工作目录或它们的上级）时不存源码：会把无关文件、别的项目都打进去 */
export function tooBroad(root: string, cwd: string): boolean {
  const c = cwd.replace(/\/+$/, "") || "/";
  return root === "/" || root === "/home" || root === "/home/user" || root === PROJECTS_ROOT || root === c || c.startsWith(`${root}/`);
}

/** 源码快照里可以保留的点文件（配置，不含凭据）；其余点文件（.env、.npmrc……）与密钥、证书文件一律不存 */
const SAFE_DOTFILES = new Set([".gitignore", ".gitattributes", ".editorconfig", ".prettierrc", ".prettierignore", ".nvmrc", ".node-version", ".browserslistrc", ".eslintrc", ".eslintrc.json", ".eslintrc.cjs", ".eslintignore"]);
const SECRET_FILE = /\.(pem|key|p12|pfx|crt|cer|jks|keystore)$/i;

/**
 * 去掉可能含凭据的文件（终审 I3）：源码快照能被看得到应用的人恢复、能存成全员可见的团队模板，不能带上 .env、令牌、私钥。
 * 键是以 "/" 开头的相对路径。
 */
export function withoutSecrets(files: Record<string, Uint8Array>): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const [p, b] of Object.entries(files)) {
    const segs = p.split("/").filter(Boolean);
    const name = segs[segs.length - 1] ?? "";
    if (segs.slice(0, -1).some((s) => s.startsWith("."))) continue;
    if (name.startsWith(".") && !SAFE_DOTFILES.has(name)) continue;
    if (SECRET_FILE.test(name)) continue;
    out[p] = b;
  }
  return out;
}

export type SourceCapture = { files?: Record<string, Uint8Array>; root: string; note?: string };

/**
 * 发布时取项目源码（跳过 node_modules、.git、隐藏目录与发布目录本身）。取不到（太大、目录不合适）时不影响发布，返回原因。
 * published：发布目录读出来的文件——项目根就是发布目录时直接复用，不再读一遍。
 */
export async function captureSource(
  env: SandboxEnv,
  publishDir: string,
  manifestDir: string | undefined,
  published: Record<string, Uint8Array>,
  context: ChordContext,
): Promise<SourceCapture> {
  const root = projectRootOf(publishDir, manifestDir);
  const dir = publishDir.replace(/\/+$/, "") || "/";
  if (tooBroad(root, env.cwd)) return { root, note: `项目根目录 ${root} 范围太大，源码没有保存：把项目放在 ${PROJECTS_ROOT}/<应用名>/ 下` };
  if (root === dir) return { root, files: withoutSecrets(published) };
  try {
    return { root, files: withoutSecrets(await readSandboxDirFiles(env, root, context, { skip: [dir] })) };
  } catch (e) {
    return { root, note: `源码没有保存：${e instanceof Error ? e.message : String(e)}` };
  }
}

/** into 目录名：英文、数字、点、下划线、连字符，不能是 . 或 .. */
export function projectDirName(raw: string): string {
  const slug = raw
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 64);
  return slug || "app";
}

/** 应用：资产 id、res:<id> 或应用名（看得到的应用里按名字找；重名时让调用方给 id） */
export async function resolveApp(ctx: Context, ref: string): Promise<Resource<AppAssetData>> {
  const raw = ref.trim().replace(/^res:/, "");
  if (/^artifact_[a-f0-9]{32}$/.test(raw)) {
    const a = (await resource(ctx, raw, "artifact")) as Resource<AppAssetData>;
    if (a.data.format !== "app") fail(400, "这不是应用");
    return a;
  }
  const key = raw.toLowerCase();
  const hits = (await workspaceAppAssets(ctx)).filter((a) => a.visible && (a.name.toLowerCase() === key || a.data.nameKey === key || a.data.manifest?.name?.toLowerCase() === key));
  if (!hits.length) fail(404, "找不到应用「{name}」：传 publish_app 返回的 id；不确定用户说的是哪个应用时先问用户，不要按名字猜", { name: ref });
  const mine = hits.filter((a) => a.data.ownerId === ctx.userId);
  if (hits.length > 1 && mine.length !== 1)
    fail(409, "有多个叫「{name}」的应用，请传应用 id：{ids}", { name: ref, ids: hits.map((a) => a.id).join(", ") });
  return mine.length === 1 ? mine[0] : hits[0];
}

/** zip 里的路径 → 安全的相对路径；不安全（绝对路径、..、空）返回 undefined */
function safeRel(p: string): string | undefined {
  const n = posix.normalize(p.replace(/\\/g, "/")).replace(/^\/+/, "");
  if (!n || n === "." || n.startsWith("..") || n.split("/").includes("..")) return undefined;
  return n;
}

/** 项目说明文件：用途、使用者、数据结构、关键决定、待办。Agent 每次发布前更新，随源码快照保存，是跨会话、跨成员的上下文 */
export const NOTES_FILE = "APP_NOTES.md";
const NOTES_MAX = 8000;

export type OpenedProject = {
  path: string;
  from: "source" | "bundle" | "template";
  files: number;
  app?: { id: string; name: string; version: number; canPublish: boolean };
  template?: { id: string; name: string };
  hasPackageJson: boolean;
  /** 接着改之前要读的上下文：项目说明（APP_NOTES.md）与最近几版改了什么（新的在前） */
  context: {
    notes?: string;
    notesMissing?: boolean;
    recentChanges: { version: number; changes?: string; note?: string; publishedBy: string; publishedAt: string }[];
  };
};

/**
 * 把应用（或团队模板）的源码恢复到沙箱 /home/user/projects/<into>/。
 * 应用没有源码快照（从资产发布的老应用等）时恢复构建产物作为起点，manifest 与 tools.js 一起还原。
 * 目标目录已存在且不为空时默认拒绝（不覆盖沙箱里正在改的东西），overwrite 时覆盖同名文件。
 */
export async function openProject(
  ctx: Context,
  env: SandboxEnv,
  o: { app?: string; template?: string; into?: string; overwrite?: boolean },
  context: ChordContext,
): Promise<OpenedProject> {
  if (!!o.app === !!o.template) fail(400, "app 与 template 恰好给一个");
  let files: Record<string, Uint8Array>;
  let from: OpenedProject["from"];
  let name: string;
  let app: OpenedProject["app"];
  let template: OpenedProject["template"];
  let history: AppVersionEntry[] = [];
  if (o.template) {
    const t = await resource(ctx, o.template, "template");
    const sha = String((t.data as { sourceSha?: string }).sourceSha ?? "");
    if (!sha) fail(400, "这个模板没有源码");
    files = safeUnzip(new Uint8Array(await readStoredBytes(ctx, sha, msg("找不到模板的源码"))));
    from = "template";
    name = t.name;
    template = { id: t.id, name: t.name };
  } else {
    const a = await resolveApp(ctx, o.app!);
    // 目录名优先用地址标识（英文）；显示名与 manifest.name 常是中文 / 日文
    name = a.data.nameKey || a.name || a.data.manifest?.name || "app";
    app = { id: a.id, name: a.name, version: a.data.version, canPublish: a.permission === "edit" || a.permission === "manage" };
    history = a.data.history ?? [];
    if (a.data.sourceSha) {
      files = safeUnzip(new Uint8Array(await readStoredBytes(ctx, a.data.sourceSha, msg("找不到应用的源码快照"))));
      from = "source";
    } else {
      // 没有源码：构建产物 + manifest + tools.js 作为起点（发布目录 = 项目根）
      const bundle = await readAppBundle(ctx, a.id);
      files = {};
      for (const [p, b] of Object.entries(bundle)) files[p === TOOLS_PATH ? "tools.js" : p.replace(/^\//, "")] = b;
      files["kumi-app.json"] = Buffer.from(JSON.stringify(a.data.manifest, null, 2) + "\n", "utf8");
      from = "bundle";
    }
  }
  const dir = o.into?.trim() ? projectDirName(o.into) : projectDirName(name);
  const target = `${PROJECTS_ROOT}/${dir}`;
  const exists = await env.fileInfo(target, context);
  if (exists.ok && !o.overwrite) {
    const list = await env.listDir(target, context);
    if (!list.ok || list.value.length) fail(409, "沙箱里已经有 {path}：换一个 into 目录名，或传 overwrite: true 覆盖其中的同名文件", { path: target });
  }
  const entries = Object.entries(files)
    .filter(([p]) => !p.endsWith("/"))
    .map(([p, b]) => [safeRel(p), b] as const)
    .filter((e): e is readonly [string, Uint8Array] => !!e[0]);
  // 小并发写入：执行服务每个文件一次请求
  for (let i = 0; i < entries.length; i += 8) {
    await Promise.all(
      entries.slice(i, i + 8).map(async ([rel, bytes]) => {
        const w = await env.writeFile(`${target}/${rel}`, bytes, context);
        if (!w.ok) fail(500, "写入 {path} 失败：{error}", { path: `${target}/${rel}`, error: w.error.message });
      }),
    );
  }
  const notesBytes = entries.find(([p]) => p === NOTES_FILE)?.[1];
  const recent = history.slice(-10).reverse();
  const ids = [...new Set(recent.map((h) => h.publishedBy))];
  const names = new Map(ids.length ? (await repo(Users).find({ where: { id: In(ids) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : []);
  return {
    path: target,
    from,
    files: entries.length,
    ...(app ? { app } : {}),
    ...(template ? { template } : {}),
    hasPackageJson: entries.some(([p]) => p === "package.json"),
    context: {
      ...(notesBytes ? { notes: Buffer.from(notesBytes).toString("utf8").slice(0, NOTES_MAX) } : { notesMissing: true }),
      recentChanges: recent.map((h) => ({
        version: h.version,
        ...(h.changes ? { changes: h.changes } : {}),
        ...(h.note ? { note: h.note } : {}),
        publishedBy: names.get(h.publishedBy) ?? h.publishedBy,
        publishedAt: new Date(h.publishedAt).toISOString(),
      })),
    },
  };
}
