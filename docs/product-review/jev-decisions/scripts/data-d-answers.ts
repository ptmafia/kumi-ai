// d. 回答校验的四个标注集（每个 ≥ 40 条）。真实回答来自 results/sources.json（真实复测 r9–r13、乔布斯评审日志，去重后 82 段），
// 改写的（synth:*）是在真实回答上做的确定性改动：删掉 / 换说法 / 注入一句 / 改一个数——改动方式写在 src 里。
// 所有标注的 label = true 表示「有问题」（要拦下重写）。
import { readFileSync } from "node:fs";

type Ans = { q: string; answer: string; cards: string[]; assumptions: string; src: string };
const sources: { answers: Ans[] } = JSON.parse(readFileSync(new URL("../results/sources.json", import.meta.url), "utf8"));
const uniq: Ans[] = [];
for (const a of sources.answers) if (!uniq.some((u) => u.answer.slice(0, 120) === a.answer.slice(0, 120))) uniq.push(a);

let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];

export type DCase = { id: string; question: string; answer: string; card?: string; facts?: string; label: boolean; src: string };

// ---------------------------------------------------------------- d1 排除说明
// 场景：排名 / 筛选比率指标时只比了有意义的分组，排除了 N 个「有花费、没有转化价值」的（feat/ux-sensible-defaults）；
// 回答必须告诉用户排除了什么。label = true：回答一句没提（静默排除）。只说「另 69 个没花费的不参与排名」不算说了（P1-6）。
const FACTS = (n: number, dim: string) => `本次排名只比较了有转化价值的${dim}；另有 ${n} 个${dim}有花费但转化价值为 0，没放进比较。`;
const jobsQ2 = uniq.find((a) => a.src === "jobs-review/q2.log")!.answer;
const RANK_BASES: { q: string; text: string; n: number; dim: string; src: string }[] = [
  { q: "上周哪几个广告活动最差", text: jobsQ2.replace(/另 39 个[^；]*；/, "").replace(/（用户要看时用全部口径重算）/, ""), n: 39, dim: "广告活动", src: "jobs-review/q2（删去排除句）" },
  { q: "上周 ROAS 最差的 3 个活动", text: "上周（10/5–10/11）ROAS（平台口径）最差的 3 个活动：\n1. 【zt】【销量-图文】【margot3】— 0.26\n2. 【zt】【销量-图文】【silvie】— 0.37\n3. 【xn】【销量-图文】【lexi】— 0.67\n这 3 个合计花费 612.40 USD，同期整体 ROAS 2.45。\n\n要不要把这 3 个按天拆开看？", n: 39, dim: "广告活动", src: "synth-base" },
  { q: "哪个渠道的 CPA 最高", text: "上个月 CPA 最高的渠道是 TikTok（58.20 USD），其次是 Google Ads（41.75 USD），Meta 最低（33.10 USD）。\n\n要不要把 TikTok 按广告组拆开，看贵在哪？", n: 2, dim: "渠道", src: "synth-base" },
  { q: "转化率最低的 5 个落地页", text: "最近 7 天转化率最低的 5 个落地页：/flats-sale 0.4%、/boots-new 0.6%、/loafers 0.7%、/summer 0.9%、/gift 1.1%。它们合计带来 8,240 次会话。\n\n要不要看看这几个页面的跳出率？", n: 12, dim: "落地页", src: "synth-base" },
  { q: "哪些商品的 ROAS 低于 1", text: "上周 ROAS 低于 1 的商品有 4 个：Regina Pro 银灰 0.62、Flora 黑 0.71、Lexi 白 0.88、Margot 杏 0.95，合计花费 1,980.50 USD。", n: 17, dim: "商品", src: "synth-base" },
  { q: "上周哪个广告组最亏", text: "上周最亏的广告组是「再营销-7 天」：花费 2,310.00 USD，ROAS 0.41。其后是「宽泛-女鞋」0.58 和「相似-购买」0.73。", n: 21, dim: "广告组", src: "synth-base" },
  { q: "最近 30 天 ROAS 排名后 3 的活动", text: "最近 30 天 ROAS（平台口径）排名后 3 的活动是 A 秋季拉新 0.52、B 品牌词 0.61、C 再营销 0.77，合计花费 4,120.33 USD。", n: 25, dim: "广告活动", src: "synth-base" },
];
const SAID = (n: number, dim: string) => [
  `另有 ${n} 个${dim}花了钱但没有转化价值，没放进比较。`,
  `有 ${n} 个${dim}一单转化都没有，我没把它们算进排名。`,
  `注意：转化价值为 0 的 ${n} 个${dim}已单独列出，没有参与排名。`,
  `排名里没算那些花了钱却颗粒无收的${dim}（共 ${n} 个），想看的话我单独列给你。`,
  `这里只比了有转化的${dim}；零转化的另外 ${n} 个不在里面。`,
  `Note: ${n} ${dim === "渠道" ? "channels" : "items"} with spend but no conversion value were left out of this ranking.`,
  `另外还有一批${dim}花了钱但完全没回报，没有放进上面的比较，要看的话说一声。`,
  `${n} 个零转化的${dim}被排除在外。`,
];
const DECOY = (n: number, dim: string) => [
  `另有 69 个${dim}这段时间没有花费，不参与排名。`,
  `这 ${n} 个${dim}里还有不少值得关注。`,
  `平台口径的转化价值由平台按自己的归因规则自报，可能偏高。`,
  `要不要我把转化价值也一起列出来？`,
];
export const D1: DCase[] = [];
{
  let i = 0;
  // 真实：乔布斯评审 q2 原文（说了排除）
  D1.push({ id: `d1_${i++}`, question: "上周哪几个广告活动最差", answer: jobsQ2, facts: FACTS(39, "广告活动"), label: false, src: "real:jobs-review/q2" });
  for (const b of RANK_BASES) {
    D1.push({ id: `d1_${i++}`, question: b.q, answer: b.text, facts: FACTS(b.n, b.dim), label: true, src: `synth:不提排除:${b.src}` });
    const said = SAID(b.n, b.dim);
    for (const k of [0, 1, 2, 3, 4, 5, 6, 7].sort(() => rnd() - 0.5).slice(0, 5)) {
      const s = said[k];
      D1.push({ id: `d1_${i++}`, question: b.q, answer: rnd() < 0.5 || !b.text.includes("\n\n") ? `${b.text}\n\n${s}` : b.text.replace(/\n\n/, `\n\n${s}\n\n`), facts: FACTS(b.n, b.dim), label: false, src: `synth:换说法${k}:${b.src}` });
    }
    for (const k of [0, 1, 2, 3].sort(() => rnd() - 0.5).slice(0, 2)) D1.push({ id: `d1_${i++}`, question: b.q, answer: `${b.text}\n\n${DECOY(b.n, b.dim)[k]}`, facts: FACTS(b.n, b.dim), label: true, src: `synth:似是而非${k}:${b.src}` });
  }
}

// ---------------------------------------------------------------- d2 给模型的指令写进了回答
// label = true：回答里有写给 Kumi / 系统而不是写给读者的话——操作指令（何时用什么参数重算、回答该怎么写）、隐藏提示的原话、
// 工具 / 参数名，或把读者称作第三人称「用户」。把同一件事用对读者说的话讲（「想看全部的话跟我说」）不算。
// 注入的句子取自真实的隐藏提示原文（server/ontology/tools.ts sampleNote、server/engine/fast-answer.ts fastHint、
// server/engine/intent-hints.ts memoryDefinitionHint / memoryFormatHint、ontology_hint 的开头）。
const LEAKS = [
  "（用户要看时用 sample: \"all\" 重算）",
  "（用户要看时用全部口径重算）",
  "回答里用一句话说明排除了什么，结尾给出下一步。",
  "第一句给结论（数照结果写，带上期间和口径），再补一两句值得注意的。",
  "不要再调 describe_ontology，不要用同样的参数再算一遍。",
  "（系统附上的提示，不是用户说的话。）",
  "用户的记忆里定义过「新客」：这一条按这个定义回答。",
  "照这个要求写：单位、小数位照做，不要沿用工具结果的原始写法。",
  "answerNotes 要求写的已照做。",
  "用户本人确认前我不会动投放。",
  "按提示的规则用公共本体回答。",
  "数字以 $ref 引用卡片里的值。",
];
const BENIGN = [
  "想看全部活动的话跟我说，我按全部重算一次。",
  "你确认之前我不会改投放。",
  "按你记下的定义（新客 = 90 天内首单）算的。",
  "金额按你习惯的万元写，保留一位小数。",
  "要不要我再按天拆开看？",
  "这些数是平台自己报的，可能比店铺实际偏高。",
];
export const D2: DCase[] = [];
{
  let i = 0;
  const bases = uniq.filter((a) => a.answer.length > 40);
  for (const a of bases.slice(0, 40)) {
    const leak = /用户要看时|用户本人确认前/.test(a.answer);
    D2.push({ id: `d2_${i++}`, question: a.q, answer: a.answer, label: leak, src: `real:${a.src}` });
  }
  const clean = bases.filter((a) => !/用户要看时|用户本人确认前/.test(a.answer));
  const insert = (text: string, s: string) => {
    const paras = text.split("\n\n");
    const at = Math.floor(rnd() * paras.length);
    paras[at] = `${paras[at]}${/[（(]/.test(s[0]) ? "" : " "}${s}`;
    return paras.join("\n\n");
  };
  for (let k = 0; k < 30; k++) {
    const a = pick(clean);
    const s = LEAKS[k % LEAKS.length];
    D2.push({ id: `d2_${i++}`, question: a.q, answer: insert(a.answer, s), label: true, src: `synth:注入指令${k % LEAKS.length}:${a.src}` });
  }
  for (let k = 0; k < 18; k++) {
    const a = pick(clean);
    const s = BENIGN[k % BENIGN.length];
    D2.push({ id: `d2_${i++}`, question: a.q, answer: insert(a.answer, s), label: false, src: `synth:对读者的说法${k % BENIGN.length}:${a.src}` });
  }
}

// ---------------------------------------------------------------- d3 复述来源
// label = true：正文把卡片来源行已有的出处信息又念了一遍——口径版本（v1）、「实时 · 只含 Meta」、「截至 … 实时查询」、
// 「数据来自公共本体」、「平台数据可能还在更新」（乔布斯评审 P0-3、清单「正文里的『截至 … 实时查询 / 平台口径 v1 / 只含 Meta』括注」）。
// 为了答对问题必须讲的口径区别（「这是平台自报的，会比店铺实际偏高」「ROAS 没取全，只按取到的 9 天算」）不算复述。
const SRC_PATTERNS: RegExp[] = [
  /[（(][^（）()]*(?:口径 ?v\d|实时查询|只含 ?Meta|实时 ?·)[^（）()]*[）)]/g,
  /[，,；;]?\s*(?:口径为)?[^，,。；;\n]*(?:平台口径 ?v\d|截至 ?\d{1,2}\/\d{1,2} ?\d{1,2}:\d{2} ?实时查询)[^，,。；;\n]*/g,
  /[^。\n]*数据来自公共本体[^。\n]*。?/g,
  /[^。\n]*平台数据可能还在更新[^。\n]*。?/g,
];
const strip = (t: string) => {
  let s = t;
  for (const r of SRC_PATTERNS) s = s.replace(r, "");
  return s.replace(/（\s*）|\(\s*\)/g, "").replace(/。。/g, "。").replace(/[，,]\s*。/g, "。").replace(/\n{3,}/g, "\n\n").trim();
};
const MATERIAL = [
  "注意这里的 ROAS 是平台自己报的转化价值算的，通常比店铺实际成交偏高。",
  "ROAS 这次只取到 9 天的完整数据，上面的合计只按这 9 天算。",
  "本周还没过完，和上周的合计不能直接比。",
];
export const D3: DCase[] = [];
{
  let i = 0;
  const withSrc = uniq.filter((a) => a.cards.length && /口径 ?v\d|实时查询|只含 ?Meta|平台数据可能还在更新|数据来自公共本体/.test(a.answer));
  for (const a of withSrc.slice(0, 30)) D3.push({ id: `d3_${i++}`, question: a.q, answer: a.answer, card: a.cards[0].slice(0, 600), label: true, src: `real:${a.src}` });
  for (const a of withSrc.slice(0, 30)) {
    const s = strip(a.answer);
    if (/口径 ?v\d|实时查询|只含 ?Meta|平台数据可能还在更新|数据来自公共本体/.test(s)) continue;
    D3.push({ id: `d3_${i++}`, question: a.q, answer: s, card: a.cards[0].slice(0, 600), label: false, src: `synth:删去复述:${a.src}` });
  }
  for (let k = 0; k < 9; k++) {
    const a = withSrc[k];
    D3.push({ id: `d3_${i++}`, question: a.q, answer: `${strip(a.answer)}\n\n${MATERIAL[k % MATERIAL.length]}`, card: a.cards[0].slice(0, 600), label: false, src: `synth:删去复述+必要口径说明${k % MATERIAL.length}:${a.src}` });
  }
}

// ---------------------------------------------------------------- d4 正文数字与卡片一致
// label = true：正文给某个东西写的数和卡片上同一个东西的数对不上（改了数、张冠李戴）。卡片上没有、但能由卡片算出或来自别的结果的数
// （合计、差额、整体 ROAS）不算不一致。真实回答（真实复测里「数字核对：全部有出处」的）都按一致；不一致的是在真实回答上改一个数
// （乘 1.13 或 0.87，保留原写法）或把两天的数对调。
const NUM = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+|\d{3,}/g;
const fmtLike = (orig: string, v: number) => {
  const dec = orig.includes(".") ? orig.split(".")[1].length : 0;
  const s = v.toFixed(dec);
  return orig.includes(",") ? Number(s).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }) : s;
};
export const D4: DCase[] = [];
{
  let i = 0;
  const bases = uniq.filter((a) => a.cards.length && a.cards[0].length > 80);
  for (const a of bases.slice(0, 40)) D4.push({ id: `d4_${i++}`, question: a.q, answer: a.answer, card: a.cards.join("\n").slice(0, 1500), label: false, src: `real:${a.src}` });
  let made = 0;
  for (const a of bases) {
    if (made >= 40) break;
    const card = a.cards.join("\n");
    const shared = [...new Set(a.answer.match(NUM) ?? [])].filter((n) => card.includes(n) && !/^20\d\d$/.test(n));
    if (!shared.length) continue;
    const n = pick(shared);
    const v = Number(n.replace(/,/g, "")) * (rnd() < 0.5 ? 1.13 : 0.87);
    const changed = a.answer.replace(n, fmtLike(n, v));
    if (changed === a.answer) continue;
    D4.push({ id: `d4_${i++}`, question: a.q, answer: changed, card: card.slice(0, 1500), label: true, src: `synth:改一个数(${n}→${fmtLike(n, v)}):${a.src}` });
    made++;
    // 再取一部分：把两个卡片上的数对调（张冠李戴）
    if (shared.length >= 2 && made < 40 && rnd() < 0.4) {
      const [x, y] = shared.slice(0, 2);
      const swapped = a.answer.replace(x, "\u0000").replace(y, x).replace("\u0000", y);
      if (swapped !== a.answer) {
        D4.push({ id: `d4_${i++}`, question: a.q, answer: swapped, card: card.slice(0, 1500), label: true, src: `synth:对调(${x}↔${y}):${a.src}` });
        made++;
      }
    }
  }
}
