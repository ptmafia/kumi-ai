/**
 * 本地边缘（**仅限开发机与测试**）：在 Cloudflare 的开源运行时 workerd（经 Miniflare）里跑应用发布的整条链路，
 * 不需要 Cloudflare 账号：
 *
 *   浏览器 / Kumi ──▶ 本机 HTTP 入口（127.0.0.1 与 ::1）
 *        ──▶ 分发 Worker：sandbox/cloudflare-dispatch/worker.js 原文件（子域名路由、应用工具调用的验签都是真代码）
 *        ──▶ env.DISPATCHER.get(name, {}, { outbound: { allow } })    ← 本地垫片（dispatch-shim.js）
 *        ──▶ 用户 Worker：Kumi 上传的 worker.js + tools.js 原样运行，静态资源由 workerd 的资产服务按 metadata.assets.config 提供
 *        ──▶ 用户 Worker 的所有 fetch 经 outbound Worker：sandbox/cloudflare-dispatch/outbound.js 原文件，env.allow = 本次的白名单
 *
 * 和真实 Workers for Platforms 的差别（Miniflare 只支持远程的 dispatch namespace，本地没有 namespace 与 outbound 参数）：
 *   - DISPATCHER 绑定是垫片：分发 Worker 调 get(name, …, {outbound:{allow}}) 时，把应用名与白名单交给本进程，由本进程把请求转给
 *     「这个应用 × 这个白名单」对应的用户 Worker 实例（第一次用到时创建，outboundService 指向绑了 allow 的 outbound Worker）。
 *     结果与真实平台一致：浏览器访问（allow 为空）不能出网，工具调用只能访问签名里的主机。
 *   - 用户 Worker 在单独的 Miniflare 实例里；发布 / 下线 / 新白名单时重建这个实例（几百毫秒，期间在途的应用请求会断开）。
 *   - 没有边缘缓存、没有生效延迟（真实平台更新约 1–2 分钟）。
 *   - 客户自定义域名的路径表 KV（绑定名 DOMAINS，设计 2026-11-22-domains.md §3.6）：垫片按 Workers KV 的 get(key, type | { type, cacheTtl })
 *     接口转回本进程，由 readKv 从模拟 API 的 KV（落盘的 kv.json）里读；没有边缘缓存，写完立即可见。客户域名用 *.localhost
 *     （浏览器解析到本机），例 http://lp.brand.localhost:8788/spring/。
 */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

const here = dirname(fileURLToPath(import.meta.url));
const DISPATCH_DIR = resolve(here, "../cloudflare-dispatch");
const ROUTE_HEADER = "x-kumi-local-dispatch";
/** DOMAINS 垫片转回本进程时用的内部地址 */
const KV_ORIGIN = "http://kumi-local-kv";
const NOT_FOUND = 599;

/** 分发 Worker 外面包一层：把 DISPATCHER 换成转回本进程的垫片，其余（验签、路由、错误处理）都是原文件 */
const SHIM = `import dispatch from "./worker.js";
const ROUTE = ${JSON.stringify(ROUTE_HEADER)};
export default {
  fetch(request, env, ctx) {
    const DISPATCHER = {
      get(name, _args, opts) {
        return {
          async fetch(req) {
            const headers = new Headers(req.headers);
            headers.set(ROUTE, JSON.stringify({ name, allow: (opts && opts.outbound && opts.outbound.allow) || "[]" }));
            const init = { method: req.method, headers, redirect: "manual" };
            if (req.method !== "GET" && req.method !== "HEAD") init.body = await req.arrayBuffer();
            const r = await env.ROUTER.fetch(new Request(req.url, init));
            if (r.status === ${NOT_FOUND}) throw new Error("Worker not found.");
            return r;
          },
        };
      },
    };
    // 路径表 KV：Workers KV 的 get(key, type | { type, cacheTtl })，读本进程的模拟 KV（cacheTtl 本地不生效）
    const DOMAINS = {
      async get(key, opts) {
        const type = (typeof opts === "string" ? opts : opts && opts.type) || "text";
        const r = await env.KV_READER.fetch(${JSON.stringify(KV_ORIGIN)} + "/" + encodeURIComponent(String(key)));
        if (r.status === 404) return null;
        if (type === "json") return r.json();
        if (type === "arrayBuffer") return r.arrayBuffer();
        if (type === "stream") return r.body;
        return r.text();
      },
    };
    const { KV_READER, ROUTER, ...rest } = env;
    return dispatch.fetch(request, { ...rest, DISPATCHER, DOMAINS }, ctx);
  },
};
`;

const hash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12);

/**
 * @param {{
 *   scripts: Map<string, { metadata: any; modules: Record<string, string>; assets: Record<string, Buffer> }>;
 *   scriptsDir: string;            // cf-api 落盘的目录（用户 Worker 的模块与静态资源从这里读）
 *   secret: string;                // KUMI_DISPATCH_SECRET（= Kumi 的 CF_DISPATCH_SECRET）
 *   appsDomain?: string;           // 子域名形式：<应用>.<appsDomain>；缺省 apps.localhost
 *   port?: number;                 // 本机入口端口，0 = 随机
 *   readKv?: (key: string) => string | undefined; // 路径表 KV 的读（cf-api 的 kvGet）；不给时 DOMAINS 永远读不到
 *   log?: (msg: string) => void;
 * }} o
 */
export async function startLocalEdge(o) {
  const appsDomain = (o.appsDomain || "apps.localhost").toLowerCase();
  const log = o.log ?? (() => {});
  const outboundSource = readFileSync(join(DISPATCH_DIR, "outbound.js"), "utf8");
  /** 已创建的用户 Worker 实例：`${脚本}--${白名单哈希}` → { script, allow } */
  const variants = new Map();
  const variantName = (script, allow) => `${script}--${hash(allow)}`;

  const userWorkers = () => {
    const workers = [];
    const allows = new Set();
    for (const [name, v] of variants) {
      const s = o.scripts.get(v.script);
      if (!s) continue;
      allows.add(v.allow);
      const dir = join(o.scriptsDir, v.script);
      const w = {
        name,
        compatibilityDate: s.metadata.compatibility_date || "2025-09-01",
        modulesRoot: join(dir, "modules"),
        modules: Object.keys(s.modules).map((f) => ({
          type: "ESModule",
          path: join(dir, "modules", f),
        })),
        outboundService: `outbound--${hash(v.allow)}`,
      };
      // 只有 main_module 放第一个：Miniflare 把第一个模块当入口
      w.modules.sort((a, b) => (a.path.endsWith("/" + s.metadata.main_module) ? -1 : b.path.endsWith("/" + s.metadata.main_module) ? 1 : 0));
      if (s.metadata.assets) {
        const binding = (s.metadata.bindings || []).find((b) => b.type === "assets")?.name || "ASSETS";
        w.assets = {
          directory: join(dir, "assets"),
          binding,
          routerConfig: { has_user_worker: true },
          assetConfig: { ...(s.metadata.assets.config || {}) },
        };
      }
      workers.push(w);
    }
    for (const allow of allows)
      workers.push({
        name: `outbound--${hash(allow)}`,
        compatibilityDate: "2025-09-01",
        modules: [{ type: "ESModule", path: "outbound.js", contents: outboundSource }],
        bindings: { allow },
      });
    // Miniflare 至少要有一个 Worker
    if (!workers.length)
      workers.push({
        name: "kumi-local-empty",
        modules: true,
        script: "export default { fetch() { return new Response('empty', { status: 404 }); } };",
      });
    return workers;
  };

  const users = new Miniflare({
    host: "127.0.0.1",
    port: 0,
    workers: userWorkers(),
  });
  await users.ready;
  // 重建串行进行；rebuilding 是最近一次重建的 Promise
  let rebuilding = Promise.resolve();
  const rebuild = () => {
    rebuilding = rebuilding
      .then(() =>
        users.setOptions({
          host: "127.0.0.1",
          port: 0,
          workers: userWorkers(),
        }),
      )
      .catch((e) => log(`本地边缘：重建用户 Worker 失败：${e?.message || e}`));
    return rebuilding;
  };

  const router = async (request) => {
    let route;
    try {
      route = JSON.parse(request.headers.get(ROUTE_HEADER) || "");
    } catch {
      return new Response("bad route", { status: 400 });
    }
    const script = String(route?.name ?? "");
    const allow = String(route?.allow ?? "[]");
    if (!o.scripts.has(script)) return new Response("", { status: NOT_FOUND });
    const name = variantName(script, allow);
    if (!variants.has(name)) {
      variants.set(name, { script, allow });
      await rebuild();
    } else await rebuilding;
    const headers = new Headers(request.headers);
    headers.delete(ROUTE_HEADER);
    const worker = await users.getWorker(name);
    return worker.fetch(request.url, {
      method: request.method,
      headers,
      redirect: "manual",
      ...(request.method !== "GET" && request.method !== "HEAD" ? { body: await request.arrayBuffer() } : {}),
    });
  };

  const dispatcher = new Miniflare({
    host: "127.0.0.1",
    port: 0,
    workers: [
      {
        name: "kumi-dispatch",
        compatibilityDate: "2025-09-01",
        modules: [
          { type: "ESModule", path: "shim.js", contents: SHIM },
          {
            type: "ESModule",
            path: "worker.js",
            contents: readFileSync(join(DISPATCH_DIR, "worker.js"), "utf8"),
          },
        ],
        bindings: { KUMI_DISPATCH_SECRET: o.secret, APPS_DOMAIN: appsDomain },
        serviceBindings: {
          ROUTER: router,
          KV_READER: async (request) => {
            const key = decodeURIComponent(new URL(request.url).pathname.slice(1));
            const v = o.readKv?.(key);
            return v === undefined ? new Response(null, { status: 404 }) : new Response(v);
          },
        },
      },
    ],
  });
  await dispatcher.ready;

  // 本机入口：同时听 127.0.0.1 与 ::1（*.localhost 在 Node / 浏览器里可能解析成任一个）
  const handler = async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(", ") : v;
      const r = await dispatcher.dispatchFetch(`http://${req.headers.host || `127.0.0.1:${port}`}${req.url}`, {
        method: req.method,
        headers,
        redirect: "manual",
        ...(body.length && req.method !== "GET" && req.method !== "HEAD" ? { body } : {}),
      });
      const out = {};
      r.headers.forEach((v, k) => {
        if (k !== "content-length" && k !== "transfer-encoding" && k !== "content-encoding") out[k] = v;
      });
      const buf = Buffer.from(await r.arrayBuffer());
      res.writeHead(r.status, { ...out, "content-length": buf.length });
      res.end(buf);
    } catch (e) {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      res.end(`本地边缘出错：${e?.message || e}`);
    }
  };
  const v4 = createServer(handler);
  await new Promise((r, j) => v4.once("error", j).listen(o.port ?? 0, "127.0.0.1", r));
  const port = v4.address().port;
  const v6 = createServer(handler);
  // 没有 IPv6 回环的机器上忽略
  await new Promise((r) => v6.once("error", () => r()).listen(port, "::1", r));

  return {
    port,
    /** 发布地址模板（子域名形式，与生产的 https://{name}.apps.example.com/ 同一种路由） */
    template: `http://{name}.${appsDomain}:${port}/`,
    /** 脚本有变化（发布 / 下线 / 删除）时调用：丢掉旧实例，下次访问按新内容创建 */
    async scriptChanged(script) {
      for (const [name, v] of variants) if (v.script === script) variants.delete(name);
      // 浏览器访问用的实例先建好，第一次打开不用等
      if (o.scripts.has(script)) variants.set(variantName(script, "[]"), { script, allow: "[]" });
      await rebuild();
    },
    async close() {
      await new Promise((r) => v4.close(() => r()));
      await new Promise((r) => (v6.listening ? v6.close(() => r()) : r()));
      await dispatcher.dispose();
      await users.dispose();
    },
  };
}
