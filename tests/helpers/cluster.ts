// 双实例 / 多节点测试助手（设计 §13 原则 ⑥，Task 3C）：几个真实的服务进程（server/index.ts --production）共享同一个 pg 与同一个对象存储（本进程里的假 S3），
// 各自独立的 DATA_DIR（证明不需要共享磁盘卷）。端口随机取空闲的；测试结束 stopAll() 停掉自己起的每个子进程（只按自己拿到的进程对象停，不按端口查进程）。
import { spawn, type ChildProcess } from "node:child_process";
import { createServer as createHttpServer, type IncomingMessage, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";

export const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createNetServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 等 fn 返回非 undefined；超时报错（what 进错误信息） */
export async function until<T>(fn: () => Promise<T | undefined>, ms: number, what: string): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v !== undefined) return v;
    if (Date.now() - t0 > ms) throw new Error("等待超时：" + what);
    await sleep(150);
  }
}

/** 假 S3（path-style，不验签）：对象存在内存里，所有节点共用 */
export async function startFakeS3(bucket = "kumi-cluster") {
  const objects = new Map<string, { body: Buffer; mtime: number }>();
  const readBody = (req: IncomingMessage) =>
    new Promise<Buffer>((r) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => r(Buffer.concat(chunks)));
    });
  const server: Server = createHttpServer(async (req, res) => {
    const body = await readBody(req);
    const u = new URL(req.url!, "http://x");
    const [, b, ...rest] = u.pathname.split("/");
    if (b !== bucket) return void res.writeHead(404).end("<Error><Code>NoSuchBucket</Code></Error>");
    const key = rest.map(decodeURIComponent).join("/");
    if (req.method === "GET" && !key && u.searchParams.get("list-type") === "2") {
      const prefix = u.searchParams.get("prefix") ?? "";
      const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const xml = `<?xml version="1.0"?><ListBucketResult>${all.map((k) => `<Contents><Key>${k}</Key><LastModified>${new Date(objects.get(k)!.mtime).toISOString()}</LastModified></Contents>`).join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`;
      return void res.writeHead(200, { "content-type": "application/xml" }).end(xml);
    }
    const o = objects.get(key);
    if (req.method === "PUT") {
      objects.set(key, { body, mtime: Date.now() });
      res.writeHead(200).end();
    } else if (req.method === "GET" || req.method === "HEAD") {
      if (!o) res.writeHead(404).end(req.method === "GET" ? "<Error><Code>NoSuchKey</Code></Error>" : undefined);
      else res.writeHead(200, { "last-modified": new Date(o.mtime).toUTCString(), "content-length": o.body.byteLength }).end(req.method === "GET" ? o.body : undefined);
    } else if (req.method === "DELETE") {
      objects.delete(key);
      res.writeHead(204).end();
    } else res.writeHead(405).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    endpoint,
    bucket,
    objects,
    /** 节点要用的对象存储环境变量 */
    env: {
      BLOB_STORE: "s3",
      BLOB_S3_ENDPOINT: endpoint,
      BLOB_S3_BUCKET: bucket,
      BLOB_S3_REGION: "us-east-1",
      BLOB_S3_ACCESS_KEY_ID: "test-access-key",
      BLOB_S3_SECRET_ACCESS_KEY: "test-only-secret",
      BLOB_S3_PATH_STYLE: "true",
    } as Record<string, string>,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

export type ClusterNode = {
  name: string;
  instanceId: string;
  base: string;
  proc: ChildProcess;
  logs: () => string;
  exited: Promise<number | null>;
  /** SIGTERM 并等它退出 */
  stop: () => Promise<void>;
  /** SIGKILL（模拟崩溃 / 被杀）并等它退出 */
  kill: () => Promise<void>;
};

/**
 * 一组共享 pg + 对象存储的节点。shared 里是所有节点共用的环境（数据库、对象存储、主密钥）；startNode 起一个节点并等它就绪。
 */
export function cluster(shared: Record<string, string>) {
  const nodes: ClusterNode[] = [];
  const dirs: string[] = [];
  const client = mkdtempSync(join(tmpdir(), "kumi-cluster-client-"));
  dirs.push(client);
  mkdirSync(join(client, "assets"), { recursive: true });
  writeFileSync(join(client, "index.html"), "<!doctype html><title>kumi</title>");
  const startNode = async (name: string, o: { roles?: string; env?: Record<string, string>; waitReady?: boolean } = {}): Promise<ClusterNode> => {
    const port = await freePort();
    const dataDir = mkdtempSync(join(tmpdir(), `kumi-cluster-${name}-`));
    dirs.push(dataDir);
    const instanceId = `node-${name}-${randomBytes(3).toString("hex")}`;
    let out = "";
    const proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts", "--production"], {
      cwd: process.cwd(),
      env: {
        PATH: process.env.PATH,
        SESSION_STORE: "db",
        INSTANCE_ID: instanceId,
        DATA_DIR: dataDir,
        PORT: String(port),
        HOST: "127.0.0.1",
        KUMI_CLIENT_DIR: client,
        LOG_FORMAT: "json",
        PRESTOP_DELAY_MS: "0",
        DRAIN_TIMEOUT_MS: "0",
        ...(o.roles ? { KUMI_ROLES: o.roles } : { KUMI_MULTI_NODE: "1" }),
        ...shared,
        ...o.env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    proc.stdout!.on("data", (d) => (out += d));
    proc.stderr!.on("data", (d) => (out += d));
    const exited = new Promise<number | null>((r) => proc.on("exit", (c) => r(c)));
    const base = `http://127.0.0.1:${port}`;
    const node: ClusterNode = {
      name,
      instanceId,
      base,
      proc,
      logs: () => out,
      exited,
      stop: async () => {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
        // 最多等 30 秒优雅退出；退出了就清掉这个兜底计时器（不清的话测试进程收尾后还要白等 30 秒才退出）
        let grace: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([exited, new Promise((r) => (grace = setTimeout(r, 30_000)))]);
        clearTimeout(grace);
        if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
        await exited;
      },
      kill: async () => {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
        await exited;
      },
    };
    nodes.push(node);
    if (o.waitReady !== false)
      await until(
        async () => {
          if (proc.exitCode !== null) throw new Error(`${name} 启动后退出了：\n${out}`);
          return (await fetch(`${base}/api/readyz`)).status === 200 ? true : undefined;
        },
        120_000,
        `${name} 就绪\n${out}`,
      ).catch((e) => {
        throw new Error(`${(e as Error).message}\n${out.slice(-4000)}`);
      });
    return node;
  };
  const stopAll = async () => {
    await Promise.all(nodes.map((n) => n.stop().catch(() => undefined)));
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  };
  return { startNode, stopAll, nodes };
}

/** 一把测试用主密钥（32 字节 base64；每次随机，不写进任何文件） */
export const testEncryptionKey = () => randomBytes(32).toString("base64");

/** 登录态的接口客户端：base 换节点就是换节点发 */
export function apiClient(cookie: string, workspace: string) {
  return async (base: string, path: string, method = "GET", body?: unknown) => {
    const r = await fetch(base + "/api" + path, {
      method,
      headers: { "content-type": "application/json", origin: base, cookie, ...(workspace ? { "x-workspace-id": workspace } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* 不是 JSON */
    }
    return { status: r.status, body: json, text, headers: r.headers };
  };
}
