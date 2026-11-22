/** 启动配置校验：生产环境配错就在启动时失败（并说清楚），而不是运行中才暴露。 */
import test from "node:test";
import assert from "node:assert/strict";
import { validateConfig } from "../server/config.ts";

const prod = { NODE_ENV: "production", KUMI_PUBLIC_URL: "https://kumi.example.com", DATABASE_URL: "postgres://u:p@db/x", INSTANCE_ID: "kumi-0" };

test("完整的生产多实例配置：没有错误；推导出 Cookie Secure、监听 0.0.0.0", () => {
  const r = validateConfig(prod);
  assert.deepEqual(r.errors, []);
  assert.equal(r.production, true);
  assert.equal(r.cookieSecure, true);
  assert.equal(r.host, "0.0.0.0");
});

test("数字配置写错（非数字 / 负数）直接报错，而不是悄悄回落默认值", () => {
  const r = validateConfig({ HEARTBEAT_MS: "15s", MAX_CONCURRENT_RUNS: "-3", DRAIN_TIMEOUT_MS: "600000" });
  assert.equal(r.errors.length, 2);
  assert.match(r.errors.join("\n"), /HEARTBEAT_MS/);
  assert.match(r.errors.join("\n"), /MAX_CONCURRENT_RUNS/);
});

test("枚举：LOG_FORMAT 只能是 json / pretty；租约 / 进度间隔要是正整数", () => {
  assert.match(validateConfig({ SESSION_LEASE_MS: "60s" }).errors.join(), /SESSION_LEASE_MS/);
  assert.match(validateConfig({ SESSION_PROGRESS_MS: "0" }).errors.join(), /SESSION_PROGRESS_MS/);
  assert.match(validateConfig({ LOG_FORMAT: "xml" }).errors.join(), /LOG_FORMAT/);
});

test("生产必须有 https 的 KUMI_PUBLIC_URL；不能开本地开发用的隧道", () => {
  assert.match(validateConfig({ ...prod, KUMI_PUBLIC_URL: "" }).errors.join(), /KUMI_PUBLIC_URL/);
  assert.match(validateConfig({ ...prod, KUMI_PUBLIC_URL: "http://kumi.example.com" }).errors.join(), /https/);
  assert.match(validateConfig({ ...prod, KUMI_PUBLIC_TUNNEL: "cloudflared" }).errors.join(), /KUMI_PUBLIC_TUNNEL/);
});

test("APP_TOOL_URL_TEMPLATE 只给本地开发 / 走查：生产设置了就拒绝启动，开发不受影响", () => {
  const tpl = "http://127.0.0.1:8787/{name}";
  assert.match(validateConfig({ ...prod, APP_TOOL_URL_TEMPLATE: tpl }).errors.join(), /APP_TOOL_URL_TEMPLATE.*生产/);
  assert.deepEqual(validateConfig({ ...prod, APP_TOOL_URL_TEMPLATE: "  " }).errors, [], "空值等于没设");
  assert.deepEqual(validateConfig({ APP_TOOL_URL_TEMPLATE: tpl }).errors, []);
});

test("上线必须用 Cloudflare 账号：生产环境的执行服务 / 应用发布指向本机或本地云（npm run dev:local-cloud）一律拒绝启动，开发不受影响", () => {
  const local = {
    KUMI_LOCAL_CLOUD: "1",
    CF_SANDBOX_URL: "http://127.0.0.1:4318/",
    CF_API_BASE: "http://127.0.0.1:8787/client/v4",
    CF_PUBLISH_URL_TEMPLATE: "http://{name}.apps.localhost:8788/",
    LOCAL_EXECUTOR_UNSAFE: "1",
  };
  const errs = validateConfig({ ...prod, ...local }).errors.join("\n");
  for (const k of Object.keys(local)) assert.match(errs, new RegExp(k), `${k} 应当被拒绝`);
  for (const bad of ["https://localhost:4318/", "https://127.0.0.1/", "https://kumi-sandbox.localhost/", "http://kumi-sandbox.example.workers.dev/", "https://10.0.0.5/", "https://[::1]/"])
    assert.match(validateConfig({ ...prod, CF_SANDBOX_URL: bad }).errors.join(), /CF_SANDBOX_URL/, bad);
  assert.match(validateConfig({ ...prod, CF_PUBLISH_URL_TEMPLATE: "http://{name}.apps.example.com/" }).errors.join(), /CF_PUBLISH_URL_TEMPLATE/);
  // 真实账号的地址照常通过
  const real = { CF_SANDBOX_URL: "https://kumi-sandbox.acme.workers.dev", CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/", CF_SANDBOX_PREVIEW_DOMAIN: "preview.example.com" };
  assert.deepEqual(validateConfig({ ...prod, ...real }).errors, []);
  assert.deepEqual(validateConfig(local).errors, [], "开发环境可以接本地云");
});

test("多实例（数据库会话存储）必须显式 INSTANCE_ID：缺省值落在共享卷里，所有实例会共用一个 id、互相误收尾", () => {
  const { INSTANCE_ID: _x, ...noId } = prod;
  assert.match(validateConfig(noId).errors.join(), /INSTANCE_ID/);
  assert.equal(validateConfig({ DATABASE_URL: "postgres://x" }).errors.length, 0, "非生产只警告");
  assert.match(validateConfig({ DATABASE_URL: "postgres://x" }).warnings.join(), /INSTANCE_ID/);
});

test("生产用 sqlite（单实例）：警告不能零停机发布", () => {
  const r = validateConfig({ NODE_ENV: "production", KUMI_PUBLIC_URL: "https://s.example.com" });
  assert.deepEqual(r.errors, []);
  assert.match(r.warnings.join(), /零停机/);
});

test("开发默认：127.0.0.1、Cookie 不强制 Secure", () => {
  const r = validateConfig({});
  assert.equal(r.production, false);
  assert.equal(r.host, "127.0.0.1");
  assert.equal(r.cookieSecure, false);
  assert.equal(validateConfig({ HOST: "0.0.0.0", COOKIE_SECURE: "true" }).cookieSecure, true);
});

test("边缘路由 KV 跟应用发布走、客户自定义域名两项要么全配要么全不配：生产配了应用发布没配 KV、只配一部分、CNAME 目标不是主机名、应用发布没配齐都拒绝启动；开发不拦", () => {
  const pub = { CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "t", CF_PUBLISH_NAMESPACE: "kumi-apps", CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/", CF_DOMAINS_KV_NAMESPACE_ID: "kv1" };
  const saas = { CF_SAAS_ZONE_ID: "zone1", CF_SAAS_CNAME_TARGET: "domains.example-apps.com" };
  assert.deepEqual(validateConfig({ ...prod, ...pub, ...saas }).errors, [], "全配");
  assert.deepEqual(validateConfig({ ...prod, ...pub }).errors, [], "全不配");
  const { CF_DOMAINS_KV_NAMESPACE_ID: _kv, ...pubNoKv } = pub;
  assert.match(validateConfig({ ...prod, ...pubNoKv }).errors.join(), /配了应用发布但没配 CF_DOMAINS_KV_NAMESPACE_ID/);
  const partial = validateConfig({ ...prod, ...pub, CF_SAAS_ZONE_ID: "zone1" }).errors.join("\n");
  assert.match(partial, /全配、要么全不配/);
  assert.match(partial, /缺 CF_SAAS_CNAME_TARGET/);
  assert.match(validateConfig({ ...prod, ...pub, ...saas, CF_SAAS_CNAME_TARGET: "https://domains.example-apps.com/" }).errors.join(), /CF_SAAS_CNAME_TARGET 要是主机名/);
  assert.match(validateConfig({ ...prod, ...saas }).errors.join(), /应用发布没配齐：缺 CF_ACCOUNT_ID/);
  assert.deepEqual(validateConfig({ CF_SAAS_ZONE_ID: "zone1" }).errors, [], "开发环境不拦（本地云与测试按需只配一部分）");
});

