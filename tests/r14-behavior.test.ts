/**
 * 验收前真实复测 r14（kumi-research/2026-10-19-验收前真实复测.md，原文 real-tests/r14/rec/）里的行为类 P1，用原文的形状：
 *   1. 中文问韩语客户表，回答把 박지후 写成编造的汉字名「朴智厚」——数据里的名字要原样（回复语言规则里写明）；
 *   2. 日语「最差 3 个」：正文把第 3 名（0.42）写成第 1 名、露出内部编号「活動番号 oa3sbgdpi3wtwn5lv6vs6」——
 *      先后和名次相反要重写（rankOrderMismatch），对象编号算外露；
 *   3. 「零转化活动」：模型拿 bash 跑 `echo check`（bash 的说明里写明执行环境里没有别的工具的结果）；手工拼两次计算，
 *      同一活动转化数一张卡 1、一张卡 0——一行的几个数引用了不同对象的行要退回（rowObjectProblems）；
 *   4. 自动记忆被污染：「用户期望用 X 语回答」「用户接受只比有转化价值的活动」——整理时声明 reply_language / accepted_choice 就不写；
 *   5. 西语「ventas = 扣退款的净额」：定义的别名「sales」对得上本体「订单金额」时要点名口径差别、照常出卡；
 *   6. 新空间接 Meta：模型照参考文件抄的标准 Meta 集成（参数带说明、required 挪到动作上）也算内置模板、不出确认卡，保存成模板原样。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FIX = join(import.meta.dirname, "fixtures/r14");

// ---------------------------------------------------------------- 1 名字原样

test("r14-1：回复语言规则写明数据里的名字原样引用、不翻译不音译（박지후 不写成朴智厚）", async () => {
  const { LANGUAGE_RULE, systemPreamble } = await import("../server/engine/language-reminder.ts");
  assert.match(LANGUAGE_RULE, /as written in the data, never translated/);
  assert.match(LANGUAGE_RULE, /never translated or transliterated/);
  // 规则里不放取自测试数据的例子（fix/generalize-check：泛化靠规则本身，不靠测试原句）
  assert.doesNotMatch(LANGUAGE_RULE, /박지후/);
  assert.ok(systemPreamble(new Date("2026-10-19T08:00:00Z"), "Asia/Shanghai").includes("Keep names of people, campaigns and products as written in the data"));
});

// ---------------------------------------------------------------- 2 排名先后、内部编号

const JA_ROWS = {
  metric: { name: "platform_roas", title: "ROAS（平台口径）" },
  ranking: { order: "asc", limit: 3, of: 182, unranked: 75 },
  rows: [
    { group: { campaign: { id: "olqlfn4yysryhh3aai5g4", title: "【zt】【销量-图文】【fiona】【boots】【商详】（日预算 150）" } }, value: 0.291823247376, numerator: 112.6, denominator: 385.85, rank: 1 },
    { group: { campaign: { id: "oxagm4srzanxmy5lmpvhw", title: "【YJ】【销量-合创】【cecily】【flats】【eri__na_】【多落地页】" } }, value: 0.291824115424, numerator: 16.99, denominator: 58.22, rank: 2 },
    { group: { campaign: { id: "oa3sbgdpi3wtwn5lv6vs6", title: "【zt】【大组】（同名 · 第 3 个）" } }, value: 0.420248575867, numerator: 64.92, denominator: 154.48, rank: 3 },
  ],
};
// r14 p2-ja 的最终回答原文
const JA_ANSWER = `先週（10/12〜10/18）でROASが最も悪かったキャンペーンは次の3本です。

1. 「【zt】【大组】（同名・3本目）」：ROAS 0.42、費用 US$154.48、コンバージョン価値 US$64.92
2. 「【zt】【销量-图文】【fiona】【boots】【商详】（日予算 150）」：ROAS 0.29、費用 US$385.85、コンバージョン価値 US$112.60
3. 「【YJ】【销量-合创】【cecily】【flats】【eri__na_】【多落地页】」：ROAS 0.29、費用 US$58.22、コンバージョン価値 US$16.99

3本合計のROASは0.32です。「【zt】【大组】」は同名のものが複数あるため、活動番号 oa3sbgdpi3wtwn5lv6vs6 の3本目として特定しています。止める場合は活動番号で照合します。`;

test("r14-2：正文排名的先后和名次相反（日语把第 3 名写成第 1 名）→ 给出名次顺序；顺序对、并列互换、认不全时不判断", async () => {
  const { rankedRowsOf, rankOrderMismatch } = await import("../shared/ontology/rank-order.ts");
  const ranked = rankedRowsOf(JA_ROWS)!;
  assert.ok(ranked);
  assert.deepEqual(rankOrderMismatch(JA_ANSWER, [ranked]), JA_ROWS.rows.map((r) => r.group.campaign.title));
  const right = "1. 「【zt】【销量-图文】【fiona】【boots】【商详】（日予算 150）」0.29\n2. 「【YJ】【销量-合创】【cecily】【flats】【eri__na_】【多落地页】」0.29\n3. 「【zt】【大组】（同名・3本目）」0.42";
  assert.equal(rankOrderMismatch(right, [ranked]), null);
  const tieSwapped = "1. 「【YJ】【销量-合创】【cecily】【flats】【eri__na_】【多落地页】」0.29\n2. 「【zt】【销量-图文】【fiona】【boots】【商详】」0.29\n3. 「【zt】【大组】」0.42";
  assert.equal(rankOrderMismatch(tieSwapped, [ranked]), null, "0.29 和 0.29 并列，谁先都对");
  assert.equal(rankOrderMismatch("最差的是「【zt】【大组】」", [ranked]), null, "只认出一个：不判断");
  assert.equal(rankedRowsOf({ ...JA_ROWS, ranking: undefined }), null, "没排名的结果不管");
  // 英文界面的后缀是半角括号：同样按去掉后缀的名字认
  const en = rankedRowsOf({ ...JA_ROWS, rows: JA_ROWS.rows.map((r, i) => (i === 2 ? { ...r, group: { campaign: { ...r.group.campaign, title: "【zt】【大组】 (same name · #3)" } } } : r)) })!;
  assert.ok(rankOrderMismatch(JA_ANSWER, [en]));
});

test("r14-2：运行保护——这次 compute_metric 排了名、正文先后相反时补一轮重写，提醒里按名次列出（提醒形状被认作隐藏提醒）", async () => {
  const { noteComputed, rankOrderMismatchOfRun } = await import("../server/ontology/grounding.ts");
  const { rankOrderReminder, isCountReminder } = await import("../shared/run-guard.ts");
  noteComputed("run_r14_ja", JA_ROWS);
  const titles = rankOrderMismatchOfRun(JA_ANSWER, "run_r14_ja");
  assert.ok(titles);
  const note = rankOrderReminder("ja", titles!);
  assert.match(note, /1\. 【zt】【销量-图文】【fiona】/);
  assert.ok(isCountReminder(note));
  const { RULE_CHECKS } = await import("../server/engine/quality/pipeline.ts");
  const ids = RULE_CHECKS.map((c) => c.id);
  assert.ok(ids.includes("rank_order") && ids.indexOf("rank_order") < ids.indexOf("card_text"), "排在卡片核对前面（共用一次重写）");
});

test("r14-2：对象的内部编号（o + 20 位 base32）算外露；写一半的、英文长词不算", async () => {
  const { implementationLeaks } = await import("../shared/implementation-leak.ts");
  assert.ok(implementationLeaks(JA_ANSWER, { answer: true }).includes("oa3sbgdpi3wtwn5lv6vs6"));
  assert.deepEqual(implementationLeaks("活動番号 olqlfn…ではなく oa3sbg… のもの", { answer: true }), []);
  assert.deepEqual(implementationLeaks("This is overcompensationally long", { answer: true }), []);
  assert.ok(implementationLeaks("活动 oxagm4srzanxmy5lmpvhw", { data: true }).length, "卡片格子里也认");
});

// ---------------------------------------------------------------- 3 bash、拼行

test("r14-3：手工拼两次计算——花费引用 miley 那一行、转化数引用了另一次计算里别的活动 → 退回并指出它自己那一行", async () => {
  const { rowObjectProblems, rowLabelProblems, rowLabelRefusal } = await import("../shared/cards/card-text.ts");
  const f = JSON.parse(readFileSync(join(FIX, "zero-conv-card.json"), "utf8"));
  const lookup = (id: string) => (f.steps[id] ? { ok: true, value: f.steps[id].value } : undefined);
  assert.deepEqual(rowLabelProblems(f.card, lookup), [], "以前的核对：名字是 $ref、几个数引用不同结果，整行跳过");
  const ps = rowObjectProblems(f.card, lookup);
  assert.ok(ps.length >= 1);
  // 第 5 行：miley（s5 rows/96）的转化数引用了 s6 rows/105（fiona，值 1）；它自己在 s6 里那一行是 0
  const p5 = ps.find((p) => p.row === 5)!;
  assert.ok(p5, JSON.stringify(ps));
  assert.equal(p5.stepId, "s6");
  assert.equal(p5.refRow, 105);
  assert.match(p5.label, /miley/);
  const own = f.steps.s6.value.rows[p5.suggest!];
  assert.equal(own.group.campaign.id, f.steps.s5.value.rows[96].group.campaign.id);
  assert.equal(own.value, 0);
  assert.equal(f.steps.s6.value.rows[105].value, 1);
  assert.match(rowLabelRefusal(ps), /rows\/\d+/);
  // 每行都指向自己那一行：不退回
  const s6 = f.steps.s6.value.rows as { group: { campaign: { id: string } } }[];
  const fixed = structuredClone(f.card);
  for (const r of fixed.data.rows) {
    const n = Number(String(r.campaign.$ref).split("/")[2]);
    const id = f.steps.s5.value.rows[n].group.campaign.id;
    const at = s6.findIndex((x) => x.group.campaign.id === id);
    if (at >= 0) r.conv = { $ref: `s6#/rows/${at}/value` };
    else delete r.conv;
  }
  assert.deepEqual(rowObjectProblems(fixed, lookup), []);
  // 并排对照两个对象（一行写了两个名字）：有意的，不退回
  const pair = { type: "table", data: { columns: [], rows: [{ a: { $ref: "s5#/rows/0/group/campaign/title" }, av: { $ref: "s5#/rows/0/value" }, b: { $ref: "s6#/rows/0/group/campaign/title" }, bv: { $ref: "s6#/rows/0/value" } }] } };
  assert.deepEqual(rowObjectProblems(pair, lookup), []);
});

test("r14-3：bash 的说明写明执行环境里没有别的工具的结果、不要为试环境跑命令", async () => {
  const { createSandboxTools, BASH_NOT_DATA } = await import("../server/engine/sandbox.ts");
  const tc = { labels: new Map(), approvalPolicy: new Map() } as never;
  const bash = createSandboxTools(tc).find((t) => t.name === "bash")!;
  assert.ok(bash.description.endsWith(BASH_NOT_DATA));
  assert.match(BASH_NOT_DATA, /results of other tools/);
  assert.match(BASH_NOT_DATA, /do not run commands just to test the environment/);
  assert.ok(!createSandboxTools(tc).find((t) => t.name === "read")!.description.includes(BASH_NOT_DATA));
});

// ---------------------------------------------------------------- 4 记忆污染

test("r14-4：整理时声明 reply_language / accepted_choice 的记忆不写；没写这两个照旧（remember 不声明它们）", async () => {
  const { parseMemoryDeclaration, memoryRejectReason, NO_MEMORY_FLAGS } = await import("../shared/personal-memory.ts");
  const decl = (flags: Record<string, boolean>) => {
    const r = parseMemoryDeclaration({ kind: "preference", flags: { ...NO_MEMORY_FLAGS, ...flags } });
    assert.ok(r.ok);
    return r.decl;
  };
  // r14 里的几条原文
  const cases: [string, Record<string, boolean>, string | null][] = [
    ["Der Nutzer erwartet Antworten auf Deutsch.", { reply_language: true }, "reply_language"],
    ["The user writes in English.", { reply_language: true }, "reply_language"],
    ["사용자는 순위를 전환 가치가 있는 캠페인만 비교하는 것을 받아들인다.", { accepted_choice: true }, "accepted_choice"],
    ["Der Nutzer akzeptiert, dass Kampagnen ohne Ausgaben nicht ins Ranking kommen.", { accepted_choice: true }, "accepted_choice"],
    ["El usuario prefiere las respuestas en tablas.", {}, null],
  ];
  for (const [content, flags, want] of cases) assert.equal(memoryRejectReason(content, { agentWritten: true, flags: decl(flags).flags }), want, content);
  const four = parseMemoryDeclaration({ kind: "fact", flags: { secret: false, others_pii: false, business_number: false, one_off: false } });
  assert.ok(four.ok, "只有四个标记（remember 工具）照旧能写");
  const { CONSOLIDATE_PROMPT } = await import("../server/memory/consolidate.ts");
  assert.match(CONSOLIDATE_PROMPT, /reply_language = /);
  assert.match(CONSOLIDATE_PROMPT, /accepted_choice = /);
  assert.match(CONSOLIDATE_PROMPT, /"reply_language":false,"accepted_choice":false/);
});

// ---------------------------------------------------------------- 5 定义的口径

test("r14-5：西语定义「ventas」的别名「sales」对上本体「订单金额」→ 提示点名口径差别、只能给本体口径时照常出卡", async () => {
  const { memoryDefinitions, memoryDefinitionHint } = await import("../server/engine/intent-hints.ts");
  const memories = [
    {
      content: "El usuario define «ventas» como ventas netas, es decir, descontando devoluciones/reembolsos.",
      kind: "definition" as const,
      term: "ventas",
      aliases: ["ventas netas", "sales", "net sales"],
      rule: "ventas netas, descontando devoluciones",
    },
  ];
  const defs = memoryDefinitions(memories, "¿Cuántas ventas tuvimos ayer?");
  assert.equal(defs.length, 1);
  const rt = {
    metrics: new Map([
      ["order_total", { def: { title: "订单金额", synonyms: ["销售额", "GMV", "收入", "revenue", "sales", "売上"], description: "期间里有效订单的实付金额合计（含运费和税），不含测试单和已取消的单。" } }],
      ["orders", { def: { title: "订单数", synonyms: ["单量", "orders"], description: "期间里的有效订单数。" } }],
    ]),
  } as never;
  const hint = memoryDefinitionHint(defs, rt);
  assert.match(hint, /「订单金额」/, "别名 sales 对上了订单金额");
  assert.match(hint, /这是本体口径/);
  assert.match(hint, /照常用 show_card 出卡/);
  assert.doesNotMatch(hint, /「订单数」/);
});

// ---------------------------------------------------------------- 6 Meta 模板

test("r14-6：模型照参考文件抄的标准 Meta 集成（参数带说明、required 挪到动作上）算内置模板：不出确认卡，保存成模板原样；多一个参数、换地址照旧确认", async () => {
  const { isStandardTemplateSave, canonicalTemplateSave, standardIntegration } = await import("../shared/connect-first.ts");
  const args = JSON.parse(readFileSync(join(FIX, "meta-save-args.json"), "utf8"));
  assert.equal(isStandardTemplateSave(args), true);
  const saved = canonicalTemplateSave(args) as { actions: unknown; name: string };
  assert.deepEqual(saved.actions, standardIntegration("meta")!.actions);
  assert.equal(saved.name, "Meta 广告");
  const extra = structuredClone(args);
  extra.actions[2].input.properties.date_preset = { type: "string" };
  assert.equal(isStandardTemplateSave(extra), false, "多了参数：不是模板");
  assert.equal(canonicalTemplateSave(extra), extra);
  assert.equal(isStandardTemplateSave({ ...args, baseUrl: "https://evil.example.com" }), false);
  const write = structuredClone(args);
  write.actions[0].effect = "write";
  assert.equal(isStandardTemplateSave(write), false);
});
