/**
 * 不需要 E2B 凭证的自检：把 e2b 模块替换成假实现，验证协议、路径校验、鉴权、
 * 去重、非零退出码这几条真正容易写错的分支。
 *
 * 跑法：node selftest.mjs
 */
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

// 用一个临时目录放假的 e2b 模块，通过 import map 注入
const dir = mkdtempSync(join(tmpdir(), "e2b-fake-"));
const fake = join(dir, "e2b.mjs");
writeFileSync(
  fake,
  `
export class CommandExitError extends Error {
  constructor(r){ super("exit " + r.exitCode); Object.assign(this, r); }
}
globalThis.__e2bCalls = globalThis.__e2bCalls || [];
export const calls = globalThis.__e2bCalls;
export class Sandbox {
  static async create(template, opts){ calls.push({op:"create", template, opts}); return new Sandbox(); }
  files = { write: async (entries) => { calls.push({op:"write", entries}); } };
  commands = { run: async (cmd, opts) => {
    calls.push({op:"run", cmd, opts});
    if (cmd.includes("fail.py")) throw new CommandExitError({exitCode: 3, stdout: "partial", stderr: "boom"});
    return { exitCode: 0, stdout: "hello", stderr: "" };
  }};
  async kill(){ calls.push({op:"kill"}); }
}
`,
);

register(
  `data:text/javascript,
  export async function resolve(spec, ctx, next) {
    if (spec === "e2b") return { url: ${JSON.stringify(pathToFileURL(fake).href)}, shortCircuit: true };
    return next(spec, ctx);
  }`,
  import.meta.url,
);

process.env.E2B_API_KEY = "test-key";
process.env.EXECUTOR_TOKEN = "secret-token";
process.env.PORT = "4318";
process.env.HOST = "127.0.0.1";

await import(pathToFileURL(fake).href);
const calls = globalThis.__e2bCalls;
await import("./server.mjs");
await new Promise((r) => setTimeout(r, 300));

// server.mjs 用固定端口启动，这里直接按环境变量里的端口探测
const PORT = 4318;
const BASE = `http://127.0.0.1:${PORT}`;
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");

const post = (body, token = "secret-token") =>
  fetch(BASE + "/", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

const baseReq = (over = {}) => ({
  executionId: "act_" + Math.random().toString(36).slice(2),
  skill: "demo",
  path: "scripts/run.py",
  args: ["--x", "1"],
  files: [
    { path: "SKILL.md", base64: b64("# demo") },
    { path: "scripts/run.py", base64: b64("print('hi')") },
  ],
  ...over,
});

let pass = 0,
  fail = 0;
const t = async (name, fn) => {
  try {
    await fn();
    console.log("  ✔", name);
    pass++;
  } catch (e) {
    console.log("  ✖", name, "\n     ", e.message);
    fail++;
  }
};

console.log("E2B 执行服务自检");

await t("健康检查", async () => {
  const r = await fetch(BASE + "/health");
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ok, true);
});

await t("缺少 token 被拒", async () => {
  const r = await post(baseReq(), "");
  assert.equal(r.status, 401);
});

await t("错误 token 被拒", async () => {
  const r = await post(baseReq(), "wrong-token-xx");
  assert.equal(r.status, 401);
});

await t("正常执行返回 exitCode 0", async () => {
  const r = await post(baseReq());
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.exitCode, 0);
  assert.equal(j.stdout, "hello");
});

await t("脚本非零退出仍返回 200，带 exitCode 与 stderr", async () => {
  const r = await post(baseReq({ path: "scripts/fail.py", files: [
    { path: "scripts/fail.py", base64: b64("import sys;sys.exit(3)") },
  ] }));
  assert.equal(r.status, 200, "非零退出不该是 HTTP 错误");
  const j = await r.json();
  assert.equal(j.exitCode, 3);
  assert.equal(j.stderr, "boom");
});

await t("路径穿越被拒（..）", async () => {
  const r = await post(baseReq({ path: "scripts/../../etc/passwd" }));
  assert.equal(r.status, 400);
});

await t("绝对路径被拒", async () => {
  const r = await post(baseReq({ path: "/etc/passwd" }));
  assert.equal(r.status, 400);
});

await t("scripts/ 之外的路径被拒", async () => {
  const r = await post(baseReq({ path: "SKILL.md" }));
  assert.equal(r.status, 400);
});

await t("files 里的穿越路径被拒", async () => {
  const r = await post(
    baseReq({ files: [{ path: "../evil.py", base64: b64("x") }] }),
  );
  assert.equal(r.status, 400);
});

await t("不支持的脚本类型被拒", async () => {
  const r = await post(baseReq({ path: "scripts/run.rb", files: [
    { path: "scripts/run.rb", base64: b64("puts 1") },
  ] }));
  assert.equal(r.status, 400);
});

await t("files 里没有目标脚本被拒", async () => {
  const r = await post(baseReq({ files: [{ path: "SKILL.md", base64: b64("x") }] }));
  assert.equal(r.status, 400);
});

await t("同一 executionId 只执行一次（去重）", async () => {
  const req = baseReq();
  const before = calls.filter((c) => c.op === "run").length;
  const [a, b] = await Promise.all([post(req), post(req)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const after = calls.filter((c) => c.op === "run").length;
  assert.equal(after - before, 1, "重放不该重复执行脚本");
});

await t("每次执行都回收沙箱", async () => {
  const creates = calls.filter((c) => c.op === "create").length;
  const kills = calls.filter((c) => c.op === "kill").length;
  assert.equal(creates, kills, `create=${creates} kill=${kills}，沙箱有泄漏`);
});

await t("沙箱环境变量不含宿主凭证", async () => {
  const run = calls.filter((c) => c.op === "run").at(-1);
  const envs = JSON.stringify(run.opts.envs || {});
  assert.ok(!envs.includes("test-key"), "E2B_API_KEY 泄漏进了沙箱");
  assert.ok(!("E2B_API_KEY" in (run.opts.envs || {})));
});

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
