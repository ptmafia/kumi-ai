// 内置 E2B 模式（用户反馈：独立执行服务进程太麻烦）：Studio 主进程直接用 e2b SDK 的 Sandbox 实现
// pi-agent-core 的 ExecutionEnv，工作空间只需填一把 E2B API Key。
//
// 结构：
//   - E2bSandboxLike / E2bBackend：对 e2b SDK 2.x 的最小接口抽象。真实后端 realE2bBackend() 懒加载 "e2b"
//     包；测试用 tests/helpers/fake-e2b.ts（临时目录 + bash）验证全部映射逻辑——本机没有 E2B 账号。
//   - E2bExecutionEnv：ExecutionEnv 的"绝不 throw"契约，错误映射到 FileError / ExecutionError；
//     files API 没有的操作（append / canonical / temp*）用沙箱内 shell 补齐（与 sandbox/e2b-executor 一致）。
//   - E2bSandboxPool：按 key（workspaceId/sessionId）复用沙箱，运行结束只释放句柄，空闲 idleMs 后 kill。
//
// 出站说明：e2b SDK 走自己的 HTTPS 客户端到 E2B 官方 API，不经 safeFetch；目标域名固定、凭据是租户自己的
// key（工作空间密钥），与"所有租户可配置 URL 都走 safeFetch"的约束不冲突（这里没有租户可配置的 URL）。
import {
  ExecutionError,
  FileError,
  err,
  ok,
  truncateTail,
  type Context,
  type ExecutionEnv,
  type FileInfo,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
} from "@earendil-works/pi-agent-core";

export type E2bEntryInfo = { name: string; path: string; type: string; size?: number; modifiedTime?: Date | string | number };
export interface E2bSandboxLike {
  readonly sandboxId: string;
  files: {
    read(path: string, opts?: { format?: "text" | "bytes" }): Promise<any>;
    write(path: string, data: string | Uint8Array): Promise<unknown>;
    list(path: string): Promise<E2bEntryInfo[]>;
    getInfo(path: string): Promise<E2bEntryInfo>;
    remove(path: string): Promise<unknown>;
    exists(path: string): Promise<boolean>;
    makeDir(path: string): Promise<unknown>;
    rename(from: string, to: string): Promise<unknown>;
  };
  commands: {
    run(cmd: string, opts?: { cwd?: string; envs?: Record<string, string>; timeoutMs?: number; background?: false }): Promise<{ exitCode: number; stdout: string; stderr: string }>;
    /** 后台启动：拿到句柄，运行被中止时可以 kill 掉沙箱里的进程（前台 run 断开连接并不会杀进程） */
    run(cmd: string, opts: { cwd?: string; envs?: Record<string, string>; timeoutMs?: number; background: true }): Promise<E2bCommandHandle>;
  };
  setTimeout(ms: number): Promise<unknown>;
  kill(): Promise<unknown>;
  /** E2B 给沙箱里某个端口分配的公网主机名（<port>-<sandboxId>.e2b.app） */
  getHost?(port: number): string;
}
export interface E2bCommandHandle {
  wait(): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  kill(): Promise<boolean>;
}
export interface E2bBackend {
  create(template: string, opts: { timeoutMs: number }): Promise<E2bSandboxLike>;
  /** 按 id 重连已有沙箱（任意实例都能连；沙箱已不存在时抛 not found） */
  connect?(sandboxId: string, opts: { timeoutMs: number }): Promise<E2bSandboxLike>;
  /** 按 id 销毁沙箱（本实例没有句柄时用，例如删除会话） */
  kill?(sandboxId: string): Promise<unknown>;
  isNotFound(e: unknown): boolean;
  isCommandExit(e: unknown): e is { exitCode: number; stdout: string; stderr: string };
  isTimeout(e: unknown): boolean;
  /** 沙箱里某个端口的公网预览地址（以 / 结尾）；后端不支持时为空 */
  publicUrl?(sandbox: E2bSandboxLike, port: number): string | undefined;
}

export const E2B_HOME = "/home/user";
export const E2B_DEFAULT_TEMPLATE = "base";
/** 沙箱空闲多久后回收（同时作为 E2B 侧存活上限，每次使用续期） */
export const E2B_IDLE_MS = Math.max(30_000, Number(process.env.E2B_IDLE_MS) || 10 * 60_000);
const COMMAND_TIMEOUT_MS = 60_000;
/** bash 工具没给 timeout 时的默认上限：写代码要装依赖、编译、跑测试，60 秒不够。E2B / 自建执行服务 / Cloudflare 共用 */
export const E2B_EXEC_DEFAULT_TIMEOUT_MS = Math.max(
  60_000,
  Number(process.env.E2B_EXEC_DEFAULT_TIMEOUT_MS || process.env.E2B_EXEC_TIMEOUT_MS) || 600_000,
);
/** 模型给的 timeout 上限（默认 15 分钟）：防止一个离谱的 timeout 把沙箱续命几个小时 */
export const EXEC_MAX_TIMEOUT_MS = Math.max(E2B_EXEC_DEFAULT_TIMEOUT_MS, Number(process.env.SANDBOX_EXEC_MAX_TIMEOUT_MS) || 15 * 60_000);
/** 命令超时（毫秒）：没给（或非法）用默认值，给了按秒换算并夹到 [1s, 上限] */
export function execTimeoutMs(seconds: number | undefined): number {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return E2B_EXEC_DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(n * 1000), 1000), EXEC_MAX_TIMEOUT_MS);
}

/** 真实后端：懒加载 e2b 包（只有配置了内置 E2B 的工作空间才会用到）。 */
export function realE2bBackend(apiKey: string): E2bBackend {
  let mod: Promise<any> | undefined;
  const load = () => (mod ??= import("e2b"));
  return {
    async create(template, opts) {
      const { Sandbox } = await load();
      return (await Sandbox.create(template, { apiKey, timeoutMs: opts.timeoutMs })) as E2bSandboxLike;
    },
    async connect(sandboxId, opts) {
      const { Sandbox } = await load();
      return (await Sandbox.connect(sandboxId, { apiKey, timeoutMs: opts.timeoutMs })) as E2bSandboxLike;
    },
    async kill(sandboxId) {
      const { Sandbox } = await load();
      return Sandbox.kill(sandboxId, { apiKey });
    },
    // SandboxNotFoundError / FileNotFoundError 都继承 NotFoundError
    isNotFound: (e) => /NotFoundError$/.test(String((e as any)?.name ?? "")) || /does not exist|not found/i.test(String((e as any)?.message ?? "")),
    isCommandExit: (e): e is { exitCode: number; stdout: string; stderr: string } =>
      (e as any)?.name === "CommandExitError" || (typeof (e as any)?.exitCode === "number" && typeof (e as any)?.stdout === "string"),
    isTimeout: (e) => (e as any)?.name === "TimeoutError" || /timed? ?out/i.test(String((e as any)?.message ?? "")),
    publicUrl: (sandbox, port) => (sandbox.getHost ? `https://${sandbox.getHost(port)}/` : undefined),
  };
}

const sq = (s: string) => `'${String(s).replaceAll("'", `'\\''`)}'`;
const absIn = (p: string) => {
  const raw = p.startsWith("/") ? p : `${E2B_HOME}/${p.replace(/^\.\//, "")}`;
  // 纯字符串规范化：去掉 . / .. / 重复斜杠（不需要沙箱往返）
  const parts: string[] = [];
  for (const seg of raw.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return "/" + parts.join("/");
};
const kindOf = (t: string): FileInfo["kind"] => (t === "dir" || t === "directory" ? "directory" : t === "symlink" ? "symlink" : "file");
const infoOf = (i: E2bEntryInfo): FileInfo => ({
  name: i.name,
  path: i.path,
  kind: kindOf(i.type),
  size: Number(i.size ?? 0),
  mtimeMs: i.modifiedTime ? new Date(i.modifiedTime).getTime() : 0,
});

export class E2bExecutionEnv implements ExecutionEnv {
  cwd = E2B_HOME;
  /** 沙箱至少要活到这个时刻（正在跑的命令的超时 + 余量）；续期时不能把它缩短 */
  aliveUntil = 0;
  constructor(
    readonly sandbox: E2bSandboxLike,
    private readonly backend: E2bBackend,
    private readonly touch: () => void = () => {},
    private readonly onClose: () => Promise<void> = async () => {},
  ) {}
  /** 运行结束调用：只释放句柄（沙箱留给同一会话的下一次运行），与 SandboxExecutionEnv.close 同名同义 */
  async close(): Promise<void> {
    await this.onClose();
  }
  get sandboxId() {
    return this.sandbox.sandboxId;
  }
  /** 沙箱里某个端口的公网预览地址（E2B 才有；以 / 结尾） */
  publicUrl(port: number): string | undefined {
    return this.backend.publicUrl?.(this.sandbox, port);
  }
  /** 与 SandboxExecutionEnv.exposePort 同一接口：端口的公网预览地址 */
  async exposePort(port: number, _context?: Context): Promise<string | undefined> {
    return this.publicUrl(port);
  }
  /** 有人在看预览：续期沙箱、刷新空闲时间 */
  async keepAlive(ms: number): Promise<void> {
    this.touch();
    await this.sandbox.setTimeout(ms).catch(() => undefined);
  }

  private toFileError(e: unknown, path?: string): FileError {
    if (e instanceof FileError) return e;
    const m = String((e as any)?.message ?? e);
    if (this.backend.isNotFound(e)) return new FileError("not_found", m, path);
    if (/permission denied/i.test(m)) return new FileError("permission_denied", m, path);
    if (/not a directory/i.test(m)) return new FileError("not_directory", m, path);
    if (/is a directory/i.test(m)) return new FileError("is_directory", m, path);
    return new FileError("unknown", m, path);
  }
  private async fs<T>(path: string | undefined, context: Context, fn: () => Promise<T>): Promise<Result<T, FileError>> {
    if (context.abortSignal?.aborted) return err(new FileError("aborted", "操作已中止", path));
    this.touch();
    try {
      return ok(await fn());
    } catch (e) {
      return err(this.toFileError(e, path));
    }
  }
  /** 沙箱内 shell 补齐 files API 没有的操作 */
  private async sh(cmd: string) {
    try {
      return await this.sandbox.commands.run(cmd, { cwd: E2B_HOME, timeoutMs: COMMAND_TIMEOUT_MS });
    } catch (e) {
      if (this.backend.isCommandExit(e)) return { exitCode: e.exitCode, stdout: e.stdout, stderr: e.stderr };
      throw e;
    }
  }

  absolutePath(path: string, context: Context) {
    return this.fs(path, context, async () => absIn(path));
  }
  joinPath(parts: string[], context: Context) {
    return this.fs(undefined, context, async () => absIn(parts.join("/")));
  }
  readTextFile(path: string, context: Context) {
    return this.fs(path, context, async () => String(await this.sandbox.files.read(absIn(path), { format: "text" })));
  }
  readTextLines(path: string, options: { maxLines?: number } | undefined, context: Context) {
    return this.fs(path, context, async () => {
      const lines = String(await this.sandbox.files.read(absIn(path), { format: "text" })).split("\n");
      if (lines.at(-1) === "") lines.pop();
      return typeof options?.maxLines === "number" ? lines.slice(0, options.maxLines) : lines;
    });
  }
  readBinaryFile(path: string, context: Context) {
    return this.fs(path, context, async () => new Uint8Array(await this.sandbox.files.read(absIn(path), { format: "bytes" })));
  }
  writeFile(path: string, content: string | Uint8Array, context: Context) {
    return this.fs<void>(path, context, async () => {
      await this.sandbox.files.write(absIn(path), content);
    });
  }
  appendFile(path: string, content: string | Uint8Array, context: Context) {
    return this.fs<void>(path, context, async () => {
      const p = absIn(path);
      const b64 = Buffer.from(typeof content === "string" ? Buffer.from(content, "utf8") : content).toString("base64");
      const r = await this.sh(`mkdir -p "$(dirname ${sq(p)})" && printf %s ${sq(b64)} | base64 -d >> ${sq(p)}`);
      if (r.exitCode !== 0) throw new FileError("unknown", r.stderr || "append 失败", p);
    });
  }
  renameFile(sourcePath: string, destinationPath: string, context: Context) {
    return this.fs<void>(sourcePath, context, async () => {
      await this.sandbox.files.rename(absIn(sourcePath), absIn(destinationPath));
    });
  }
  fileInfo(path: string, context: Context) {
    return this.fs(path, context, async () => infoOf(await this.sandbox.files.getInfo(absIn(path))));
  }
  listDir(path: string, context: Context) {
    return this.fs(path, context, async () => (await this.sandbox.files.list(absIn(path))).map(infoOf));
  }
  canonicalPath(path: string, context: Context) {
    return this.fs(path, context, async () => {
      const r = await this.sh(`readlink -f ${sq(absIn(path))}`);
      if (r.exitCode !== 0 || !r.stdout.trim()) throw new FileError("not_found", r.stderr || "无法解析路径", path);
      return r.stdout.trim();
    });
  }
  exists(path: string, context: Context) {
    return this.fs(path, context, async () => (await this.sandbox.files.exists(absIn(path))) === true);
  }
  createDir(path: string, _options: { recursive?: boolean } | undefined, context: Context) {
    return this.fs<void>(path, context, async () => {
      await this.sandbox.files.makeDir(absIn(path));
    });
  }
  remove(path: string, options: { recursive?: boolean; force?: boolean } | undefined, context: Context) {
    return this.fs<void>(path, context, async () => {
      const p = absIn(path);
      if (!(await this.sandbox.files.exists(p))) {
        if (options?.force) return;
        throw new FileError("not_found", "不存在", p);
      }
      if (!options?.recursive) {
        const info = await this.sandbox.files.getInfo(p);
        if (kindOf(info.type) === "directory") {
          const r = await this.sh(`rmdir ${sq(p)}`);
          if (r.exitCode !== 0) throw new FileError("invalid", r.stderr.trim() || "目录非空", p);
          return;
        }
      }
      await this.sandbox.files.remove(p);
    });
  }
  createTempDir(prefix: string | undefined, context: Context) {
    return this.fs(undefined, context, async () => {
      const r = await this.sh(`mktemp -d ${sq(`/tmp/${prefix ?? "tmp-"}XXXXXX`)}`);
      if (r.exitCode !== 0) throw new FileError("unknown", r.stderr);
      return r.stdout.trim();
    });
  }
  createTempFile(options: { prefix?: string; suffix?: string } | undefined, context: Context) {
    return this.fs(undefined, context, async () => {
      const r = await this.sh(`mktemp ${sq(`/tmp/${options?.prefix ?? ""}XXXXXX${options?.suffix ?? ""}`)}`);
      if (r.exitCode !== 0) throw new FileError("unknown", r.stderr);
      return r.stdout.trim();
    });
  }

  async exec(command: string, options: ShellExecOptions | undefined, context: Context): Promise<Result<ShellExecResult, ExecutionError>> {
    if (context.abortSignal?.aborted) return err(new ExecutionError("aborted", "操作已中止"));
    this.touch();
    const limits = options?.capture?.limits;
    const maxBytes = limits?.maxBytes ?? 50 * 1024;
    const maxLines = limits?.maxLines ?? 2000;
    const envs = options?.env ? Object.fromEntries(Object.entries(options.env).map(([k, v]) => [k, String(v)])) : undefined;
    let r: { exitCode: number; stdout: string; stderr: string };
    // 模型给的 timeout 夹到上限；没给用统一默认值（与自建执行服务 / Cloudflare 一致）
    const timeoutMs = execTimeoutMs(options?.timeout);
    // 沙箱寿命要覆盖这条命令（E2B 到时会直接销毁沙箱）；空闲回收按池的 lastUsed 另算
    this.aliveUntil = Math.max(this.aliveUntil, Date.now() + timeoutMs + 60_000);
    await this.sandbox.setTimeout(timeoutMs + 60_000).catch(() => undefined);
    const signal = context.abortSignal;
    let onAbort: (() => void) | undefined;
    try {
      // 后台启动 + 等结果：运行被中止时 kill 掉沙箱里的进程并立即返回，而不是空等到命令超时
      const handle = await this.sandbox.commands.run(command, {
        cwd: options?.cwd ? absIn(options.cwd) : E2B_HOME,
        ...(envs ? { envs } : {}),
        timeoutMs,
        background: true,
      });
      const aborted = new Promise<"aborted">((resolve) => {
        onAbort = () => {
          void handle.kill().catch(() => false);
          resolve("aborted");
        };
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
      });
      const waited = handle.wait();
      waited.catch(() => undefined);
      const out = await Promise.race([waited, aborted]);
      if (out === "aborted") return err(new ExecutionError("aborted", "操作已中止"));
      r = out;
    } catch (e) {
      if (signal?.aborted) return err(new ExecutionError("aborted", "操作已中止"));
      if (this.backend.isCommandExit(e)) r = { exitCode: e.exitCode, stdout: e.stdout, stderr: e.stderr };
      else if (this.backend.isTimeout(e)) return err(new ExecutionError("timeout", String((e as Error)?.message ?? "命令超时")));
      else return err(new ExecutionError("unknown", String((e as Error)?.message ?? e)));
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
    const t = truncateTail(String(r.stdout ?? "") + String(r.stderr ?? ""), { maxBytes, maxLines });
    const { content, ...truncation } = t;
    options?.onUpdate?.({ kind: "replace", output: { text: content, truncation } }, context);
    return ok({ exitCode: Number(r.exitCode ?? 1), truncation });
  }

  async cleanup(_context: Context): Promise<void> {}
}

/**
 * 沙箱 id 的持久化（会话沙箱落库，见 sandbox.ts）：有它时沙箱可以跨实例 / 跨重启重连，
 * 停机与空闲回收只释放本地句柄，沙箱本身由 E2B 的空闲超时回收。
 */
export type E2bSandboxStore = {
  load(key: string): Promise<string | undefined>;
  save(key: string, sandboxId: string): Promise<void>;
  remove(key: string): Promise<void>;
};
type PoolEntry = { env: E2bExecutionEnv; lastUsed: number; lastRefresh: number; persisted: boolean };

/** 按 key 复用沙箱：acquire 复用 / 重连 / 新建并续期；release 只释放句柄；sweep 回收空闲的；closeAll 全部 kill；releaseAll 停机用。 */
export class E2bSandboxPool {
  private readonly entries = new Map<string, PoolEntry>();
  private readonly pending = new Map<string, Promise<E2bExecutionEnv>>();
  constructor(
    private readonly backend: E2bBackend,
    private readonly o: { template: string; idleMs: number; store?: E2bSandboxStore; refreshEveryMs?: number },
  ) {}

  /** E2B 侧续期：至少 idleMs，且不短于正在跑的命令需要的时长 */
  private async refresh(entry: PoolEntry): Promise<void> {
    entry.lastRefresh = Date.now();
    await entry.env.sandbox.setTimeout(Math.max(this.o.idleMs, entry.env.aliveUntil - Date.now()));
  }

  async acquire(key: string): Promise<E2bExecutionEnv> {
    const existing = this.entries.get(key);
    if (existing) {
      existing.lastUsed = Date.now();
      let alive = true;
      try {
        await this.refresh(existing);
      } catch (e) {
        // E2B 已经销毁了它（空闲超时、手动 kill）：不能把死沙箱交出去
        if (this.backend.isNotFound(e)) alive = false;
      }
      // 另一个实例之后为这个 key 换过沙箱（落库的 id 变了）：本地句柄已过时
      if (alive && existing.persisted && this.o.store) {
        const stored = await this.o.store.load(key).catch(() => existing.env.sandboxId);
        if (stored !== existing.env.sandboxId) alive = false;
      }
      if (alive) return existing.env;
      this.entries.delete(key);
    }
    // 并发 acquire 同一 key 只建一个（终审 M7）
    const inflight = this.pending.get(key);
    if (inflight) return inflight;
    const p = (async () => {
      let sandbox: E2bSandboxLike | undefined;
      let persisted = false;
      // 先重连落库的沙箱（部署 / 换实例后接着用同一个沙箱，文件与开发服务器都还在）
      const stored = this.o.store && this.backend.connect ? await this.o.store.load(key).catch(() => undefined) : undefined;
      if (stored) {
        try {
          sandbox = await this.backend.connect!(stored, { timeoutMs: this.o.idleMs });
          persisted = true;
        } catch (e) {
          if (!this.backend.isNotFound(e)) console.warn(`[e2b] 重连沙箱 ${stored} 失败，改为新建：` + (e instanceof Error ? e.message : String(e)));
        }
      }
      if (!sandbox) {
        sandbox = await this.backend.create(this.o.template || E2B_DEFAULT_TEMPLATE, { timeoutMs: this.o.idleMs });
        if (this.o.store) {
          try {
            await this.o.store.save(key, sandbox.sandboxId);
            persisted = true;
          } catch (e) {
            // 落库失败只影响跨实例重连；这个沙箱按未落库处理（停机时 kill，不留无主沙箱）
            console.warn(`[e2b] 沙箱 ${sandbox.sandboxId} 落库失败：` + (e instanceof Error ? e.message : String(e)));
          }
        }
      }
      const entry: PoolEntry = { env: undefined as unknown as E2bExecutionEnv, lastUsed: Date.now(), lastRefresh: Date.now(), persisted };
      const refreshEvery = this.o.refreshEveryMs ?? Math.min(30_000, this.o.idleMs / 4);
      entry.env = new E2bExecutionEnv(
        sandbox,
        this.backend,
        () => {
          entry.lastUsed = Date.now();
          // 文件操作也续期 E2B 侧的超时（节流），否则一直只读写文件的会话会被 E2B 到点销毁
          if (Date.now() - entry.lastRefresh >= refreshEvery) void this.refresh(entry).catch(() => undefined);
        },
        () => this.release(key),
      );
      this.entries.set(key, entry);
      return entry.env;
    })();
    this.pending.set(key, p);
    try {
      return await p;
    } finally {
      this.pending.delete(key);
    }
  }
  /** 运行结束：刷新使用时间并给 E2B 侧续期，沙箱留给同一会话的下一次运行 */
  async release(key: string): Promise<void> {
    const e = this.entries.get(key);
    if (!e) return;
    e.lastUsed = Date.now();
    await this.refresh(e).catch(() => undefined);
  }
  /** 销毁（kill）并删掉落库记录 */
  async destroy(key: string): Promise<void> {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    await e.env.sandbox.kill().catch(() => undefined);
    if (e.persisted) await this.o.store?.remove(key).catch(() => undefined);
  }
  /** 只丢本地句柄：落库的沙箱可能正被别的实例使用，由 E2B 的空闲超时回收 */
  private drop(key: string, e: PoolEntry): Promise<void> | void {
    if (!e.persisted) return this.destroy(key);
    this.entries.delete(key);
  }
  async sweep(): Promise<number> {
    const cutoff = Date.now() - this.o.idleMs;
    let n = 0;
    for (const [key, e] of [...this.entries]) {
      if (e.lastUsed < cutoff) {
        await this.drop(key, e);
        n++;
      }
    }
    return n;
  }
  async closeAll(): Promise<void> {
    for (const key of [...this.entries.keys()]) await this.destroy(key);
  }
  /** 停机：落库的沙箱只释放句柄（下次任意实例重连），没落库的 kill */
  async releaseAll(): Promise<void> {
    for (const [key, e] of [...this.entries]) await this.drop(key, e);
  }
  get size() {
    return this.entries.size;
  }
}
