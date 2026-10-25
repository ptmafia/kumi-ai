// 写作组件（ScenarioAssets、AssetCard、LoopDiagram、SectionCards、RecentUpdates）的数据与 Markdown 输出：
// 组件渲染 HTML，src/markdown.ts 用这里的函数把同一个组件写成 Markdown（.md 端点、llms-full），两边内容一致。
import { ALL_SLUGS } from "./nav.mjs";
import { ui, type Lang, type UiKey } from "./ui";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Props = Record<string, string | undefined>;

// ── 场景组合表 ──
const LAYERS: [string, UiKey][] = [
  ["ontology", "layerOntology"],
  ["connection", "layerConnection"],
  ["dynamic", "layerDynamic"],
  ["result", "layerResult"],
  ["app", "layerApp"],
];
export const scenarioRows = (p: Props, lang: Lang): [string, string][] => LAYERS.filter(([k]) => p[k]).map(([k, label]) => [ui(lang, label), p[k]!]);
export const scenarioMd = (p: Props, lang: Lang) =>
  [`| ${ui(lang, "layer")} | ${ui(lang, "role")} |`, "| --- | --- |", ...scenarioRows(p, lang).map(([k, v]) => `| **${k}** | ${v.replace(/\|/g, "\\|")} |`)].join("\n");

// ── 资产类型卡 ──
export const ASSET_KINDS = {
  conversation: "assetStatic",
  file: "assetStatic",
  ontology: "assetDynamic",
  automation: "assetDynamic",
  app: "assetApp",
  connection: "assetCapability",
  skill: "assetCapability",
  agent: "assetCapability",
  memory: "assetCapability",
  layout: "assetCapability",
  model: "assetCapability",
} as const satisfies Record<string, UiKey>;
export type AssetType = keyof typeof ASSET_KINDS;
export const assetKindLabel = (type: string, lang: Lang) => (type in ASSET_KINDS ? ui(lang, ASSET_KINDS[type as AssetType]) : "");
// Markdown 里的标点随语言：英文用半角括号、冒号和直引号
const PUNCT: Record<Lang, { open: string; close: string; colon: string; q: [string, string] }> = {
  zh: { open: "（", close: "）", colon: "：", q: ["「", "」"] },
  ja: { open: "（", close: "）", colon: "：", q: ["「", "」"] },
  en: { open: " (", close: ")", colon: ": ", q: ['"', '"'] },
};
export const assetCardMd = (p: Props, lang: Lang) => {
  const t = PUNCT[lang];
  return `- **[${p.title}](${p.href})**${t.open}${assetKindLabel(p.type ?? "", lang)}${t.close}${p.desc ? `${t.colon}${p.desc}` : ""}${p.say ? ` — ${ui(lang, "saySentence")}${t.colon}${t.q[0]}${p.say}${t.q[1]}` : ""}`;
};

// ── 闭环图 ──
export const LOOP: { key: UiKey; slug: string }[] = [
  { key: "loopBuild", slug: "philosophy/say-it" },
  { key: "loopCombine", slug: "scenarios/overview" },
  { key: "loopContext", slug: "philosophy/assets-as-context" },
  { key: "loopBetter", slug: "philosophy/everything-is-an-asset" },
];
export const loopMd = (lang: Lang) => [`**${ui(lang, "loopTitle")}**`, "", ...LOOP.map((n, i) => `${i + 1}. [${ui(lang, n.key)}](/${lang}/${n.slug}/)`), `${LOOP.length + 1}. → 1`].join("\n");

// ── 分区卡片 ──
/** prefix（如 "ontology/"）或 slugs（逗号分隔）→ 页面 slug 列表，按侧栏顺序；不含 self */
export function sectionSlugs(p: Props, self?: string): string[] {
  const list = p.slugs
    ? p.slugs
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : ALL_SLUGS.filter((s: string) => !!p.prefix && s.startsWith(p.prefix));
  for (const s of list) if (!ALL_SLUGS.includes(s)) throw new Error(`<SectionCards>：「${s}」不在 nav.mjs 里`);
  return list.filter((s) => `${s}` !== self);
}
/** docs：id → { title, description }（当前语言，没有时用中文） */
export const sectionMd = (slugs: string[], lang: Lang, docs: Map<string, any>) =>
  slugs
    .map((s) => {
      const d = docs.get(`${lang}/${s}`) ?? docs.get(`zh/${s}`);
      return d ? `- [${d.data.title}](/${lang}/${s}/)${d.data.description ? `${PUNCT[lang].colon}${d.data.description}` : ""}` : "";
    })
    .filter(Boolean)
    .join("\n");

// ── 最近更新（从更新日志的 ## 标题取） ──
/** 更新日志正文 → [{ title, text }]：每个 `## ` 标题一条，text 是标题下第一段 */
export function changelogItems(body: string, n: number): { title: string; text: string }[] {
  return body
    .split(/\n(?=## )/)
    .filter((b) => b.startsWith("## "))
    .slice(0, n)
    .map((b) => {
      const [head, ...rest] = b.split("\n");
      const text = rest.join("\n").trim().split(/\n{2,}/)[0] ?? "";
      // 纯文字：链接只留文字，去掉粗体与代码标记
      const plain = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*`]/g, "").replace(/\n/g, " ");
      return { title: head.replace(/^##\s+/, "").trim(), text: plain };
    });
}
