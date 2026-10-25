import { Unzip, UnzipInflate, zipSync } from "fflate";
import { ALL_BUILTIN_SKILL_NAMES } from "../shared/builtin-skills.ts";
import { parseDeclaredEnv } from "../shared/skill-env.ts";
import { parseDocument } from "yaml";
import { mkdirSync, writeFileSync, readFileSync, rmSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import {
  dataDir,
  fail,
  ApiError,
  resource,
  resources,
  addResource,
  updateResource,
  sha,
  type Context,
} from "./store";
import type { SkillConfig } from "../shared/types";
import { repo } from "./db/data-source.ts";
import { purgeAsset } from "./assets/repo";
import { BUILTIN_SKILL_FILES } from "./engine/builtin-skills.generated";

/**
 * 平台内置技能不落库（走查 2026-10-15 P3-6）：运行时用构建时内嵌的一份（builtin-skills.generated.ts），id 是 builtin:<名字>。
 * 这个前缀不会与资产 id 撞（资产 id 由 store 生成，不含冒号），按 id 查资源（resource()）查不到——内置技能不能被绑定、分享或删除。
 */
export const BUILTIN_SKILL_ID_PREFIX = "builtin:";
const builtinFilesOf = (sid: string): Record<string, string> | undefined => {
  const name = sid.slice(BUILTIN_SKILL_ID_PREFIX.length);
  return Object.hasOwn(BUILTIN_SKILL_FILES, name) ? BUILTIN_SKILL_FILES[name] : undefined;
};
const builtinConfigs = new Map<string, SkillConfig>();
/** 内置技能的配置（与上传技能同一套解析与校验：打成 ZIP 走 unpackSkill；按名字缓存，内嵌文件进程内不变）。没有这个内置技能返回 undefined */
export function builtinSkillConfig(name: string): SkillConfig | undefined {
  const files = builtinFilesOf(BUILTIN_SKILL_ID_PREFIX + name);
  if (!files) return undefined;
  let cfg = builtinConfigs.get(name);
  if (!cfg) {
    const zipped: Record<string, Uint8Array> = {};
    for (const [p, c] of Object.entries(files)) zipped[`${name}/${p}`] = Buffer.from(c, "utf8");
    const { meta, files: unpacked } = unpackSkill(`${name}.zip`, zipSync(zipped));
    builtinConfigs.set(name, (cfg = skillConfigOf(meta, unpacked, { builtin: true })));
  }
  return cfg;
}

export function safePath(path: string) {
  const p = path.replaceAll("\\", "/");
  if (
    !p ||
    p.startsWith("/") ||
    p.includes("\0") ||
    p.includes(":") ||
    p.split("/").some((x) => x === ".." || x === "." || !x) ||
    p.length > 240
  )
    fail(400, "技能包包含不安全的文件路径");
  return p;
}
/** 技能包格式的上限（帮助站「技能包格式」参考从这里取值：scripts/help-ref/gen.mjs；改了要跑 npm run gen:help-ref） */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1024;
export const SKILL_COMPATIBILITY_MAX = 500;
export const SKILL_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
export const SKILL_ZIP_MAX_FILES = 80;
export const SKILL_FILE_MAX_BYTES = 1024 * 1024;
export const SKILL_TOTAL_MAX_BYTES = 8 * 1024 * 1024;
export const SKILL_MD_MAX_BYTES = 120_000;
export function parseSkill(text: string) {
  const normalized = text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/);
  if (!match)
    fail(
      400,
      "SKILL.md 需要以 YAML frontmatter 开头，包含 name 和 description",
    );
  // 解析器本身出错（嵌套太深的栈溢出等，安全审计 §4.10 yaml GHSA-48c2-rrv3-qjmp）也按格式不正确拒绝，不让异常带出调用栈
  let meta: any;
  try {
    const doc = parseDocument(match![1], { uniqueKeys: true });
    if (doc.errors.length) fail(400, "SKILL.md 的 YAML 格式不正确");
    meta = doc.toJS({ maxAliasCount: 20 });
  } catch (e) {
    if (e instanceof ApiError) throw e;
    fail(400, "SKILL.md 的 YAML 格式不正确");
  }
  if (!meta || typeof meta !== "object" || Array.isArray(meta))
    fail(400, "技能元信息必须是对象");
  if (
    typeof meta.name !== "string" ||
    !SKILL_NAME_PATTERN.test(meta.name) ||
    meta.name.length > SKILL_NAME_MAX
  )
    fail(400, "技能 name 需为 1–64 位小写字母、数字和单个连字符");
  if (
    typeof meta.description !== "string" ||
    !meta.description.trim() ||
    meta.description.length > SKILL_DESCRIPTION_MAX
  )
    fail(400, "技能 description 需为 1–1024 个字符");
  if (
    meta.compatibility &&
    (typeof meta.compatibility !== "string" || meta.compatibility.length > SKILL_COMPATIBILITY_MAX)
  )
    fail(400, "compatibility 不能超过 500 个字符");
  if (meta["allowed-tools"] && typeof meta["allowed-tools"] !== "string")
    fail(400, "allowed-tools 必须为字符串");
  // 声明的环境变量（shared/skill-env.ts）：先于「值必须为字符串」检查，写成 YAML 列表时给出具体写法
  const env = parseDeclaredEnv(meta.metadata);
  if (env.error === "not_string") fail(400, "metadata.env 要写成一个字符串，变量名之间用逗号或空格分开，例如 env: \"OPENAI_API_KEY, SERPAPI_KEY\"");
  if (env.error === "bad_name") fail(400, "环境变量名「{name}」不合规：只能用大写字母、数字和下划线，不以数字开头，最长 64 个字符", { name: env.name ?? "" });
  if (env.error === "reserved") fail(400, "环境变量名「{name}」是系统变量，技能不能声明", { name: env.name ?? "" });
  if (env.error === "too_many") fail(400, "一个技能最多声明 20 个环境变量");
  if (
    meta.metadata &&
    (typeof meta.metadata !== "object" ||
      Array.isArray(meta.metadata) ||
      !Object.values(meta.metadata).every((x) => typeof x === "string"))
  )
    fail(400, "metadata 的值必须为字符串");
  if (!match![2].trim()) fail(400, "请补充技能正文");
  return {
    name: meta.name,
    description: meta.description,
    body: match![2].trim(),
    frontmatter: meta,
  };
}
export function unpackSkill(filename: string, bytes: Uint8Array) {
  if (bytes.length > SKILL_UPLOAD_MAX_BYTES) fail(400, "技能包上传上限为 4 MB");
  let files: Record<string, Uint8Array> = Object.create(null);
  if (filename.toLowerCase().endsWith(".md")) files["SKILL.md"] = bytes;
  else if (filename.toLowerCase().endsWith(".zip")) {
    let total = 0,
      count = 0,
      error: Error | undefined;
    const unzip = new Unzip((file) => {
      if (
        file.name.endsWith("/") ||
        file.name.startsWith("__MACOSX/") ||
        file.name.endsWith("/.DS_Store")
      )
        return;
      let name: string;
      try {
        name = safePath(file.name);
      } catch (e) {
        error = e as Error;
        file.terminate();
        return;
      }
      if (++count > SKILL_ZIP_MAX_FILES) {
        error = new Error("一个技能包最多包含 80 个文件");
        file.terminate();
        return;
      }
      // Enforce limits on decompressed chunks, not untrusted ZIP metadata.
      const chunks: Uint8Array[] = [];
      let fileSize = 0;
      file.ondata = (err, chunk, final) => {
        if (error) return;
        if (err) {
          error = err;
          return;
        }
        fileSize += chunk.length;
        total += chunk.length;
        if (fileSize > SKILL_FILE_MAX_BYTES || total > SKILL_TOTAL_MAX_BYTES) {
          error = new Error(
            "解压后单文件不能超过 1 MB，整个技能包不能超过 8 MB",
          );
          file.terminate();
          return;
        }
        chunks.push(chunk);
        if (final) {
          if (files[name!]) {
            error = new Error("技能包包含重复文件");
            return;
          }
          files[name!] = Buffer.concat(chunks);
        }
      };
      file.start();
    });
    unzip.register(UnzipInflate);
    for (let offset = 0; offset < bytes.length && !error; offset += 16384)
      unzip.push(
        bytes.subarray(offset, offset + 16384),
        offset + 16384 >= bytes.length,
      );
    if (error) fail(400, error.message);
  } else fail(400, "请上传 SKILL.md 或 ZIP 技能包");
  const roots = Object.keys(files).filter(
    (p) => p === "SKILL.md" || p.endsWith("/SKILL.md"),
  );
  if (roots.length !== 1) fail(400, "每个技能包需要且只能包含一个 SKILL.md");
  const root = roots[0].slice(0, -"SKILL.md".length);
  if (root) {
    const scoped: typeof files = Object.create(null);
    for (const [p, content] of Object.entries(files))
      if (p.startsWith(root)) scoped[safePath(p.slice(root.length))] = content;
      else fail(400, "所有文件必须放在技能根目录内");
    files = scoped;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(files["SKILL.md"]);
  } catch {
    fail(400, "SKILL.md 必须使用 UTF-8 编码");
  }
  if (files["SKILL.md"].length > SKILL_MD_MAX_BYTES)
    fail(400, "SKILL.md 正文过长，请将参考资料拆分到 references/");
  const meta = parseSkill(text);
  if (root && root.split("/").filter(Boolean).at(-1) !== meta.name)
    fail(400, "技能包目录名必须与 frontmatter 的 name 一致");
  return { meta, files };
}
const media = (name: string) =>
  /\.(md|txt|csv|json|ya?ml|py|js|ts|sh|html|css|sql)$/i.test(name)
    ? "text/plain"
    : /\.png$/i.test(name)
      ? "image/png"
      : /\.jpe?g$/i.test(name)
        ? "image/jpeg"
        : "application/octet-stream";
/** 由解包结果构造 SkillConfig（导入与 Agent 自建技能共用）。 */
/** builtin：系统安装内置技能时为真；其余（导入、Agent 建的）剥掉 frontmatter.metadata.builtin，不能自称内置技能（安全复审 M） */
function skillConfigOf(meta: ReturnType<typeof unpackSkill>["meta"], files: Record<string, Uint8Array>, o: { builtin?: boolean } = {}): SkillConfig {
  let frontmatter = meta.frontmatter;
  if (!o.builtin && frontmatter?.metadata && "builtin" in frontmatter.metadata) {
    const { builtin: _b, ...metadata } = frontmatter.metadata as Record<string, unknown>;
    frontmatter = { ...frontmatter, metadata } as typeof frontmatter;
  }
  return {
    description: meta.description,
    body: meta.body,
    frontmatter,
    files: Object.entries(files).map(([path, b]) => ({
      path,
      size: b.length,
      type: media(path),
    })),
    version: String(meta.frontmatter.metadata?.version || "1.0"),
    digest: sha(
      Buffer.concat(
        Object.keys(files)
          .sort()
          .flatMap((p) => [Buffer.from(p), Buffer.from(files[p])]),
      ),
    ),
  };
}

/** 把技能文件写进 dir（先写临时目录再整体替换，写一半失败不留残缺目录）。 */
function writeSkillDir(dir: string, files: Record<string, Uint8Array>) {
  const tmp = `${dir}.tmp-${Date.now().toString(36)}`;
  rmSync(tmp, { recursive: true, force: true });
  try {
    for (const [p, b] of Object.entries(files)) {
      const target = join(tmp, safePath(p));
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, b, { mode: 0o600 });
    }
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
    renameSync(tmp, dir);
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

export async function importSkill(ctx: Context, filename: string, bytes: Uint8Array) {
  const { meta, files } = unpackSkill(filename, bytes);
  if (RESERVED_SKILL_NAMES.has(meta.name)) fail(400, "「{name}」是内置技能名，请换一个名称", { name: meta.name });
  if ((await resources(ctx, "skill")).some((s) => s.name === meta.name))
    fail(409, "已有同名技能。请先移除旧版本，或使用新的技能名称");
  const r = await addResource(ctx, "skill", meta.name, skillConfigOf(meta, files));
  try {
    writeSkillDir(join(dataDir, "skills", ctx.workspaceId, r.id), files);
  } catch (e) {
    await purgeAsset({ ...ctx, role: "owner", system: true }, r.id).catch(() => undefined);
    rmSync(join(dataDir, "skills", ctx.workspaceId, r.id), {
      recursive: true,
      force: true,
    });
    throw e;
  }
  return r;
}

/** 内置技能名：用户 / Agent 不能新建或覆盖同名技能。 */
export const RESERVED_SKILL_NAMES = new Set(ALL_BUILTIN_SKILL_NAMES);

/**
 * 按文件表保存技能（Agent 的 create_skill 与内置技能安装共用）：
 *   - 文件表按技能根目录的相对路径给出，必须含 SKILL.md；校验规则与上传 ZIP 完全相同（打成 ZIP 走 unpackSkill）；
 *   - 同名技能已存在：replace=false 报 409 并提示 replace_existing；replace=true 就更新资源（留版本）并替换文件；
 *   - allowReserved 只给内置技能安装用。
 */
export async function saveSkillFiles(
  ctx: Context,
  input: Record<string, Uint8Array>,
  o: { replace?: boolean; allowReserved?: boolean } = {},
): Promise<{ resource: Awaited<ReturnType<typeof addResource>>; replaced: boolean }> {
  if (!input["SKILL.md"]) fail(400, "技能包必须在根目录包含 SKILL.md");
  let name: string;
  try {
    name = parseSkill(new TextDecoder("utf-8", { fatal: true }).decode(input["SKILL.md"])).name;
  } catch (e) {
    if ((e as { status?: number })?.status) throw e;
    fail(400, "SKILL.md 必须使用 UTF-8 编码");
  }
  if (RESERVED_SKILL_NAMES.has(name!) && !o.allowReserved) fail(400, "「{name}」是内置技能名，请换一个名称", { name: name! });
  const zipped: Record<string, Uint8Array> = {};
  for (const [p, b] of Object.entries(input)) zipped[`${name!}/${p.replaceAll("\\", "/")}`] = b;
  const { meta, files } = unpackSkill(`${name!}.zip`, zipSync(zipped));
  const existing = (await resources(ctx, "skill")).find((s) => s.name === meta.name);
  if (!existing) {
    const r = await addResource(ctx, "skill", meta.name, skillConfigOf(meta, files, { builtin: o.allowReserved }));
    try {
      writeSkillDir(join(dataDir, "skills", ctx.workspaceId, r.id), files);
    } catch (e) {
      await purgeAsset({ ...ctx, role: "owner", system: true }, r.id).catch(() => undefined);
      throw e;
    }
    return { resource: r, replaced: false };
  }
  if (!o.replace) fail(409, "已有同名技能「{name}」。要更新它请带上 replace_existing=true，或换一个名称", { name: meta.name });
  writeSkillDir(join(dataDir, "skills", ctx.workspaceId, existing.id), files);
  const r = await updateResource(ctx, existing.id, meta.name, skillConfigOf(meta, files, { builtin: o.allowReserved }));
  return { resource: r, replaced: true };
}
export async function skillFile(ctx: Context, sid: string, path: string) {
  if (sid.startsWith(BUILTIN_SKILL_ID_PREFIX)) {
    const files = builtinFilesOf(sid);
    const p = safePath(path);
    if (!files || !Object.hasOwn(files, p)) fail(404, "技能文件不存在");
    return { bytes: Buffer.from(files![p], "utf8"), type: media(p) };
  }
  const s = await resource(ctx, sid, "skill");
  const p = safePath(path);
  const f = s.data.files.find((x: any) => x.path === p);
  if (!f) fail(404, "技能文件不存在");
  return {
    bytes: readFileSync(join(dataDir, "skills", ctx.workspaceId, sid, p)),
    type: f.type,
  };
}
export async function skillArchive(ctx: Context, sid: string) {
  const s = await resource(ctx, sid, "skill");
  const files: Record<string, Uint8Array> = {};
  for (const f of s.data.files)
    files[`${s.name}/${f.path}`] = (await skillFile(ctx, sid, f.path)).bytes;
  return zipSync(files);
}
export function removeSkillFiles(ctx: Context, sid: string) {
  rmSync(join(dataDir, "skills", ctx.workspaceId, sid), {
    recursive: true,
    force: true,
  });
}
