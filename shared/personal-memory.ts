// 个人记忆「关于你」的规则（设计 docs/superpowers/specs/2026-10-12-personal-memory-design.md）：前后端共用的纯函数。
//   - 类别：角色 / 项目 / 偏好 / 常做的事 / 其他；
//   - 不记的内容（后台整理与 remember 工具都过这一道）：格式像密钥、邮箱、电话、证件号、卡号的（规则）；模型声明为密钥、别人的个人信息、
//     会变的业务数字（以本体为准）、一次性请求的（flags，见下方「写入时的结构声明」）；
//   - 去重相似度（按 Intl.Segmenter 分词）、检索词切分与排序（参考聊天记录、search_history；只排序不过滤）、话题变化、注入时的裁剪。
import { msg } from "./i18n/index.ts";
import { MEMORY_KINDS, checkEnum, declaredError, type DeclaredError, type MemoryFlags, type MemoryKind } from "./declared/index.ts";
import { fold } from "./text/fold.ts";
import { graphemeLength, words } from "./text/segment.ts";
import { implementationLeaks } from "./implementation-leak.ts";
import { markupKinds } from "./tool-markup.ts";
import type { WorkRole } from "./onboarding.ts";

export const MEMORY_CATEGORIES = ["role", "project", "preference", "routine", "other"] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];
export const MEMORY_CATEGORY_LABEL: Record<MemoryCategory, string> = {
  role: msg("memory::角色"),
  project: msg("memory::项目"),
  preference: msg("memory::偏好"),
  routine: msg("memory::常做的事"),
  other: msg("memory::其他"),
};
/** 注入时的先后（越靠前越先保留）：先知道「你是谁」，再是「你喜欢怎样」，然后是在做的项目与习惯 */
const CATEGORY_PRIORITY: MemoryCategory[] = ["role", "preference", "project", "routine", "other"];

/** 一条记忆最长多少字；每人每个工作空间最多多少条（超出时淘汰最久没确认、置信度最低的） */
export const MEMORY_CONTENT_MAX = 300;
export const MEMORY_PER_USER_MAX = 200;
/** 注入「关于你」的上限：字数与条数（约 600 tokens） */
export const MEMORY_INJECT_MAX_CHARS = 1500;
export const MEMORY_INJECT_MAX_ITEMS = 30;

const CATEGORY_ALIASES: Record<string, MemoryCategory> = {
  role: "role", 角色: "role", 身份: "role", job: "role", 職務: "role", 役割: "role",
  project: "project", 项目: "project", projects: "project", プロジェクト: "project",
  preference: "preference", preferences: "preference", 偏好: "preference", 喜好: "preference", 好み: "preference",
  routine: "routine", workflow: "routine", habit: "routine", 常做的事: "routine", 习惯: "routine", 習慣: "routine",
  other: "other", 其他: "other", その他: "other",
};
export function normalizeCategory(v: unknown): MemoryCategory {
  const k = String(v ?? "").trim().toLowerCase();
  return CATEGORY_ALIASES[k] ?? CATEGORY_ALIASES[String(v ?? "").trim()] ?? "other";
}

/** 个性化页里的一条「关于你」：source = 来自哪段对话（null = 不是对话里来的；deleted = 对话已删除） */
export type PersonalMemoryItem = {
  id: string;
  content: string;
  category: MemoryCategory;
  origin: "auto" | "user" | "agent";
  confidence: number;
  createdAt: number;
  confirmedAt: number;
  /** 写入时声明的结构（语言无关设计 3.1）；用户自己写的、还没补声明的为 null */
  structure?: MemoryStructure | null;
  source: { sessionId: string; title: string } | { deleted: true } | null;
};
/** 个性化的开关：workspaceEnabled = 工作空间所有者有没有整体打开 */
export type PersonalMemorySettings = { workspaceEnabled: boolean; memory: boolean; chatHistory: boolean };

export type MemoryRejectReason = "empty" | "too_long" | "secret" | "pii" | "others_pii" | "business_number" | "one_off" | "reply_language" | "accepted_choice" | "implementation";

// ---------------------------------------------------------------- 写入时的结构声明（语言无关设计 3.1「记忆」行，审计 #7 #47 #96）
//
// remember 工具与后台整理写记忆时由模型声明结构：kind（偏好 / 定义 / 写数要求 / 事实）、定义的说法 term 与别名 aliases（可以是多种语言）、
// 一句话的规则 rule，以及四个拦截标记 flags。服务端只做确定性的事：
//   - flags 任一为真就不写（密钥 / 别人的个人信息 / 会变的业务数字 / 一次性请求）——「是不是这类」要理解意思，交给模型；
//   - 与语言无关的格式规则照旧（像密钥的串、邮箱、电话、证件号、卡号），不管声明怎么写；
//   - 「哪条记忆定义了这句话里的说法」按 term / aliases 做子串匹配（shared/text/fold.ts），不再从记忆原文里猜「X 指 Y」。
// 没声明 ≠ 没问题：模型写的记忆缺了 kind 或 flags 就退回（fail-closed，设计 3.1 原则 3）。

/**
 * 记忆的结构（存在库里；flags 只在写入时用，不存）。
 * role：「你平时主要负责什么」（对话式上手里点选的，shared/onboarding.ts WorkRole）——不是自由文本，只用来挑推荐问题与「今天」的默认板块
 */
export type MemoryStructure = { kind: MemoryKind; term?: string; aliases?: string[]; rule?: string; role?: WorkRole };
/** 模型写记忆时的完整声明 */
export type MemoryDeclaration = MemoryStructure & { flags: MemoryFlags };
/** 注入 / 匹配时看的一条记忆：没有结构的（用户在设置页写的、旧的）kind 为空 */
export type MemoryEntry = { content: string; kind?: MemoryKind | null; term?: string; aliases?: string[]; rule?: string };

export type { MemoryFlags, MemoryKind };
export const MEMORY_FLAG_KEYS = ["secret", "others_pii", "business_number", "one_off"] as const satisfies readonly (keyof MemoryFlags)[];
export const NO_MEMORY_FLAGS: MemoryFlags = { secret: false, others_pii: false, business_number: false, one_off: false };
/**
 * 后台整理另外声明的两个拦截标记（真实复测 r14 记忆污染）：reply_language = 说的是用户用什么语言写 / 要什么语言的回答（回答语言按每条消息定，不记）；
 * accepted_choice = 只是用户接受了、没反对助手选的口径 / 范围 / 解释（口径偏好只在用户自己明确说时记，compute_metric 的 rememberQuote）。
 * 声明了 true 就不写；没写按 false（remember 工具与旧的整理结果不带）
 */
export const MEMORY_SKIP_FLAG_KEYS = ["reply_language", "accepted_choice"] as const satisfies readonly (keyof MemoryFlags)[];
const TERM_MAX = 40;
const ALIASES_MAX = 8;
const RULE_MAX = 200;

const cleanText = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : undefined;
};

/**
 * 核对并整理模型的声明（field 是退回时的字段前缀，例如 remember 的参数就是空串、整理结果是 memories[2]）。
 * 必填：kind（枚举）、flags 的四个布尔；kind = definition 时 term 必填且至少 2 个字素。别名去空、去重（按 fold）、最多 8 个。
 */
export function parseMemoryDeclaration(v: unknown, field = ""): { ok: true; decl: MemoryDeclaration } | { ok: false; errors: DeclaredError[] } {
  const at = (k: string) => (field ? `${field}.${k}` : k);
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const errors: DeclaredError[] = [];
  const kindErr = checkEnum(at("kind"), o.kind, MEMORY_KINDS);
  if (kindErr) errors.push(kindErr);
  const f = (o.flags && typeof o.flags === "object" ? o.flags : null) as Record<string, unknown> | null;
  const missingFlags = MEMORY_FLAG_KEYS.filter((k) => typeof f?.[k] !== "boolean");
  if (missingFlags.length)
    errors.push(declaredError("missing", at("flags"), `Declare flags as booleans: ${MEMORY_FLAG_KEYS.join(", ")} (missing: ${missingFlags.join(", ")}). Set true when the memory contains that kind of content.`));
  const term = cleanText(o.term, TERM_MAX);
  if (o.kind === "definition" && (!term || graphemeLength(fold(term)) < 2))
    errors.push(declaredError("missing", at("term"), "A definition needs term: the word or phrase being defined, as the user says it (at least 2 characters)."));
  if (errors.length) return { ok: false, errors };
  const seen = new Set(term ? [fold(term)] : []);
  const aliases: string[] = [];
  for (const a of Array.isArray(o.aliases) ? o.aliases : []) {
    const t = cleanText(a, TERM_MAX);
    if (!t || graphemeLength(fold(t)) < 2 || seen.has(fold(t))) continue;
    seen.add(fold(t));
    aliases.push(t);
    if (aliases.length >= ALIASES_MAX) break;
  }
  const rule = cleanText(o.rule, RULE_MAX);
  const flags = Object.fromEntries(MEMORY_FLAG_KEYS.map((k) => [k, f![k] === true])) as MemoryFlags;
  for (const k of MEMORY_SKIP_FLAG_KEYS) if (f![k] === true) flags[k] = true;
  return { ok: true, decl: { kind: o.kind as MemoryKind, ...(term ? { term } : {}), ...(aliases.length ? { aliases } : {}), ...(rule ? { rule } : {}), flags } };
}

/** 只留要存的结构（去掉 flags） */
export function memoryStructure(d: MemoryDeclaration): MemoryStructure {
  return { kind: d.kind, ...(d.term ? { term: d.term } : {}), ...(d.aliases?.length ? { aliases: d.aliases } : {}), ...(d.rule ? { rule: d.rule } : {}) };
}

/** 声明里标了哪类不该记的内容（按固定顺序取第一个） */
export function flaggedReason(flags: MemoryFlags | undefined): MemoryRejectReason | null {
  if (!flags) return null;
  for (const k of [...MEMORY_FLAG_KEYS, ...MEMORY_SKIP_FLAG_KEYS]) if (flags[k]) return k;
  return null;
}

// i18n-ignore：结构（与语言无关的格式规则：像密钥的串，没命中时由声明的 flags.secret 拦）
const SECRET_PATTERNS: RegExp[] = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/, // OpenAI 风格的 Key
  /\b(?:ghp|gho|ghu|ghs|github_pat|xox[abpr]|glpat)[-_][A-Za-z0-9_-]{10,}/i, // 代码托管 / 聊天平台的令牌
  /\bAKIA[0-9A-Z]{12,}/, // 云平台访问密钥
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/i,
  /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\./, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
// i18n-ignore：结构（格式规则：邮箱、电话、证件号、卡号的写法；没命中时由声明的 flags 拦）
const PII_PATTERNS: RegExp[] = [
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, // 邮箱
  /(?<!\d)1[3-9]\d{9}(?!\d)/, // 中国大陆手机号
  /\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}/, // 国际电话
  /(?<!\d)\d{17}[\dXx](?!\d)/, // 身份证号
  /(?<!\d)\d{16,19}(?!\d)/, // 银行卡号
];

/**
 * 这条内容能不能进个人记忆：能记返回 null，否则返回原因。
 *   - 格式规则（像密钥的串、邮箱、电话、证件号、卡号）对谁写的都查；
 *   - flags：模型写记忆时的声明（parseMemoryDeclaration），任一为真就不记；用户自己在设置页写的没有声明；
 *   - agentWritten：Agent / 后台整理写的另查实现细节（工具名、字段名、内部编号、路径；稳定性反馈 M5），记忆会显示给用户、也会带进以后的对话。
 */
export function memoryRejectReason(content: string, o: { agentWritten?: boolean; /** 用户自己写过的话（里面的词不算外露） */ question?: string; flags?: MemoryFlags } = {}): MemoryRejectReason | null {
  const s = String(content ?? "").trim();
  if (!s) return "empty";
  if (s.length > MEMORY_CONTENT_MAX) return "too_long";
  if (SECRET_PATTERNS.some((r) => r.test(s))) return "secret";
  const flagged = flaggedReason(o.flags);
  // 别人的个人信息先于格式判：「同事的手机号 +81 …」按别人的算
  if (flagged === "others_pii") return flagged;
  if (PII_PATTERNS.some((r) => r.test(s))) return "pii";
  if (flagged) return flagged;
  if (o.agentWritten && (implementationLeaks(s, { question: o.question }).length || markupKinds(s).size)) return "implementation";
  return null;
}

// ---------------------------------------------------------------- 按声明的说法匹配（审计 #47 #96）

// 词与词之间用空格隔开的文字（拉丁、西里尔、希腊、谚文）：说法要从词头开始对上（「ad」不算在「bad」里）；
// 词尾一般不要求边界：复数、助词、词形变化（customers、Neukunden、고객은）照样对得上——但字母文字里不超过 3 个字的短说法
// （ad、CPA、AOV）要整词对上，不然「ad」会对上「add」。中日文、泰文不用空格分词，按子串对
const SPACED_START = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Hangul}\p{N}]/u;
const ALPHABETIC = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]+$/u;
const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;

/** 说法 name 在（已 fold 的）text 里出现了没有（search_memory 的排序也用它：字母文字从词头对、短词整词对，中日泰文按子串） */
export function saysTerm(text: string, name: string): boolean {
  const n = fold(name);
  const len = graphemeLength(n);
  if (len < 2) return false;
  const spaced = SPACED_START.test(n);
  const whole = len <= 3 && ALPHABETIC.test(n);
  for (let i = text.indexOf(n); i >= 0; i = text.indexOf(n, i + 1)) {
    if (spaced && i > 0 && WORD_CHAR.test(text[i - 1])) continue;
    if (whole && i + n.length < text.length && WORD_CHAR.test(text[i + n.length])) continue;
    return true;
  }
  return false;
}

/**
 * 声明为定义（kind = definition）的记忆里，说法（term 或任一别名）在这句话里出现了的：返回对上的那个说法、记忆原文与这条定义的全部说法
 * （names：term + 别名，对本体指标时每个都看——真实复测 r14：西语「ventas」对不上指标，别名「sales」才对得上「订单金额」）。
 * 只看声明，不看记忆原文怎么写；没有结构的记忆不参与（它们照常在「关于你」里给模型看）。
 */
export function memoryDefinitionHits(memories: MemoryEntry[], text: string): { term: string; memory: string; names: string[] }[] {
  const hay = fold(text);
  const out: { term: string; memory: string; names: string[] }[] = [];
  for (const m of memories) {
    if (m.kind !== "definition" || !m.term) continue;
    const hit = [m.term, ...(m.aliases ?? [])].find((n) => saysTerm(hay, n));
    if (!hit || out.some((x) => x.memory === m.content)) continue;
    out.push({ term: hit, memory: m.content, names: [m.term, ...(m.aliases ?? [])] });
  }
  return out;
}

/** 声明为写数要求（kind = format_rule）的记忆原文：回答里的数照它写，与这句话怎么问无关 */
export function memoryFormatEntries(memories: MemoryEntry[]): string[] {
  return [...new Set(memories.filter((m) => m.kind === "format_rule").map((m) => m.content))];
}

/** 两条结构化的定义说的是不是同一个说法（term / 别名 fold 后有交集） */
export function sameDefinedTerm(a: Partial<MemoryStructure> | null | undefined, b: Partial<MemoryStructure> | null | undefined): boolean {
  if (a?.kind !== "definition" || b?.kind !== "definition" || !a.term || !b.term) return false;
  const names = (x: Partial<MemoryStructure>) => new Set([x.term!, ...(x.aliases ?? [])].map(fold));
  const y = names(b);
  return [...names(a)].some((n) => y.has(n));
}

// ---------------------------------------------------------------- 检索词与排序（语言无关设计 §4 #74：检索只作排序）
//
// 检索词 = Intl.Segmenter 切出的整词（shared/text/segment.ts words），fold 后比较（大小写、全半角、拉丁字母的重音）；少于 2 个字素的词不当检索词
// （中日文的单字虚词、韩文的 왜、西语的 y）。不再按语言列虚词表：一个词在这位用户的往期对话里出现得越普遍，分量越轻（逆文档频率），
// de / la / el / que、的 / 了这类词自然就不起作用。对上要整词相同：「campa」不对上「campaña」，「de」不对上「diseño」。

/** 正文 → 检索词（去重，按出现顺序；最多 40 个） */
export function queryTokens(text: string): string[] {
  const out = new Set<string>();
  for (const w of words(fold(text))) {
    if (graphemeLength(w) < 2) continue;
    out.add(w);
    if (out.size >= 40) break;
  }
  return [...out];
}

/**
 * 往期对话自动注入的门槛：有区分度的词至少对上 2 个、分量合计至少 2.5。有区分度 = 逆文档频率 ≥ 1（只在少数几段里出现），
 * 且字母文字（拉丁、西里尔、希腊）的词至少 4 个字母——往期对话还少、看不出哪些词到处都有时，靠它挡住 de / la / the / que 这类短虚词
 * （按文字系统的规则，不按语言列词表；中日韩泰文的词本来就短，2 个字素起算；纯数字「11」「618」不是虚词，2 位起算）。
 */
export const HISTORY_DISTINCT_IDF = 1;
/** 算逆文档频率时至少按这么多段算（往期对话很少时，没出现的段当作不含这个词） */
export const HISTORY_MIN_CORPUS = 8;
const ALPHABETIC_WORD = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}\p{M}'’]+$/u;
const distinctive = (t: string) => graphemeLength(t) >= (/^\p{N}+$/u.test(t) || !ALPHABETIC_WORD.test(t) ? 2 : 4);
export const HISTORY_AUTO_MIN_TERMS = 2;
export const HISTORY_AUTO_MIN_SCORE = 2.5;

export type HistoryDoc = { id: string; text: string };
/** 排序结果：score = 对上的词的分量之和（排序用）；matched = 对上的词；distinct = 其中有区分度的（自动注入看它） */
export type RankedHistory = { id: string; score: number; matched: string[]; distinct: string[]; distinctScore: number };

const docTokens = new Map<string, Set<string>>();
/** 一段文字的整词集合（同一段文字反复检索时缓存，最多 2,000 段） */
function tokenSet(text: string): Set<string> {
  const hit = docTokens.get(text);
  if (hit) return hit;
  const s = new Set(words(fold(text.slice(0, 4000))).filter((w) => graphemeLength(w) >= 2));
  if (docTokens.size >= 2000) docTokens.delete(docTokens.keys().next().value!);
  docTokens.set(text, s);
  return s;
}

/**
 * 按检索词给每一段排序（**不过滤**：全部候选都在结果里，对不上的得 0 分，按原来的顺序排在后面——调用方先按新近排好）。
 * 词的分量 = ln((N + 1) / (df + 0.5))（N = 候选段数，至少按 HISTORY_MIN_CORPUS 算；df = 含这个词的段数）：每段都有的词分量很轻。
 */
export function rankHistory(query: string, docs: HistoryDoc[]): RankedHistory[] {
  const q = queryTokens(query);
  const sets = docs.map((d) => tokenSet(d.text));
  const n = Math.max(docs.length, HISTORY_MIN_CORPUS);
  const idf = new Map(q.map((t) => [t, Math.log((n + 1) / (sets.filter((s) => s.has(t)).length + 0.5))]));
  return docs
    .map((d, i) => {
      const matched = q.filter((t) => sets[i].has(t));
      const distinct = matched.filter((t) => idf.get(t)! >= HISTORY_DISTINCT_IDF && distinctive(t));
      const sum = (ts: string[]) => Math.round(ts.reduce((a, t) => a + Math.max(0, idf.get(t)!), 0) * 1000) / 1000;
      return { id: d.id, score: sum(matched), matched, distinct, distinctScore: sum(distinct), i };
    })
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ i: _i, ...h }) => h);
}

/** 自动注入（不等模型开口就附上）只带把握大的：有区分度的词至少对上 2 个、分量够 */
export function historyAutoPicks<T extends Pick<RankedHistory, "distinct" | "distinctScore">>(ranked: T[]): T[] {
  return ranked.filter((h) => h.distinct.length >= HISTORY_AUTO_MIN_TERMS && h.distinctScore >= HISTORY_AUTO_MIN_SCORE);
}

// ---------------------------------------------------------------- 相似度

// 去重用的词：Intl.Segmenter 分词（泰文、中日文按词典切，审计 #139），fold 后比较；
// 「用户」「user」是每条记忆都有的主语，不算相同之处
const SUBJECT_WORDS = new Set(["用户", "user", "the"]);
const grams = (s: string): Set<string> => new Set(words(fold(s)).filter((w) => !SUBJECT_WORDS.has(w)));

/** 两条记忆有多像（Dice 系数，0–1）：≥ 0.6 当作同一件事（新的覆盖旧的） */
export function memorySimilarity(a: string, b: string): number {
  const x = grams(a);
  const y = grams(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const g of x) if (y.has(g)) both++;
  return (2 * both) / (x.size + y.size);
}
export const SAME_MEMORY = 0.6;

/**
 * 话题明显变了：新一句有足够多的检索词，且和之前说过的几乎不重合（参考聊天记录在后续轮次再取一次的时机）。
 * 重合按词长（字素数）加权：短词（各种语言的虚词大多很短）分量轻，不用按语言列虚词表。
 */
export function topicShifted(message: string, earlier: string[]): boolean {
  const q = queryTokens(message);
  if (q.length < 4) return false;
  const before = tokenSet(earlier.join("\n"));
  const len = (ts: string[]) => ts.reduce((a, t) => a + graphemeLength(t), 0);
  return len(q.filter((t) => before.has(t))) / len(q) < 0.15;
}

// ---------------------------------------------------------------- 注入裁剪

export type PromptMemory = { id: string; category: MemoryCategory; content: string; confirmedAt: number };

/** 按类别优先级、同类按最近确认排序；放不下的（超字数、超条数）跳过，记下省略了几条 */
export function pickForPrompt<T extends PromptMemory>(items: T[], o: { maxChars?: number; maxItems?: number } = {}): { kept: T[]; omitted: number } {
  const maxChars = o.maxChars ?? MEMORY_INJECT_MAX_CHARS;
  const maxItems = o.maxItems ?? MEMORY_INJECT_MAX_ITEMS;
  const rank = (c: MemoryCategory) => CATEGORY_PRIORITY.indexOf(c);
  const sorted = [...items].sort((a, b) => rank(a.category) - rank(b.category) || b.confirmedAt - a.confirmedAt);
  const kept: T[] = [];
  let used = 0;
  for (const m of sorted) {
    if (kept.length >= maxItems) break;
    if (used + m.content.length > maxChars) continue;
    kept.push(m);
    used += m.content.length;
  }
  return { kept, omitted: items.length - kept.length };
}
