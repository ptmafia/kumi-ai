// LocalFileSystem：实现 pi-agent-core 的 FileSystem 抽象，本地磁盘 + 租户目录隔离。
//
// 这是 S3 未来的唯一切口——业务层与 Harness 只依赖 FileSystem 接口，将来把
// createLocalFileSystem 换成注入 S3 实现（见设计文档 §4.3：活跃会话本地、
// 归档后上云），本文件之外不需要改一行。
//
// 路径安全是本文件的核心职责：所有路径必须被限制在构造时给定的 root 之内。
// 复用 server/skills.ts 的 safePath() 思路（拒绝 `..` 穿越、非法字符）；
// 绝对路径不拒绝——Core 接口文档明示调用方可传绝对或相对路径——而是解析后
// 用带分隔符的前缀比较判定是否越界，越界才拒绝。
// 并在此基础上增加两层这里独有的防护：
//   1. 文本层面用 posix.normalize 判断穿越（safePath 是在解压场景下逐段比较，
//      这里的输入可能是 "a/../../escape.txt" 这种会在 normalize 后才显形的路径）
//   2. 符号链接层面：文本合法的路径也可能经由 root 内部的符号链接指向 root 之外，
//      通过 realpath 校验祖先目录来堵住这个口子。
import { type ChordContext as Context } from "./agent-types.ts";
import {
  promises as fsp,
  mkdirSync,
  realpathSync,
  createReadStream,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { dirname, resolve, sep, posix as posixPath } from "node:path";
import { FileError, ok, err, type FileSystem, type FileInfo, type FileKind, type Result } from "@earendil-works/pi-agent-core";

/** pi-agent-core 0.99 起 FileSystem 必须提供的逐行读取器（类型没有从包入口导出，按接口推出来） */
export type TextLineReader = Extract<Awaited<ReturnType<FileSystem["openTextLineReader"]>>, { ok: true }>["value"];

/**
 * 从一段已读出的文本按行读取（与 pi 的 NodeTextLineReader 同一语义：按 \n 切分、不去 \r，
 * 最后一行没有换行符时 terminated=false，JSONL 读取方据此丢弃写了一半的记录）。
 */
export function textLineReaderFromText(text: string, path?: string): TextLineReader {
  let pos = 0;
  let closed = false;
  return {
    async readLine(context: Context) {
      if (context.abortSignal?.aborted) return err(new FileError("aborted", "操作已中止", path));
      if (closed) return err(new FileError("invalid", "Text line reader is closed", path));
      if (pos >= text.length) return ok(undefined);
      const nl = text.indexOf("\n", pos);
      if (nl === -1) {
        const line = text.slice(pos);
        pos = text.length;
        return ok({ text: line, terminated: false });
      }
      const line = text.slice(pos, nl);
      pos = nl + 1;
      return ok({ text: line, terminated: true });
    },
    async close() {
      closed = true;
    },
  };
}

/** 把 Node 的 errno 异常映射成 Core 定义的 FileErrorCode。 */
function toFileError(e: unknown, path: string): FileError {
  const cause = e instanceof Error ? e : undefined;
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  const message = e instanceof Error ? e.message : String(e);
  switch (code) {
    case "ENOENT":
      return new FileError("not_found", `文件不存在: ${path}`, path, cause);
    case "EACCES":
    case "EPERM":
      return new FileError(
        "permission_denied",
        `没有权限访问: ${path}`,
        path,
        cause,
      );
    case "ENOTDIR":
      return new FileError(
        "not_directory",
        `路径的某一段不是目录: ${path}`,
        path,
        cause,
      );
    case "EISDIR":
      return new FileError(
        "is_directory",
        `期望文件但这是一个目录: ${path}`,
        path,
        cause,
      );
    case "EXDEV":
      return new FileError(
        "not_supported",
        `不能跨文件系统原子重命名: ${path}`,
        path,
        cause,
      );
    default:
      return new FileError(
        "unknown",
        message || `未知文件系统错误: ${path}`,
        path,
        cause,
      );
  }
}

/** context 已被取消时返回对应的 FileError，否则返回 undefined。 */
function checkAborted(context: Context, path?: string): FileError | undefined {
  if (context.abortSignal?.aborted) {
    return new FileError("aborted", "操作已取消", path);
  }
  return undefined;
}

/** 校验并规范化一个路径：拒绝 `..` 穿越、空字节与冒号（同 skills.ts:safePath 的思路）。
 *
 * 绝对路径不再无条件拒绝——Core 的接口文档明示「Paths passed to methods may be
 * absolute or relative to cwd」（pi-agent-core/dist/harness/types.d.ts:161-165），
 * 无条件拒绝违背了这个契约（JsonlSessionRepo.create() 会把 absolutePath() 拿到
 * 的绝对路径原样传回 joinPath()，无条件拒绝会导致它必现崩溃）。是否越界交给
 * resolveTextual 在 resolve(absRoot, ...) 之后用带分隔符的前缀比较判定——这里
 * 只做文本层面的基本校验，以及"相对路径净剩 .. 前缀"的穿越检查（绝对路径
 * normalize 后必然以 "/" 开头，不会落进这个分支，不受影响）。 */
function safeRelative(inputPath: string): { rel: string } | { error: string } {
  if (typeof inputPath !== "string" || inputPath.length === 0) {
    return { error: "路径不能为空" };
  }
  if (inputPath.includes("\0")) {
    return { error: "路径包含非法字符" };
  }
  const slashed = inputPath.replaceAll("\\", "/");
  if (slashed.includes(":")) {
    return { error: "路径包含非法字符" };
  }
  const normalized = posixPath.normalize(slashed);
  if (
    !posixPath.isAbsolute(normalized) &&
    (normalized === ".." || normalized.startsWith("../"))
  ) {
    return { error: "路径不能越出根目录" };
  }
  return { rel: normalized === "." ? "" : normalized };
}

export function createLocalFileSystem(root: string): FileSystem {
  // 确保根目录存在，并预先算出它的 realpath，后续所有符号链接校验都以它为基准。
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const absRoot = resolve(root);
  const rootReal = realpathSync(absRoot);
  const rootRealWithSep = rootReal.endsWith(sep) ? rootReal : rootReal + sep;

  /** 纯文本解析：不触碰文件系统，也不解析符号链接。供 absolutePath / joinPath 使用。 */
  function resolveTextual(
    inputPath: string,
    context: Context,
  ): Result<string, FileError> {
    const aborted = checkAborted(context);
    if (aborted) return err(aborted);
    const safe = safeRelative(inputPath);
    if ("error" in safe)
      return err(new FileError("invalid", safe.error, inputPath));
    const abs = safe.rel ? resolve(absRoot, safe.rel) : absRoot;
    const absWithSep = absRoot.endsWith(sep) ? absRoot : absRoot + sep;
    if (abs !== absRoot && !abs.startsWith(absWithSep)) {
      return err(new FileError("invalid", "路径不能越出根目录", inputPath));
    }
    return ok(abs);
  }

  /**
   * 会触碰文件系统的操作用这个：在文本解析之上，再校验祖先目录的 realpath
   * 没有经符号链接指向 root 之外。目标本身可以不存在（写入场景）。
   */
  async function resolveGuarded(
    inputPath: string,
    context: Context,
  ): Promise<Result<string, FileError>> {
    const textual = resolveTextual(inputPath, context);
    if (!textual.ok) return textual;
    const abs = textual.value;
    let current = abs;
    for (;;) {
      try {
        const real = await fsp.realpath(current);
        if (real !== rootReal && !real.startsWith(rootRealWithSep)) {
          return err(
            new FileError(
              "permission_denied",
              `路径经符号链接指向根目录之外: ${inputPath}`,
              abs,
            ),
          );
        }
        return ok(abs);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code !== "ENOENT") {
          // 其他 stat 失败（权限等）留给具体操作自己的 try/catch 去报告。
          return ok(abs);
        }
        const parent = dirname(current);
        if (parent === current) return ok(abs); // 理论上不会发生：root 本身一定存在
        current = parent;
      }
    }
  }

  function lstatToInfo(
    absPath: string,
    stats: import("node:fs").Stats,
  ): FileInfo {
    const kind: FileKind = stats.isSymbolicLink()
      ? "symlink"
      : stats.isDirectory()
        ? "directory"
        : "file";
    return {
      name: posixPath.basename(absPath.replaceAll(sep, "/")),
      path: absPath,
      kind,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
    };
  }

  async function readLinesBounded(
    absPath: string,
    maxLines: number | undefined,
  ): Promise<string[]> {
    const lines: string[] = [];
    const stream = createReadStream(absPath, { encoding: "utf8" });
    const rl = createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (const line of rl) {
        lines.push(line);
        if (maxLines !== undefined && lines.length >= maxLines) break;
      }
    } finally {
      rl.close();
      stream.destroy();
    }
    return lines;
  }

  function sanitizeNamePart(part: string): string {
    return part.replaceAll(/[\\/\0]/g, "_");
  }

  const fileSystem: FileSystem = {
    cwd: absRoot,

    async absolutePath(path, context) {
      return resolveTextual(path, context);
    },

    async joinPath(parts, context) {
      const aborted = checkAborted(context);
      if (aborted) return err(aborted);
      const joined = parts.map((p) => p.replaceAll("\\", "/")).join("/");
      return resolveTextual(joined, context);
    },

    async readTextFile(path, context) {
      const resolved = await resolveGuarded(path, context);
      if (!resolved.ok) return resolved;
      try {
        const text = await fsp.readFile(resolved.value, "utf8");
        return ok(text);
      } catch (e) {
        return err(toFileError(e, resolved.value));
      }
    },

    async openTextLineReader(path, context) {
      const resolved = await resolveGuarded(path, context);
      if (!resolved.ok) return resolved;
      try {
        const text = await fsp.readFile(resolved.value, "utf8");
        return ok(textLineReaderFromText(text, resolved.value));
      } catch (e) {
        return err(toFileError(e, resolved.value));
      }
    },

    async readTextLines(path, options, context) {
      const resolved = await resolveGuarded(path, context);
      if (!resolved.ok) return resolved;
      try {
        const lines = await readLinesBounded(resolved.value, options?.maxLines);
        return ok(lines);
      } catch (e) {
        return err(toFileError(e, resolved.value));
      }
    },

    async readBinaryFile(path, context) {
      const resolved = await resolveGuarded(path, context);
      if (!resolved.ok) return resolved;
      try {
        const data = await fsp.readFile(resolved.value);
        return ok(
          new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        );
      } catch (e) {
        return err(toFileError(e, resolved.value));
      }
    },

    async writeFile(path, content, context) {
      const resolved = await resolveGuarded(path, context);
      if (!resolved.ok) return resolved;
      try {
        await fsp.mkdir(dirname(resolved.value), { recursive: true });
        await fsp.writeFile(resolved.value, content);
        return ok(undefined);
      } catch (e) {
        return err(toFileError(e, resolved.value));
      }
    },

    async appendFile(path, content, context) {
      const resolved = await resolveGuarded(path, context);
      if (!resolved.ok) return resolved;
      try {
        await fsp.mkdir(dirname(resolved.value), { recursive: true });
        await fsp.appendFile(resolved.value, content);
        return ok(undefined);
      } catch (e) {
        return err(toFileError(e, resolved.value));
      }
    },

    async renameFile(sourcePath, destinationPath, context) {
      const src = await resolveGuarded(sourcePath, context);
      if (!src.ok) return src;
      const dst = await resolveGuarded(destinationPath, context);
      if (!dst.ok) return dst;
      try {
        // fs.rename 在同一文件系统内是原子替换（POSIX rename(2) 语义）：
        // 不做 copy+delete 兜底，跨文件系统时按接口约定直接报错。
        await fsp.rename(src.value, dst.value);
        return ok(undefined);
      } catch (e) {
        return err(toFileError(e, dst.value));
      }
    },

    async fileInfo(path, context) {
      const resolved = await resolveGuarded(path, context);
      if (!resolved.ok) return resolved;
      try {
        const stats = await fsp.lstat(resolved.value);
        return ok(lstatToInfo(resolved.value, stats));
      } catch (e) {
        return err(toFileError(e, resolved.value));
      }
    },

    async listDir(path, context) {
      const resolved = await resolveGuarded(path, context);
      if (!resolved.ok) return resolved;
      try {
        const entries = await fsp.readdir(resolved.value, {
          withFileTypes: true,
        });
        const infos: FileInfo[] = [];
        for (const entry of entries) {
          const childAbs = resolve(resolved.value, entry.name);
          try {
            const stats = await fsp.lstat(childAbs);
            infos.push(lstatToInfo(childAbs, stats));
          } catch {
            // 条目在两次系统调用之间消失，跳过而不是让整个列举失败。
          }
        }
        return ok(infos);
      } catch (e) {
        return err(toFileError(e, resolved.value));
      }
    },

    async canonicalPath(path, context) {
      const resolved = await resolveGuarded(path, context);
      if (!resolved.ok) return resolved;
      try {
        const real = await fsp.realpath(resolved.value);
        if (real !== rootReal && !real.startsWith(rootRealWithSep)) {
          return err(
            new FileError(
              "permission_denied",
              "真实路径越出根目录",
              resolved.value,
            ),
          );
        }
        return ok(real);
      } catch (e) {
        return err(toFileError(e, resolved.value));
      }
    },

    async exists(path, context) {
      const resolved = await resolveGuarded(path, context);
      if (!resolved.ok) return resolved;
      try {
        await fsp.lstat(resolved.value);
        return ok(true);
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return ok(false);
        return err(toFileError(e, resolved.value));
      }
    },

    async createDir(path, options, context) {
      const resolved = await resolveGuarded(path, context);
      if (!resolved.ok) return resolved;
      try {
        await fsp.mkdir(resolved.value, {
          recursive: options?.recursive ?? true,
        });
        return ok(undefined);
      } catch (e) {
        return err(toFileError(e, resolved.value));
      }
    },

    async remove(path, options, context) {
      const resolved = await resolveGuarded(path, context);
      if (!resolved.ok) return resolved;
      try {
        await fsp.rm(resolved.value, {
          recursive: options?.recursive ?? false,
          force: options?.force ?? false,
        });
        return ok(undefined);
      } catch (e) {
        return err(toFileError(e, resolved.value));
      }
    },

    async createTempDir(prefix, context) {
      const aborted = checkAborted(context);
      if (aborted) return err(aborted);
      const base = sanitizeNamePart(prefix ?? "tmp-");
      // sanitizeNamePart 只替换了 \、/、\0，不会拒绝字面量 ".." 或 "."：当
      // base === ".." 时，下面这次 resolve 在 mkdtemp 之前就会把它解析成
      // absRoot 的父目录；mkdtemp 会在 root 之外真的建出目录。这里复用与
      // 其它方法一致的边界校验思路（同 resolveTextual 的前缀比较），越界
      // 则直接拒绝，绝不把 base 交给 mkdtemp。
      //
      // 注意这里不能像 resolveTextual 那样把 "等于 absRoot" 也当作合法：
      // resolveTextual 解析的是最终目标路径，等于 root 本身没问题；但
      // mkdtemp 是把随机后缀直接拼在 mkdtempPrefix 最后一段上（不插入分隔
      // 符），如果 mkdtempPrefix 恰好等于 absRoot（比如 base 是 "" 或 "."），
      // 新目录会变成 root 的兄弟目录、建在 root 之外。因此这里要求严格
      // startsWith，把"等于 absRoot"也当作越界拒绝。
      const mkdtempPrefix = resolve(absRoot, base);
      const absRootWithSep = absRoot.endsWith(sep) ? absRoot : absRoot + sep;
      if (!mkdtempPrefix.startsWith(absRootWithSep)) {
        return err(
          new FileError(
            "permission_denied",
            `临时目录前缀不能越出根目录: ${prefix}`,
            absRoot,
          ),
        );
      }
      try {
        const dir = await fsp.mkdtemp(mkdtempPrefix);
        return ok(dir);
      } catch (e) {
        return err(toFileError(e, absRoot));
      }
    },

    async createTempFile(options, context) {
      const aborted = checkAborted(context);
      if (aborted) return err(aborted);
      const prefix = sanitizeNamePart(options?.prefix ?? "");
      const suffix = sanitizeNamePart(options?.suffix ?? "");
      const name = `${prefix}${randomBytes(12).toString("hex")}${suffix}`;
      const abs = resolve(absRoot, name);
      try {
        const handle = await fsp.open(abs, "wx");
        await handle.close();
        return ok(abs);
      } catch (e) {
        return err(toFileError(e, abs));
      }
    },

    async cleanup() {
      // 本地磁盘实现无需释放任何句柄；保持 best-effort 的空实现。
    },
  };

  return fileSystem;
}
