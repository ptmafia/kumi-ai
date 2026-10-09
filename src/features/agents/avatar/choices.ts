// 头像弹层「表情与图标」页签的可选项（spec 2026-10-09-agent-create §5.4）。关键词三语都放在一起（搜索时任何一种语言都能找到），
// 不是界面文案，所以不进字典。
import type { AgentIconName } from "../../../../shared/agent-avatar.ts";
import { normalize } from "../../../../shared/match.ts";

export type AvatarChoice = { kind: "emoji"; value: string; keywords: string } | { kind: "icon"; value: AgentIconName; keywords: string };

export const AVATAR_CHOICES: AvatarChoice[] = [
  { kind: "emoji", value: "📣", keywords: "喇叭 宣传 活动 推广 megaphone campaign promotion 宣伝 キャンペーン" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "📊", keywords: "图表 数据 报表 分析 chart data report analytics グラフ データ レポート 分析" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "✍️", keywords: "写作 文案 内容 writing copy content 文章 コピー" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "🎯", keywords: "目标 投放 定位 target goal ads ターゲット 目標 広告" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "📈", keywords: "增长 趋势 转化 growth trend conversion 成長 トレンド" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "🛒", keywords: "电商 购物 订单 ecommerce shop cart order EC 通販 注文" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "💡", keywords: "创意 灵感 想法 idea creative insight アイデア 発想" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "📅", keywords: "日历 计划 排期 周报 calendar plan schedule weekly カレンダー 予定 週報" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "🔍", keywords: "搜索 SEO 诊断 检查 search diagnose audit 検索 診断" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "📝", keywords: "笔记 审核 记录 notes review memo メモ レビュー" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "🤝", keywords: "合作 客户 销售 partner customer sales 協力 顧客 営業" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "🧭", keywords: "策略 方向 规划 strategy compass direction 戦略 方針" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "📬", keywords: "邮件 EDM 通知 email mail newsletter メール 配信" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "🎨", keywords: "设计 创意 素材 design creative art デザイン 素材" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "🧪", keywords: "实验 测试 AB test experiment 実験 テスト" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "📦", keywords: "产品 商品 库存 product inventory package 商品 在庫" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "🌏", keywords: "全球 出海 本地化 global world localization グローバル 海外" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "🏷️", keywords: "价格 促销 标签 price promo tag 価格 セール" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "💬", keywords: "客服 对话 社媒 chat support social チャット サポート SNS" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "🗂️", keywords: "整理 归档 资料 files organize archive 整理 資料" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "📰", keywords: "新闻 舆情 竞品 news monitor competitor ニュース 競合" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "🎬", keywords: "视频 短视频 直播 video live 動画 ライブ" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "🧾", keywords: "预算 财务 账单 budget finance invoice 予算 経理" }, // i18n-ignore：搜索关键词
  { kind: "emoji", value: "⭐", keywords: "品牌 评价 收藏 brand review star ブランド 評価" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "megaphone", keywords: "喇叭 宣传 活动 megaphone campaign 宣伝" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "chart-column", keywords: "图表 数据 分析 chart data analytics グラフ 分析" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "pen-line", keywords: "写作 文案 审核 pen write copy 執筆 コピー" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "layout-template", keywords: "落地页 页面 版式 landing page layout ランディングページ" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "file-text", keywords: "文档 周报 报告 document report weekly 文書 週報" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "eye", keywords: "监测 观察 竞品 monitor watch competitor 監視 競合" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "target", keywords: "目标 投放 target goal ads 目標 広告" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "trending-up", keywords: "增长 趋势 growth trend 成長" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "shopping-cart", keywords: "电商 购物 cart ecommerce shop EC 通販" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "lightbulb", keywords: "创意 灵感 idea insight アイデア" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "calendar", keywords: "日历 排期 calendar schedule カレンダー" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "search", keywords: "搜索 SEO 诊断 search diagnose 検索 診断" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "handshake", keywords: "合作 客户 partner customer 協力 顧客" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "compass", keywords: "策略 方向 strategy compass 戦略" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "mail", keywords: "邮件 EDM email mail メール" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "users", keywords: "用户 人群 团队 users audience team ユーザー チーム" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "sparkles", keywords: "亮点 AI 生成 sparkles generate 生成" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "image", keywords: "图片 素材 设计 image creative 画像 素材" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "message-circle", keywords: "对话 客服 社媒 chat message support チャット" }, // i18n-ignore：搜索关键词
  { kind: "icon", value: "bot", keywords: "机器人 助手 bot assistant ロボット アシスタント" }, // i18n-ignore：搜索关键词
];

/** 搜索：关键词或表情本身包含查询词（归一化后比较：全角半角、大小写、平假名片假名） */
export function filterChoices(q: string, list: AvatarChoice[] = AVATAR_CHOICES): AvatarChoice[] {
  const n = normalize(q);
  if (!n) return list;
  return list.filter((c) => normalize(c.keywords).includes(n) || c.value === q.trim());
}
