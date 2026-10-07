/**
 * F9 插话 / 停止 / 取消排队的在途保护：同一个操作还没返回时再点一次，不重复发请求。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createInflightGuard } from "../src/lib/inflight.ts";

test("createInflightGuard：同一个 key 在途时再调用直接返回 skipped，不执行；结束（成功或失败）后可以再调用", async () => {
  const g = createInflightGuard();
  let calls = 0;
  let release!: () => void;
  const slow = () => {
    calls++;
    return new Promise<string>((r) => (release = () => r("ok")));
  };
  const a = g.run("stop", slow);
  const b = g.run("stop", slow);
  assert.equal(calls, 1);
  assert.equal(g.busy("stop"), true);
  assert.deepEqual(await b, { skipped: true });
  release();
  assert.deepEqual(await a, { skipped: false, value: "ok" });
  assert.equal(g.busy("stop"), false);

  await assert.rejects(g.run("stop", async () => Promise.reject(new Error("坏了"))));
  assert.equal(g.busy("stop"), false, "失败后也释放");
});

test("createInflightGuard：不同 key 互不影响（取消不同的排队项可以并行）", async () => {
  const g = createInflightGuard();
  let calls = 0;
  const never = () => {
    calls++;
    return new Promise<void>(() => {});
  };
  void g.run("cancel:a", never);
  void g.run("cancel:b", never);
  assert.equal(calls, 2);
});
