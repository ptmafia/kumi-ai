// Kumi 帮助站（Astro Starlight）。独立构建：只依赖 help/ 里的 package.json，不读主项目代码。
// 部署地址与外链都由环境变量决定，见 README.md「配置」。
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightSidebarTopics from "starlight-sidebar-topics";
import { HELP_REPO_URL, HELP_SITE_URL } from "./src/config.mjs";
import { DEV_GROUPS, REDIRECTS, TAIL, USE_GROUPS } from "./src/nav.mjs";

/** nav.mjs 的一组 → Starlight 侧栏分组（标签三语） */
const group = ([zh, en, ja, items]) => ({ label: zh, translations: { en, ja }, items });
const tail = TAIL.map(([zh, en, ja, slug]) => ({ label: zh, translations: { en, ja }, link: `/${slug}/` }));
/** 第一版地址 → 新地址，三种语言各一条 */
const redirects = Object.fromEntries(
  ["zh", "en", "ja"].flatMap((l) => Object.entries(REDIRECTS).map(([from, to]) => [`/${l}/${from}/`, `/${l}/${to}/`])),
);

export default defineConfig({
  site: HELP_SITE_URL,
  trailingSlash: "always",
  redirects,
  // 文章里引用组件：import Example from "@components/Example.astro"（不用数 ../ 的层数）
  vite: { resolve: { alias: { "@components": fileURLToPath(new URL("./src/components", import.meta.url)) } } },
  integrations: [
    starlight({
      title: { "zh-CN": "Kumi 帮助中心", en: "Kumi Help Center", ja: "Kumi ヘルプセンター" },
      description: "Kumi 帮助中心：一句话问数，Kumi 算出对的答案和下一步，你只需确认。",
      logo: { light: "./src/assets/logo.svg", dark: "./src/assets/logo-white.svg", alt: "Kumi", replacesTitle: true },
      favicon: "/favicon.svg",
      defaultLocale: "zh",
      locales: {
        zh: { label: "简体中文", lang: "zh-CN" },
        en: { label: "English", lang: "en" },
        ja: { label: "日本語", lang: "ja" },
      },
      editLink: { baseUrl: `${HELP_REPO_URL}/edit/main/help/` },
      lastUpdated: false,
      pagination: false,
      customCss: ["./src/styles/custom.css"],
      components: {
        // 页头右侧加「问 Kumi」；文末加「报告问题」与「Markdown 版」
        SocialIcons: "./src/components/HeaderActions.astro",
        EditLink: "./src/components/PageActions.astro",
      },
      plugins: [
        // 同站两区：「使用 Kumi」与「开发者」，左栏只显示当前区（starlight-sidebar-topics 0.9.0，要求 Starlight ≥ 0.42、Astro ^7.2.10）
        starlightSidebarTopics(
          [
            {
              id: "use",
              label: { "zh-CN": "使用 Kumi", en: "Use Kumi", ja: "Kumi を使う" },
              link: "/start/first-answer/",
              icon: "open-book",
              items: [...USE_GROUPS.map(group), ...tail],
            },
            {
              id: "dev",
              label: { "zh-CN": "开发者", en: "Developers", ja: "開発者" },
              link: "/dev/overview/",
              icon: "laptop",
              items: [...DEV_GROUPS.map(group), ...tail],
            },
          ],
          { exclude: ["zh", "en", "ja"] },
        ),
      ],
    }),
  ],
});
