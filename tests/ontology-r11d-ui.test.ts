// 真实模型走查 11 严重 3、8（界面逻辑）：自动规则卡写「上一版」、费用上限一句话、试跑没通过时确认按钮禁用；
// 负责人确认卡写「会归给谁」（每位成员几个、没有负责人的几个）与对不上的店长。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { costLine, quotaLine } from "../src/features/cards/bodies/ontologyRuleModel.ts";
import { OntologyRuleView } from "../src/features/cards/bodies/OntologyRule.tsx";
import { ownerAssignLine, ownerUnmatchedLine } from "../src/features/cards/bodies/ontologyChangesModel.ts";
import { summarizeApproval } from "../src/features/conversation/approvalSummary.ts";
import type { RulePreviewData } from "../shared/ontology/rules.ts";
import type { PreviewView } from "../shared/cards/types.ts";

const sentence = (n: number) => ({ message: "{text}", params: { text: `当出现单客成本连续 ${n} 天高于 50 的门店时，通知我。` } });
const preview: RulePreviewData = {
  op: "create",
  ontology: { id: "o1", name: "门店活动" },
  title: "单客成本连续 3 天高于 50",
  sentence: sentence(3),
  knobs: [],
  backtest: { days: 30, count: 0, fires: [] },
  current: { count: 0, titles: [], truncated: false },
  recipients: { canOthers: true, owner: false, hasOwner: false },
  agent: { id: "a1", name: "门店活动助手", on: false, perDay: 3, ask: "" },
  sources: { native: true },
  quota: { perRule: 3, workspace: 20 },
};
const plain = (data: RulePreviewData, args: Record<string, unknown> = {}) => renderToStaticMarkup(h(OntologyRuleView, { data, args, editing: false, onArgs: () => {} })).replace(/<[^>]+>/g, "");

test("自动规则卡：费用上限一句话（没打开分析也写）；打开后写这条规则和整个工作空间每天的上限", () => {
  assert.equal(quotaLine(preview.quota), "没有请 Agent 分析，不花模型费用；要是打开，这条规则每天最多分析 3 次（整个工作空间每天合计最多 20 次）");
  assert.match(plain(preview), /这条规则每天最多分析 3 次/);
  assert.equal(costLine(preview.agent!, preview.quota), "请「门店活动助手」分析：这条规则每天最多 3 次（整个工作空间每天合计最多 20 次），按 Agent 的模型计费，记在你名下");
  const on = plain(preview, { then: [{ notify: ["creator"] }, { agent: "a1", ask: "看看" }] });
  assert.match(on, /整个工作空间每天合计最多 20 次），按 Agent 的模型计费/);
  assert.doesNotMatch(on, /不花模型费用/);
});

test("自动规则卡：同一个对话里条件变了，写「上一版」（划掉）；一样时不写", () => {
  assert.match(plain({ ...preview, sentence: sentence(7), previous: sentence(3) }), /上一版：当出现单客成本连续 3 天高于 50/);
  assert.doesNotMatch(plain(preview), /上一版/);
});

test("试跑没通过：摘要标成不能确认（按钮禁用、写原因）；通过时没有", () => {
  const view = (data: Partial<RulePreviewData>): PreviewView => ({ component: "ontology_rule", data: { ...preview, ...data } as never, impact: [], editable: [], schema: {}, fields: {}, warnings: [] });
  const failed = { message: "试跑没能完成：{reason}", params: { reason: "「单客成本」不能按「门店活动」分组" } };
  const s = summarizeApproval("create_rule", {}, [], view({ backtest: { failed }, blocked: failed }));
  assert.match(s!.blocked ?? "", /试跑没通过，不能开始运行/);
  assert.equal(summarizeApproval("create_rule", {}, [], view({}))!.blocked, undefined);
});

test("负责人确认卡：会归给谁（每位成员几个、没有负责人的几个与前几个）、对不上的店长", () => {
  assert.equal(
    ownerAssignLine({ assign: [{ name: "王丽", count: 2 }, { name: "陈强", count: 1 }], none: 6, noneSample: ["海淀店", "朝阳店"] }),
    "改完以后：王丽 2 个、陈强 1 个；没有负责人的 6 个：海淀店、朝阳店……",
  );
  assert.equal(ownerAssignLine({ assign: [{ name: "王丽", count: 2 }], none: 0, noneSample: [] }), "改完以后：王丽 2 个");
  assert.equal(ownerAssignLine({ assign: [], none: 2, noneSample: ["海淀店", "朝阳店"] }), "改完以后：没有负责人的 2 个：海淀店、朝阳店");
  assert.equal(ownerAssignLine({}), "");
  assert.equal(ownerUnmatchedLine({ unmatched: [{ value: "张伟", count: 2 }, { value: "李娜", count: 1 }] }), "这些对不上工作空间里的成员（没有这个人或重名），确认后先没有负责人，可以逐个手动指定：张伟（2 个）、李娜");
  assert.equal(ownerUnmatchedLine({ unmatched: [] }), "");
});

test("运行身份：改别人的规则时确认卡写「保存后将改为以你的身份运行」；在卡上修改时写条件句；自己的、只改时间的不写", () => {
  const upd = { ...preview, op: "update" as const };
  assert.match(plain({ ...upd, runAs: { fromName: "林夏", switches: true } }), /保存后将改为以你的身份运行，原创建者会收到通知（现在以「林夏」的身份运行）/);
  assert.doesNotMatch(plain({ ...upd, runAs: { fromName: "林夏", switches: false } }), /以你的身份运行/);
  const editing = renderToStaticMarkup(h(OntologyRuleView, { data: { ...upd, runAs: { fromName: "林夏", switches: false } }, args: {}, editing: true, onArgs: () => {} })).replace(/<[^>]+>/g, "");
  assert.match(editing, /改了条件、提醒谁或分析的话，保存后将改为以你的身份运行/);
  assert.doesNotMatch(plain(upd), /以你的身份运行/);
});
