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

test("落地页的脚本名 lp-<slug> 同样按路径分发（含 Referer 兜底）；不合 slug 规则的 lp- 名 404", async () => {
  const LP = "lp-rpn8x7hd8u";
  const { env, seen } = envWith({ [LP]: ok });
  assert.equal((await worker.fetch(new Request(`${BASE}/${LP}/`), env)).status, 200);
  assert.equal((await worker.fetch(new Request(`${BASE}/img/a.webp`, { headers: { referer: `${BASE}/${LP}/` } }), env)).status, 200);
  assert.deepEqual(seen, [`${LP} ${LP}.apps.internal/`, `${LP} ${LP}.apps.internal/img/a.webp`]);
  assert.equal((await worker.fetch(new Request(`${BASE}/lp-a/`), env)).status, 404);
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
