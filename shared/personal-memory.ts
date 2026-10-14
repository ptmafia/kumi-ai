// 个人记忆「关于你」的规则（设计 docs/superpowers/specs/2026-10-12-personal-memory-design.md）：前后端共用的纯函数。
//   - 类别：角色 / 项目 / 偏好 / 常做的事 / 其他；
//   - 不记的内容（后台整理与 remember 工具都过这一道）：像密钥、Token、密码的；个人信息（邮箱、手机号、证件号、银行卡）；别人的个人信息；
//     本体里会变的业务数字（金额、百分比、ROAS 这类指标值，以本体为准）；一次性的临时请求；
//   - 去重相似度（中文按字对、英文按词）、关键词切分与打分（参考聊天记录的关键词检索）、话题变化、注入时的裁剪。
import { msg } from "./i18n/index.ts";
import { implementationLeaks } from "./implementation-leak.ts";
import { markupKinds } from "./tool-markup.ts";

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
  source: { sessionId: string; title: string } | { deleted: true } | null;
};
/** 个性化的开关：workspaceEnabled = 工作空间所有者有没有整体打开 */
export type PersonalMemorySettings = { workspaceEnabled: boolean; memory: boolean; chatHistory: boolean };

export type MemoryRejectReason = "empty" | "too_long" | "secret" | "pii" | "others_pii" | "business_number" | "one_off" | "implementation";

// i18n-ignore：以下都是匹配规则，不是界面文案
const SECRET_PATTERNS: RegExp[] = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/, // OpenAI 风格的 Key
  /\b(?:ghp|gho|ghu|ghs|github_pat|xox[abpr]|glpat)[-_][A-Za-z0-9_-]{10,}/i, // 代码托管 / 聊天平台的令牌
  /\bAKIA[0-9A-Z]{12,}/, // 云平台访问密钥
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/i,
  /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\./, // JWT
  /(?:api[\s_-]?key|access[\s_-]?key|secret|token|password|passwd|pwd|密码|口令|密钥|秘钥|令牌|验证码|パスワード)\s*(?:[:：=]|是|为|は)\s*\S+/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
// i18n-ignore：匹配规则
const PII_PATTERNS: RegExp[] = [
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, // 邮箱
  /(?<!\d)1[3-9]\d{9}(?!\d)/, // 中国大陆手机号
  /\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}/, // 国际电话
  /(?<!\d)\d{17}[\dXx](?!\d)/, // 身份证号
  /(?<!\d)\d{16,19}(?!\d)/, // 银行卡号
  /(?:身份证|护照号|社保号|住址|家庭地址|家住|マイナンバー)/,
];
// i18n-ignore：匹配规则（别人 + 个人信息）
const OTHERS_PII =
  /(?:他|她|同事|老板|上司|领导|客户|朋友|家人|父母|爸爸|妈妈|老婆|老公|妻子|丈夫|孩子|儿子|女儿|[一-鿿]{1,3}(?:先生|女士|小姐)|小[一-鿿])(?:的)?(?:电话|手机|手机号|邮箱|地址|住址|生日|年龄|身份证|病|病情|健康|工资|薪水|收入|婚姻)|\b(?:his|her|their|manager's|colleague's|boss's|wife's|husband's)\s+(?:home\s+)?(?:address|phone|birthday|salary|email|health)/i;
// i18n-ignore：匹配规则（数字 + 业务单位 / 货币 / 指标名）
const BUSINESS_NUMBER: RegExp[] = [
  /\d[\d,.]*\s*(?:%|％|元|块|万|亿|美元|日元|円|USD|CNY|JPY|RMB|单|笔|个客户|次点击|次曝光|件)/i,
  /[$¥￥€£]\s*\d/,
  /\b(?:ROAS|ROI|CTR|CPC|CPM|CPA|CVR|GMV|ARPU|LTV|DAU|MAU|UV|PV)\b\s*(?:是|为|=|:|：|达到|约)?\s*\d/i,
  /(?:花费|消耗|预算|销售额|营收|收入|利润|转化率|点击率|成本|订单量)\s*(?:是|为|=|:|：|达到|约)?\s*\d/,
];
// i18n-ignore：匹配规则（一次性的请求：祈使开头，或者带着「这次 / 今天」这类时间限定）
const ONE_OFF: RegExp[] = [
  /^(?:帮我|帮忙|请|麻烦|给我|替我)/,
  /(?:这次|本次|这一次|今天|明天|昨天|刚才|马上|今晚|下午[一二三四五六七八九十\d]+点)/,
  /^(?:please|can you|could you|help me)\b/i,
  /\b(?:this time|today|tomorrow|right now|tonight)\b/i,
  /(?:今回|今日|明日)/,
];

/**
 * 这条内容能不能进个人记忆：能记返回 null，否则返回原因。
 * agentWritten：Agent / 后台整理写的（不是用户自己在设置页写的）——另查实现细节（工具名、字段名、内部编号、路径；稳定性反馈 M5），
 * 记忆会显示给用户、也会带进以后的对话。
 */
export function memoryRejectReason(content: string, o: { agentWritten?: boolean; /** 用户自己写过的话（里面的词不算外露） */ question?: string } = {}): MemoryRejectReason | null {
  const s = String(content ?? "").trim();
  if (!s) return "empty";
  if (s.length > MEMORY_CONTENT_MAX) return "too_long";
  if (SECRET_PATTERNS.some((r) => r.test(s))) return "secret";
  // 别人的个人信息先判：「同事的手机号」里没有号码本身，也不能记
  if (OTHERS_PII.test(s)) return "others_pii";
  if (PII_PATTERNS.some((r) => r.test(s))) return "pii";
  if (BUSINESS_NUMBER.some((r) => r.test(s))) return "business_number";
  if (ONE_OFF.some((r) => r.test(s))) return "one_off";
  if (o.agentWritten && (implementationLeaks(s, { question: o.question }).length || markupKinds(s).size)) return "implementation";
  return null;
}

// ---------------------------------------------------------------- 切分与相似度

const CJK = /[぀-ヿ㐀-鿿]/;
// i18n-ignore：虚字（含它们的字对不当关键词）
const STOP_CHARS = new Set([..."我你您他她它们的了吗呢吧啊呀是在和与及或也都就还要把被让给请帮这那个一些么什怎样么得地着过很再又并对向从为可以能会想用"]);
const STOP_WORDS = new Set(["the", "a", "an", "and", "or", "to", "of", "in", "on", "for", "with", "is", "are", "be", "me", "my", "i", "you", "your", "it", "this", "that", "please", "can", "could", "help", "user", "users", "about"]);

/** 正文 → 关键词：中文 / 日文连续的字切成字对（去掉含虚字的），英文、数字按词（至少 2 个字符，去掉常用虚词） */
export function queryTokens(text: string): string[] {
  const s = String(text ?? "").toLowerCase();
  const out = new Set<string>();
  for (const w of s.match(/[a-z0-9][a-z0-9_.-]*/g) ?? []) if (w.length >= 2 && !STOP_WORDS.has(w)) out.add(w);
  for (const run of s.match(/[぀-ヿ㐀-鿿]+/g) ?? []) {
    const chars = [...run];
    for (let i = 0; i + 1 < chars.length; i++) {
      if (STOP_CHARS.has(chars[i]) || STOP_CHARS.has(chars[i + 1])) continue;
      out.add(chars[i] + chars[i + 1]);
    }
  }
  return [...out];
}

/** 一段文字命中了几个关键词 */
export function scoreText(tokens: string[], hay: string): number {
  const h = String(hay ?? "").toLowerCase();
  let n = 0;
  for (const t of tokens) if (h.includes(t)) n++;
  return n;
}

const grams = (s: string): Set<string> => {
  const t = String(s ?? "").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, " ").trim();
  const out = new Set<string>();
  for (const w of t.split(" ")) {
    if (!w) continue;
    if (CJK.test(w)) {
      const c = [...w];
      if (c.length === 1) out.add(w);
      for (let i = 0; i + 1 < c.length; i++) out.add(c[i] + c[i + 1]);
    } else out.add(w);
  }
  // 「用户」是每条记忆都有的主语，不算相同之处
  out.delete("用户");
  out.delete("user");
  return out;
};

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

/** 话题明显变了：新一句有足够多的关键词，且和之前说过的几乎不重合（参考聊天记录在后续轮次再取一次的时机） */
export function topicShifted(message: string, earlier: string[]): boolean {
  const q = queryTokens(message);
  if (q.length < 4) return false;
  const before = earlier.join("\n");
  const hit = scoreText(q, before);
  return hit / q.length < 0.15;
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
