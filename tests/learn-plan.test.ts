/**
 * 学一下「算一遍」（server/learn/plan.ts）：原话核对（折叠后匹配、编的退回）、段号、去哪（所有者写团队 / 成员交给所有者 / 个人）、
 * 冲突（replaces 指向的已有原则由服务端读出当「现在」）、记不进去的条目带原因。sqlite / pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { addMember } from "./helpers/apps.ts";
import { learnSetup, MINUTES } from "./helpers/learn-setup.ts";

await setupTestDb("learn-plan");
const env = await learnSetup();
after(async () => {
  await env.close();
  await teardownTestDb();
});
const { planLearning } = await import("../server/learn/plan.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Workspaces, Memberships } = await import("../server/db/entities.ts");

const ITEMS = [
  { kind: "strategy", title: "双 11 期间 Meta 不超过 70%", after: "11/1–11/11 Meta 花费占比不超过 70%，11/12 起回到 60%", usage: "这 11 天给预算建议按 70% 算", quote: "双 11 这十天 Meta 放到七成", replaces: env.oldOid, start: "2026-11-01", end: "2026-11-11" },
  { kind: "definition", title: "大促 ROAS", term: "大促 ROAS", after: "大促期间自有口径销售额（含定金）÷ 花费", usage: "问「大促 ROAS」按这个算", quote: "大促看 ROAS 一律按我们自己的订单" },
  { kind: "note", title: "文案不写「最低价」", after: "广告和落地页文案不写「最低价」「全网最低」", usage: "写文案时避开", quote: "文案不写最低价" },
  { kind: "decision", title: "11/1 起暂停 TikTok 拉新", after: "预算给 Google 品牌词", usage: "解释 11 月 TikTok 花费为什么降了", quote: "11/1 起暂停 TikTok 拉新", start: "2026-11-01" },
  { kind: "featured", title: "双 11 主推羊毛大衣", products: ["羊毛大衣 驼色", "羊毛大衣 黑色"], after: "双 11 主推", usage: "首页盯这几款的库存", quote: "双 11 主推羊毛大衣驼色" },
  { kind: "preference", title: "周报按周日开始", after: "我的周报按周日开始算", usage: "只影响你的周报", quote: "我自己的周报按周日开始算" },
] as const;
const args = (o: Record<string, unknown> = {}) => ({ title: "双 11 复盘会纪要", source: { kind: "conversation" as const }, items: ITEMS.map((x) => ({ ...x })) as never, same: 3, ...o });

test("所有者：6 条都能写；冲突那条的「现在」是库里的原则；段号按原文位置；第一次写的类会顺手建", async () => {
  const p = await planLearning(env.tcFor(env.owner, { userText: MINUTES }), args());
  assert.equal(p.card.source, "双 11 复盘会纪要");
  assert.equal(p.card.same, 3);
  assert.equal(p.card.owner, undefined);
  assert.deepEqual(
    p.card.items.map((x) => [x.kind, x.route, x.paragraph]),
    [
      ["strategy", "team", 2],
      ["definition", "team", 3],
      ["note", "team", 4],
      ["decision", "team", 5],
      ["featured", "team", 6],
      ["preference", "personal", 7],
    ],
  );
  const s = p.card.items[0];
  assert.equal(s.before, "Meta 花费占比不超过 60%");
  assert.equal(s.conflict, true);
  assert.ok(s.beforeAt && s.beforeAt > 0);
  assert.equal(p.card.items[3].newType, true, "还没有「决策记录」一类");
  assert.equal(p.card.items[4].newType, true);
  assert.equal(p.items[4].rows!.length, 2, "主推每个商品一行");
  assert.ok(!p.card.items.some((x) => x.disabled));
});

test("原话核对：全角、大小写、空白不同照样过；编的、改写的退回，写清是第几条", async () => {
  const loose = ITEMS.map((x) => ({ ...x })) as any[];
  loose[0].quote = "双 11 这十天 ＭＥＴＡ　放到七成";
  await planLearning(env.tcFor(env.owner, { userText: MINUTES }), args({ items: loose }));
  const fake = ITEMS.map((x) => ({ ...x })) as any[];
  fake[2].quote = "文案一律不能出现最低价字样";
  fake[4].quote = "Double 11 hero product";
  await assert.rejects(planLearning(env.tcFor(env.owner, { userText: MINUTES }), args({ items: fake })), /第 3、5 条的 quote 在原文里找不到/);
});

test("条目合格：空、超过 8 条、主推没有商品、口径没有叫法、日期格式、replaces 不是这一类里的", async () => {
  const tc = env.tcFor(env.owner, { userText: MINUTES });
  await assert.rejects(planLearning(tc, args({ items: [] })), /没有和现在不一样的就不要调用/);
  await assert.rejects(planLearning(tc, args({ items: Array.from({ length: 9 }, () => ({ ...ITEMS[2] })) })), /最多 8 条/);
  await assert.rejects(planLearning(tc, args({ items: [{ ...ITEMS[4], products: [] }] })), /products 写商品名/);
  await assert.rejects(planLearning(tc, args({ items: [{ ...ITEMS[1], term: "" }] })), /term 写指标叫法/);
  await assert.rejects(planLearning(tc, args({ items: [{ ...ITEMS[0], start: "11/1" }] })), /YYYY-MM-DD/);
  await assert.rejects(planLearning(tc, args({ items: [{ ...ITEMS[0], replaces: "obj_nope" }] })), /replaces 不是「策略与原则」里的条目/);
});

test("成员：团队条目交给所有者（写所有者的名字），只关于他的记给他；个人记忆关着时团队条目只交给所有者、偏好那条记不进去", async () => {
  const member = await addMember(env.ws, "u_learn_member", "member");
  const p = await planLearning(env.tcFor(member, { userText: MINUTES }), args());
  assert.deepEqual(p.card.items.map((x) => x.route), ["owner", "owner", "owner", "owner", "owner", "personal"]);
  assert.equal(p.card.owner, "owner");
  assert.ok(!p.card.items.some((x) => x.personalOff));
  await repo(Memberships).update({ workspaceId: env.ws, userId: member.userId }, { memoryOn: 0 });
  const off = await planLearning(env.tcFor(member, { userText: MINUTES }), args());
  assert.deepEqual(off.card.items.map((x) => !!x.personalOff), [true, false, true, true, true, false], "口径类本来就不先对他生效");
  assert.equal(off.card.items[5].disabled?.m, "learn::你的个人记忆关着（在「个性化」里打开）");
  await repo(Memberships).update({ workspaceId: env.ws, userId: member.userId }, { memoryOn: 1 });
  const w = await repo(Workspaces).findOneByOrFail({ id: env.ws });
  await repo(Workspaces).update({ id: env.ws }, { settings: JSON.stringify({ ...JSON.parse(w.settings || "{}"), personalMemory: { enabled: false } }) });
  const wsOff = await planLearning(env.tcFor(member, { userText: MINUTES }), args());
  assert.equal(wsOff.card.items[5].disabled?.m, "learn::个人记忆在这个工作空间关着");
  await repo(Workspaces).update({ id: env.ws }, { settings: w.settings });
});

test("没有公共本体（还没接数据）：背景信息三类记不进去，别的照常", async () => {
  const tc = { ...(env.tcFor(env.owner, { userText: MINUTES }) as object), effectiveCfg: { ontology: { ids: [], actions: [] } } } as never;
  const p = await planLearning(tc, args());
  assert.deepEqual(
    p.card.items.map((x) => x.disabled?.m ?? null),
    ["learn::还没有公共本体，接上数据后才能记进背景信息", null, null, "learn::还没有公共本体，接上数据后才能记进背景信息", "learn::还没有公共本体，接上数据后才能记进背景信息", null],
  );
});
