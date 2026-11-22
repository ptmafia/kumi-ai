/**
 * 应用发布的分发 Worker（sandbox/cloudflare-dispatch/worker.js）的路由：子域名形式、路径形式，
 * 以及路径形式下以 / 开头的绝对路径（Vite 默认 base）按同源 Referer 回到所属应用。
 */
import test from "node:test";
import assert from "node:assert/strict";

const worker = (await import("../sandbox/cloudflare-dispatch/worker.js")).default;
const APP = "a-49df791a-shop";

function envWith(apps: Record<string, (req: Request) => Response>, extra: Record<string, string> = {}) {
  const seen: string[] = [];
  return {
    seen,
    env: {
      ...extra,
      DISPATCHER: {
        get(name: string) {
          return {
            fetch: async (req: Request) => {
              seen.push(`${name} ${new URL(req.url).host}${new URL(req.url).pathname}`);
              if (!apps[name]) throw new Error("Worker not found.");
              return apps[name](req);
            },
          };
        },
      },
    },
  };
}
const ok = () => new Response("ok");
const BASE = "https://kumi-dispatch.acme.workers.dev";

test("路径形式：/<应用>/x 去掉前缀转给应用（每个应用独立的内部主机名）；/<应用> 补斜杠重定向", async () => {
  const { env, seen } = envWith({ [APP]: ok });
  assert.equal((await worker.fetch(new Request(`${BASE}/${APP}/assets/a.js?v=1`), env)).status, 200);
  assert.deepEqual(seen, [`${APP} ${APP}.apps.internal/assets/a.js`]);
  const r = await worker.fetch(new Request(`${BASE}/${APP}`), env);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), `${BASE}/${APP}/`);
});

test("路径形式：以 / 开头的绝对路径按同源 Referer 回到所属应用；别的站点的 Referer 不算；没有 Referer 时 404", async () => {
  const { env, seen } = envWith({ [APP]: ok });
  const res = await worker.fetch(new Request(`${BASE}/assets/index-abc.js`, { headers: { referer: `${BASE}/${APP}/` } }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(seen, [`${APP} ${APP}.apps.internal/assets/index-abc.js`]);
  assert.equal((await worker.fetch(new Request(`${BASE}/assets/index-abc.js`, { headers: { referer: `https://evil.example/${APP}/` } }), env)).status, 404);
  assert.equal((await worker.fetch(new Request(`${BASE}/assets/index-abc.js`), env)).status, 404);
  assert.equal(seen.length, 1);
});

test("不存在或已删除的应用返回 404 与中文说明；子域名形式按主机名分发", async () => {
  const { env } = envWith({}, { APPS_DOMAIN: "apps.acme.com" });
  const miss = await worker.fetch(new Request(`${BASE}/a-00000000-gone/`), env);
  assert.equal(miss.status, 404);
  assert.match(await miss.text(), /不存在或已停用/);
  const sub = envWith({ [APP]: ok }, { APPS_DOMAIN: "apps.acme.com" });
  assert.equal((await worker.fetch(new Request(`https://${APP}.apps.acme.com/about`), sub.env)).status, 200);
  assert.deepEqual(sub.seen, [`${APP} ${APP}.apps.internal/about`]);
});

test("商店快照的脚本名 s-<12 位 hex> 同样按路径分发（含 Referer 兜底）", async () => {
  const STORE = "s-9a57aac55674";
  const { env, seen } = envWith({ [STORE]: ok });
  assert.equal((await worker.fetch(new Request(`${BASE}/${STORE}/`), env)).status, 200);
  assert.equal((await worker.fetch(new Request(`${BASE}/assets/x.js`, { headers: { referer: `${BASE}/${STORE}/` } }), env)).status, 200);
  assert.deepEqual(seen, [`${STORE} ${STORE}.apps.internal/`, `${STORE} ${STORE}.apps.internal/assets/x.js`]);
});

// ---- 落地页的应用发布地址（第 1 期整改 A1 + C5）：lp-<slug> 经 KV alias:<slug> 找到按页面 id 稳定的脚本 lpp-<hex>；发在客户域名上时 script:<脚本> 301 ----
const PAGE = "lpp-" + "a".repeat(32);
function lpEnv(kv: Record<string, unknown>, extra: Record<string, string> = {}) {
  const base = envWith({ [PAGE]: ok }, extra);
  const reads: string[] = [];
  return {
    ...base,
    reads,
    env: {
      ...base.env,
      EDGE_KV: {
        async get(key: string) {
          reads.push(key);
          if (kv[key] instanceof Error) throw kv[key];
          return kv[key] ?? null;
        },
      },
    },
  };
}

test("落地页地址 lp-<slug>：路径形式与子域名形式都按 alias 找脚本（含 Referer 兜底）；没有 alias / 不合 slug 规则 / 没绑 KV → 404", async () => {
  const LP = "lp-rpn8x7hd8u";
  const { env, seen, reads } = lpEnv({ "alias:rpn8x7hd8u": { script: PAGE } });
  assert.equal((await worker.fetch(new Request(`${BASE}/${LP}/`), env)).status, 200);
  assert.equal((await worker.fetch(new Request(`${BASE}/img/a.webp`, { headers: { referer: `${BASE}/${LP}/` } }), env)).status, 200);
  assert.deepEqual(seen, [`${PAGE} ${PAGE}.apps.internal/`, `${PAGE} ${PAGE}.apps.internal/img/a.webp`]);
  assert.ok(reads.includes("alias:rpn8x7hd8u") && reads.includes(`script:${PAGE}`));
  const bare = await worker.fetch(new Request(`${BASE}/${LP}?x=1`), env);
  assert.equal(bare.status, 302);
  assert.equal(bare.headers.get("location"), `${BASE}/${LP}/?x=1`);
  assert.equal((await worker.fetch(new Request(`${BASE}/lp-a/`), env)).status, 404);
  const none = await worker.fetch(new Request(`${BASE}/lp-otherpage1/`), env);
  assert.equal(none.status, 404);
  assert.match(await none.text(), /不存在或已停用/);
  // 子域名形式
  const sub = lpEnv({ "alias:rpn8x7hd8u": { script: PAGE } }, { APPS_DOMAIN: "apps.acme.com" });
  assert.equal((await worker.fetch(new Request(`https://${LP}.apps.acme.com/about/`), sub.env)).status, 200);
  assert.deepEqual(sub.seen, [`${PAGE} ${PAGE}.apps.internal/about/`]);
  // alias 值不是落地页脚本名的忽略；没绑 KV 一律 404
  assert.equal((await worker.fetch(new Request(`${BASE}/${LP}/`), lpEnv({ "alias:rpn8x7hd8u": { script: APP } }).env)).status, 404);
  assert.equal((await worker.fetch(new Request(`${BASE}/${LP}/`), envWith({ [PAGE]: ok }).env)).status, 404);
});

test("落地页脚本 lpp-<hex> 不能在应用发布地址上按脚本名直接访问；/__kumi/ 不开放；读 KV 出错 503", async () => {
  const { env, seen } = lpEnv({ "alias:rpn8x7hd8u": { script: PAGE }, "alias:brokenpage": new Error("boom") }, { APPS_DOMAIN: "apps.acme.com" });
  assert.equal((await worker.fetch(new Request(`${BASE}/${PAGE}/`), env)).status, 404);
  assert.equal((await worker.fetch(new Request(`https://${PAGE}.apps.acme.com/`), env)).status, 404);
  assert.equal((await worker.fetch(new Request(`https://lp-rpn8x7hd8u.apps.acme.com/__kumi/tools/x`, { method: "POST", body: "{}" }), env)).status, 404);
  assert.equal(seen.length, 0);
  assert.equal((await worker.fetch(new Request(`https://lp-brokenpage.apps.acme.com/`), env)).status, 503);
});

test("页面发在客户域名上：应用发布地址（子域名与路径形式）301 到客户地址，保留子路径与查询串；script: 值不合法时照常出页", async () => {
  const kv = { "alias:rpn8x7hd8u": { script: PAGE }, [`script:${PAGE}`]: { to: "https://lp.brand.com/spring/" } };
  const { env, seen } = lpEnv(kv, { APPS_DOMAIN: "apps.acme.com" });
  const sub = await worker.fetch(new Request("https://lp-rpn8x7hd8u.apps.acme.com/img/a.png?v=2"), env);
  assert.equal(sub.status, 301);
  assert.equal(sub.headers.get("location"), "https://lp.brand.com/spring/img/a.png?v=2");
  // 目标会变（页面换回应用发布地址）：301 带短缓存，浏览器 5 分钟后重新问（评审 I-4）
  assert.equal(sub.headers.get("cache-control"), "public, max-age=300");
  const root = await worker.fetch(new Request("https://lp-rpn8x7hd8u.apps.acme.com/"), env);
  assert.equal(root.headers.get("location"), "https://lp.brand.com/spring/");
  const path = lpEnv(kv);
  const p1 = await worker.fetch(new Request(`${BASE}/lp-rpn8x7hd8u/fonts/x.woff2`), path.env);
  assert.equal(p1.status, 301);
  assert.equal(p1.headers.get("location"), "https://lp.brand.com/spring/fonts/x.woff2");
  const p2 = await worker.fetch(new Request(`${BASE}/lp-rpn8x7hd8u?utm=1`), path.env);
  assert.equal(p2.headers.get("location"), "https://lp.brand.com/spring/?utm=1");
  assert.equal(seen.length + path.seen.length, 0, "跳转时不碰脚本");
  const bad = lpEnv({ ...kv, [`script:${PAGE}`]: { to: "javascript:alert(1)" } }, { APPS_DOMAIN: "apps.acme.com" });
  assert.equal((await worker.fetch(new Request("https://lp-rpn8x7hd8u.apps.acme.com/"), bad.env)).status, 200);
});

// ---- 应用工具调用（spec 2026-10-06 §8.3）：分发 Worker 验 Kumi 的签名，把出网白名单作为 outbound 参数传下去 ----
const { signToolRequest } = await import("../server/engine/apps/tool-sign.ts");
const SECRET = "dispatch-secret-for-tests";
function capturingEnv() {
  const calls: { name: string; allow: string; verified: string | null; path: string; body: string }[] = [];
  return {
    calls,
    env: {
      KUMI_DISPATCH_SECRET: SECRET,
      DISPATCHER: {
        get(name: string, _args: unknown, opts: any) {
          return {
            fetch: async (req: Request) => {
              calls.push({ name, allow: opts?.outbound?.allow, verified: req.headers.get("x-kumi-verified"), path: new URL(req.url).pathname, body: await req.text() });
              return new Response("ok");
            },
          };
        },
      },
    },
  };
}
const toolReq = (headers: Record<string, string>, body = '{"args":{}}', path = `/${APP}/__kumi/tools/make_report`) =>
  new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });

test("工具调用：签名对 → 转给应用，带 x-kumi-verified 与 outbound 白名单；正文原样", async () => {
  const { env, calls } = capturingEnv();
  const body = '{"args":{"week":"W40"}}';
  const res = await worker.fetch(toolReq(signToolRequest(SECRET, APP, ["api.example.com"], body, Date.now(), "/__kumi/tools/make_report"), body), env);
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [{ name: APP, allow: '["api.example.com"]', verified: "1", path: "/__kumi/tools/make_report", body }]);
});

test("工具调用：没签名、签名错、篡改正文或白名单、过期、换了应用 → 403，不转发", async () => {
  const { env, calls } = capturingEnv();
  const body = '{"args":{}}';
  const good = signToolRequest(SECRET, APP, ["api.example.com"], body, Date.now(), "/__kumi/tools/make_report");
  const cases: [string, Request][] = [
    ["没签名", toolReq({}, body)],
    ["签名错", toolReq(signToolRequest("wrong", APP, ["api.example.com"], body, Date.now(), "/__kumi/tools/make_report"), body)],
    ["篡改正文", toolReq(good, '{"args":{"x":1}}')],
    ["篡改白名单", toolReq({ ...good, "x-kumi-allow": '["evil.example"]' }, body)],
    ["过期", toolReq(signToolRequest(SECRET, APP, [], body, Date.now() - 10 * 60_000, "/__kumi/tools/make_report"), body)],
    ["换了应用", toolReq(signToolRequest(SECRET, "a-49df791a-other", [], body, Date.now(), "/__kumi/tools/make_report"), body)],
    ["GET", new Request(`${BASE}/${APP}/__kumi/tools/make_report`, { headers: good })],
  ];
  for (const [label, req] of cases) assert.equal((await worker.fetch(req, env)).status, 403, label);
  assert.equal(calls.length, 0);
  const noSecret = capturingEnv();
  delete (noSecret.env as any).KUMI_DISPATCH_SECRET;
  assert.equal((await worker.fetch(toolReq(good, body), noSecret.env)).status, 403, "分发 Worker 没配密钥时一律拒绝");
});

test("普通访问：剥掉伪造的 x-kumi-verified，出网白名单为空", async () => {
  const { env, calls } = capturingEnv();
  await worker.fetch(new Request(`${BASE}/${APP}/index.html`, { headers: { "x-kumi-verified": "1" } }), env);
  assert.equal(calls[0].verified, null);
  assert.equal(calls[0].allow, "[]");
});

test("审查 M2：签名覆盖调用路径（不能把调 A 工具的签名拿去调 B 工具）；来自未来超过 30 秒的时间戳拒绝", async () => {
  const { env, calls } = capturingEnv();
  const body = '{"args":{}}';
  const forA = signToolRequest(SECRET, APP, [], body, Date.now(), "/__kumi/tools/tool_a");
  assert.equal((await worker.fetch(toolReq(forA, body, `/${APP}/__kumi/tools/tool_a`), env)).status, 200);
  assert.equal((await worker.fetch(toolReq(forA, body, `/${APP}/__kumi/tools/tool_b`), env)).status, 403);
  const future = signToolRequest(SECRET, APP, [], body, Date.now() + 120_000, "/__kumi/tools/tool_a");
  assert.equal((await worker.fetch(toolReq(future, body, `/${APP}/__kumi/tools/tool_a`), env)).status, 403);
  assert.equal(calls.length, 1);
});

test("审查 M1：outbound Worker 转发时不跟随重定向（白名单内主机不能把请求重定向到名单外）", async () => {
  const outbound = (await import("../sandbox/cloudflare-dispatch/outbound.js")).default;
  const real = globalThis.fetch;
  let seen: any;
  globalThis.fetch = (async (req: Request) => ((seen = req), new Response("x", { status: 302, headers: { location: "https://evil.example/" } }))) as any;
  try {
    const r = await outbound.fetch(new Request("https://api.example.com/x"), { allow: '["api.example.com"]' });
    assert.equal(seen.redirect, "manual");
    assert.equal(r.status, 302);
    assert.equal((await outbound.fetch(new Request("https://evil.example/"), { allow: '["api.example.com"]' })).status, 403);
  } finally {
    globalThis.fetch = real;
  }
});

test("子域名形式：应用按主机名分发；工具调用同样验签（脚本名取自主机名）；伪造的 x-kumi-verified 被剥掉", async () => {
  const { env, calls } = capturingEnv();
  (env as any).APPS_DOMAIN = "apps.acme.com";
  const body = '{"args":{}}';
  const sig = signToolRequest(SECRET, APP, ["api.example.com"], body, Date.now(), "/__kumi/tools/make_report");
  const ok = await worker.fetch(new Request(`https://${APP}.apps.acme.com/__kumi/tools/make_report`, { method: "POST", headers: { "content-type": "application/json", ...sig }, body }), env);
  assert.equal(ok.status, 200);
  assert.deepEqual(calls.at(-1), { name: APP, allow: '["api.example.com"]', verified: "1", path: "/__kumi/tools/make_report", body });
  const forged = await worker.fetch(new Request(`https://a-49df791a-other.apps.acme.com/__kumi/tools/make_report`, { method: "POST", headers: { "content-type": "application/json", ...sig }, body }), env);
  assert.equal(forged.status, 403, "签给别的应用的签名不能用");
  await worker.fetch(new Request(`https://${APP}.apps.acme.com/`, { headers: { "x-kumi-verified": "1" } }), env);
  assert.equal(calls.at(-1)!.verified, null);
  assert.equal(calls.at(-1)!.allow, "[]");
});

// ---- 客户自定义域名（设计 2026-11-22-domains.md §3.6；计划 Task 4）：主机名不属于 APPS_DOMAIN / workers.dev 时按 KV 路径表分给 lpp-* 脚本 ----

const ROOT = "lpp-00000000000000000000000000000001";
const SPRING = "lpp-00000000000000000000000000000002";
const SALE = "lpp-00000000000000000000000000000003";
function domainsEnv(tables: Record<string, unknown>, extra: Record<string, string> = { APPS_DOMAIN: "apps.acme.com" }) {
  const reads: { key: string; opts: unknown }[] = [];
  const base = envWith({ [ROOT]: ok, [SPRING]: ok, [SALE]: ok }, extra);
  return {
    ...base,
    reads,
    env: {
      ...base.env,
      EDGE_KV: {
        async get(key: string, opts: unknown) {
          reads.push({ key, opts });
          if (tables[key] instanceof Error) throw tables[key];
          return tables[key] ?? null;
        },
      },
    },
  };
}
const TABLE = { routes: { "/": { script: ROOT, lastmod: "2026-11-20T08:00:00Z" }, "/spring": { script: SPRING, lastmod: "2026-11-21T09:30:00Z" }, "/spring-sale": { script: SALE, noindex: true } } };

test("longest prefix with subresources：根 + /spring + /spring-sale 各自分发，img/、fonts/ 子资源去掉前缀后转给对应脚本（内部主机名按脚本隔离）", async () => {
  const { env, seen, reads } = domainsEnv({ "host:lp.brand.com": TABLE });
  for (const p of ["/", "/img/hero.webp", "/spring/", "/spring/img/a.webp", "/spring/fonts/x.woff2?v=2", "/spring-sale/", "/spring-sale/img/b.png", "/springer/"])
    assert.equal((await worker.fetch(new Request(`https://LP.Brand.com${p}`), env)).status, 200, p);
  assert.deepEqual(seen, [
    `${ROOT} ${ROOT}.apps.internal/`,
    `${ROOT} ${ROOT}.apps.internal/img/hero.webp`,
    `${SPRING} ${SPRING}.apps.internal/`,
    `${SPRING} ${SPRING}.apps.internal/img/a.webp`,
    `${SPRING} ${SPRING}.apps.internal/fonts/x.woff2`,
    `${SALE} ${SALE}.apps.internal/`,
    `${SALE} ${SALE}.apps.internal/img/b.png`,
    `${ROOT} ${ROOT}.apps.internal/springer/`,
  ]);
  // 每次请求只读一次 KV，带 60 秒边缘缓存；主机名小写
  assert.equal(reads.length, 8);
  assert.deepEqual(reads[0], { key: "host:lp.brand.com", opts: { type: "json", cacheTtl: 60 } });
  // 没有根路由时，不在任何前缀下的路径 404；路由值不是 lpp-* 脚本名的忽略（含旧的 lp-<slug> 写法）
  const noRoot = domainsEnv({ "host:lp.brand.com": { routes: { "/spring": { script: SPRING }, "/evil": { script: "a-49df791a-shop" }, "/old": "lp-oldformat01", "/slugname": { script: "lp-springsale1" } } } });
  assert.equal((await worker.fetch(new Request("https://lp.brand.com/other/"), noRoot.env)).status, 404);
  assert.equal((await worker.fetch(new Request("https://lp.brand.com/evil/"), noRoot.env)).status, 404);
  assert.equal((await worker.fetch(new Request("https://lp.brand.com/old/"), noRoot.env)).status, 404, "路由值不是 { script } 的忽略");
  assert.deepEqual(noRoot.seen, []);
});

test("exact route without slash redirects：恰好等于非根路由时 301 补斜杠（保留查询串）；根路径不重定向", async () => {
  const { env, seen } = domainsEnv({ "host:lp.brand.com": TABLE });
  const r = await worker.fetch(new Request("https://lp.brand.com/spring?utm_source=x"), env);
  assert.equal(r.status, 301);
  assert.equal(r.headers.get("location"), "https://lp.brand.com/spring/?utm_source=x");
  assert.equal((await worker.fetch(new Request("https://lp.brand.com/spring-sale"), env)).headers.get("location"), "https://lp.brand.com/spring-sale/");
  assert.equal((await worker.fetch(new Request("https://lp.brand.com"), env)).status, 200);
  assert.deepEqual(seen, [`${ROOT} ${ROOT}.apps.internal/`]);
});

test("__kumi blocked on custom hosts：/__kumi/…（含编码、大小写、路由前缀下面）一律 404，带签名也不转；转发不带 x-kumi-verified、出网白名单为空", async () => {
  const { env, seen } = domainsEnv({ "host:lp.brand.com": TABLE });
  const now = String(Date.now());
  for (const p of ["/__kumi/tools/save", "/__kumi", "/spring/__kumi/tools/x", "/%5F%5Fkumi/tools/x", "/__KUMI/tools/x"]) {
    const r = await worker.fetch(new Request(`https://lp.brand.com${p}`, { method: "POST", body: "{}", headers: { "x-kumi-sig": `t=${now},v=${"0".repeat(64)}`, "x-kumi-allow": "[]" } }), env);
    assert.equal(r.status, 404, p);
    assert.equal(r.headers.get("x-robots-tag"), "noindex");
  }
  assert.deepEqual(seen, []);
  let got: { allow?: string; verified: string | null } | undefined;
  const spy = {
    ...env,
    DISPATCHER: { get: (_n: string, _a: unknown, o: { outbound?: { allow?: string } }) => ({ fetch: async (req: Request) => ((got = { allow: o?.outbound?.allow, verified: req.headers.get("x-kumi-verified") }), ok()) }) },
  };
  await worker.fetch(new Request("https://lp.brand.com/spring/", { headers: { "x-kumi-verified": "1" } }), spy);
  assert.deepEqual(got, { allow: "[]", verified: null });
});

test("unknown host neutral 404 noindex：没有路径表、路由指向的脚本不在都是不带品牌的 404；读 KV 出错 503", async () => {
  const { env } = domainsEnv({ "host:lp.brand.com": { routes: { "/": { script: "lpp-00000000000000000000000000000009" } } }, "host:broken.brand.com": new Error("boom") });
  for (const url of ["https://unknown.example.org/", "https://unknown.example.org/robots.txt", "https://lp.brand.com/"]) {
    const r = await worker.fetch(new Request(url), env);
    assert.equal(r.status, 404, url);
    assert.equal(r.headers.get("x-robots-tag"), "noindex");
    assert.equal(r.headers.get("cache-control"), "no-store");
    const html = await r.text();
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.doesNotMatch(html, /kumi|应用/i);
  }
  const err = await worker.fetch(new Request("https://broken.brand.com/"), env);
  assert.equal(err.status, 503);
  assert.equal(err.headers.get("x-robots-tag"), "noindex");
  // 第 1 期验收走查：根路由的页面里没有这个文件（脚本自己回光秃秃的 404，没有 noindex、可能被缓存）→ 换成中性 404
  const bare = domainsEnv({ "host:lp.brand.com": { routes: { "/": { script: ROOT } } } });
  bare.env.DISPATCHER = envWith({ [ROOT]: (req) => (new URL(req.url).pathname === "/" ? new Response("root") : new Response(null, { status: 404, headers: { "cache-control": "public, max-age=3600" } })) }).env.DISPATCHER;
  for (const p of ["/spring-sale/", "/img/missing.webp"]) {
    const r = await worker.fetch(new Request(`https://lp.brand.com${p}`), bare.env);
    assert.equal(r.status, 404, p);
    assert.equal(r.headers.get("x-robots-tag"), "noindex", p);
    assert.equal(r.headers.get("cache-control"), "no-store", p);
    assert.match(await r.text(), /404 Not Found/);
  }
});

test("apps domain branch unchanged：绑了 EDGE_KV 后，APPS_DOMAIN 子域名、workers.dev 与 127.0.0.1 / localhost 的路径形式照旧，不读 KV", async () => {
  const { env, seen, reads } = domainsEnv({}, { APPS_DOMAIN: "apps.acme.com" });
  const appEnv = { ...env, DISPATCHER: envWith({ [APP]: ok }).env.DISPATCHER };
  assert.equal((await worker.fetch(new Request(`https://${APP}.apps.acme.com/about`), appEnv)).status, 200);
  assert.equal((await worker.fetch(new Request(`${BASE}/${APP}/x`), appEnv)).status, 200);
  assert.equal((await worker.fetch(new Request(`http://127.0.0.1:8788/${APP}/`), appEnv)).status, 200);
  assert.equal((await worker.fetch(new Request(`http://localhost:8788/${APP}/`), appEnv)).status, 200);
  assert.equal((await worker.fetch(new Request(`http://[::1]:8788/${APP}/`), appEnv)).status, 200);
  assert.equal((await worker.fetch(new Request(`https://apps.acme.com/${APP}/`), appEnv)).status, 200);
  const miss = await worker.fetch(new Request(`${BASE}/a-00000000-gone/`), env);
  assert.match(await miss.text(), /不存在或已停用/);
  assert.equal((await worker.fetch(new Request(`${BASE}/nothing`), env)).status, 404);
  assert.equal(reads.length, 0);
  assert.deepEqual(seen, ["a-00000000-gone a-00000000-gone.apps.internal/"]);
  // 没绑 EDGE_KV（平台没配自定义域名）时，任何主机都按原来的应用分发
  const plain = envWith({ [APP]: ok });
  assert.equal((await worker.fetch(new Request(`https://lp.brand.com/${APP}/`), plain.env)).status, 200);
});

test("// 开头的路径不换内部主机名：客户域名根路由、带前缀路由与应用子域名都还是原脚本的 <脚本>.apps.internal", async () => {
  const { env, seen } = domainsEnv({ "host:lp.brand.com": TABLE });
  await worker.fetch(new Request("https://lp.brand.com//lpp-00000000000000000000000000000003.apps.internal/x"), env);
  await worker.fetch(new Request("https://lp.brand.com/spring//lpp-00000000000000000000000000000003.apps.internal/x"), env);
  const app = envWith({ [APP]: ok }, { APPS_DOMAIN: "apps.acme.com" });
  await worker.fetch(new Request(`https://${APP}.apps.acme.com//lpp-00000000000000000000000000000003.apps.internal/x`), app.env);
  assert.deepEqual(seen, [`${ROOT} ${ROOT}.apps.internal//lpp-00000000000000000000000000000003.apps.internal/x`, `${SPRING} ${SPRING}.apps.internal//lpp-00000000000000000000000000000003.apps.internal/x`]);
  assert.deepEqual(app.seen, [`${APP} ${APP}.apps.internal//lpp-00000000000000000000000000000003.apps.internal/x`]);
});

test("带前缀路由下脚本回的跳转补回前缀：/ 开头的相对地址与内部地址都改成客户地址；根路由、// 与别的站点的不动", async () => {
  const redirectTo = (loc: string) => () => new Response(null, { status: 302, headers: { location: loc } });
  const make = (loc: string) => {
    const base = envWith({ [ROOT]: redirectTo(loc), [SPRING]: redirectTo(loc) }, { APPS_DOMAIN: "apps.acme.com" });
    return { ...base.env, EDGE_KV: { get: async () => TABLE } };
  };
  const loc = async (url: string, to: string) => (await worker.fetch(new Request(url), make(to))).headers.get("location");
  assert.equal(await loc("https://lp.brand.com/spring/a", "/about/?x=1"), "/spring/about/?x=1");
  assert.equal(await loc("https://lp.brand.com/spring/a", `https://${SPRING}.apps.internal/about`), "https://lp.brand.com/spring/about");
  assert.equal(await loc("https://lp.brand.com/spring/a", "//cdn.example.com/x"), "//cdn.example.com/x");
  assert.equal(await loc("https://lp.brand.com/spring/a", "https://shop.example.com/"), "https://shop.example.com/");
  assert.equal(await loc("https://lp.brand.com/a", "/about/"), "/about/");
});

test("robots.txt / sitemap.xml：根路由的页面没有自带时按路径表生成；sitemap 跳过 noindex 与用作 404 的页面，带 lastmod；页面自带的 robots.txt（200）照用", async () => {
  const { env, seen } = domainsEnv({ "host:lp.brand.com": TABLE });
  const robots = await worker.fetch(new Request("https://lp.brand.com/robots.txt"), { ...env, DISPATCHER: envWith({}).env.DISPATCHER });
  assert.equal(robots.status, 200);
  assert.match(robots.headers.get("content-type")!, /^text\/plain/);
  assert.equal(await robots.text(), "User-agent: *\nAllow: /\n\nSitemap: https://lp.brand.com/sitemap.xml\n");
  const map = await worker.fetch(new Request("https://lp.brand.com/sitemap.xml"), { ...env, DISPATCHER: envWith({}).env.DISPATCHER });
  assert.equal(map.status, 200);
  assert.match(map.headers.get("content-type")!, /^application\/xml/);
  const xml = await map.text();
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9">/);
  assert.deepEqual([...xml.matchAll(/<url><loc>([^<]+)<\/loc>(?:<lastmod>([^<]+)<\/lastmod>)?<\/url>/g)].map((m) => [m[1], m[2]]), [
    ["https://lp.brand.com/", "2026-11-20T08:00:00Z"],
    ["https://lp.brand.com/spring/", "2026-11-21T09:30:00Z"],
  ]);
  // 用作 404 的页面也不进 sitemap；没有页面时是空的 urlset
  const nf = domainsEnv({ "host:lp.brand.com": { ...TABLE, notFound: SPRING }, "host:empty.brand.com": { routes: {} } });
  const xml2 = await (await worker.fetch(new Request("https://lp.brand.com/sitemap.xml"), { ...nf.env, DISPATCHER: envWith({}).env.DISPATCHER })).text();
  assert.doesNotMatch(xml2, /spring/);
  assert.match(await (await worker.fetch(new Request("https://empty.brand.com/sitemap.xml"), nf.env)).text(), /<urlset [^>]+>\n<\/urlset>/);
  // 根路由的页面自带 robots.txt：用它的
  const own = domainsEnv({ "host:lp.brand.com": TABLE });
  const ownEnv = { ...own.env, DISPATCHER: envWith({ [ROOT]: (req) => (new URL(req.url).pathname === "/robots.txt" ? new Response("User-agent: *\nDisallow: /private\n") : new Response("", { status: 404 })) }).env.DISPATCHER };
  assert.equal(await (await worker.fetch(new Request("https://lp.brand.com/robots.txt"), ownEnv)).text(), "User-agent: *\nDisallow: /private\n");
  assert.match(await (await worker.fetch(new Request("https://lp.brand.com/sitemap.xml"), ownEnv)).text(), /<urlset/);
  assert.deepEqual(seen, []);
});

test("redirect：整个域名 301 到另一个主机，保留路径与查询串（含 robots.txt、__kumi 以外的一切）；跳转目标不合法或指向自己时不跳", async () => {
  const { env, seen } = domainsEnv({ "host:brand.com": { routes: {}, redirect: "www.brand.com" }, "host:bad.brand.com": { ...TABLE, redirect: "http://evil.com/x" }, "host:self.brand.com": { ...TABLE, redirect: "self.brand.com" } });
  for (const [from, to] of [
    ["https://brand.com/", "https://www.brand.com/"],
    ["https://brand.com/spring/a.png?x=1&y=2", "https://www.brand.com/spring/a.png?x=1&y=2"],
    ["https://brand.com/robots.txt", "https://www.brand.com/robots.txt"],
    ["http://brand.com:8788/p?q", "http://www.brand.com:8788/p?q"],
  ]) {
    const r = await worker.fetch(new Request(from), env);
    assert.equal(r.status, 301, from);
    assert.equal(r.headers.get("location"), to);
    assert.equal(r.headers.get("cache-control"), "public, max-age=300", "跳转可能取消：浏览器只缓存 5 分钟");
  }
  assert.equal((await worker.fetch(new Request("https://brand.com/__kumi/tools/x"), env)).status, 404, "签名通道不跳");
  assert.equal((await worker.fetch(new Request("https://bad.brand.com/"), env)).status, 200, "不合法的跳转目标忽略，按路由分发");
  assert.equal((await worker.fetch(new Request("https://self.brand.com/"), env)).status, 200, "指向自己不跳");
  assert.deepEqual(seen, [`${ROOT} ${ROOT}.apps.internal/`, `${ROOT} ${ROOT}.apps.internal/`]);
});

test("notFound：没有匹配的路由、或页面里没有这个文件时，以 404 状态码返回这个域名自己的 404 页；插 <base> 让它的相对资源按它的路由加载；取不到退回中性 404", async () => {
  const page404 = "lpp-00000000000000000000000000000004";
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>Lost</title></head><body><img src="img/x.png"></body></html>';
  const apps = {
    [SPRING]: (req: Request) => (new URL(req.url).pathname === "/" ? new Response("spring") : new Response("", { status: 404 })),
    [page404]: (req: Request) => (new URL(req.url).pathname === "/" ? new Response(html, { headers: { "content-type": "text/html; charset=utf-8", etag: '"abc"' } }) : new Response("", { status: 404 })),
  };
  const table = { routes: { "/spring": { script: SPRING }, "/lost": { script: page404 } }, notFound: page404 };
  const make = (t: unknown) => ({ ...envWith(apps).env, EDGE_KV: { get: async () => t } });
  for (const p of ["/nothing/here", "/spring/missing.png", "/"]) {
    const r = await worker.fetch(new Request(`https://lp.brand.com${p}`), make(table));
    assert.equal(r.status, 404, p);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.headers.get("x-robots-tag"), "noindex");
    assert.equal(r.headers.get("etag"), null);
    assert.equal(await r.text(), html.replace("<head>", '<head><base href="/lost/">'), p);
  }
  // 404 页自己的资源：/lost/img/x.png 走它自己的路由（这里脚本里没有 → 仍是 404 页）
  assert.equal((await worker.fetch(new Request("https://lp.brand.com/spring/"), make(table))).status, 200);
  // HEAD 只回状态与头；POST 不给 404 页
  const head = await worker.fetch(new Request("https://lp.brand.com/nothing", { method: "HEAD" }), make(table));
  assert.equal(head.status, 404);
  assert.equal(await head.text(), "");
  const post = await worker.fetch(new Request("https://lp.brand.com/nothing", { method: "POST", body: "x" }), make(table));
  assert.equal(post.status, 404);
  assert.doesNotMatch(await post.text(), /Lost/);
  // 浏览器带着 Range / 条件请求头来：取 404 页时去掉，拿到的是整页
  let seenHeaders: Headers | undefined;
  const spyApps = { ...apps, [page404]: (req: Request) => ((seenHeaders = req.headers), apps[page404](req)) };
  const ranged = await worker.fetch(new Request("https://lp.brand.com/nothing", { headers: { range: "bytes=0-10", "if-none-match": '"abc"', "if-modified-since": "Sun, 22 Nov 2026 00:00:00 GMT", accept: "text/html" } }), { ...envWith(spyApps).env, EDGE_KV: { get: async () => table } });
  assert.equal(ranged.status, 404);
  assert.equal(await ranged.text(), html.replace("<head>", '<head><base href="/lost/">'));
  assert.equal(seenHeaders!.get("range"), null);
  assert.equal(seenHeaders!.get("if-none-match"), null);
  assert.equal(seenHeaders!.get("if-modified-since"), null);
  assert.equal(seenHeaders!.get("accept"), "text/html");
  // 404 页的脚本不在 / notFound 不是 lpp-* / 404 页没发布在本域名上（没有路由，就不插 <base>）
  const gone = await worker.fetch(new Request("https://lp.brand.com/x"), make({ ...table, notFound: "lpp-00000000000000000000000000000009" }));
  assert.equal(gone.status, 404);
  assert.match(await gone.text(), /404 Not Found/);
  assert.match(await (await worker.fetch(new Request("https://lp.brand.com/x"), make({ ...table, notFound: "a-49df791a-shop" }))).text(), /404 Not Found/);
  const elsewhere = await worker.fetch(new Request("https://lp.brand.com/x"), make({ routes: { "/spring": { script: SPRING } }, notFound: page404 }));
  assert.equal(elsewhere.status, 404);
  assert.equal(await elsewhere.text(), html);
});
