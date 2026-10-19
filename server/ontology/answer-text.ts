// 回答文字的口径一致（乔布斯评审 2026-10-17 P0-3 / P0-4 / P1-6 / P2-1）：给模型的现成写法与说明，集中在这里，compute_metric（tools.ts）只调用。
//   - 指标的叫法：这套本体里没有别的口径时，正文、卡片标题、列名一律用去掉「（平台口径）/（平台自报）」的叫法（plainMetricTitle / plainMeasureTitle）；
//     口径只在卡片的「怎么算的」里写一次。同一个指标有两种口径时照旧写全名（不然分不清）。
//   - 金额的写法：和卡片同一个函数（shared/number-text.ts），结果里给现成的 text，正文照抄；
//   - 排名排除了什么：服务端写好一句（sampleSentence），「我做的选择」、正文、表格脚注三处同一组数；
//   - 给模型的说明只写事实和示范句，不写「用户要看时…」这类会被照抄进回答的指令（指令放进工具参数说明）。
import { interpolate, LOCALE_TAG, type Locale, type Params } from "../../shared/i18n/index.ts";
import { amountText } from "../../shared/number-text.ts";
import { basisFamilies } from "./basis.ts";
import type { OntologyRuntime, RuntimeMeasure } from "./runtime.ts";
import type { SampleRule } from "./metrics.ts";
import type { TrustBasis } from "../../shared/ontology/trust.ts";

// i18n-ignore：给模型看的说明（中文）
const zh = (message: string, params?: Params) => interpolate(message, params);

/** 标题末尾的括注（「ROAS（平台口径）」→「ROAS」）；没有括注原样 */
const PAREN = /^(.*?)\s*[（(]([^（）()]+)[）)]\s*$/;
export const stripQualifier = (t: string) => (PAREN.exec(t)?.[1] ?? t).trim() || t;

/** 这个叫法（去掉括注后）在本体里只指一种口径：没有口径族、也没有别的指标标题去掉括注后和它相同 */
function unambiguous(rt: OntologyRuntime, base: string, self?: string): boolean {
  const others = [...rt.metrics.values()].filter((m) => m.name !== self && stripQualifier(m.def.title) === base);
  // 同一个叫法的另一个指标：只有是同一个量（度量标题去括注后对上，例如度量「转化价值（平台自报）」和指标「转化价值（平台口径）」）才不算撞
  if (others.length > 1) return false;
  for (const f of basisFamilies(rt)) if (stripQualifier(f.term) === base || f.variants.some((v) => stripQualifier(v.title) === base)) return false;
  return true;
}

/** 指标在正文、卡片里的叫法：没有歧义时去掉口径括注，有别的口径时写全名 */
export function plainMetricTitle(rt: OntologyRuntime, name: string): string | null {
  const m = rt.metrics.get(name);
  if (!m) return null;
  const base = stripQualifier(m.def.title);
  if (base === m.def.title) return m.def.title;
  return unambiguous(rt, base, name) ? base : m.def.title;
}

/** 度量（比率的分子、分母）的叫法：同上（「转化价值（平台自报）」→「转化价值」） */
export function plainMeasureTitle(rt: OntologyRuntime, title: string): string {
  const base = stripQualifier(title);
  if (base === title) return title;
  const same = [...rt.metrics.values()].filter((m) => stripQualifier(m.def.title) === base);
  if (same.length > 1) return title;
  for (const f of basisFamilies(rt)) if (stripQualifier(f.term) === base || f.variants.some((v) => stripQualifier(v.title) === base)) return title;
  return base;
}

/** 度量是不是金额（属性类型是 currency） */
export function isCurrencyMeasure(rt: OntologyRuntime, m: RuntimeMeasure | null | undefined): boolean {
  if (!m?.property) return false;
  const t = rt.types.get(m.onType);
  return t?.properties.find((p) => p.name === m.property)?.type === "currency";
}

/** 金额写法（与卡片同一个函数） */
export const moneyText = (v: number, currency: string, locale: Locale = "zh", o: { digits?: number } = {}) => amountText(v, currency, LOCALE_TAG[locale] ?? "zh-CN", o);

const signedMoney = (v: number, c: string, locale: Locale) => (v > 0 ? "+" : "") + moneyText(v, c, locale);
type Valued = { value?: number | null; currency?: string; text?: string; previous?: number | null; previousText?: string; diff?: number; diffText?: string };
/**
 * 金额类结果给现成的写法 text（和卡片一字不差）：合计、前 N 合计、取全日子的合计、上一期合计；行数不多（≤ 30）时每行也给。
 * 不是金额、或不知道币种时不加。就地改。
 */
export function addAmountTexts(out: Record<string, unknown>, format: string | undefined, locale: Locale = "zh"): void {
  if (format !== "currency") return;
  const cur = typeof out.currency === "string" ? out.currency : undefined;
  const put = (x: unknown) => {
    const v = x as Valued | undefined;
    const c = v?.currency ?? cur;
    if (v && typeof v.value === "number" && Number.isFinite(v.value) && c) v.text = moneyText(v.value, c, locale);
    // 和上一期对比的行：上一期与差值也给现成写法（差值带正负号）
    if (v && typeof v.previous === "number" && Number.isFinite(v.previous) && c) v.previousText = moneyText(v.previous, c, locale);
    if (v && typeof v.diff === "number" && Number.isFinite(v.diff) && c) v.diffText = signedMoney(v.diff, c, locale);
  };
  put(out.total);
  put(out.topTotal);
  put(out.completeTotal);
  put((out.previous as { total?: unknown } | undefined)?.total);
  // 合计的差值在 previous 上（previous.diff）：写法也放那里
  const prev = out.previous as (Valued & { total?: Valued }) | undefined;
  const pc = prev?.total?.currency ?? cur;
  if (prev && typeof prev.diff === "number" && Number.isFinite(prev.diff) && pc) prev.diffText = signedMoney(prev.diff, pc, locale);
  for (const t of Array.isArray(out.totals) ? out.totals : []) put(t);
  const rows = Array.isArray(out.rows) ? out.rows : [];
  if (rows.length <= 30) for (const r of rows) put(r);
}

/** 排名 / 筛选排除了什么（结果的 sample，「我替你做了这些选择」也用） */
export type SampleInfo = SampleRule & { numerator: string; denominator: string; dimension: string; /** 分母的币种（分母是金额时）：门槛按它写 */ currency?: string };

/** 门槛的写法：分母是金额时带币种（「US$40」），否则数字（「40」） */
export function thresholdText(x: Pick<SampleInfo, "threshold" | "currency">, locale: Locale = "zh"): string {
  // 门槛是取整过的数：整数不写「.00」
  return x.currency ? moneyText(x.threshold, x.currency, locale, Number.isInteger(x.threshold) ? { digits: 0 } : {}) : x.threshold.toLocaleString(LOCALE_TAG[locale] ?? "zh-CN");
}

/**
 * 没比的那几种写成一句（正文、表格脚注照抄；「我做的选择」按同一组数）：
 * 「另有 39 个广告活动有花费、没有转化价值，3 个花费不到 US$40，69 个没有花费，都没放进比较」
 */
export function sampleSentence(x: SampleInfo): string {
  const parts = [
    ...(x.zeroNumerator ? [zh("{n} 个{dim}有{den}、没有{num}", { n: x.zeroNumerator, dim: x.dimension, den: x.denominator, num: x.numerator })] : []),
    ...(x.belowThreshold ? [zh("{n} 个{den}不到 {t}", { n: x.belowThreshold, den: x.denominator, t: thresholdText(x) })] : []),
    ...(x.noDenominator ? [zh("{n} 个这段时间没有{den}", { n: x.noDenominator, den: x.denominator })] : []),
  ];
  if (!parts.length) return "";
  return zh("另有 {list}，都没放进比较", { list: parts.join("，") });
}

/**
 * 排名只比了有意义的样本时给模型的说明：事实 + 现成的一句（sample.say）。不写「用户要看时…」「用 sample 重算」这类指令
 * （会被照抄进回答，评审 P0-4；什么时候用 sample: "all" 写在参数说明里）。
 */
export function sampleNote(x: SampleInfo): string {
  return zh(
    "这次排名只比了 {kept} 个{dim}：{num}不为 0、{den}不低于 {t}（各{dim}{den}中位数的 20%，取整）。没比的那几种在 sample.say 里写好了：「{say}」——正文和表格脚注说到排除时照这一句写，数字一个不改、不拆开、不另算。回答下面会出现按钮「看 {zero} 个没有{num}的{dim}」，正文不用再提这个下一步",
    { kept: x.kept, dim: x.dimension, num: x.numerator, den: x.denominator, t: thresholdText(x), say: sampleSentence(x), zero: x.zeroNumerator },
  );
}

/** 指标叫法和本体标题不同（去掉了口径括注）时给模型的说明 */
export function plainTitleNote(title: string, plain: string): string {
  return zh("这个指标在正文、卡片标题和列名里都叫「{plain}」（本体里的全名是「{title}」；这套本体里它只有这一种口径，口径写在卡片的「怎么算的」里），全文同一个叫法", { plain, title });
}

/**
 * 只有平台口径这一种、用户也没说口径时替用户做的选择（乔布斯评审 P1-8：「上个月转化」按平台自报的购买次数算，没问、也没写进「我做的选择」）。
 * 只在正文叫法去掉了口径括注时给（标题本来就不带口径的「花费」不写）；口径族（有别的口径）由口径闸负责，这里不管。
 */
export function onlyBasisTrust(rt: OntologyRuntime, name: string, userText: string | undefined): TrustBasis | undefined {
  const m = rt.metrics.get(name);
  if (!m || m.def.perspective !== "platform") return undefined;
  const plain = plainMetricTitle(rt, name);
  if (!plain || plain === m.def.title) return undefined;
  // i18n-ignore：按用户的话认「说了口径」（快路：没命中只是在「我替你做了这些选择」多写一行替用户选的口径，不影响数字和回答）
  if (/平台|口径|platform|プラットフォーム|媒体/i.test(userText ?? "")) return undefined;
  return { why: "only", term: plain, chosen: { name, label: m.def.title }, alternatives: [] };
}
