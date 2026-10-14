/**
 * 旧协议执行服务（线上 Worker 还没重新部署）下的自动降级（server/engine/sandbox-env.ts）。
 * 后端是本地执行器的 legacyProtocol 模式：不认识 argv 与 fs 的 truncate / flush / scan（HTTP 400），exec 忽略 spill、
 * 不回报 omitted / spillPath——与 R11 之前的 sandbox/cloudflare-executor 相同。上游一致性套件的旧协议版本见
 * tests/engine-sandbox-env-conformance.test.ts。这里测：
 *   - truncate / flush 用 shell 降级（含错误码），探测结果按沙箱缓存（第二次不再发新 op），降级只记一次 warn、不报错；
 *   - spill 退回到只截断（不报错、没有 spillPath），大输出按窗口精确统计省略量；新协议服务照常用 spill；
 *   - 用户常用路径整条跑通：真实运行里模型调 write → bash 运行代码 → edit → read → 大输出的 bash；preview_app 给出预览。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT as cc } from "@earendil-works/chord/context";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("sandbox-env-legacy");
await import("../server/assets/hooks");
const { createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
const { openSandboxEnv, captureExec, resetSandboxCapabilityCache } = await import("../server/engine/sandbox-env");

const rootDir = mkdtempSync(join(tmpdir(), "kumi-sbx-legacy-"));
const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  after(() => new Promise<void>((r) => s.close(() => r())));
  return `http://127.0.0.1:${(s.address() as { port: number }).port}/`;
};
const legacy = createLocalExecutor({ rootDir, authToken: "tok", legacyProtocol: true });
/** 收到的请求路径（含 fs 的 op）：看降级后还发不发新 op */
const seen: string[] = [];
legacy.prependListener("request", (req) => seen.push(String(req.url)));
const legacyBase = await listen(legacy);
const modernBase = await listen(createLocalExecutor({ rootDir, authToken: "tok" }));

process.env.CF_SANDBOX_URL = legacyBase;
process.env.CF_SANDBOX_TOKEN = "tok";
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

/** 抓 warn 日志（log.warn 写 stderr） */
async function captureStderr<T>(fn: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const orig = process.stderr.write.bind(process.stderr);
  (process.stderr as any).write = (chunk: any, ...rest: any[]) => {
    lines.push(String(chunk));
    return orig(chunk, ...rest);
  };
  try {
    return { value: await fn(), lines };
  } finally {
    (process.stderr as any).write = orig;
  }
}
const open = (base: string) => openSandboxEnv({ baseUrl: base, token: "tok", key: `ws/legacy-${randomUUID()}` });

test("truncate / flush：旧协议下用 shell 实现（截短、补零延长、不存在 / 是目录的错误码），按沙箱缓存探测结果，只记一次降级日志", async () => {
  resetSandboxCapabilityCache();
  const env = await open(legacyBase);
  const { lines } = await captureStderr(async () => {
    assert.ok((await env.writeFile("a.txt", "hello world", cc)).ok);
    const t1 = await env.truncateFile("a.txt", 5, cc);
    assert.ok(t1.ok, JSON.stringify(t1));
    const text = await env.readTextFile("a.txt", cc);
    assert.equal(text.ok && text.value, "hello");
    assert.ok((await env.truncateFile("a.txt", 8, cc)).ok);
    const bytes = await env.readBinaryFile("a.txt", cc);
    assert.ok(bytes.ok);
    assert.deepEqual([...bytes.value], [...Buffer.from("hello"), 0, 0, 0]);
    const missing = await env.truncateFile("nope.txt", 0, cc);
    assert.equal(!missing.ok && missing.error.code, "not_found");
    assert.ok((await env.createDir("d", undefined, cc)).ok);
    const dir = await env.truncateFile("d", 0, cc);
    assert.equal(!dir.ok && dir.error.code, "is_directory");
    assert.equal(!(await env.truncateFile("a.txt", -1, cc)).ok, true);
    assert.ok((await env.flushFile("a.txt", cc)).ok);
    const fm = await env.flushFile("nope.txt", cc);
    assert.equal(!fm.ok && fm.error.code, "not_found");
  });
  const warns = lines.filter((l) => /旧协议/.test(l));
  assert.equal(warns.filter((l) => /capability=truncate/.test(l)).length, 1, warns.join(""));
  assert.equal(warns.filter((l) => /capability=flush/.test(l)).length, 1, warns.join(""));
  assert.ok(!lines.some((l) => /ERROR/.test(l)), "降级不报错");
  await env.close();
});

test("探测结果按沙箱缓存：同一个沙箱第二次 truncate 不再发新 op、另一个沙箱单独探测；scan 降级后 watch 仍报告变化；新协议服务不降级", async () => {
  resetSandboxCapabilityCache();
  // 按请求数判断：第一次 truncate = fs(truncate → 400) + fs(absolute) + exec；之后 = fs(absolute) + exec
  const env = await open(legacyBase);
  assert.ok((await env.writeFile("b.txt", "0123456789", cc)).ok);
  const count = async (fn: () => Promise<unknown>) => {
    const from = seen.length;
    await fn();
    const s = seen.slice(from);
    return { fs: s.filter((u) => u === "/env/fs").length, exec: s.filter((u) => u === "/env/exec").length };
  };
  assert.deepEqual(await count(() => env.truncateFile("b.txt", 4, cc)), { fs: 2, exec: 1 });
  assert.deepEqual(await count(() => env.truncateFile("b.txt", 2, cc)), { fs: 1, exec: 1 });
  const again = await open(legacyBase);
  assert.ok((await again.writeFile("c.txt", "xyz", cc)).ok);
  assert.deepEqual(await count(() => again.truncateFile("c.txt", 1, cc)), { fs: 2, exec: 1 }, "另一个沙箱单独探测");
  // watch（scan）降级：find 轮询仍能报告变化
  const changes: unknown[] = [];
  const w = await env.watch([{ path: ".", recursive: true }], (c) => changes.push(c), cc);
  assert.ok(w.ok, w.ok ? "" : w.error.message);
  assert.ok((await env.writeFile("sub/new.md", "x", cc)).ok);
  const deadline = Date.now() + 5000;
  while (!changes.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  await w.value.close(cc);
  assert.ok(changes.length > 0, "旧协议下 watch 仍能报告变化");
  // 新协议：truncate 直接成功、没有降级
  const modern = await open(modernBase);
  assert.ok((await modern.writeFile("m.txt", "abcdef", cc)).ok);
  const { lines } = await captureStderr(() => modern.truncateFile("m.txt", 3, cc));
  assert.ok(!lines.some((l) => /旧协议/.test(l)));
  assert.equal((await modern.readTextFile("m.txt", cc)).ok, true);
  await Promise.all([env.close(), again.close(), modern.close()]);
});

test("spill：旧协议退回到只截断（不报错、没有 spillPath），省略量按窗口精确统计；argv 降级后参数原样传入；新协议照常落盘完整输出", async () => {
  resetSandboxCapabilityCache();
  const window = { maxBytes: 2000, maxLines: 50, minIntervalMs: 0, bytesPerSecond: 1_000_000_000 };
  const big = "i=0; while [ $i -lt 3000 ]; do echo line-$i; i=$((i+1)); done";
  const run = async (base: string) => {
    const env = await open(base);
    let bytes = 0;
    let newlines = 0;
    let tail = "";
    const r = await env.exec(big, {
      window,
      spill: { afterBytes: 1000, afterLines: 100 },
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
    }, cc);
    await env.close();
    return { r, bytes, newlines, tail };
  };
  const full = Array.from({ length: 3000 }, (_, i) => `line-${i}\n`).join("");
  const old = await run(legacyBase);
  assert.ok(old.r.ok, JSON.stringify(old.r));
  assert.equal(old.r.value.exitCode, 0);
  assert.equal(old.r.value.spillPath, undefined, "旧协议没有 spill");
  assert.equal(old.bytes, full.length, "省略量 + 交付量 = 完整输出");
  assert.equal(old.newlines, 3000);
  assert.ok(old.tail.endsWith("line-2999\n"));
  const neu = await run(modernBase);
  assert.ok(neu.r.ok && neu.r.value.spillPath, "新协议落盘完整输出");
  assert.equal(neu.bytes, full.length);

  // argv：旧服务 400「command 缺失」→ 转成加引号的命令字符串，参数原样、不经 shell 解析
  const env = await open(legacyBase);
  const hostile = "it's $(touch pwned) `touch pwned` *; touch pwned";
  let out = "";
  const r = await env.exec(["printf", "%s|%s", hostile, "a b"], { onOutput: (t) => (out += t) }, cc);
  assert.ok(r.ok && r.value.exitCode === 0, JSON.stringify(r));
  assert.equal(out, `${hostile}|a b`);
  const pwned = await env.exists("pwned", cc);
  assert.ok(pwned.ok && pwned.value === false, "参数没有经 shell 解析");
  const missing = await env.exec(["kumi-no-such-program"], undefined, cc);
  assert.equal(!missing.ok && missing.error.code, "spawn_error");
  // Kumi 自己的命令（项目预览、技能脚本）用的 captureExec 也照常
  const cap = await captureExec(env, big, { maxBytes: 200, maxLines: 5 }, cc);
  assert.ok(cap.ok && cap.value.truncated && cap.value.output.endsWith("line-2999\n"), JSON.stringify(cap));
  await env.close();
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createNetServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });

test("用户常用路径（旧协议执行服务）：一次真实运行里 write → bash 运行代码 → edit → read → 大输出 bash 全部成功；preview_app 给出可打开的预览", async () => {
  resetSandboxCapabilityCache();
  const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-legacy", contextWindow: 32000, maxRetries: 0 }, secret: "k" });
  assert.equal(p.status, 201, p.text);
  const port = await freePort();
  const steps = [
    { name: "write", args: { path: "proj/hello.py", content: "print('hello from ' + 'python')\n" } },
    { name: "bash", args: { command: "cd proj && python3 hello.py" } },
    { name: "edit", args: { path: "proj/hello.py", edits: [{ oldText: "hello from", newText: "edited by kumi," }] } },
    { name: "read", args: { path: "proj/hello.py" } },
    { name: "bash", args: { command: "cd proj && python3 hello.py && i=0; while [ $i -lt 5000 ]; do echo row-$i; i=$((i+1)); done" } },
    { name: "write", args: { path: "site/index.html", content: "<h1>旧协议预览</h1>" } },
    { name: "bash", args: { command: `cd site && (nohup python3 -m http.server ${port} --bind 127.0.0.1 > ../pv.log 2>&1 < /dev/null & echo $! > ../pv.pid)` } },
    { name: "preview_app", args: { port, title: "站点", wait_seconds: 15 } },
  ];
  const results: string[] = [];
  let tools: string[] = [];
  model.setScript("kumi-legacy", (i) => {
    if (!/跑一遍/.test(i.lastUser)) return { text: "标题" };
    tools = i.tools;
    const n = i.toolResults.length;
    results.splice(0, results.length, ...i.toolResults.map((r) => r.content));
    if (n < steps.length) return { calls: [{ id: `c${n}`, ...steps[n] }] };
    return { text: "完成" };
  });
  // Kumi 会话的确认方式不能比「权限与执行」更宽松（安全复审 A）：先由所有者放开到这一档
  assert.equal((await app.request("/settings/assistant", "PUT", { permissions: { approval: "sandbox" } })).status, 200);
  const s = await app.request("/sessions", "POST", { approvalMode: "sandbox" });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "跑一遍" });
  assert.equal(r.status, 201, r.text);
  const { repo } = await import("../server/db/data-source.ts");
  const { Runs } = await import("../server/db/entities.ts");
  let row: any;
  for (let n = 0; n < 1500; n++) {
    row = await repo(Runs).findOneBy({ id: r.body.runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) break;
    await new Promise((res) => setTimeout(res, 40));
  }
  try {
    assert.equal(row?.status, "completed", JSON.stringify(row));
    for (const t of ["bash", "read", "write", "edit", "preview_app"]) assert.ok(tools.includes(t), `缺少 ${t}`);
    assert.equal(results.length, steps.length, JSON.stringify(results));
    assert.match(results[1], /hello from python/);
    assert.match(results[3], /edited by kumi, /);
    assert.match(results[4], /row-4999\n?$/);
    assert.doesNotMatch(results[4], /row-2999\n/, "大输出只保留尾部（2000 行）");
    assert.doesNotMatch(results.join("\n"), /HTTP 400|未知的 fs 操作|command 缺失/);
    const preview = JSON.parse(results[7].replace(/^\[step:[^\]]*\]\n/, ""));
    assert.equal(preview.url, `http://127.0.0.1:${port}/`);
    assert.match(await (await fetch(preview.url)).text(), /旧协议预览/);
  } finally {
    // 停掉自己起的静态服务（不用 pkill）
    const pidFile = findPidFile(rootDir);
    if (pidFile) {
      try {
        process.kill(Number(readFileSync(pidFile, "utf8").trim()));
      } catch {
        /* 已退出 */
      }
    }
  }
});

function findPidFile(dir: string): string | undefined {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === "pv.pid") return p;
    if (statSync(p).isDirectory()) {
      const found = findPidFile(p);
      if (found) return found;
    }
  }
  return undefined;
}
