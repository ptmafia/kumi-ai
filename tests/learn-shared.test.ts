// 学一下（docs/superpowers/specs/2026-10-26-l-design.md）的纯函数：原话在原文第几段、类别与去处的名字、确认卡主按钮的字。
import test from "node:test";
import assert from "node:assert/strict";
import { LEARN_KINDS, LEARN_MAX_ITEMS, learnConfirmLabel, learnKindLabel, learnTargetLabel, paragraphOf } from "../shared/learn.ts";
import { translate } from "../shared/i18n/index.ts";

test("paragraphOf：按空行或换行分段，原话（折叠全角、大小写、空白后）在第几段；找不到是 null", () => {
  const text = "第一段：复盘会开场\n\n第二段 Meta 放到七成，过了就收回来\n第三段：文案不写最低价";
  assert.equal(paragraphOf(text, "meta 放到七成"), 2);
  assert.equal(paragraphOf(text, "ＭＥＴＡ　放到七成"), 2, "全角与空白折叠后照样找到");
  assert.equal(paragraphOf(text, "文案不写最低价"), 3);
  assert.equal(paragraphOf(text, "这一句原文里没有"), null);
  assert.equal(paragraphOf("一行\r\n\r\n\r\n两行 Google 品牌词", "google 品牌词"), 2, "连续空行只算一个分隔");
});

test("类别与去处：六类、每类有卡上标签与「写进」的名字，三语都有译文；一张卡最多 8 条", () => {
  assert.deepEqual([...LEARN_KINDS], ["strategy", "decision", "featured", "note", "definition", "preference"]);
  assert.equal(LEARN_MAX_ITEMS, 8);
  for (const k of LEARN_KINDS) {
    for (const s of [learnKindLabel(k), learnTargetLabel(k)]) {
      assert.ok(s.startsWith("learn::"), s);
      assert.notEqual(translate("en", s), translate("zh", s), `${s} 缺英文`);
      assert.notEqual(translate("ja", s), translate("zh", s), `${s} 缺日文`);
    }
  }
  assert.equal(translate("zh", learnTargetLabel("strategy")), "策略与原则");
  assert.equal(translate("zh", learnKindLabel("note")), "要注意");
});

test("确认卡主按钮：所有者「记下这 N 条」；成员按给自己 / 交给所有者分开写；一条都没勾时为 null", () => {
  assert.deepEqual(learnConfirmLabel({ self: 4, owner: 0 }), { m: "learn::记下这 {n} 条", p: { n: 4 } });
  assert.deepEqual(learnConfirmLabel({ self: 1, owner: 3, ownerName: "Nathan" }), { m: "learn::记下：{a} 条给我，{b} 条交给 {owner}", p: { a: 1, b: 3, owner: "Nathan" } });
  assert.deepEqual(learnConfirmLabel({ self: 0, owner: 2, ownerName: "Nathan" }), { m: "learn::交给 {owner} 的 {n} 条", p: { n: 2, owner: "Nathan" } });
  assert.equal(learnConfirmLabel({ self: 0, owner: 0 }), null);
});
