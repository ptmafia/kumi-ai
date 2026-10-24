// 侧栏结构的唯一出处：astro.config.mjs（侧栏）与 llms.txt（给 Agent 的目录）都从这里取，顺序一致。
// 每组：[中文, English, 日本語, 页面 slug（不带语言前缀）]

export const USE_GROUPS = [
  ["开始", "Get started", "はじめに", ["start/first-answer", "start/how-kumi-works", "start/invited"]],
  ["按角色上手", "Paths by role", "役割別のはじめ方", ["roles/marketing", "roles/operations", "roles/manager"]],
  ["问数与决策", "Ask and decide", "質問と意思決定", ["ask/ask-data", "ask/confirm-cards", "ask/library"]],
  ["本体与指标口径", "Ontology and metric definitions", "オントロジーと指標の定義", ["ontology/what-is-ontology", "ontology/define-metric"]],
  ["连接数据", "Connect data", "データを接続", ["data/connect-in-conversation", "data/meta", "data/shopify", "data/ptengine"]],
  ["今天与自动规则", "Today and automated rules", "今日と自動ルール", ["today/today", "today/rules"]],
  ["应用与技能", "Apps and skills", "アプリとスキル", ["apps/apps", "apps/skills"]],
  ["管理团队", "Manage your team", "チームを管理", ["team/invite-roles", "team/layout"]],
  ["账号与套餐", "Account and plans", "アカウントとプラン", ["account/plans-credits"]],
];

export const DEV_GROUPS = [
  ["概览", "Overview", "概要", ["dev/overview"]],
  ["技能", "Skills", "スキル", ["dev/skill-quickstart", "dev/skill-reference"]],
  ["Kumi MCP 服务", "Kumi MCP server", "Kumi MCP サーバー", ["dev/mcp-connect"]],
  ["参考", "Reference", "リファレンス", ["dev/errors-limits"]],
];

export const CHANGELOG = ["更新日志", "What's new", "更新情報", "changelog"];

/** 全部页面，按侧栏顺序 */
export const ALL_SLUGS = [...USE_GROUPS, ...DEV_GROUPS].flatMap((g) => g[3]).concat(CHANGELOG[3]);
