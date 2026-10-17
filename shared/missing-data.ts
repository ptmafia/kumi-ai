// 问到还没接入的平台（门槛 C02）：用户的话里点名了哪些常见平台。只用来给模型一句隐藏提示（server/engine/intent-hints.ts），
// 并让服务端在回答下面固定写一行「X 的数据还没接入」、给「连接 X / 上传表格」（server/engine/connect-first.ts offerMissingPlatforms）。
// 不拿它检查模型的回答（设计 docs/superpowers/specs/2026-10-17-language-agnostic-understanding-design.md 1.2：
// 「没说清就重写」在别的语言下会一直误判，已删掉）。

/**
 * 常见广告 / 电商平台的叫法：用户提到、工作空间里却没有它的系统集成时算「没接」。
 * 平台名本身多是拉丁字母或中文专名，跨语言基本一致。
 */
// i18n-ignore：按用户的话认平台名（快路：没命中只是少一句提示和回答下面的那一行与按钮，回答照常；不用于任何检查或拦截）
export const MISSING_PLATFORMS: [string, RegExp][] = [
  // i18n-ignore：同上（快路：没命中只是少一句提示和按钮）
  ["抖音", /抖音|douyin|tiktok|ティックトック/i],
  // i18n-ignore：同上（快路：没命中只是少一句提示和按钮）
  ["小红书", /小红书|xiaohongshu|rednote/i],
  // i18n-ignore：同上（快路：没命中只是少一句提示和按钮）
  ["快手", /快手|kuaishou/i],
  // i18n-ignore：同上（快路：没命中只是少一句提示和按钮）
  ["LINE 広告", /line ?広告|line ?广告|line ads/i],
  // i18n-ignore：同上（快路：没命中只是少一句提示和按钮）
  ["微博", /微博|weibo/i],
  // i18n-ignore：同上（快路：没命中只是少一句提示和按钮）
  ["B 站", /b ?站|bilibili/i],
  ["Pinterest", /pinterest/i],
  ["Snapchat", /snapchat/i],
  ["LinkedIn", /linkedin/i],
  // i18n-ignore：同上（快路：没命中只是少一句提示和按钮）
  ["Amazon Ads", /amazon ads|亚马逊广告/i],
];
