/** scripts/cloudflare-publish-setup.mjs：对着本地模拟的 Cloudflare API 跑，检查它发出的请求（子域名形式的 DNS 与路由幂等配置）。 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

async function mockCf(state: { routes: any[]; records: any[] }) {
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
    if (path.startsWith("/zones?name=")) return ok([{ id: "zone1", name: "example.com" }]);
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

test("--domains-kv：分发 Worker 绑上路径表 KV（DOMAINS）；不给时不绑、请求保留上一版的 KV 绑定并警告", async () => {
  const cf = await mockCf({ routes: [], records: [] });
  try {
    const env = { ...process.env, CF_API_BASE: cf.base, CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "t", CF_DISPATCH_SECRET: "s" };
    const plain = await run(process.execPath, ["scripts/cloudflare-publish-setup.mjs"], { env });
    assert.doesNotMatch(cf.puts["kumi-dispatch"]!, /"DOMAINS"/);
    assert.match(cf.puts["kumi-dispatch"]!, /"keep_bindings":\["kv_namespace"\]/, "没给时保留上一版的 KV 绑定");
    assert.match(plain.stderr, /没有传 --domains-kv/);
    await run(process.execPath, ["scripts/cloudflare-publish-setup.mjs", "--domains-kv", "kv123"], { env });
    assert.match(cf.puts["kumi-dispatch"]!, /\{"type":"kv_namespace","name":"DOMAINS","namespace_id":"kv123"\}/);
    assert.doesNotMatch(cf.puts["kumi-dispatch"]!, /keep_bindings/);
  } finally {
    cf.close();
  }
});
