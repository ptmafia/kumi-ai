// 「缺数据」与「叫法对不上」两条规则的先后（门槛 C01 / C05）：deepseek C01-2 没算毛利、却先问「用哪套数据 / 哪个口径」，
// sonnet C05-2 按「对不上先问」去问「坑位费」是哪个数——提问之前都没说缺什么、怎么补。
// 规则：先分清是缺数据还是叫法对不上；缺数据先说缺什么、怎么补，再问要不要补；叫法对不上带候选问；两种都有时先说缺什么、怎么补再问。
import test from "node:test";
import assert from "node:assert/strict";
import { KUMI_PROMPT } from "../server/engine/kumi.ts";
import { resolveNote } from "../server/ontology/tools.ts";

test("系统提示词：先分清缺数据还是叫法对不上，缺数据先说缺什么、怎么补再问；叫法对不上带候选问；两种都有先说怎么补", () => {
  assert.match(KUMI_PROMPT, /先分清是哪一种/);
  assert.match(KUMI_PROMPT, /缺数据[^\n]*先直说缺什么[^\n]*怎么补[^\n]*再问要不要/);
  assert.match(KUMI_PROMPT, /叫法对不上[^\n]*ask_user[^\n]*候选/);
  assert.match(KUMI_PROMPT, /两种都有[^\n]*先说缺什么、怎么补/);
  assert.match(KUMI_PROMPT, /没有像样的候选[^\n]*按缺数据/);
  // 原来两条各说各的（「没有就直说怎么补」「对不上先问」）合成一条，不再出现「对不上就先问」而不提怎么补的写法
  assert.equal(KUMI_PROMPT.split("report_ontology_gap").length - 1, 1);
});

test("resolve_entity 没找到：本体里根本没有这类数据时按缺数据处理（先说缺什么、怎么补）", () => {
  const note = resolveNote({ candidates: [], coverage: "none" } as never);
  assert.match(note, /本体里根本没有这类数据/);
  assert.match(note, /先说缺什么、怎么补/);
});

test("先给结论：出卡片、重发卡片前也不写过程话（门槛复跑 H01：「把两个指标合成一张表看更清楚」「上一张卡片…我重发一张」成了回答的第一句）", () => {
  assert.match(KUMI_PROMPT, /出卡片前不写[^\n]*合成一张表/);
  assert.match(KUMI_PROMPT, /被要求重发卡片时只补卡片、不写正文/);
});

test("report_ontology_gap 的结果：本体里确实没有时，回答或提问之前先说缺什么、怎么补（门槛复跑 C05-2：记完缺口直接问「坑位费按哪个口径」）", async () => {
  const { REPORT_GAP_NOTE } = await import("../server/ontology/tools.ts");
  assert.match(REPORT_GAP_NOTE, /回答或提问之前先说缺什么、怎么补/);
});

test("叫法对不上去问之前，也先一句话说清本体里没有这个叫法、最接近的是哪个、都不是的话怎么补（门槛复跑 sonnet C05-2）", () => {
  assert.match(KUMI_PROMPT, /问之前用一句话说清本体里没有这个叫法、最接近的是哪个，都不是的话怎么补/);
});

test("show_card 的数字核对要求重发时写明只重发卡片、不写正文（门槛复跑 sonnet H01-2：「上一张卡片里的数字是我手填的…重发」成了第一句）", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../server/engine/cards/show-card.ts", import.meta.url), "utf8");
  assert.equal(src.split("只重发卡片、不写正文").length - 1, 3, "表格、其他卡片、指标口径三处");
});
