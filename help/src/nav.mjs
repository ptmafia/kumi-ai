// 侧栏结构的唯一出处：astro.config.mjs（侧栏）、llms.txt / llms-full.txt / llms-dev.txt（给 Agent 的目录与全文）、
// 覆盖检查（scripts/check-coverage.mjs）都从这里取，顺序一致。改目录只改这里（写作包只填正文、不改本文件）。
// 顺序按 PLAN-v2 §1：理念 → 开始 → 场景 → 各类资产（每类先概念后操作）→ 团队与账户 → 故障排查；
// 开发者区：概念 → 快速开始 → 指南 → 参考 → 配方。术语表与更新日志挂在两个区的末尾。
// 每组：[中文, English, 日本語, 页面 slug（不带语言前缀）]

export const USE_GROUPS = [
  [
    "Kumi 的理念",
    "Kumi's principles",
    "Kumi の考え方",
    [
      "philosophy/everything-is-an-asset",
      "philosophy/say-it",
      "philosophy/you-decide",
      "philosophy/shared-understanding",
      "philosophy/traceable-numbers",
      "philosophy/one-gate",
      "philosophy/answer-first",
      "philosophy/proactive",
      "philosophy/assets-as-context",
      "philosophy/your-permissions",
      "philosophy/same-kumi-everywhere",
    ],
  ],
  [
    "开始",
    "Get started",
    "はじめに",
    ["start/first-answer", "start/interface", "start/invited", "roles/marketing", "roles/operations", "roles/manager"],
  ],
  [
    "场景：资产怎么组合",
    "Scenarios: combining assets",
    "シナリオ：アセットの組み合わせ",
    [
      "scenarios/overview",
      "scenarios/daily-ad-watch",
      "scenarios/weekly-review",
      "scenarios/pause-and-budget",
      "scenarios/featured-stock",
      "scenarios/launch-with-context",
      "scenarios/kpi-progress",
      "scenarios/team-sheets",
      "scenarios/from-your-ai-tool",
    ],
  ],
  [
    "资产与资产库",
    "Assets and the Library",
    "アセットとライブラリ",
    [
      "assets/what-are-assets",
      "assets/library",
      "assets/images",
      "assets/generate-images",
      "assets/design-specs",
      "assets/save-answers",
      "assets/share-permissions",
      "assets/transfer",
    ],
  ],
  [
    "会话与答案",
    "Conversations and answers",
    "会話と回答",
    [
      "ask/conversations",
      "ask/composer",
      "ask/ask-data",
      "ask/how-calculated",
      "ask/cards",
      "ask/attachments",
      "ask/running",
      "ask/confirm-cards",
      "ask/reviews",
    ],
  ],
  [
    "本体与口径",
    "Ontology and metric definitions",
    "オントロジーと指標の定義",
    [
      "ontology/what-is-ontology",
      "ontology/public-and-scenario",
      "ontology/data-packs",
      "ontology/build-in-conversation",
      "ontology/types-properties",
      "ontology/relationships",
      "ontology/define-metric",
      "ontology/constraints-guidance",
      "ontology/actions",
      "ontology/segments-owners",
      "ontology/objects-import",
      "ontology/sync-to-kumi",
      "ontology/publish-review",
      "ontology/drift-improve",
      "ontology/context-signals",
    ],
  ],
  [
    "连接",
    "Connections",
    "接続",
    [
      "data/connections-overview",
      "data/connect-in-conversation",
      "data/meta",
      "data/google-ads",
      "data/shopify",
      "data/ga4",
      "data/ptengine",
      "data/ptengine-profiles",
      "data/ptengine-setup",
      "data/other-platforms",
      "data/mcp-connections",
      "data/write-permissions",
    ],
  ],
  [
    "主动：今天、自动规则与自动化",
    "Proactive: Today, rules and automations",
    "プロアクティブ：今日・自動ルール・オートメーション",
    ["today/today", "today/rules", "today/rule-responses", "today/suggestions", "today/automations", "today/manage-automations", "today/notifications"],
  ],
  [
    "企划、落地页与表单",
    "Plans, landing pages and forms",
    "企画・ランディングページ・フォーム",
    [
      "apps/what-are-plans",
      "apps/plans",
      "apps/plan-outline-wireframe",
      "apps/plan-to-page",
      "apps/landing-pages",
      "apps/custom-domains",
      "apps/block-data",
      "apps/ab-tests",
      "apps/onsite-messaging",
      "apps/landing-page-seo",
      "apps/landing-page-fonts",
      "apps/landing-page-code",
      "apps/import-page",
      "apps/forms",
    ],
  ],
  [
    "应用",
    "Apps",
    "アプリ",
    ["apps/what-are-apps", "apps/create-app", "apps/iterate-versions", "apps/use-install", "apps/app-settings"],
  ],
  [
    "能力：技能、Agent、记忆与界面",
    "Capabilities: skills, agents, memory and layout",
    "機能：スキル・エージェント・メモリ・レイアウト",
    [
      "skills/what-are-skills",
      "skills/use-skills",
      "agents/what-are-agents",
      "agents/create-agent",
      "agents/quality",
      "memory/memory",
      "memory/learn-this",
      "ui/ui-config",
    ],
  ],
  [
    "团队与账户",
    "Team and account",
    "チームとアカウント",
    [
      "team/roles",
      "team/invite-roles",
      "team/members-manage",
      "team/kumi-settings",
      "team/model-connections",
      "team/audit-data",
      "team/sharing-publish",
      "account/plans-billing",
      "account/usage",
      "account/profile",
      "account/privacy-security",
    ],
  ],
  [
    "故障排查",
    "Troubleshooting",
    "トラブルシューティング",
    [
      "troubleshoot",
      "troubleshoot/answers",
      "troubleshoot/connections",
      "troubleshoot/confirm-runs",
      "troubleshoot/automations",
      "troubleshoot/apps-skills",
      "troubleshoot/domains",
      "troubleshoot/plans-limits",
      "troubleshoot/access",
    ],
  ],
];

export const DEV_GROUPS = [
  ["概念", "Concepts", "コンセプト", ["dev/overview", "dev/agent-readable"]],
  ["快速开始", "Quickstarts", "クイックスタート", ["dev/mcp-connect", "dev/skill-quickstart", "dev/app-quickstart"]],
  [
    "指南",
    "Guides",
    "ガイド",
    ["dev/mcp-concepts", "dev/mcp-manage", "dev/api-guide", "dev/skill-debug", "dev/app-sdk", "dev/ontology-format"],
  ],
  [
    "参考",
    "Reference",
    "リファレンス",
    [
      "dev/ref/mcp-tools",
      "dev/ref/mcp-resources",
      "dev/ref/oauth",
      "dev/ref/rest",
      "dev/ref/skill-format",
      "dev/ref/app-manifest",
      "dev/ref/cards",
      "dev/ref/integration",
      "dev/ref/ontology-schema",
      "dev/ref/errors",
      "dev/ref/limits",
    ],
  ],
  ["配方", "Recipes", "レシピ", ["dev/recipes/read", "dev/recipes/write", "dev/recipes/build"]],
];

/** 两个区末尾的单页：[中文, English, 日本語, slug] */
export const TAIL = [
  ["术语表", "Glossary", "用語集", "glossary"],
  ["更新日志", "What's new", "更新情報", "changelog"],
];

/** 第一版地址 → 新地址（三种语言都重定向；astro.config.mjs 读这里） */
export const REDIRECTS = {
  "start/how-kumi-works": "philosophy/everything-is-an-asset",
  "ask/library": "assets/library",
  "apps/apps": "apps/what-are-apps",
  "apps/skills": "skills/what-are-skills",
  "team/layout": "ui/ui-config",
  "account/plans-credits": "account/plans-billing",
  "dev/skill-reference": "dev/ref/skill-format",
  "dev/errors-limits": "dev/ref/errors",
};

/** 开发者区的全部页面（llms-dev.txt 用），按侧栏顺序 */
export const DEV_SLUGS = DEV_GROUPS.flatMap((g) => g[3]);

/** 全部页面，按侧栏顺序（不含首页） */
export const ALL_SLUGS = [...USE_GROUPS, ...DEV_GROUPS].flatMap((g) => g[3]).concat(TAIL.map((t) => t[3]));
