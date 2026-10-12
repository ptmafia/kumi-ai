/**
 * 负责人（P1 计划 N2，设计 §2.2）的纯逻辑：类型上的 owner 单独出一条变更（kind: owner，归「结构」组），
 * 新增负责人 / 只在末尾加规则 → auto（确认即生效），改、删 → review；diff / apply 往返；校验（属性要是成员类型、
 * 继承只走一跳 many_to_one、规则至少一个条件）；句子（三语）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { classifyChange, mustReview } from "../shared/ontology/classify.ts";
import { applyChanges, diffDefs, splitCoreChanges } from "../shared/ontology/diff.ts";
import { validateDef } from "../shared/ontology/validate.ts";
import { lintExpr } from "../shared/ontology/expr.ts";
import { inLocale, ownerRuleSentence, ownerSentences, say, segmentSentence } from "../shared/ontology/readable.ts";
import type { OntologyDef, OwnerDef } from "../shared/ontology/types.ts";
import { coreDef, mut, prop } from "./helpers/ontology-defs.ts";

/** 营销活动有「负责人」（成员）；广告活动跟着所属营销活动 */
const withOwners = (d: OntologyDef) => {
  const ini = d.types.find((t) => t.name === "marketing_initiative")!;
  ini.properties.push(prop("owner", "user", { title: "负责人" }));
  ini.owner = { property: "owner" };
  d.types.find((t) => t.name === "campaign")!.owner = { from: "link.initiative_campaigns.owner" };
};
const pub = mut(coreDef(), withOwners);
const only = (a: OntologyDef, b: OntologyDef) => {
  const cs = diffDefs(a, b);
  assert.equal(cs.length, 1, JSON.stringify(cs));
  return cs[0];
};
const issues = (d: OntologyDef) => validateDef(d, { layer: "core", slug: "core", checkExpr: lintExpr }).map((i) => `${i.code}@${i.path}`);

test("diff：类型上的负责人单独出一条 owner 变更（type、name 都是类型名，归结构组），不混进类型外壳", () => {
  const rule = { match: { property: "name", prefix: "JP_" }, user: "u_yuki" };
  const b = mut(pub, (d) => (d.types.find((t) => t.name === "campaign")!.owner!.rules = [rule]));
  const c = only(pub, b);
  assert.equal(c.kind, "owner");
  assert.equal(c.op, "update");
  assert.equal(c.type, "campaign");
  assert.equal(c.name, "campaign");
  assert.equal(c.group, "structure");
  assert.deepEqual((c.value as OwnerDef).rules, [rule]);
  assert.deepEqual(c.before, { from: "link.initiative_campaigns.owner" });
  // 往返：应用后与目标一致；类型外壳的修改不会把负责人带丢
  assert.deepEqual(applyChanges(pub, [c]), b);
  const titled = mut(b, (d) => (d.types.find((t) => t.name === "campaign")!.title = "广告系列"));
  const shell = only(b, titled);
  assert.equal(shell.kind, "type");
  assert.equal(applyChanges(b, [shell]).types.find((t) => t.name === "campaign")!.owner?.rules?.length, 1);
  // 新增 / 去掉负责人
  const none = mut(pub, (d) => delete d.types.find((t) => t.name === "campaign")!.owner);
  const add = only(none, pub);
  assert.equal(add.op, "add");
  assert.deepEqual(applyChanges(none, [add]), pub);
  const rm = only(pub, none);
  assert.equal(rm.op, "remove");
  assert.deepEqual(applyChanges(pub, [rm]), none);
  // 新类型整个加进来时负责人跟着类型走，不另出一条
  const fresh = mut(coreDef(), (d) => (d.types = d.types.filter((t) => t.name !== "campaign")));
  assert.deepEqual(diffDefs(fresh, mut(fresh, (d) => d.types.push({ ...pub.types.find((t) => t.name === "campaign")! }))).map((x) => x.kind), ["type"]);
});

test("分类：新增负责人、只在末尾加规则 → auto，不标必须评审；改继承、改 / 删已有规则、删负责人 → review", () => {
  const camp = (fn: (o: OwnerDef) => void) => mut(pub, (d) => fn(d.types.find((t) => t.name === "campaign")!.owner!));
  const r1 = { match: { property: "name", prefix: "JP_" }, user: "u_yuki" };
  const r2 = { match: { property: "name", prefix: "US_" }, user: "u_bob" };
  const one = camp((o) => (o.rules = [r1]));
  const two = camp((o) => (o.rules = [r1, r2]));
  const addRule = only(pub, one);
  assert.equal(classifyChange(addRule, pub, "core"), "auto");
  assert.equal(mustReview(addRule), false);
  assert.equal(classifyChange(only(one, two), one, "core"), "auto", "再加一条也是只新增");
  const none = mut(pub, (d) => delete d.types.find((t) => t.name === "campaign")!.owner);
  assert.equal(classifyChange(only(none, pub), none, "core"), "auto", "第一次给类型配负责人");
  const changed = camp((o) => (o.rules = [{ ...r1, user: "u_bob" }]));
  const upd = only(one, changed);
  assert.equal(classifyChange(upd, one, "core"), "review");
  assert.equal(mustReview(upd), true);
  assert.equal(classifyChange(only(two, one), two, "core"), "review", "删规则");
  assert.equal(classifyChange(only(pub, camp((o) => (o.from = "link.other.owner"))), pub, "core"), "review", "改继承");
  assert.equal(classifyChange(only(pub, camp((o) => (o.property = "x"))), pub, "core"), "review", "补上属性也会改已有对象的负责人");
  assert.equal(classifyChange(only(pub, none), pub, "core"), "review");
  // 场景里改公共类型的负责人：拆成公共本体变更
  const split = splitCoreChanges([addRule], pub);
  assert.equal(split.core.length, 1);
});

test("校验：属性要是成员类型；继承只走一跳 many_to_one，对端要有负责人；规则的属性、写法、条件", () => {
  assert.deepEqual(issues(pub), []);
  const bad = (fn: (d: OntologyDef) => void) => issues(mut(pub, fn));
  const ini = (d: OntologyDef) => d.types.find((t) => t.name === "marketing_initiative")!;
  const camp = (d: OntologyDef) => d.types.find((t) => t.name === "campaign")!;
  assert.ok(bad((d) => (ini(d).owner = { property: "nope" })).includes("unknown_prop@types.marketing_initiative.owner.property"));
  assert.ok(bad((d) => (ini(d).owner = { property: "name" })).includes("owner_property_type@types.marketing_initiative.owner.property"));
  assert.ok(bad((d) => (camp(d).owner = { from: "link.nope.owner" })).includes("unknown_link@types.campaign.owner.from"));
  // 营销活动 → 广告活动是一对多：从营销活动这边不是 many_to_one，不能跟着广告活动
  assert.ok(bad((d) => (ini(d).owner = { from: "link.initiative_campaigns.owner" })).includes("owner_from_direction@types.marketing_initiative.owner.from"));
  // 对端没有负责人
  assert.ok(bad((d) => delete ini(d).owner).includes("owner_from_peer@types.campaign.owner.from"));
  assert.ok(bad((d) => (camp(d).owner!.rules = [{ match: { property: "nope", prefix: "JP_" }, user: "u1" }])).includes("unknown_prop@types.campaign.owner.rules.0"));
  assert.ok(bad((d) => (camp(d).owner!.rules = [{ match: { property: "name" }, user: "u1" }])).includes("owner_rule_empty@types.campaign.owner.rules.0"));
  assert.ok(bad((d) => (camp(d).owner!.rules = [{ match: { property: "name", regex: "(a)\\1" }, user: "u1" }])).includes("pattern_bad@types.campaign.owner.rules.0"));
  assert.ok(bad((d) => (camp(d).owner!.rules = [{ match: { property: "name", where: "nope > 1" }, user: "u1" }])).includes("expr@types.campaign.owner.rules.0.where"));
  assert.ok(bad((d) => (camp(d).owner = {})).includes("owner_empty@types.campaign.owner"));
});

test("句子：负责人规则「名称以 JP_ 开头的 12 个广告活动 → 负责人 Yuki」；类型的负责人怎么定（三语）", () => {
  const rule = { match: { property: "name", prefix: "JP_" } };
  assert.equal(say(ownerRuleSentence(rule, { type: "广告活动", prop: "名称", user: "Yuki", count: 12 })), "名称以「JP_」开头的 12 个广告活动 → 负责人 Yuki");
  assert.equal(say(ownerRuleSentence(rule, { type: "广告活动", prop: "名称", user: "Yuki" })), "名称以「JP_」开头的广告活动 → 负责人 Yuki");
  // 走查 12 G6：简单的正则写成业务话（「是」「开头」「结尾」「包含」），不把 ^王丽$ 露给用户；认不出的才写「符合」
  assert.equal(say(ownerRuleSentence({ match: { property: "name", regex: "^JP" } }, { type: "广告活动", prop: "名称", user: "Yuki", count: 1 })), "名称以「JP」开头的 1 个广告活动 → 负责人 Yuki");
  assert.equal(say(ownerRuleSentence({ match: { property: "manager", regex: "^王丽$" } }, { type: "门店", prop: "店长", user: "王丽" })), "店长是「王丽」的门店 → 负责人 王丽");
  assert.equal(say(ownerRuleSentence({ match: { property: "name", regex: "^(徐汇店|静安旗舰店)$" } }, { type: "门店", prop: "门店名", user: "Nathan", count: 2 })), "门店名是「徐汇店」或「静安旗舰店」的 2 个门店 → 负责人 Nathan");
  assert.equal(say(ownerRuleSentence({ match: { property: "name", regex: "店$" } }, { type: "门店", prop: "门店名", user: "Nathan" })), "门店名以「店」结尾的门店 → 负责人 Nathan");
  assert.equal(say(ownerRuleSentence({ match: { property: "name", regex: "旗舰" } }, { type: "门店", prop: "门店名", user: "Nathan" })), "门店名包含「旗舰」的门店 → 负责人 Nathan");
  assert.equal(say(ownerRuleSentence({ match: { property: "name", regex: "^JP_\\d+$" } }, { type: "广告活动", prop: "名称", user: "Yuki" })), "名称符合「^JP_\\d+$」的广告活动 → 负责人 Yuki");
  assert.equal(say(ownerRuleSentence({ match: { property: "name", regex: "^a\\.b$" } }, { type: "广告活动", prop: "名称", user: "Yuki" })), "名称是「a.b」的广告活动 → 负责人 Yuki");
  assert.equal(inLocale("en", () => say(ownerRuleSentence({ match: { property: "manager", regex: "^王丽$" } }, { type: "stores", prop: "Manager", user: "王丽" }))), "stores whose Manager is “王丽” → owner 王丽");
  assert.equal(say(ownerRuleSentence({ match: { property: "name", where: "x" } }, { type: "广告活动", prop: "名称", user: "Yuki" })), "满足条件的广告活动 → 负责人 Yuki");
  const names = (id: string) => ({ u_yuki: "Yuki" })[id] ?? id;
  const camp = mut(pub, (d) => (d.types.find((t) => t.name === "campaign")!.owner!.rules = [{ ...rule, user: "u_yuki" }])).types.find((t) => t.name === "campaign")!;
  // 按取值顺序：先跟着所属营销活动，没有时再按规则
  assert.deepEqual(ownerSentences(camp, { def: pub, core: null }, names).map(say), ["跟着所属营销活动的负责人", "还没有负责人时：name 以「JP_」开头的广告活动 → 负责人 Yuki"]);
  const ini = pub.types.find((t) => t.name === "marketing_initiative")!;
  assert.deepEqual(ownerSentences(ini, { def: pub, core: null }, names).map(say), ["看「负责人」这一项"]);
  assert.deepEqual(ownerSentences({ ...ini, owner: undefined }, { def: pub, core: null }, names), []);
  // 英文、日文
  assert.equal(inLocale("en", () => say(ownerRuleSentence(rule, { type: "campaigns", prop: "Name", user: "Yuki", count: 12 }))), "12 campaigns whose Name starts with “JP_” → owner Yuki");
  assert.equal(inLocale("ja", () => say(ownerRuleSentence(rule, { type: "キャンペーン", prop: "名前", user: "Yuki", count: 12 }))), "名前が「JP_」で始まるキャンペーン 12 件 → 担当者 Yuki");
  assert.equal(inLocale("en", () => say(ownerSentences(camp, { def: pub, core: null }, names)[0])), "Follows the owner of its 营销活动");
  // 分群里的 owner == me()：类型的负责人看的是自己的「负责人」属性时也读作「由我负责」
  assert.equal(segmentSentence({ on: "marketing_initiative", where: "owner == me()" }, { def: pub, core: null }), "由我负责的营销活动");
});

test("负责人句子可以结构化（N9a-2）：嵌套的「还没有负责人时：…」、「（已离开）」、「没有负责人」按显示语言翻，名字原样", async () => {
  const { toMsg, msgSay, ownerLeft } = await import("../shared/ontology/readable.ts");
  const rule = { match: { property: "name", prefix: "JP_" } };
  const camp = mut(pub, (d) => (d.types.find((t) => t.name === "campaign")!.owner!.rules = [{ ...rule, user: "u_yuki" }])).types.find((t) => t.name === "campaign")!;
  const names = (id: string) => (id === "u_yuki" ? ownerLeft("Yuki") : id);
  const wire = JSON.parse(JSON.stringify(ownerSentences(camp, { def: pub, core: null }, names).map(toMsg)));
  assert.equal(msgSay(wire[1], "zh"), "还没有负责人时：name 以「JP_」开头的广告活动 → 负责人 Yuki（已离开）");
  assert.equal(msgSay(wire[1], "en"), inLocale("en", () => say(ownerSentences(camp, { def: pub, core: null }, names)[1])));
  assert.doesNotMatch(msgSay(wire[1], "en"), /还没有负责人时|已离开|负责人 /);
  assert.doesNotMatch(msgSay(wire[1], "ja"), /还没有负责人时|已离开/);
});
