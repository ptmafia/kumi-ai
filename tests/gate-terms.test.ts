/**
 * 门槛 M10（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5、附录 A.3 统一叫法表）：
 * 同类操作同一控件与叫法——统一叫法表里「不用」那一列的词不出现在用户可见文案里。
 *
 * 用户可见文案 = 代码里经 t() / msg() / tr() / translate() / fail() 的中文源文案（tests/helpers/i18n-scan.ts 收集；
 * 中文界面直接显示源文案）+ en / ja 字典的译文。写着 i18n-ignore 的（给模型看的提示词、正则）不算。
 * 两类禁用（「助手」「评估」这类整句词只在单独成句时算）：
 *   - 子串：出现在任何一句里都算（「搭本体」「全自动」「Solo」「以后自动允许」……）；
 *   - 整句：只在单独成句（按钮、标签、导航项）时算（「创建技能」只在按钮里不用、「助手」「规则」只在单独用时不用、「评估」只在侧栏一级入口不用）。
 * 「AI」（文案规范 8）不在这里查：「AI 指令」是本体的正式术语（docs/copy-style.md 第 4 节），子串查会误伤；厂商名由 M12（no-vendor-name）查。
 * 走查用的守卫 scripts/walkthrough-copy-guard.mjs 的 BANNED_COPY 也要包含全部子串禁用词（页面可见文字里查）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { found } from "./helpers/i18n-scan.ts";
import { BY_MODULE } from "../shared/i18n/locales/index.ts";
// 走查脚本是没有类型声明的 .mjs：按变量路径动态导入（不让 tsc 去找声明）
const GUARD = "../scripts/walkthrough-copy-guard.mjs";
const { BANNED_COPY, UNIFIED_TERMS_BANNED } = (await import(GUARD)) as { BANNED_COPY: string[]; UNIFIED_TERMS_BANNED: string[] };


/** 附录 A.3「不用」列：子串禁用 */
const TERM_SUBSTR: { word: string; use: string }[] = [
  { word: "给 Agent 发消息", use: "问 Kumi…" },
  { word: "搭本体", use: "新建本体" },
  { word: "接数据", use: "接入数据" },
  { word: "做应用", use: "新建应用" },
  { word: "存成技能", use: "新建技能" },
  { word: "用 AI 搭建", use: "新建…" },
  { word: "构建助手", use: "Kumi" },
  { word: "全自动", use: "自动运行" },
  { word: "Solo", use: "自动运行" },
  { word: "以后自动允许", use: "自动执行" },
  { word: "免确认的工具", use: "自动执行" },
  { word: "规则与指令", use: "约束与说明" },
  { word: "模型服务商", use: "模型连接" },
  { word: "主 Agent", use: "Kumi" },
];
/** 附录 A.3「不用」列：只在单独成句（按钮、标签、导航项）时禁用 */
// 「规则（单独用作自动规则时）」静态分不出意思（单独的「规则」在关系详情、给模型的摘要里另有所指），不在这里查，留给走查。
const TERM_EXACT: { word: string; use: string; where?: RegExp }[] = [
  { word: "创建技能", use: "新建技能" },
  { word: "助手", use: "Kumi" },
  { word: "评估", use: "质量", where: /^src\/app\/sidebarNav\.ts$/ },
];

const plain = (k: string) => (k.includes("::") ? k.slice(k.lastIndexOf("::") + 2) : k);

/** 中文源文案（键）→ 出处 */
function zhCopy(): [string, string][] {
  return [...found.keys.entries(), ...found.optionalKeys.entries()].map(([k, where]) => [plain(k), where]);
}
/** en / ja 字典的译文 */
function dictCopy(): [string, string][] {
  const out: [string, string][] = [];
  for (const [lang, mods] of Object.entries(BY_MODULE))
    for (const [mod, dict] of Object.entries(mods)) for (const [k, v] of Object.entries(dict)) out.push([v, `${lang}/${mod}.ts  ${JSON.stringify(k.slice(0, 30))}`]);
  return out;
}

function hits(copy: [string, string][]): string[] {
  const bad = new Set<string>();
  for (const [text, where] of copy) {
    for (const t of TERM_SUBSTR) if (text.includes(t.word)) bad.add(`「${t.word}」→ 用「${t.use}」  ${where}  ${JSON.stringify(text.slice(0, 60))}`);
    const trimmed = text.trim();
    for (const t of TERM_EXACT) if (trimmed === t.word && (!t.where || t.where.test(where))) bad.add(`「${t.word}」单独成句 → 用「${t.use}」  ${where}`);
  }
  return [...bad].sort();
}

test("M10：扫描本身——收集到中文源文案与 en / ja 译文；子串与整句两种禁用都能认出", () => {
  assert.ok(zhCopy().length > 1000, "中文源文案");
  assert.ok(dictCopy().length > 1000, "en / ja 译文");
  assert.equal(hits([["新建本体", "x"], ["接入数据", "x"], ["自动规则", "x"], ["新建技能", "x"], ["Kumi 助手", "x"]]).length, 0);
  assert.equal(hits([["输入框里预选「搭本体」", "x"], ["Solo mode", "x"], ["助手", "x"], ["  评估 ", "src/app/sidebarNav.ts"]]).length, 4);
  assert.equal(hits([["评估", "server/billing/usage.ts"]]).length, 0, "「评估」只在侧栏一级入口禁用");
});

test("M10：走查文案守卫（walkthrough-copy-guard）的禁用词包含统一叫法表「不用」列的全部子串词", () => {
  const missing = TERM_SUBSTR.map((t) => t.word).filter((w) => !BANNED_COPY.includes(w) && !UNIFIED_TERMS_BANNED.includes(w));
  assert.deepEqual(missing, []);
});

test("M10：统一叫法表（附录 A.3）里「不用」的词不出现在中文界面文案（t / msg / fail 的源文案）里", { todo: "门槛 M10：中文文案仍有「搭本体」「接数据」「做应用」「存成技能」「创建技能」「以后自动允许」「免确认的工具」「模型服务商」「给 Agent 发消息」「规则与指令」与侧栏「评估」（清单见断言）" }, () => {
  assert.deepEqual(hits(zhCopy()), []);
});

test("M10：统一叫法表（附录 A.3）里「不用」的词不出现在 en / ja 译文里", () => {
  assert.deepEqual(hits(dictCopy()), []);
});
