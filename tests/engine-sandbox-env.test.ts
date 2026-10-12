/**
 * SandboxExecutionEnv（server/engine/sandbox-env.ts，spec Phase 9）：用 /env/* 协议实现 pi 1.1 的 ExecutionEnv
 * （旧 harness 的 capture / onUpdate 形状仍可用）。后端是本地执行器（进程内起、真实 HTTP、经 safeFetch）。
 * 上游一致性套件见 tests/engine-sandbox-env-conformance.test.ts；这里测 Kumi 自己的约定（越界、超时、输出上限）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "kumi-sbx-env-data-"));
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
const { openSandboxEnv, SandboxExecutionEnv } = await import("../server/engine/sandbox-env");
const { BACKGROUND_CONTEXT, loadSkills, applyShellOutputUpdate, withAbortSignal } = await import("@earendil-works/pi-agent-core");
// 错误类型取 pi 1.1 的（SandboxExecutionEnv 实现的是 @earendil-works/pi-durable/env 的 ExecutionEnv）
const { FileError, ExecutionError } = await import("@earendil-works/pi-durable/env");
type ShellOutputView = import("@earendil-works/pi-agent-core").ShellOutputView;

const rootDir = mkdtempSync(join(tmpdir(), "kumi-sbx-env-root-"));
const server: Server = createLocalExecutor({ rootDir, authToken: "secret" });
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
test.after(() => new Promise<void>((r) => server.close(() => r())));
const ctx = BACKGROUND_CONTEXT;

test("openSandboxEnv：打开后 cwd 是沙箱根目录；文件操作逐个走一遍并返回 Result", async () => {
  const env = await openSandboxEnv({ baseUrl: base, token: "secret", key: "ws1/sessA" });
  assert.ok(env instanceof SandboxExecutionEnv);
  assert.ok(env.cwd.startsWith(rootDir) || env.cwd.includes("ws1"));

  assert.equal((await env.writeFile("a/one.txt", "第一行\n第二行\n", ctx)).ok, true);
  const text = await env.readTextFile("a/one.txt", ctx);
  assert.ok(text.ok && text.value === "第一行\n第二行\n");
  const lines = await env.readTextLines("a/one.txt", { maxLines: 1 }, ctx);
  assert.ok(lines.ok);
  assert.deepEqual(lines.value, ["第一行"]);
  const bin = await env.readBinaryFile("a/one.txt", ctx);
  assert.ok(bin.ok);
  assert.equal(Buffer.from(bin.value).toString("utf8"), "第一行\n第二行\n");
  assert.equal((await env.appendFile("a/one.txt", "第三行\n", ctx)).ok, true);
  const after = await env.readTextFile("a/one.txt", ctx);
  assert.ok(after.ok && after.value.endsWith("第三行\n"));
  assert.equal((await env.writeFile("a/bytes.bin", new Uint8Array([0, 1, 2, 255]), ctx)).ok, true);
  const bytes = await env.readBinaryFile("a/bytes.bin", ctx);
  assert.ok(bytes.ok);
  assert.deepEqual([...bytes.value], [0, 1, 2, 255]);

  assert.equal((await env.renameFile("a/one.txt", "a/two.txt", ctx)).ok, true);
  const exists1 = await env.exists("a/one.txt", ctx);
  const exists2 = await env.exists("a/two.txt", ctx);
  assert.ok(exists1.ok && exists1.value === false);
  assert.ok(exists2.ok && exists2.value === true);

  const info = await env.fileInfo("a/two.txt", ctx);
  assert.ok(info.ok);
  assert.equal(info.value.kind, "file");
  assert.equal(info.value.name, "two.txt");
  assert.ok(info.value.size > 0);
  const list = await env.listDir("a", ctx);
  assert.ok(list.ok);
  assert.deepEqual(list.value.map((f) => f.name).sort(), ["bytes.bin", "two.txt"]);

  assert.equal((await env.createDir("b/c/d", undefined, ctx)).ok, true);
  const dinfo = await env.fileInfo("b/c/d", ctx);
  assert.ok(dinfo.ok && dinfo.value.kind === "directory");
  assert.equal((await env.remove("b", { recursive: true }, ctx)).ok, true);
  const gone = await env.exists("b", ctx);
  assert.ok(gone.ok && gone.value === false);

  const tmp = await env.createTempDir("pre-", ctx);
  assert.ok(tmp.ok && tmp.value.includes("pre-"));
  const tf = await env.createTempFile({ prefix: "f-", suffix: ".txt" }, ctx);
  assert.ok(tf.ok && tf.value.endsWith(".txt"));
  const abs = await env.absolutePath("a/two.txt", ctx);
  assert.ok(abs.ok && abs.value.startsWith("/"));
  const joined = await env.joinPath([env.cwd, "a", "two.txt"], ctx);
  assert.ok(joined.ok && joined.value.endsWith("a/two.txt"));
  const canon = await env.canonicalPath("a/two.txt", ctx);
  assert.ok(canon.ok && canon.value.endsWith("a/two.txt"));
  await env.close();
});

test("错误映射：不存在 → FileError not_found；越界 → permission_denied；关闭后的 env → FileError 而不是 throw", async () => {
  const env = await openSandboxEnv({ baseUrl: base, token: "secret", key: "ws1/sessB" });
  const missing = await env.readTextFile("nope.txt", ctx);
  assert.ok(!missing.ok);
  assert.ok(missing.error instanceof FileError);
  assert.equal(missing.error.code, "not_found");
  const esc = await env.readTextFile("../../../etc/hosts", ctx);
  assert.ok(!esc.ok && esc.error.code === "permission_denied");
  await env.close();
  const closed = await env.exists("x", ctx);
  assert.ok(!closed.ok);
  assert.ok(closed.error instanceof FileError);
  assert.equal(closed.error.code, "unknown");
  assert.match(closed.error.message, /404|不存在|已关闭/);
});

test("exec：合并 stdout/stderr 经 onUpdate 交付，返回 exitCode 与 truncation；超时 → ExecutionError timeout；已中止 → aborted", async () => {
  const env = await openSandboxEnv({ baseUrl: base, token: "secret", key: "ws1/sessC" });
  let view: ShellOutputView | undefined;
  const r = await env.exec(
    "echo out; echo err 1>&2; exit 2",
    { capture: { limits: { maxBytes: 50_000, maxLines: 2000, retain: "tail" } }, onUpdate: (u) => void (view = applyShellOutputUpdate(view, u)) },
    ctx,
  );
  assert.ok(r.ok);
  assert.equal(r.value.exitCode, 2);
  assert.equal(r.value.truncation.truncated, false);
  assert.match(view!.text, /out/);
  assert.match(view!.text, /err/);

  // 尾部截断：只留最后几行，truncation 标记为 lines
  let v2: ShellOutputView | undefined;
  const big = await env.exec("seq 1 500", { capture: { limits: { maxBytes: 50_000, maxLines: 5, retain: "tail" } }, onUpdate: (u) => void (v2 = applyShellOutputUpdate(v2, u)) }, ctx);
  assert.ok(big.ok);
  assert.equal(big.value.truncation.truncated, true);
  assert.equal(big.value.truncation.truncatedBy, "lines");
  assert.match(v2!.text.trim(), /500$/);

  // cwd 与 env 透传
  await env.createDir("sub", undefined, ctx);
  let v3: ShellOutputView | undefined;
  const cwd = await env.exec("basename \"$PWD\"; echo $FOO", { cwd: "sub", env: { FOO: "bar" }, capture: { limits: { maxBytes: 1000, maxLines: 10 } }, onUpdate: (u) => void (v3 = applyShellOutputUpdate(v3, u)) }, ctx);
  assert.ok(cwd.ok);
  assert.equal(v3!.text.trim(), "sub\nbar");

  const t = await env.exec("sleep 5", { timeout: 0.3 }, ctx);
  assert.ok(!t.ok);
  assert.ok(t.error instanceof ExecutionError);
  assert.equal(t.error.code, "timeout");

  const ac = new AbortController();
  ac.abort();
  const aborted = await env.exec("echo hi", undefined, withAbortSignal(ac.signal, ctx));
  assert.ok(!aborted.ok && aborted.error.code === "aborted");
  await env.close();
});

test("服务不可达 / 鉴权失败：openSandboxEnv 抛错（带 status），已开的 env 的操作返回 FileError unknown 而不是 throw", async () => {
  await assert.rejects(openSandboxEnv({ baseUrl: base, token: "wrong", key: "ws1/sessD" }), /401|认证/);
  const dead = new SandboxExecutionEnv({ baseUrl: "http://127.0.0.1:9/", token: "", envId: "x", cwd: "/nowhere" });
  const r = await dead.readTextFile("a", ctx);
  assert.ok(!r.ok && r.error.code === "unknown");
  const e = await dead.exec("true", undefined, ctx);
  assert.ok(!e.ok && e.error.code === "unknown");
  await dead.cleanup(ctx); // 不抛
  await dead.close(); // 不抛
});

test("loadSkills 能从沙箱目录加载技能（filePath 是沙箱里的真实路径）", async () => {
  const env = await openSandboxEnv({ baseUrl: base, token: "secret", key: "ws1/sessE" });
  await env.writeFile("skills/hello/SKILL.md", "---\nname: hello\ndescription: 打招呼\n---\n\n说你好。\n", ctx);
  await env.writeFile("skills/hello/scripts/run.sh", "echo hi\n", ctx);
  const joined = await env.joinPath([env.cwd, "skills"], ctx);
  assert.ok(joined.ok);
  const { skills, diagnostics } = await loadSkills(env, joined.value, ctx);
  assert.deepEqual(diagnostics, []);
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, "hello");
  assert.equal(skills[0].description, "打招呼");
  assert.ok(skills[0].filePath.endsWith("skills/hello/SKILL.md"));
  assert.match(skills[0].content, /说你好/);
  await env.close();
});

test("终审 I2：执行服务返回体超过上限时返回 FileError（不抛、不吃光内存）", async () => {
  const env = await openSandboxEnv({ baseUrl: base, token: "secret", key: "ws1/sessBig" });
  const made = await env.exec("head -c 5000000 /dev/zero | tr '\\0' a > big.txt", { capture: { limits: { maxBytes: 1000, maxLines: 10 } } }, ctx);
  assert.ok(made.ok && made.value.exitCode === 0, JSON.stringify(made));
  const r = await env.readTextFile("big.txt", ctx);
  assert.ok(!r.ok, "5MB 的响应应被拒绝");
  assert.equal(r.error.code, "unknown");
  assert.match(r.error.message, /大小|过大|超过/);
  await env.close();
});

test("exposePort：执行服务实现了 /env/expose 时返回预览地址；没实现（404）时返回 undefined", async () => {
  const env = await openSandboxEnv({ baseUrl: base, token: "secret", key: "ws1/sessExpose" });
  assert.equal(await env.exposePort(8000, ctx), "http://127.0.0.1:8000/");
  await env.close();
  const http = await import("node:http");
  const bare = http.createServer((req, res) => {
    if (req.url === "/env/open") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ envId: "e1", cwd: "/w" }));
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "未知路径" }));
  });
  await new Promise<void>((r) => bare.listen(0, "127.0.0.1", r));
  try {
    const env2 = await openSandboxEnv({ baseUrl: `http://127.0.0.1:${(bare.address() as any).port}/`, key: "k/x" });
    assert.equal(await env2.exposePort(8000, ctx), undefined);
  } finally {
    await new Promise<void>((r) => bare.close(() => r()));
  }
});

// ---------- pi 1.1 新方法上 Kumi 自己的约定 ----------
const { deliverOutput } = await import("../server/engine/sandbox-env");

test("新方法同样走路径越界校验：openBinaryReader / openDirReader / truncateFile / flushFile / watch 越出沙箱根目录 → permission_denied", async () => {
  const env = await openSandboxEnv({ baseUrl: base, token: "secret", key: "ws1/sessEscape" });
  const out = "../../../etc/hosts";
  const codes = [
    await env.openBinaryReader(out, undefined, ctx),
    await env.openDirReader("../..", ctx),
    await env.truncateFile(out, 0, ctx),
    await env.flushFile(out, ctx),
    await env.watch([{ path: "../..", recursive: true }], () => {}, ctx),
  ].map((r) => (r.ok ? "ok" : r.error.code));
  assert.deepEqual(codes, ["permission_denied", "permission_denied", "permission_denied", "permission_denied", "permission_denied"]);
  assert.equal((await env.truncateFile("a.txt", -1, ctx)).ok, false);
  await env.close();
});

test("truncateFile / flushFile：截短与补零到指定长度；文件不存在 → not_found", async () => {
  const env = await openSandboxEnv({ baseUrl: base, token: "secret", key: "ws1/sessTrunc" });
  await env.writeFile("t.txt", "hello world", ctx);
  assert.ok((await env.truncateFile("t.txt", 5, ctx)).ok);
  const r = await env.readTextFile("t.txt", ctx);
  assert.ok(r.ok && r.value === "hello");
  assert.ok((await env.truncateFile("t.txt", 8, ctx)).ok);
  const b = await env.readBinaryFile("t.txt", ctx);
  assert.ok(b.ok && b.value.length === 8 && b.value[7] === 0);
  assert.ok((await env.flushFile("t.txt", ctx)).ok);
  const missing = await env.truncateFile("nope.txt", 0, ctx);
  assert.ok(!missing.ok && missing.error.code === "not_found");
  const missingFlush = await env.flushFile("nope.txt", ctx);
  assert.ok(!missingFlush.ok && missingFlush.error.code === "not_found");
  await env.close();
});

test("1.1 exec：超时仍按 Kumi 的夹取（最少 1 秒），spill 超过阈值时完整输出落在沙箱里的临时文件；cleanup 中止还在跑的命令", async () => {
  const env = await openSandboxEnv({ baseUrl: base, token: "secret", key: "ws1/sessExec11" });
  const started = Date.now();
  const t = await env.exec(["sh", "-c", "sleep 5"], { timeout: 0.01 }, ctx);
  assert.ok(!t.ok && t.error.code === "timeout");
  assert.ok(Date.now() - started >= 900, "timeout 被夹到至少 1 秒");

  let out = "";
  const s = await env.exec("seq 1 3000", { spill: { afterBytes: 1000, afterLines: 100 }, onOutput: (x) => void (out += x) }, ctx);
  assert.ok(s.ok && s.value.exitCode === 0);
  assert.ok(s.value.spillPath, "超过阈值应给出 spillPath");
  const full = await env.readTextFile(s.value.spillPath!, ctx);
  assert.ok(full.ok);
  assert.equal(full.value.split("\n").length - 1, 3000);
  assert.equal(out, full.value);
  const small = await env.exec("echo hi", { spill: { afterBytes: 1000, afterLines: 100 } }, ctx);
  assert.ok(small.ok && small.value.spillPath === undefined);

  const running = env.exec(["sh", "-c", "sleep 5"], undefined, ctx);
  setTimeout(() => void env.cleanup(ctx), 100);
  const r = await running;
  assert.ok(!r.ok && r.error.code === "aborted");
  await env.close();
});

test("1.1 exec 输出上限：执行服务截掉的头部计入 skipped，窗口内的尾部原样保留，字节数与行数守恒", async () => {
  const env = await openSandboxEnv({ baseUrl: base, token: "secret", key: "ws1/sessWindow" });
  // 约 1.9MB 输出：超过执行服务的保留量（window.maxBytes×2 与默认 100KB 的较大者）
  const lines = 200_000;
  const window = { maxBytes: 300, maxLines: 4, minIntervalMs: 0, bytesPerSecond: 1e9 };
  let bytes = 0;
  let newlines = 0;
  let tail = "";
  const r = await env.exec(["sh", "-c", `seq 1 ${lines}`], {
    window,
    onOutput: (text, _c, info) => {
      if (info.skipped) {
        bytes += info.skipped.bytes;
        newlines += info.skipped.newlines;
        tail = "";
      }
      bytes += Buffer.byteLength(text);
      newlines += text.split("\n").length - 1;
      tail += text;
    },
  }, ctx);
  assert.ok(r.ok && r.value.exitCode === 0);
  let expectedBytes = 0;
  for (let i = 1; i <= lines; i++) expectedBytes += String(i).length + 1;
  assert.equal(bytes, expectedBytes);
  assert.equal(newlines, lines);
  assert.ok(tail.endsWith("199997\n199998\n199999\n200000\n"));
  assert.ok(Buffer.byteLength(tail) < 100 * 1024, "交付的只是窗口附近的尾部");
  await env.close();
});

test("deliverOutput：没有窗口时按流交付；窗口跨两个流时块的 stream 取最后一个流；没超出窗口不报 skipped", () => {
  const got: Array<[string, string, unknown]> = [];
  const emit = (text: string, info: { stream: string; skipped?: unknown }) => void got.push([info.stream, text, info.skipped]);
  deliverOutput([{ stream: "stdout", text: "a\n" }, { stream: "stderr", text: "b\n" }], undefined, emit);
  assert.deepEqual(got, [["stdout", "a\n", undefined], ["stderr", "b\n", undefined]]);
  got.length = 0;
  const window = { maxBytes: 1000, maxLines: 1, minIntervalMs: 0, bytesPerSecond: 1e9 };
  deliverOutput([{ stream: "stdout", text: "1\n2\n3\n" }, { stream: "stderr", text: "e\n" }], window, emit);
  assert.deepEqual(got, [["stderr", "3\ne\n", { bytes: 4, newlines: 2, endsWithNewline: true }]]);
  got.length = 0;
  deliverOutput([{ stream: "stdout", text: "x\n" }], window, emit);
  assert.deepEqual(got, [["stdout", "x\n", undefined]]);
});
