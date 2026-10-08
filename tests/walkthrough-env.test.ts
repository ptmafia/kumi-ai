// K-51：走查脚本启动的服务拿不到开发者 .env 与 shell 里的真实凭据。
// 服务支持 KUMI_SKIP_DOTENV=1 不读 .env；走查脚本只把白名单里的系统变量与脚本自己设的值传给服务。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDotenv } from "../server/dotenv.ts";
// @ts-expect-error 纯 .mjs 脚本，没有类型声明
import { walkthroughEnv } from "../scripts/walkthrough-env.mjs";

const dir = mkdtempSync(join(tmpdir(), "kumi-dotenv-"));
const file = join(dir, ".env");
writeFileSync(file, "CF_SANDBOX_TOKEN=real-token\nPORT=9999\n");

test("服务读 .env：默认读、不覆盖已有变量；KUMI_SKIP_DOTENV=1 时完全不读", () => {
  const env: Record<string, string | undefined> = { PORT: "1234" };
  assert.equal(loadDotenv(env, file), true);
  assert.equal(env.CF_SANDBOX_TOKEN, "real-token");
  assert.equal(env.PORT, "1234", "已有的变量优先");
  const skipped: Record<string, string | undefined> = { KUMI_SKIP_DOTENV: "1" };
  assert.equal(loadDotenv(skipped, file), false);
  assert.equal(skipped.CF_SANDBOX_TOKEN, undefined);
  assert.equal(loadDotenv({}, join(dir, "missing.env")), false, "没有 .env 时什么也不做");
});

test("走查环境：只留系统变量与脚本给的值，真实凭据一个都不带", () => {
  const real = {
    PATH: "/usr/bin",
    HOME: "/Users/x",
    LANG: "ja_JP.UTF-8",
    TMPDIR: "/tmp/",
    CF_SANDBOX_URL: "https://sandbox.example.com",
    CF_SANDBOX_TOKEN: "t",
    CF_DISPATCH_SECRET: "s",
    CF_API_TOKEN: "cf",
    E2B_API_KEY: "e2b",
    KUMI_DISPATCH_SECRET: "k",
    KUMI_ENCRYPTION_KEY: "key",
    OPENAI_API_KEY: "sk-real",
    ANTHROPIC_API_KEY: "sk-ant",
    DATABASE_URL: "postgres://prod",
    PLATFORM_ADMIN_USER_IDS: "u_1",
    SETUP_TOKEN: "x",
    ALLOW_PRIVATE_INTEGRATIONS: "true",
  };
  const env = walkthroughEnv({ PORT: "4000", CF_API_TOKEN: "fake-token" }, real);
  assert.equal(env.KUMI_SKIP_DOTENV, "1");
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.HOME, "/Users/x");
  assert.equal(env.LANG, "ja_JP.UTF-8");
  assert.equal(env.PORT, "4000");
  assert.equal(env.CF_API_TOKEN, "fake-token", "脚本自己给的假平台值保留");
  for (const k of Object.keys(real)) if (!["PATH", "HOME", "LANG", "TMPDIR", "CF_API_TOKEN"].includes(k)) assert.equal(env[k], undefined, k);
});

test("每个走查脚本都用 walkthroughEnv 启动服务，不把 process.env 整个传下去", () => {
  const scripts = readdirSync("scripts").filter((f) => f.endsWith("-walkthrough.mjs"));
  assert.ok(scripts.length >= 6);
  for (const f of scripts) {
    const src = readFileSync(join("scripts", f), "utf8");
    assert.match(src, /walkthroughEnv\(/, f);
    assert.doesNotMatch(src, /\.\.\.process\.env/, f);
  }
});

test("服务入口与迁移入口都经 loadDotenv 读 .env（KUMI_SKIP_DOTENV 对两者都生效）", () => {
  for (const f of ["server/index.ts", "server/migrate.ts"]) {
    const src = readFileSync(f, "utf8");
    assert.match(src, /loadDotenv\(\)/, f);
    assert.doesNotMatch(src, /process\.loadEnvFile/, f);
  }
});
