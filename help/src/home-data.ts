// 首页（src/components/Home.astro）的文案与卡片数据，三语（蓝图 §1.4）。首页的结构在组件里，文字在这里改。
// 场景卡的标题与一句话取自场景页的 frontmatter；这里只写每个场景「用到哪些资产」（蓝图 §3.12 的组合表）。
import type { Lang } from "./ui";

type L = Record<Lang, string>;

export const HOME_TEXT = {
  // 同一句话（与产品首页、上手第一句、README 一致；源在仓库 shared/narrative.ts）
  claim: {
    zh: "给 DTC 投放和电商团队：投放和销售的数，问一句就有算对的答案；哪里变了，Kumi 每天主动告诉你；要调整的，你确认后它去改。",
    en: "For DTC ad and e-commerce teams: ask about your ad and sales numbers and get the right answer. Every day, Kumi tells you what changed. When something needs adjusting, it makes the change once you confirm.",
    ja: "DTC の広告運用と EC のチームのために。広告と売上の数字は、聞けばすぐ正しい答えが出ます。何が変わったかは、Kumi が毎日知らせます。調整が必要なものは、確認を受けてから変更します。",
  },
  sub: {
    zh: "接上 Meta、Google Ads、Shopify、Ptengine（或上传一份表格），5 分钟拿到用你自己的数据算出的第一个答案；之后每天打开首页，昨天的数和值得注意的变化已经摆好，要暂停广告、调预算的，等你确认。",
    en: "Connect Meta, Google Ads, Shopify or Ptengine (or upload a spreadsheet) and get your first answer from your own data in 5 minutes. After that, yesterday's numbers and the changes worth a look are waiting on Home every day, and ad pauses or budget changes wait for your confirmation.",
    ja: "Meta、Google Ads、Shopify、Ptengine をつなぐ（または表をアップロードする）と、5 分で自分のデータから最初の答えが出ます。そのあとは毎日ホームを開けば、昨日の数字と見ておくべき変化が並び、広告の停止や予算の変更はあなたの確認を待っています。",
  },
  roles: { zh: "按角色开始", en: "Start by role", ja: "役割から始める" },
  scenarios: { zh: "从场景开始", en: "Start from a scenario", ja: "シナリオから始める" },
  uses: { zh: "用到", en: "Uses", ja: "使うもの" },
  assets: { zh: "资产一览", en: "Assets at a glance", ja: "アセット一覧" },
  agents: { zh: "给 Agent 的入口", en: "For agents", ja: "エージェント向け" },
} satisfies Record<string, L>;

/** 首页第一屏的三件事（同一句话拆开：问数、每天主动发现、确认后执行），每件连到讲它的那一篇 */
export const HOME_OUTCOMES: { slug: string; title: L; desc: L }[] = [
  { slug: "ask/ask-data", title: { zh: "问一句就有算对的答案", en: "Ask, and get the right answer", ja: "聞けばすぐ正しい答えが出る" }, desc: { zh: "「上周哪个活动 ROAS 最低？」按团队口径算，每个数都写得出怎么算的", en: "\"Which campaign had the lowest ROAS last week?\" Calculated with your team's definitions, and every number shows how it was calculated", ja: "「先週 ROAS がいちばん低かったキャンペーンは？」チームの定義で計算し、どの数字も計算方法をたどれます" } },
  { slug: "today/today", title: { zh: "每天主动告诉你哪里变了", en: "Every day, what changed", ja: "何が変わったかを毎日知らせる" }, desc: { zh: "首页「今天」：昨天的数、异常、规则提醒、要你拍板的事，每条写清为什么", en: "Today on Home: yesterday's numbers, unusual changes, rule alerts and decisions waiting for you, each with the reason why", ja: "ホームの「今日」：昨日の数字、異常、ルールの通知、判断待ちの事項。どれも理由つき" } },
  { slug: "ask/confirm-cards", title: { zh: "你确认后它去改", en: "Changes once you confirm", ja: "確認を受けてから変更" }, desc: { zh: "暂停广告、调预算、发报告，先出一张确认卡：做什么、影响谁，你点了才执行", en: "Pausing ads, changing budgets, sending reports: a confirmation card first shows what will happen and to whom, and nothing runs until you approve", ja: "広告の停止、予算の変更、レポート送信は、まず確認カードで内容と影響範囲を示し、承認してから実行します" } },
];

export const HOME_ROLES: { slug: string; title: L; desc: L }[] = [
  { slug: "roles/marketing", title: { zh: "广告投放", en: "Paid media", ja: "広告運用" }, desc: { zh: "从复盘到暂停拖后腿的活动、调预算", en: "From reviews to pausing laggards and shifting budget", ja: "振り返りから、足を引っ張るキャンペーンの停止、予算調整まで" } },
  { slug: "roles/operations", title: { zh: "电商运营", en: "E-commerce ops", ja: "EC 運営" }, desc: { zh: "库存、主推商品与每天的「今天」", en: "Stock, featured products and your daily Today", ja: "在庫、推し商品、毎日の「今日」" } },
  { slug: "roles/manager", title: { zh: "管理者", en: "Team leads", ja: "マネージャー" }, desc: { zh: "统一口径、管团队、管确认与审计", en: "One set of definitions, your team, approvals and audit", ja: "定義の統一、チーム、確認と監査" } },
  { slug: "dev/overview", title: { zh: "开发者与 Agent", en: "Developers and agents", ja: "開発者とエージェント" }, desc: { zh: "MCP、API、技能与应用", en: "MCP, API, skills and apps", ja: "MCP、API、スキル、アプリ" } },
];

/** 场景页 slug → 用到哪些资产 */
export const HOME_SCENARIO_ASSETS: Record<string, L> = {
  "scenarios/daily-ad-watch": { zh: "本体口径 · 连接 · 自动规则 · 「今天」 · 看板应用", en: "Definitions · connections · rules · Today · dashboard app", ja: "定義 · 接続 · 自動ルール · 「今日」 · ダッシュボードアプリ" },
  "scenarios/weekly-review": { zh: "场景本体 · 连接 · 自动化 · 报告 · 技能", en: "Scenario ontology · connections · automation · report · skill", ja: "シナリオ別オントロジー · 接続 · オートメーション · レポート · スキル" },
  "scenarios/pause-and-budget": { zh: "本体动作 · 写权限 · 确认卡 · 评审单", en: "Ontology actions · write access · confirmation · review", ja: "オントロジーのアクション · 書き込み権限 · 確認カード · レビュー" },
  "scenarios/featured-stock": { zh: "背景信息 · Shopify · 「今天」 · 名单表 · 应用", en: "Context · Shopify · Today · list · app", ja: "背景情報 · Shopify · 「今日」 · リスト · アプリ" },
  "scenarios/launch-with-context": { zh: "背景信息 · Meta · 外部信号 · 广告预览 · 评审单", en: "Context · Meta · external signals · ad preview · review", ja: "背景情報 · Meta · 外部シグナル · 広告プレビュー · レビュー" },
  "scenarios/kpi-progress": { zh: "目标与 KPI · 「今天」 · 自动规则 · 界面配置", en: "Goals and KPIs · Today · rules · layout", ja: "目標と KPI · 「今日」 · 自動ルール · レイアウト" },
  "scenarios/team-sheets": { zh: "上传导入 · 场景本体 · 表格卡 · 数据表", en: "Upload and import · scenario ontology · table card · data table", ja: "アップロードとインポート · シナリオ別オントロジー · 表カード · データテーブル" },
  "scenarios/from-your-ai-tool": { zh: "Kumi MCP · 同一口径 · 确认", en: "Kumi MCP · the same definitions · confirmation", ja: "Kumi MCP · 同じ定義 · 確認" },
};

/** 资产一览：八类资产（蓝图 §3 的四问卡第 1、2 问） */
export const HOME_ASSETS: { type: string; slug: string; title: L; desc: L; say: L }[] = [
  { type: "conversation", slug: "ask/conversations", title: { zh: "会话与答案", en: "Conversations and answers", ja: "会話と回答" }, desc: { zh: "一次对话、一个回答、一张卡片，都是能留下的结论", en: "A conversation, an answer, a card — conclusions you keep", ja: "会話、回答、カード、すべて残せる結論です" }, say: { zh: "上周哪个活动 ROAS 最低？", en: "Which campaign had the lowest ROAS last week?", ja: "先週 ROAS がいちばん低かったキャンペーンは？" } },
  { type: "file", slug: "assets/what-are-assets", title: { zh: "页面、文件与数据表", en: "Pages, files and tables", ja: "ページ、ファイル、データテーブル" }, desc: { zh: "报告、页面、上传的文件和团队维护的表", en: "Reports, pages, uploaded files and team tables", ja: "レポート、ページ、アップロードしたファイル、チームの表" }, say: { zh: "把这次复盘做成一页报告存起来", en: "Turn this review into a one-page report and save it", ja: "この振り返りを 1 ページのレポートにして保存して" } },
  { type: "ontology", slug: "ontology/what-is-ontology", title: { zh: "本体与口径", en: "Ontology and definitions", ja: "オントロジーと定義" }, desc: { zh: "业务里有什么、怎么算、能做什么，实时取数", en: "What's in your business, how it's measured, what can be done — live", ja: "業務に何があり、どう計算し、何ができるか。データはリアルタイム" }, say: { zh: "帮我搭一个分析投放的本体", en: "Build me an ontology for ad analysis", ja: "広告分析用のオントロジーを作って" } },
  { type: "automation", slug: "today/automations", title: { zh: "自动规则与自动化", en: "Rules and automations", ja: "自動ルールとオートメーション" }, desc: { zh: "按条件盯着，按时间去做", en: "Watch on a condition, act on a schedule", ja: "条件で見張り、スケジュールで実行" }, say: { zh: "每周一 10 点把上周投放复盘发给我", en: "Every Monday at 10:00, send me last week's ad review", ja: "毎週月曜 10 時に先週の広告の振り返りを送って" } },
  { type: "connection", slug: "data/connections-overview", title: { zh: "连接", en: "Connections", ja: "接続" }, desc: { zh: "Kumi 能读写哪些系统", en: "The systems Kumi can read and write", ja: "Kumi が読み書きできるシステム" }, say: { zh: "接上 Meta", en: "Connect Meta", ja: "Meta をつないで" } },
  { type: "app", slug: "apps/what-are-apps", title: { zh: "应用", en: "Apps", ja: "アプリ" }, desc: { zh: "把分析做成团队天天用的工具", en: "Turn analysis into a tool your team uses every day", ja: "分析をチームが毎日使うツールに" }, say: { zh: "做一个看板：我负责的活动每周 ROAS，旁边能暂停", en: "Make a dashboard of my campaigns' weekly ROAS with a pause button", ja: "担当キャンペーンの週次 ROAS ダッシュボードを、停止ボタン付きで作って" } },
  { type: "skill", slug: "skills/what-are-skills", title: { zh: "技能", en: "Skills", ja: "スキル" }, desc: { zh: "把一套做法存下来，下次照着做", en: "Save a way of working so Kumi repeats it", ja: "やり方を保存して、次も同じように" }, say: { zh: "把这套复盘做法存成技能", en: "Save this review method as a skill", ja: "この振り返りのやり方をスキルとして保存して" } },
  { type: "agent", slug: "agents/what-are-agents", title: { zh: "Agent、记忆与界面", en: "Agents, memory and layout", ja: "エージェント、メモリ、レイアウト" }, desc: { zh: "专用助手、关于你的偏好、你每天看到什么", en: "Dedicated assistants, your preferences, what you see each day", ja: "専用アシスタント、あなたの好み、毎日見る画面" }, say: { zh: "记住我只看日本市场", en: "Remember that I only look at the Japan market", ja: "日本市場だけを見ることを覚えて" } },
];

/** 给 Agent 的入口 */
export const HOME_AGENT_LINKS: { label: L; href: (lang: Lang) => string }[] = [
  { label: { zh: "llms.txt（全站目录）", en: "llms.txt (site index)", ja: "llms.txt（サイト目次）" }, href: () => "/llms.txt" },
  { label: { zh: "MCP 工具参考", en: "MCP tool reference", ja: "MCP ツールリファレンス" }, href: (l) => `/${l}/dev/ref/mcp-tools/` },
  { label: { zh: "REST API（OpenAPI）", en: "REST API (OpenAPI)", ja: "REST API（OpenAPI）" }, href: () => "/agent/openapi.json" },
  { label: { zh: "Agent 配方", en: "Agent recipes", ja: "エージェント向けレシピ" }, href: (l) => `/${l}/dev/recipes/read/` },
];
