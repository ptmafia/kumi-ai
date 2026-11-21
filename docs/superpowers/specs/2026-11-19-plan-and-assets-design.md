# 企划、图片与设计规范资产、落地页发布与编辑补齐（2026-11-19）

> 状态：**用户已看静态稿并同意**（`~/Downloads/kumi-mockups/plan-and-assets/`，10 屏）。用户原话：「做，但做之前你要给我静态稿」→ 审完「同意，你现在静态稿部分只能说还行，属于简化版本，可以理解，做到时候要足够完善才可以，另外不能因为加入了功能就把产品和架构设计复杂了懂吧」。
> **两条硬约束**：① 每项功能按 Ptengine 的完整行为实现（下文「完整行为」各节），不按静态稿的简化程度；② 不新增平行概念 / 导航 / 存储 / 编辑机制——新东西都是已有机制的一个实例（§1）。
> 参照源码（只读）：Ptengine 前端 `~/Documents/Ptmind/Ptengine/frontend-base/apps/x/src`（企划 `views/landing-pages/ai/new/**`、`views/planning/**`；设计规范 `views/landing-pages/assets/DesignSpec*`、`v4/editor-host/designSpecTheme.ts`；图片 `ImageAssetPanel.tsx`、`image-assets/*`；字体 `components/landing-pages/fonts/*`；代码 `views/landing-pages/folder-scripts/*`；导入 `views/landing-pages/import/*`；预检 `views/landing-pages/publish/*`；出图 `components/landing-page-editor-v4/quick-edit/V4QuickImageEdit.tsx`）；Ptengine AI 服务 `~/Documents/Ptmind/Ptengine/mastra-ai-lp-service`（用户已授权读取，企划提示词与 skill 在 `src/mastra/agents/lpx/**`、仓库根目录 `workspace/skills/**`、`src/mastra/api/lpx/**`）。

---

## 0. 要做什么、为什么

对比 Ptengine 落地页后，Kumi 缺的、且不依赖 Ptengine 自家数据的能力按价值排序是：企划；发布前的 SEO 与分享；图片素材库；设计规范；快捷编辑出图；导入网页、代码继承、字体。企划是做落地页之前的策划案（诉求设计 → 构成 → 线框 → 交给页面），在 Ptengine 里是一条「提案」资产，输入来自资产库的画像、商品、渠道等卡片——这与 Kumi「资产组合成场景、回流为 AI 上下文」的理念一致，而 Kumi 的输入可以直接来自本体（结构性优势）。

**不做（留位）**：依赖 Ptengine 数据的埋点采集、热图、A/B 分流、转化看板（等 Ptengine 原生源）；自定义域名（上线清单）；Adobe Fonts（需要第三方嵌入脚本，等有用户要求）；v5 站点包。

## 1. 架构：全部是已有机制的实例

| 新东西 | 落在哪个已有机制上 | 不新增什么 |
|---|---|---|
| 企划 | 第三个**官方模块**（`shared/modules/registry.ts` 一条 + 一个 `ModuleAdapter`），资产类型 `plan`；AI 走同一个搭建会话 + `module_*` 工具；修订用 `module_revisions` | 不另做企划专用的 AI 通道、存储或撤回机制 |
| 图片 | **`file` 资产**（mime 为图片），资产库里给图片网格视图；页面引用表沿用 `module_media`，改为记「页面 → 图片资产」 | 不新增 image 资产类型 |
| 字体文件 | 同上，**`file` 资产**（mime 为字体） | 不新增 font 资产类型 |
| 设计规范 | 新资产类型 `design_spec`（明细表 + VERSIONED_KINDS，版本、分享、文件夹白拿） | 不做独立的品牌中心页 |
| 品牌口吻 | 设计规范的「语气」字段；AI 同时读它和本体里已有的背景记录，**不做双向同步** | 不新增品牌资产、不新增本体模板 |
| SEO 与分享 | 落地页 `settings` 加字段，随版本快照；发布页一个页签 | 不新增表 |
| 文件夹代码 | 文件夹资产的 `summary`/data 记代码片段；页面 `settings` 记停用的继承项 | 不新增 scripts 表 |
| 联网调研 | 两个通用 Agent 工具 `web_search` / `web_fetch`（只在企划搭建会话挂载） | 不新增浏览器服务 |
| 生图 | 模型连接（provider）加一个能力位「能出图」+ 出图模型名；`generateImages()` 与 `completeOnce` 并列，共用计量与积分闸 | 不新增 provider 类型 |
| 识图（写替代文字、解析设计规范截图） | `completeOnce` 放宽为接受图片输入 | — |
| 网页导入 | 落地页搭建会话里的一个工具 `import_page`（读 HTML/ZIP/URL → 精简结构 + 图片入库）+ 现有 `module_edit` 重建 | 不新增导入流水线页面以外的机制 |

**前置的去硬编码**（第一个任务）：工具层、搭建模式、标签、URL、文案里写死「表单 / 落地页」二选一的地方，全部改为从模块注册表派生（注册表条目增加 `editorFlag`、`url(id)`、名称等字段），使第三个模块只是「一条注册 + 一个适配器」。清单见 Kumi 调查（`server/modules/tools.ts:40-45,75-76,115`、`shared/build-tools.ts:56`、`server/engine/build-modes.ts:123-127`、`shared/builtin-skills.ts:47,63`、`shared/types.ts:253`、`shared/assistant.ts:109`、`server/assets/codecs.ts`、`server/assets/repo.ts:626-628`、`server/assets/hooks.ts:132-140`）。

## 2. 发布前的 SEO 与分享（静态稿 01）

**完整行为**（照 Ptengine `publish/*`，去掉 Ptengine 特有部分）：
- 字段：`seo.title`（必填、≤80 字，阻止发布）、`seo.description`（≤160 字）、`seo.keywords[]`（中英文逗号分隔、原样去重保序）、`faviconAssetId`、`og.{title?,description?,imageAssetId}`、`noIndex`、`canonical?`。存在 `landing_pages.settings`，**保存版本时快照进版本行**（已发布页面的 SEO 随版本走）。
- 预检计分：title 缺失是阻止项；description / keywords / favicon / 分享图缺失各是可跳过的提醒；分数 = 100 − 未跳过失败项权重（title 20，其余各 5）。
- 「AI 按页面内容写」：读当前草稿（+ 来源企划的简报），一次写 title / description / keywords，作为一笔可撤回的设置改动；草稿正文不足 100 字时提示内容不够。
- 「AI 体检」：SEO 与 AI 搜索（GEO）两项分析，结果 `{score, issues[{severity,category,message,suggestion}]}` / `{score, recommendations[...], pageSummary, faq[], jsonLd[]}`；按草稿 HTML 的哈希判断结果是否过时并可只重跑过时项；分数档 ≥80 好 / ≥50 中。「一键优化」= 替代文字修补、JSON-LD、viewport、html lang（发布时注入 head，不改可见内容）+ 可选的「插入 FAQ 区块」（走 `module_edit`，可撤回）。关闭收录时不显示体检。用 `completeOnce`。
- 页面体检（独立页签）：外部请求按主机分组、引用的脚本、页面体积（精确 / 探测 / 未知并说明原因）、可优化项（阻塞脚本 / 样式、未知大小资源、非 WebP 外部图片、残留占位、可收窄的字重）。纯展示。
- 预览：搜索结果卡与分享卡实时预览；网站图标默认取设计规范的 Logo 生成 32/180 两档。
- 注入：`compile.ts` 的 `finalizeHtml` 按版本里的 settings 注入 `<title>`、meta、og:*（绝对地址）、favicon、canonical、robots、JSON-LD。

## 3. 图片资产（静态稿 02）

- **模型**：图片 = `file` 资产且 mime ∈ png/jpeg/gif/webp/avif（svg 继续拒收，安全理由不变）；summary 记宽高、缩略图、替代文字、标签、来源（上传 / 粘贴 / Figma / 外链 / AI 生成）。替代文字是资产属性（Ptengine 没有，Kumi 加：上传后 AI 识图写一版，可改），发布时缺 alt 的 img 用它补。
- **上传**：浏览器端压缩（照 Ptengine `imageUploadPipeline`：源 ≤100MB；gif 原样且边 ≤8000；jpeg/png/webp/avif → WebP q0.95、长边 ≤4096、保留透明；Worker + OffscreenCanvas，失败回退 DOM canvas；按内容哈希去重——同一工作空间同一张图只存一份）。服务端来源（Figma、外链、AI 生成）也按同一规则在服务端转 WebP（引入纯 wasm 的编码库，不引入原生模块；如无合适的纯 wasm 库，服务端来源保留原格式并记录）。
- **引用**：`module_media` 改为「拥有资产（落地页 / 表单 / 企划 / 设计规范）→ 图片资产 id」的引用表（新迁移：加 `fileAssetId` 列）；页面里的地址改为与页面无关的 `/api/files/<assetId>/<sha>.<ext>`；读权限 = 能看图片资产，**或**能看引用它的任一资产（避免分享页面却看不到图）。发布改写与托管路由保持 `img/<sha>.<ext>`。
- **资产库**：「图片」视图——网格、搜索（名、标签、出现在哪）、筛选（未使用 / 广告截图 / 来自 Figma / AI 生成）、按引用分组或平铺；详情抽屉（预览、尺寸与压缩前后、替代文字、标签、可见范围、被谁用着、整体替换、复制地址、移到回收站）；回收站（恢复 / 彻底删除；被已发布页面引用时先提示，已发布页面不受影响）。
- **选图入口统一**：落地页编辑器「换图」、分享图、网站图标、表单图片题、设计规范 Logo、企划附件都用同一个图片选择器（选现有 / 上传 / 粘贴地址 / 生成）。
- 迁移：现有 `module_media` 行转成图片资产（迁移脚本 + 测试）。

## 4. 设计规范（静态稿 03）

- **资产类型 `design_spec`**，明细字段照 Ptengine：`brandName`（必填）、`logoText?`、`logoImageAssetId?`、`logoTagline?`、`logoRules{clearSpace?,minSize?,donts[]}`（donts 也做编辑——Ptengine 不渲染，Kumi 补齐）、`colors[{name,hex,usage,percentage}]`（整数、合计 100）、`fonts[{role,family,note?}]`、`imageryStyle?`、`tone`（语气与禁用；AI 写文案时读它，也读本体里已有的背景记录，两者不同步）、`sourceUrl?`；状态 draft / generating / generated / failed；有版本（回滚 = 用旧内容再存一版）。
- **页面**：四节（标志 / 色彩 / 字体 / 图片风格）+ 语气与禁用；读态空节隐藏、编辑态全显；保存前归一（trim、丢非法 hex、丢空字体行、占比夹紧取整）；名称或品牌名为空、占比合计不为 100 时不能保存；保存冲突（乐观锁）提示重载；保存失败不退出编辑。
- **解析**：输入官网地址（或上传 PDF / 品牌手册图片）。服务端用 `safeFetch` 取 HTML 与外链 CSS，jsdom 解析：统计 color / background / border 等声明的出现频次（按选择器作用面加权）、h1–h3 与 body 字体、Logo 候选（含 logo 字样的 img、header/nav 内 img、og:image、favicon）；再用 `completeOnce`（有图片输入能力时附上 og:image / Logo 候选图）按 mastra `studio-asset-generator/kinds/design-spec.ts` 的规则生成（hex 只能取自候选列表、占比合计 100、5–8 色、logo 地址逐字取自候选、donts 3–5 条）。PDF：抽文本 + 首页图交给模型。状态与失败重试照 Ptengine（解析中只锁这一条；失败给「重新解析 / 删除」）。**不引入无头浏览器**；对靠脚本渲染的站点会说明「只解析到静态样式，建议核对」。
- **映射到主题**（照 `designSpecTheme.ts`）：按占比降序、去重 hex → `--color-brand-1..N`（注释「名称 · 用途」），`--color-primary: var(--color-brand-1)`，`--color-accent` 取第一个匹配 CTA 正则的色；同名 token 就地覆盖、新 token 追加；字体：Google 目录有就声明、字体资产有就绑定、都没有提示未命中；重复应用幂等；一次 AI 编辑层事务，可撤回。
- **用在哪**：新建落地页 / 企划 / 表单外观时选一套（不选则用工作空间最近的一套）；编辑器 AI 面板「套用设计规范」；页面记住所用规范，规范之后改了不自动改已发布页面，页面上提示「套用最新规范」。

## 5. 企划（静态稿 04–08）

### 5.1 模型
- 资产类型 `plan`、官方模块「企划」（入口：工作空间菜单「Kumi 自带」、全部应用、输入框「+」、⌘K、对话里说「先做个企划」）。业务表 `plans`（id = 资产 id、workspaceId、`draft` JSON、`draftRev`、`stage`、`updatedAt`）；`draft` 结构对应 Ptengine `WizardProposalContent` 去掉 Ptengine 专有部分：
  - `intake`：`lpType`（site / long-form / article / survey / catalog / 自由文本）、`refs`（本体对象 id 与背景记录 id：商品、活动、受众分群、转化目标、灵感 / 资产 id：广告截图、表单、落地页、图片、文件）+ 逐项备注、`notes`、`attachments`、`language`、`designSpecId`、`methodology`（内置方法预设 id 或团队的「方法」背景记录 id）。
  - `requirements`：`personas[]`（JTBD 五栏 situation/problems/criteria/worries/habit + 可选关联分群）、`overview[]`（facet：product 5 栏 / channel 5 栏 / goal 4 栏 / data 条目 / competitor 条目带 kind direct·indirect·baseline / benefit 条目带 axis·proof·edge）、`axes[]`（诉求轴）、`zeitgeist[]`（不展示，供下游）、`copies[]`（headline, subhead, reference, use ∈ 8 种用途, status 采用/候选/避免）、`coreCopyId`。每条有 `point`（中日 ≤20 字的结论句）、`bullet`、`details`（含出处 URL）。
  - `outline`：`storyline`、`preferences`（pageLength / copyDensity / copyLength 五档、approach 五档、headings、cta）、`sections[]`（name 唯一、purpose ∈ 14 种角色、4 个 bullet、copy{eyebrow?,headline,claim?,description,cta?,ctaNote?}）。
  - `wireframe`：`sections[]`（name 与构成逐字一致、`html` 恰好一个 section，v4 格式：只用 Tailwind 与主题 token、`data-pt-type` 八类、图位占位带 `data-pt-image-prompt`）；公共骨架由服务端生成，不由模型写。
  - `sim[]`：模拟用户的最近结论（不持久化原文对话，只存「建议改的点」）。
  - `handoffs[]`：做出的页面 / 表单 id 与当时的企划修订号。
- **上游变了，下游标「已过时」**：构成记录它基于的诉求摘要（核心文案、采用/避免方向、简报的哈希），线框记录它基于的构成哈希；仅追加未采用候选不触发。向前切到已过时的一步时询问「保留 / 重新生成」。

### 5.2 AI（Kumi Agent + 搬过来的规则）
- 企划搭建会话（`build.kind = "plan"`），挂载：`module_*`、`web_search`、`web_fetch`、本体与背景查询工具（现有 `find_context` / 对象查询）、`ask_user`。**每一幕一个内置技能**，内容从 mastra 搬并按 Kumi 改写（去掉 Ptengine 专有的 studio asset / pt-context，改为引用本体与 Kumi 资产）：
  - `plan-requirements`：`lp-appeal-analysis` 全文 + `requirements-analyst` 系统提示的输出规则（JTBD 五栏、各 facet 固定栏位、竞品 ≥2 direct ≥2 indirect + baseline、诉求轴 3–5 从画像侧推导不重叠、选择理由须胜过直接 / 间接 / baseline、先调研再动笔且来源写完整 URL、成品报告不得出现「待补充 / 推测 / TBD」、修改规则：局部重发对象 / 方向变化重发依赖对象 / 根本变化 reset）；文案部分搬 `copywriting-general` 与 `copywriting-ja`（日文含药机法 / 景表法章节）的 catch copy 规则（每批 20 条、8 种用途各 ≥2、≥4 条带 reference、两段式 ≤6、长度、禁用句式、Swap test）。
  - `plan-outline`：`lp-structure-plan` 全文（四项输入、axis ≠ device、高风险品类必须有 authority 区块且不编造监修、类型与区段、CTA hook、遗漏检查、B2B/B2C、不点名竞品）+ `outline-designer` 输出规则 + `outline-preferences` 对照表 + 方法预设（`methodology.{zh,ja}`，12 个行业，搬成技能参考文件）。
  - `plan-wireframe`：`structure-to-wireframe-v4` 全文（红线、组件词汇、图位规则、页面宽度、交付前检查）+ `wireframe-designer` 规则（只改 section 内容、不增删重排、确认过的文案逐字摆放、手机单列）。
  - 与现有 `lp-generation` 的关系：`lp-generation` 保留给「不经企划、一句话建页」；企划的构成 / 线框技能引用同一份块词汇，不维护两套。
- **输出协议 = AI 编辑层**：`module_edit` 的 change 是「一幕内的对象序列」，对象类型照 mastra（requirements：persona / overview / axes / zeitgeist / copies / reset；outline：storyline / section / replace-section / insert-section / delete-section / reset；wireframe：wf-section / replace-wf-section / reset）。**校验在适配器里**（照 `completeness.ts`：栏位齐全、人数 ≤3、direct/indirect ≥2、baseline ≥1、axes ≥3、benefits ≥2 且四栏齐、占位语正则命中视为空、素材有数据信号却没有 data 卡视为缺项）；不完整时工具结果列出缺项，Agent 补写（最多两轮），仍缺则如实标出。线框 HTML 用 lp-editor-core 校验（同落地页）。
- **一次性能力**（不进会话，REST + `completeOnce`）：
  - 文案再来一批（带方向，可留空）、给历史文案补用途分类；
  - 单卡 / 单栏 AI 修改（1 或 3 个版本，对照后应用）；
  - 查证来源（explain-source：逐句标 用户资料 / 网络调研 / 前一步 / AI 推断 + 出处与原文引用，按字符计算构成比例；无出处的数字与排名是重点提示）；
  - 改写（rewrite，可读指定网页）；
  - 模拟用户（audience-sim：默认与严格两档，规则照 mastra——默认立场是关掉页面、第一句说最强的阻碍、必须引用原文、缺失本身是反应、最多一句夸奖、严格档给结论 + ≤3 阻碍 + 会转而做什么 + 什么能改变主意）。
- 模型：用工作空间给 Kumi 配的模型；`completeOnce` 的一次性调用同样计量。

### 5.3 界面（三幕 + 新建 + 交接，照 Ptengine 完整行为）
- 新建：三种起点（想清楚了 / 从在投广告开始〔必须带图〕/ 从已有构思开始〔必须带文件〕）；句子槽位从本体挑（商品、受众分群、渠道 / 活动、转化目标、灵感），挑中的对象把相关背景一起带上；附件、设计规范、语言。
- 诉求设计：01 前提信息（画像 JTBD 卡永远第一、商品、竞品两栏 + 行业常规、流量渠道、数据洞察〔有数据才显示〕、转化目标）/ 02 策略分析（诉求轴编号块两列、选择理由四列表）/ 03 价值主张（采用 / 候选 / 避免三区，星标核心、对勾采用、叉避免，再点退回；核心默认第一条；按用途筛选；「再来 20 条」先问方向）；行内编辑（点选浮出工具条、双击或回车改字）、单卡与单栏 AI 修改、查证来源（环形图 + 四组来源 + 确信度；用户资料可「修正资料」原地打开对应本体对象 / 资产）；画像引用的分群显示真实指标作依据。
- 构成：看板（拖拽重排、上下移、删除二次确认、折叠、标题行内编辑、单块重新生成带意见）、整体重新生成（增加 / 精简 / 重新生成 / 自定义）后进入**差异审阅**（插入 / 删除 / 替换 + 人群分析 + 故事线逐项接受或拒绝）；页面偏好（四条五档滑轨 + 标题模式 + CTA 形式，自定义未填不能保存）；受众分析用本体里的真实流量构成（冷 / 热）；少于 3 块不能进入下一步。
- 线框：逐块线框画布（沙箱帧、自动量高、只读骨架 + 片段），点选 text / image / block，工具条（删除、改字、换图、AI 修改、查证来源、生成配图）；整体重新生成（丰富 / 精简 / 重新生成 / 自定义）；撤销重做；全屏；左栏构成缩略列表联动；右栏「AI / 模拟用户」两页签（多个画像可切换扮演对象，每幕 4 条建议问法，「交给 AI 改」）；导出（线框 HTML、构成 CSV、诉求 CSV）。
- 版本：企划有「存为版本」与版本记录（回到某版 = 再存一版）；撤销栈在编辑器内。
- 交接：「做成页面」——落地页（线框 → v4 页，经 `normalize` 补 id，套设计规范主题；没有线框则用构成直接生成）、两个版本（同一构成两套核心文案各一页）、表单（企划类型为问卷或需要留资时，用画像与转化目标出题）。页面记住 `planId + planRev`；发布页与编辑器显示「来自企划」，企划之后变了显示差异并可「带到页面」（作为该页 AI 会话里的一条开场指令，**填进输入框不自动发送**，与 Ptengine 一致）。一份企划可反复做多页，不标「已完成」锁死。

## 6. 快捷编辑出图（静态稿 09）

- **能力**：模型连接加「能出图」能力位与出图模型名（OpenRouter / OpenAI 兼容的 images 接口；参照 mastra `api/image-generation/stream.ts`：主路径 `POST /images`、`n`、`aspect_ratio`、`output_format`、参考图以 `input_references` 传入；备用路径可选）。`generateImages({prompt, count, aspectRatio, referenceAssetIds?, productAssetIds?})` 与 `completeOnce` 并列，计量按调用人。工作空间没有能出图的连接时，出图入口说明「在连接与能力里加一个能出图的模型连接」而不是置灰无说明。
- **界面**（照 `V4QuickImageEdit`）：选中图片 → 提示词（默认取图位的 image prompt）→ 参考当前图（非占位时）/ 从图片资产另选参考 / 最多 3 张商品图（保真规则照 mastra `product-images.ts`）→ 候选数 1–3 → 比例按元素实测取最近的 1:1/4:3/3:4/16:9/9:16 → 流式出图、每张入图片资产（标「AI 生成」）→ 切换候选画布即时预览（只换 src、去 srcset/sizes）→ 单格重试 → 应用（一笔改动，可撤回）。AI 运行中锁定。人像：只做构图与氛围，不合成真人脸；需要真人照片时提示从图片资产选。
- 同一能力也用于：线框图位「生成配图」（灰阶线稿风格，规则照 `wireframe-illustration.ts`）、分享图「用首屏生成」、画像头像。

## 7. 导入网页、代码继承、字体（静态稿 10）

- **导入**（照 Ptengine 导入的检查与审阅流程，但产物是 v4 可编辑页）：上传 HTML（预检前 4KB）/ ZIP（≤50MB，防路径穿越与压缩炸弹）/ 网址（`safeFetch`）→ 服务端解包、图片入图片资产、识别第三方脚本（GA / GTM / Meta Pixel / 外部表单 / 其他）→ 审阅页（来源、预览、脚本逐个保留 / 丢弃，默认保留第三方、可选整体压掉页面脚本、警告与还原风险、版权确认）→ 提交后在落地页搭建会话里由 Agent 用 `import_page` 读精简结构、按 v4 三层结构重建（`module_edit` 分块写入），保留的脚本进页面「代码」设置，还原不了的列入页面检查。
- **代码继承**（照 `folder-scripts`）：文件夹上的代码片段 `{id,name,enabled,type: gtm|custom,position: head|bodyStart|bodyEnd,code?,containerId?}`（GTM 只填容器 ID，校验 `/^GTM-[A-Z0-9]+$/`，服务端展开官方片段 + noscript；自定义原样注入，head 代码不能提前闭合 head）；整份覆盖保存、顺序有语义可拖拽、每个动作立即保存（乐观更新、失败回滚、串行）；沿目录从根到叶累加；页面上只读列出继承项 + 「本页停用」；页面自己的代码在编辑器「代码」分区。**改了即时生效**：Kumi 托管页在出页时注入，不用重新发布；边缘站点自动用已发布版本重新部署（不出新版本），结果按 全部 / 部分 / 截断 / 失败 报告。托管页 CSP 在页面有自定义代码时放开 https 脚本（仍在沙箱内）。
- **字体**（照 `fonts/*`）：上传 ttf/otf/woff/woff2（≤20MB），浏览器端解析家族名、字重、样式、字形数并预览样张，提示授权责任；字体是 `file` 资产；**发布时服务端子集化**（按页面实际用字 + 语言包，纯 wasm 库）；Google Fonts 目录快照（构建期生成）选择器（虚拟滚动、按可视区加载预览、默认 400/700 就近取）；缺字体检测（三处来源并集、排除 generic）、打开编辑器时自动解析（资产库有就绑、Google 有就写 link、都没有才算缺）；批量替换（落点字重按 CSS Fonts L4 预填、单趟扫描、改三处）。

## 8. 安全与边界

- `web_fetch` / `web_search` / 设计规范解析 / 导入网址 / 出图参考图：一律 `safeFetch`（不连内网、不跟跳转、限时限大小），只在用户发起的会话或操作里调用；搜索用 DuckDuckGo HTML、被限流时回退 Bing（照 mastra `web-search.ts`），结果只给模型摘要与链接。
- 自定义代码只在发布产物与托管页里运行（沙箱 CSP），不进编辑器画布；导入页面的脚本默认不执行于画布。
- 图片读权限规则见 §3；SVG 继续拒收。
- 所有新的用户可见文案中英日三语；不写供应商名（OpenRouter 等只出现在运维文档）。

## 9. 测试与验收

- 每个任务：服务端测试 sqlite 与 pg；前端纯函数测试；浏览器走查两宽度截图（本地默认连 Docker pg 的单独库）。
- 企划：用真实模型跑完「新建 → 诉求设计（含联网调研）→ 构成 → 线框 → 做成落地页 → 发布」与「做成表单」，按 mastra 的完整性规则检查产物；有问题修了再跑。
- 出图：有能出图的连接时真实出图一次；没有时验证说明文案。
- 全量：合并前 `npm test`、`npm run test:pg`、`npm run build`、走查脚本。

## 10. 施工方通读后补定的五件事（均为「我的判断」，按「不变复杂」取简单的一边）

1. **语气不同步**：设计规范的 `tone` 是规范自己的字段；企划与落地页的 AI 同时读所选规范的语气和本体里已有的背景记录（如品牌相关背景），两处不做同步，不新增本体模板。
2. **图片去重是字节去重**：字节按哈希只存一份（已有机制）；资产按「人」各自一份——同一用户再传同一张图复用他已有的那份，别人传同一张图得到自己的资产。自动入库的图（外链下载、Figma 导出、旧 `module_media` 迁移）也是普通图片资产，归引用它的资产的所有者、可见性跟随该资产，带 `origin` 标记；**AI 生成的图归发起人**（与上传同一规则，2026-11-20 Task 6 评审定）：出图时不登记为页面的引用（没用上的候选不挂在页面上），用上之后由保存草稿 / 保存设置按源登记，origin 仍标 `ai`；资产库「图片」视图里能按来源筛，通用「全部」列表默认不显示自动入库的图（只是筛选，不是另一套机制）。
3. **本体输入按「有什么用什么」**：新建企划的槽位列出本体里已有的对象与背景（商品、活动、转化目标、主推、代言人、季节、竞品等模板；有分群类型就列分群），没有就允许自由输入与挑资产。「真实指标」「冷热流量构成」只在本体里有数据时显示并注明出处；没有数据时不显示，AI 的判断标为「推断」。这次不新增本体类型。
4. **文件夹代码的权限**：需要对文件夹有编辑权且工作空间角色 ≥ 编辑者；保存会影响到别人已发布的页面时，先弹确认列出受影响页面；每次保存写审计；边缘站点自动重新部署每次最多 200 页，超出按「截断」报告并给「继续」。
5. **企划支持中英日三语**：英文用 `copywriting-general` 与 mastra 的英文长度规则（结论句 ≤8 词）；12 个行业的方法预设现有中日两版，搬运时补英文版（随技能参考文件一起）；完整性校验按语言计长度。

## 11. 大内容放对象存储（2026-11-19 用户追加）

用户：「落地页的 html content 这么大的内容……应该往对象存储比如 R2 或 S3 上放，而不是放在库中」→ 看过方案后「就按照这个方案，以后类似的场景也一样」。

- **统一对象存储层**（`server/blobs/*`）：按内容哈希寻址（工作空间 + sha），同内容只存一份；驱动两种——`fs`（开发默认，DATA_DIR 下）与 `s3`（S3 兼容协议，R2 / S3 / MinIO，环境变量配置端点、桶、密钥、区域）；读路径有进程内 LRU 缓存（内容不可变，按 sha 缓存安全）；写入幂等；回收沿用「持有人 / 引用」机制与 retention 周期。
- **搬出数据库的字段**：落地页草稿、落地页版本的源与成品、`module_revisions.snapshot`、表单草稿与版本定义、组件 html/css/js、HTML 资产正文、企划草稿与版本（Task 8 起直接用这一层）。表里改为 `…Sha`（+ 大小）列。
- **一起切换的**：现有 `storeAssetBytes`（图片、文件字节，以及自定义应用的打包产物与源码——它们已按哈希记录）改走这一层。
- **其余资产的大字段也搬**（用户确认「自定义应用、artifacts 之类的资产也类似」）：HTML 资产正文（`asset_pages.content`）、通用版本快照（`asset_versions.snapshot`，技能 / Agent / 应用 / 设计规范等）、技能正文（`asset_skills.config` 里的正文部分）、本体草稿与已发布定义（`asset_ontologies.draft/published`）与本体版本（`onto_versions.definition`）。本体定义已有哈希列，读时按哈希缓存；属于核心路径，与对话引擎数据一起放在最后一步并做稳定性对比。
- **对话引擎数据**（events / session_commits / messages）：只把超过阈值（如 64 KB）的单条载荷转存，库里留引用与摘要；按「稳定性第一」先在同一组稳定性用例上对比改前改后，成功率不降才合并。
- **迁移**：新迁移把现有大字段搬进对象存储并回填哈希列（sqlite 与 pg，幂等，可重复执行；搬完再删旧列）。
- 以后的新功能遇到同类内容一律走这一层（已记为长期规则）。

## 12. 全部资产的存储盘点（2026-11-19，按本地 3008 的真实数据 kumi_local 统计）

| 资产类型 | 数量 | 正文存在哪 | 大内容 | 单条最大 | 3B 处理 |
|---|---|---|---|---|---|
| 会话 conversation | 741 | sessions + session_commits / events / messages | 会话提交 `writes`、事件 `data`、消息正文 | 1.4 MB / 1.1 MB / 49 KB | ④ 超阈值（64 KB）转存 |
| Agent | 53 | asset_agents.config | 配置 JSON | 6 KB | 留库（小） |
| 本体 ontology | 35 | asset_ontologies.draft / published；onto_versions.definition / changes / labels | 定义 JSON | 96 KB / 61 KB | ④ 转存（按已有哈希缓存） |
| 数据表 table | 29 | asset_tables（schema）+ table_rows | 行数据 | 小 | 留库（结构化行，要查询） |
| 评测集 evalset | 27 | asset_evalsets + eval_results.data | 评测结果 | 89 KB | ③ 结果超阈值转存 |
| 集成 integration | 26 | asset_integrations.config | 配置 | 8 KB | 留库 |
| 工具 tool | 26 | asset_tools | 配置 | 小 | 留库 |
| 应用 app | 21 | asset_apps.data（清单）+ 打包 / 源码字节（已按哈希，在本地磁盘） | 字节 | — | ① 字节随 blob 层上对象存储 |
| 消息 message | 19 | asset_messages | 小 | 小 | 留库 |
| 技能 skill | 16 | asset_skills.config（含正文） | SKILL.md 正文 | 25 KB | ③ 正文转存 |
| 模型连接 provider | 15 | asset_providers | 配置 | 小 | 留库 |
| 文件 file（含图片、字体） | 13 | asset_files（哈希）+ 字节在本地磁盘 | 字节 | 本地 7.3 MB | ① 上对象存储 |
| HTML 资产 page（artifacts） | 13 | asset_pages.content | 整页 HTML | 25 KB | ③ 转存 |
| MCP | 10 | asset_mcps.config（含工具清单缓存） | 工具清单 | 144 KB | ③ 工具清单转存 |
| 自动化 automation | 6 | automations / automation_runs | 小 | 小 | 留库 |
| 界面配置 ui_config | 5 | asset_ui_configs | 小 | 小 | 留库 |
| 文件夹 folder | 3 | 无明细 | — | — | 留库 |
| 落地页 landing_page | 2 | landing_pages.draft、landing_page_versions.source / compiled、module_revisions | 整页 HTML 与成品 | 31 KB（成品更大） | ② 转存 |
| 组件 lp_component | 1 | lp_components.html / css / js | 代码 | 小 | ② 转存 |
| 表单 form | 1 | forms.draft、form_versions.def、module_revisions | 表单 JSON | 5 KB | ② 转存 |
| 企划 plan / 设计规范 design_spec | 新 | plans / plan_versions；asset_design_specs.data | 草稿（含线框 HTML）/ 规范 JSON | — | 企划直接用 blob；规范留库（小） |
| 评审 review、模板 template、记忆 memory | 少 | 各自明细 | 小 | 小 | 留库 |
| （通用）版本快照 | 164 | asset_versions.snapshot | 整份副本 | 144 KB | ③ 转存 |

**非资产但同类的大内容**：动作结果 `actions.result`（最大 515 KB）、运行追踪 `spans`（条数多、单条小，留库）。`actions.result` 按 ④ 超阈值转存。

**结论**：数据库里体量最大的是对话引擎数据（会话提交约 133 MB、事件约 131 MB，单条可过 1 MB）；资产正文里最大的是通用版本快照、本体定义、MCP 工具清单与页面类内容；文件与应用字节不在库里，但在本地磁盘，需要上对象存储才能多实例部署。小而要被查询的结构化数据（数据表行、本体对象、配置）留在库里。

## 13. 面向多节点部署（2026-11-19 用户追加）

用户：「一定要面向未来设计，不能图当下，以后我肯定是多节点部署」。Kumi 已有的多实例基础：pg + 每实例 `INSTANCE_ID`、条件更新 / 唯一约束保证只处理一次、运行租约与接续。**不面向未来的两处前提要去掉**：各实例共享 `DATA_DIR` 磁盘卷；限流与缓存只在进程内。

**原则（以后所有设计都按这个过一遍）**：① 字节与大内容走对象存储（§11），生产不需要共享磁盘卷；② 影响正确性的状态放数据库（条件更新、唯一约束、幂等键）；③ 限流用跨节点共享计数；④ 进程内缓存只做加速，写入时经跨节点失效通道通知，另有短 TTL 兜底；⑤ 延迟 / 后台写入可恢复；⑥ 测试起两个实例共享同一个 pg 与对象存储，验证跨节点场景。

**这次要改的（盘点结果）**：
| 位置 | 现在 | 改为 |
|---|---|---|
| 表单匿名提交限流（`server/forms/public.ts`）、落地页信标限流（`beacon.ts`）、Kumi MCP 服务端限流 | 进程内计数，N 个节点就放大 N 倍 | 共享限流（数据库计数窗口，或对象存储无关的共享计数表；两种数据库都支持） |
| 托管页缓存（`hosting.ts` 的 Map）、埋点白名单与时区缓存（`beacon.ts`）、广告匹配缓存（`landing-pages/ontology.ts`）、本体实时结果缓存（原有，写动作前后清） | 只清本机 | 跨节点失效通道：pg 用 LISTEN/NOTIFY 广播「某键失效」，sqlite 单机用进程内事件；各缓存保留短 TTL 兜底。下线 / 进回收站 / 改地址后所有节点立刻停止提供旧页面 |
| 落地页每日数据写本体（`landing-pages/ontology.ts` 的 pending 定时器） | 进程内去抖，节点重启丢失 | 立即幂等写，或进可恢复的任务队列（用已有的定时任务 / 运行认领机制） |
| 表单补写进度（`forms/ontology.ts` 的 sweeps） | 进程内记录，各节点各扫一遍 | 记进数据库（幂等不变），避免重复扫 |
| `DATA_DIR` 里的上传暂存、会话附件、资产字节、加密密钥文件、实例 id 文件 | 共享卷 | 上传与字节进对象存储；加密密钥与实例 id 在多节点时必须由环境变量提供（启动校验） |
| 图片转换 worker 池、内容哈希读缓存 | 每节点一份 | 保持（无共享状态、内容不可变），不用改 |

**验收**：双实例测试——在 A 上发布、在 B 上下线，A 立即不再提供；A 上传的图 B 能读；两节点合计的匿名提交受同一限额约束；节点重启后落地页每日数据不丢。`docs/DEPLOY.md` 写清多节点部署（不需要共享卷、对象存储与密钥配置）。

**服务拆分评估（2026-11-19，用户让我自己评估）**：现在不拆成独立服务（会引入服务间调用、接口版本、分布式事务与多套发布，违背「不把架构变复杂」；各负载之间不需要互相调用，靠同一个数据库 + 对象存储协作即可）。但要具备「同一个镜像按角色部署」的能力，放进 Task 3C：
- 环境变量 `KUMI_ROLES`（逗号分隔，默认 `all`）：`web`（界面与接口、实时推送）、`worker`（Agent 运行、定时任务、重计算任务）、`public`（表单填写页、落地页托管、信标、匿名提交接口）。节点只启动自己角色的路由、监听与后台循环。
- 重计算（落地页编译、图片转换、字体子集化、导入解析）改为写入任务表、由 worker 认领执行，沿用已有的认领 / 租约机制；默认 `all` 时同节点执行，行为与现在一致。
- 负载均衡按路径分流到不同节点组即可拆开扩容；公开流量以后可整体上边缘。
- 何时真正分开：某类负载开始影响其他负载时（公开流量被刷、Agent 运行拖慢接口）只改部署配置，不改代码。

## 14. Ptengine 原生接入：代理 Ptengine 后端（2026-11-19 用户追加）

用户：「写一个 proxy 来代理 Ptengine 所有接口，接口都在 backend 中，直接转发用；默认也走登录过程；在没有合适的登录机制之前用测试环境 `https://devxbackend.ptengine.cn`」。Ptengine 是自家产品，不走 MCP 也能原生接入。

**登录（走 Ptengine 自己的登录）**
- 连接页填 Ptengine 邮箱与密码 → 服务端调 GraphQL `newPtengineLogin`（密码发 md5(明文)，与 Ptengine 前端一致）→ 拿到 JWT、账号 id（aid）、`area`、`onlyPti`、`needSecondVerification`。**密码不落库**，只存加密后的 JWT 与 aid。
- `needSecondVerification=true`：同一个弹窗里要验证码，调 `googleSecondVerification(code)`，成功才算连上。`onlyPti=true`（老版账号）：直接说明这类账号用不了，不存。
- 续期：剩余有效期不到一半时用 `POST /renewAuthToken` 换新（7 天有效）；在调用前按需续，不另起定时器。续期用数据库条件更新（`tokenVer` 比对）保证多节点只有一个节点写入，其他节点读到新值。过期或 401 `PTX_UNAUTHORIZED` → 连接标成「需要重新登录」，界面与 Agent 都按已有的 `integration_not_connected` 引导。
- 归属：一个工作空间一份 Ptengine 登录（与其他系统集成相同的「集成凭据」存储与可见范围），不另起凭据表。

**代理（转发所有接口）**
- 路由：`/api/ptengine/graphql`（POST）与 `/api/ptengine/rest/*`（任意方法）。服务端补上 `Authorization: Bearer <JWT>`、`uid: <aid>`，以及调用方选的档案 `sid`；只转发白名单里的请求头（`content-type`、`accept`、`ptengine-page-path` 等），**丢掉调用方带来的 Authorization / Cookie / uid / x-internal-* / x-account-id**，防止借代理冒充。
- `sid` 必须在这个登录能看到的档案列表里（`profilesByPermission` 结果，缓存 10 分钟、经 §13 跨节点失效）——Ptengine 后端对 sid 越权只记日志不拦，Kumi 这一侧必须拦。
- 请求体上限 50MB，超时 120 秒（与 Ptengine 网关一致）；SSE / 流式响应原样透传、不缓冲；响应头只回传内容类型与缓存相关的几项。
- GraphQL 返回 200 但 `errors[].extensions.code` 是 `UNAUTHENTICATED` / `PTX_UNAUTHORIZED` 时按登录失效处理；`PTX_PROFILE_2FA_*` 原样交回并提示到 Ptengine 完成档案验证。
- 基础地址来自环境变量 `PTENGINE_BACKEND_URL`，默认 `https://devxbackend.ptengine.cn`；上线前换正式地址与正式的登录方式（记入上线清单）。
- 多节点：无进程内正确性状态（凭据在库、档案缓存只加速），限流用 §13 的共享计数。
- 只给登录用户的服务端与 Agent 用；不开放给公开页面。

**接进已有能力（不另起概念）**
- 在集成层把它做成一个系统集成（transport = `ptengine`，按已有 `IntegrationCallResult` 形状返回），本体的实时取数、取样、设置候选、发布检查照旧走 `callIntegration`；现在 `ontology/mcp-source.ts` 的 Ptengine 数据包读动作（列档案 / 查数）改成优先走代理，MCP 连接作为没登录时的回退保留。
- Ptengine 档案 = Kumi 资产（已确认）：登录后列出档案，用户勾选的档案进资产库；用的是已有资产类型与可见范围。
- Agent 工具：只读的 `ptengine_query`（按 operationName / 路径调代理），写类接口按已有的确认卡走。
- 安装代码（追踪片段）接口在后端里没找到对外的读法：先问 Ptengine 团队，接到之前落地页 / 表单的 Ptengine 埋点照现在的做法。

**测试**：登录 / 2FA / onlyPti 三种返回、续期并发只写一次、过期转「需要重新登录」、头部白名单（伪造 uid / Authorization 被丢）、sid 不在列表被拒、SSE 透传、50MB 上限；用测试环境真实账号跑一次列档案 + 查一次热图数据。

**已告知用户转给后端的风险**（不在 Kumi 修）：OAuth 授权接口信任 `uid` 头；sid 越权只记日志；RSA 私钥写在代码里。

## 5.4 按企画核心概念修订 §5（2026-11-20，用户指出「企划来自日本，不完全是 plan」）

依据 `docs/superpowers/specs/2026-11-20-kikaku-concept.md`（Ptengine 前端 / mastra / 行业流程调研）。**企画 = 视觉设计开工前要逐项确认的那部分：訴求設計 → 構成 → ワイヤーフレーム；AI 出候选、人採用后才成为定稿；交接后继续作为「这页为什么这样做」的背景。** 与 §5 冲突处以本节为准：

1. **提案→采用是核心**：AI（会话里的 `module_edit` 与一次性能力）对企划产出的是**候选**，不直接改定稿。每幕最多一份待采用候选（带 baseRev 与候选 hash），界面对照（诉求设计：卡片级对照；构成：差异审阅；线框：逐块对照）后由人采用（全部 / 逐项）或丢弃；采用 = 一笔 `module_revisions` 修订，可撤回。Agent / MCP 走 `module_adopt`（带候选 hash）。审阅期间定稿被改，候选作废并提示重新生成。人工直接编辑照常直接写。
2. **过时判定**：构成 digest = {所引用本体对象 / 背景记录 / 资产的内容, 诉求设计定稿要素（核心文案、采用 / 避免、轴）, 简报渲染文本}；线框 digest = {所引用内容, 构成（不含 storyline）, 简报渲染文本}。只追加未采用候选不触发。
3. **交接照 Ptengine**：「做成页面」建页时把开场指令填进页面 AI 输入框一次（不自动发送）；企划之后变了，从企划再「做成页面」= 往同一页写一笔新修订（没变化不写），可在页面修订里撤回。删掉 §5.3 的「差异带到页面」。
   **用户 11-21 确认的调整**：新建页（做成页面）后自动跑首轮正式设计——在那页的落地页搭建会话里把开场指令作为首条消息直接发出（编辑器 AI 锁定、进度可见、可停止，与一句话建页 / Figma 还原一致；换规范配色、按图位描述补配图、润色版式，文案与区块不动；没有模型 / 积分不足时页面照建、指令留在输入框并给「去配模型」）；MCP 触发只建页并返回地址。「更新已做的那页」：页面没被改过 → 整页换成新线框，写一笔可撤回的修订；页面已被改过（首轮正式设计、手改、AI）→ 不覆盖，只把「企划改了哪些块：旧 → 新」预填进 AI 输入框、不自动发送。
4. **「两个版本」与「做成表单」是 Kumi 新增**，不在本轮企划范围（不过度设计）；记进上线清单的后续项。
5. **没有「存为版本」按钮**：AI 采用与手改都是自动修订（module_revisions，记触发来源与用户原话），「回到某版」= 再写一笔修订。
6. **交接后回流（必须做）**：落地页详情 / 发布页「企划案信息」卡；落地页的 AI 会话与数据分析自动带入来源企划的前提信息（plan basics）。
7. **前提信息卡「存回本体」**：竞品、画像、渠道、目标、数据洞察可一键记成本体对象 / 背景记录（复用已有记录能力），成为别的企划与 Agent 的上下文。
8. **技能补齐**：`lp-type-{site,long-form,article,survey,catalog}` 按 lpType 只挂一个；`jp-page-taste`（日文）与 `web-de-slop`（其他语言）二选一；线框阶段的埋点与交互组件技能；方法（ノウハウ）可团队自建（背景记录），构成幕选择器切换时询问是否按新方法重生成。
9. **离开条件**：诉求设计 ≥1 画像；构成 ≥3 块；线框 ≥3 块且生成完成。列表进度列（诉求设计中 / 构成中 / 线框中 / 完成——交接过即完成，不锁定）。
10. **语言**：产物语言一次请求内固定；商品名、品牌名保留原文。每轮以当前已存定稿为基线（module_read），不靠会话记忆。
11. **命名**：界面中「企划 / 企划案」（不用策划）、三幕「诉求设计 / 构成 / 线框」；日「企画 / 企画案」「訴求設計 / 構成 / ワイヤーフレーム」；英「Plans / Plan」「Messaging / Outline / Wireframe」；子项照概念文档 §4.1。代码保留 `plan`，企划字段一律写全（planAssetId、fromPlanId、planRev）避开计费的 plan；三幕 key 统一 `messaging | outline | wireframe`。
12. 「生产可用」验收以概念文档 §5 的 24 条为准。

## 15. Ptengine 原生接入的用户裁定（2026-11-21，回答三份调研的关键问题）

依据：`2026-11-21-ptengine-experience.md`、`2026-11-21-ptengine-heatmap-experience-insight.md`、`2026-11-21-custom-app-vs-ptengine.md`。

1. **不走灰度名单，直接导入 Ptengine 档案完成初始化**：用户在 Kumi 里新建档案选「导入 Ptengine 档案」、登录 Ptengine 后，Kumi 导入其可见的 Ptengine 档案（成为资产），据此完成工作空间初始化（本体 Ptengine 数据源、追踪代码、域名等），不依赖 Ptengine 侧把 Kumi 加进灰度名单。
2. **新增域名管理（与 Ptengine 一致）**：域名是一种资产；用户把自己的域名 CNAME 到 Kumi，落地页发布到用户自己的域名上（也解决托管页 `/s/` 装不上 Ptengine 追踪代码的问题——落地页走客户域名，按档案登记域名即可采集）。实现前先调研 Ptengine 的域名管理（界面、校验、证书、与档案域名登记的关系）。
3. **Experience 直接接 5.0**（不等新一代 iam V2）。
4. **凭据：现在走 Ptengine 用户登录，服务间调用是后面的事**（用户 11-21 更正）。Kumi 里「档案」是一种资产：新建档案时目前只支持「导入 Ptengine 档案」（Kumi 自己新建档案暂不支持）。导入时用户在 Kumi 里登录 Ptengine（Kumi 提供 Ptengine 登录接口，即 §14 的账号登录：md5、2FA、续期），之后用**该用户自己的 token** 调 Ptengine 接口——这样才知道是谁、能按人迁移与授权。服务间调用（用户提供的调用 key）留到以后，不作为本期主路径。§14 的 sid 归属校验、头部白名单等防护照旧。
5. **Ptengine 应用后端不能调用 Kumi**：自定义应用迁移方案 (c) 中「应用后端带 App Token 调 Kumi 能力」这一步不成立，需改为只经前端宿主桥（Kumi 作为 PtApp 宿主时提供 `kumi.*`）或其它方式，迁移方案待按此修订后再定。

### 15.1 档案与其他资产的关系（用户 11-21 确认：一个工作空间可导入多个档案，例：同一运营同时运营英国站与日本站）
- 三层边界：**工作空间** = 团队（成员、权限、计费，所有资产都归它）；**档案**（资产）= 一个被 Ptengine 采集的站点 / 品牌，是数据与投放的边界（采集域名、热图、分群、实验）；**目录** = 整理方式，无业务含义。档案不是容器，而是被其他资产「绑定」。
- 绑定关系：
  - 域名：属于且只属于一个档案（登记 = 进该档案采集范围）。
  - 落地页：不直接选档案；发布到哪个域名就落到该域名所属的档案。
  - 实验（Experience 5.0）：必属于一个档案；落地页上的实验跟随页面所在档案。
  - 热图 / 区块数据：不是独立资产，是「落地页 × 档案」的数据视图。
  - 用户分群：属于档案，进本体成为人群对象。
  - 本体：档案是数据源（Ptengine 数据包按档案取数），档案本身也是本体里的「站点」对象，挂 PV / 转化等指标。
  - 企划：不属于档案，只引用其数据（人群、渠道）作依据。
  - 表单：嵌在落地页里的跟随页面；单独分享的与档案无关。
- 交互：只有一个档案时默认、无处需选；多个档案时只在「绑定域名」与「没绑域名就新建实验」处选择，其余由域名推出。可见性 = Kumi 资产可见范围 ∩ 登录的 Ptengine 账号可访问的档案。

### 15.2 权限：全部在 Kumi 里控制（用户 11-21 裁定）
- Ptengine 登录只用于**档案创建阶段的初始化**（导入 Ptengine 档案）。之后 Ptengine 只当 API 后端调用，不再按各成员的 Ptengine 账号判断权限。
- 导入时登录得到的凭证保存为**该档案资产的连接凭证**（加密存库，与系统集成凭据同一存储与可见范围机制）；之后所有经代理的调用（读数据、登记域名并更新 Ptengine 采集配置、实验等）都用这份档案凭证。谁能看、能改，完全由 Kumi 的资产可见范围与工作空间角色决定；写操作照旧走确认卡与审计（记 Kumi 用户 + 档案）。
- 续期由服务端定时做（剩余有效期过半就续，不依赖任何成员是否活跃），多节点只一个节点写（条件更新）；凭证失效（续期失败、导入人在 Ptengine 侧被撤权）时，档案标「需要重新连接」，通知档案的管理者重新登录 Ptengine 一次即可恢复，不影响 Kumi 内的权限设置。
- 域名：在 Kumi 添加域名 = 调 Ptengine API 把域名登记进该档案的采集范围（更新 Ptengine 采集配置）+ Kumi 侧 CNAME 校验与证书；删除域名同理反向。
- 仍保留的防护：sid 必须属于档案凭证可见的档案列表；丢弃调用方带来的身份头；同一工作空间同一 Ptengine 档案只导入一次（按 sid 去重）；档案被其它资产绑定时不能直接进回收站（列出依赖）。
- 服务间调用 key（以后）到位后，替换档案凭证即可，权限模型不变。
