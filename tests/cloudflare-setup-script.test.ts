/** scripts/cloudflare-publish-setup.mjs：对着本地模拟的 Cloudflare API 跑，检查它发出的请求（子域名形式的 DNS 与路由幂等配置）。 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

async function mockCf(state: { routes: any[]; records: any[] }) {
  const seen: string[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString();
    const path = (req.url ?? "").replace(/^\/client\/v4/, "");
    seen.push(`${req.method} ${path.split("?")[0]}`);
    const ok = (result: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ success: true, errors: [], result }));
    if (path.startsWith("/accounts/acc/workers/dispatch/namespaces") && req.method === "GET") return ok([{ namespace_name: "pi-studio-apps" }]);
    if (path.startsWith("/accounts/acc/workers/scripts/") && req.method === "PUT") return ok({});
    if (path.endsWith("/subdomain") && req.method === "POST") return ok({});
    if (path === "/accounts/acc/workers/subdomain") return ok({ subdomain: "acme" });
    if (path.startsWith("/zones?name=")) return ok([{ id: "zone1", name: "example.com" }]);
    if (path.startsWith("/zones/zone1/workers/routes") && req.method === "GET") return ok(state.routes);
    if (path === "/zones/zone1/workers/routes" && req.method === "POST") return state.routes.push(JSON.parse(body)), ok({});
    if (path.startsWith("/zones/zone1/dns_records") && req.method === "GET") {
      const name = new URL("http://x" + path).searchParams.get("name");
      return ok(state.records.filter((r) => r.name === name));
    }
    if (path === "/zones/zone1/dns_records" && req.method === "POST") return state.records.push(JSON.parse(body)), ok({});
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ success: false, errors: [{ message: "unmocked " + path }] }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${(server.address() as any).port}/client/v4`, seen, close: () => server.close() };
}

test("--apps-domain + --zone：建通配 DNS（代理）与 *.apps 路由指向分发 Worker；再跑一次不重复创建；打印子域名形式的地址模板", async () => {
  const state = { routes: [] as any[], records: [] as any[] };
  const cf = await mockCf(state);
  try {
    const env = { ...process.env, CF_API_BASE: cf.base, CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "t", CF_DISPATCH_SECRET: "s" };
    const args = ["scripts/cloudflare-publish-setup.mjs", "--apps-domain", "apps.example.com", "--zone", "example.com"];
    const first = await run(process.execPath, args, { env });
    assert.match(first.stdout, /CF_PUBLISH_URL_TEMPLATE=https:\/\/\{name\}\.apps\.example\.com\//);
    assert.deepEqual(state.routes, [{ pattern: "*.apps.example.com/*", script: "pi-studio-dispatch" }]);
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
