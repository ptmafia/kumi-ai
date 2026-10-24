/**
 * 本地执行器的隔离（sandbox/local-executor/isolation.mjs，docs/SANDBOX.md「本机开发」）：每条命令经 Anthropic sandbox-runtime 包裹。
 * 在 sandbox-runtime 支持的平台上跑（macOS：sandbox-exec；Linux：bubblewrap + socat + ripgrep）；不支持或缺依赖时整组跳过并写明原因。
 * 用临时的 HOME / DATA_DIR 造「本机凭据」与「Kumi 数据」，不碰真实的 ~/.ssh。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const base = realpathSync(mkdtempSync(join(tmpdir(), "kumi-isolation-")));
const home = join(base, "home");
mkdirSync(join(home, ".ssh"), { recursive: true });
writeFileSync(join(home, ".ssh", "id_ed25519"), "PRIVATE-KEY-MATERIAL");
const dataDir = join(base, "kumi-data");
mkdirSync(dataDir, { recursive: true });
writeFileSync(join(dataDir, "secret.key"), "KUMI-MASTER-KEY");
// 凭据位置按 HOME 算；Kumi 的 DATA_DIR 整个读不到
process.env.HOME = home;
process.env.DATA_DIR = dataDir;
delete process.env.LOCAL_EXECUTOR_UNSAFE;

const { ensureIsolation } = await import("../sandbox/local-executor/isolation.mjs");
const { createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
const skip = await ensureIsolation().then(
  () => false as const,
  (e: Error) => `sandbox-runtime 在这台机器上不可用，跳过：${e.message}`,
);

// 与 npm run dev:local-cloud 相同的布局：会话目录在 DATA_DIR/sandbox-local 下（DATA_DIR 整个屏蔽，本会话目录重新放开）
const rootDir = join(dataDir, "sandbox-local");
const server = createLocalExecutor({ rootDir, authToken: "tok" });
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(server.address() as any).port}`;
// 本机的一个服务：沙箱里应当能访问（预览、回调本机 Kumi 要用）
const local = http.createServer((_q, s) => s.end("local-ok"));
await new Promise<void>((r) => local.listen(0, "127.0.0.1", r));
after(async () => {
  server.close();
  local.close();
  rmSync(base, { recursive: true, force: true });
});

const post = async (path: string, body: unknown) =>
  (
    await fetch(url + path, {
      method: "POST",
      headers: {
        authorization: "Bearer tok",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    })
  ).json() as any;
const open = async (key: string) => (await post("/env/open", { key })) as { envId: string; cwd: string };
const sh = async (envId: string, command: string) =>
  (await post("/env/exec", { envId, command, timeout: 30 })).value as {
    exitCode: number;
    stdout: string;
    stderr: string;
  };
const hasCurl = spawnSync("curl", ["--version"]).status === 0;

test("/health 报告隔离方式", async () => {
  assert.equal(((await (await fetch(url + "/health")).json()) as any).isolation, "sandbox-runtime");
});

test("写：会话目录里可以写；会话目录外（执行器根目录、别的会话、HOME）写入被拒", { skip }, async () => {
  const a = await open("ws_iso/sess_a");
  const ok = await sh(a.envId, "echo hi > note.txt && mkdir -p proj && echo x > proj/y && cat note.txt");
  assert.equal(ok.exitCode, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), "hi");
  for (const target of [join(rootDir, "escape.txt"), join(rootDir, "ws_iso", "sess_b.txt"), join(home, "planted.txt"), join(base, "planted.txt")]) {
    const r = await sh(a.envId, `echo bad > '${target}'`);
    assert.notEqual(r.exitCode, 0, `不应写进 ${target}`);
    assert.match(r.stderr, /not permitted|Permission denied|Read-only/i);
  }
  // TMPDIR 在会话目录里，写临时文件可以
  const tmp = await sh(a.envId, 'f="$TMPDIR/t.txt"; echo t > "$f" && cat "$f" && echo "$TMPDIR"');
  assert.equal(tmp.exitCode, 0, tmp.stderr);
  assert.ok(tmp.stdout.includes(a.cwd), "TMPDIR 指到会话目录下");
});

test("读：本机凭据（~/.ssh）、Kumi 的 DATA_DIR、别的会话的文件都读不到", { skip }, async () => {
  const a = await open("ws_iso/sess_a");
  const b = await open("ws_iso/sess_b");
  assert.equal((await sh(b.envId, "echo other-session-secret > mine.txt")).exitCode, 0);
  for (const f of [join(home, ".ssh", "id_ed25519"), join(dataDir, "secret.key"), join(b.cwd, "mine.txt")]) {
    const r = await sh(a.envId, `cat '${f}'`);
    assert.notEqual(r.exitCode, 0, `不应读到 ${f}`);
    assert.doesNotMatch(r.stdout, /PRIVATE-KEY|KUMI-MASTER|other-session-secret/);
  }
  const ls = await sh(a.envId, `ls '${join(home, ".ssh")}'`);
  assert.doesNotMatch(ls.stdout, /id_ed25519/);
  // 自己会话的文件照常可读
  assert.equal((await sh(a.envId, "cat note.txt")).stdout.trim(), "hi");
});

test("读（/env/fs）：会话里指向外面的符号链接不能拿来读宿主文件", { skip }, async () => {
  const a = await open("ws_iso/sess_a");
  assert.equal((await sh(a.envId, `ln -sf '${join(home, ".ssh", "id_ed25519")}' key-link`)).exitCode, 0);
  const r = await post("/env/fs", {
    envId: a.envId,
    op: "read",
    path: join(a.cwd, "key-link"),
  });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "permission_denied");
});

test("网络：白名单外的域名被代理拒绝；本机回环可以访问", { skip: skip || (!hasCurl && "没有 curl，跳过") }, async () => {
  const a = await open("ws_iso/sess_a");
  const denied = await sh(a.envId, "curl -sS -m 10 -o /dev/null -w '%{http_code}' https://example.com/");
  assert.notEqual(denied.stdout.trim(), "200");
  assert.match(denied.stderr + denied.stdout, /403|CONNECT|blocked|denied|000/i);
  const loop = await sh(a.envId, `curl -sS -m 10 http://127.0.0.1:${(local.address() as any).port}/`);
  assert.equal(loop.stdout.trim(), "local-ok", loop.stderr);
});
