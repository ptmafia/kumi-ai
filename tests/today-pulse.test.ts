// 首页「今天」无配置也有内容、每条说得清为什么（docs/superpowers/specs/2026-10-25-h-design.md 2.1、2.2）：
// 「昨天的数」一行（与异常检测同一次计算）、每条的「为什么提醒」。纯函数部分；端到端在 home-today.test.ts。
import test from "node:test";
import assert from "node:assert/strict";
import { translate } from "../shared/i18n/index.ts";
import { pulseStat } from "../server/today/detect.ts";
import { pulseView, todayItem, todayView, type TodayData, type TodayPulse } from "../shared/today.ts";

const tr = (l: "zh" | "en" | "ja") => (s: string, p?: Record<string, string | number | null | undefined>) => translate(l, s, p);
const now = Date.parse("2026-10-17T01:30:00Z");

test("昨天的数：前 7 天至少 5 天有值才和平时比；不够只写昨天的值；昨天没有值不出现", () => {
  const s = pulseStat([100, 100, 100, 100, 100, 100, 100], 103)!;
  assert.ok(Math.abs(s.mean! - 100) < 1e-9 && Math.abs(s.change! - 0.03) < 1e-9, JSON.stringify(s));
  assert.deepEqual(pulseStat([100, null, null, null, 100, 100, 100], 50), { mean: null, change: null });
  assert.deepEqual(pulseStat([0, 0, 0, 0, 0, 0, 0], 50), { mean: null, change: null }, "均值为 0 不比");
  assert.equal(pulseStat([100, 100, 100, 100, 100, 100, 100], null), null);
});

const spend: TodayPulse = { metric: "spend", title: "花费", ontologyId: "o1", day: "2026-10-16", value: 12850, mean: 12480, change: 0.0296, format: "currency", currency: "CNY", better: null, platforms: ["Meta"] };
const roas: TodayPulse = { metric: "platform_roas", title: "ROAS（平台口径）", ontologyId: "o1", day: "2026-10-16", value: 2.1, mean: 2.5, change: -0.16, format: "ratio", better: "up", platforms: ["Meta"] };

test("昨天的数一格：名字去掉口径、值按格式、比平时带正负号；好坏按指标方向（不知道方向的不着色）；点了追问带上数与对比期间", () => {
  const v = pulseView(spend, { tr: tr("zh"), locale: "zh" });
  assert.equal(v.label, "花费");
  assert.match(v.value, /12,850/);
  assert.equal(v.delta, "比平时 +3%");
  assert.equal(v.tone, "info");
  assert.match(v.prompt, /2026-10-16/);
  assert.match(v.prompt, /12,850/);
  assert.match(v.prompt, /12,480/);
  assert.match(v.prompt, /2026-10-09–2026-10-15/);
  const r = pulseView(roas, { tr: tr("zh"), locale: "zh" });
  assert.equal(r.label, "ROAS");
  assert.equal(r.delta, "比平时 −16%");
  assert.equal(r.tone, "bad");
  const flat = pulseView({ ...spend, change: 0.001 }, { tr: tr("zh"), locale: "zh" });
  assert.equal(flat.delta, "和平时差不多");
  const none = pulseView({ ...spend, mean: null, change: null }, { tr: tr("zh"), locale: "zh" });
  assert.equal(none.delta, null);
  assert.doesNotMatch(none.prompt, /均值/);
  for (const l of ["en", "ja"] as const) assert.doesNotMatch(pulseView(roas, { tr: tr(l), locale: l }).delta!, /比平时/);
});

const DATA: TodayData[] = [
  { kind: "anomaly", ontologyId: "o1", metric: "platform_roas", metricTitle: "ROAS（平台口径）", day: "2026-10-16", value: 2.1, mean: 2.5, change: -0.16, changePct: 16, z: -9, baseDays: 7, format: "ratio", better: "up", provenance: { title: "ROAS", platforms: ["Meta"] } as never, at: now },
  { kind: "rule", ruleId: "r1", ontologyId: "o1", title: "ROAS 跌破 1.5", count: 2, objects: [], at: now },
  { kind: "stock", ontologyId: "o1", product: "银灰跑鞋", handle: "runner-grey", level: "out", available: 0, variants: 2, outVariants: 2, threshold: 5, record: "本月主推", at: now },
  { kind: "goal", ontologyId: "o1", goal: "10 月 ROAS", metric: "ROAS", status: "behind", direction: "at_least", target: 3, actual: 2.4, projected: 2.5, daysLeft: 14, format: "ratio", at: now },
  { kind: "pending", reviews: [{ id: "rv1", name: "口径评审" }], prepared: [], paused: [], at: now },
  { kind: "connection", items: [{ id: "i1", name: "Meta 广告", mcp: false }], at: now },
];

test("每条都说得清为什么提醒：六类都有一句，带这一条自己的名字或数；三语都翻了", () => {
  for (const d of DATA) {
    for (const l of ["zh", "en", "ja"] as const) {
      const v = todayView(todayItem(d), { tr: tr(l), locale: l, now });
      assert.ok(v.why && v.why.length > 8, `${d.kind} ${l}`);
      if (l !== "zh") assert.notEqual(v.why, todayView(todayItem(d), { tr: tr("zh"), locale: "zh", now }).why, `${d.kind} ${l}`);
    }
  }
  const why = (d: TodayData) => todayView(todayItem(d), { tr: tr("zh"), locale: "zh", now }).why;
  assert.match(why(DATA[0]), /16%/);
  assert.match(why(DATA[0]), /15%/);
  assert.match(why(DATA[1]), /ROAS 跌破 1\.5/);
  assert.match(why(DATA[2]), /本月主推/);
  assert.match(why(DATA[3]), /10 月 ROAS/);
});

test("指标名按界面语言：英文、日文界面里「花费」写成词典里的叫法（不夹中文）", () => {
  assert.equal(pulseView(spend, { tr: tr("en"), locale: "en" }).label, "Spend", "英文格子标题首字母大写");
  assert.equal(pulseView(spend, { tr: tr("ja"), locale: "ja" }).label, "広告費");
  assert.doesNotMatch(pulseView(spend, { tr: tr("en"), locale: "en" }).prompt, /花费/);
});

test("复核：昨天的数与指标异常的百分比同一精度（−39.4% 不和 −39% 打架）", () => {
  assert.equal(pulseView({ ...roas, change: -0.394 }, { tr: tr("zh"), locale: "zh" }).delta, "比平时 −39.4%");
  assert.equal(pulseView(spend, { tr: tr("zh"), locale: "zh" }).delta, "比平时 +3%");
});
