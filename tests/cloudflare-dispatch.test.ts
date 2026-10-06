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
const BASE = "https://pi-studio-dispatch.acme.workers.dev";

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
  assert.match(await miss.text(), /不存在或已下线/);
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
