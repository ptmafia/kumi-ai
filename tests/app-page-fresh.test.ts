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

/**
 * 稳定性走查 P2-4（2026-10-15，flow2 r1）：回前台 3 次里 1 次没换新版本。r1 是发布后最快回到应用页的一次（约 10 秒；
 * r2 / r3 约 25 秒，都换上了）。应用详情拿到了 v2、iframe 也重新加载了，但线上地址此时还返回上一版——应用发布在
 * Cloudflare 上，新版本在边缘生效要一段时间（应用页 HTML：cache-control: public, max-age=0, must-revalidate，
 * cf-cache-status: HIT；带查询参数同样 HIT，加缓存破坏参数没用）。iframe 只在换版本时加载一次，于是停在旧页面。
 * 另外：取详情失败、或回前台前 5 秒内刚查过（当时还是旧版本）时，这次回前台检查会被节流吞掉。
 */
test("取详情失败不占用节流：紧接着的回前台检查照样取", async () => {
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
    minIntervalMs: 5000,
  });
  win.dispatchEvent(new Event("focus"));
  await tick();
  clock += 1000;
  win.dispatchEvent(new Event("focus"));
  await tick();
  assert.equal(n, 2, "失败的那次不算查过");
  assert.deepEqual(newer, [2]);
});

test("正在取时再触发不重复取（focus 与 visibilitychange 一起到）", async () => {
  const { win, doc } = env();
  let n = 0;
  let resolve!: (v: { version: number }) => void;
  watchNewerVersion({
    fetch: () => {
      n++;
      return new Promise<{ version: number }>((r) => (resolve = r));
    },
    current: () => 1,
    onNewer: () => {},
    win,
    doc,
    minIntervalMs: 0,
  });
  doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("focus"));
  await tick();
  assert.equal(n, 1);
  resolve({ version: 1 });
});

test("默认只合并几乎同时到的触发：查过旧版本 2 秒后发布、再回前台，照样取到新版本", async () => {
  const { win, doc } = env();
  let clock = 0;
  let served = 1;
  let n = 0;
  const newer: number[] = [];
  watchNewerVersion({
    fetch: async () => (n++, { version: served }),
    current: () => 1,
    onNewer: (d) => newer.push(d.version),
    win,
    doc,
    now: () => clock,
  });
  win.dispatchEvent(new Event("focus"));
  await tick();
  served = 2;
  clock += 2000;
  win.dispatchEvent(new Event("focus"));
  await tick();
  assert.equal(n, 2);
  assert.deepEqual(newer, [2]);
});

test("刚发布的版本等线上生效再换：发布不到 settleMs 时先 onPending，到「发布时间 + settleMs」再换；发布得早的直接换", async () => {
  const { win, doc } = env();
  let clock = 100_000;
  let version = 1;
  let served: { version: number; publishedAt?: number } = { version: 2, publishedAt: clock - 10_000 };
  const timers: { at: number; fn: () => void }[] = [];
  const pending: [number, number][] = [];
  const newer: number[] = [];
  const stop = watchNewerVersion({
    fetch: async () => served,
    current: () => version,
    onNewer: (d) => {
      newer.push(d.version);
      version = d.version;
    },
    onPending: (d, waitMs) => pending.push([d.version, waitMs]),
    win,
    doc,
    now: () => clock,
    minIntervalMs: 0,
    settleMs: 30_000,
    setTimer: (fn, ms) => (timers.push({ at: clock + ms, fn }), timers.length),
    clearTimer: (id) => (timers[(id as number) - 1].fn = () => {}),
  });
  win.dispatchEvent(new Event("focus"));
  await tick();
  assert.deepEqual(pending, [[2, 20_000]], "发布 10 秒：再等 20 秒");
  assert.deepEqual(newer, [], "还没生效，不换（换了也只会再加载到旧页面）");
  // 等待期间再回前台：不重复排
  win.dispatchEvent(new Event("focus"));
  await tick();
  assert.equal(timers.length, 1);
  clock += 20_000;
  timers[0].fn();
  assert.deepEqual(newer, [2]);

  // 发布已经超过 settleMs：直接换
  served = { version: 3, publishedAt: clock - 60_000 };
  win.dispatchEvent(new Event("focus"));
  await tick();
  assert.deepEqual(newer, [2, 3]);

  // 没有发布时间（例如商店应用）：直接换
  served = { version: 4 };
  win.dispatchEvent(new Event("focus"));
  await tick();
  assert.deepEqual(newer, [2, 3, 4]);

  // 等待中又发布了更新的：换成等更新的那版；停掉后不再通知
  served = { version: 5, publishedAt: clock - 1000 };
  win.dispatchEvent(new Event("focus"));
  await tick();
  served = { version: 6, publishedAt: clock };
  win.dispatchEvent(new Event("focus"));
  await tick();
  assert.deepEqual(pending.slice(1), [[5, 29_000], [6, 30_000]]);
  stop();
  for (const t of timers) t.fn();
  assert.deepEqual(newer, [2, 3, 4], "停掉之后不再换");
});

test("等线上生效期间别处已经换到这一版：到点不再换，通知界面收起提示", async () => {
  const { win, doc } = env();
  let version = 1;
  const timers: (() => void)[] = [];
  const skipped: number[] = [];
  const newer: number[] = [];
  watchNewerVersion({
    fetch: async () => ({ version: 2, publishedAt: 1000 }),
    current: () => version,
    onNewer: (d) => newer.push(d.version),
    onSkip: (d) => skipped.push(d.version),
    win,
    doc,
    now: () => 2000,
    minIntervalMs: 0,
    settleMs: 30_000,
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => {},
  });
  win.dispatchEvent(new Event("focus"));
  await tick();
  version = 2;
  timers[0]();
  assert.deepEqual(newer, []);
  assert.deepEqual(skipped, [2]);
});
