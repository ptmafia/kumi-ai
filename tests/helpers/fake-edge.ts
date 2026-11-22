/**
 * 本地「边缘」：用真实的分发 Worker（sandbox/cloudflare-dispatch/worker.js）+ fake-cloudflare 里上传的脚本模块
 * （Kumi 的包装器 worker.js + 应用的 tools.js）在 Node 里执行，模拟 Workers for Platforms 的请求链路。
 * 出网白名单（outbound Worker）在这里不生效——那一层在真实账号上验证。
 * 客户自定义域名的路径表 KV（绑定 DOMAINS）读 fake-cloudflare 的 KV（Workers KV 的 get(key, type | { type })）；
 * 本地址是 127.0.0.1（路径形式的应用分发），客户域名用 request("https://lp.brand.com/…") 直接打分发 Worker 的自定义域名分支。
 */
import http from "node:http";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { FakeCf } from "./fake-cloudflare";

export async function startFakeEdge(fake: FakeCf, secret: string) {
  const dispatcher = (await import("../../sandbox/cloudflare-dispatch/worker.js")).default;
  const root = join(tmpdir(), `fake-edge-${process.pid}`);
  const outboundSeen: { script: string; allow: string }[] = [];

  async function runScript(name: string, req: Request, allow: string): Promise<Response> {
    const s = fake.scripts.get(name);
    if (!s) throw new Error("Worker not found.");
    outboundSeen.push({ script: name, allow });
    const key = createHash("sha256").update(JSON.stringify(s.modules)).digest("hex").slice(0, 16);
    const dir = join(root, key);
    if (!existsSync(join(dir, "worker.js"))) {
      mkdirSync(dir, { recursive: true });
      for (const [file, code] of Object.entries(s.modules)) writeFileSync(join(dir, file), code);
    }
    const mod = (await import(pathToFileURL(join(dir, s.metadata.main_module)).href)).default;
    const assets = {
      fetch: async (r: Request) => {
        const p = new URL(r.url).pathname;
        const body = s.assets[p] ?? s.assets[p.endsWith("/") ? `${p}index.html` : p];
        return body ? new Response(new Uint8Array(body)) : new Response("not found", { status: 404 });
      },
    };
    return mod.fetch(req, { ASSETS: assets });
  }

  const DOMAINS = {
    async get(key: string, opts?: string | { type?: string; cacheTtl?: number }) {
      const v = fake.kvGet(key);
      if (v === undefined) return null;
      const type = (typeof opts === "string" ? opts : opts?.type) || "text";
      return type === "json" ? JSON.parse(v) : v;
    },
  };
  const env = {
    KUMI_DISPATCH_SECRET: secret,
    DOMAINS,
    DISPATCHER: {
      get: (name: string, _args: unknown, opts?: { outbound?: { allow?: string } }) => ({ fetch: (r: Request) => runScript(name, r, opts?.outbound?.allow ?? "") }),
    },
  };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      ...(body.length && req.method !== "GET" && req.method !== "HEAD" ? { body: new Uint8Array(body) } : {}),
    });
    try {
      const r: Response = await dispatcher.fetch(request, env);
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  /** 不经 HTTP 直接按任意地址请求分发 Worker（客户自定义域名：https://lp.brand.com/spring/，Host 由地址决定） */
  const request = (url: string, init?: RequestInit): Promise<Response> => dispatcher.fetch(new Request(url, { redirect: "manual", ...init }), env);
  return { base, template: `${base}/{name}/`, outboundSeen, request, close: () => new Promise<void>((r) => server.close(() => r())) };
}
