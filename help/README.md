# Kumi 帮助站（help/）

面向用户的帮助中心：同站两区「使用 Kumi」与「开发者」，简体中文为源语言，另有 English、日本語。用 [Astro Starlight](https://starlight.astro.build/) 构建成纯静态站点，可以部署到任意静态托管。

这个目录是**独立的项目**：有自己的 `package.json`、锁文件和 `pnpm-workspace.yaml`（安全设置照抄仓库根目录，`minimumReleaseAge` 等不放宽）。主项目不依赖它，帮助站也不 import 主项目的代码。两处例外都是单向的：截图脚本用主项目的生产构建（截的是产品本身）；生成参考（`src/generated/`）由主项目的 `npm run gen:help-ref` 从代码生成后提交进来（见「生成参考」），帮助站构建时只读这些 JSON。

第二版的目录、页面类型、覆盖矩阵与写作分工见 [PLAN-v2.md](PLAN-v2.md)。

## 目录

```text
help/
├── astro.config.mjs        站点配置：语言、两个分区（starlight-sidebar-topics）、组件覆盖、第一版旧地址的重定向
├── coverage.yaml           覆盖矩阵：每个能力 ID 由哪些页面覆盖，以及「会长出新功能」的清单（见「覆盖检查」）
├── api/                    生成参考的手写来源：openapi.yaml（对外 REST）、errors-catalog.yaml / errors-ignore.yaml（错误码）、limits-catalog.yaml（限额）
├── agent-examples/         示例：mcp/（每个 MCP 工具的请求与返回）、rest/（每个 REST 操作）、formats/（本体、应用、集成、卡片）、skill/（示例技能包），测试按 schema 校验
├── src/
│   ├── nav.mjs             侧栏结构的唯一出处（侧栏、llms 系列、覆盖检查都从这里取，改目录只改这里）；也定义旧地址重定向 REDIRECTS
│   ├── generated/          生成参考的数据（主项目 npm run gen:help-ref 生成，不要手改）
│   ├── reference.ts        生成参考的数据层：把 generated/ 整理成表，参考组件与 Markdown 版共用
│   ├── components-data.ts  写作组件的数据与 Markdown 输出
│   ├── home-data.ts        首页的三语文案与卡片数据
│   ├── config.mjs          外部地址（从环境变量读，见「配置」）
│   ├── ask.mjs             「问 Kumi」地址（#/?ask=）与搜索无结果时去掉虚词再搜
│   ├── ui.ts               自定义组件里的三语文字
│   ├── components/         首页 Home、写作组件（见「写作组件」）、参考组件 ref/*、页头「问 Kumi」与搜索兜底、
│   │                       文末「相关理念」与「问 Kumi · 复制给 AI · 编辑此页 · 报告问题 · Markdown 版」
│   ├── pages/              llms.txt、<语言>/llms-full.txt、<语言>/llms-dev.txt、每页的 .md 版、/agent/*.json、根地址按浏览器语言跳转
│   ├── content/docs/{zh,en,ja}/   文章（三种语言同一个相对路径）
│   └── content/i18n/       Starlight 自带文字的覆盖（例如缺译提示）
├── public/screenshots/{zh,en,ja}/  截图（脚本生成，不要手改）
├── scripts/
│   ├── screenshots.mjs     重新生成三语截图（第二版各写作包的截图在仓库根目录 scripts/help-shots-w*.mjs）
│   ├── check-links.mjs     死链检查（build 后自动跑）
│   ├── check-coverage.mjs  覆盖检查（build 后自动跑）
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
npm run build        # astro build + 死链检查 + 覆盖检查；输出 dist/（含 Pagefind 搜索索引）
node scripts/check-coverage.mjs --strict   # 验收时：还有「待写」页面也算失败
npm run preview      # 本地预览构建结果（带搜索）
npm run search:test  # 可选：用真实问法实测中文 / 日文 / 英文搜索，并检查无结果时的兜底（需要仓库根目录装好依赖）
```

站内搜索是 Starlight 自带的 Pagefind。原词没有结果时，搜索框会去掉问法里常见的虚词（的、区别、どこ、とは、how to 等，见 `src/ask.mjs`）再搜一次并说明改搜了什么，同时给「把这个问题带去问 Kumi」。这只是帮助站前端的搜索兜底，和产品里怎么理解问题无关。

死链检查扫 `dist/` 里所有页面、每页的 Markdown 版和 `llms-*.txt` 的站内链接与锚点，有死链时构建失败。

### 覆盖检查

`scripts/check-coverage.mjs` 在构建后对照 `coverage.yaml`（经 `src/generated/coverage.json`）与 `dist/agent/pages.json`（每页的 frontmatter）：每个能力（标 `excluded` 的除外）至少有一篇页面；列出的页面都在 `nav.mjs` 里；这些页面 frontmatter 的 `capabilities` 里有这个 ID；页面里写的能力 ID 都在 `coverage.yaml` 里。正文还是「待写。」的页面只提示，加 `--strict`（或 `HELP_COVERAGE_STRICT=1`）时算失败。主项目的 `tests/help-coverage.test.ts` 另外检查路由、设置分区、连接与能力的页签、MCP 工具、计费错误码、套餐权益这几处清单都在 `coverage.yaml` 的 `sources` 里——加了新功能而没写文档时主项目测试会失败。

### 旧地址重定向

第一版的 8 个地址（`start/how-kumi-works`、`ask/library`、`apps/apps`、`apps/skills`、`team/layout`、`account/plans-credits`、`dev/skill-reference`、`dev/errors-limits`）在 `nav.mjs` 的 `REDIRECTS` 里，三种语言都跳到新地址。

## 配置

构建时从环境变量读。默认值只是占位（`*.example.com`），**上线前必须设好前两个**，否则「问 Kumi」和 sitemap、llms.txt 里的链接都指向不存在的地址：

| 变量 | 上线前 | 用途 | 默认 |
|---|---|---|---|
| `HELP_SITE_URL` | **必须设** | 帮助站自己的地址（sitemap、llms.txt、Markdown 版里的绝对链接） | `https://help.kumi.example.com` |
| `KUMI_APP_URL` | **必须设** | Kumi 产品地址：「问 Kumi」打开 `<KUMI_APP_URL>/#/?ask=<问题>`，产品把问题预填进首页输入框、不自动发送 | `https://kumi.example.com` |
| `HELP_REPO_URL` | 按需 | 「编辑此页」指向的仓库 | `https://github.com/ptmafia/kumi-ai` |
| `HELP_FEEDBACK_URL` | 按需 | 「报告问题」的去处（客服表单、反馈页或 `mailto:`）。产品里目前没有反馈入口，**不设就不显示这个按钮**；不指向代码仓库的 issue | 空 |

「问 Kumi」带的问题：文章页的页头和文末带「关于「<文章标题>」：」，读者接着写自己的问题；在搜索框里搜过之后，页头带搜索词；搜索没有结果时，搜索框里有「把这个问题带去问 Kumi」，带原问题。

## 部署到静态托管

`npm run build` 之后，把 `help/dist/` 整个目录上传到任何静态托管即可（对象存储 + CDN、任意静态网站托管服务、Nginx 都行）：

- 构建命令：`cd help && npx --yes pnpm@11.25.0 install --frozen-lockfile && HELP_SITE_URL=… KUMI_APP_URL=… npm run build`（需要「报告问题」时再加 `HELP_FEEDBACK_URL=…`）
- 发布目录：`help/dist`
- 404：把 `404.html` 设为找不到页面时返回的页面。
- 根地址 `/` 是一个按浏览器语言跳到 `/zh/`、`/en/`、`/ja/` 的小页面，不需要服务器端重定向。
- 地址都以 `/` 结尾（例如 `/zh/data/meta/`），托管默认把目录映射到 `index.html` 即可。

## 给 Agent 读的版本

- `/llms.txt`：最前面是「For agents: start here」（机器可读参考、每个配方一行带锚点、开发者全文），然后三种语言各一节，分区顺序与侧栏一致，每篇一行「标题 + Markdown 地址 + 一句话（type · for）」。缺译的页面只列在中文节里。节标题「## 简体中文 / ## English / ## 日本語」不要改：Kumi 产品内的 `read_help` 按它截取当前语言的目录。
- `/<语言>/llms-full.txt`：一种语言的全部文章拼成一份，生成参考的表格以 Markdown 输出。
- `/<语言>/llms-dev.txt`：只含开发者区（概念、快速开始、指南、参考、配方），给编程 Agent 一次读完；缺译的页面用中文。
- 每篇文章的 Markdown 版：页面地址把结尾的 `/` 换成 `.md`，例如 `/zh/data/meta.md`；正文里的组件（参考表、示例 JSON、场景组合表……）换成同样内容的 Markdown，页尾有「相关理念」和机器可读参考的地址。文末也有「Markdown 版」与「复制给 AI」。
- `/agent/*.json`：机器可读参考原样公开（`mcp.json`、`openapi.json`、`errors.json`、`limits.json`、`plans.json`、`oauth.json`、`skill-format.json`、`ontology.schema.json`、`app-manifest.schema.json`、`integration.schema.json`、`cards.schema.json`），`/agent/index.json` 是目录，`/agent/pages.json` 是全站页面清单（标题、类型、读者、能力 ID、地址）。

Kumi 产品内的 `read_help` 工具（配了 `KUMI_HELP_URL` 时）读的就是这里的 `llms.txt` 与每页的 `.md`。

## 生成参考

`dev/ref/*` 的 11 篇参考页是手写导言加参考组件，组件读 `src/generated/*.json`。这些 JSON 由主项目从代码生成：

```bash
# 在仓库根目录
npm run gen:help-ref            # 重新生成 help/src/generated/
npm run gen:help-ref -- --check # 只比对（tests/help-reference.test.ts 调它；代码变了而参考没更新时 npm test 失败）
```

- MCP 工具、资源、prompts、技能、OAuth、套餐权益、技能包格式：直接 import 服务端代码。
- 本体定义、应用 manifest、系统集成、卡片的 JSON Schema：同一份 zod schema 经 zod 3.25 自带的 `zod/v4` 的 `toJSONSchema` 转换（`scripts/help-ref/schemas.mjs`，子进程里把 `zod` 解析成 `zod/v4`，不新增依赖）。
- 对外 REST：手写 `api/openapi.yaml`，生成器校验后转 JSON；`tests/help-openapi.test.ts` 用 API Key 对每个操作发真实请求做契约测试。
- 错误码：`api/errors-catalog.yaml`（对外的码，三语含义与处理办法）与 `errors-ignore.yaml`（内部码）；生成器和测试静态扫描 `server/`、`shared/` 里的错误码字面量，两边必须一一对上。
- 限额：`api/limits-catalog.yaml` 只写「文件 + 导出名 + 三语名称」，值从源码常量 import（常量改名或删除时生成失败）。
- 示例：`agent-examples/` 里的文件由测试按 schema 校验；MCP 示例可以用 `node --import tsx scripts/help-ref/capture-mcp-examples.ts` 重新采集（双十一演示数据、脚本化模型），REST 示例可以用 `HELP_OPENAPI_DUMP=<目录>` 跑契约测试拿到真实返回再截断。

## 写作组件

MDX 页面里用 `import X from "@components/X.astro";` 引用（不用数 `../`）。每个组件在 `.md` 版里都输出同样内容的 Markdown。

| 组件 | 用在哪 | 写法 |
|---|---|---|
| `Example` | 配方、参考：放一个示例 JSON（只引用 `agent-examples/` 里的文件，不手写另一套） | `<Example file="mcp/kumi_compute_metric.response.json" title="返回" />` |
| `Anchor` | 配方等需要稳定锚点的标题下面 | `## 1. 查上周 ROAS 最差的 3 个广告活动` 下一行写 `<Anchor id="worst-roas-campaigns" />` |
| `CopyForAI` | 「复制给 AI」：整页，或从某个 `Anchor` 起的一节（配方下面） | `<CopyForAI section="worst-roas-campaigns" />` |
| `ScenarioAssets` | 场景页「这个场景由哪些资产组成」 | `<ScenarioAssets ontology="…" connection="…" dynamic="…" result="…" app="…" />` |
| `AssetCard` | 资产类型卡（放在 Starlight 的 `<CardGrid>` 里） | `<AssetCard type="ontology" title="本体与口径" href="/zh/ontology/what-is-ontology/" desc="…" say="…" />` |
| `SectionCards` | 分区首页 / 概念页的「下一步」卡片 | `<SectionCards prefix="ontology/" />` 或 `<SectionCards slugs="data/meta,data/shopify" />` |
| `LoopDiagram` | 总纲闭环图（四个节点链到理念页与场景总览） | `<LoopDiagram />` |
| `RecentUpdates` | 最近更新（更新日志里每条一个 `## ` 标题，下面第一段是说明） | `<RecentUpdates n={3} />` |
| `ref/*` | 参考页：`McpToolTable`、`McpResources`、`OAuthRef`、`RestRef`、`ErrorTable`、`LimitTable`、`PlanTable`、`SchemaDoc`、`GeneratedNote` | `<LimitTable group="mcp" />`、`<SchemaDoc schema="ontology" />` |

frontmatter 的 `philosophy` 会在文末自动渲染成「相关理念」（正文里已经链过的理念页不重复列）。首页组件 `<Home lang="zh" hide="scenarios" />` 可以去掉和正文重复的区块。

## 更新截图

截图用主项目的生产构建 + 全新的临时数据目录（`mkdtemp` 在 `/tmp` 下新建、结束后删除）+ 脚本化的假模型 + 本地假平台（Meta、Google Ads、Shopify、GA4 用 `tests/helpers/fake-ad-platforms.ts`，Ptengine 用 `tests/helpers/fake-ptengine-mcp.ts`）生成，不碰 3008、不读 `.env`、不用任何真实凭据，服务进程结束时按 PID 关掉。演示设定与蓝图一致：DTC 跑鞋品牌、工作空间「Kumi 演示」、主推款「银灰跑鞋」。每种语言一个演示工作空间，先走一遍上手（「开始使用 Kumi」、接 Meta、第一个答案、规则确认卡、首页「今天」），再截各页面。

- 主流程（上手、孵化、首页与几个列表页）的 15 张在 `scripts/screenshots.mjs` 里截。
- 第二版蓝图（[PLAN-v2.md](PLAN-v2.md) §7）各写作包新增的截图，各在仓库根目录 `scripts/help-shots-w1.mjs` … `help-shots-w8.mjs` 里：每个文件导出 `NAMES`（截图名，照蓝图逐字）、可选的 `ENV`（服务要多带的环境变量）和 `run(c)`（每种语言跑一次；`c` 里有什么见 `screenshots.mjs` 的 `ctxFor` 注释）。需要直接在数据目录上造数的放在 `scripts/help-shots-<包>-*.ts`，由 `c.runTs()` 在服务运行时跑。
- 蓝图里写明手绘 / 自绘的（W1 闭环示意图、W7 `roles-matrix`）不在脚本里。

```bash
# 在仓库根目录
npx --yes pnpm@11.25.0 install --frozen-lockfile   # 主项目依赖
npm run build                                       # 主项目生产构建（dist/server.js）
node --import tsx help/scripts/screenshots.mjs      # 全部截图、三种语言
SHOTS_LANGS=ja node --import tsx help/scripts/screenshots.mjs   # 只重截一种语言
node --import tsx help/scripts/screenshots.mjs --only how-calculated,api-keys   # 只重截这几张（三种语言）
node --import tsx help/scripts/screenshots.mjs --list   # 列出全部截图名（按写作包分组）
```

- `--only` 时上手流程照样会走（别的截图依赖它造出的数据），只跳过没点名的截图和它们的准备步骤。
- 浏览器默认用 Playwright 的 chrome-headless-shell（`~/Library/Caches/ms-playwright/chromium_headless_shell-1243/…`），别的路径用 `CHROME_PATH` 指定。
- 输出 `help/public/screenshots/<语言>/<名字>.webp`，文章里用 `/screenshots/<语言>/<名字>.webp` 引用。
- 某一张没截成时脚本会列出来并以非零退出；设 `SHOTS_DEBUG=/tmp/某个目录` 会把出错时的画面存下来。
- UI 改版后重跑一次，再 `npm run build` 检查死链。
- 新增截图：在对应写作包的 `scripts/help-shots-w*.mjs` 里加名字和一步（用 `c.step` 包起来、`c.want(名字)` 时才准备），重跑 `--only 新名字`。

## 新增文章

1. 在 `src/content/docs/zh/<分组>/<slug>.md`（要用组件时是 `.mdx`）写中文原文，按 [PLAN-v2.md](PLAN-v2.md) §4 的页面类型模板与 [WRITING.md](WRITING.md) 的规范；frontmatter 写全 `type`、`audience`、`capabilities`（覆盖矩阵的能力 ID）等。
2. 在 `src/nav.mjs` 对应分组里加上 `<分组>/<slug>`（侧栏与 llms 系列同时生效），并在 `coverage.yaml` 里把它对应到能力。
3. 需要截图时，在对应写作包的 `scripts/help-shots-w*.mjs`（仓库根目录）里加一步，用 `--only` 重跑这一张（见「更新截图」）。
4. `npm run build` 通过（含死链检查与覆盖检查）。

## 新增翻译

1. 把中文文件复制到 `src/content/docs/en/` 或 `ja/` 的**同一个相对路径**，翻译正文和 frontmatter 里的 `title`、`description`。
2. 界面上的按钮、菜单名一律照产品界面逐字写（产品的译文在仓库 `shared/i18n/locales/<语言>/`），术语照 [WRITING.md](WRITING.md) 的术语表；站内链接改成对应语言的前缀（`/en/…`、`/ja/…`），截图换成对应语言的。
3. 还没翻译的页面不用建文件：Starlight 会自动用中文原文顶上，并在页首提示「这个页面还没有这种语言的版本」。

第二版按 PLAN-v2 重写，中文审过之后统一译英日；在那之前，第一版留下的英日原文（部分页面）照旧显示，其余页面回退到中文并提示。
