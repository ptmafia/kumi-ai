import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-shutdown-"));

const { harnessRuns, cascadeLanes, cascadeParent, drainHarnessRuns } =
  await import("../server/engine/concurrency");

beforeEach(() => {
  harnessRuns.clear();
  cascadeLanes.clear();
  cascadeParent.clear();
});

/** 造一条假 lane，只记录 requestAbort 被谁调过——真 lane 需要完整的 harness 装配，
 * 而这里要验证的只是"停机有没有给每个在途运行发中止信号"。 */
function fakeLane(seen: string[]) {
  return {
    requestAbort: async (runId: string) => {
      seen.push(runId);
    },
  } as any;
}

test("没有在途运行时立即返回，不空等宽限期", async () => {
  const t0 = Date.now();
  const r = await drainHarnessRuns(5_000);
  assert.equal(r.total, 0);
  assert.equal(r.settled, true);
  assert.ok(
    Date.now() - t0 < 1_000,
    `空表应该立即返回，实际耗时 ${Date.now() - t0}ms`,
  );
});

test("等待在途运行落定后才返回", async () => {
  let release!: () => void;
  harnessRuns.set(
    "run_a",
    new Promise<void>((res) => {
      release = res;
    }),
  );
  setTimeout(() => release(), 80);

  const t0 = Date.now();
  const r = await drainHarnessRuns(5_000);

  assert.equal(r.total, 1);
  assert.equal(r.settled, true, "运行已落定，settled 应为 true");
  assert.ok(
    Date.now() - t0 >= 70,
    `应该真的等到运行落定，实际只等了 ${Date.now() - t0}ms`,
  );
});

test("运行不落定时到宽限期就放弃，不会无限挂住停机", async () => {
  harnessRuns.set("run_stuck", new Promise<void>(() => {}));

  const t0 = Date.now();
  const r = await drainHarnessRuns(120);
  const spent = Date.now() - t0;

  assert.equal(r.total, 1);
  assert.equal(r.settled, false, "超时应该报 settled:false 而不是 true");
  assert.ok(spent >= 100, `应该等满宽限期，实际 ${spent}ms`);
  assert.ok(spent < 2_000, `不应该超过宽限期太多，实际 ${spent}ms`);
});

test("对每个在途运行都发出中止信号", async () => {
  const seen: string[] = [];
  for (const rid of ["run_1", "run_2", "run_3"]) {
    harnessRuns.set(rid, Promise.resolve());
    cascadeLanes.set(rid, fakeLane(seen));
  }

  const r = await drainHarnessRuns(1_000);

  assert.equal(r.total, 3);
  assert.deepEqual(seen.sort(), ["run_1", "run_2", "run_3"]);
});

test("中止信号级联到 call_agent 派生的子运行", async () => {
  const seen: string[] = [];
  harnessRuns.set("parent", Promise.resolve());
  cascadeLanes.set("parent", fakeLane(seen));
  // 子运行有自己的 lane，但不在 harnessRuns 里时也必须被级联摁停
  cascadeLanes.set("child", fakeLane(seen));
  cascadeParent.set("child", "parent");

  await drainHarnessRuns(1_000);

  assert.ok(seen.includes("parent"), "父运行应被中止");
  assert.ok(seen.includes("child"), "子运行应被级联中止");
});

test("排空第一阶段 finishHarnessRuns：不发中止信号，等在途运行自然跑完；中途新登记的运行（子运行 / 接力）也等", async () => {
  const { finishHarnessRuns } = await import("../server/engine/concurrency");
  const seen: string[] = [];
  let releaseA!: () => void;
  harnessRuns.set("run_a", new Promise<void>((res) => (releaseA = res)).then(() => void harnessRuns.delete("run_a")));
  cascadeLanes.set("run_a", fakeLane(seen));
  let releaseB!: () => void;
  setTimeout(() => {
    // 第一个运行还没完时又登记了一个（子运行），排空必须把它也等完
    harnessRuns.set("run_b", new Promise<void>((res) => (releaseB = res)).then(() => void harnessRuns.delete("run_b")));
    releaseA();
  }, 40);
  setTimeout(() => releaseB(), 160);
  const t0 = Date.now();
  const r = await finishHarnessRuns(5_000);
  assert.equal(r.finished, true);
  assert.ok(Date.now() - t0 >= 150, "要等到后登记的运行也落定");
  assert.deepEqual(seen, [], "第一阶段不能中止任何运行");
});

test("排空第一阶段到期仍有运行：返回 finished:false，不中止；第二阶段 drainHarnessRuns 带原因中止，运行按「服务升级」原因收尾", async () => {
  const { finishHarnessRuns, harnessCancelReasons, SERVER_RESTART_REASON } = await import("../server/engine/concurrency");
  const seen: string[] = [];
  harnessRuns.set("run_long", new Promise<void>(() => {}));
  cascadeLanes.set("run_long", fakeLane(seen));
  const r = await finishHarnessRuns(100);
  assert.equal(r.finished, false);
  assert.deepEqual(seen, []);
  await drainHarnessRuns(50, SERVER_RESTART_REASON);
  assert.deepEqual(seen, ["run_long"]);
  assert.equal(harnessCancelReasons.get("run_long"), SERVER_RESTART_REASON);
  harnessCancelReasons.clear();
});

test("运行的中止信号：取消 / 超时 / 排空中止时一并触发（MCP 连接等跟随它，不再等到超时）", async () => {
  const { runAbortControllers, requestRunCancel } = await import("../server/engine/concurrency");
  const ac = new AbortController();
  runAbortControllers.set("run_sig", ac);
  requestRunCancel("run_sig", "用户停止了运行");
  assert.equal(ac.signal.aborted, true);
  runAbortControllers.delete("run_sig");
});
