// 共用的搜索匹配（docs/ui-lists.md「匹配」一节）：选择器、多选列表、页面级列表的客户端过滤都用这一份，
// 各处结果一致——同一个关键词在首页选择器、Agent 列表、成员页里找到的东西一样，排序也一样。
//
// 1. 归一化：NFKC（全角半角、兼容字符）、小写、平假名转片假名（「えいぎょう」能找到「エイギョウ」）、
//    去掉空白与常见标点（「销售-周报」「销售 周报」都能用「销售周报」找到）。
// 2. 拼音（只匹配名称）：全拼与首字母，例如「客服助手」→ kefuzhushou / kfzs。拼音库按需加载（loadPinyin）：
//    第一次输入英文字母时才去拉，不进首屏；加载完成前退回普通匹配，加载完通过 onPinyinReady 通知界面重算。
// 3. 打分：名称 > 拼音 > 描述 > 其他关键词；同一字段里 完全相同 > 前缀 > 词首 > 包含。
//    多个关键词用空格分开，全部命中才算命中（AND），分数相加。没命中返回 0。

const PUNCT = /[\s\p{P}\p{S}]+/gu;

/** 平假名 → 片假名（ぁ-ゖ 与 ァ-ヶ 码位差 0x60；ゝゞ 也一起转） */
function hiraToKata(s: string): string {
  return s.replace(/[ぁ-ゖゝゞ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
}

/** 归一化：比较用，不用于显示 */
export function normalize(s: string): string {
  return hiraToKata(s.normalize("NFKC").toLocaleLowerCase()).replace(PUNCT, "");
}

/** 把一段文字切成「词」并归一化：返回拼起来的文字与每个词在其中的起点（判断「词首」用） */
function words(s: string): { text: string; starts: Set<number> } {
  const parts = s
    .normalize("NFKC")
    // 驼峰处也算词首：salesReport → sales Report
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(PUNCT)
    .filter(Boolean);
  let text = "";
  const starts = new Set<number>();
  for (const p of parts) {
    const n = normalize(p);
    if (!n) continue;
    starts.add(text.length);
    text += n;
  }
  return { text, starts };
}

// ---------- 拼音（按需加载） ----------

type PinyinFn = (s: string) => { full: string; initials: string; starts: Set<number> } | null;
let pinyinOf: PinyinFn | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const HAN = /\p{Script=Han}/u;

/** 拼音库已经加载了吗 */
export const pinyinReady = (): boolean => !!pinyinOf;

/** 拼音库加载完成时通知（界面据此重新过滤）；返回取消订阅 */
export function onPinyinReady(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** 关键词里有英文字母时才需要拼音 */
export const wantsPinyin = (query: string): boolean => /[a-z]/i.test(query.normalize("NFKC"));

/** 按需加载拼音库（只加载一次；失败了下次再试，期间照常用普通匹配） */
export function loadPinyin(): Promise<void> {
  if (pinyinOf) return Promise.resolve();
  loading ??= import("pinyin-pro")
    .then(({ pinyin }) => {
      const cache = new Map<string, ReturnType<PinyinFn>>();
      pinyinOf = (s) => {
        if (!HAN.test(s)) return null;
        let hit = cache.get(s);
        if (hit !== undefined) return hit;
        const syl = pinyin(s, { toneType: "none", type: "array", nonZh: "consecutive", v: true }) as string[];
        let full = "";
        let initials = "";
        const starts = new Set<number>();
        for (const x of syl) {
          const n = normalize(x);
          if (!n) continue;
          starts.add(full.length);
          full += n;
          initials += n[0];
        }
        hit = { full, initials, starts };
        if (cache.size > 5000) cache.clear();
        cache.set(s, hit);
        return hit;
      };
      for (const cb of listeners) cb();
    })
    .catch(() => {
      loading = null;
    });
  return loading;
}

/** 测试用：换上同步的拼音实现（或者 null 模拟「还没加载」） */
export function __setPinyinForTest(fn: PinyinFn | null): void {
  pinyinOf = fn;
}

// ---------- 打分 ----------

export type MatchFields = {
  /** 名称（权重最高，也匹配拼音） */
  name: string;
  /** 描述 */
  description?: string;
  /** 其他也能搜到的文字：邮箱、所有者、路径、标签 */
  keywords?: (string | undefined | null)[];
};

const W = { exact: 100, prefix: 90, word: 80, contains: 70 } as const;

function fieldScore(token: string, f: { text: string; starts: Set<number> }, scale: number): number {
  if (!f.text) return 0;
  const at = f.text.indexOf(token);
  if (at < 0) return 0;
  if (f.text === token) return W.exact * scale;
  if (at === 0) return W.prefix * scale;
  // 任何一个词首开始的命中都算「词首」
  for (const s of f.starts) if (s > 0 && f.text.startsWith(token, s)) return W.word * scale;
  return W.contains * scale;
}

type Prepared = { name: { text: string; starts: Set<number> }; raw: string; desc?: { text: string; starts: Set<number> }; kw: { text: string; starts: Set<number> }[] };

function prepare(f: MatchFields): Prepared {
  return {
    raw: f.name,
    name: words(f.name),
    desc: f.description ? words(f.description) : undefined,
    kw: (f.keywords ?? []).filter((k): k is string => !!k).map(words),
  };
}

function tokenScore(token: string, p: Prepared): number {
  let best = fieldScore(token, p.name, 1);
  if (best >= W.prefix) return best;
  // 拼音：首字母前缀最像人在打的（kfzs），其次全拼前缀、音节开头、包含
  const py = /[a-z]/.test(token) && pinyinOf ? pinyinOf(p.raw) : null;
  if (py) {
    best = Math.max(best, fieldScore(token, { text: py.initials, starts: new Set() }, 0.75), fieldScore(token, { text: py.full, starts: py.starts }, 0.72));
  }
  if (p.desc) best = Math.max(best, fieldScore(token, p.desc, 0.45));
  for (const k of p.kw) best = Math.max(best, fieldScore(token, k, 0.4));
  return best;
}

/** 关键词拆成若干段（空格分隔，各自归一化；去掉归一化后为空的） */
export function queryTokens(query: string): string[] {
  return query
    .normalize("NFKC")
    .split(/\s+/)
    .map(normalize)
    .filter(Boolean);
}

/** 一条记录对一个关键词的得分：0 = 不匹配。关键词为空时所有记录都是 1 */
export function matchScore(query: string, fields: MatchFields): number {
  const tokens = queryTokens(query);
  if (!tokens.length) return 1;
  const p = prepare(fields);
  let sum = 0;
  for (const tk of tokens) {
    const s = tokenScore(tk, p);
    if (!s) return 0;
    sum += s;
  }
  return sum;
}

/**
 * 按关键词过滤并排序：只留下命中的，按得分从高到低；同分时保持原来的顺序（调用方先按「最近用过」或名称排好）。
 * 关键词为空时原样返回。
 */
export function searchItems<T>(items: readonly T[], query: string, fields: (item: T) => MatchFields): T[] {
  const tokens = queryTokens(query);
  if (!tokens.length) return [...items];
  const scored: { item: T; score: number; i: number }[] = [];
  items.forEach((item, i) => {
    const p = prepare(fields(item));
    let sum = 0;
    for (const tk of tokens) {
      const s = tokenScore(tk, p);
      if (!s) return;
      sum += s;
    }
    scored.push({ item, score: sum, i });
  });
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.item);
}

/** 名称排序（中文按拼音序；日文、英文按各自规则）：选择器「全部」组、列表的「名称」排序都用它 */
export function compareNames(a: string, b: string, locale = "zh"): number {
  return a.localeCompare(b, locale, { numeric: true, sensitivity: "base" });
}
