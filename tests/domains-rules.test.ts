/**
 * 域名的数据地基与纯规则（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 1；设计 docs/superpowers/specs/2026-11-22-domains.md §3.2–§3.5、§4.1）。
 * sqlite 与 pg 都跑（彻底删除用例碰库）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows, findRow } from "./helpers/db.ts";
import { coveredBy, hostToUnicode, isHostError, normalizeHost, parentDomains } from "../shared/domains/host.ts";
import { isApex, normalizeHostStrict, registrableDomain } from "../server/domains/host.ts";
import { domainOrigin, edgeFromTemplate, fullUrl, HTTPS_EDGE, normalizePath, validatePath } from "../shared/domains/path.ts";

await setupTestDb("domains-rules");
await import("../server/assets/hooks");
after(teardownTestDb);

const ok = (input: string, rules = {}) => {
  const r = normalizeHost(input, rules);
  assert.ok(!isHostError(r), `${input} → ${JSON.stringify(r)}`);
  return r;
};
const err = (input: string, rules = {}) => {
  const r = normalizeHost(input, rules);
  assert.ok(isHostError(r), `${input} 应被拒绝，得到 ${JSON.stringify(r)}`);
  return r.error;
};

test("host normalize punycode and both forms", () => {
  assert.deepEqual(ok("  LP.Brand.COM. "), { ascii: "lp.brand.com", unicode: "lp.brand.com" });
  // 粘贴整条地址也行：去掉协议、路径、查询
  assert.equal(ok("https://lp.brand.com/spring?x=1").ascii, "lp.brand.com");
  // Unicode 输入转 punycode，同时给出两种写法；punycode 输入也解回 Unicode
  assert.deepEqual(ok("Bücher.de"), { ascii: "xn--bcher-kva.de", unicode: "bücher.de" });
  assert.deepEqual(ok("lp.ブランド.jp"), { ascii: "lp.xn--gdkza9cxb.jp", unicode: "lp.ブランド.jp" });
  assert.equal(ok("xn--bcher-kva.de").unicode, "bücher.de");
  assert.equal(hostToUnicode("xn--zz-broken!.com"), "xn--zz-broken!.com");
  // 长度、格式
  assert.equal(err(""), "empty");
  assert.equal(err(`${["a", "b", "c", "d", "e"].map((c) => c.repeat(60)).join(".")}.com`), "too_long");
  assert.equal(err(`${"a".repeat(64)}.com`), "invalid");
  assert.equal(err("-lp.brand.com"), "invalid");
  assert.equal(err("lp-.brand.com"), "invalid");
  assert.equal(err("lp_x.brand.com"), "invalid");
  // 带协议时去掉默认端口；其他端口单独报
  assert.equal(ok("https://lp.brand.com:443/spring").ascii, "lp.brand.com");
  assert.equal(ok("http://lp.brand.com:80").ascii, "lp.brand.com");
  assert.equal(err("https://lp.brand.com:80/"), "port");
  assert.equal(err("lp.brand.com:8443"), "port");
  assert.equal(err("lp.brand.com:443"), "port");
  assert.equal(err("user@lp.brand.com"), "invalid");
  assert.equal(err("brand"), "invalid");
});

test("rejects ip localhost wildcard and kumi own domains", () => {
  assert.equal(err("1.2.3.4"), "ip");
  assert.equal(err("http://10.0.0.1/"), "ip");
  assert.equal(err("0x7f.1"), "ip");
  assert.equal(err("[::1]"), "ip");
  assert.equal(err("::1"), "ip");
  assert.equal(err("localhost"), "localhost");
  assert.equal(err("lp.brand.localhost"), "localhost");
  // 本地云（CNAME 目标在 .localhost 下）才收 *.localhost；裸 localhost 始终不收
  assert.equal(ok("lp.brand.localhost", { allowLocalhost: true }).ascii, "lp.brand.localhost");
  assert.equal(err("localhost", { allowLocalhost: true }), "localhost");
  assert.equal(err("*.brand.com"), "wildcard");
  const reserved = ["kumi.example.com", "apps.kumi-pages.com", "kumi-pages.com"];
  assert.equal(err("kumi.example.com", { reserved }), "reserved");
  assert.equal(err("x.kumi.example.com", { reserved }), "reserved");
  assert.equal(err("lp.kumi-pages.com", { reserved }), "reserved");
  // 只拦自己与子域：同主域的别的主机、只是后缀相同的不拦
  assert.equal(ok("www.example.com", { reserved }).ascii, "www.example.com");
  assert.equal(ok("notkumi-pages.com", { reserved }).ascii, "notkumi-pages.com");
});

test("server rejects unknown and special suffixes and public suffix itself", () => {
  const strict = (input: string, rules = {}) => normalizeHostStrict(input, rules);
  for (const h of ["lp.brand.local", "a.internal", "x.test", "shop.example", "abc.onion", "lp.brand.zzzz", "co.uk", "github.io", "com.cn"])
    assert.deepEqual(strict(h), { error: "invalid" }, h);
  assert.equal((strict("lp.brand.co.uk") as { ascii: string }).ascii, "lp.brand.co.uk");
  assert.equal((strict("me.github.io") as { ascii: string }).ascii, "me.github.io");
  assert.deepEqual(strict("lp.brand.localhost"), { error: "localhost" });
  assert.equal((strict("lp.brand.localhost", { allowLocalhost: true }) as { ascii: string }).ascii, "lp.brand.localhost");
  // 格式层的错误照常透传
  assert.deepEqual(strict("1.2.3.4"), { error: "ip" });
});

test("apex detected for alias hint", () => {
  assert.equal(isApex("brand.com"), true);
  assert.equal(isApex("brand.co.uk"), true);
  assert.equal(isApex("lp.brand.com"), false);
  assert.equal(isApex("www.brand.co.uk"), false);
});

test("coveredBy matches any parent like sdk", () => {
  assert.deepEqual(parentDomains("a.b.brand.com"), ["a.b.brand.com", "b.brand.com", "brand.com"]);
  assert.equal(coveredBy("a.b.brand.com", ["brand.com"]), true);
  assert.equal(coveredBy("brand.com", ["brand.com"]), true);
  assert.equal(coveredBy("lp.brand.com", ["https://brand.com", "other.jp"]), true);
  // 与 SDK 逐字一致：http:// 开头、带端口、带路径、大写写法都不算覆盖
  assert.equal(coveredBy("lp.brand.com", ["http://brand.com"]), false);
  assert.equal(coveredBy("lp.brand.com", ["brand.com:8080"]), false);
  assert.equal(coveredBy("lp.brand.com", ["https://brand.com/"]), false);
  assert.equal(coveredBy("lp.brand.com", ["Brand.com"]), false);
  assert.equal(coveredBy("brand.com.cn", ["brand.com"]), false);
  assert.equal(coveredBy("lp.brand.com", ["www.brand.com"]), false);
  assert.equal(coveredBy("lp.brand.com", []), false);
  // SDK 拿 location.hostname（punycode）比：档案里是 Unicode 写法时不算覆盖，punycode 写法才算
  assert.equal(coveredBy("lp.xn--bcher-kva.de", ["bücher.de"]), false);
  assert.equal(coveredBy("lp.xn--bcher-kva.de", ["xn--bcher-kva.de"]), true);
});

test("registrable domain via public suffix", () => {
  assert.equal(registrableDomain("lp.brand.co.uk"), "brand.co.uk");
  assert.equal(registrableDomain("a.b.brand.com"), "brand.com");
  assert.equal(registrableDomain("lp.brand.com.cn"), "brand.com.cn");
  assert.equal(registrableDomain("lp.brand.localhost"), "brand.localhost");
});

test("path normalize and reserved first segment", () => {
  assert.equal(normalizePath(""), "/");
  assert.equal(normalizePath("/"), "/");
  assert.equal(normalizePath("spring"), "/spring");
  assert.equal(normalizePath("//spring//sale/"), "/spring/sale");
  assert.equal(normalizePath(" /spring/// "), "/spring");
  assert.equal(validatePath("/"), null);
  assert.equal(validatePath("/spring-2026/sale_a"), null);
  assert.equal(validatePath(normalizePath("/__kumi/tools")), "reserved");
  assert.equal(validatePath("/__KUMI"), "reserved");
  assert.equal(validatePath(normalizePath(".well-known/acme")), "reserved");
  assert.equal(validatePath("/春"), "invalid");
  assert.equal(validatePath("/a.html"), "invalid");
  assert.equal(validatePath(`/${"a".repeat(300)}`), "too_long");
  assert.equal(fullUrl("lp.brand.com", "/", HTTPS_EDGE), "https://lp.brand.com/");
  assert.equal(fullUrl("lp.brand.com", "/spring", HTTPS_EDGE), "https://lp.brand.com/spring/");
  // 本地云：协议与端口跟本地边缘（应用发布地址模板）
  const local = edgeFromTemplate("http://{name}.apps.localhost:8858/");
  assert.deepEqual(local, { protocol: "http:", port: "8858" });
  assert.equal(fullUrl("lp.brand.localhost", "/spring", local), "http://lp.brand.localhost:8858/spring/");
  assert.equal(domainOrigin("lp.brand.localhost", local), "http://lp.brand.localhost:8858");
  assert.deepEqual(edgeFromTemplate("https://{name}.apps.kumi.example/"), HTTPS_EDGE);
});

test("verify token differs per workspace", async () => {
  const { verifyToken, dnsRecords } = await import("../server/domains/token.ts");
  const a = verifyToken("ws_a", "lp.brand.com");
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.equal(verifyToken("ws_a", "lp.brand.com"), a, "同一工作空间同一主机推导出同一个 token");
  assert.notEqual(verifyToken("ws_b", "lp.brand.com"), a);
  assert.notEqual(verifyToken("ws_a", "lp2.brand.com"), a);
  assert.deepEqual(dnsRecords("ws_a", "lp.brand.co.uk", "domains.kumi-pages.com"), [
    { type: "TXT", name: "_kumi-verify.lp.brand.co.uk", hostLabel: "_kumi-verify.lp", value: `kumi-verify=${verifyToken("ws_a", "lp.brand.co.uk")}`, purpose: "verify" },
    { type: "CNAME", name: "lp.brand.co.uk", hostLabel: "lp", value: "domains.kumi-pages.com", purpose: "cname" },
  ]);
  // 统一成小写 ascii 再算：Unicode、大小写、结尾的点得到同一个 token；不合法的主机名直接抛错
  assert.equal(verifyToken("ws_a", "Bücher.DE."), verifyToken("ws_a", "xn--bcher-kva.de"));
  assert.throws(() => verifyToken("ws_a", "a b.com"));
  const apex = dnsRecords("ws_a", "brand.com", "domains.kumi-pages.com");
  assert.equal(apex[0].hostLabel, "_kumi-verify");
  assert.equal(apex[1].hostLabel, "@");
});

test("domains config hidden when any env missing", async () => {
  const { platformDomainsConfig } = await import("../server/engine/cloudflare-platform.ts");
  const full: Record<string, string> = {
    CF_ACCOUNT_ID: "acc",
    CF_API_TOKEN: "tok",
    CF_PUBLISH_NAMESPACE: "kumi-apps",
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-pages.com/",
    CF_SAAS_ZONE_ID: "zone1",
    CF_SAAS_CNAME_TARGET: "domains.kumi-pages.com",
    CF_DOMAINS_KV_NAMESPACE_ID: "kv1",
    KUMI_PUBLIC_URL: "https://kumi.example.com",
    CF_SANDBOX_URL: "https://kumi-sandbox.acme.workers.dev",
    CF_SANDBOX_TOKEN: "sbx",
    CF_SANDBOX_PREVIEW_DOMAIN: "preview.kumi-sbx.com",
    MCP_APPS_SANDBOX_DOMAIN: "mcp-ui.kumi-sbx.com",
  };
  const saved = Object.fromEntries(Object.keys(full).map((k) => [k, process.env[k]]));
  const apply = (env: Record<string, string | undefined>) => {
    for (const k of Object.keys(full)) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
  };
  try {
    apply(full);
    const cfg = platformDomainsConfig();
    assert.ok(cfg);
    assert.equal(cfg.zoneId, "zone1");
    assert.equal(cfg.cnameTarget, "domains.kumi-pages.com");
    assert.equal(cfg.kvNamespaceId, "kv1");
    assert.equal(cfg.allowLocalhost, false);
    for (const h of ["domains.kumi-pages.com", "apps.kumi-pages.com", "kumi-pages.com", "kumi.example.com", "example.com", "kumi-sandbox.acme.workers.dev", "preview.kumi-sbx.com", "mcp-ui.kumi-sbx.com"])
      assert.ok(cfg.reservedHosts.includes(h), h);
    // 缺任何一项（含应用发布配置）都整体不显示
    for (const k of ["CF_SAAS_ZONE_ID", "CF_SAAS_CNAME_TARGET", "CF_DOMAINS_KV_NAMESPACE_ID", "CF_PUBLISH_NAMESPACE", "CF_API_TOKEN"]) {
      apply({ ...full, [k]: undefined });
      assert.equal(platformDomainsConfig(), undefined, `缺 ${k}`);
    }
    // CNAME 目标只收主机名
    apply({ ...full, CF_SAAS_CNAME_TARGET: "https://domains.kumi-pages.com/" });
    assert.equal(platformDomainsConfig(), undefined);
    // 本地云：CNAME 目标在 .localhost 下时客户域名也用 *.localhost
    apply({ ...full, CF_PUBLISH_URL_TEMPLATE: "http://{name}.apps.localhost:8788/", CF_SAAS_CNAME_TARGET: "domains.apps.localhost" });
    assert.equal(platformDomainsConfig()?.allowLocalhost, true);
    // 生产环境不放行 *.localhost
    const nodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      assert.equal(platformDomainsConfig()?.allowLocalhost, false);
    } finally {
      if (nodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = nodeEnv;
    }
  } finally {
    apply(saved);
  }
  // 生产环境拒绝本机的 CNAME 目标与假 DNS 文件
  const { validateConfig } = await import("../server/config.ts");
  const prod = { NODE_ENV: "production", KUMI_PUBLIC_URL: "https://kumi.example.com" };
  assert.match(validateConfig({ ...prod, CF_SAAS_CNAME_TARGET: "domains.apps.localhost" }).errors.join(), /CF_SAAS_CNAME_TARGET/);
  assert.match(validateConfig({ ...prod, KUMI_FAKE_DNS_FILE: "data/local-cloud/dns.json" }).errors.join(), /KUMI_FAKE_DNS_FILE/);
  // 三项全配（再加应用发布）时公网主机名的 CNAME 目标通过；三项只配一部分另有「全配或全不配」的错误（tests/config.test.ts）
  const saas = { CF_SAAS_ZONE_ID: "z", CF_DOMAINS_KV_NAMESPACE_ID: "kv", CF_ACCOUNT_ID: "a", CF_API_TOKEN: "t", CF_PUBLISH_NAMESPACE: "n", CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-pages.com/" };
  assert.deepEqual(validateConfig({ ...prod, ...saas, CF_SAAS_CNAME_TARGET: "domains.kumi-pages.com" }).errors, []);
  assert.doesNotMatch(validateConfig({ NODE_ENV: "development", CF_SAAS_CNAME_TARGET: "domains.apps.localhost", KUMI_FAKE_DNS_FILE: "x.json" }).errors.join(), /CF_SAAS_CNAME_TARGET|KUMI_FAKE_DNS_FILE/);
});

test("domain asset purge clears claims", async () => {
  const repo = await import("../server/assets/repo.ts");
  const { ctx } = await seedWorkspace({ workspaceId: "ws_dom", userId: "u_dom" });
  const t = Date.now();
  const a = await repo.createAsset(ctx, "domain", "lp.brand.com", { unicode: "lp.brand.com", status: "active", ptengineReg: "none" });
  assert.equal(a.kind, "domain");
  assert.equal(a.visibility, "view");
  assert.deepEqual(a.summary, { unicode: "lp.brand.com", status: "active", ptengineReg: "none", profileAssetId: null });
  await insertRow("domains", { id: a.id, workspaceId: ctx.workspaceId, host: "lp.brand.com", profileAssetId: null, status: "active", ptengineReg: "none", routesRev: 0, verifySince: Date.now(), createdBy: ctx.userId, createdAt: t, updatedAt: t });
  await insertRow("domain_claims", { host: "lp.brand.com", domainId: a.id, workspaceId: ctx.workspaceId, createdAt: t });
  // 同一工作空间同一主机名只一行
  await assert.rejects(insertRow("domains", { id: "domain_dup", workspaceId: ctx.workspaceId, host: "lp.brand.com", status: "dns_pending", ptengineReg: "none", routesRev: 0, verifySince: Date.now(), createdBy: ctx.userId, createdAt: t, updatedAt: t }));
  // 认领：主机名全局只一行（谁先证明所有权谁得到）
  await assert.rejects(insertRow("domain_claims", { host: "lp.brand.com", domainId: "domain_other", workspaceId: "ws_other", createdAt: t }));
  // 一个未发布的页面挂着这个域名的路径；同一域名同一路径唯一，没挂域名的页面不冲突
  const lp = (id: string, slug: string, extra: Record<string, unknown> = {}) =>
    insertRow("landing_pages", { id, workspaceId: ctx.workspaceId, slug, host: "kumi", settings: "{}", updatedAt: t, ...extra });
  await lp("landing_page_d1", "dom-1", { domainId: a.id, path: "/spring" });
  await assert.rejects(lp("landing_page_d2", "dom-2", { domainId: a.id, path: "/spring" }));
  await lp("landing_page_d3", "dom-3");
  await lp("landing_page_d4", "dom-4");
  // 资产名就是主机名，不能改
  await assert.rejects(repo.patchAsset(ctx, a.id, { name: "别的名字" }), (e: any) => e.status === 400);
  await repo.trashAsset(ctx, a.id);
  await repo.purgeAsset(ctx, a.id);
  assert.equal(await countRows("domains", { id: a.id }), 0);
  assert.equal(await countRows("domain_claims", { domainId: a.id }), 0);
  assert.equal(await countRows("assets", { id: a.id }), 0);
  const page = await findRow("landing_pages", { id: "landing_page_d1" });
  assert.equal(page.domainId, null);
  assert.equal(page.path, null);
});
