// 常见广告 / 电商 / 分析平台的名字（语言无关设计 WP13，审计 #18 #46 #108）：用户的话里点名了哪些平台。
// 平台名是专名，跨语言基本一样（拉丁字母写法 + 中日韩泰的音译）；这里只认名字本身，不认「是不是在问数」「是不是要接入」——
// 那是意图判断（server/engine/decide/kinds/intent.ts）的事，拿不准时交给主模型（常驻的「已接 / 未接平台」，server/engine/platform-status.ts）。
// 用在三处，都是「快路」：没命中只是少一行「X 的数据还没接入」与按钮、少一句隐藏提示，回答照常（主模型看得到哪些平台没接）：
//   - 回答下面服务端固定写的「X 的数据还没接入 · 连接 X / 上传表格」（server/engine/connect-first.ts offerMissing）；
//   - 隐藏提示「用户问到的 X 还没接入」（server/engine/intent-hints.ts）；
//   - 先接后答要不要等意图判断（candidate：只在点名了没接好的标准平台时等，结论只看意图判断）。
// 同时是普通词的名字（西语 / 葡语的 meta = 目标，x = 乘、按，英文 line / online）只认专名写法（大写开头 / 全大写、前后不连字母或数字）：
// 「¿Vamos bien con la meta de ROAS?」「ROAS x campaña」「3x ROAS」「online sales」都不算点名（审计 #108）。
import type { StandardPlatform } from "./ontology/standard-actions.ts";

export type PlatformName = {
  /** 标识（连接按钮的 key） */
  key: string;
  /** 显示名（平台名本身，界面上「X 的数据还没接入」「连接 X」） */
  label: string;
  /** 有数据包的标准平台（接没接按数据包判断：集成可用、连上了、动作齐） */
  standard?: StandardPlatform;
  /** 意图判断里「要接这个平台」的类别（connect_platform:<intent>） */
  intent?: string;
  /** 专名写法：命中就算点名 */
  re: RegExp;
  /** 宽松写法（含小写的普通词）：只用来决定先接后答要不要等意图判断，结论不看它 */
  loose?: RegExp;
};

// i18n-ignore：按用户的话认平台名（快路：没命中只是少一行「X 的数据还没接入」与按钮、少一句提示，回答照常，主模型看得到哪些平台没接）
export const PLATFORM_NAMES: PlatformName[] = [
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）。meta 小写在西语 / 葡语里是「目标」，只认 Meta / META
  { key: "meta", label: "Meta", standard: "meta", intent: "meta", re: /(?<![A-Za-z0-9])(Meta|META|Facebook|FACEBOOK|facebook|FB|Instagram|instagram|IG)(?![A-Za-z0-9])|脸书|メタ広告|フェイスブック|インスタグラム|메타 ?광고|페이스북|인스타그램|เฟซบุ๊ก/, loose: /(?<![a-z0-9])(meta|facebook|fb|instagram)(?![a-z0-9])/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）
  { key: "google_ads", label: "Google Ads", standard: "google_ads", intent: "google_ads", re: /google\s*ads|谷歌广告|グーグル広告|google\s*広告|구글 ?(광고|애즈)/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）
  { key: "ga4", label: "GA4", standard: "ga4", intent: "ga4", re: /(?<![a-z0-9])ga4(?![a-z0-9])|google\s*analytics|谷歌分析|グーグルアナリティクス|구글 ?애널리틱스/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）
  { key: "shopify", label: "Shopify", standard: "shopify", intent: "shopify", re: /shopify|ショッピファイ|쇼피파이/i },
  { key: "ptengine", label: "Ptengine", standard: "ptengine", re: /ptengine/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）
  { key: "tiktok", label: "TikTok", intent: "tiktok_ads", re: /tiktok|抖音广告|巨量引擎|ティックトック|틱톡|ติ๊กต็อก/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）
  { key: "douyin", label: "抖音", re: /抖音(?!广告)|douyin|더우인|ドウイン/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）
  { key: "xiaohongshu", label: "小红书", re: /小红书|小紅書|xiaohongshu|rednote|샤오훙수|샤오홍슈|シャオホンシュー/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）
  { key: "kuaishou", label: "快手", re: /快手|kuaishou|콰이쇼우|クアイショウ/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）
  { key: "weibo", label: "微博", re: /微博|weibo|웨이보/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）
  { key: "bilibili", label: "B 站", re: /(?<![A-Za-z0-9])[Bb] ?站|bilibili|빌리빌리/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）。line / online 是普通词，只认 LINE（全大写）或「LINE 広告 / line ads」
  { key: "line_ads", label: "LINE 広告", intent: "line_ads", re: /(?<![A-Za-z0-9])LINE(?![A-Za-z0-9])|(?<![A-Za-z])[Ll][Ii][Nn][Ee] ?(広告|广告|[Aa][Dd][Ss](?![A-Za-z]))|라인 ?광고|ไลน์/ },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）
  { key: "amazon", label: "Amazon Ads", re: /amazon\s*ads|亚马逊广告|アマゾン広告|아마존 ?광고/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）
  { key: "linkedin", label: "LinkedIn", re: /linkedin|领英|링크드인/i },
  { key: "pinterest", label: "Pinterest", re: /pinterest|핀터레스트/i },
  { key: "snapchat", label: "Snapchat", re: /snapchat|스냅챗/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）
  { key: "youtube", label: "YouTube", re: /youtube|油管|유튜브|ユーチューブ/i },
  // i18n-ignore：同上（快路：没命中只是少一行与按钮）。x 是普通的乘号 / 介词（「3x ROAS」「ROAS x campaña」），只认单独的大写 X 或 Twitter
  { key: "x", label: "X", re: /(?<![A-Za-z0-9])X(?![A-Za-z0-9])|[Tt]witter|TWITTER|推特|트위터|ツイッター/ },
];

/** 这句话点名了哪些平台（专名写法；同一个平台只算一次，顺序同 PLATFORM_NAMES） */
export function namedPlatforms(text: string): PlatformName[] {
  const t = String(text ?? "").slice(0, 2000);
  if (!t.trim()) return [];
  return PLATFORM_NAMES.filter((p) => p.re.test(t));
}

/** 宽松地看点名了哪些标准平台（含小写的普通词写法）：只用来决定要不要等意图判断 */
export function looselyNamedStandard(text: string): StandardPlatform[] {
  const t = String(text ?? "").slice(0, 2000);
  return PLATFORM_NAMES.filter((p) => p.standard && ((p.loose ?? p.re).test(t) || p.re.test(t))).map((p) => p.standard!);
}

/** 意图判断「要接这个平台」的类别对应的平台（connect_platform:<intent>） */
export const platformOfIntent = (intent: string): PlatformName | null => {
  const m = /^connect_platform:(.+)$/.exec(intent);
  return m ? (PLATFORM_NAMES.find((p) => p.intent === m[1]) ?? null) : null;
};

/** 工作空间里的集成名 / 标识 / 说明里写着这个平台（没有数据包的平台按名字认接没接） */
export const nameMentions = (p: PlatformName, s: string): boolean => p.re.test(s) || (!!p.loose && p.loose.test(s));
