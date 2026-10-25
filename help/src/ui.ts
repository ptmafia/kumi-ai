// 帮助站自定义组件里的界面文字（Starlight 自带的文字在 src/content/i18n/ 里覆盖）。
export type Lang = "zh" | "en" | "ja";
export const LANGS: Lang[] = ["zh", "en", "ja"];

export const langOf = (locale: string | undefined): Lang => (locale === "en" || locale === "ja" ? locale : "zh");

const UI = {
  askKumi: { zh: "问 Kumi", en: "Ask Kumi", ja: "Kumi に聞く" },
  askKumiTitle: {
    zh: "打开 Kumi，问题已填进首页输入框，确认后再发",
    en: "Open Kumi with your question filled in on the home page. Review it, then send",
    ja: "Kumi を開くと、ホームの入力欄に質問が入っています。確認してから送信してください",
  },
  /** 从某篇文章去问：输入框里预填的开头，接着写自己的问题 */
  askAboutPage: { zh: "关于「{title}」：", en: 'About "{title}": ', ja: "「{title}」について：" },
  searchNoResults: { zh: "没有找到相关文章。", en: "No matching articles.", ja: "該当する記事が見つかりませんでした。" },
  searchRetried: {
    zh: "「{term}」没有结果，下面是「{q}」的结果。",
    en: 'No results for "{term}". Showing results for "{q}".',
    ja: "「{term}」の結果がないため、「{q}」の結果を表示しています。",
  },
  searchAskThis: { zh: "把这个问题带去问 Kumi →", en: "Ask Kumi this question →", ja: "この質問を Kumi に聞く →" },
  reportIssue: { zh: "报告问题", en: "Report a problem", ja: "問題を報告" },
  markdown: { zh: "Markdown 版", en: "Markdown version", ja: "Markdown 版" },
  searchHint: { zh: "搜索帮助…", en: "Search help…", ja: "ヘルプを検索…" },
  quickstart: { zh: "5 分钟：问出你的第一个答案", en: "5 minutes: get your first answer", ja: "5 分で最初の答えを得る" },
  quickstartSub: {
    zh: "打开 Kumi、接上一个平台、问一句话。不用先配置。",
    en: "Open Kumi, connect one platform, ask one question. No setup first.",
    ja: "Kumi を開き、プラットフォームを 1 つ接続して、ひと言聞くだけ。事前の設定は不要です。",
  },
  whatsNew: { zh: "最近更新", en: "What's new", ja: "最近の更新" },
  allUpdates: { zh: "全部更新", en: "All updates", ja: "すべての更新" },
  copyForAi: { zh: "复制给 AI", en: "Copy for AI", ja: "AI 用にコピー" },
  copyForAiTitle: {
    zh: "复制这部分的 Markdown 原文（带出处地址），粘贴给你的 AI 助手",
    en: "Copy this as Markdown (with its source URL) to paste into your AI assistant",
    ja: "この部分を Markdown（出典 URL 付き）でコピーして AI アシスタントに貼り付けます",
  },
  copied: { zh: "已复制", en: "Copied", ja: "コピーしました" },
  copyFailed: { zh: "复制失败，请打开 Markdown 版手动复制", en: "Couldn't copy. Open the Markdown version and copy it yourself", ja: "コピーできませんでした。Markdown 版を開いてコピーしてください" },
  relatedPhilosophy: { zh: "相关理念", en: "Related principles", ja: "関連する考え方" },
  sourceLine: { zh: "原文", en: "Source", ja: "出典" },
  scenarioAssets: { zh: "这个场景由哪些资产组成", en: "Assets in this scenario", ja: "このシナリオを構成するアセット" },
  layerOntology: { zh: "本体（口径）", en: "Ontology (definitions)", ja: "オントロジー（定義）" },
  layerConnection: { zh: "连接（数据）", en: "Connections (data)", ja: "接続（データ）" },
  layerDynamic: { zh: "动态资产（盯盘）", en: "Dynamic assets (watching)", ja: "動的アセット（監視）" },
  layerResult: { zh: "结果", en: "Results", ja: "結果" },
  layerApp: { zh: "应用 / 能力", en: "Apps / capabilities", ja: "アプリ・機能" },
  layer: { zh: "资产", en: "Asset", ja: "アセット" },
  role: { zh: "在这个场景里做什么", en: "What it does here", ja: "このシナリオでの役割" },
  loopBuild: { zh: "用 Kumi 构建资产", en: "Build assets with Kumi", ja: "Kumi でアセットを作る" },
  loopCombine: { zh: "资产组合成场景", en: "Combine assets into scenarios", ja: "アセットを組み合わせてシナリオに" },
  loopContext: { zh: "资产成为 Kumi 的上下文", en: "Assets become context for Kumi", ja: "アセットが Kumi のコンテキストに" },
  loopBetter: { zh: "Kumi 更好地构建下一个资产", en: "Kumi builds the next asset better", ja: "Kumi が次のアセットをもっとうまく作る" },
  loopTitle: { zh: "一切都是资产：Kumi 的闭环", en: "Everything is an asset: the Kumi loop", ja: "すべてはアセット：Kumi のループ" },
  saySentence: { zh: "说一句", en: "Say", ja: "ひと言" },
  assetStatic: { zh: "静态", en: "Static", ja: "静的" },
  assetDynamic: { zh: "动态", en: "Dynamic", ja: "動的" },
  assetApp: { zh: "应用", en: "App", ja: "アプリ" },
  assetCapability: { zh: "能力", en: "Capability", ja: "機能" },
  machineReadable: { zh: "机器可读参考", en: "Machine-readable reference", ja: "機械可読リファレンス" },
} as const;

export type UiKey = keyof typeof UI;
export const ui = (lang: Lang, key: UiKey, vars: Record<string, string> = {}): string => UI[key][lang].replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m);
