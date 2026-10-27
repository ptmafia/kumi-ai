/**
 * 测试替身（tests/helpers/fake-sandbox.ts）的命令跑在宿主机上。engine-preview 的用例用 `pkill -f "blocker.py"` 停掉自己起的服务，
 * 替身的守卫把它放行给宿主机的 pkill——按整条命令行匹配所有进程。以前守卫函数直接拼在每条命令前面（bash -c "pkill() {…blocker.py…}\n<命令>"），
 * 于是全量并发时，别的测试文件里正好还在 bash 阶段的替身命令（命令行里带着守卫原文）也会被这次 pkill 杀掉：
 * exitCode 1（被信号杀掉，code 为 null）、输出为空——tests/engine-skill-creator.test.ts 的沙箱脚本偶尔失败就是这样。
 * 守卫改由 BASH_ENV 读入，命令行里只有命令本身。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { startFakeSandbox } from "./helpers/fake-sandbox.ts";

test("替身里正在跑的命令，命令行里不带守卫原文：别的测试 pkill -f \"blocker.py\" 牵连不到它", async () => {
  const sbx = await startFakeSandbox({ setEnv: false });
  try {
    const call = async (path: string, body: unknown) => {
      const r = await fetch(new URL(path, sbx.url), { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${sbx.token}` }, body: JSON.stringify(body) });
      return (await r.json()) as any;
    };
    const { envId } = await call("/env/open", { key: "guard-test" });
    // 复合命令：bash 一直在（不会 exec 成别的程序），整段都暴露在宿主机的 pkill 面前
    const mark = `guard-${Math.random().toString(36).slice(2)}`;
    const running = call("/env/exec", { envId, command: `sleep 0.8; echo ${mark}` });
    await new Promise((r) => setTimeout(r, 300));
    // 不真的去 pkill（会误伤同一台机器上别的测试）：看宿主机上这条命令的命令行，pkill -f 就是按它匹配的
    const ps = await new Promise<string>((r) => execFile("ps", ["-axww", "-o", "pid=,command="], { maxBuffer: 32 * 1024 * 1024 }, (_e, out) => r(String(out))));
    const lines = ps.split("\n").filter((l) => l.includes(mark) && !l.includes(" ps "));
    assert.ok(lines.length >= 1, "找到了这条命令");
    for (const l of lines) {
      assert.doesNotMatch(l, /blocker\.py/, l);
      assert.doesNotMatch(l, /http\.server/, l);
    }
    const out = await running;
    assert.equal(out.value?.exitCode, 0, JSON.stringify(out));
    assert.match(out.value?.stdout ?? "", new RegExp(mark));
    // 守卫照常：替身命令里的 pkill 对别的模式仍是空操作
    const g = await call("/env/exec", { envId, command: "type -t pkill" });
    assert.equal((g.value?.stdout ?? "").trim(), "function", "pkill 是守卫函数，不是宿主机的 pkill");
    // 复核 M10：守卫文件只在开沙箱时写一次，执行命令时不再改写（不会有 bash 读到写了一半的空文件）
    const { statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const f = join([...sbx.roots.values()][0], ".fake-sandbox-guard.sh");
    const m0 = statSync(f).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    await call("/env/exec", { envId, command: "true" });
    assert.equal(statSync(f).mtimeMs, m0);
  } finally {
    await sbx.stop();
  }
});
