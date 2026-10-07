/**
 * 假的 E2B 沙箱：用临时目录 + 本机 bash 模拟 e2b SDK 2.x 的 Sandbox 接口子集（files / commands /
 * setTimeout / kill），路径规则与 E2B 一致（/home/user 为家目录，绝对路径落到 root 下）。
 * 供 tests/studio-e2b-env.test.ts 在没有 E2B 账号时验证 E2bExecutionEnv 的映射逻辑。
 */
import { spawn } from "node:child_process";
import { mkdtempSync, promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename, resolve } from "node:path";
import type { E2bBackend, E2bSandboxLike, E2bEntryInfo } from "../../server/studio/e2b-env";

export class FakeNotFoundError extends Error {
  name = "NotFoundError";
}
export class FakeCommandExitError extends Error {
  name = "CommandExitError";
  constructor(readonly exitCode: number, readonly stdout: string, readonly stderr: string) {
    super(`exit ${exitCode}`);
  }
}
export class FakeTimeoutError extends Error {
  name = "TimeoutError";
}

export class FakeE2bSandbox implements E2bSandboxLike {
  readonly sandboxId: string;
  killed = false;
  timeoutCalls: number[] = [];
  constructor(readonly root: string, id: string) {
    this.sandboxId = id;
  }
  private host(p: string): string {
    const abs = p.startsWith("/") ? p : `/home/user/${p}`;
    return join(this.root, resolve("/", abs));
  }
  files = {
    read: async (path: string, opts?: { format?: string }): Promise<any> => {
      try {
        const buf = await fs.readFile(this.host(path));
        return opts?.format === "bytes" ? new Uint8Array(buf) : buf.toString("utf8");
      } catch (e: any) {
        if (e.code === "ENOENT") throw new FakeNotFoundError(`path '${path}' does not exist`);
        if (e.code === "EISDIR") throw new Error(`read ${path}: is a directory`);
        throw e;
      }
    },
    write: async (path: string, data: string | Uint8Array) => {
      await fs.mkdir(dirname(this.host(path)), { recursive: true });
      await fs.writeFile(this.host(path), data);
      return { path };
    },
    list: async (path: string): Promise<E2bEntryInfo[]> => {
      let names: string[];
      try {
        names = await fs.readdir(this.host(path));
      } catch (e: any) {
        if (e.code === "ENOENT") throw new FakeNotFoundError(`path '${path}' does not exist`);
        if (e.code === "ENOTDIR") throw new Error(`list ${path}: not a directory`);
        throw e;
      }
      const out: E2bEntryInfo[] = [];
      for (const n of names) out.push(await this.files.getInfo(`${path.replace(/\/$/, "")}/${n}`));
      return out;
    },
    getInfo: async (path: string): Promise<E2bEntryInfo> => {
      try {
        const st = await fs.lstat(this.host(path));
        return {
          name: basename(path),
          path: path.startsWith("/") ? path : `/home/user/${path}`,
          type: st.isDirectory() ? "dir" : st.isSymbolicLink() ? "symlink" : "file",
          size: st.size,
          modifiedTime: st.mtime,
        };
      } catch (e: any) {
        if (e.code === "ENOENT") throw new FakeNotFoundError(`path '${path}' does not exist`);
        throw e;
      }
    },
    remove: async (path: string) => {
      await fs.rm(this.host(path), { recursive: true, force: false }).catch((e: any) => {
        if (e.code === "ENOENT") throw new FakeNotFoundError(`path '${path}' does not exist`);
        throw e;
      });
    },
    exists: async (path: string) => {
      try {
        await fs.lstat(this.host(path));
        return true;
      } catch {
        return false;
      }
    },
    makeDir: async (path: string) => {
      await fs.mkdir(this.host(path), { recursive: true });
      return true;
    },
    rename: async (from: string, to: string) => {
      await fs.mkdir(dirname(this.host(to)), { recursive: true });
      await fs.rename(this.host(from), this.host(to)).catch((e: any) => {
        if (e.code === "ENOENT") throw new FakeNotFoundError(`path '${from}' does not exist`);
        throw e;
      });
      return { path: to };
    },
  };
  /** 后台命令被 kill 的次数（E2bExecutionEnv 响应中止信号的断言用） */
  killedCommands = 0;
  commands = {
    run: async (cmd: string, opts?: { cwd?: string; envs?: Record<string, string>; timeoutMs?: number; background?: boolean }): Promise<any> => {
      const cwd = this.host(opts?.cwd ?? "/home/user");
      await fs.mkdir(cwd, { recursive: true });
      await fs.mkdir(this.host("/tmp"), { recursive: true });
      // 假沙箱没有 chroot：把命令里的沙箱绝对路径改写成宿主机上的映射路径（仅测试用）
      const mapped = cmd.replaceAll("/home/user", this.host("/home/user")).replaceAll("/tmp/", this.host("/tmp") + "/");
      const child = spawn("bash", ["-c", mapped], { cwd, env: { PATH: process.env.PATH ?? "", HOME: this.host("/home/user"), ...(opts?.envs ?? {}) } });
      const done = new Promise<{ exitCode: number; stdout: string; stderr: string }>((res, rej) => {
        let out = "", err = "", timedOut = false;
        child.stdout.on("data", (c) => (out += c));
        child.stderr.on("data", (c) => (err += c));
        const t = opts?.timeoutMs ? setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, opts.timeoutMs) : undefined;
        child.on("close", (code) => {
          if (t) clearTimeout(t);
          if (timedOut) return rej(new FakeTimeoutError("command timed out"));
          if (code === 0) res({ exitCode: 0, stdout: out, stderr: err });
          else rej(new FakeCommandExitError(code ?? 1, out, err));
        });
      });
      if (!opts?.background) return done;
      return {
        wait: () => done,
        kill: async () => {
          this.killedCommands++;
          return child.kill("SIGKILL");
        },
      };
    },
  };
  async setTimeout(ms: number) {
    // 与 E2B 一致：已销毁的沙箱续期报 not found
    if (this.killed) throw new FakeNotFoundError(`sandbox ${this.sandboxId} not found`);
    this.timeoutCalls.push(ms);
  }
  async kill() {
    this.killed = true;
    return true;
  }
}

/** 假后端：每次 create 建一个新的临时目录沙箱；记录创建过的沙箱供断言。 */
export function fakeE2bBackend(): E2bBackend & { created: FakeE2bSandbox[] } {
  const created: FakeE2bSandbox[] = [];
  let n = 0;
  return {
    created,
    async create(_template, _opts) {
      const sb = new FakeE2bSandbox(mkdtempSync(join(tmpdir(), "fake-e2b-")), `sbx_${++n}`);
      created.push(sb);
      return sb;
    },
    async connect(sandboxId, _opts) {
      const sb = created.find((s) => s.sandboxId === sandboxId);
      if (!sb || sb.killed) throw new FakeNotFoundError(`sandbox ${sandboxId} not found`);
      return sb;
    },
    async kill(sandboxId) {
      const sb = created.find((s) => s.sandboxId === sandboxId);
      if (sb) sb.killed = true;
    },
    isNotFound: (e) => e instanceof FakeNotFoundError,
    isCommandExit: (e): e is { exitCode: number; stdout: string; stderr: string } => e instanceof FakeCommandExitError,
    isTimeout: (e) => e instanceof FakeTimeoutError,
    publicUrl: (_sandbox, port) => `http://127.0.0.1:${port}/`,
  };
}
