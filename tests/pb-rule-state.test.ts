/**
 * 「低于 X 就告诉我」按状态提醒（本体实测 2026-10-27 卡点 6：「每天早上告诉我 ROAS 低于 1.5 的活动」建出的规则只在刚跌破时提醒，
 * 已经低于 1.5 的「宽楦」「马拉松」第二天早上不会出现）：
 *   - 默认（指标条件、临时条件）：每次检查都提醒当时符合的，第一次检查也提醒；同一个对象一天最多一次（冷却留出检查时间的小抖动）；
 *   - 用户明确要「刚跌破时提醒」：模型声明 crossing: true 并带用户原话，才按跨越提醒（老的边沿语义）；
 *   - 分群的进入 / 离开、改进建议照旧；
 *   - 句子：跨越的写「新出现」，按状态的照旧。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { RULE_DEBOUNCE_MS, ruleByState, ruleCrossing, ruleSentence, type RuleWhen } from "../shared/ontology/rules.ts";
import { translate } from "../shared/i18n/index.ts";
import { emptyDef } from "../shared/ontology/types.ts";

process.env.KUMI_SKIP_DOTENV = "1";
const { ruleEdges, stepStates } = await import("../server/ontology/rules.ts");

const H = 3_600_000;
const now = Date.parse("2026-10-28T01:00:00Z");
const states = () =>
  new Map<string, { inSince: number | null; lastFiredAt: number | null }>([
    // 建规则时已经低于 1.5（记成基线：在里面、没提醒过）
    ["wide", { inSince: now - 15 * H, lastFiredAt: null }],
    ["marathon", { inSince: now - 15 * H, lastFiredAt: null }],
  ]);

test("按状态（默认）：已经在里面的也提醒；第一次检查也提醒；昨天同一时间提醒过的照样提醒，一天内提醒过的不再提醒", () => {
  const hits = new Set(["wide", "marathon", "brand"]);
  const e = ruleEdges({ states: states(), hits, truncated: false, leave: false, baseline: false, now, state: true });
  assert.deepEqual(e.fire.sort(), ["brand", "marathon", "wide"], "现在低于 1.5 的三个都提醒");
  const first = ruleEdges({ states: new Map(), hits, truncated: false, leave: false, baseline: false, now, state: true });
  assert.equal(first.fire.length, 3);
  // 昨天 9:00:05 提醒过，今天 9:00:00 检查（不到 24 小时）：照样提醒
  const s = states();
  s.set("wide", { inSince: now - 48 * H, lastFiredAt: now - RULE_DEBOUNCE_MS + 5_000 });
  s.set("marathon", { inSince: now - 48 * H, lastFiredAt: now - 2 * H });
  const again = ruleEdges({ states: s, hits: new Set(["wide", "marathon"]), truncated: false, leave: false, baseline: false, now, state: true });
  assert.deepEqual(again.fire, ["wide"]);
  assert.equal(again.debounced, 1, "两小时前提醒过的冷却中");
  // 提醒过的写回最近一次提醒时间（在里面的也写）
  stepStates(s, again, now);
  assert.equal(s.get("wide")!.lastFiredAt, now);
});

test("按跨越（用户明确要刚跌破时提醒）：只提醒新跌破的，第一次检查只记下", () => {
  const hits = new Set(["wide", "marathon", "brand"]);
  const e = ruleEdges({ states: states(), hits, truncated: false, leave: false, baseline: false, now });
  assert.deepEqual(e.fire, ["brand"]);
  const base = ruleEdges({ states: new Map(), hits, truncated: false, leave: false, baseline: true, now });
  assert.deepEqual(base.fire, []);
});

test("哪种条件按状态：只通知的指标、临时条件默认按状态；写了 crossing 的、带分析或动作的按跨越；分群、改进建议不变", () => {
  const notify = [{ notify: ["creator"] }];
  assert.equal(ruleByState({ metric: { name: "roas", period: "yesterday", op: "<", value: 1.5 } }, notify), true);
  assert.equal(ruleByState({ metric: { name: "roas", period: "yesterday", op: "<", value: 1.5 } }, [...notify, { action: "pause_campaign", mode: "prepare" }]), false, "动作不按状态重复做");
  assert.equal(ruleByState({ metric: { name: "roas", period: "yesterday", op: "<", value: 1.5 } }, [...notify, { agent: "a1", ask: "看看" }]), false, "分析不按状态重复做");
  assert.equal(ruleByState({ segment: "slump", on: "enter" }, notify), false);
  const metric = (crossing?: boolean): RuleWhen => ({ metric: { name: "roas", period: "yesterday", op: "<", value: 1.5, of: "campaign", ...(crossing ? { crossing } : {}) } });
  assert.equal(ruleCrossing(metric()), false);
  assert.equal(ruleCrossing(metric(true)), true);
  assert.equal(ruleCrossing({ where: "roas < 1.5", type: "campaign" }), false);
  assert.equal(ruleCrossing({ where: "roas < 1.5", type: "campaign", crossing: true }), true);
});

test("句子：跨越的写「新出现」（三语），按状态的照旧", () => {
  const def = { ...emptyDef(), types: [{ name: "campaign", title: "广告活动", properties: [] }], metrics: [{ name: "roas", title: "ROAS（自有口径）", description: "", type: "ratio", numerator: "a", denominator: "b", dimensions: ["campaign"], perspective: "ours", format: "ratio" }] } as never;
  const when = (crossing?: boolean): RuleWhen => ({ metric: { name: "roas", period: "yesterday", op: "<", value: 1.5, of: "campaign", ...(crossing ? { crossing } : {}) } });
  const s = ruleSentence({ when: when(), then: [{ notify: ["creator"] }] }, { def, core: null }, "zh");
  const c = ruleSentence({ when: when(true), then: [{ notify: ["creator"] }] }, { def, core: null }, "zh");
  assert.match(s, /当出现.*广告活动时/);
  assert.doesNotMatch(s, /新出现/);
  assert.match(c, /当新出现.*广告活动时/);
  assert.match(ruleSentence({ when: when(true), then: [{ notify: ["creator"] }] }, { def, core: null }, "en"), /newly/);
  assert.match(ruleSentence({ when: when(true), then: [{ notify: ["creator"] }] }, { def, core: null }, "ja"), /新たに/);
  assert.ok(translate("en", "rule::当新出现{cond}的{type}时") !== "rule::当新出现{cond}的{type}时");
});
