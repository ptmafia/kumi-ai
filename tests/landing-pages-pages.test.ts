// 落地页列表 / 新建 / 发布 / 数据页的纯函数（docs/superpowers/specs/2026-11-18-official-modules-design.md §8、§14，静态稿 05、07）：
//   - 托管方式的说明不写供应商名（edge = 工作空间的应用发布地址，kumi = Kumi 托管）；
//   - 数据页按天的序列：没有数据的日子补 0，提交率 = 提交 ÷ 打开；
//   - 「广告落地页匹配」只在本体里真有对上的广告对象时出现；
//   - 「照 Figma 还原」的第一条话；AI 锁定按运行的真实开始 / 结束解开。
import test from "node:test";
import assert from "node:assert/strict";
import { adMatchRow, figmaPrompt, hostingLabel, isFigmaUrl, rangeOf, statsSeries, submitRate } from "../src/features/landing-pages/model.ts";
import { aiLockNext, type AiLock } from "../src/features/landing-pages/editor/controller.ts";

test("hosting label edge vs kumi", () => {
  const edge = hostingLabel("edge");
  const kumi = hostingLabel("kumi");
  assert.notEqual(edge.title, kumi.title);
  assert.match(kumi.title, /Kumi/);
  for (const l of [edge, kumi]) {
    assert.ok(l.title && l.hint);
    assert.doesNotMatch(`${l.title} ${l.hint}`, /cloudflare|workers?\b|vercel|netlify/i, "界面不露供应商名");
  }
});

test("stats series fills missing days with zero", () => {
  const s = statsSeries([{ day: "2026-11-02", views: 5, clicks: 2, submits: 1 }, { day: "2026-11-04", views: 3, clicks: 0, submits: 0 }], "2026-11-01", "2026-11-05");
  assert.deepEqual(
    s.map((d) => d.day),
    ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"],
  );
  assert.deepEqual(s[0], { day: "2026-11-01", views: 0, clicks: 0, submits: 0, rate: null });
  assert.deepEqual(s[1], { day: "2026-11-02", views: 5, clicks: 2, submits: 1, rate: 0.2 });
  assert.equal(s[2]!.views, 0);
  // 跨月、范围外的日子不进来
  const m = statsSeries([{ day: "2026-10-30", views: 9, clicks: 0, submits: 0 }], "2026-10-31", "2026-11-01");
  assert.deepEqual(m.map((d) => [d.day, d.views]), [["2026-10-31", 0], ["2026-11-01", 0]]);
  assert.equal(submitRate(10, 0), 0);
  assert.equal(submitRate(10, 4), 0.4);
  assert.equal(submitRate(0, 3), null);
});

test("rangeOf gives inclusive last-N-days window ending today", () => {
  assert.deepEqual(rangeOf(7, new Date(2026, 10, 19)), { from: "2026-11-13", to: "2026-11-19" });
  assert.deepEqual(rangeOf(1, new Date(2026, 0, 1)), { from: "2026-01-01", to: "2026-01-01" });
});

test("ad match row hidden when no ad landing objects", () => {
  assert.equal(adMatchRow(undefined), null);
  assert.equal(adMatchRow({ count: 0, types: [] }), null);
  const row = adMatchRow({ count: 2, types: ["Google 广告"] });
  assert.ok(row);
  assert.match(row!.text, /2/);
  assert.match(row!.text, /Google 广告/);
});

test("Figma restore prompt carries the link; only Figma design links count", () => {
  assert.ok(isFigmaUrl("https://www.figma.com/design/AbC123/LP?node-id=1-2"));
  assert.ok(isFigmaUrl("https://figma.com/file/AbC123/LP"));
  assert.ok(!isFigmaUrl("https://example.com/design/x"));
  assert.ok(!isFigmaUrl("figma.com"));
  const p = figmaPrompt("https://www.figma.com/design/AbC123/LP?node-id=1-2", "");
  assert.match(p, /https:\/\/www\.figma\.com\/design\/AbC123\/LP\?node-id=1-2/);
  assert.match(figmaPrompt("https://figma.com/file/x", "手机版按 SP Frame"), /手机版按 SP Frame/);
});

test("AI lock clears on the run's real end, not on the first idle report", () => {
  const idle: AiLock = { pending: false, running: false };
  const sent = aiLockNext(idle, "send");
  assert.deepEqual(sent, { pending: true, running: false });
  // 面板刚挂上时报一次「没在跑」：还没开始，锁着
  assert.deepEqual(aiLockNext(sent, "idle"), { pending: true, running: false });
  const busy = aiLockNext(sent, "busy");
  assert.deepEqual(busy, { pending: false, running: true });
  // 运行结束（完成 / 停止 / 出错都报「没在跑」）：解开
  assert.deepEqual(aiLockNext(busy, "idle"), idle);
  // 运行中再发一条（插话）：锁由运行持有，结束就解开，不留 pending
  const steer = aiLockNext(busy, "send");
  assert.deepEqual(aiLockNext(steer, "idle"), idle);
  // 没发出去 / 兜底超时：解开等待
  assert.deepEqual(aiLockNext(sent, "sendFailed"), idle);
  assert.deepEqual(aiLockNext(sent, "safetyTimeout"), idle);
  // 兜底超时不打断真在跑的运行
  assert.deepEqual(aiLockNext(busy, "safetyTimeout"), busy);
});
