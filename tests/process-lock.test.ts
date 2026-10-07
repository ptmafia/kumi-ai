/** 数据目录进程锁：容器里非正常退出后重启（PID 常常还是 1、甚至与上一代相同）不能卡死在「已有服务在用」。 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir, hostname } from "node:os";
import { join } from "node:path";
import { acquireProcessLock } from "../server/process-lock.ts";

const fresh = () => join(mkdtempSync(join(tmpdir(), "lock-")), ".server-lock");

test("没有锁时取得锁，写入 pid / 主机 / 启动时间；release 删除", () => {
  const f = fresh();
  const lock = acquireProcessLock(f);
  const v = JSON.parse(readFileSync(f, "utf8"));
  assert.equal(v.pid, process.pid);
  assert.equal(v.host, hostname());
  lock.release();
  assert.equal(existsSync(f), false);
});

test("锁里的 pid 就是自己（容器重启后 PID 相同，如 PID 1）：视为陈旧，正常启动", () => {
  const f = fresh();
  writeFileSync(f, JSON.stringify({ pid: process.pid, host: hostname(), boot: 0 }));
  assert.doesNotThrow(() => acquireProcessLock(f).release());
  writeFileSync(f, String(process.pid));
  assert.doesNotThrow(() => acquireProcessLock(f).release(), "旧格式（纯 pid）同样处理");
});

test("别的主机写的锁（容器换了一个 pod / 主机）：pid 在本机碰巧存活也视为陈旧", () => {
  const f = fresh();
  writeFileSync(f, JSON.stringify({ pid: process.ppid, host: "another-host", boot: 0 }));
  assert.doesNotThrow(() => acquireProcessLock(f).release());
});

test("本机上一次开机写下的锁（机器重启过）：视为陈旧", () => {
  const f = fresh();
  writeFileSync(f, JSON.stringify({ pid: process.ppid, host: hostname(), boot: 1 }));
  assert.doesNotThrow(() => acquireProcessLock(f).release());
});

test("同一台机器、同一次开机、进程真的还活着：拒绝启动", () => {
  const f = fresh();
  const first = acquireProcessLock(f);
  const v = JSON.parse(readFileSync(f, "utf8"));
  writeFileSync(f, JSON.stringify({ ...v, pid: process.ppid }));
  assert.throws(() => acquireProcessLock(f), /已有服务正在使用此数据目录/);
  first.release();
});

test("锁里的进程已经不在了：视为陈旧", () => {
  const f = fresh();
  writeFileSync(f, JSON.stringify({ pid: 2 ** 22 - 7, host: hostname(), boot: 0 }));
  assert.doesNotThrow(() => acquireProcessLock(f).release());
});
