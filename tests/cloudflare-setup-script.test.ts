/** scripts/cloudflare-publish-setup.mjs：对着本地模拟的 Cloudflare API 跑，检查它发出的请求（子域名形式的 DNS 与路由、边缘 KV、SaaS 区的回源与路由，全部幂等）。 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

type State = { routes: any[]; records: any[]; kv?: { id: string; title: string }[]; fallback?: string | null; saasRoutes?: any[]; saasRecords?: any[] };
async function mockCf(state: State) {
  const seen: string[] = [];
  /** 部署脚本时的请求体（multipart，含 metadata 的 bindings） */
  const puts: Record<string, string> = {};
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString();
    const path = (req.url ?? "").replace(/^\/client\/v4/, "");
    seen.push(`${req.method} ${path.split("?")[0]}`);
    const ok = (result: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ success: true, errors: [], result }));
    if (path.startsWith("/accounts/acc/workers/dispatch/namespaces") && req.method === "GET") return ok([{ namespace_name: "kumi-apps" }]);
    if (path.startsWith("/accounts/acc/workers/scripts/") && req.method === "PUT") return (puts[path.split("/").pop()!] = body), ok({});
    if (path.endsWith("/subdomain") && req.method === "POST") return ok({});
    if (path === "/accounts/acc/workers/subdomain") return ok({ subdomain: "acme" });
    if (path.startsWith("/accounts/acc/storage/kv/namespaces") && req.method === "GET") {
      const page = Number(new URL("http://x" + path).searchParams.get("page")) || 1;
      const all = state.kv ?? [];
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ success: true, errors: [], result: all.slice((page - 1) * 1, page * 1), result_info: { page, total_pages: Math.max(1, all.length) } }));
    }
    if (path === "/accounts/acc/storage/kv/namespaces" && req.method === "POST") {
      const ns = { id: `kv-${(state.kv ??= []).length + 1}`, title: JSON.parse(body).title };
      state.kv.push(ns);
      return ok(ns);
    }
    if (path.startsWith("/zones?name=example-apps.com")) return ok([{ id: "zsaas", name: "example-apps.com" }]);
    if (path.startsWith("/zones?name=")) return ok([{ id: "zone1", name: "example.com" }]);
    if (path === "/zones/zsaas/custom_hostnames/fallback_origin" && req.method === "GET")
      return state.fallback ? ok({ origin: state.fallback, status: "active" }) : res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ success: false, errors: [{ code: 1551, message: "No fallback origin found" }] }));
    if (path === "/zones/zsaas/custom_hostnames/fallback_origin" && req.method === "PUT") return (state.fallback = JSON.parse(body).origin), ok({ origin: state.fallback });
    if (path.startsWith("/zones/zsaas/workers/routes") && req.method === "GET") return ok((state.saasRoutes ??= []));
    if (path === "/zones/zsaas/workers/routes" && req.method === "POST") return (state.saasRoutes ??= []).push({ id: `sr${state.saasRoutes.length}`, ...JSON.parse(body) }), ok({});
    if (path.startsWith("/zones/zsaas/workers/routes/") && req.method === "DELETE") return (state.saasRoutes = (state.saasRoutes ?? []).filter((r) => r.id !== path.split("/").pop())), ok({});
    if (path.startsWith("/zones/zsaas/dns_records") && req.method === "GET") {
      const name = new URL("http://x" + path).searchParams.get("name");
      return ok((state.saasRecords ??= []).filter((r) => r.name === name));
    }
    if (path === "/zones/zsaas/dns_records" && req.method === "POST") return (state.saasRecords ??= []).push({ id: `srec${state.saasRecords.length}`, ...JSON.parse(body) }), ok({});
    if (path.startsWith("/zones/zone1/workers/routes") && req.method === "GET") return ok(state.routes);
    if (path === "/zones/zone1/workers/routes" && req.method === "POST") return state.routes.push({ id: `route${state.routes.length}`, ...JSON.parse(body) }), ok({});
    if (path.startsWith("/zones/zone1/dns_records") && req.method === "GET") {
      const name = new URL("http://x" + path).searchParams.get("name");
      return ok(state.records.filter((r) => r.name === name));
    }
    if (path === "/zones/zone1/dns_records" && req.method === "POST") return state.records.push({ id: `rec${state.records.length}`, ...JSON.parse(body) }), ok({});
    if (path.startsWith("/zones/zone1/dns_records/") && req.method === "DELETE") return (state.records = state.records.filter((r) => r.id !== path.split("/").pop())), ok({});
    if (path.startsWith("/zones/zone1/workers/routes/") && req.method === "DELETE") return (state.routes = state.routes.filter((r) => r.id !== path.split("/").pop())), ok({});
    if (path.startsWith("/accounts/acc/workers/dispatch/namespaces/kumi-apps/scripts") && req.method === "GET") return ok([]);
    if (req.method === "DELETE") return ok({});
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ success: false, errors: [{ message: "unmocked " + path }] }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${(server.address() as any).port}/client/v4`, seen, puts, close: () => server.close() };
}

test("--apps-domain + --zone：建通配 DNS（代理）与 *.apps 路由指向分发 Worker；再跑一次不重复创建；打印子域名形式的地址模板", async () => {
  const state = { routes: [] as any[], records: [] as any[] };
  const cf = await mockCf(state);
  try {
    const env = { ...process.env, CF_API_BASE: cf.base, CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "t", CF_DISPATCH_SECRET: "s" };
    const args = ["scripts/cloudflare-publish-setup.mjs", "--apps-domain", "apps.example.com", "--zone", "example.com"];
    const first = await run(process.execPath, args, { env });
    assert.match(first.stdout, /CF_PUBLISH_URL_TEMPLATE=https:\/\/\{name\}\.apps\.example\.com\//);
    assert.deepEqual(state.routes.map(({ pattern, script }) => ({ pattern, script })), [{ pattern: "*.apps.example.com/*", script: "kumi-dispatch" }]);
    assert.equal(state.records.length, 1);
    assert.equal(state.records[0].name, "*.apps.example.com");
    assert.equal(state.records[0].proxied, true);
    await run(process.execPath, args, { env });
    assert.equal(state.routes.length, 1, "幂等");
    assert.equal(state.records.length, 1, "幂等");
  } finally {
    cf.close();
  }
});

test("--apps-domain 不在 --zone 下时直接报错；已有记录不是代理 / 路由指向别的 Worker 时给出警告；--teardown 带 --zone 时删掉路由与 DNS", async () => {
  const state = { routes: [{ id: "r_other", pattern: "*.apps.example.com/*", script: "someone-else" }] as any[], records: [{ id: "rec_x", name: "*.apps.example.com", type: "A", proxied: false }] as any[] };
  const cf = await mockCf(state);
  try {
    const env = { ...process.env, CF_API_BASE: cf.base, CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "t", CF_DISPATCH_SECRET: "s" };
    await assert.rejects(run(process.execPath, ["scripts/cloudflare-publish-setup.mjs", "--apps-domain", "apps.other.com", "--zone", "example.com"], { env }), (e: any) => /不在/.test(e.stderr + e.stdout));
    const out = await run(process.execPath, ["scripts/cloudflare-publish-setup.mjs", "--apps-domain", "apps.example.com", "--zone", "example.com"], { env });
    assert.match(out.stdout + out.stderr, /指向 someone-else/);
    assert.match(out.stdout + out.stderr, /没有开启代理/);
    const ours = { routes: [{ id: "r1", pattern: "*.apps.example.com/*", script: "kumi-dispatch" }] as any[], records: [{ id: "rec1", name: "*.apps.example.com", type: "AAAA", proxied: true }] as any[] };
    cf.close();
    const cf2 = await mockCf(ours);
    try {
      await run(process.execPath, ["scripts/cloudflare-publish-setup.mjs", "--apps-domain", "apps.example.com", "--zone", "example.com", "--teardown"], { env: { ...env, CF_API_BASE: cf2.base } });
      assert.deepEqual(ours.routes, []);
      assert.deepEqual(ours.records, []);
    } finally {
      cf2.close();
    }
  } finally {
    cf.close();
  }
});

test("边缘 KV：给了 CF_EDGE_KV_NAMESPACE_ID 就绑它；没给按标题找（翻页），找不到就建并打印 id；每次都显式绑 EDGE_KV，不用 keep_bindings", async () => {
  const state: State = { routes: [], records: [], kv: [{ id: "other", title: "something-else" }] };
  const cf = await mockCf(state);
  try {
    const env = { ...process.env, CF_API_BASE: cf.base, CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "t", CF_DISPATCH_SECRET: "s" };
    delete (env as Record<string, unknown>).CF_EDGE_KV_NAMESPACE_ID;
    const first = await run(process.execPath, ["scripts/cloudflare-publish-setup.mjs"], { env });
    assert.deepEqual(state.kv!.map((n) => n.title), ["something-else", "kumi-edge"], "没找到就新建");
    assert.match(first.stdout, /已创建边缘 KV「kumi-edge」：kv-2/);
    assert.match(cf.puts["kumi-dispatch"]!, /\{"type":"kv_namespace","name":"EDGE_KV","namespace_id":"kv-2"\}/);
    assert.doesNotMatch(cf.puts["kumi-dispatch"]!, /keep_bindings/);
    assert.match(first.stdout, /CF_DISPATCH_WORKER=kumi-dispatch/);
    assert.match(first.stdout, /CF_EDGE_KV_NAMESPACE_ID=kv-2/, "不开客户域名也打印边缘 KV");
    assert.match(first.stdout, /加 --saas-zone/);
    assert.doesNotMatch(first.stdout, /CF_SAAS_ZONE_ID=/);
    // 再跑：按标题找到（第二页），不重复建
    const again = await run(process.execPath, ["scripts/cloudflare-publish-setup.mjs"], { env });
    assert.equal(state.kv!.length, 2);
    assert.match(again.stdout, /复用已有边缘 KV「kumi-edge」：kv-2/);
    // 环境变量指定：直接用，不查不建
    await run(process.execPath, ["scripts/cloudflare-publish-setup.mjs"], { env: { ...env, CF_EDGE_KV_NAMESPACE_ID: "kv123" } });
    assert.match(cf.puts["kumi-dispatch"]!, /\{"type":"kv_namespace","name":"EDGE_KV","namespace_id":"kv123"\}/);
    assert.equal(state.kv!.length, 2);
  } finally {
    cf.close();
  }
});

test("--saas-zone：幂等配置回源 A 记录与 fallback origin、CNAME 目标、*/* 路由指向分发 Worker，打印 CF_SAAS_* 两行与边缘 KV；再跑不重复；回源是别的地址时退出、--force 才改；--teardown 只删 */* 路由", async () => {
  const state: State = { routes: [], records: [], kv: [] };
  const cf = await mockCf(state);
  try {
    const env = { ...process.env, CF_API_BASE: cf.base, CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "t", CF_DISPATCH_SECRET: "s", CF_EDGE_KV_NAMESPACE_ID: "kv9" };
    const args = ["scripts/cloudflare-publish-setup.mjs", "--saas-zone", "example-apps.com"];
    const out = await run(process.execPath, args, { env });
    assert.deepEqual(state.saasRecords!.map(({ type, name, content, proxied }) => ({ type, name, content, proxied })), [
      { type: "A", name: "fallback.example-apps.com", content: "192.0.2.0", proxied: true },
      { type: "CNAME", name: "domains.example-apps.com", content: "fallback.example-apps.com", proxied: true },
    ]);
    assert.equal(state.fallback, "fallback.example-apps.com");
    assert.deepEqual(state.saasRoutes!.map(({ pattern, script }) => ({ pattern, script })), [{ pattern: "*/*", script: "kumi-dispatch" }]);
    assert.match(out.stdout, /CF_EDGE_KV_NAMESPACE_ID=kv9\n.*\nCF_SAAS_ZONE_ID=zsaas\nCF_SAAS_CNAME_TARGET=domains\.example-apps\.com/);
    const before = cf.seen.length;
    const again = await run(process.execPath, args, { env });
    assert.equal(state.saasRecords!.length, 2, "幂等");
    assert.equal(state.saasRoutes!.length, 1, "幂等");
    assert.match(again.stdout, /回源已是 fallback\.example-apps\.com/);
    assert.ok(!cf.seen.slice(before).includes("PUT /zones/zsaas/custom_hostnames/fallback_origin"), "回源一致不重写");
    // 回源已经是别的地址：报错退出、不改；加 --force 才覆盖
    state.fallback = "origin.other-service.com";
    await assert.rejects(run(process.execPath, args, { env }), (e: any) => e.code === 3 && /--force/.test(e.stderr));
    assert.equal(state.fallback, "origin.other-service.com");
    await run(process.execPath, [...args, "--force"], { env });
    assert.equal(state.fallback, "fallback.example-apps.com");
    // 路由指向别的 Worker：只警告
    state.saasRoutes = [{ id: "x", pattern: "*/*", script: "someone-else" }];
    assert.match((await run(process.execPath, args, { env })).stderr, /指向 someone-else/);
    state.saasRoutes = [{ id: "x", pattern: "*/*", script: "kumi-dispatch" }];
    await run(process.execPath, [...args, "--teardown"], { env });
    assert.deepEqual(state.saasRoutes, []);
    assert.equal(state.saasRecords!.length, 2, "回源记录保留");
  } finally {
    cf.close();
  }
});
