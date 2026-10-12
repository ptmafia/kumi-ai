// 沙箱即 ExecutionEnv（spec §4 Phase 9）：用平台执行服务（sandbox/cloudflare-executor 桥接 Worker）的 /env/* 协议
// （docs/SANDBOX.md）实现 pi 1.1 的 ExecutionEnv（@earendil-works/pi-durable/env，过上游 registerEnvConformance）。
// 内置的 bash / read / write / edit 工具与技能加载只认这个接口——实现了它，模型的每一次文件读写与命令都落在租户
// 自己的沙箱里，Kumi 主进程永远不执行模型给出的命令。
//
// 约定：
//   - 每个方法一次（或几次）HTTP 往返，全部经 safeFetch（受控网络出口，私网地址需显式放行）。
//   - 绝不 throw：网络错误、非 2xx、协议错误统统映射成 FileError / ExecutionError 返回（接口的硬性要求）。
//   - 路径越界由执行服务拒绝（permission_denied）；单次响应体上限 SANDBOX_RESPONSE_MAX_BYTES；命令超时见 execTimeoutMs。
//   - exec：字符串经沙箱的 shell，数组（argv）直接启动程序。输出由服务端按 maxOutputBytes 截尾后回传，并报告丢掉的
//     字节 / 换行数；这里按调用方的输出窗口（window）一次性交付给 onOutput。Kumi 自己要「跑一条命令拿输出尾部」时用
//     captureExec（项目预览、技能脚本）。
//   - openBinaryReader 打开时把整个文件读进内存（之后改名 / 覆盖都不影响已打开的读取器）；openDirReader 第一次
//     next 时列目录；watch 是轮询（mode: "polling"），每轮一次 scan 请求比对快照。
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { Context } from "@earendil-works/chord";
import {
  ExecutionError,
  FileError,
  LineScanner,
  err,
  ok,
  type BinaryReader,
  type DirReader,
  type ExecutionEnv,
  type FileErrorCode,
  type FileInfo,
  type FileWatcher,
  type LineScan,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  type ShellOutputSkip,
  type ShellOutputWindow,
  type TextLineReader,
  type WatchChange,
  type WatchTarget,
} from "@earendil-works/pi-durable/env";
import { readLimited, safeFetch } from "../network";

/** bash 工具没给 timeout 时的默认上限：写代码要装依赖、编译、跑测试，60 秒不够 */
export const SANDBOX_EXEC_DEFAULT_TIMEOUT_MS = Math.max(60_000, Number(process.env.SANDBOX_EXEC_DEFAULT_TIMEOUT_MS) || 600_000);
/** 模型给的 timeout 上限（默认 15 分钟）：防止一个离谱的 timeout 把沙箱续命几个小时 */
export const EXEC_MAX_TIMEOUT_MS = Math.max(SANDBOX_EXEC_DEFAULT_TIMEOUT_MS, Number(process.env.SANDBOX_EXEC_MAX_TIMEOUT_MS) || 15 * 60_000);
/** 命令超时（毫秒）：没给（或非法）用默认值，给了按秒换算并夹到 [1s, 上限] */
export function execTimeoutMs(seconds: number | undefined): number {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return SANDBOX_EXEC_DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(n * 1000), 1000), EXEC_MAX_TIMEOUT_MS);
}

/** 执行服务单次响应体上限（不让一次异常响应把共享进程的内存吃光） */
export const SANDBOX_RESPONSE_MAX_BYTES = Math.max(64 * 1024, Number(process.env.SANDBOX_RESPONSE_MAX_BYTES) || 4 * 1024 * 1024);

/** 命令输出默认保留量（每个流）：与内置 bash 工具的 50KB 窗口同量级，留两倍余量 */
const DEFAULT_EXEC_OUTPUT_BYTES = 100 * 1024;
/** watch 轮询间隔与快照条目上限（监视的目录树超过上限时 watcher 以 error 结束） */
export const SANDBOX_WATCH_POLL_MS = Math.max(100, Number(process.env.SANDBOX_WATCH_POLL_MS) || 500);
export const SANDBOX_WATCH_MAX_ENTRIES = 10_000;
/** 连续这么多轮 scan 失败（执行服务不可达、沙箱已关闭）就停止监视并报 error */
const WATCH_MAX_FAILURES = 10;

async function readJsonLimited(r: Response): Promise<any> {
  const text = await readLimited(r, SANDBOX_RESPONSE_MAX_BYTES);
  return text ? JSON.parse(text) : undefined;
}

export type SandboxEnvOptions = {
  /** 执行服务地址（服务端 CF_SANDBOX_URL）；/env/* 按根路径解析 */
  baseUrl: string;
  token?: string;
  envId: string;
  cwd: string;
};

type FsErrorJson = { code?: string; message?: string; path?: string };
type ProtocolResult<T> = { ok: true; value: T } | { ok: false; error: FsErrorJson & { spillPath?: string } };
type Omitted = { bytes: number; newlines: number; endsWithNewline?: boolean };
type ExecValue = { exitCode: number; stdout: string; stderr: string; truncated: boolean; omitted?: { stdout?: Omitted; stderr?: Omitted }; spillPath?: string };
type ScanEntry = { path: string; kind: string; size: number; mtimeMs: number; ino?: number };

const FILE_CODES = new Set<FileErrorCode>(["aborted", "not_found", "permission_denied", "not_directory", "is_directory", "invalid", "not_supported", "unknown"]);
const fileCode = (c: string | undefined): FileErrorCode => (FILE_CODES.has(c as FileErrorCode) ? (c as FileErrorCode) : "unknown");
const abortedError = (path?: string) => new FileError("aborted", "操作已中止", path);
const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const baseName = (p: string) => p.replace(/\/+$/, "").split("/").pop() ?? "";

/** 打开（或复用）一个沙箱环境。服务层失败（鉴权、地址被拦、5xx）在这里抛出，带 status。 */
export async function openSandboxEnv(o: { baseUrl: string; token?: string; key: string; signal?: AbortSignal }): Promise<SandboxExecutionEnv> {
  const r = await safeFetch(new URL("/env/open", o.baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) },
    body: JSON.stringify({ key: o.key }),
    signal: o.signal,
  });
  const body = (await readJsonLimited(r).catch(() => ({}))) as { envId?: string; cwd?: string; error?: string };
  if (!r.ok || !body.envId) throw Object.assign(new Error(`执行服务打开沙箱失败（HTTP ${r.status}）：${body.error ?? ""}`), { status: r.status === 401 ? 401 : 502 });
  return new SandboxExecutionEnv({ baseUrl: o.baseUrl, token: o.token, envId: body.envId, cwd: body.cwd || "/" });
}

export class SandboxExecutionEnv implements ExecutionEnv {
  /** 文件命名空间：同一个执行服务上的同一个沙箱看到同一套文件 */
  readonly id: string;
  cwd: string;
  readonly envId: string;
  private readonly baseUrl: string;
  private readonly token?: string;
  /** 正在跑的命令（cleanup 时中止）与打开的 watcher（cleanup 时关闭） */
  private readonly running = new Set<AbortController>();
  private readonly watchers = new Set<FileWatcher>();

  constructor(o: SandboxEnvOptions) {
    this.baseUrl = o.baseUrl;
    this.token = o.token;
    this.envId = o.envId;
    this.cwd = o.cwd;
    let host = o.baseUrl;
    try {
      host = new URL(o.baseUrl).host;
    } catch {
      /* 地址非法时请求会失败，id 只用于区分 */
    }
    this.id = `sandbox:${host}/${o.envId}`;
  }

  /** 一次协议往返。抛出的只会是 FileError（网络 / 非 2xx / 中止），调用方统一 catch 成 Result。 */
  private async post<T>(path: string, body: Record<string, unknown>, context: Context, timeoutMs?: number): Promise<ProtocolResult<T>> {
    if (context.abortSignal?.aborted) throw abortedError();
    let r: Response;
    try {
      r = await safeFetch(new URL(path, this.baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
        body: JSON.stringify({ envId: this.envId, ...body }),
        signal: context.abortSignal,
        ...(timeoutMs ? { timeoutMs } : {}),
      });
    } catch (e) {
      if (context.abortSignal?.aborted || (e as Error)?.name === "AbortError") throw abortedError();
      throw new FileError("unknown", `执行服务不可达：${(e as Error)?.message ?? e}`);
    }
    let json: any;
    try {
      json = await readJsonLimited(r);
    } catch (e) {
      if (context.abortSignal?.aborted) throw abortedError();
      throw new FileError("unknown", `执行服务响应无法读取：${(e as Error)?.message ?? e}`);
    }
    if (!r.ok) throw new FileError("unknown", `执行服务返回 HTTP ${r.status}${json?.error ? `：${json.error}` : ""}`);
    if (!json || typeof json.ok !== "boolean") throw new FileError("unknown", "执行服务返回了无法识别的结果");
    return json as ProtocolResult<T>;
  }

  private async fs<T>(op: string, path: string | undefined, extra: Record<string, unknown>, context: Context, map: (v: any) => T = (v) => v): Promise<Result<T, FileError>> {
    try {
      const r = await this.post<any>("/env/fs", { op, ...(path !== undefined ? { path } : {}), ...extra }, context);
      if (!r.ok) return err(new FileError(fileCode(r.error?.code), r.error?.message ?? `${op} 失败`, r.error?.path ?? path));
      return ok(map(r.value));
    } catch (e) {
      return err(e instanceof FileError ? e : new FileError("unknown", String((e as Error)?.message ?? e), path));
    }
  }

  absolutePath(path: string, context: Context) {
    return this.fs<string>("absolute", path, {}, context, String);
  }
  joinPath(parts: string[], context: Context) {
    return this.fs<string>("join", undefined, { parts }, context, String);
  }
  readTextFile(path: string, context: Context) {
    return this.fs<string>("read", path, {}, context, String);
  }
  /** 逐行读取：读整个文件后按行交付（按 \n 切分、不去 \r；最后一行没有换行符时 terminated=false） */
  async openTextLineReader(path: string, context: Context): Promise<Result<TextLineReader, FileError>> {
    const r = await this.readTextFile(path, context);
    return r.ok ? ok(textLineReader(r.value, path)) : err(r.error);
  }
  readTextLines(path: string, options: { maxLines?: number } | undefined, context: Context) {
    return this.fs<string[]>("readLines", path, { maxLines: options?.maxLines }, context, (v) => (Array.isArray(v) ? v.map(String) : []));
  }
  readBinaryFile(path: string, context: Context) {
    return this.fs<Uint8Array>("readBinary", path, {}, context, (v) => new Uint8Array(Buffer.from(String(v ?? ""), "base64")));
  }

  /**
   * 打开一个普通文件做定位读取：打开时整个读进内存（受单次响应体上限约束），之后文件被改名 / 覆盖不影响读取器。
   * noFollow 时最后一级是符号链接返回 invalid；目录 is_directory；其他非普通文件 invalid。
   */
  async openBinaryReader(path: string, options: { noFollow?: boolean } | undefined, context: Context): Promise<Result<BinaryReader, FileError>> {
    if (context.abortSignal?.aborted) return err(abortedError(path));
    const resolved = await this.resolveKind(path, !options?.noFollow, context);
    if (!resolved.ok) return err(resolved.error);
    const { info, kind } = resolved.value;
    if (kind === "symlink") return err(new FileError("invalid", "路径最后一级是符号链接", info.path));
    if (kind === "directory") return err(new FileError("is_directory", "是目录，不是文件", info.path));
    if (kind !== "file") return err(new FileError("invalid", "不是普通文件", info.path));
    const bytes = await this.readBinaryFile(path, context);
    if (!bytes.ok) return err(bytes.error);
    return ok(new SnapshotBinaryReader(bytes.value, { name: info.name || baseName(info.path), path: info.path, kind: "file", size: bytes.value.length, mtimeMs: resolved.value.mtimeMs }));
  }

  /** fileInfo（不跟随符号链接）；follow 时最后一级若是符号链接，再取它指向的对象的类型与修改时间 */
  private async resolveKind(path: string, follow: boolean, context: Context): Promise<Result<{ info: FileInfo; kind: string; mtimeMs: number }, FileError>> {
    const info = await this.fileInfo(path, context);
    if (!info.ok) return err(info.error);
    if (info.value.kind !== "symlink" || !follow) return ok({ info: info.value, kind: info.value.kind, mtimeMs: info.value.mtimeMs });
    const canonical = await this.canonicalPath(path, context);
    if (!canonical.ok) return err(canonical.error);
    const target = await this.fileInfo(canonical.value, context);
    if (!target.ok) return err(target.error);
    return ok({ info: info.value, kind: target.value.kind, mtimeMs: target.value.mtimeMs });
  }

  writeFile(path: string, content: string | Uint8Array, context: Context) {
    return this.fs<void>("write", path, contentBody(content), context, () => undefined);
  }
  appendFile(path: string, content: string | Uint8Array, context: Context) {
    return this.fs<void>("append", path, contentBody(content), context, () => undefined);
  }
  async truncateFile(path: string, size: number, context: Context): Promise<Result<void, FileError>> {
    if (!isCount(size)) return err(new FileError("invalid", "size 需为非负整数", path));
    return this.fs<void>("truncate", path, { size }, context, () => undefined);
  }
  flushFile(path: string, context: Context) {
    return this.fs<void>("flush", path, {}, context, () => undefined);
  }
  renameFile(sourcePath: string, destinationPath: string, context: Context) {
    return this.fs<void>("rename", sourcePath, { to: destinationPath }, context, () => undefined);
  }
  fileInfo(path: string, context: Context) {
    return this.fs<FileInfo>("info", path, {}, context, toFileInfo);
  }
  listDir(path: string, context: Context) {
    return this.fs<FileInfo[]>("list", path, {}, context, (v) => (Array.isArray(v) ? v.map(toFileInfo) : []));
  }

  /** 分页读目录：打开时确认是目录，第一次 next 时列出（打开后被删掉的条目不会出现），之后按页交付 */
  async openDirReader(path: string, context: Context): Promise<Result<DirReader, FileError>> {
    if (context.abortSignal?.aborted) return err(abortedError(path));
    const resolved = await this.resolveKind(path, true, context);
    if (!resolved.ok) return err(resolved.error);
    if (resolved.value.kind !== "directory") return err(new FileError("not_directory", "不是目录", resolved.value.info.path));
    let entries: FileInfo[] | undefined;
    let pos = 0;
    let closed = false;
    return ok({
      next: async (maxEntries: number, ctx: Context) => {
        if (closed) return err(new FileError("invalid", "目录读取器已关闭", path));
        if (!isCount(maxEntries) || maxEntries < 1) return err(new FileError("invalid", "maxEntries 需为正整数", path));
        if (ctx.abortSignal?.aborted) return err(abortedError(path));
        if (!entries) {
          const listed = await this.listDir(path, ctx);
          if (!listed.ok) return err(listed.error);
          entries = listed.value;
        }
        const page = entries.slice(pos, pos + maxEntries);
        pos += page.length;
        return ok({ entries: page, done: pos >= entries.length });
      },
      close: async () => {
        closed = true;
        entries = undefined;
      },
    });
  }

  /**
   * 监视文件 / 目录变化：轮询（mode "polling"）。打开时先取一次快照（返回时覆盖已建立），之后每 SANDBOX_WATCH_POLL_MS
   * 一次 scan 请求，与上次快照比对，变化的条目（新增 / 删除 / 类型、大小、修改时间、inode 变了）报为 paths。
   * 目标本身跟随符号链接；目录下的符号链接不跟随；exclude 的条目不进快照、不会被报告。
   */
  async watch(targets: readonly WatchTarget[], onChange: (change: WatchChange) => void, context: Context): Promise<Result<FileWatcher, FileError>> {
    if (context.abortSignal?.aborted) return err(abortedError());
    const body = {
      targets: targets.map((t) => ({ path: t.path, recursive: !!t.recursive, ...(t.exclude ? { exclude: { hidden: !!t.exclude.hidden, names: [...(t.exclude.names ?? [])] } } : {}) })),
      maxEntries: SANDBOX_WATCH_MAX_ENTRIES,
    };
    const scan = (ctx: Context) => this.fs<{ entries: ScanEntry[]; truncated: boolean }>("scan", undefined, body, ctx, (v) => ({ entries: Array.isArray(v?.entries) ? v.entries : [], truncated: v?.truncated === true }));
    const first = await scan(context);
    if (!first.ok) return err(first.error);
    if (first.value.truncated) return err(new FileError("invalid", `监视的条目超过 ${SANDBOX_WATCH_MAX_ENTRIES} 个`));
    const watcher = new PollingWatcher(snapshotOf(first.value.entries), scan, onChange, () => this.watchers.delete(watcher));
    this.watchers.add(watcher);
    return ok(watcher);
  }

  canonicalPath(path: string, context: Context) {
    return this.fs<string>("canonical", path, {}, context, String);
  }
  exists(path: string, context: Context) {
    return this.fs<boolean>("exists", path, {}, context, (v) => v === true);
  }
  createDir(path: string, options: { recursive?: boolean } | undefined, context: Context) {
    return this.fs<void>("mkdir", path, { recursive: options?.recursive ?? true }, context, () => undefined);
  }
  remove(path: string, options: { recursive?: boolean; force?: boolean } | undefined, context: Context) {
    return this.fs<void>("remove", path, { recursive: !!options?.recursive, force: !!options?.force }, context, () => undefined);
  }
  createTempDir(prefix: string | undefined, context: Context) {
    return this.fs<string>("tempDir", undefined, { prefix: prefix ?? "tmp-" }, context, String);
  }
  createTempFile(options: { prefix?: string; suffix?: string } | undefined, context: Context) {
    return this.fs<string>("tempFile", undefined, { prefix: options?.prefix ?? "", suffix: options?.suffix ?? "" }, context, String);
  }

  /**
   * 跑一条命令：字符串经沙箱的 shell，数组直接启动 command[0]（参数原样传入、不经 shell 解析）。
   * 超时：没给用默认 600s，给了夹到 [1s, 上限]，执行服务与 HTTP 两头都按它来；中止 context 或 cleanup 时断开请求，
   * 执行服务随之杀掉这条命令。输出：每个流由执行服务保留尾部，这里按 window 交付给 onOutput（超出窗口的头部计入
   * skipped）；spill 交给执行服务，完整输出超过阈值时落到沙箱里的临时文件（spillPath）。
   */
  async exec(command: string | readonly string[], options: ShellExecOptions | undefined, context: Context): Promise<Result<ShellExecResult, ExecutionError>> {
    if (typeof command !== "string" && command.length === 0) return err(new ExecutionError("spawn_error", "没有要运行的程序"));
    if (context.abortSignal?.aborted) return err(new ExecutionError("aborted", "操作已中止"));
    const window = options?.window;
    const maxOutputBytes = Math.max(DEFAULT_EXEC_OUTPUT_BYTES, (window?.maxBytes ?? 0) * 2);
    const timeoutMs = execTimeoutMs(options?.timeout);
    const own = new AbortController();
    this.running.add(own);
    const ctx = withAbortSignal(own.signal, context);
    try {
      const r = await this.post<ExecValue>(
        "/env/exec",
        {
          ...(typeof command === "string" ? { command } : { argv: [...command] }),
          ...(options?.cwd ? { cwd: options.cwd } : {}),
          ...(options?.env ? { env: options.env } : {}),
          timeout: timeoutMs / 1000,
          maxOutputBytes,
          ...(options?.spill ? { spill: { afterBytes: options.spill.afterBytes, afterLines: options.spill.afterLines } } : {}),
        },
        ctx,
        // 命令允许跑多久，HTTP 就等多久（再加 30s 余量）
        timeoutMs + 30_000,
      );
      if (!r.ok) {
        const code = r.error?.code;
        const e = new ExecutionError(code === "timeout" || code === "aborted" || code === "spawn_error" ? code : "unknown", r.error?.message ?? "命令执行失败");
        if (r.error?.spillPath) e.spillPath = r.error.spillPath;
        return err(e);
      }
      const stdout = String(r.value.stdout ?? "");
      const stderr = String(r.value.stderr ?? "");
      if (options?.onOutput) {
        try {
          deliverOutput(
            [
              { stream: "stdout", text: stdout, omitted: r.value.omitted?.stdout },
              { stream: "stderr", text: stderr, omitted: r.value.omitted?.stderr },
            ],
            window,
            (text, info) => options.onOutput!(text, context, info),
          );
        } catch (e) {
          return err(new ExecutionError("callback_error", `输出回调出错：${(e as Error)?.message ?? e}`));
        }
      }
      return ok({ exitCode: Number(r.value.exitCode ?? 1), ...(r.value.spillPath ? { spillPath: String(r.value.spillPath) } : {}) });
    } catch (e) {
      const fe = e instanceof FileError ? e : undefined;
      const aborted = fe?.code === "aborted" || ctx.abortSignal?.aborted;
      return err(new ExecutionError(aborted ? "aborted" : "unknown", fe?.message ?? String((e as Error)?.message ?? e)));
    } finally {
      this.running.delete(own);
    }
  }

  /**
   * 沙箱端口的预览地址（/env/expose，项目预览用）。执行服务没实现这个接口（404 / 501）、或网络失败时返回 undefined。
   */
  async exposePort(port: number, context: Context): Promise<string | undefined> {
    try {
      const r = await safeFetch(new URL("/env/expose", this.baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
        body: JSON.stringify({ envId: this.envId, port }),
        signal: context.abortSignal,
      });
      if (!r.ok) return undefined;
      const body = await readJsonLimited(r).catch(() => undefined);
      return typeof body?.url === "string" && /^https?:\/\//.test(body.url) ? body.url : undefined;
    } catch {
      return undefined;
    }
  }

  /** 接口要求的资源释放：中止还在跑的命令、关闭 watcher；best-effort、不抛。真正关闭沙箱用 close()（运行结束时由 wiring 调）。 */
  async cleanup(_context: Context): Promise<void> {
    for (const c of this.running) c.abort();
    await Promise.all([...this.watchers].map((w) => w.close(BACKGROUND_CONTEXT).catch(() => undefined)));
  }

  /** POST /env/close；失败静默（沙箱会按空闲时间被服务端回收）。 */
  async close(): Promise<void> {
    try {
      await safeFetch(new URL("/env/close", this.baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
        body: JSON.stringify({ envId: this.envId }),
      });
    } catch {
      /* 服务端有空闲回收兜底 */
    }
  }
}

/** 打开时读进内存的文件：定位读取、按行扫描都在这份快照上做 */
class SnapshotBinaryReader implements BinaryReader {
  private closed = false;
  constructor(
    private readonly bytes: Uint8Array,
    private readonly meta: FileInfo,
  ) {}
  private check(context: Context): FileError | undefined {
    if (this.closed) return new FileError("invalid", "读取器已关闭", this.meta.path);
    if (context.abortSignal?.aborted) return abortedError(this.meta.path);
    return undefined;
  }
  async info(context: Context): Promise<Result<FileInfo, FileError>> {
    const e = this.check(context);
    return e ? err(e) : ok({ ...this.meta });
  }
  async read(offset: number, length: number, context: Context): Promise<Result<Uint8Array, FileError>> {
    if (this.closed) return err(new FileError("invalid", "读取器已关闭", this.meta.path));
    if (!isCount(offset) || !isCount(length)) return err(new FileError("invalid", "offset / length 需为非负整数", this.meta.path));
    const e = this.check(context);
    if (e) return err(e);
    return ok(this.bytes.slice(Math.min(offset, this.bytes.length), Math.min(offset + length, this.bytes.length)));
  }
  async scanLines(options: { startLine: number; endLine?: number }, context: Context): Promise<Result<LineScan, FileError>> {
    if (this.closed) return err(new FileError("invalid", "读取器已关闭", this.meta.path));
    const { startLine, endLine } = options;
    if (!isCount(startLine) || (endLine !== undefined && (!isCount(endLine) || endLine <= startLine))) {
      return err(new FileError("invalid", "行范围非法：startLine / endLine 需为非负整数且 endLine > startLine", this.meta.path));
    }
    const e = this.check(context);
    if (e) return err(e);
    try {
      const scanner = new LineScanner(startLine, endLine);
      scanner.push(this.bytes);
      return ok(scanner.finish());
    } catch (x) {
      return err(new FileError("invalid", String((x as Error)?.message ?? x), this.meta.path));
    }
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

type Snapshot = Map<string, string>;
function snapshotOf(entries: ScanEntry[]): Snapshot {
  const m: Snapshot = new Map();
  for (const e of entries) m.set(String(e.path), `${e.kind}|${e.size}|${e.mtimeMs}|${e.ino ?? ""}`);
  return m;
}

/** 轮询式 watcher：每轮一次 scan，与上一轮快照比对；close 后不再回调 */
class PollingWatcher implements FileWatcher {
  readonly mode = "polling" as const;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inflight: Promise<void> | undefined;
  private readonly abort = new AbortController();
  private failures = 0;

  constructor(
    private snapshot: Snapshot,
    private readonly scan: (ctx: Context) => Promise<Result<{ entries: ScanEntry[]; truncated: boolean }, FileError>>,
    private readonly onChange: (change: WatchChange) => void,
    private readonly onClosed: () => void,
  ) {
    this.schedule();
  }

  private schedule() {
    if (this.closed) return;
    this.timer = setTimeout(() => {
      this.inflight = this.poll().finally(() => {
        this.inflight = undefined;
        this.schedule();
      });
    }, SANDBOX_WATCH_POLL_MS);
    this.timer.unref?.();
  }

  private emit(change: WatchChange) {
    if (this.closed) return;
    try {
      this.onChange(change);
    } catch {
      /* 回调出错不影响监视 */
    }
  }

  private stop(error: FileError) {
    this.emit({ error });
    void this.close(BACKGROUND_CONTEXT);
  }

  private async poll(): Promise<void> {
    const r = await this.scan(withAbortSignal(this.abort.signal, BACKGROUND_CONTEXT));
    if (this.closed) return;
    if (!r.ok) {
      if (++this.failures >= WATCH_MAX_FAILURES) this.stop(new FileError(r.error.code, `监视中断：${r.error.message}`, r.error.path));
      return;
    }
    this.failures = 0;
    if (r.value.truncated) return this.stop(new FileError("invalid", `监视的条目超过 ${SANDBOX_WATCH_MAX_ENTRIES} 个`));
    const next = snapshotOf(r.value.entries);
    const paths: string[] = [];
    for (const [p, sig] of next) if (this.snapshot.get(p) !== sig) paths.push(p);
    for (const p of this.snapshot.keys()) if (!next.has(p)) paths.push(p);
    this.snapshot = next;
    if (paths.length) this.emit({ paths });
  }

  async close(_context: Context): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.abort.abort();
    await this.inflight?.catch(() => undefined);
    this.onClosed();
  }
}

/** captureExec 的结果：退出码 + 合并输出的尾部（truncated = 头部被丢掉过） */
export type CapturedExec = { exitCode: number; output: string; truncated: boolean; spillPath?: string };

/**
 * 跑一条命令，拿 stdout + stderr 合并后的尾部（最多 maxLines 行、maxBytes 字节，按整行截）。项目预览、技能脚本这类
 * Kumi 自己发起的命令用它；模型的 bash 由 pi-durable 的原生工具经 api.output 收输出。
 */
export async function captureExec(
  env: Pick<ExecutionEnv, "exec">,
  command: string | readonly string[],
  o: { cwd?: string; env?: Record<string, string>; timeout?: number; maxBytes: number; maxLines: number },
  context: Context,
): Promise<Result<CapturedExec, ExecutionError>> {
  let out = "";
  let skipped = false;
  const r = await env.exec(
    command,
    {
      ...(o.cwd ? { cwd: o.cwd } : {}),
      ...(o.env ? { env: o.env } : {}),
      ...(o.timeout ? { timeout: o.timeout } : {}),
      window: { maxBytes: o.maxBytes, maxLines: o.maxLines, minIntervalMs: 0, bytesPerSecond: Number.MAX_SAFE_INTEGER },
      onOutput: (text, _ctx, info) => {
        // skipped：之前的输出（含已收到的块）都在窗口外，块里是省略之后的全部
        if (info.skipped) {
          out = "";
          skipped = true;
        }
        out += text;
        if (out.length > o.maxBytes * 4) {
          const t = tailOf(out, o.maxBytes, o.maxLines);
          out = t.text;
          skipped ||= t.truncated;
        }
      },
    },
    context,
  );
  if (!r.ok) return r;
  const t = tailOf(out, o.maxBytes, o.maxLines);
  return ok({ exitCode: r.value.exitCode, output: t.text, truncated: skipped || t.truncated, ...(r.value.spillPath ? { spillPath: r.value.spillPath } : {}) });
}

/** 文本的尾部：最多 maxLines 行（末尾换行不算新的一行）、maxBytes 字节；按字节截时从下一个整行开始 */
export function tailOf(text: string, maxBytes: number, maxLines: number): { text: string; truncated: boolean } {
  let cut = 0;
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  let seen = 0;
  for (let i = body.lastIndexOf("\n"); i !== -1; i = i > 0 ? body.lastIndexOf("\n", i - 1) : -1) {
    if (++seen === maxLines) {
      cut = i + 1;
      break;
    }
  }
  // cutForBytes 停在让尾部刚好超出的那个字符上；跳过它，尾部就不超过 maxBytes
  let byBytes = cutForBytes(text, maxBytes);
  if (byBytes > 0 || utf8Bytes(text) > maxBytes) {
    const c = text.charCodeAt(byBytes);
    byBytes += c >= 0xd800 && c <= 0xdbff ? 2 : 1;
  }
  if (byBytes > cut) {
    const nl = text[byBytes - 1] === "\n" ? byBytes - 1 : text.indexOf("\n", byBytes);
    cut = nl === -1 || nl + 1 >= text.length ? byBytes : nl + 1;
  }
  return { text: text.slice(cut), truncated: cut > 0 };
}

type OutputPiece = { stream: "stdout" | "stderr"; text: string; omitted?: Omitted };
const utf8Bytes = (s: string) => Buffer.byteLength(s, "utf8");
const newlineCount = (s: string) => {
  let n = 0;
  for (let i = s.indexOf("\n"); i !== -1; i = s.indexOf("\n", i + 1)) n++;
  return n;
};

/**
 * 把一次命令的输出按调用方的窗口交付给 onOutput。
 * 没有 window：每个流各交付一次（服务端截掉的头部不报告）。有 window：只保留窗口加一行 / 一字节的尾部，前面的
 * （含服务端已截掉的）计入 skipped，作为一个块交付，stream 取块里最后一个流——与接口对 skipped 的约定一致：
 * 块里的内容比窗口多至少一字节或一行，因此丢掉的部分不可能落在调用方保留的尾部里。
 */
export function deliverOutput(pieces: OutputPiece[], window: ShellOutputWindow | undefined, emit: (text: string, info: { stream: "stdout" | "stderr"; skipped?: ShellOutputSkip }) => void): void {
  const present = pieces.filter((p) => p.text.length > 0 || (p.omitted?.bytes ?? 0) > 0);
  if (!window) {
    for (const p of present) if (p.text) emit(p.text, { stream: p.stream });
    return;
  }
  // 最后一次服务端截断（及其之前的全部输出）算作 skipped
  let start = 0;
  present.forEach((p, i) => {
    if ((p.omitted?.bytes ?? 0) > 0) start = i;
  });
  const skipped: ShellOutputSkip = { bytes: 0, newlines: 0, endsWithNewline: false };
  present.slice(0, start).forEach((p) => {
    skipped.bytes += (p.omitted?.bytes ?? 0) + utf8Bytes(p.text);
    skipped.newlines += (p.omitted?.newlines ?? 0) + newlineCount(p.text);
  });
  const lastOmit = present[start]?.omitted;
  if (lastOmit && lastOmit.bytes > 0) {
    skipped.bytes += lastOmit.bytes;
    skipped.newlines += lastOmit.newlines;
    skipped.endsWithNewline = !!lastOmit.endsWithNewline;
  }
  const rest = present.slice(start);
  const after = rest.map((p) => p.text).join("");
  // 窗口之外的头部：调用方只留字节与行数两个上限里更短的那段尾部；从先越界的那个上限再多留一字节 / 一行处切
  const cut = Math.max(cutForBytes(after, window.maxBytes), cutForLines(after, window.maxLines));
  if (cut > 0) {
    const dropped = after.slice(0, cut);
    skipped.bytes += utf8Bytes(dropped);
    skipped.newlines += newlineCount(dropped);
    skipped.endsWithNewline = dropped.endsWith("\n");
  }
  if (skipped.bytes === 0) {
    for (const p of rest) if (p.text) emit(p.text, { stream: p.stream });
    return;
  }
  const kept = after.slice(cut);
  // 块的 stream：保留部分里最后一个有内容的流
  let offset = 0;
  let stream: "stdout" | "stderr" = rest.at(-1)?.stream ?? "stdout";
  for (const p of rest) {
    const end = offset + p.text.length;
    if (p.text.length && end > cut) stream = p.stream;
    offset = end;
  }
  emit(kept, { stream, skipped });
}

/** 从哪个字符开始，尾部的 UTF-8 字节数刚好超过 maxBytes（不超过时为 0） */
function cutForBytes(s: string, maxBytes: number): number {
  let bytes = 0;
  for (let i = s.length; i > 0; ) {
    const c = s.charCodeAt(i - 1);
    const pair = c >= 0xdc00 && c <= 0xdfff && i >= 2 && s.charCodeAt(i - 2) >= 0xd800 && s.charCodeAt(i - 2) <= 0xdbff;
    bytes += pair ? 4 : c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
    i -= pair ? 2 : 1;
    if (bytes > maxBytes) return i;
  }
  return 0;
}

/** 从哪个字符开始，尾部刚好含 maxLines + 1 个换行（不够时为 0） */
function cutForLines(s: string, maxLines: number): number {
  let seen = 0;
  for (let i = s.lastIndexOf("\n"); i !== -1; i = i > 0 ? s.lastIndexOf("\n", i - 1) : -1) {
    seen++;
    if (seen === maxLines + 2) return i + 1;
  }
  return 0;
}

function textLineReader(text: string, path?: string): TextLineReader {
  let pos = 0;
  let closed = false;
  return {
    async readLine(context: Context) {
      if (context.abortSignal?.aborted) return err(abortedError(path));
      if (closed) return err(new FileError("invalid", "逐行读取器已关闭", path));
      if (pos >= text.length) return ok(undefined);
      const nl = text.indexOf("\n", pos);
      const line = nl === -1 ? text.slice(pos) : text.slice(pos, nl);
      pos = nl === -1 ? text.length : nl + 1;
      return ok({ text: line, terminated: nl !== -1 });
    },
    async close() {
      closed = true;
    },
  };
}

function contentBody(content: string | Uint8Array): Record<string, unknown> {
  return typeof content === "string" ? { content } : { base64: Buffer.from(content).toString("base64") };
}

function toFileInfo(v: any): FileInfo {
  const kind = v?.kind === "directory" || v?.kind === "symlink" ? v.kind : "file";
  return { name: String(v?.name ?? ""), path: String(v?.path ?? ""), kind, size: Number(v?.size ?? 0), mtimeMs: Number(v?.mtimeMs ?? 0) };
}
