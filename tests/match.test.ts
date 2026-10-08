// 共用匹配函数（shared/match.ts）：归一化、拼音（按需加载、只匹配名称）、日文假名互通、打分排序。
import test from "node:test";
import assert from "node:assert/strict";
import { normalize, matchScore, searchItems, loadPinyin, pinyinReady, wantsPinyin, compareNames, queryTokens, __setPinyinForTest } from "../shared/match.ts";

const names = (xs: { name: string }[]) => xs.map((x) => x.name);
const by = (x: { name: string; description?: string; keywords?: string[] }) => x;

test("normalize：大小写、全角半角、平假名转片假名、去掉空白与常见标点", () => {
  assert.equal(normalize("ＳＥＯ 助手"), "seo助手");
  assert.equal(normalize("Sales-Report_v2"), "salesreportv2");
  assert.equal(normalize("えいぎょう"), normalize("エイギョウ"));
  assert.equal(normalize("「周报」 · 每周！"), "周报每周");
  assert.equal(normalize("ｶﾀｶﾅ"), "カタカナ");
  assert.deepEqual(queryTokens("  销售   周报 "), ["销售", "周报"]);
  assert.deepEqual(queryTokens(" - "), []);
});

test("matchScore：中文——名称完全相同 > 前缀 > 词首 > 包含；名称 > 描述", () => {
  const exact = matchScore("周报", { name: "周报" });
  const prefix = matchScore("周报", { name: "周报助手" });
  const word = matchScore("周报", { name: "销售 周报" });
  const contains = matchScore("周报", { name: "销售周报" });
  const desc = matchScore("周报", { name: "写手", description: "每周写周报" });
  assert.ok(exact > prefix && prefix > word && word > contains && contains > desc && desc > 0, JSON.stringify({ exact, prefix, word, contains, desc }));
  assert.equal(matchScore("日报", { name: "周报助手", description: "每周" }), 0);
  assert.equal(matchScore("", { name: "任何" }), 1);
});

test("matchScore：英文——不区分大小写、全角半角；驼峰与连字符处算词首；多个关键词全部命中才算（AND）", () => {
  assert.ok(matchScore("report", { name: "salesReport" }) > matchScore("port", { name: "salesReport" }));
  assert.ok(matchScore("REP", { name: "sales-report" }) > 0);
  assert.ok(matchScore("ｓｅｏ", { name: "SEO Writer" }) > 0);
  assert.ok(matchScore("seo writer", { name: "SEO Writer" }) > 0);
  assert.equal(matchScore("seo reader", { name: "SEO Writer" }), 0);
  assert.ok(matchScore("seo 每周", { name: "SEO Writer", description: "每周发" }) > 0);
});

test("matchScore：日文——平假名能找到片假名的名称，反过来也行；关键词也参与（邮箱、路径）", () => {
  assert.ok(matchScore("あしすたんと", { name: "営業アシスタント" }) > 0);
  assert.ok(matchScore("サポート", { name: "さぽーと係" }) > 0);
  assert.ok(matchScore("m01@", { name: "成员 1", keywords: ["m01@example.com"] }) > 0);
  assert.ok(matchScore("市场部", { name: "草稿", keywords: ["市场部 / 2026 Q1 / 草稿"] }) > 0);
});

test("searchItems：按得分排序，同分保持原顺序；没命中的去掉；空关键词原样返回", () => {
  const items = [{ name: "销售周报" }, { name: "周报助手" }, { name: "写手", description: "周报" }, { name: "客服" }, { name: "周报" }];
  assert.deepEqual(names(searchItems(items, "周报", by)), ["周报", "周报助手", "销售周报", "写手"]);
  assert.deepEqual(names(searchItems(items, "  ", by)), names(items));
  const same = [{ name: "B 周报" }, { name: "A 周报" }];
  assert.deepEqual(names(searchItems(same, "周报", by)), ["B 周报", "A 周报"]);
});

test("拼音：加载前退回普通匹配（xiaoshou 搜不到中文）；只在关键词有英文字母时才需要加载", () => {
  __setPinyinForTest(null);
  assert.equal(pinyinReady(), false);
  assert.equal(matchScore("xiaoshou", { name: "销售周报" }), 0);
  assert.equal(wantsPinyin("销售"), false);
  assert.equal(wantsPinyin("kf"), true);
  assert.equal(wantsPinyin("ｋｆ"), true);
});

test("拼音：按需加载后，名称的全拼与首字母都能匹配；描述不走拼音；拼音排在名称直接命中之后", async () => {
  __setPinyinForTest(null);
  await loadPinyin();
  assert.equal(pinyinReady(), true);
  assert.ok(matchScore("xiaoshou", { name: "销售周报" }) > 0, "全拼前缀");
  assert.ok(matchScore("zhoubao", { name: "销售周报" }) > 0, "全拼中间的音节");
  assert.ok(matchScore("kfzs", { name: "客服助手" }) > 0, "首字母");
  assert.ok(matchScore("kf", { name: "客服助手 v2" }) > 0);
  assert.ok(matchScore("chongqing", { name: "重庆分公司" }) > 0, "多音字按词组读");
  assert.equal(matchScore("xiaoshou", { name: "写手", description: "销售" }), 0, "描述不匹配拼音");
  const items = [{ name: "客服助手" }, { name: "KF 工具" }];
  assert.deepEqual(names(searchItems(items, "kf", by)), ["KF 工具", "客服助手"]);
});

test("compareNames：中文按拼音序，数字按大小", () => {
  assert.deepEqual(["周报", "安全", "客服"].sort((a, b) => compareNames(a, b)), ["安全", "客服", "周报"]);
  assert.deepEqual(["Agent 10", "Agent 2"].sort((a, b) => compareNames(a, b)), ["Agent 2", "Agent 10"]);
});
