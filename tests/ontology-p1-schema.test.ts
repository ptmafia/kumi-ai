// 本体 P1 契约（计划 docs/superpowers/plans/2026-10-11-ontology-p1.md §A、P1-0）：新字段的 zod 正反例、分群的结构校验、
// 变更种类、规则 / 缺口 / 变更前后的常量、normalizeText 的新位置、基准题键与评估集用例的新字段、审计键、通知种类、会话类型。
import test from "node:test";
import assert from "node:assert/strict";
import { parseDef, parseSettings, parseChangeSet } from "../shared/ontology/schema.ts";
import { validateDef } from "../shared/ontology/validate.ts";
import { CHANGE_KINDS, type OntologyDef } from "../shared/ontology/types.ts";
import { groupOf } from "../shared/ontology/diff.ts";
import { RULE_DEFAULTS, RULE_AUTO_EXPIRES_DAYS, RULE_TICK_MINUTES, ruleSentence, type RuleDraft } from "../shared/ontology/rules.ts";
import { GAP_MIN_COUNT, gapKey } from "../shared/ontology/gaps.ts";
import { COMPARE_DEBOUNCE_MS } from "../shared/ontology/compare.ts";
import { normalizeText } from "../shared/ontology/normalize-text.ts";
import { normalizeText as resolveNormalize } from "../server/ontology/resolve.ts";
import { BENCHMARK_MAX, COMPARE_CASES_MAX, benchmarkKey } from "../shared/ontology/answerability.ts";
import { sha256Hex } from "../shared/ontology/hash.ts";
import { evalCaseSchema } from "../server/evals/service.ts";
import { AUDIT_ACTIONS } from "../shared/audit.ts";
import { SESSION_KINDS } from "../shared/session-kind.ts";
import { notificationText } from "../src/app/notifications.ts";
import { coreDef, mut } from "./helpers/ontology-defs.ts";

const ok = (raw: unknown) => {
  const r = parseDef(raw);
  assert.ok(r.ok, `应当通过：${JSON.stringify(!r.ok && r.issues)}`);
  return (r as { ok: true; value: OntologyDef }).value;
};
const bad = (raw: unknown, path: string) => {
  const r = parseDef(raw);
  assert.ok(!r.ok, `应当不通过：${path}`);
  assert.ok(!r.ok && r.issues.some((i) => i.path.startsWith(path)), `问题路径应在 ${path}：${JSON.stringify(!r.ok && r.issues.map((i) => i.path))}`);
};
const segment = { name: "high_potential", title: "高潜活动", on: "campaign", where: "metric('platform_roas') >= 2" };

test("分群：正例保留全部字段；window 只能是期间预设；说明最多 300 字；缺 where 不通过", () => {
  const v = ok({ ...coreDef(), segments: [{ ...segment, synonyms: ["好活动"], description: "最近 7 天 ROAS ≥ 2", window: "last_14_days", availability: { live: true, params: { n: 1 } } }] });
  assert.equal(v.segments?.[0].window, "last_14_days");
  assert.deepEqual(v.segments?.[0].synonyms, ["好活动"]);
  assert.deepEqual(v.segments?.[0].availability, { live: true, params: { n: 1 } });
  bad({ ...coreDef(), segments: [{ ...segment, window: "last_3_days" }] }, "segments.0.window");
  bad({ ...coreDef(), segments: [{ ...segment, description: "长".repeat(301) }] }, "segments.0.description");
  const { where: _w, ...noWhere } = segment;
  bad({ ...coreDef(), segments: [noWhere] }, "segments.0.where");
});

test("分群：on 指向不存在的类型、和指标 / 类型重名、分群之间重名，validateDef 报错", () => {
  const codes = (segs: unknown[]) => validateDef(ok({ ...coreDef(), segments: segs }), { layer: "core", slug: "core" }).map((i) => `${i.code}@${i.path}`);
  assert.deepEqual(codes([segment]), []);
  assert.ok(codes([{ ...segment, on: "nope" }]).includes("unknown_type@segments.high_potential.on"));
  assert.ok(codes([{ ...segment, name: "platform_roas" }]).some((c) => c.startsWith("segment_clash@")));
  assert.ok(codes([{ ...segment, name: "campaign" }]).some((c) => c.startsWith("segment_clash@")));
  assert.ok(codes([segment, segment]).some((c) => c.startsWith("duplicate@segments.")));
  assert.ok(codes([{ ...segment, name: "Bad-Name" }]).some((c) => c.startsWith("bad_name@")));
});

test("负责人：类型上的 owner（属性 / 跟随关系 / 规则）；规则要写 user；from 只能是 link.<关系>.owner", () => {
  const withOwner = (owner: unknown) => mut(coreDef(), (d) => ((d.types[0] as any).owner = owner));
  const v = ok(withOwner({ property: "owner_user", from: "link.initiative_campaigns.owner", rules: [{ match: { property: "name", prefix: "JP_" }, user: "u_1" }] }));
  assert.equal(v.types[0].owner?.rules?.[0].user, "u_1");
  bad(withOwner({ rules: [{ match: { property: "name", prefix: "JP_" } }] }), "types.0.owner.rules.0.user");
  bad(withOwner({ from: "initiative_campaigns" }), "types.0.owner.from");
});

test("设置：access 只能是 { mode: all }", () => {
  const r = parseSettings({ access: { mode: "all" } });
  assert.ok(r.ok && r.value.access?.mode === "all");
  assert.ok(!parseSettings({ access: { mode: "owner" } }).ok);
});

test("集成动作：kind=integration 必须有 integration 绑定；review.reviewers 不能为空；automatable、inverse 保留", () => {
  const action = { name: "pause_campaign", title: "暂停广告活动", on: "campaign", kind: "integration", op: "update", parameters: { type: "object", properties: {} } };
  const binding = { when: "platform == 'meta'", standard: "meta.update_campaign_status", input: { campaign_id: "{{object.external_id}}", status: "PAUSED" } };
  const v = ok({ ...coreDef(), actions: [{ ...action, integration: [binding], inverse: "resume_campaign", automatable: true, review: { when: "true", note: "暂停要主管看一下", reviewers: ["role:owner"] } }] });
  assert.equal(v.actions[0].kind, "integration");
  assert.equal(v.actions[0].integration?.[0].standard, "meta.update_campaign_status");
  assert.equal(v.actions[0].automatable, true);
  assert.equal(v.actions[0].inverse, "resume_campaign");
  bad({ ...coreDef(), actions: [action] }, "actions.0.integration");
  bad({ ...coreDef(), actions: [{ ...action, integration: [] }] }, "actions.0.integration");
  bad({ ...coreDef(), actions: [{ ...action, integration: [binding], review: { when: "true", note: "x", reviewers: [] } }] }, "actions.0.review.reviewers");
  bad({ ...coreDef(), actions: [{ ...action, kind: "webhook", integration: [binding] }] }, "actions.0.kind");
  // 内部动作照旧
  assert.equal(ok(coreDef()).actions[0].kind, "internal");
});

test("说明与验证规则的触发词：最多 8 个、每个最多 20 字；说明可以挂指标", () => {
  const v = ok(mut(coreDef(), (d) => {
    d.guidance[0] = { ...d.guidance[0], metric: "platform_roas", triggers: ["日本", "JPY"] };
    d.constraints[0] = { ...d.constraints[0], triggers: ["日期"] };
  }));
  assert.equal(v.guidance[0].metric, "platform_roas");
  assert.deepEqual(v.guidance[0].triggers, ["日本", "JPY"]);
  assert.deepEqual(v.constraints[0].triggers, ["日期"]);
  bad(mut(coreDef(), (d) => (d.guidance[0].triggers = ["长".repeat(21)])), "guidance.0.triggers");
  bad(mut(coreDef(), (d) => (d.guidance[0].triggers = Array.from({ length: 9 }, (_, i) => `词${i}`))), "guidance.0.triggers");
  bad(mut(coreDef(), (d) => (d.constraints[0].triggers = [""])), "constraints.0.triggers");
});

test("变更种类加 segment、owner：分群归指标组，负责人归结构组；evidence.usage 保留", () => {
  assert.ok(CHANGE_KINDS.includes("segment"));
  assert.ok(CHANGE_KINDS.includes("owner"));
  assert.equal(groupOf("segment"), "metric");
  assert.equal(groupOf("owner"), "structure");
  const usage = { gapId: "gap_1", kind: "resolve_none", count: 4, users: 3, lastSeenAt: 1 };
  const r = parseChangeSet({ target: "core", changes: [{ op: "add", kind: "segment", name: "high_potential", value: segment, evidence: { usage } }] });
  assert.ok(r.ok);
  assert.deepEqual(r.ok && r.value.changes[0].evidence?.usage, usage);
  assert.ok(!parseChangeSet({ target: "core", changes: [{ op: "add", kind: "segment", name: "x", evidence: { usage: { ...usage, kind: "nope" } } }] }).ok);
});

test("规则、缺口、变更前后的常量；ruleSentence 给出确定性的一句话", () => {
  assert.equal(RULE_DEFAULTS.check, "daily@09:00");
  assert.deepEqual(RULE_DEFAULTS.limits, { agentRunsPerDay: 3, actionsPerRun: 5, actionsPerDay: 10 });
  assert.equal(RULE_AUTO_EXPIRES_DAYS, 90);
  assert.equal(RULE_TICK_MINUTES, 15);
  assert.equal(GAP_MIN_COUNT, 3);
  assert.equal(COMPARE_DEBOUNCE_MS, 60_000);
  assert.equal(BENCHMARK_MAX, 30);
  assert.equal(COMPARE_CASES_MAX, 20);
  const draft: RuleDraft = { when: { segment: "high_potential", on: "enter" }, then: [{ notify: ["owner"] }] };
  const sentence = ruleSentence(draft, { def: { ...coreDef(), segments: [segment] } as OntologyDef, core: null }, "zh");
  assert.match(sentence, /^每天 09:00 检查/);
  assert.match(sentence, /高潜活动/);
  assert.match(sentence, /负责人/);
  assert.equal(ruleSentence(draft, { def: { ...coreDef(), segments: [segment] } as OntologyDef, core: null }, "zh"), sentence);
});

test("normalizeText 挪到 shared，resolve.ts 再导出同一个函数", () => {
  assert.equal(normalizeText("双十一"), "双11");
  assert.equal(normalizeText("６１８ 年中"), "618年中");
  assert.equal(resolveNormalize, normalizeText);
});

test("benchmarkKey：NFKC、小写、空白合一、去句末标点；gapKey：asked 用 sha256(benchmarkKey)，其余用 normalizeText", () => {
  assert.equal(benchmarkKey("  上周  ROAS 多少？ "), "上周 roas 多少");
  assert.equal(benchmarkKey("Ｗhat is ROAS?!"), "what is roas");
  assert.equal(benchmarkKey("上周 ROAS 多少…"), benchmarkKey("上周 roas 多少"));
  assert.equal(gapKey("asked", "上周 ROAS 多少？"), sha256Hex(benchmarkKey("上周 ROAS 多少？")));
  assert.equal(gapKey("resolve_none", "双 十一"), "双11");
  assert.equal(gapKey("metric_missing", "复购率"), normalizeText("复购率"));
});

test("评估集用例：origin 只能是 user / history / generated；expectedAction 是严格对象", () => {
  const base = { input: "暂停双 11 的 Meta 活动" };
  const v = evalCaseSchema.parse({ ...base, origin: "history", expectedAction: { action: "pause_campaign", object: "o_1", params: { status: "PAUSED" }, refused: false } });
  assert.equal(v.origin, "history");
  assert.equal(v.expectedAction?.action, "pause_campaign");
  assert.ok(!evalCaseSchema.safeParse({ ...base, origin: "robot" }).success);
  assert.ok(!evalCaseSchema.safeParse({ ...base, expectedAction: { action: "x", extra: 1 } }).success);
  assert.ok(!evalCaseSchema.safeParse({ ...base, expectedAction: { object: "o_1" } }).success);
});

test("审计键一次加齐；会话类型有 automation；规则通知有通用句子", () => {
  for (const k of [
    "ontology.owner.set", "ontology.rule.create", "ontology.rule.update", "ontology.rule.pause", "ontology.rule.resume", "ontology.rule.snooze", "ontology.rule.delete",
    "ontology.rule.fire", "ontology.rule.takeover", "ontology.rule.renew", "ontology.action.review", "ontology.action.undo", "ontology.agent_action.enable",
    "ontology.gap.process", "ontology.gap.dismiss", "ontology.alias.add", "ontology.alias.remove", "ontology.compare",
  ])
    assert.ok(AUDIT_ACTIONS[k], `缺审计键 ${k}`);
  assert.ok((SESSION_KINDS as readonly string[]).includes("automation"));
  const n = (kind: "ontology_rule" | "ontology_rule_paused", data: object) => notificationText({ kind, actorName: "", data } as Parameters<typeof notificationText>[0]);
  assert.match(n("ontology_rule", { title: "高潜活动提醒" }), /高潜活动提醒/);
  // 暂停原因是一句可翻译的话（data.note），不是英文代码；到期提醒走 reason
  const paused = n("ontology_rule_paused", { title: "高潜活动提醒", note: { message: "连续 3 次失败" } });
  assert.match(paused, /高潜活动提醒/);
  assert.match(paused, /已暂停：连续 3 次失败/);
  assert.match(n("ontology_rule_paused", { title: "高潜活动提醒" }), /自动规则「高潜活动提醒」已暂停$/);
  assert.match(n("ontology_rule_paused", { title: "高潜活动提醒", reason: "expiring" }), /7 天后到期/);
});

test("分群（N1）：where 的检查——用到的指标存在且能按分群的类型分组、不能引用分群、期间与写法", async () => {
  const { lintExpr } = await import("../shared/ontology/expr.ts");
  const check = (segs: unknown[]) =>
    validateDef(ok({ ...coreDef(), segments: segs }), { layer: "core", slug: "core", checkExpr: lintExpr as never }).map((i) => `${i.code}@${i.path}`);
  assert.deepEqual(check([{ ...segment, where: "metric('platform_roas', 'last_7_days') > 3 && status == 'active'" }]), []);
  assert.deepEqual(check([{ ...segment, where: "daysInRow('platform_roas', '<', 1.5) >= 3 && !exists(link.initiative_campaigns)" }]), []);
  // 指标不存在 / 期间不认识 / 属性不存在
  assert.ok(check([{ ...segment, where: "metric('nope') > 1" }]).includes("expr@segments.high_potential.where"));
  assert.ok(check([{ ...segment, where: "metric('platform_roas', 'last_three_days') > 1" }]).includes("expr@segments.high_potential.where"));
  // 指标的维度里没有分群的类型：spend_total 只能按 platform、date 分
  assert.ok(check([{ ...segment, where: "metric('spend_total') > 1" }]).includes("segment_metric_dimension@segments.high_potential.where"));
  // 引用别的分群
  const other = { ...segment, name: "other", where: "metric('high_potential') > 1" };
  assert.ok(check([segment, other]).includes("segment_ref@segments.other.where"));
  // 结果要是真假
  assert.ok(check([{ ...segment, where: "metric('platform_roas')" }]).includes("expr@segments.high_potential.where"));
});
