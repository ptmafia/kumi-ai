/**
 * Kumi 执行服务 —— 本地开发 / 走查用的替身（**仅限开发机**）
 *
 * 实现与平台执行服务（sandbox/cloudflare-executor 桥接 Worker）相同的 `POST /env/open|exec|fs|expose|close|keepalive` 协议
 * （docs/SANDBOX.md），本机开发与走查时把 CF_SANDBOX_URL / CF_SANDBOX_TOKEN 指向它。
 *
 * 它直接用宿主机的 node fs / bash 跑命令，没有任何隔离，只做了两件事兜底：
 *   1. 只监听 127.0.0.1（不可配置）；
 *   2. 每个 env 的所有路径都限制在 `<rootDir>/<key>/` 下（绝对路径、`..` 越界一律 permission_denied；
 *      不追踪符号链接的越界）。
 * 生产环境用 sandbox/cloudflare-executor。
 */
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, mkdirSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { FileError, ExecutionError } from "@earendil-works/pi-durable/env";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { authorized, badRequest, binaryJson, newlinesIn, readBody, resultJson, safeKey, send, tailWithOmitted } from "../lib/http.mjs";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT_BYTES = 120 * 1024;
const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;

const within = (root, p) => {
  const rel = relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const FS_CODES = { ENOENT: "not_found", EACCES: "permission_denied", EPERM: "permission_denied", ENOTDIR: "not_directory", EISDIR: "is_directory", EINVAL: "invalid" };
const fsError = (e, p) => new FileError(FS_CODES[e?.code] ?? "unknown", String(e?.message || e), p);

/** 把一个 env 的所有 fs 操作限制在它的根目录下。 */
function makeEnv(root) {
  const inner = new NodeExecutionEnv({ cwd: root, shellEnv: { PATH: process.env.PATH || "/usr/bin:/bin", HOME: root, LANG: "C.UTF-8" } });
  const ctx = BACKGROUND_CONTEXT;
  const deny = (p) => ({ ok: false, error: new FileError("permission_denied", `路径越出沙箱根目录：${p}`, p) });
  const guard = async (p) => {
    const abs = await inner.absolutePath(String(p ?? ""), ctx);
    if (!abs.ok) return abs;
    if (!within(root, abs.value)) return deny(abs.value);
    return abs;
  };
  const tmp = join(root, ".tmp");
  /**
   * 监视用的快照（op: "scan"）：每个目标先跟随符号链接 stat，是目录时列出其下条目（recursive 时整棵树、不跟随
   * 下面的符号链接；exclude 的名字与隐藏条目不进快照）。条目总数超过 maxEntries 时 truncated。
   */
  const scan = async (body) => {
    const max = Math.max(1, Math.min(Number(body.maxEntries) || 10_000, 100_000));
    const entries = [];
    let truncated = false;
    const push = (p, st) => {
      if (entries.length >= max) {
        truncated = true;
        return false;
      }
      const kind = st.isDirectory() ? "directory" : st.isSymbolicLink() ? "symlink" : "file";
      entries.push({ path: p, kind, size: st.size, mtimeMs: st.mtimeMs, ino: st.ino });
      return true;
    };
    for (const t of Array.isArray(body.targets) ? body.targets : []) {
      const g = await guard(t?.path);
      if (!g.ok) return g;
      const hidden = !!t?.exclude?.hidden;
      const names = new Set(Array.isArray(t?.exclude?.names) ? t.exclude.names.map(String) : []);
      const skip = (name) => (hidden && name.startsWith(".")) || names.has(name);
      let st;
      try {
        st = await stat(g.value);
      } catch {
        continue;
      }
      if (!push(g.value, st)) break;
      if (!st.isDirectory()) continue;
      const walk = async (dir, deep) => {
        let names;
        try {
          names = await readdir(dir);
        } catch {
          return;
        }
        for (const name of names) {
          if (skip(name) || truncated) continue;
          const p = join(dir, name);
          let s;
          try {
            s = await lstat(p);
          } catch {
            continue;
          }
          if (!push(p, s)) return;
          if (deep && s.isDirectory()) await walk(p, true);
        }
      };
      await walk(g.value, !!t?.recursive);
      if (truncated) break;
    }
    return { ok: true, value: { entries, truncated } };
  };
  return {
    cwd: root,
    async fs(body) {
      const { op } = body;
      const one = async (fn) => {
        const g = await guard(body.path);
        return g.ok ? fn(g.value) : g;
      };
      switch (op) {
        case "read":
          return one((p) => inner.readTextFile(p, ctx));
        case "readLines":
          return one((p) => inner.readTextLines(p, { maxLines: body.maxLines }, ctx));
        case "readBinary":
          return one((p) => inner.readBinaryFile(p, ctx));
        case "write":
          return one((p) => inner.writeFile(p, body.base64 ? Buffer.from(String(body.base64), "base64") : String(body.content ?? ""), ctx));
        case "append":
          return one((p) => inner.appendFile(p, body.base64 ? Buffer.from(String(body.base64), "base64") : String(body.content ?? ""), ctx));
        case "rename": {
          const a = await guard(body.path);
          if (!a.ok) return a;
          const b = await guard(body.to);
          if (!b.ok) return b;
          return inner.renameFile(a.value, b.value, ctx);
        }
        case "info":
          return one((p) => inner.fileInfo(p, ctx));
        case "list":
          return one((p) => inner.listDir(p, ctx));
        case "exists":
          return one((p) => inner.exists(p, ctx));
        case "mkdir":
          return one((p) => inner.createDir(p, { recursive: body.recursive !== false }, ctx));
        case "remove":
          return one((p) => inner.remove(p, { recursive: !!body.recursive, force: !!body.force }, ctx));
        case "canonical":
          return one(async (p) => {
            const r = await inner.canonicalPath(p, ctx);
            return r.ok && !within(root, r.value) ? deny(r.value) : r;
          });
        case "absolute":
          return guard(body.path);
        case "join": {
          const parts = Array.isArray(body.parts) ? body.parts.map(String) : [];
          return guard(join(...(parts.length ? parts : ["."])));
        }
        case "tempDir":
          try {
            await mkdir(tmp, { recursive: true });
            return { ok: true, value: await mkdtemp(join(tmp, String(body.prefix ?? "tmp-"))) };
          } catch (e) {
            return { ok: false, error: new FileError("unknown", String(e?.message || e)) };
          }
        case "tempFile":
          try {
            await mkdir(tmp, { recursive: true });
            const p = join(tmp, `${body.prefix ?? ""}${randomUUID()}${body.suffix ?? ""}`);
            await writeFile(p, "", { flag: "wx" });
            return { ok: true, value: p };
          } catch (e) {
            return { ok: false, error: new FileError("unknown", String(e?.message || e)) };
          }
        case "truncate": {
          const size = Number(body.size);
          if (!Number.isSafeInteger(size) || size < 0) return { ok: false, error: new FileError("invalid", "size 需为非负整数", body.path) };
          return one(async (p) => {
            try {
              const st = await stat(p);
              if (st.isDirectory()) return { ok: false, error: new FileError("is_directory", `是目录：${p}`, p) };
              const fh = await open(p, "r+");
              try {
                await fh.truncate(size);
              } finally {
                await fh.close();
              }
              return { ok: true, value: undefined };
            } catch (e) {
              return { ok: false, error: fsError(e, p) };
            }
          });
        }
        case "flush":
          return one(async (p) => {
            try {
              const fh = await open(p, "r");
              try {
                await fh.sync();
              } finally {
                await fh.close();
              }
              return { ok: true, value: undefined };
            } catch (e) {
              return { ok: false, error: fsError(e, p) };
            }
          });
        case "scan":
          return scan(body);
        default:
          throw badRequest(`未知的 fs 操作：${op}`);
      }
    },
    /**
     * 跑一条命令。command（字符串，经 bash）或 argv（数组，直接启动程序、不经 shell）二选一。
     * 每个流只保留尾部 maxOutputBytes，并回报丢掉的字节 / 换行数（omitted）；给了 spill 时，合并输出超过阈值就把
     * 完整输出写进沙箱里的临时文件（spillPath）。signal 中止（调用方断开）时杀掉整组进程。
     */
    async exec(body, signal) {
      const argv = Array.isArray(body.argv) ? body.argv.map(String) : undefined;
      const command = body.command;
      if (argv ? !argv.length : typeof command !== "string" || !command) throw badRequest("command 缺失");
      let cwd = root;
      if (body.cwd) {
        const g = await guard(body.cwd);
        if (!g.ok) return { ok: false, error: new ExecutionError("spawn_error", g.error.message) };
        cwd = g.value;
      }
      const timeoutMs = body.timeout ? Number(body.timeout) * 1000 : DEFAULT_COMMAND_TIMEOUT_MS;
      const maxOut = Math.max(1, Number(body.maxOutputBytes) || DEFAULT_MAX_OUTPUT_BYTES);
      const spillAt =
        body.spill && typeof body.spill === "object" ? { bytes: Number(body.spill.afterBytes) || Infinity, lines: Number(body.spill.afterLines) || Infinity } : undefined;
      const env = { PATH: process.env.PATH || "/usr/bin:/bin", HOME: root, LANG: "C.UTF-8", ...(body.env && typeof body.env === "object" ? body.env : {}) };
      return new Promise((resolveExec) => {
        let settled = false;
        const settle = (r) => {
          if (settled) return;
          settled = true;
          resolveExec(r);
        };
        let child;
        try {
          child = argv
            ? spawn(argv[0], argv.slice(1), { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true })
            : spawn("bash", ["-c", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
        } catch (e) {
          settle({ ok: false, error: new ExecutionError("spawn_error", String(e?.message || e)) });
          return;
        }
        const killGroup = () => {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        };
        // 每个流只保留尾部 2×maxOut，避免长命令把内存吃光；最终再按 maxOut 截一次。丢掉的部分计入 dropped
        const streams = {
          stdout: { chunks: [], len: 0, dropped: { bytes: 0, newlines: 0 } },
          stderr: { chunks: [], len: 0, dropped: { bytes: 0, newlines: 0 } },
        };
        const keep = (s, chunk) => {
          s.chunks.push(chunk);
          s.len += chunk.length;
          while (s.len > maxOut * 2 && s.chunks.length > 1) {
            const head = s.chunks.shift();
            s.len -= head.length;
            s.dropped.bytes += head.length;
            s.dropped.newlines += newlinesIn(head);
            s.dropped.endsWithNewline = head.length > 0 && head[head.length - 1] === 0x0a;
          }
        };
        // 完整输出落盘：阈值以内先攒着，越过阈值时建文件、把攒的写进去，之后边收边写
        let spill = spillAt ? { pending: [], bytes: 0, lines: 0, path: undefined, file: undefined } : undefined;
        const toSpill = (chunk) => {
          if (!spill) return;
          if (spill.file) return void spill.file.write(chunk);
          spill.pending.push(chunk);
          spill.bytes += chunk.length;
          spill.lines += newlinesIn(chunk);
          if (spill.bytes > spillAt.bytes || spill.lines > spillAt.lines) {
            try {
              mkdirSync(tmp, { recursive: true });
              spill.path = join(tmp, `output-${randomUUID()}.log`);
              spill.file = createWriteStream(spill.path);
              for (const c of spill.pending) spill.file.write(c);
              spill.pending = [];
            } catch {
              spill = undefined;
            }
          }
        };
        const finishSpill = () =>
          new Promise((r) => {
            if (!spill?.file) return r(undefined);
            spill.file.on("error", () => r(undefined));
            spill.file.end(() => r(spill.path));
          });
        child.stdout.on("data", (c) => {
          keep(streams.stdout, c);
          toSpill(c);
        });
        child.stderr.on("data", (c) => {
          keep(streams.stderr, c);
          toSpill(c);
        });
        let timedOut = false;
        let aborted = false;
        const timer = setTimeout(() => {
          timedOut = true;
          killGroup();
        }, timeoutMs);
        const onAbort = () => {
          aborted = true;
          killGroup();
        };
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
        child.on("error", (e) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          settle({ ok: false, error: new ExecutionError("spawn_error", e.message) });
        });
        child.on("close", async (code, sig) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          const spillPath = await finishSpill();
          if (timedOut || aborted) {
            const error = timedOut ? new ExecutionError("timeout", `命令超过 ${timeoutMs / 1000} 秒未结束，已终止`) : new ExecutionError("aborted", "命令已中止");
            settle({ ok: false, error: Object.assign(error, spillPath ? { spillPath } : {}) });
            return;
          }
          const so = tailWithOmitted(Buffer.concat(streams.stdout.chunks), maxOut, streams.stdout.dropped);
          const se = tailWithOmitted(Buffer.concat(streams.stderr.chunks), maxOut, streams.stderr.dropped);
          settle({
            ok: true,
            value: {
              exitCode: code ?? (sig ? 128 : 1),
              stdout: so.text,
              stderr: se.text,
              truncated: so.truncated || se.truncated,
              omitted: { stdout: so.omitted, stderr: se.omitted },
              ...(spillPath ? { spillPath } : {}),
            },
          });
        });
      });
    },
  };
}

/** 旧协议（R11 之前）没有的 fs 操作 */
const LEGACY_UNKNOWN_FS_OPS = new Set(["truncate", "flush", "scan"]);

/**
 * 建服务（不 listen）。tests/sandbox-local-executor.test.ts 在进程内用它。
 * legacyProtocol（或环境变量 LOCAL_EXECUTOR_LEGACY_PROTOCOL=1）：模拟还没重新部署的旧版执行服务——不认识 argv 与
 * truncate / flush / scan（HTTP 400），exec 忽略 spill、不回报 omitted / spillPath。测试与走查用它验证 Kumi 的旧协议降级。
 * @param {{ rootDir: string; authToken?: string; idleMs?: number; maxOutputBytes?: number; legacyProtocol?: boolean }} o
 */
export function createLocalExecutor(o) {
  const legacy = o.legacyProtocol ?? process.env.LOCAL_EXECUTOR_LEGACY_PROTOCOL === "1";
  const rootDir = resolve(o.rootDir);
  const authToken = o.authToken || "";
  const idleMs = o.idleMs ?? 10 * 60_000;
  const maxOutputBytes = o.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  /** envId -> { key, env, lastUsed } */
  const envs = new Map();
  const byKey = new Map();
  const sweep = () => {
    const now = Date.now();
    for (const [id, e] of envs)
      if (now - e.lastUsed > idleMs) {
        envs.delete(id);
        if (byKey.get(e.key) === id) byKey.delete(e.key);
      }
  };
  const sweeper = setInterval(sweep, Math.min(idleMs, 60_000));
  sweeper.unref();

  const envOf = (body) => {
    const e = typeof body?.envId === "string" ? envs.get(body.envId) : undefined;
    if (!e) throw badRequest("envId 不存在或已关闭", 404);
    e.lastUsed = Date.now();
    return e.env;
  };

  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true, envs: envs.size, mode: "local-dev" });
    if (req.method !== "POST") return send(res, 405, { error: "只接受 POST" });
    if (!authorized(req, authToken)) return send(res, 401, { error: "认证失败" });
    let body;
    try {
      body = JSON.parse((await readBody(req, MAX_BODY_BYTES)).toString("utf8") || "{}");
    } catch (e) {
      return send(res, e.status || 400, { error: e.message || "请求正文非法" });
    }
    const url = (req.url || "/").split("?")[0];
    try {
      switch (url) {
        case "/env/open": {
          const key = safeKey(body.key);
          if (!key) throw badRequest("key 非法");
          let id = byKey.get(key);
          if (!id || !envs.has(id)) {
            const root = join(rootDir, ...key.split("/"));
            await mkdir(root, { recursive: true });
            id = randomUUID();
            envs.set(id, { key, env: makeEnv(await realpath(root)), lastUsed: Date.now() });
            byKey.set(key, id);
          }
          const e = envs.get(id);
          e.lastUsed = Date.now();
          return send(res, 200, { envId: id, cwd: e.env.cwd });
        }
        case "/env/close": {
          const e = typeof body?.envId === "string" ? envs.get(body.envId) : undefined;
          if (e) {
            envs.delete(body.envId);
            if (byKey.get(e.key) === body.envId) byKey.delete(e.key);
          }
          return send(res, 200, { ok: true });
        }
        case "/env/fs": {
          const env = envOf(body);
          if (legacy && LEGACY_UNKNOWN_FS_OPS.has(body.op)) throw badRequest(`未知的 fs 操作：${body.op}`);
          const r = await env.fs(body);
          return send(res, 200, body.op === "readBinary" ? binaryJson(r) : resultJson(r));
        }
        case "/env/expose": {
          // 端口预览地址：本地开发实现就是本机端口（沙箱里的服务直接跑在宿主机上）
          envOf(body);
          const port = Number(body.port);
          if (!Number.isInteger(port) || port < 1024 || port > 65535) throw badRequest("port 需为 1024–65535 的整数");
          return send(res, 200, { url: `http://127.0.0.1:${port}/` });
        }
        case "/env/exec": {
          const env = envOf(body);
          // 调用方断开（中止）时杀掉这条命令
          const ac = new AbortController();
          res.on("close", () => {
            if (!res.writableFinished) ac.abort();
          });
          if (legacy) {
            // 旧协议：只认 command 字符串；spill 不认识（忽略）；结果里没有 omitted / spillPath
            if (typeof body.command !== "string" || !body.command) throw badRequest("command 缺失");
            const r = await env.exec({ command: body.command, cwd: body.cwd, env: body.env, timeout: body.timeout, maxOutputBytes: body.maxOutputBytes ?? maxOutputBytes }, ac.signal);
            if (r.ok) {
              delete r.value.omitted;
              delete r.value.spillPath;
            }
            return send(res, 200, resultJson(r));
          }
          return send(res, 200, resultJson(await env.exec({ ...body, maxOutputBytes: body.maxOutputBytes ?? maxOutputBytes }, ac.signal)));
        }
        case "/env/keepalive": {
          // 续期（docs/SANDBOX.md）：不新建环境。旧协议没有这条路径
          if (legacy) return send(res, 404, { error: `未知路径 ${url}` });
          const key = safeKey(body.key);
          if (!key) throw badRequest("key 非法");
          const id = byKey.get(key);
          const e = id ? envs.get(id) : undefined;
          if (e) {
            e.lastUsed = Date.now();
            return send(res, 200, { status: "alive", timeoutApplied: true });
          }
          // 本地实现的文件就在磁盘上，空闲清掉的只是内存里的句柄：目录还在就算 alive（下次 open 重建句柄），不在算 gone
          const alive = await stat(join(rootDir, ...key.split("/"))).then((st) => st.isDirectory(), () => false);
          return send(res, 200, { status: alive ? "alive" : "gone", timeoutApplied: alive });
        }
        default:
          return send(res, 404, { error: `未知路径 ${url}` });
      }
    } catch (e) {
      return send(res, e.status || 500, { error: String(e?.message || e) });
    }
  });
  server.on("close", () => clearInterval(sweeper));
  return server;
}

// 直接运行：`node sandbox/local-executor/server.mjs`（从仓库根目录，依赖主项目的 node_modules）
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 4318);
  const rootDir = resolve(process.env.DATA_DIR || "./data", "sandbox-local");
  const token = process.env.EXECUTOR_TOKEN || "";
  if (!token) console.warn("警告：未设置 EXECUTOR_TOKEN，服务不校验调用方身份。");
  createLocalExecutor({ rootDir, authToken: token, idleMs: Number(process.env.SANDBOX_TIMEOUT_MS || 10 * 60_000) }).listen(port, "127.0.0.1", () => {
    console.log(`执行服务（本地开发实现，无隔离）已启动：http://127.0.0.1:${port}/  根目录 ${rootDir}`);
  });
}
