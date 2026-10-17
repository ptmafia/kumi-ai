/**
 * 回答语言交给模型（fix/reply-language）：服务端不再按字符猜用户在用什么语言。
 *   - 系统提示词最前面的「Reply language」规则、每次请求末尾的提醒都是同一段语言无关的英文：
 *     「用用户最近一条消息的语言回答；混合时用主要语言；明确要求某语言时照办」——不再写「用户在用 X」；
 *   - 运行保护给模型的提醒（收尾、重写、补调用……）一律中性英文，不按猜测的语言挑；
 *   - 服务端渲染给人看的文字（口径提问卡、记忆里的偏好、「连接 X」按钮）用界面语言（发送人选的 locale），不看输入是什么字。
 * 不用数据库。
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const L = await import("../server/engine/language-reminder.ts");
const { registerRun } = await import("../server/engine/run-context.ts");

// 10 种写法：西 / 德 / 法 / 葡 / 越 / 印尼 / 韩（带品牌名）/ 泰 / 中英混写 / 日英混写
const ASKS = [
  "¿Cuánto gasté ayer en Meta?",
  "Wie viel haben wir gestern für Meta ausgegeben?",
  "Combien avons-nous dépensé hier sur Meta ?",
  "Quanto gastamos ontem no Meta?",
  "Hôm qua chúng ta đã chi bao nhiêu cho Meta?",
  "Berapa yang kita habiskan untuk Meta kemarin?",
  "Shopify 매출 알려줘",
  "เมื่อวานเราใช้เงินกับ Meta ไปเท่าไหร่",
  "上周 ROAS worst 的 3 个 campaign 是哪些？",
  "先週 ROAS が worst な campaign を 3 つ教えて",
];
// 指定某种语言的旧写法（任何一种出现都算错）
const NAMES_A_LANGUAGE = [/The user writes in English/, /Reply in English/, /Use English from the first line/, /用户在用中文/, /用中文回复/, /ユーザーは日本語/, /日本語で返答/, /用户用(英文|日文)提问/];

const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const textOf = (m: { content?: unknown }) => (Array.isArray(m.content) ? (m.content as { text?: string }[]).map((b) => b.text ?? "").join("\n") : String(m.content ?? ""));

test("系统提示词与末尾提醒：10 种写法都只给语言无关的规则，不指定任何语言；与输入、界面语言无关", () => {
  const now = () => new Date("2026-10-17T03:00:00Z");
  let first: { system: string; tail: string } | null = null;
  for (const locale of ["zh", "en", "ja", null] as const) {
    const hook = L.createLanguageReminderHook(() => ({ locale, timeZone: "Asia/Shanghai" }), now);
    for (const ask of ASKS) {
      const out = hook({ runId: "r", messages: [user(ask)], systemPrompt: "你是助手。" } as never, {} as never) as { messages: { content?: unknown }[]; systemPrompt: string };
      const system = out.systemPrompt;
      const tail = textOf(out.messages.at(-1)!);
      for (const re of NAMES_A_LANGUAGE) {
        assert.doesNotMatch(system, re, `${locale}「${ask}」系统提示词不该指定语言`);
        assert.doesNotMatch(tail, re, `${locale}「${ask}」提醒不该指定语言`);
      }
      assert.ok(system.startsWith(L.LANGUAGE_RULE), "系统提示词开头是语言无关的规则");
      assert.ok(tail.endsWith(L.LANGUAGE_REMINDER), "末尾是语言无关的提醒");
      first ??= { system, tail: tail.slice(ask.length) };
      assert.equal(system, first.system, "规则与今天一节不随输入 / 界面语言变");
      assert.equal(tail.slice(ask.length), first.tail);
    }
  }
  assert.match(L.LANGUAGE_RULE, /language of the user's (most recent|latest) message/);
  assert.match(L.LANGUAGE_RULE, /mixes languages, use the language its grammar is written in/);
  assert.match(L.LANGUAGE_RULE, /If the user asks for a language, use it/);
});

test("durable：beforeRequest 同样不按输入挑语言（requestLanguage 已去掉）", async () => {
  const P = await import("../server/engine/durable/prompt.ts");
  assert.equal((P as Record<string, unknown>).requestLanguage, undefined);
  for (const ask of ASKS) {
    const msgs = [{ role: "system", content: "你是助手。", timestamp: 0 }, { ...user(ask), timestamp: 1 }] as never;
    const out = P.appendRequestTail(P.withSystemPreamble(msgs, L.systemPreamble(new Date("2026-10-17T03:00:00Z"), "Asia/Shanghai")), L.LANGUAGE_REMINDER) as { content?: unknown }[];
    const system = textOf(out[0]);
    for (const re of NAMES_A_LANGUAGE) assert.doesNotMatch(system + textOf(out.at(-1)!), re, ask);
  }
});

test("运行保护：收尾 / 补调用的提醒不按猜测的语言挑——西语、韩语、泰语、日英混写都给同一段中性英文", async () => {
  const G = await import("../server/engine/loop-guard.ts");
  const { LOOP_REMINDERS } = await import("../shared/run-guard.ts");
  const transform = G.createLoopGuardTransform();
  const seen = new Set<string>();
  for (const [i, ask] of ASKS.entries()) {
    for (const locale of ["zh", "ja"] as const) {
      const runId = `run_lang_${i}_${locale}`;
      const rec = { runId, locale } as never as Parameters<typeof G.guardOf>[0];
      const off = registerRun(rec);
      try {
        const st = G.guardOf(rec);
        st.phase = "final";
        st.wrapUp = "max_turns";
        const out = (await transform({ runId, messages: [user(ask)] } as never, {} as never)) as { messages: { content?: unknown }[] } | undefined;
        const tail = textOf(out!.messages.at(-1)!);
        assert.ok(tail.includes(LOOP_REMINDERS.finalLimit.en), `${locale}「${ask}」收到中性英文的收尾提醒：${tail}`);
        assert.ok(!tail.includes(LOOP_REMINDERS.finalLimit.zh) && !tail.includes(LOOP_REMINDERS.finalLimit.ja), `${locale}「${ask}」不按猜测 / 界面语言挑提醒`);
        // 提醒后附着用户原文（withLanguageAnchor），去掉它之后各写法一模一样
        const { stripLanguageAnchor } = await import("../shared/run-guard.ts");
        assert.ok(tail.includes(`«${ask}»`), "附上用户原文");
        seen.add(stripLanguageAnchor(tail.slice(ask.length)));
      } finally {
        off();
      }
    }
  }
  assert.equal(seen.size, 1, "所有写法收到的提醒一模一样");
  assert.match(LOOP_REMINDERS.finalLimit.en, /user's language/, "提醒里要求按用户的语言写给用户");
});

test("服务端渲染给人看的文字按界面语言：basis 的语言只看发送人的 locale，不看输入的字", async () => {
  const { basisLang } = await import("../server/ontology/basis.ts");
  for (const [locale, want] of [["ja", "ja"], ["en", "en"], ["zh", "zh"], [undefined, "zh"]] as const) {
    const runId = `run_basis_${locale}`;
    const off = registerRun({ runId, locale } as never);
    try {
      for (const ask of [...ASKS, "Show me last week's spend", "昨天花了多少", "昨日の広告費"]) assert.equal(await basisLang({ userText: ask, runId } as never), want, `${locale}「${ask}」`);
    } finally {
      off();
    }
  }
});

test("会话详情不再按猜测的语言藏「调用工具前的那句说明」（wrongLanguageNarration / utteranceLanguage 已去掉）", async () => {
  const R = await import("../server/engine/durable/read.ts");
  assert.equal((R as Record<string, unknown>).wrongLanguageNarration, undefined);
  assert.equal((R as Record<string, unknown>).utteranceLanguage, undefined);
  assert.equal((L as Record<string, unknown>).detectLanguage, undefined, "服务端不再有按字符猜回复语言的函数");
  assert.equal((L as Record<string, unknown>).messagesLanguage, undefined);
});

test("本体中文名的说明语言无关：不写「用户用英文 / 日文提问」，界面语言只决定参考译名用英文还是日文", async () => {
  const { foreignReplyNamesNote } = await import("../shared/ontology/term-dictionary.ts");
  const bare = foreignReplyNamesNote([], "zh");
  const en = foreignReplyNamesNote([["花费", "Spend"]], "en");
  const ja = foreignReplyNamesNote([["花费", "広告費"]], "ja");
  for (const s of [bare, en, ja]) {
    for (const re of NAMES_A_LANGUAGE) assert.doesNotMatch(s, re);
    assert.match(s, /When your reply is not in Chinese/);
  }
  assert.match(en, /English names for reference: 花费 → Spend/);
  assert.match(ja, /Japanese names for reference: 花费 → 広告費/);
});

test("确认卡批准后的续轮提醒（WP2）：提醒后附上用户自己最近一条话的原文，照它的语言写；附了原文照样认得出是提醒、不当成用户的话", async () => {
  const { withLanguageAnchor, TOOL_REMINDERS } = await import("../shared/run-guard.ts");
  const RS = await import("../server/engine/durable/run-state.ts");
  const G = await import("../server/engine/loop-guard.ts");
  const ask = "春季拉新 A のキャンペーンを一時停止して";
  const nudge = withLanguageAnchor(TOOL_REMINDERS.leak.en, `${ask}\n\n<references>\n<ref>中文资料</ref>\n</references>${L.LANGUAGE_REMINDER}`);
  assert.ok(nudge.startsWith(TOOL_REMINDERS.leak.en));
  assert.match(nudge, /The user's own latest message — write in its language: «春季拉新 A のキャンペーンを一時停止して»\)$/, "原文去掉引用块与回复语言提醒");
  for (const re of NAMES_A_LANGUAGE) assert.doesNotMatch(nudge, re);
  assert.ok(RS.isNudgeText(nudge) && RS.isRewriteNudgeText(nudge), "认得出是重写提醒");
  assert.equal(G.userQuestion([user(ask), { role: "assistant", content: [{ type: "text", text: "ok" }] }, user(nudge)] as never), ask, "提醒不当成用户的话");
  assert.equal(withLanguageAnchor("x", ""), "x", "没有用户原文时不附");
  // 运行保护的续轮提醒（askNudgeFor）带上原文：说要提问却没调 ask_user
  const rec = { runId: "run_anchor", tc: { labels: new Map([["ask_user", "x"]]), approvalPolicy: new Map(), showCard: true, askUser: "on" }, locale: "zh" } as never as Parameters<typeof G.guardOf>[0];
  G.guardOf(rec).question = "¿Cuánto gasté ayer en Meta?";
  const n = G.askNudgeFor(rec, [{ role: "assistant", content: [{ type: "text", text: "I need a few details first, so I will ask you with a form." }], stopReason: "stop" }] as never);
  assert.equal(n?.kind, "ask");
  assert.match(n!.content, /«¿Cuánto gasté ayer en Meta\?»\)$/);
  assert.ok(RS.isNudgeText(n!.content));
});

test("确认卡允许、执行成功后的结果前加一句：按用户的语言告诉他结果，附他自己最近一条话（WP2：批准后回答切成中文）", async () => {
  const { approvedResultNote, APPROVED_RESULT_NOTE } = await import("../shared/run-guard.ts");
  const n = approvedResultNote("Pause the campaign 春季拉新 A {x}");
  assert.ok(n.startsWith(APPROVED_RESULT_NOTE));
  assert.match(n, /«Pause the campaign 春季拉新 A x»\)$/, "附原文（去掉花括号，不干扰后面 JSON 的解析）");
  for (const re of NAMES_A_LANGUAGE) assert.doesNotMatch(n, re);
  assert.equal(approvedResultNote(undefined), APPROVED_RESULT_NOTE);
});
