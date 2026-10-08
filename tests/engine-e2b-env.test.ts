/**
 * 内置 E2B 模式：E2bExecutionEnv 用 e2b SDK 的 Sandbox 直接实现 pi-agent-core 的 ExecutionEnv；
 * E2bSandboxPool 按 key 复用沙箱、空闲回收。后端用 tests/helpers/fake-e2b.ts（临时目录 + bash）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "kumi-e2b-data-"));
const { E2bExecutionEnv, E2bSandboxPool } = await import("../server/engine/e2b-env");
const { fakeE2bBackend } = await import("./helpers/fake-e2b");
const { BACKGROUND_CONTEXT, FileError, ExecutionError, loadSkills, applyShellOutputUpdate } = await import("@earendil-works/pi-agent-core");
type ShellOutputView = import("@earendil-works/pi-agent-core").ShellOutputView;
const ctx = BACKGROUND_CONTEXT;

test("E2bExecutionEnv：cwd 是 /home/user；文件操作逐个走一遍并返回 Result", async () => {
  const backend = fakeE2bBackend();
  const pool = new E2bSandboxPool(backend, { template: "base", idleMs: 60_000 });
  const env = await pool.acquire("ws1/sessA");
  assert.equal(env.cwd, "/home/user");
  assert.equal((await env.writeFile("a/one.txt", "第一行\n第二行\n", ctx)).ok, true);
  const text = await env.readTextFile("a/one.txt", ctx);
  assert.ok(text.ok && text.value === "第一行\n第二行\n");
  const lines = await env.readTextLines("a/one.txt", { maxLines: 1 }, ctx);
  assert.ok(lines.ok);
  assert.deepEqual(lines.value, ["第一行"]);
  const bin = await env.readBinaryFile("a/one.txt", ctx);
  assert.ok(bin.ok && Buffer.from(bin.value).toString("utf8") === "第一行\n第二行\n");
  assert.equal((await env.appendFile("a/one.txt", "第三行\n", ctx)).ok, true);
  const after = await env.readTextFile("/home/user/a/one.txt", ctx);
  assert.ok(after.ok && after.value.endsWith("第三行\n"));
  assert.equal((await env.writeFile("a/bytes.bin", new Uint8Array([0, 1, 255]), ctx)).ok, true);
  const bytes = await env.readBinaryFile("a/bytes.bin", ctx);
  assert.ok(bytes.ok && [...bytes.value].join() === "0,1,255");
  assert.equal((await env.renameFile("a/one.txt", "a/two.txt", ctx)).ok, true);
  const e1 = await env.exists("a/one.txt", ctx);
  const e2 = await env.exists("a/two.txt", ctx);
  assert.ok(e1.ok && e1.value === false && e2.ok && e2.value === true);
  const info = await env.fileInfo("a/two.txt", ctx);
  assert.ok(info.ok && info.value.kind === "file" && info.value.name === "two.txt" && info.value.size > 0);
  assert.equal(info.value.path, "/home/user/a/two.txt");
  const list = await env.listDir("a", ctx);
  assert.ok(list.ok);
  assert.deepEqual(list.value.map((f) => f.name).sort(), ["bytes.bin", "two.txt"]);
  assert.equal((await env.createDir("b/c", undefined, ctx)).ok, true);
  const dinfo = await env.fileInfo("b/c", ctx);
  assert.ok(dinfo.ok && dinfo.value.kind === "directory");
  assert.equal((await env.remove("b", { recursive: true }, ctx)).ok, true);
  const gone = await env.exists("b", ctx);
  assert.ok(gone.ok && gone.value === false);
  const tmp = await env.createTempDir("pre-", ctx);
  assert.ok(tmp.ok && tmp.value.includes("pre-"));
  const tf = await env.createTempFile({ prefix: "f-", suffix: ".txt" }, ctx);
  assert.ok(tf.ok && tf.value.endsWith(".txt"));
  const abs = await env.absolutePath("a/two.txt", ctx);
  assert.ok(abs.ok && abs.value === "/home/user/a/two.txt");
  const joined = await env.joinPath(["/home/user", "a", "two.txt"], ctx);
  assert.ok(joined.ok && joined.value === "/home/user/a/two.txt");
  const canon = await env.canonicalPath("a/two.txt", ctx);
  assert.ok(canon.ok && canon.value.endsWith("a/two.txt"));
  await pool.closeAll();
});

test("错误映射：不存在 → not_found；非递归删非空目录 → 失败；exec 非零退出码照常返回；超时 → ExecutionError timeout", async () => {
  const backend = fakeE2bBackend();
  const pool = new E2bSandboxPool(backend, { template: "base", idleMs: 60_000 });
  const env = await pool.acquire("ws1/sessB");
  const missing = await env.readTextFile("nope.txt", ctx);
  assert.ok(!missing.ok && missing.error instanceof FileError && missing.error.code === "not_found");
  await env.writeFile("d/x.txt", "x", ctx);
  const rm = await env.remove("d", undefined, ctx);
  assert.ok(!rm.ok, "非递归删非空目录应失败");
  let view: ShellOutputView | undefined;
  const r = await env.exec("echo out; echo err 1>&2; exit 3", { capture: { limits: { maxBytes: 10_000, maxLines: 100 } }, onUpdate: (u) => void (view = applyShellOutputUpdate(view, u)) }, ctx);
  assert.ok(r.ok && r.value.exitCode === 3);
  assert.match(view!.text, /out/);
  assert.match(view!.text, /err/);
  let v2: ShellOutputView | undefined;
  const cwd = await env.exec('basename "$PWD"; echo $FOO', { cwd: "d", env: { FOO: "bar" }, capture: { limits: { maxBytes: 1000, maxLines: 10 } }, onUpdate: (u) => void (v2 = applyShellOutputUpdate(v2, u)) }, ctx);
  assert.ok(cwd.ok);
  assert.equal(v2!.text.trim(), "d\nbar");
  const t = await env.exec("sleep 5", { timeout: 0.3 }, ctx);
  assert.ok(!t.ok && t.error instanceof ExecutionError && t.error.code === "timeout");
  await pool.closeAll();
});

test("E2bSandboxPool：同 key 复用同一个沙箱（续期而不新建）；空闲超时后回收（kill）并在下次 acquire 新建；closeAll 全部 kill", async () => {
  const backend = fakeE2bBackend();
  const pool = new E2bSandboxPool(backend, { template: "base", idleMs: 50 });
  const a = await pool.acquire("ws1/sessC");
  const b = await pool.acquire("ws1/sessC");
  assert.equal(backend.created.length, 1, "同 key 不该新建");
  assert.equal(a.sandboxId, b.sandboxId);
  assert.ok(backend.created[0].timeoutCalls.length >= 1, "复用时应续期 setTimeout");
  await pool.release("ws1/sessC"); // 运行结束只释放句柄
  assert.equal(backend.created[0].killed, false, "release 不销毁沙箱");
  await new Promise((r) => setTimeout(r, 120));
  await pool.sweep();
  assert.equal(backend.created[0].killed, true, "空闲超时后回收");
  const c = await pool.acquire("ws1/sessC");
  assert.equal(backend.created.length, 2);
  assert.notEqual(c.sandboxId, a.sandboxId);
  await pool.closeAll();
  assert.ok(backend.created.every((s) => s.killed));
});

test("loadSkills 能从 E2B 沙箱目录加载技能（filePath 是沙箱里的真实路径）", async () => {
  const backend = fakeE2bBackend();
  const pool = new E2bSandboxPool(backend, { template: "base", idleMs: 60_000 });
  const env = await pool.acquire("ws1/sessD");
  await env.writeFile("skills/hello/SKILL.md", "---\nname: hello\ndescription: 打招呼\n---\n\n说你好。\n", ctx);
  const { skills, diagnostics } = await loadSkills(env, "/home/user/skills", ctx);
  assert.deepEqual(diagnostics, []);
  assert.equal(skills.length, 1);
  assert.equal(skills[0].filePath, "/home/user/skills/hello/SKILL.md");
  await pool.closeAll();
});

test("编码能力：没指定 timeout 的命令默认可以跑 10 分钟，并把沙箱寿命延长到命令结束之后", async () => {
  const backend = fakeE2bBackend();
  const pool = new E2bSandboxPool(backend, { template: "base", idleMs: 60_000 });
  const env = await pool.acquire("ws1/long");
  const sb = backend.created[0];
  let seen: any;
  const orig = sb.commands.run.bind(sb.commands);
  sb.commands.run = async (cmd: string, opts: any) => {
    seen = opts;
    return orig(cmd, opts);
  };
  await env.exec("true", undefined, ctx);
  assert.equal(seen.timeoutMs, 600_000);
  assert.ok(Math.max(...sb.timeoutCalls) >= 600_000 + 60_000, "沙箱寿命应覆盖命令时长：" + sb.timeoutCalls.join(","));
  await pool.closeAll();
});
