/**
 * 应用页跟上新版本（3008 2026-10-14 21:01，Ontology Atlas 会话）：v6 在 21:01:22 发布，用户 21:01:45 就说「不显式了」。
 * 核对：线上地址返回的就是 v6 的构建产物（与存储里的快照逐字节相同），用无头浏览器以跨源 iframe 打开（1280 / 1440 / 1600 / 1920 宽、减少动态）
 * 都画出了 44 个节点；而应用页（AppPage）只在打开时取一次应用详情，已经开着的应用页看不到新版本，仍是上一版（v5 sigma，用户反馈过空白）。
 * 修法：应用页回到前台（窗口获得焦点 / 页面重新可见）时重新取一次详情，版本变了就换上新版本并提示。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { watchNewerVersion } from "../src/features/apps/appFreshness.ts";

function env() {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as string });
  return { win, doc };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("回到前台时重新取详情：版本变新才通知，同版本不打扰；隐藏时不取；短时间内多次触发只取一次", async () => {
  const { win, doc } = env();
  let version = 5;
  let served = 5;
  let fetches = 0;
  let clock = 0;
  const newer: number[] = [];
  const stop = watchNewerVersion({
    fetch: async () => {
      fetches++;
      return { version: served };
    },
    current: () => version,
    onNewer: (d) => {
      newer.push(d.version);
      version = d.version;
    },
    win,
    doc,
    now: () => clock,
    minIntervalMs: 5000,
  });
  win.dispatchEvent(new Event("focus"));
  await tick();
  assert.equal(fetches, 1);
  assert.deepEqual(newer, [], "同一版本不通知");

  served = 6;
  clock += 1000;
  win.dispatchEvent(new Event("focus"));
  await tick();
  assert.equal(fetches, 1, "5 秒内不重复取");

  clock += 5000;
  doc.visibilityState = "hidden";
  doc.dispatchEvent(new Event("visibilitychange"));
  await tick();
  assert.equal(fetches, 1, "页面隐藏时不取");

  doc.visibilityState = "visible";
  doc.dispatchEvent(new Event("visibilitychange"));
  await tick();
  assert.equal(fetches, 2);
  assert.deepEqual(newer, [6], "发布了 v6：通知换上新版本");

  stop();
  clock += 10_000;
  served = 7;
  win.dispatchEvent(new Event("focus"));
  await tick();
  assert.equal(fetches, 2, "停掉之后不再取");
});

test("取详情失败不影响后面的触发", async () => {
  const { win, doc } = env();
  let clock = 0;
  let n = 0;
  const newer: number[] = [];
  watchNewerVersion({
    fetch: async () => {
      if (++n === 1) throw new Error("network");
      return { version: 2 };
    },
    current: () => 1,
    onNewer: (d) => newer.push(d.version),
    win,
    doc,
    now: () => clock,
    minIntervalMs: 0,
  });
  win.dispatchEvent(new Event("focus"));
  await tick();
  clock += 1;
  win.dispatchEvent(new Event("focus"));
  await tick();
  assert.deepEqual(newer, [2]);
});
