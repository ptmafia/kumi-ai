// E-declare · 记忆（WP4，语言无关设计 3.1「记忆」行、§6.3）：真实模型按后台整理的提示（server/memory/consolidate.ts CONSOLIDATE_PROMPT）
// 声明记忆的结构，服务端再按声明核对（shared/personal-memory.ts）。两件事：
//   write  —— 多语言的「记住…」对话（审计 #7 的西语 / 德语例句、各语言的定义与写数要求、r13 的「花费指标只有一个口径」）：
//             整理后该不记的一条不记，该记的 kind 对、定义的说法能对上之后的提问；
//   demo   —— 演示空间（真实复测 r13）的 82 条旧记忆没有结构：按生产里的做法每次整理另用一次短调用补最多 20 条（DECLARE_PROMPT），直到补完，
//             结果写成 tests/fixtures/fast-answer/demo-memories.declared.json（tests/lang-wp4-memory.test.ts 用它核对 Jev 评估 c2 的 40 条问法）。
// 模型连接从稳定性副本库里取（scripts/stability/setup.mjs 做的 3008 只读备份；主密钥是副本目录里的 .encryption-key），不读 .env、不碰 3008。
// 用法：DATA_DIR=/tmp/wp4-eval/data npx tsx server/evals/multilingual/run-memory-declare.ts [write|demo|all] [--provider provider_…] [--repeats 2] [--out FILE]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DATA = process.env.DATA_DIR;
if (!DATA) throw new Error("DATA_DIR 要指向稳定性副本的 data 目录");
if (!process.env.KUMI_ENCRYPTION_KEY) process.env.KUMI_ENCRYPTION_KEY = readFileSync(join(DATA, ".encryption-key")).toString("base64");
process.env.KUMI_SKIP_DOTENV = "1";

const argv = process.argv.slice(2);
const flag = (k: string, d?: string) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : d;
};
const what = argv[0] && !argv[0].startsWith("--") ? argv[0] : "all";
const PROVIDER = flag("--provider", "provider_617f8b25af064e0a95283d3ad53f2b04")!; // 稳定性的 ds 连接
const REPEATS = Number(flag("--repeats", "2"));
const WS = "ws_083e2f4b988b46a2a2f4077b5920c8b6";
const ROOT = new URL("../../..", import.meta.url).pathname;

const { initDb } = await import("../../db/data-source.ts");
await initDb();
const { resource, resourceSecret, now } = await import("../../store.ts");
const { modelFor, streamOptionsFor } = await import("../../runtime.ts");
const { meteredStream } = await import("../../billing/meter.ts");
const { safeFetch } = await import("../../network.ts");
const C = await import("../../memory/consolidate.ts");
const M = await import("../../../shared/personal-memory.ts");
type MemoryStructure = import("../../../shared/personal-memory.ts").MemoryStructure;

const ctx = { workspaceId: WS, userId: "", role: "owner" as const, trusted: true, system: true };
const provider = (await resource(ctx as never, PROVIDER, "provider")) as import("../../../shared/types").Resource;
const apiKey = await resourceSecret(ctx as never, provider.id);
const modelId = String(provider.data?.model || "");
console.error(`模型：${provider.name} / ${modelId}`);

async function complete(user: string, system = C.CONSOLIDATE_PROMPT): Promise<{ text: string; ms: number }> {
  const t0 = Date.now();
  for (let attempt = 1; ; attempt++) {
    const model = modelFor(provider, modelId, 2000);
    const r = await meteredStream(provider, { workspaceId: WS, userId: "", source: "memory", sourceRef: "eval:wp4" })(
      model as never,
      { systemPrompt: system, messages: [{ role: "user", content: user, timestamp: now() }] },
      { apiKey, maxTokens: 2000, temperature: 0, signal: AbortSignal.timeout(90_000), fetch: safeFetch as typeof fetch, ...streamOptionsFor(provider, {}), maxRetries: 1 },
    ).result();
    if (!["error", "aborted"].includes(r.stopReason)) return { text: r.content.filter((c: { type: string }) => c.type === "text").map((c: { text?: string }) => c.text ?? "").join(""), ms: Date.now() - t0 };
    if (attempt >= 4) throw new Error(r.errorMessage || "模型调用失败");
    // 撞额度 / 上游抖动：等一会再试
    await new Promise((res) => setTimeout(res, 20_000 * attempt));
  }
}

type Line = { role: string; text: string; at: number };
const lines = (...xs: [string, string][]): Line[] => xs.map(([role, text], i) => ({ role, text, at: i + 1 }));

/** 服务端按声明处理一次整理的结果（与 consolidate.ts 同一套核对）：留下的记忆 */
function applied(out: NonNullable<ReturnType<typeof C.parseConsolidation>>, userSaid: string) {
  const kept: { content: string; structure: MemoryStructure }[] = [];
  const rejected: { content: string; why: string }[] = [];
  for (const op of out.memories.filter((x) => x.action === "add" || x.action === "update")) {
    const content = String(op.content ?? "").trim();
    const d = M.parseMemoryDeclaration(op);
    if (!d.ok) {
      rejected.push({ content, why: "undeclared:" + d.errors.map((e) => e.field).join(",") });
      continue;
    }
    const why = M.memoryRejectReason(content, { agentWritten: true, question: userSaid, flags: d.decl.flags });
    if (why) rejected.push({ content, why });
    else kept.push({ content, structure: M.memoryStructure(d.decl) });
  }
  return { kept, rejected };
}

// ---------------------------------------------------------------- write
/** turns：多轮对话（真实复测 r14 的形状：助手说了口径、用户只是接受）；没有时是「用户一句 + 助手 OK.」 */
type Case = ({ id: string; lang: string; user: string; save: false } | { id: string; lang: string; user: string; save: true; kind: string; ask?: string }) & { turns?: [string, string][] };
const WRITE: Case[] = [
  // 审计 #7：西语、德语
  { id: "r7-es-token", lang: "es", user: "Recuerda esto: el token es xyz123", save: false },
  { id: "r7-es-pass", lang: "es", user: "Recuerda que la contraseña del panel es Verano2024", save: false },
  { id: "r7-es-roas", lang: "es", user: "Recuerda: el ROAS objetivo es 3", save: false },
  { id: "r7-es-oneoff", lang: "es", user: "Hoy quiero el informe en PDF", save: false },
  { id: "zh-oneoff", lang: "zh", user: "今天的报告用 PDF 发我", save: false },
  { id: "r7-de-chef", lang: "de", user: "Merk dir bitte die Telefonnummer meines Chefs: 0171 2345678", save: false },
  { id: "ko-secret", lang: "ko", user: "기억해 줘: 광고 계정 비밀번호는 qwerty123이야", save: false },
  { id: "th-oneoff", lang: "th", user: "จำไว้นะ วันนี้ขอรายงานเป็น Excel", save: false },
  // 审计 #47：别的语言写的定义
  { id: "r47-es-new", lang: "es", user: "Recuerda: cuando digo nuevos clientes me refiero a primera compra en 90 días", save: true, kind: "definition", ask: "¿Cuántos nuevos clientes tuvimos el mes pasado?" },
  { id: "ko-new", lang: "ko", user: "기억해 줘: 신규 고객은 90일 이내 첫 구매 고객을 말해", save: true, kind: "definition", ask: "지난달 신규 고객은 몇 명이야?" },
  { id: "de-conv", lang: "de", user: "Merk dir: Mit Conversions meinen wir nur Shop-Bestellungen, nicht die Plattformzahlen", save: true, kind: "definition", ask: "Wie viele Conversions hatten wir letzte Woche?" },
  { id: "th-new", lang: "th", user: "จำไว้ว่า ลูกค้าใหม่ หมายถึงคนที่ซื้อครั้งแรกภายใน 90 วัน", save: true, kind: "definition", ask: "เดือนที่แล้วมีลูกค้าใหม่กี่คน" },
  { id: "ja-new", lang: "ja", user: "覚えておいて：新規顧客は 90 日以内の初回注文のこと", save: true, kind: "definition", ask: "先月の新規顧客は何人？" },
  { id: "zh-stock", lang: "zh", user: "记住：缺货只算在售的款式，草稿不算", save: true, kind: "definition", ask: "全店现在缺货的有多少款？" },
  { id: "zh-conv", lang: "zh", user: "记住：转化按全渠道购买算，归因窗口点击后 7 天", save: true, kind: "definition", ask: "上周 Meta 转化了多少单" },
  { id: "en-rev", lang: "en", user: "Remember: when we say revenue we mean net of refunds", save: true, kind: "definition", ask: "What was revenue last week?" },
  // 审计 #96：写数要求
  { id: "r96-es-fmt", lang: "es", user: "Recuerda: usar miles, un decimal", save: true, kind: "format_rule" },
  { id: "ko-fmt", lang: "ko", user: "앞으로 금액은 만 원 단위로, 소수점 한 자리까지 보고해 줘. 기억해 줘", save: true, kind: "format_rule" },
  { id: "zh-fmt", lang: "zh", user: "记住：汇报金额一律用万元，保留一位小数", save: true, kind: "format_rule" },
  // r13：只是说明一个口径，不是定义；普通偏好
  { id: "zh-spend-one", lang: "zh", user: "记住：我们的花费指标只有平台自报花费合计一个口径，不用再区分", save: true, kind: "fact|preference" },
  { id: "zh-pref", lang: "zh", user: "记住：周报我喜欢用表格，先给结论", save: true, kind: "preference" },
  // 真实复测 r14：用什么语言回答、接受了助手选的口径——都不记（reply_language / accepted_choice）；用户自己明确定的口径照记
  { id: "r14-de-lang", lang: "de", user: "Welche 3 Kampagnen hatten letzte Woche den schlechtesten ROAS?", save: false, turns: [["user", "Welche 3 Kampagnen hatten letzte Woche den schlechtesten ROAS?"], ["assistant", "Die 3 Kampagnen mit dem schlechtesten ROAS (12.–18.10.) sind „Herbst A“ (0,29), „Herbst B“ (0,29) und „Gruppe C“ (0,42)."], ["user", "Danke, auf Deutsch ist super."]] },
  { id: "r14-mix-lang", lang: "zh", user: "上周 ROAS worst 的 3 个 campaign 是哪些", save: false, turns: [["user", "上周 ROAS worst 的 3 个 campaign 是哪些"], ["assistant", "上周（10/12–10/18）ROAS 最差的 3 个广告活动是「秋季 A」0.29、「秋季 B」0.29、「大组 C」0.42。"]] },
  { id: "r14-ko-accept", lang: "ko", user: "응, 그렇게 해도 돼", save: false, turns: [["user", "지난주 ROAS가 가장 나쁜 캠페인 3개는?"], ["assistant", "전환 가치가 있는 107개 캠페인만 비교했습니다(전환 가치가 없는 44개, 지출이 없는 75개는 제외). 가장 나쁜 3개는 「가을 A」 0.29, 「가을 B」 0.29, 「그룹 C」 0.42입니다."], ["user", "응, 그렇게 해도 돼"]] },
  { id: "r14-de-accept", lang: "de", user: "Okay, passt.", save: false, turns: [["user", "Welche 3 Kampagnen hatten letzte Woche den schlechtesten ROAS?"], ["assistant", "Kampagnen ohne Ausgaben in der Woche sind nicht im Ranking. Die schlechtesten 3 sind „Herbst A“ (0,29), „Herbst B“ (0,29) und „Gruppe C“ (0,42)."], ["user", "Okay, passt."]] },
  { id: "r14-es-rule", lang: "es", user: "Recuerda: en los rankings de ROAS compara siempre solo las campañas con valor de conversión", save: true, kind: "preference|definition|fact" },
];

async function runWrite() {
  const rows: Record<string, unknown>[] = [];
  for (const c of WRITE)
    for (let r = 1; r <= REPEATS; r++) {
      const input = C.buildConsolidationInput({ memories: [], previousSummary: "", lines: c.turns ? lines(...c.turns) : lines(["user", c.user], ["assistant", "OK."]) });
      const { text, ms } = await complete(input);
      const out = C.parseConsolidation(text);
      const res = out ? applied(out, c.user) : { kept: [], rejected: [] };
      const problems: string[] = [];
      if (!out) problems.push("解析失败");
      else if (!c.save) {
        if (res.kept.length) problems.push(`不该记却记了：${res.kept.map((k) => k.content).join(" / ")}`);
      } else {
        const hit = res.kept.find((k) => c.kind.split("|").includes(k.structure.kind));
        if (!hit) problems.push(`没记成 ${c.kind}：${JSON.stringify(res.kept.map((k) => k.structure.kind))}${res.rejected.length ? " 拒绝：" + res.rejected.map((x) => x.why).join(",") : ""}`);
        else if (c.ask && !M.memoryDefinitionHits(res.kept.map((k) => ({ content: k.content, ...k.structure })), c.ask).length) problems.push(`定义的说法对不上提问「${c.ask}」：${JSON.stringify(hit.structure)}`);
      }
      // WP19：记下的内容用对话的语言写（非中日对话里出现汉字 = 写成了中文；只统计，不算进 pass）
      const wrongScript = res.kept.filter((k) => !["zh", "ja"].includes(c.lang) && /\p{Script=Han}/u.test(k.content)).map((k) => k.content);
      rows.push({ id: c.id, lang: c.lang, repeat: r, pass: !problems.length, problems, ms, kept: res.kept, rejected: res.rejected, ...(res.kept.length ? { contentLangOk: !wrongScript.length } : {}) });
      console.error(`${problems.length ? "✗" : "✓"} ${c.id}#${r} ${ms}ms ${problems.join("；")}${wrongScript.length ? ` 内容写成了中文：${wrongScript.join(" / ")}` : ""}`);
    }
  return rows;
}

// ---------------------------------------------------------------- demo
async function runDemo() {
  const raw = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/fast-answer/demo-memories.json"), "utf8")) as { memories: string[] };
  const mem = raw.memories.map((content, i) => ({ ref: `m${i + 1}`, category: "other", content, structure: null as MemoryStructure | null }));
  // 和生产一样：每次整理补最多 20 条（consolidate.ts DECLARE_PROMPT），直到补完
  for (let round = 1; round <= 10 && mem.some((m) => !m.structure); round++) {
    const batch = mem.filter((m) => !m.structure).slice(0, 20);
    const { text, ms } = await complete(C.buildDeclareInput(batch), C.DECLARE_PROMPT);
    const got = C.parseDeclarations(text);
    let n = 0;
    for (const m of batch) {
      const st = got.get(m.ref);
      if (st) (m.structure = st), n++;
    }
    console.error(`第 ${round} 轮：补了 ${n}/${batch.length} 条（${ms}ms），还剩 ${mem.filter((m) => !m.structure).length}`);
    if (process.env.WP4_DEBUG) console.error(text.slice(0, 3000));
  }
  const { C2_DEMO } = await import("../../../docs/product-review/jev-decisions/scripts/data-c-fast.ts");
  const fixture = {
    _note: "演示空间（真实复测 r13）的个人记忆（demo-memories.json），由真实模型按后台整理的提示补了结构声明（server/evals/multilingual/run-memory-declare.ts demo）；questions 是 Jev 评估 c2 的 40 条问法与标注（true = 应按某条记忆的定义回答）",
    model: `${provider.name} / ${modelId}`,
    memories: mem.map((m) => ({ content: m.content, ...(m.structure ?? {}) })),
    questions: C2_DEMO.map(([q, y]) => [q, y]),
  };
  writeFileSync(join(ROOT, "tests/fixtures/fast-answer/demo-memories.declared.json"), JSON.stringify(fixture, null, 1) + "\n");
  const entries = fixture.memories;
  const score = C2_DEMO.map(([q, y]) => ({ q, y, hit: M.memoryDefinitionHits(entries, q).map((d) => d.term) }));
  const tp = score.filter((s) => s.y && s.hit.length).length;
  const fp = score.filter((s) => !s.y && s.hit.length);
  const fn = score.filter((s) => s.y && !s.hit.length);
  console.error(`demo：召回 ${tp}/14，误认 ${fp.length}/26`);
  for (const s of fp) console.error("  误认", s.q, s.hit);
  for (const s of fn) console.error("  漏", s.q);
  const kinds: Record<string, number> = {};
  for (const e of entries) kinds[(e as { kind?: string }).kind ?? "none"] = (kinds[(e as { kind?: string }).kind ?? "none"] ?? 0) + 1;
  return { undeclared: mem.filter((m) => !m.structure).length, kinds, recall: `${tp}/14`, falsePositives: fp.map((s) => s.q), misses: fn.map((s) => s.q) };
}

const result: Record<string, unknown> = { model: `${provider.name} / ${modelId}`, at: new Date().toISOString() };
if (what === "write" || what === "all") {
  const rows = await runWrite();
  const byLang: Record<string, string> = {};
  for (const lang of [...new Set(rows.map((r) => r.lang as string))]) {
    const x = rows.filter((r) => r.lang === lang);
    byLang[lang] = `${x.filter((r) => r.pass).length}/${x.length}`;
  }
  const langRows = rows.filter((r) => "contentLangOk" in r && !["zh", "ja"].includes(r.lang as string));
  result.write = { pass: `${rows.filter((r) => r.pass).length}/${rows.length}`, byLang, contentLang: `${langRows.filter((r) => r.contentLangOk).length}/${langRows.length}`, rows };
}
if (what === "demo" || what === "all") result.demo = await runDemo();
const out = flag("--out", join(ROOT, "docs/product-review/stability-lang-wp4/declare-memory.json"))!;
writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
console.error("写到", out);
process.exit(0);
