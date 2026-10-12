// 沙箱即 ExecutionEnv（spec §4 Phase 9）：用平台执行服务（sandbox/cloudflare-executor 桥接 Worker）的 /env/* 协议
// （docs/SANDBOX.md）实现 pi-agent-core 的 ExecutionEnv。harness 内置的 bash / read / write / edit 工具与 loadSkills 只认这个接口——实现了它，
// 模型的每一次文件读写与命令都落在租户自己的沙箱里，Kumi 主进程永远不执行模型给出的命令。
//
// 约定：
//   - 每个方法一次 HTTP 往返，全部经 safeFetch（受控网络出口，私网地址需显式放行）。
//   - 绝不 throw：网络错误、非 2xx、协议错误统统映射成 FileError / ExecutionError 返回（接口的硬性要求）。
//   - exec 的输出由服务端按 maxOutputBytes 截尾后回传；这里再用 truncateTail 得到 harness 的 truncation
//     元数据，并通过 onUpdate 一次性 replace 交付（bash 工具就是从 onUpdate 拿文本的）。
import {
  ExecutionError,
  FileError,
  err,
  ok,
  truncateTail,
  type Context,
  type ExecutionEnv,
  type FileErrorCode,
  type FileInfo,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
} from "@earendil-works/pi-agent-core";
import { readLimited, safeFetch } from "../network";
import { textLineReaderFromText, type TextLineReader } from "./filesystem";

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
type ProtocolResult<T> = { ok: true; value: T } | { ok: false; error: FsErrorJson };

const FILE_CODES = new Set<FileErrorCode>(["aborted", "not_found", "permission_denied", "not_directory", "is_directory", "invalid", "not_supported", "unknown"]);
const fileCode = (c: string | undefined): FileErrorCode => (FILE_CODES.has(c as FileErrorCode) ? (c as FileErrorCode) : "unknown");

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
  cwd: string;
  readonly envId: string;
  private readonly baseUrl: string;
  private readonly token?: string;

  constructor(o: SandboxEnvOptions) {
    this.baseUrl = o.baseUrl;
    this.token = o.token;
    this.envId = o.envId;
    this.cwd = o.cwd;
  }

  /** 一次协议往返。抛出的只会是 FileError（网络 / 非 2xx / 中止），调用方统一 catch 成 Result。 */
  private async post<T>(path: string, body: Record<string, unknown>, context: Context, timeoutMs?: number): Promise<ProtocolResult<T>> {
    if (context.abortSignal?.aborted) throw new FileError("aborted", "操作已中止");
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
      if (context.abortSignal?.aborted || (e as Error)?.name === "AbortError") throw new FileError("aborted", "操作已中止");
      throw new FileError("unknown", `执行服务不可达：${(e as Error)?.message ?? e}`);
    }
    let json: any;
    try {
      json = await readJsonLimited(r);
    } catch (e) {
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
  /** 逐行读取（pi 0.99 起的接口要求）：沙箱里不放会话 JSONL，读整个文件后按行交付即可 */
  async openTextLineReader(path: string, context: Context): Promise<Result<TextLineReader, FileError>> {
    const r = await this.readTextFile(path, context);
    return r.ok ? ok(textLineReaderFromText(r.value, path)) : err(r.error);
  }
  readTextLines(path: string, options: { maxLines?: number } | undefined, context: Context) {
    return this.fs<string[]>("readLines", path, { maxLines: options?.maxLines }, context, (v) => (Array.isArray(v) ? v.map(String) : []));
  }
  readBinaryFile(path: string, context: Context) {
    return this.fs<Uint8Array>("readBinary", path, {}, context, (v) => new Uint8Array(Buffer.from(String(v ?? ""), "base64")));
  }
  writeFile(path: string, content: string | Uint8Array, context: Context) {
    return this.fs<void>("write", path, contentBody(content), context, () => undefined);
  }
  appendFile(path: string, content: string | Uint8Array, context: Context) {
    return this.fs<void>("append", path, contentBody(content), context, () => undefined);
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

  async exec(command: string, options: ShellExecOptions | undefined, context: Context): Promise<Result<ShellExecResult, ExecutionError>> {
    const limits = options?.capture?.limits;
    const maxBytes = limits?.maxBytes ?? 50 * 1024;
    const maxLines = limits?.maxLines ?? 2000;
    // 没给 timeout 用默认 600s，模型给的夹到上限；执行服务与 HTTP 两头都按它来
    const timeoutMs = execTimeoutMs(options?.timeout);
    try {
      const r = await this.post<{ exitCode: number; stdout: string; stderr: string; truncated: boolean }>(
        "/env/exec",
        {
          command,
          ...(options?.cwd ? { cwd: options.cwd } : {}),
          ...(options?.env ? { env: options.env } : {}),
          timeout: timeoutMs / 1000,
          // 服务端截尾略宽于 harness 的字节上限，行数截断在这里做
          maxOutputBytes: maxBytes * 2,
        },
        context,
        // 命令允许跑多久，HTTP 就等多久（再加 30s 余量）
        timeoutMs + 30_000,
      );
      if (!r.ok) {
        const code = r.error?.code;
        return err(new ExecutionError(code === "timeout" || code === "aborted" || code === "spawn_error" ? code : "unknown", r.error?.message ?? "命令执行失败"));
      }
      const combined = String(r.value.stdout ?? "") + String(r.value.stderr ?? "");
      const t = truncateTail(combined, { maxBytes, maxLines });
      const { content, ...truncation } = t;
      if (r.value.truncated) truncation.truncated = true;
      options?.onUpdate?.({ kind: "replace", output: { text: content, truncation } }, context);
      return ok({ exitCode: Number(r.value.exitCode ?? 1), truncation });
    } catch (e) {
      const fe = e instanceof FileError ? e : undefined;
      return err(new ExecutionError(fe?.code === "aborted" ? "aborted" : "unknown", fe?.message ?? String((e as Error)?.message ?? e)));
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

  /** 接口要求的资源释放：best-effort、不抛。真正关闭沙箱用 close()（运行结束时由 wiring 调）。 */
  async cleanup(_context: Context): Promise<void> {}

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

function contentBody(content: string | Uint8Array): Record<string, unknown> {
  return typeof content === "string" ? { content } : { base64: Buffer.from(content).toString("base64") };
}

function toFileInfo(v: any): FileInfo {
  const kind = v?.kind === "directory" || v?.kind === "symlink" ? v.kind : "file";
  return { name: String(v?.name ?? ""), path: String(v?.path ?? ""), kind, size: Number(v?.size ?? 0), mtimeMs: Number(v?.mtimeMs ?? 0) };
}
