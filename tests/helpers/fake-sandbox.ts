/**
 * 测试用的平台执行服务替身：进程内 HTTP 服务，实现与 sandbox/cloudflare-executor 桥接 Worker 相同的 /env/* 协议
 * （工作目录 /workspace，绝对路径照常可用，/env/expose 给 http://127.0.0.1:<port>/）。
 * 每个沙箱（按 key）是一个临时目录，沙箱里的绝对路径都落到它下面；命令在宿主机 bash 里跑，命令里的沙箱绝对路径
 * （/workspace、/home/user、/tmp）改写成映射后的路径，输出里再改写回来（仅测试用，没有隔离）。
 *
 * startFakeSandbox() 会设置 CF_SANDBOX_URL / CF_SANDBOX_TOKEN（平台开通了执行服务）与本机放行，stop() 复原。
 * requests 记下收到的每个请求（路径与正文），给凭据核查之类的断言用。
 * 它实现的是旧版协议（R11 之前：exec 只认 command 字符串、不回报 omitted、不支持 spill；fs 没有 truncate / flush / scan），
 * 所以用它的测试同时覆盖了 server/engine/sandbox-env.ts 对还没重新部署的执行服务的自动降级。
 */
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, realpathSync, promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export const FAKE_HOME = "/workspace";
/** pkill 守卫：经 BASH_ENV 读入（不拼进命令行，见 execOp） */
const GUARD_FILE = ".fake-sandbox-guard.sh";
const GUARD = `pkill() { local p="\${@: -1}"; case "$p" in *"http.server "[0-9]*|*blocker.py*) command pkill -f "$p";; *) return 0;; esac; }\n`;
const SANDBOX_DIRS = /(?<![\w.~-])\/(workspace|home\/user|tmp)(?=[/'"\s;)|&>]|$)/g;

export type FakeSandbox = {
  url: string;
  token: string;
  /** 打开过的沙箱：key → 宿主机上的根目录 */
  roots: Map<string, string>;
  /** 收到的请求（不含鉴权头） */
  requests: { path: string; body: any }[];
  /** 下一次 /env/open 返回这个 HTTP 状态（模拟执行服务故障）；用一次就清掉 */
  failNextOpen?: number;
  /** 设了就让 /env/open 等它（模拟冷启动） */
  openGate?: Promise<void>;
  /** /env/expose 是否可用（默认可用） */
  expose: boolean;
  /** 沙箱里的绝对路径 → 宿主机路径 */
  hostPath(key: string, p: string): string;
  stop(): Promise<void>;
};

type Env = { root: string };

export async function startFakeSandbox(o: { token?: string; setEnv?: boolean } = {}): Promise<FakeSandbox> {
  const token = o.token ?? "fake-sandbox-token";
  const envs = new Map<string, Env>();
  const roots = new Map<string, string>();
  const requests: FakeSandbox["requests"] = [];
  const map = (root: string, p: unknown) => {
    const s = String(p ?? "");
    return join(root, resolve("/", s.startsWith("/") ? s : `${FAKE_HOME}/${s}`));
  };
  const unmap = (root: string, p: string) => (p.startsWith(root) ? p.slice(root.length) || "/" : p);
  const ok = (value?: unknown) => ({ ok: true, value: value === undefined ? null : value });
  const ferr = (e: any, path?: string) => {
    const code =
      e?.code === "ENOENT" ? "not_found" : e?.code === "EACCES" ? "permission_denied" : e?.code === "ENOTDIR" ? "not_directory" : e?.code === "EISDIR" ? "is_directory" : e?.code === "ENOTEMPTY" ? "invalid" : "unknown";
    return { ok: false, error: { code, message: String(e?.message ?? e), ...(path ? { path } : {}) } };
  };
  const info = async (root: string, host: string) => {
    const st = await fs.lstat(host);
    const kind = st.isDirectory() ? "directory" : st.isSymbolicLink() ? "symlink" : "file";
    return { name: basename(host), path: unmap(root, host), kind, size: st.size, mtimeMs: st.mtimeMs };
  };

  async function fsOp(root: string, b: any) {
    const path = b.path === undefined ? undefined : map(root, b.path);
    const shown = b.path === undefined ? undefined : unmap(root, path!);
    try {
      switch (b.op) {
        case "read":
          return ok(await fs.readFile(path!, "utf8"));
        case "readLines": {
          const lines = (await fs.readFile(path!, "utf8")).split("\n");
          if (lines.at(-1) === "") lines.pop();
          return ok(typeof b.maxLines === "number" ? lines.slice(0, b.maxLines) : lines);
        }
        case "readBinary":
          return ok((await fs.readFile(path!)).toString("base64"));
        case "write":
        case "append": {
          await fs.mkdir(dirname(path!), { recursive: true });
          const data = b.base64 !== undefined ? Buffer.from(String(b.base64), "base64") : Buffer.from(String(b.content ?? ""));
          if (b.op === "write") await fs.writeFile(path!, data);
          else await fs.appendFile(path!, data);
          return ok();
        }
        case "rename": {
          const to = map(root, b.to);
          await fs.mkdir(dirname(to), { recursive: true });
          await fs.rename(path!, to);
          return ok();
        }
        case "info":
          return ok(await info(root, path!));
        case "list": {
          const names = await fs.readdir(path!);
          return ok(await Promise.all(names.map((n) => info(root, join(path!, n)))));
        }
        case "exists":
          return ok(await fs.lstat(path!).then(() => true, () => false));
        case "mkdir":
          await fs.mkdir(path!, { recursive: b.recursive !== false });
          return ok();
        case "remove":
          await fs.rm(path!, { recursive: !!b.recursive, force: !!b.force });
          return ok();
        case "canonical":
          return ok(unmap(root, await fs.realpath(path!)));
        case "absolute":
          return ok(shown);
        case "join":
          return ok(unmap(root, map(root, (Array.isArray(b.parts) ? b.parts : []).map(String).join("/"))));
        case "tempDir": {
          await fs.mkdir(join(root, "tmp"), { recursive: true });
          return ok(unmap(root, await fs.mkdtemp(join(root, "tmp", String(b.prefix ?? "tmp-")))));
        }
        case "tempFile": {
          await fs.mkdir(join(root, "tmp"), { recursive: true });
          const p = join(root, "tmp", `${b.prefix ?? ""}${Math.random().toString(36).slice(2)}${b.suffix ?? ""}`);
          await fs.writeFile(p, "");
          return ok(unmap(root, p));
        }
        default:
          throw Object.assign(new Error(`未知的 fs 操作：${b.op}`), { status: 400 });
      }
    } catch (e: any) {
      if (e?.status) throw e;
      return ferr(e, shown);
    }
  }

  async function execOp(root: string, b: any) {
    if (typeof b.command !== "string" || !b.command) throw Object.assign(new Error("command 缺失"), { status: 400 });
    const cwd = b.cwd ? map(root, b.cwd) : join(root, FAKE_HOME);
    await fs.mkdir(cwd, { recursive: true });
    await fs.mkdir(join(root, "tmp"), { recursive: true });
    // 命令跑在宿主机上：pkill 只放行杀掉测试自己起的服务（http.server <随机端口>、blocker.py），别的模式（如 "npm run"）一律忽略，免得误杀宿主机进程。
    // 守卫写在文件里经 BASH_ENV 读入，不拼进命令行：放行的 pkill -f 按整条命令行匹配宿主机上所有进程，守卫原文要是在命令行里，
    // 别的测试文件里正在跑的替身命令也会被一起杀掉（exitCode 1、没有输出；tests/fake-sandbox-guard.test.ts）
    const guardFile = join(root, GUARD_FILE);
    const cmd = String(b.command).replace(SANDBOX_DIRS, (m) => join(root, m));
    const timeoutMs = b.timeout ? Number(b.timeout) * 1000 : 600_000;
    const max = Math.max(1, Number(b.maxOutputBytes) || 120 * 1024);
    return await new Promise((res) => {
      const child = spawn("bash", ["-c", cmd], {
        cwd,
        // 与容器一致：只有镜像里的基础环境变量 + 这次请求带的 env（Kumi 不传任何凭据）
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: join(root, FAKE_HOME), LANG: "C.UTF-8", ...(b.env && typeof b.env === "object" ? b.env : {}), BASH_ENV: guardFile },
        detached: true,
        // stdin 不能是管道：macOS 上 node 的管道是 socket，bash 会当成远程 shell 启动、不读 BASH_ENV（守卫就不生效了）
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      let timedOut = false;
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (err += c));
      const t = setTimeout(() => {
        timedOut = true;
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }, timeoutMs);
      child.on("close", (code) => {
        clearTimeout(t);
        if (timedOut) return res({ ok: false, error: { code: "timeout", message: `命令超时（${timeoutMs / 1000}s）` } });
        const back = (s: string) => s.split(root).join("");
        const tail = (s: string) => {
          const buf = Buffer.from(back(s));
          return buf.length <= max ? { text: buf.toString(), truncated: false } : { text: buf.subarray(buf.length - max).toString(), truncated: true };
        };
        const so = tail(out);
        const se = tail(err);
        res(ok({ exitCode: code ?? 1, stdout: so.text, stderr: se.text, truncated: so.truncated || se.truncated }));
      });
    });
  }

  const self: FakeSandbox = {
    url: "",
    token,
    roots,
    requests,
    expose: true,
    hostPath: (key, p) => map(roots.get(key) ?? "/nonexistent", p),
    stop: async () => undefined,
  };

  const server: Server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };
    try {
      if ((req.headers.authorization ?? "") !== `Bearer ${token}`) return send(401, { error: "认证失败" });
      let raw = "";
      for await (const c of req) raw += c;
      const body = raw ? JSON.parse(raw) : {};
      const path = new URL(req.url ?? "/", "http://x").pathname;
      requests.push({ path, body });
      if (path === "/env/open") {
        if (self.openGate) await self.openGate;
        if (self.failNextOpen) {
          const status = self.failNextOpen;
          self.failNextOpen = undefined;
          return send(status, { error: "模拟故障" });
        }
        const key = String(body.key ?? "");
        if (!key) return send(400, { error: "key 非法" });
        let root = roots.get(key);
        if (!root) {
          root = realpathSync(mkdtempSync(join(tmpdir(), "kumi-fake-sbx-")));
          roots.set(key, root);
        }
        await fs.mkdir(join(root, FAKE_HOME), { recursive: true });
        // 守卫只在开沙箱时写一次（执行命令时再改写会让同时启动的 bash 读到写了一半的空文件）
        await fs.writeFile(join(root, GUARD_FILE), GUARD);
        const envId = `env_${[...roots.keys()].indexOf(key)}`;
        envs.set(envId, { root });
        return send(200, { envId, cwd: FAKE_HOME });
      }
      const e = envs.get(String(body.envId ?? ""));
      if (!e) return send(404, { error: "envId 不存在" });
      if (path === "/env/close") return send(200, { ok: true });
      if (path === "/env/fs") return send(200, await fsOp(e.root, body));
      if (path === "/env/exec") return send(200, await execOp(e.root, body));
      if (path === "/env/expose") {
        if (!self.expose) return send(501, { error: "不支持端口预览" });
        return send(200, { url: `http://127.0.0.1:${Number(body.port)}/` });
      }
      return send(404, { error: `未知路径 ${path}` });
    } catch (err: any) {
      send(err?.status || 500, { error: String(err?.message ?? err) });
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  self.url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const saved = Object.fromEntries(["CF_SANDBOX_URL", "CF_SANDBOX_TOKEN", "ALLOW_PRIVATE_INTEGRATIONS", "PRIVATE_INTEGRATION_HOSTS"].map((k) => [k, process.env[k]]));
  if (o.setEnv !== false) {
    process.env.CF_SANDBOX_URL = self.url;
    process.env.CF_SANDBOX_TOKEN = token;
    process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
    process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
  }
  self.stop = async () => {
    if (o.setEnv !== false)
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    for (const r of roots.values()) await fs.rm(r, { recursive: true, force: true }).catch(() => undefined);
  };
  return self;
}

/** 平台没开通执行服务：清掉 CF_SANDBOX_URL / CF_SANDBOX_TOKEN，返回复原函数 */
export function withoutPlatformSandbox(): () => void {
  const url = process.env.CF_SANDBOX_URL;
  const token = process.env.CF_SANDBOX_TOKEN;
  delete process.env.CF_SANDBOX_URL;
  delete process.env.CF_SANDBOX_TOKEN;
  return () => {
    if (url !== undefined) process.env.CF_SANDBOX_URL = url;
    if (token !== undefined) process.env.CF_SANDBOX_TOKEN = token;
  };
}
