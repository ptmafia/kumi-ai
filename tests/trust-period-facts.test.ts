// 两期逐行对比的事实（feat/trust-period-facts）：正文里「唯一 / 都 / 基本持平」这类高低判断说错了（r10 q7 / q8、r11 q7、r12 q7 / q8），数字配对管不到。
// 出表格卡片时服务端逐行比（±5% 以内算持平）写进 show_card 的结果；写法明确的错句（列了星期几或「唯一 / 只有 / 都 / 每天」+「高于 / 低于 / 持平」）
// 和事实对不上走重写，「持平」只拦相差 > 10% 的。夹具：tests/fixtures/trust/r10、r11、r12-sessions.json 的 q7 / q8。
// 误报评估（r1–r12 与 3008 上带两期对比表的会话，55 张卡片之后的 62 段回答）：标出的 22 句都是真错（同一错句在 3008 副本里重复出现的算多句）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCardSpec } from "../shared/cards/schema.ts";
import { claimProblems, factsText, pairFacts, type PairFacts } from "../shared/cards/compare-facts.ts";
import { claimReminder, isCountReminder } from "../shared/run-guard.ts";

type Step = { id: string; name: string; args: any; text?: string; isError?: boolean; details?: any };
type Session = { user: string; steps: Step[]; flow: ({ text: string } | { call: string })[] };
const load = (r: string) => JSON.parse(readFileSync(new URL(`./fixtures/trust/${r}-sessions.json`, import.meta.url), "utf8")) as Record<string, Session>;
const R = { r10: load("r10"), r11: load("r11"), r12: load("r12") };
const json = (t = "") => {
  const s = t.replace(/^\[step:[^\]]+\]\s*/, "");
  try {
    return JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1));
  } catch {
    return s;
  }
};

/** 这一轮最后一张解析成功的表格卡片的事实，和卡片之后的回答 */
function factsAndAnswer(s: Session): { facts: PairFacts; answer: string } {
  const lookup = (id: string) => {
    const st = s.steps.find((x) => x.id === id);
    return st ? { ok: !st.isError && st.name !== "show_card", value: json(st.text) } : undefined;
  };
  let facts: PairFacts | null = null;
  let answer = "";
  for (const f of s.flow) {
    if ("call" in f) {
      const st = s.steps.find((x) => x.id === f.call)!;
      if (st.name !== "show_card" || st.isError || !st.details?.card) continue;
      const p = parseCardSpec(st.args);
      if (p.ok) facts = pairFacts(p.spec, st.details.card, lookup) ?? facts;
    } else if (facts) answer += "\n" + f.text;
  }
  assert.ok(facts, "认出了两期对比");
  return { facts: facts!, answer };
}

test("事实：r12 q8 的表（上周 ROAS / 上上周 ROAS，另有两列花费）按 ROAS 那一对逐行比——高的是周二、周五，差得最多的是周六", () => {
  const { facts } = factsAndAnswer(R.r12.q8);
  assert.equal(facts.aLabel, "上周 ROAS");
  assert.equal(facts.bLabel, "上上周 ROAS");
  assert.deepEqual(facts.higher.map((x) => x.slice(0, 2)), ["周二", "周五"]);
  // 每一句写明主语（r14：只写「高于的有」时模型读成了另一期比这一期）
  assert.match(factsText(facts), /^逐行对比（相差 5% 以内算持平）：「上周 ROAS」比「上上周 ROAS」高的：周二[^；]*、周五[^；]*；「上周 ROAS」比「上上周 ROAS」低的：/);
});

test("r12 q8：「七天里只有周五高于上上周同日」——高于的是周二、周五，走重写", () => {
  const { facts, answer } = factsAndAnswer(R.r12.q8);
  const ps = claimProblems(answer, [facts]);
  assert.ok(ps.some((p) => /只有周五高于上上周同日/.test(p.claim) && /更高的是 周二.*周五/.test(p.fact)), JSON.stringify(ps));
});

test("r12 q7：「周三、周四、周五都低于上周」——本周五更高；「周一、周二和上周差不多」——周二相差 21%，不算持平", () => {
  const { facts, answer } = factsAndAnswer(R.r12.q7);
  const ps = claimProblems(answer, [facts]);
  assert.ok(ps.some((p) => /周三、周四、周五都低于上周/.test(p.claim) && /周五[^、]* 实际更高/.test(p.fact)), JSON.stringify(ps));
  assert.ok(ps.some((p) => /周一、周二和上周差不多/.test(p.claim) && /周二[^，]* 相差 21%，不算持平/.test(p.fact)), JSON.stringify(ps));
});

test("r10 q7「周三到周五本周一路低于上周」（范围）与 r10 q8「周五是上周唯一高于上上周同日的」、r11 q7「周一、周四、周五跟上周基本持平」：都标出", () => {
  const a = factsAndAnswer(R.r10.q7);
  assert.ok(claimProblems(a.answer, [a.facts]).some((p) => /周三到周五本周一路低于上周/.test(p.claim) && /周五/.test(p.fact)));
  const b = factsAndAnswer(R.r10.q8);
  assert.ok(claimProblems(b.answer, [b.facts]).some((p) => /唯一高于/.test(p.claim) && /周二/.test(p.fact)));
  const c = factsAndAnswer(R.r11.q7);
  assert.ok(claimProblems(c.answer, [c.facts]).some((p) => /基本持平/.test(p.claim) && /周四[^；]* 相差 \d+%/.test(p.fact)));
});

test("写对了的不标：照事实写的高低、持平；门槛数（「都高于 2」）、不知道在比哪一期、只说合计的不判；「本周一路」里的「周一」不算星期一", () => {
  const { facts } = factsAndAnswer(R.r12.q8);
  const ok = ["只有周二、周五高于上上周同日。", "周六、周日都低于上上周。", "每天都高于 2。", "整周 ROAS 低于上上周。", "周五 2.78 比周四高。"];
  for (const t of ok) assert.deepEqual(claimProblems(t, [facts]), [], t);
});

test("重写提醒：逐条写「「…」——实际：…」，提醒本身不算出处（外形和计数提醒一样）", () => {
  const r = claimReminder("zh", [{ claim: "周三、周四、周五都低于上周", fact: "周五 实际更高" }]);
  assert.match(r, /「周三、周四、周五都低于上周」——实际：周五 实际更高/);
  assert.ok(isCountReminder(r));
});
