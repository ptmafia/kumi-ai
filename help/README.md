# Kumi 帮助站（help/）

面向用户的帮助中心：同站两区「使用 Kumi」与「开发者」，简体中文为源语言，另有 English、日本語。用 [Astro Starlight](https://starlight.astro.build/) 构建成纯静态站点，可以部署到任意静态托管。

这个目录是**独立的项目**：有自己的 `package.json`、锁文件和 `pnpm-workspace.yaml`（安全设置照抄仓库根目录，`minimumReleaseAge` 等不放宽）。主项目的 build / test / lint 不会碰它，主项目也不依赖它。只有截图脚本会用主项目的生产构建（截的是产品本身）。

## 目录

```text
help/
├── astro.config.mjs        站点配置：语言、两个分区（starlight-sidebar-topics）、组件覆盖
├── src/
│   ├── nav.mjs             侧栏结构的唯一出处（侧栏和 llms.txt 都从这里取，改目录只改这里）
│   ├── config.mjs          外部地址（从环境变量读，见「配置」）
│   ├── ui.ts               自定义组件里的三语文字
│   ├── components/         首页 Home、页头「问 Kumi」、文末「编辑此页 · 报告问题 · Markdown 版」
│   ├── pages/              llms.txt、<语言>/llms-full.txt、每页的 .md 版、根地址按浏览器语言跳转
│   ├── content/docs/{zh,en,ja}/   文章（三种语言同一个相对路径）
│   └── content/i18n/       Starlight 自带文字的覆盖（例如缺译提示）
├── public/screenshots/{zh,en,ja}/  截图（脚本生成，不要手改）
├── scripts/
│   ├── screenshots.mjs     重新生成三语截图
│   ├── check-links.mjs     死链检查（build 后自动跑）
│   └── search-test.mjs     站内搜索实测（中 / 日 / 英真实问法）
└── WRITING.md              写作规范与三语术语表
```

## 本地预览

需要 Node.js 22.19+。

```bash
cd help
npx --yes pnpm@11.25.0 install --frozen-lockfile
npm run dev          # http://localhost:4321/zh/ ，改文章即时刷新（开发模式下没有搜索）
```

## 构建

```bash
cd help
npm run build        # astro build + 死链检查；输出 dist/（含 Pagefind 搜索索引）
npm run preview      # 本地预览构建结果（带搜索）
npm run search:test  # 可选：用真实问法实测中文 / 日文 / 英文搜索（需要仓库根目录装好依赖）
```

死链检查扫 `dist/` 里所有页面、每页的 Markdown 版和 `llms-full.txt` 的站内链接与锚点，有死链时构建失败。

## 配置

构建时从环境变量读（都有默认值，正式部署前要设好）：

| 变量 | 用途 | 默认 |
|---|---|---|
| `HELP_SITE_URL` | 帮助站自己的地址（sitemap、llms.txt、Markdown 版里的绝对链接） | `https://help.kumi.example.com` |
| `KUMI_APP_URL` | Kumi 产品地址：「问 Kumi」按钮打开这里的首页 | `https://kumi.example.com` |
| `HELP_REPO_URL` | 「编辑此页」指向的仓库 | `https://github.com/ptmafia/kumi-ai` |
| `HELP_ISSUE_URL` | 「报告问题」的去处（可以换成客服表单） | `<HELP_REPO_URL>/issues/new` |

## 部署到静态托管

`npm run build` 之后，把 `help/dist/` 整个目录上传到任何静态托管即可（对象存储 + CDN、任意静态网站托管服务、Nginx 都行）：

- 构建命令：`cd help && npx --yes pnpm@11.25.0 install --frozen-lockfile && HELP_SITE_URL=… KUMI_APP_URL=… npm run build`
- 发布目录：`help/dist`
- 404：把 `404.html` 设为找不到页面时返回的页面。
- 根地址 `/` 是一个按浏览器语言跳到 `/zh/`、`/en/`、`/ja/` 的小页面，不需要服务器端重定向。
- 地址都以 `/` 结尾（例如 `/zh/data/meta/`），托管默认把目录映射到 `index.html` 即可。

## 给 Agent 读的版本

- `/llms.txt`：全站目录，三种语言各一节，每篇一行「标题 + Markdown 地址 + 一句话」。
- `/<语言>/llms-full.txt`：一种语言的全部文章拼成一份。
- 每篇文章的 Markdown 版：页面地址把结尾的 `/` 换成 `.md`，例如 `/zh/data/meta.md`；文末也有「Markdown 版」链接。

Kumi 产品内的问答可以直接读这份 `llms.txt` 作为帮助知识来源。

## 更新截图

截图用主项目的生产构建 + 全新的临时数据目录（在 `/tmp` 下新建、结束后删除）+ 假模型 + 假 Meta 平台生成，不碰 3008、不读 `.env`、不用任何真实凭据。每种语言一个演示工作空间，走一遍真实界面再截（「开始使用 Kumi」、接 Meta、第一个答案、规则确认卡、首页「今天」、连接、本体、自动化、资产库、邀请成员、技能环境变量、已连接的外部应用）。

```bash
# 在仓库根目录
npx --yes pnpm@11.25.0 install --frozen-lockfile   # 主项目依赖
npm run build                                       # 主项目生产构建（dist/server.js）
node --import tsx help/scripts/screenshots.mjs      # 三种语言，约 6–8 分钟
SHOTS_LANGS=ja node --import tsx help/scripts/screenshots.mjs   # 只重截一种语言
```

- 浏览器默认用 Playwright 的 chrome-headless-shell（`~/Library/Caches/ms-playwright/chromium_headless_shell-1243/…`），别的路径用 `CHROME_PATH` 指定。
- 输出 `help/public/screenshots/<语言>/<名字>.webp`，文章里用 `/screenshots/<语言>/<名字>.webp` 引用。
- 某一张没截成时脚本会列出来并以非零退出；设 `SHOTS_DEBUG=/tmp/某个目录` 会把出错时的画面存下来。
- UI 改版后重跑一次，再 `npm run build` 检查死链。

## 新增文章

1. 在 `src/content/docs/zh/<分组>/<slug>.md` 写中文原文，按 [WRITING.md](WRITING.md) 的模板（标题是任务、首句说能做成什么、「开始前」框、「在对话里说一句」、步骤、常见问题、相关文章）。
2. 在 `src/nav.mjs` 对应分组里加上 `<分组>/<slug>`（侧栏与 llms.txt 同时生效）。
3. 需要截图时，在 `scripts/screenshots.mjs` 里加一步，重跑脚本。
4. `npm run build` 通过（含死链检查）。

## 新增翻译

1. 把中文文件复制到 `src/content/docs/en/` 或 `ja/` 的**同一个相对路径**，翻译正文和 frontmatter 里的 `title`、`description`。
2. 界面上的按钮、菜单名一律照产品界面逐字写（产品的译文在仓库 `shared/i18n/locales/<语言>/`），术语照 [WRITING.md](WRITING.md) 的术语表；站内链接改成对应语言的前缀（`/en/…`、`/ja/…`），截图换成对应语言的。
3. 还没翻译的页面不用建文件：Starlight 会自动用中文原文顶上，并在页首提示「这个页面还没有这种语言的版本」。

第一版 22 篇核心文章三种语言齐全；`team/layout`、`account/plans-credits`、`dev/skill-reference` 目前只有中文，英文、日文页面会回退并提示。
