// 一段文字里汉字 / 假名部分是日文还是中文（server/engine/language-reminder.ts 的回复语言提醒、shared/eval-gate.ts 的回答语言共用）。
// 不能「有假名就是日文」：中文用户常整段贴日文商品名、活动名（「主推商品：[Regina Pro] スクエアトゥ…」，演示空间 2026-10-15
// 因此整轮改用日文回答）。平假名才是日文句子的证据（助词、词尾）；商品名多是片假名。所以：
// - 有平假名：没有简体字，或平假名远多于简体字 → 日文；否则中文（中文句子里夹着带平假名的名字）。
// - 只有片假名：没有汉字 → 日文（「キャンペーン一覧」以外的纯片假名短语）；有汉字时比简体字和日本新字体，哪边多算哪边，一样多认不准。

const HIRA = /[ぁ-ゟ]/g;
const KATA = /[゠-ヿ]/g;
const HAN = /[㐀-䶿一-鿿]/g;
/** 只在简体中文里出现的常用字（日文写作 這・個・們… 或根本不用） */
const ZH_ONLY = /[们这个么吗呢帮给说还让对时该吧哪谁怎为没过从现库货钱买卖发问题价销订单广应动黑经运额据账户费览图]/g;
/** 只在日文里出现的新字体 / 国字（中文写作 覽・黑・賣/卖…） */
const JA_ONLY = /[覧黒売発図価円駅気楽広変戦単対済続総様頼歳検営応鉄拡払険実転労働込枠畑峠辻経拠戸]/g;
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

/** 汉字 / 假名部分的语言："mixed" = 片假名 + 汉字但分不出来（调用方按界面语言等别的线索定）；没有汉字和假名返回 null */
export function cjkLanguage(text: string): "ja" | "zh" | "mixed" | null {
  const hira = count(text, HIRA);
  const kata = count(text, KATA);
  const zh = count(text, ZH_ONLY);
  if (hira) return zh === 0 || hira > 4 * zh ? "ja" : "zh";
  const han = count(text, HAN);
  if (kata) {
    if (!han) return "ja";
    const ja = count(text, JA_ONLY);
    return ja > zh ? "ja" : zh > ja ? "zh" : "mixed";
  }
  return han ? "zh" : null;
}

/** 有没有只在简体中文里出现的字（纯汉字的短语在日文界面里默认按日文起草，有简体字时按中文） */
export const hasSimplifiedOnly = (text: string): boolean => count(text, ZH_ONLY) > 0;
