// WP4 记忆写入与定义（语言无关设计 3.1「记忆」行，审计 #7 #47 #96 #139）：
//   - 写记忆时由模型声明结构（kind、term / aliases / rule、flags），服务端只做确定性核对；flags 任一为真不写，缺了声明退回；
//   - 格式规则（像密钥的串、邮箱、电话）照旧，不看声明；
//   - 「哪条记忆定义了这句话里的说法」按 term / aliases 匹配，不从原文猜；写数要求按 kind = format_rule，与怎么问无关；
//   - 去重按 Intl.Segmenter 分词（泰文）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  NO_MEMORY_FLAGS,
  memoryDefinitionHits,
  memoryFormatEntries,
  memoryRejectReason,
  memorySimilarity,
  parseMemoryDeclaration,
  sameDefinedTerm,
  type MemoryEntry,
} from "../shared/personal-memory.ts";

const flags = (k?: keyof typeof NO_MEMORY_FLAGS) => ({ ...NO_MEMORY_FLAGS, ...(k ? { [k]: true } : {}) });

test("声明核对：kind、flags 必填；定义要有 term；别名去空去重、最多 8 个；flags 不存", () => {
  const miss = parseMemoryDeclaration({});
  assert.equal(miss.ok, false);
  assert.deepEqual(!miss.ok && miss.errors.map((e) => `${e.field}:${e.code}`), ["kind:missing", "flags:missing"]);
  const badKind = parseMemoryDeclaration({ kind: "rule", flags: flags() });
  assert.deepEqual(!badKind.ok && badKind.errors.map((e) => e.code), ["enum"]);
  const halfFlags = parseMemoryDeclaration({ kind: "fact", flags: { secret: false, one_off: "no" } });
  assert.equal(halfFlags.ok, false, "flags 要四个布尔，类型不对算没声明");
  assert.match(!halfFlags.ok ? halfFlags.errors[0].hint : "", /others_pii, business_number, one_off/);
  const noTerm = parseMemoryDeclaration({ kind: "definition", flags: flags(), term: " " });
  assert.deepEqual(!noTerm.ok && noTerm.errors.map((e) => `${e.field}:${e.code}`), ["term:missing"]);
  const pre = parseMemoryDeclaration({ kind: "definition", flags: flags() }, "memories[2]");
  assert.deepEqual(!pre.ok && pre.errors.map((e) => e.field), ["memories[2].term"]);
  const ok = parseMemoryDeclaration({ kind: "definition", term: " nuevos clientes ", aliases: ["Nuevos Clientes", "new customer", "", "x", ...Array.from({ length: 12 }, (_, i) => `alias ${i}`)], rule: "primera compra en 90 días", flags: flags() });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.decl.term, "nuevos clientes");
    assert.deepEqual(ok.decl.aliases?.slice(0, 2), ["new customer", "alias 0"], "和 term 同一个说法（大小写不同）、太短的去掉");
    assert.equal(ok.decl.aliases?.length, 8);
    assert.deepEqual(ok.decl.flags, NO_MEMORY_FLAGS);
  }
});

test("审计 #7：西语、德语里要理解意思的内容按声明拦——密码 / token、业务数字、一次性请求、别人的隐私", () => {
  const cases: [string, keyof typeof NO_MEMORY_FLAGS][] = [
    ["el token es xyz123", "secret"],
    ["La contraseña es abc", "secret"],
    ["El ROAS objetivo es 3", "business_number"],
    ["Hoy quiere el informe en PDF", "one_off"],
    ["Telefonnummer seines Chefs", "others_pii"],
  ];
  for (const [text, k] of cases) {
    assert.equal(memoryRejectReason(text, { agentWritten: true, flags: flags(k) }), k, text);
    assert.equal(memoryRejectReason(text, { agentWritten: true, flags: flags() }), null, `没标就不按词猜：${text}`);
  }
  // 格式规则不看声明：声明都为否也拦
  assert.equal(memoryRejectReason("La clave es sk-abcdefghijklmnop1234", { agentWritten: true, flags: flags() }), "secret");
  assert.equal(memoryRejectReason("Su correo es ana@example.es", { agentWritten: true, flags: flags() }), "pii");
});

const def = (content: string, term: string, aliases: string[] = []): MemoryEntry => ({ content, kind: "definition", term, aliases });

test("审计 #47：别的语言写的定义按说法匹配；「花费指标只有一个口径」声明为事实时不算定义（r13）", () => {
  const es = def("Cuando digo nuevos clientes me refiero a primera compra en 90 días", "nuevos clientes", ["nuevo cliente", "新客", "new customer"]);
  assert.deepEqual(memoryDefinitionHits([es], "¿Cuántos nuevos clientes tuvimos el mes pasado?").map((d) => d.term), ["nuevos clientes"]);
  assert.deepEqual(memoryDefinitionHits([es], "上个月来了多少新客？").map((d) => d.term), ["新客"], "别名是另一种语言也对得上");
  assert.deepEqual(memoryDefinitionHits([es], "¿Cuánto gastamos ayer?"), []);
  const ko = def("신규 고객은 90일 이내 첫 구매를 말한다", "신규 고객");
  assert.deepEqual(memoryDefinitionHits([ko], "지난달 신규 고객은 몇 명이야?").map((d) => d.term), ["신규 고객"], "谚文按词头对，助词跟在后面也算");
  const th = def("ลูกค้าใหม่ หมายถึงซื้อครั้งแรกภายใน 90 วัน", "ลูกค้าใหม่");
  assert.deepEqual(memoryDefinitionHits([th], "เดือนที่แล้วมีลูกค้าใหม่กี่คน").map((d) => d.term), ["ลูกค้าใหม่"], "泰文不用空格，按子串");
  const de = def("Mit Neukunden meinen wir den ersten Kauf innerhalb von 90 Tagen", "Neukunden", ["Neukunde"]);
  assert.deepEqual(memoryDefinitionHits([de], "Wie viele NEUKUNDEN hatten wir im September?").map((d) => d.term), ["Neukunden"], "大小写折叠");
  // r13：同一句话，声明为 fact 就不参与；声明为定义且说法出现了才算
  const spendFact: MemoryEntry = { content: "用户的花费指标只有「平台自报花费合计」一个口径，不再区分自有口径。", kind: "fact" };
  assert.deepEqual(memoryDefinitionHits([spendFact], "上周 Meta 花费"), []);
  assert.deepEqual(memoryDefinitionHits([{ content: "我们说新客指 90 天内首单" }], "上个月来了多少新客？"), [], "没有结构的不按原文猜");
});

test("审计 #96：写数要求按 kind = format_rule 给，与这句话用什么语言、怎么问无关", () => {
  const mem: MemoryEntry[] = [{ content: "usar miles, un decimal", kind: "format_rule", rule: "miles, un decimal" }, { content: "prefiere respuestas cortas", kind: "preference" }];
  assert.deepEqual(memoryFormatEntries(mem), ["usar miles, un decimal"]);
});

test("审计 #139：泰文去重按分词——同一个偏好换个写法算同一条，不同的事不算", () => {
  const a = "ผู้ใช้ชอบให้สรุปผลก่อนแล้วค่อยให้ตัวเลข";
  const b = "ผู้ใช้ชอบให้สรุปผลก่อน แล้วค่อยให้ตัวเลข";
  assert.ok(memorySimilarity(a, b) >= 0.6, String(memorySimilarity(a, b)));
  assert.ok(memorySimilarity(a, "ผู้ใช้ดูแลโฆษณาบน LINE และ TikTok") < 0.3);
  // 中文、英文照旧
  assert.ok(memorySimilarity("用户的周报喜欢用表格，先给结论", "周报喜欢用表格、先给结论") > 0.6);
  assert.ok(memorySimilarity("The user prefers tables in weekly reports", "the user prefers tables in the weekly report") > 0.6);
});

test("定义同一个说法的两条（按 term / 别名，与语言无关）算同一件事", () => {
  assert.ok(sameDefinedTerm({ kind: "definition", term: "新客", aliases: ["new customer"] }, { kind: "definition", term: "New Customer" }));
  assert.ok(!sameDefinedTerm({ kind: "definition", term: "新客" }, { kind: "definition", term: "老客" }));
  assert.ok(!sameDefinedTerm({ kind: "fact", term: "新客" }, { kind: "definition", term: "新客" }));
});

// 演示空间（真实复测 r13 发起人）的记忆，按新的整理提示由真实模型补了结构声明（server/evals/multilingual/run-memory-declare.ts 生成）；
// 问法与标注来自 Jev 评估 c2（docs/product-review/jev-decisions/scripts/data-c-fast.ts C2_DEMO）：14 条该认出定义、26 条不该
const demo = () => JSON.parse(readFileSync(new URL("./fixtures/fast-answer/demo-memories.declared.json", import.meta.url), "utf8")) as { memories: MemoryEntry[]; questions: [string, boolean][] };

test("演示空间：14 条真定义认出 13 条（剩下一条话里没有说法本身），26 条不该认的一条不认（快速通道的几句不退回）", () => {
  const DEMO = demo();
  assert.equal(DEMO.questions.filter(([, y]) => y).length, 14);
  const miss = DEMO.questions.filter(([q, y]) => y && !memoryDefinitionHits(DEMO.memories, q).length).map(([q]) => q);
  const wrong = DEMO.questions.filter(([q, y]) => !y && memoryDefinitionHits(DEMO.memories, q).length).map(([q]) => `${q} ← ${memoryDefinitionHits(DEMO.memories, q).map((d) => d.term).join("、")}`);
  // 「哪些活动该停了」靠的是推断（该停 → 停投提醒线），话里没有被定义的说法：按说法匹配接不住，这条记忆照常在「关于你」里给模型看
  assert.deepEqual({ miss, wrong }, { miss: ["哪些活动该停了"], wrong: [] });
  // r13：「花费指标只有一个口径」声明为事实，快速通道的几句一条都不因记忆退回
  for (const q of ["今天花了多少", "上周 Meta 花费", "昨天花了多少钱", "How much did we spend yesterday?", "先週の Meta の広告費は？"]) assert.deepEqual(memoryDefinitionHits(DEMO.memories, q), [], q);
  assert.equal(DEMO.memories.find((m) => m.content.startsWith("用户的花费指标只有"))?.kind, "fact");
  assert.deepEqual(memoryFormatEntries(DEMO.memories), [], "演示空间没有写数要求：快速通道不因此退回");
});
