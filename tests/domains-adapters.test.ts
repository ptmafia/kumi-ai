/**
 * 客户自定义域名的接口适配（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 2；设计 2026-11-22-domains.md §3.3–§3.6、§4.3）：
 * server/domains/cloudflare.ts（自定义主机名）、kv.ts（路径表）、dns.ts（可注入的解析器）对着本地云的假服务（sandbox/local-cloud/cf-api.mjs）跑。
 * 不碰数据库；按约定 sqlite 与 pg 各跑一次。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeCloudflare } from "./helpers/fake-cloudflare.ts";
import { CfDomainError, deleteHostname, ensureHostname, isTransient, readHostname, revalidate, type DomainsCf } from "../server/domains/cloudflare.ts";
import { deleteRoutes, listKeys, putRoutes, readRoutes } from "../server/domains/kv.ts";
import { dnsResolver, fileResolver, lookup, publicResolver } from "../server/domains/dns.ts";

const CF = { token: "dom-token", accountId: "acc-dom", namespace: "ns-dom", zoneId: "zone-dom", kvNamespace: "kv-dom" };
const ACTIVATE_MS = 300;
const tmp = mkdtempSync(join(tmpdir(), "kumi-domains-adapters-"));
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: ACTIVATE_MS, hostnameMode: "auto" });
const savedBase = process.env.CF_API_BASE;
process.env.CF_API_BASE = fake.base;
const cfg: DomainsCf = { zoneId: CF.zoneId, kvNamespaceId: CF.kvNamespace, dispatchWorker: "kumi-dispatch", publish: { accountId: CF.accountId, apiToken: CF.token } };
after(async () => {
  await fake.close();
  if (savedBase === undefined) delete process.env.CF_API_BASE;
  else process.env.CF_API_BASE = savedBase;
  rmSync(tmp, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rejectsWith = async (p: Promise<unknown>, code: string) => {
  const e = await p.then(
    () => assert.fail(`应当抛出 ${code}`),
    (e) => e,
  );
  assert.ok(e instanceof CfDomainError, String(e));
  assert.equal(e.code, code);
  return e as CfDomainError;
};
const posts = () => fake.calls.filter((c) => c.method === "POST" && c.path.endsWith("/custom_hostnames")).length;

test("ensureHostname idempotent and reuses existing", async () => {
  const first = await ensureHostname("lp.idem.com", cfg);
  assert.equal(first.created, true);
  assert.equal(first.hostname.hostname, "lp.idem.com");
  assert.equal(first.hostname.phase, "issuing");
  const before = posts();
  const again = await ensureHostname("lp.idem.com", cfg);
  assert.equal(again.created, false);
  assert.equal(again.hostname.id, first.hostname.id);
  assert.equal(posts(), before, "已存在时不再 POST");
  // 按名过滤是包含匹配：只认精确同名，不会把 x-lp.idem.com 当成 lp.idem.com
  const other = await ensureHostname("x-lp.idem.com", cfg);
  assert.notEqual(other.hostname.id, first.hostname.id);
  assert.deepEqual(fake.hostnameNames().filter((h) => h.endsWith("idem.com")).sort(), ["lp.idem.com", "x-lp.idem.com"]);
  // 建后过一会证书与主机名一起生效
  await sleep(ACTIVATE_MS + 50);
  const v = await readHostname(first.hostname.id, cfg);
  assert.equal(v?.phase, "active");
  assert.equal(v?.status, "active");
  assert.equal(v?.sslStatus, "active");
  // 请求形状：ssl 带 http / dv / TLS 1.2（fake 不合法会回 400）
  assert.equal(fake.hostname("lp.idem.com")?.ssl.settings.min_tls_version, "1.2");
});

test("delete 404 counts as success", async () => {
  const { hostname } = await ensureHostname("del.brand.com", cfg);
  await deleteHostname(hostname.id, "del.brand.com", cfg);
  assert.equal(fake.hostname("del.brand.com"), undefined);
  await deleteHostname(hostname.id, "del.brand.com", cfg);
  await deleteHostname(hostname.id, undefined, cfg);
  assert.equal(await readHostname(hostname.id, cfg), undefined);
  // id 属于别的主机名时不删
  const keep = await ensureHostname("keep.brand.com", cfg);
  await rejectsWith(deleteHostname(keep.hostname.id, "someone-else.com", cfg), "CF_ERROR");
  assert.ok(fake.hostname("keep.brand.com"));
});

test("taken by another platform stays pending, 1406 means same zone", async () => {
  // 官方行为：别家 SaaS 持有同名时照样建成功，只是 CNAME 指向别家，一直 pending（由状态机结合 DNS 诊断解释）
  const t = await ensureHostname("taken-lp.brand.com", cfg);
  assert.equal(t.created, true);
  await sleep(ACTIVATE_MS + 50);
  const v = await readHostname(t.hostname.id, cfg);
  assert.equal(v?.phase, "issuing");
  assert.equal(v?.status, "pending");
  assert.ok(v?.errors.some((m) => /does not CNAME to this zone/.test(m)));
  // POST 已生效但回包丢了 → 操作内重试 POST → 1406 → 再查找到并沿用，不会建出两个
  fake.loseResponseNext(1, "POST");
  const lost = await ensureHostname("lp.lost-reply.com", cfg);
  assert.equal(lost.created, false);
  assert.equal(lost.hostname.id, fake.hostname("lp.lost-reply.com")?.id);
  assert.ok(fake.calls.filter((c) => c.method === "POST" && c.path.endsWith("/custom_hostnames")).length >= 2);
  // 1406 而本区找不到可用的同名（旧记录还在删除中）→ 暂时不通，下一轮再找再建
  await ensureHostname("lp.deleting.com", cfg);
  fake.setHostname("lp.deleting.com", { status: "pending_deletion" });
  const e406 = await rejectsWith(ensureHostname("lp.deleting.com", cfg), "CF_UNAVAILABLE");
  assert.equal(isTransient(e406), true);
  // 主机名不被接受（1407）
  const e = await rejectsWith(ensureHostname("bad_host.brand.com", cfg), "HOSTNAME_REJECTED");
  assert.equal(isTransient(e), false);
});

test("5xx and network map to CF_UNAVAILABLE without state change", async () => {
  const before = fake.hostnameNames().length;
  fake.failNext(2, 503);
  const e = await rejectsWith(ensureHostname("lp.flaky.com", cfg), "CF_UNAVAILABLE");
  assert.equal(isTransient(e), true);
  fake.dropNext(2);
  await rejectsWith(ensureHostname("lp.flaky.com", cfg), "CF_UNAVAILABLE");
  assert.equal(fake.hostnameNames().length, before, "没有建出主机名");
  // 一次 5xx 在操作内重试一次就过去了
  fake.failNext(1, 502);
  const ok = await ensureHostname("lp.flaky.com", cfg);
  assert.equal(ok.created, true);
  // 凭据错误不是「暂时不通」
  const bad = await rejectsWith(readHostname(ok.hostname.id, { ...cfg, publish: { ...cfg.publish, apiToken: "wrong" } }), "CF_ERROR");
  assert.equal(isTransient(bad), false);
});

test("rate limited honors retry-after", async () => {
  const { hostname } = await ensureHostname("lp.ratelimit.com", cfg);
  // 短的 Retry-After：在请求里等一次再试
  fake.rateLimitNext(1, 1);
  const t = Date.now();
  const v = await readHostname(hostname.id, cfg);
  assert.equal(v?.id, hostname.id);
  assert.ok(Date.now() - t >= 950, `应等约 1 秒，实际 ${Date.now() - t}ms`);
  // 长的 Retry-After：不在请求里干等，带上 retryAfterMs 交给调用方推迟
  const n = fake.calls.length;
  fake.rateLimitNext(3, 120);
  const e = await rejectsWith(readHostname(hostname.id, cfg), "CF_RATE_LIMITED");
  assert.equal(e.retryAfterMs, 120_000);
  assert.equal(isTransient(e), true);
  assert.equal(fake.calls.length - n, 1, "只发了一次");
  fake.failNext(0, 200);
});

test("revalidate patches, returns null when rejected（删后重建交给 service.ts dropHostname）", async () => {
  const { hostname } = await ensureHostname("lp.reissue.com", cfg);
  fake.setHostname("lp.reissue.com", { sslStatus: "validation_timed_out" });
  assert.equal((await readHostname(hostname.id, cfg))?.phase, "ssl_failed");
  // PATCH 成功：同一个 id，重新进入签发
  const patched = await revalidate("lp.reissue.com", hostname.id, cfg);
  assert.equal(patched?.id, hostname.id);
  assert.equal(patched?.phase, "issuing");
  assert.ok(fake.calls.some((c) => c.method === "PATCH" && c.path.endsWith(`/custom_hostnames/${hostname.id}`)));
  // PATCH 被拒：返回 null，适配层自己不删（删主机名只经 service.ts dropHostname，要求持有认领）
  fake.failNext(1, 400);
  assert.equal(await revalidate("lp.reissue.com", hostname.id, cfg), null);
  assert.equal(fake.hostname("lp.reissue.com")?.id, hostname.id, "没有删");
  // 主机名已被删（PATCH 404）：同样返回 null
  await deleteHostname(hostname.id, undefined, cfg);
  assert.equal(await revalidate("lp.reissue.com", hostname.id, cfg), null);
});

test("hostname phases cover moved expired caa and failed", async () => {
  const caa = await ensureHostname("caa-lp.brand.com", cfg);
  const blocked = await ensureHostname("lp.blocked.com", cfg);
  const failed = await ensureHostname("fail-lp.brand.com", cfg);
  const moved = await ensureHostname("lp.moved.com", cfg);
  await sleep(ACTIVATE_MS + 50);
  assert.equal((await readHostname(caa.hostname.id, cfg))?.phase, "caa_blocked");
  const f = await readHostname(failed.hostname.id, cfg);
  assert.equal(f?.phase, "ssl_failed");
  assert.ok(f?.errors.length);
  assert.equal((await readHostname(moved.hostname.id, cfg))?.phase, "active");
  fake.setHostname("lp.moved.com", { status: "moved" });
  assert.equal((await readHostname(moved.hostname.id, cfg))?.phase, "moved");
  fake.setHostname("lp.moved.com", { status: "active", sslStatus: "expired" });
  assert.equal((await readHostname(moved.hostname.id, cfg))?.phase, "ssl_expired");
  // 封禁单独一类（重新签发没用）
  fake.setHostname("lp.blocked.com", { status: "pending_blocked" });
  assert.equal((await readHostname(blocked.hostname.id, cfg))?.phase, "blocked");
  // 多视角 CAA 检查错误、DNSSEC 错误不算 CAA 被挡，原文留在 errors 里
  for (const message of ["multiple perspective CAA check error: timeout", "dnssec: bogus"]) {
    fake.setHostname("lp.blocked.com", { status: "pending", sslStatus: "pending_validation", validationErrors: [{ message }] });
    const d = await readHostname(blocked.hostname.id, cfg);
    assert.equal(d?.phase, "issuing", message);
    assert.ok(d?.errors.includes(message));
  }
  // Cloudflare 新增的未知状态按「还在进行」处理
  fake.setHostname("lp.moved.com", { status: "something_new", sslStatus: "something_new" });
  assert.equal((await readHostname(moved.hostname.id, cfg))?.phase, "issuing");
});

test("kv roundtrip via fake：值 + metadata（multipart）、按前缀枚举带 metadata 并翻页", async () => {
  const value = { routes: { "/": { script: "lp-home" }, "/spring": { script: "lp-spring", noindex: true } } };
  const m = { v: 3, h: "abcd" };
  assert.equal(await readRoutes("lp.kv.com", cfg), null);
  await putRoutes("lp.kv.com", value, m, cfg);
  assert.deepEqual(await readRoutes("lp.kv.com", cfg), value);
  // 一个主机一个键 host:<host>，键名 URL 编码；metadata 随键存
  assert.deepEqual(JSON.parse(fake.kvGet("host:lp.kv.com")!), value);
  assert.deepEqual(fake.kvMeta("host:lp.kv.com"), m);
  assert.ok(fake.calls.some((c) => c.method === "PUT" && c.path.endsWith("/storage/kv/namespaces/kv-dom/values/host%3Alp.kv.com")));
  assert.deepEqual(await listKeys("host:", cfg), [{ name: "host:lp.kv.com", metadata: m }]);
  // 翻页：1000 一页，按 cursor 取完；只列给定前缀
  for (let i = 0; i < 1005; i++) await fetch(`${fake.base}/accounts/${CF.accountId}/storage/kv/namespaces/${CF.kvNamespace}/values/${encodeURIComponent(`script:lp-${String(i).padStart(4, "0")}`)}`, { method: "PUT", body: "{}", headers: { authorization: `Bearer ${CF.token}` } });
  const before = fake.calls.filter((c) => c.path.endsWith("/keys")).length;
  const scripts = await listKeys("script:", cfg);
  assert.equal(scripts.length, 1005);
  assert.equal(scripts[0]!.metadata, null, "写时没带 metadata");
  assert.equal(fake.calls.filter((c) => c.path.endsWith("/keys")).length - before, 2, "两页");
  assert.equal((await listKeys("host:", cfg)).length, 1);
  await deleteRoutes("lp.kv.com", cfg);
  assert.equal(await readRoutes("lp.kv.com", cfg), null);
  await deleteRoutes("lp.kv.com", cfg);
  // 命名空间配错是配置问题，不当成「没有」
  await rejectsWith(putRoutes("lp.kv.com", value, m, { ...cfg, kvNamespaceId: "nope" }), "CF_ERROR");
  await rejectsWith(listKeys("host:", { ...cfg, kvNamespaceId: "nope" }), "CF_ERROR");
  // 5xx 照样归为暂时不通
  fake.failNext(2, 500);
  await rejectsWith(putRoutes("lp.kv.com", value, m, cfg), "CF_UNAVAILABLE");

  // 落盘：本地云重启后主机名与 KV 还在
  const stateDir = join(tmp, "state");
  const a = await startFakeCloudflare({ ...CF, stateDir, activateAfterMs: 0 });
  process.env.CF_API_BASE = a.base;
  try {
    const { hostname } = await ensureHostname("lp.persist.com", cfg);
    await putRoutes("lp.persist.com", value, m, cfg);
    await a.close();
    const b = await startFakeCloudflare({ ...CF, stateDir, activateAfterMs: 0 });
    process.env.CF_API_BASE = b.base;
    try {
      assert.equal((await readHostname(hostname.id, cfg))?.phase, "active");
      assert.deepEqual(await readRoutes("lp.persist.com", cfg), value);
      assert.deepEqual(await listKeys("host:lp.persist", cfg), [{ name: "host:lp.persist.com", metadata: m }], "metadata 也落盘");
    } finally {
      await b.close();
    }
  } finally {
    process.env.CF_API_BASE = fake.base;
  }
});

test("fake dns file refused in production", async () => {
  const saved = { NODE_ENV: process.env.NODE_ENV, KUMI_FAKE_DNS_FILE: process.env.KUMI_FAKE_DNS_FILE };
  const file = join(tmp, "dns-prod.json");
  writeFileSync(file, "{}");
  try {
    process.env.KUMI_FAKE_DNS_FILE = file;
    process.env.NODE_ENV = "production";
    assert.throws(() => dnsResolver(), /KUMI_FAKE_DNS_FILE/);
    const { validateConfig } = await import("../server/config.ts");
    assert.match(validateConfig({ NODE_ENV: "production", KUMI_PUBLIC_URL: "https://kumi.example.com", KUMI_FAKE_DNS_FILE: file }).errors.join(), /KUMI_FAKE_DNS_FILE/);
    process.env.NODE_ENV = "test";
    assert.deepEqual(await lookup("nothing.example.org"), { txt: [], apexTxt: [], cname: null, a: [], aaaa: [], failed: false });
    // 没设置时用公共解析器（1.1.1.1 / 8.8.8.8）
    delete process.env.KUMI_FAKE_DNS_FILE;
    assert.deepEqual((dnsResolver() as any).getServers(), ["1.1.1.1", "8.8.8.8"]);
    assert.deepEqual((publicResolver() as any).getServers(), ["1.1.1.1", "8.8.8.8"]);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("txt accepted on apex too", async () => {
  const file = join(tmp, "dns.json");
  writeFileSync(
    file,
    JSON.stringify({
      // 主域上的同名记录（一个主域下多个子域名只放一条）；分段的 TXT 拼起来
      "_kumi-verify.brand.co.uk": { txt: [["kumi-verify=", "apex-token"]] },
      "_KUMI-VERIFY.LP.BRAND.CO.UK.": { txt: [" kumi-verify=host-token ", "kumi-verify=apex-token"] },
      "lp.brand.co.uk": { cname: "Domains.Kumi-Pages.com.", a: ["192.0.2.1"] },
      "www.brand.co.uk": { txt: ["ignored"], a: ["203.0.113.5"], aaaa: ["2001:db8::5"] },
      "down.brand.co.uk": { servfail: true },
    }),
  );
  const r = fileResolver(file);
  // 主机名自己那条与主域上那条分开给（判「值不一致」只看自己那条，评审 I1）
  assert.deepEqual(await lookup("lp.brand.co.uk", r), {
    txt: ["kumi-verify=host-token", "kumi-verify=apex-token"],
    apexTxt: ["kumi-verify=apex-token"],
    cname: "domains.kumi-pages.com",
    a: ["192.0.2.1"],
    aaaa: [],
    failed: false,
  });
  // 子域名自己没有记录时，主域上的同名记录也算
  assert.deepEqual((await lookup("shop.brand.co.uk", r)).apexTxt, ["kumi-verify=apex-token"]);
  assert.deepEqual((await lookup("shop.brand.co.uk", r)).txt, []);
  // 主机本身的 TXT 不算（只认 _kumi-verify 记录）；A 记录（可能做了拉平）照实给出
  const apex = await lookup("www.brand.co.uk", r);
  assert.deepEqual(apex, { txt: [], apexTxt: ["kumi-verify=apex-token"], cname: null, a: ["203.0.113.5"], aaaa: ["2001:db8::5"], failed: false });
  // 根域名：主机就是主域，只查一个名字
  assert.deepEqual(await lookup("brand.co.uk", r), { txt: ["kumi-verify=apex-token"], apexTxt: [], cname: null, a: [], aaaa: [], failed: false });
  // 快速解析器（添加前预估）：短超时只试一次
  assert.deepEqual((publicResolver({ quick: true }) as any).getServers(), ["1.1.1.1", "8.8.8.8"]);
  // 查询本身失败（SERVFAIL / 超时）与「没有记录」区分开
  const down = await lookup("down.brand.co.uk", r);
  assert.equal(down.failed, true);
  assert.equal(down.cname, null);
  // 文件改了立即生效（每次查询重读）
  writeFileSync(file, JSON.stringify({ "lp.brand.co.uk": { cname: "elsewhere.example.net" } }));
  assert.deepEqual(await lookup("lp.brand.co.uk", r), { txt: [], apexTxt: [], cname: "elsewhere.example.net", a: [], aaaa: [], failed: false });
});
