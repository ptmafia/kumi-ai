/**
 * r15 修复后复测（kumi-research/2026-10-19-r15-修复后复测.md，原文 real-tests/r15/rec/ 与 3008 只读副本里那几轮的工具调用）里的回答类问题，用原文的形状：
 *   1. 两周逐日对比 tw1：上上周的取数到时限停下（周六只取到一部分、周日没取到），整周合计少了约 15,000，服务端照样给了
 *      previous.diff / direction，正文写「上周花费比上上周略高」——任一期没取全时整期不比、缺的那几天不给涨跌，说明里要求回答说比较不完整；
 *   2. 日语：卡片下方的说明（note）和正文写「キャンペーンID oa3sbgdpi3wtwn5lv6vs6 で特定」——卡片说明没进外露核对；正文的重写提醒笼统，
 *      重写后编号原样还在——提醒里点名编号、要求按名字写；
 *   3. 西语排名卡列名是本体中文「广告活动 / 转化价值 / 花费」：界面是中文，按界面语言换叫法的那一步不动——模型声明卡片语言（lang）时按它换；
 *   4. 中文问一份韩语客户表，整段答成韩语：附件内容随消息内联、韩文比中文多——用户消息里带系统的块时，回复语言提醒后附上用户自己打的那几句；
 *   5. 零转化下一步：正文两次照抄隐藏提示里的记忆原文「（用户已定口径：…）」——提示不再把原文当第一句的模板，照抄原文算外露；
 *      花费列大多是「—」：sample: "all" 按值从高到低取前 100，44 个没有转化价值的排在最后、几乎都被截掉——结果里写明怎么一次取到它们。
 */
import test from "node:test";
import assert from "node:assert/strict";

// ---------------------------------------------------------------- 1 两周对比：上一期没取全

const day = (d: string, value: number) => ({ group: { date: d }, value, sourceLabel: "", provenance: {} as never });
// r15 tw1 的花费（上周 10/12–10/18；上上周 10/5–10/11，10/10 只取到一部分、10/11 没取到）
const LAST = [10491.73, 8614.06, 6884.69, 7967.95, 10971.05, 10895.15, 11700.63];
const PREV_GOT = [10953.06, 10938, 11417.99, 13264.5, 8876.16, 11175.74];
const RANGE = { from: "2026-10-12", to: "2026-10-18" };
const PREV_RANGE = { from: "2026-10-05", to: "2026-10-11" };
const addDay = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const tw1 = () => ({
  out: { rows: LAST.map((v, i) => day(addDay(RANGE.from, i), v)), total: { value: 67525.26 }, truncated: false } as never as Parameters<typeof import("../server/ontology/metrics.ts").comparePrevious>[0],
  prev: {
    rows: PREV_GOT.map((v, i) => day(addDay(PREV_RANGE.from, i), v)),
    total: { value: 66625.45 },
    fetched: { truncated: true, coverage: { rows: 600, ratio: 0.71, reason: "deadline" as const, partialDays: ["2026-10-10"], missingDays: ["2026-10-11"] } },
  } as never as Parameters<typeof import("../server/ontology/metrics.ts").comparePrevious>[1],
});

test("r15-1：上一期没取全（tw1）→ 整期不给 diff / direction（incomplete），缺的那两天 previous 为 null、不给涨跌，别的天照常", async () => {
  const { comparePrevious } = await import("../server/ontology/metrics.ts");
  const { out, prev } = tw1();
  comparePrevious(out, prev, { groupBy: ["date"], grain: "day", range: RANGE, prevRange: PREV_RANGE });
  const p = out.previous!;
  assert.equal(p.incomplete, true);
  assert.equal(p.truncated, true);
  assert.equal(p.direction, undefined, "整周不下涨跌结论（原来是 flat，正文据此写「上周略高」）");
  assert.equal(p.diff, undefined);
  assert.deepEqual(p.coverage?.missingDays, ["2026-10-11"]);
  const rows = out.rows;
  assert.equal(rows[5].previous, null, "10/17 对 10/10（只取到一部分）：不给数");
  assert.equal(rows[5].previousIncomplete, "partial");
  assert.equal(rows[5].direction, undefined);
  assert.equal(rows[6].previous, null);
  assert.equal(rows[6].previousIncomplete, "missing");
  assert.equal(rows[6].direction, undefined);
  assert.equal(rows[3].previous, 13264.5);
  assert.equal(rows[3].direction, "down", "取全了的那几天照常比");
  assert.equal(rows[3].previousIncomplete, undefined);
});

test("r15-1：截断却说不出是哪几天 / 不按天分组 / 这一期没取全：每行都不给涨跌、整期不比；两期都取全时照旧", async () => {
  const { comparePrevious } = await import("../server/ontology/metrics.ts");
  {
    const { out, prev } = tw1();
    (prev.fetched as { coverage?: unknown }).coverage = { rows: 600, ratio: null, reason: "budget" };
    comparePrevious(out, prev, { groupBy: ["date"], grain: "day", range: RANGE, prevRange: PREV_RANGE });
    assert.ok(out.rows.every((r) => r.direction === undefined && r.previousIncomplete === "partial"));
    assert.equal(out.previous!.incomplete, true);
  }
  {
    const { out, prev } = tw1();
    (out as { truncated: boolean }).truncated = true;
    prev.fetched.truncated = false;
    comparePrevious(out, prev, { groupBy: ["date"], grain: "day", range: RANGE, prevRange: PREV_RANGE });
    assert.equal(out.previous!.incomplete, true, "这一期没取全也不比整期");
    assert.equal(out.previous!.direction, undefined);
  }
  {
    const { out, prev } = tw1();
    prev.fetched.truncated = false;
    comparePrevious(out, prev, { groupBy: ["date"], grain: "day", range: RANGE, prevRange: PREV_RANGE });
    assert.equal(out.previous!.incomplete, undefined);
    assert.equal(out.previous!.direction, "flat");
    assert.equal(out.rows[3].direction, "down");
  }
});

test("r15-1：说明里写明比较不完整、不说哪期高；卡片引用缺的那几格与整期差值是「没取全」，不是「没有出处」", async () => {
  const { previousNoteForTests } = await import("../server/ontology/tools.ts");
  const { comparePrevious } = await import("../server/ontology/metrics.ts");
  const { resolveCard } = await import("../shared/cards/resolve.ts");
  const { out, prev } = tw1();
  comparePrevious(out, prev, { groupBy: ["date"], grain: "day", range: RANGE, prevRange: PREV_RANGE });
  const res = { ...out, grain: "day" } as never;
  const note = previousNoteForTests(res);
  assert.match(note, /comparison is incomplete/);
  assert.match(note, /previous period was not fully fetched/);
  assert.match(note, /10\/10, 10\/11/);
  assert.match(note, /Don't say which period was higher overall/);
  const full = tw1();
  full.prev.fetched.truncated = false;
  comparePrevious(full.out, full.prev, { groupBy: ["date"], grain: "day", range: RANGE, prevRange: PREV_RANGE });
  assert.doesNotMatch(previousNoteForTests({ ...full.out, grain: "day" } as never), /incomplete/);
  // tw1 的卡片：周日那行、整周那行引用上一期
  const doc = { ...out, metric: { name: "spend" } };
  const lookup = (id: string) => (id === "s2" ? { stepId: "s2", label: "花费", ok: true, value: doc, text: "", metric: { name: "spend", title: "花费" } as never } : undefined);
  const spec = {
    type: "table" as const,
    title: "上周 vs 上上周",
    data: {
      columns: [
        { key: "day", label: "日期", type: "text" },
        { key: "spend", label: "花费（上周）", type: "currency" },
        { key: "prev", label: "花费（上上周同日）", type: "currency" },
        { key: "diff", label: "差额", type: "currency" },
      ],
      rows: [
        { day: "周日 10/18", spend: { $ref: "s2#/rows/6/value" }, prev: { $ref: "s2#/rows/6/previous" }, diff: { $ref: "s2#/rows/6/diff" } },
        { day: "整周", _role: "total", spend: { $ref: "s2#/total/value" }, prev: { $ref: "s2#/previous/total/value" }, diff: { $ref: "s2#/previous/diff" } },
      ],
    },
  };
  const { verification, card } = resolveCard(spec as never, lookup as never);
  assert.deepEqual(verification.unverified, [], JSON.stringify(verification));
  assert.equal(card.gaps?.["data/rows/0/prev"], "missing");
  assert.equal(card.gaps?.["data/rows/1/diff"], "partial");
});

// ---------------------------------------------------------------- 2 日语：内部编号

// r15 p2-ja 第二次 show_card 的参数原样（说明挪到外层之后）
const JA_CARD = {
  type: "table",
  title: "先週のROASワースト3キャンペーン",
  subtitle: "2026-10-12 〜 2026-10-18",
  limit: 3,
  limitQuote: "一番悪かったキャンペーン3つ",
  sources: [{ stepId: "s2", label: "ROAS（平台口径）" }],
  note: "この3つの合計 ROAS は 0.32（費用 US$598.55 に対しコンバージョン価値 US$194.51）。【zt】【大组】（同名・第3個）はキャンペーンID oa3sbgdpi3wtwn5lv6vs6 で特定。比較対象はコンバージョン価値が0でなく費用 US$30 以上の107キャンペーンのみ。",
  data: { columns: [{ key: "campaign", label: "キャンペーン", type: "text" }], rows: [{ campaign: { $ref: "s2#/rows/2/group/campaign/title" } }] },
};
const JA_ANSWER = `先週（2026-10-12〜10-18）でROASが最も悪かったのは【zt】【销量-图文】【fiona】【boots】【商詳】（日予算150）で、ROASは0.29、費用はUS$385.85でした。

上位3つの合計ROASは0.32で、3つ合わせた費用US$598.55に対してコンバージョン価値はUS$194.51にとどまっています。特に【zt】【大组】は同名キャンペーンが複数あるため、キャンペーンID oa3sbgdpi3wtwn5lv6vs6（第3個）で特定しています。停止する場合はIDで照合してください。`;

test("r15-2：卡片下方的说明露了对象编号 → show_card 当场退回（以前只查标题、副标题、data）", async () => {
  const { cardTexts, refuseLeaks } = await import("../server/engine/text-guard.ts");
  assert.ok(cardTexts(JA_CARD).some((t) => t.text === JA_CARD.note && !t.data), "说明按说法核对");
  const tc = { runId: "run_r15_ja_card", userText: "先週ROASが一番悪かったキャンペーン3つは？" } as never;
  assert.throws(() => refuseLeaks(tc, "show_card", "卡片", cardTexts(JA_CARD)), /oa3sbgdpi3wtwn5lv6vs6/);
  assert.doesNotThrow(() => refuseLeaks({ runId: "run_r15_ja_card2", userText: "x" } as never, "show_card", "卡片", cardTexts({ ...JA_CARD, note: "比較対象は107キャンペーン。" })));
});

test("r15-2：正文露了对象编号 → 重写提醒点名这个编号、要求按名字写（以前是笼统的那段，重写后编号还在）；提醒形状被认作隐藏提醒", async () => {
  const { leakCheck } = await import("../server/engine/quality/checks/leak.ts");
  const { isCountReminder, TOOL_REMINDERS, leakReminder } = await import("../shared/run-guard.ts");
  const f = leakCheck.run({ answer: JA_ANSWER, text: JA_ANSWER, tools: new Set(), question: "先週ROASが一番悪かったキャンペーン3つは？", rec: { tc: {} } } as never) as { content: string } | null;
  assert.ok(f);
  assert.match(f!.content, /oa3sbgdpi3wtwn5lv6vs6/);
  assert.match(f!.content, /by its name/);
  assert.ok(isCountReminder(f!.content));
  assert.equal(leakReminder("en", ["compute_metric"]), TOOL_REMINDERS.leak.en, "别的实现细节照旧用固定那段");
  assert.match(leakReminder("zh", ["integration_c5a315a15c9245518057084647bf1441"]), /内部的编号：「integration_/);
});

// ---------------------------------------------------------------- 3 西语卡片列名

test("r15-3：show_card 可以声明卡片的语言（lang）；声明 es 时本体中文列名换成西语叫法，没声明按界面语言", async () => {
  const { parseCardSpec } = await import("../shared/cards/schema.ts");
  const p = parseCardSpec({ type: "table", title: "Campañas con peor ROAS", lang: "es", data: { columns: [{ key: "c", label: "广告活动", type: "text" }], rows: [{ c: "x" }] } });
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.ok && p.spec.lang, "es");
  const { cardLabelLangForTests } = await import("../server/engine/cards/show-card.ts");
  assert.equal(cardLabelLangForTests("es"), "es");
  assert.equal(cardLabelLangForTests("es-MX"), "es");
  assert.equal(cardLabelLangForTests("Spanish please"), null);
  assert.equal(cardLabelLangForTests(undefined), null);
  const { localizeCardLabels } = await import("../shared/cards/localize-labels.ts");
  const card = { type: "table", title: "Campañas con peor ROAS", data: { columns: [{ key: "c", label: "广告活动" }, { key: "v", label: "转化价值" }, { key: "s", label: "花费" }, { key: "r", label: "ROAS" }], rows: [] }, sources: [], actions: [], warnings: [] };
  const dict = { lang: "es", pairs: [["广告活动", "Campaña"], ["转化价值", "Valor de conversión"], ["花费", "Gasto"]] as [string, string][] };
  const out = localizeCardLabels(card as never, "es", dict as never) as unknown as typeof card;
  assert.deepEqual(out.data.columns.map((c) => c.label), ["Campaña", "Valor de conversión", "Gasto", "ROAS"]);
});

// ---------------------------------------------------------------- 4 附件把回复语言带偏

// r15 p6-upload：用户这一轮的话（附件块随消息内联）
const UPLOAD_TEXT = `这个表里的购买金额合计是多少？金额最大的是哪一条？

<attachments>
<file id="up_91ed71165b75e4faf08b" name="고객목록_走查.csv" type="text/csv" size="651" path="/home/user/uploads/고객목록_走查.csv">
고객명,전화번호,주소,구매금액(원),구매일
김민준,***5678,서***,125000,2026-10-01
박지후,***7890,대***,342000,2026-10-03
</file>
</attachments>`;

test("r15-4：用户消息里带着附件块 → 回复语言提醒后附上用户自己打的那几句；没有系统块时提醒原样", async () => {
  const L = await import("../server/engine/language-reminder.ts");
  const r = L.languageReminderFor(UPLOAD_TEXT);
  assert.ok(r.startsWith(L.LANGUAGE_REMINDER));
  assert.match(r, /«这个表里的购买金额合计是多少？金额最大的是哪一条？»/);
  assert.doesNotMatch(r, /고객명|박지후/, "附件内容不进原话");
  assert.equal(L.languageReminderFor("按购买金额从高到低列出前 5 位客户的名字和金额"), L.LANGUAGE_REMINDER);
  assert.equal(L.languageReminderFor(undefined), L.LANGUAGE_REMINDER);
  // Anthropic 请求体：带原话的提醒照样挪到末尾单独成块
  const payload = { messages: [{ role: "user", content: [{ type: "text", text: UPLOAD_TEXT }, { type: "text", text: r, cache_control: { type: "ephemeral" } }] }] };
  const moved = L.moveReminderToTail(payload) as { messages: { content: { text: string; cache_control?: unknown }[] }[] };
  const blocks = moved.messages.at(-1)!.content;
  assert.equal(blocks.at(-1)!.text, r);
  assert.ok(blocks.at(-2)!.cache_control, "缓存断点留在提醒前面");
});

// ---------------------------------------------------------------- 5 零转化下一步

const MEMORY = "用户已定口径：Meta购买转化按全渠道购买，归因窗口为点击后7天/看到后1天，停投提醒线为连续2天ROAS低于1；ROAS本体仅有平台口径（平台自报转化价值÷花费）。";
// r15 p7-zero 正文的第一段原样
const ZERO_TEXT = `有花费、没有任何转化价值的活动在这两周里一共有 44 个；这一条要按你定下的口径来看（${MEMORY}）。我按 Meta 平台自报的转化价值筛了出来，先确认名单；这个名单和你的定义还差一步——它统计的是 Meta 自己归因到的购买，不是全渠道购买。`;

test("r15-5：隐藏提示不再把记忆原文当第一句的模板（以前写「回答第一句写明按记忆里的定义（<原文>）」）", async () => {
  const { memoryDefinitionHint } = await import("../server/engine/intent-hints.ts");
  const rt = { metrics: new Map([["platform_conversion_value", { def: { title: "转化价值（平台口径）", synonyms: ["转化"], description: "各广告平台自报的购买金额合计" } }]]) };
  const hint = memoryDefinitionHint([{ term: "转化", memory: MEMORY, names: ["Meta购买转化", "转化"] }], rt as never);
  assert.equal(hint.split(MEMORY).length - 1, 1, "原文只在「记忆里定义过」那一处出现一次");
  assert.match(hint, /不照抄记忆原文/);
});

test("r15-5：回答整段照抄了提示里的记忆原文 → 外露，按照抄说明那种提醒重写；只用了其中几个词的不算", async () => {
  const { leakCheck, copiedNotes } = await import("../server/engine/quality/checks/leak.ts");
  assert.deepEqual(copiedNotes(ZERO_TEXT, [MEMORY]), [MEMORY]);
  assert.deepEqual(copiedNotes("按你定的口径（Meta 购买转化按全渠道购买，点击后 7 天 / 看到后 1 天归因），这份名单还差一步。", [MEMORY]), []);
  assert.deepEqual(copiedNotes("转化", ["转化"]), [], "太短的不算");
  const rec = { tc: {}, hintedMemories: [MEMORY] };
  const f = leakCheck.run({ answer: ZERO_TEXT, text: ZERO_TEXT, tools: new Set(), question: "把刚才排名时没比的、没有转化价值的 44 个广告活动列出来", rec } as never) as { content: string } | null;
  assert.ok(f, "照抄原文要重写");
  assert.match(f!.content, /instructions to you/);
  assert.ok(f!.content.includes(MEMORY));
  assert.equal(leakCheck.run({ answer: ZERO_TEXT, text: ZERO_TEXT, tools: new Set(), question: "x", rec: { tc: {} } } as never), null, "没有提示过记忆时不认");
});
