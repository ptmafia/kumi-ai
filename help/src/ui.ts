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
  heroTitle: {
    zh: "一句话问数，Kumi 算出对的答案和下一步，你只需确认。",
    en: "Ask in one sentence. Kumi works out the right answer and the next step — you just confirm.",
    ja: "ひと言で聞けば、Kumi が正しい答えと次の一手を出します。あなたは確認するだけです。",
  },
  heroSub: {
    zh: "Kumi 负责取数、计算、起草和执行；你只做 Kumi 做不了的事：定口径、确认写操作、拍板。",
    en: "Kumi fetches the data, does the math, drafts and runs the work. You do only what Kumi can't: agree on definitions, approve writes, make the call.",
    ja: "データの取得・計算・下書き・実行は Kumi が担当します。あなたがするのは Kumi にできないことだけです：定義を決める、書き込み操作を確認する、最終判断をする。",
  },
  searchHint: { zh: "搜索帮助…", en: "Search help…", ja: "ヘルプを検索…" },
  quickstart: { zh: "5 分钟：问出你的第一个答案", en: "5 minutes: get your first answer", ja: "5 分で最初の答えを得る" },
  quickstartSub: {
    zh: "打开 Kumi、接上一个平台、问一句话。不用先配置。",
    en: "Open Kumi, connect one platform, ask one question. No setup first.",
    ja: "Kumi を開き、プラットフォームを 1 つ接続して、ひと言聞くだけ。事前の設定は不要です。",
  },
  iAm: { zh: "我是…", en: "I work in…", ja: "私の担当は…" },
  scenarios: { zh: "从场景开始", en: "Start from a scenario", ja: "シナリオから始める" },
  scenarioSay: { zh: "在对话里说", en: "Say in a conversation", ja: "会話でこう言う" },
  popular: { zh: "常用", en: "Popular", ja: "よく使うページ" },
  whatsNew: { zh: "最近更新", en: "What's new", ja: "最近の更新" },
  allUpdates: { zh: "全部更新", en: "All updates", ja: "すべての更新" },
} as const;

export type UiKey = keyof typeof UI;
export const ui = (lang: Lang, key: UiKey, vars: Record<string, string> = {}): string => UI[key][lang].replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m);
