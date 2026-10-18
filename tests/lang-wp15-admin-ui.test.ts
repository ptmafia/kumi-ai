// WP15 · 平台管理「回答质量」（只读）：一行一项检查、一列一天，格子是命中率，悬停给次数；试运行单独标；没有回答 / 没有拦下时有空状态。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHECK_LABEL, QualityTable, qualityRows, rateText, type Daily } from "../src/features/settings/quality/AnswerQualityPage.tsx";
import { RULE_CHECKS, RETRY_CHECKS } from "../server/engine/quality/pipeline.ts";
import { JUDGED_CHECKS } from "../server/engine/quality/checks/judged.ts";
import { documentTitle, routeTitleName } from "../src/app/pageTitle.ts";
import { parseHash, toHash } from "../src/app/routes.ts";

const data: Daily = {
  days: ["2026-10-16", "2026-10-17", "2026-10-18"],
  rows: [
    { checkId: "*", action: "checked", counts: [200, 0, 400] },
    { checkId: "leak", action: "hit", counts: [2, 0, 1] },
    { checkId: "leak_judged", action: "shadow", counts: [0, 0, 6] },
    { checkId: "ungrounded", action: "miss", counts: [5, 0, 5] },
  ],
};

test("每项检查都有给人看的名字（管线里新加检查时要补上）", () => {
  for (const c of [...RULE_CHECKS, ...RETRY_CHECKS, ...JUDGED_CHECKS]) assert.ok(CHECK_LABEL[c.id], c.id);
});

test("命中率：一位小数；这天没有回答是「—」；行按次数从高到低，判定没问题（miss）不显示", () => {
  assert.equal(rateText(1, 400), "0.3%");
  assert.equal(rateText(0, 0), "—");
  assert.deepEqual(qualityRows(data).map((r) => `${r.checkId}:${r.action}`), ["leak_judged:shadow", "leak:hit"]);
  const html = renderToStaticMarkup(h(QualityTable, { data }));
  assert.match(html, /写了给系统看的话/);
  assert.match(html, /试运行/);
  assert.match(html, /1\.5%/);
  assert.match(html, /6 次 \/ 400 条回答/);
});

test("空状态：这段时间没有回答；有回答但没有拦下", () => {
  assert.match(renderToStaticMarkup(h(QualityTable, { data: { days: data.days, rows: [] } })), /这段时间还没有回答/);
  assert.match(renderToStaticMarkup(h(QualityTable, { data: { days: data.days, rows: [data.rows[0]] } })), /这段时间没有回答被拦下/);
});

test("路由 #/quality 与页面标题", () => {
  assert.equal(toHash({ name: "quality" }), "#/quality");
  assert.deepEqual(parseHash("#/quality"), { name: "quality" });
  assert.equal(documentTitle(routeTitleName({ name: "quality" }, { recentSessions: [], activeSessions: [], resources: [] } as never)), "回答质量 · Kumi");
});
