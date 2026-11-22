# Kumi 自带模块（官方模块）：表单、落地页

设计：[superpowers/specs/2026-11-18-official-modules-design.md](superpowers/specs/2026-11-18-official-modules-design.md)（§14–§16 是施工中补定的事）。
接口逐条见 [API.md](API.md)「表单」「落地页」「Kumi 自带模块」，表见 [DATABASE.md](DATABASE.md)「官方模块的表」。

## 1. 是什么

官方模块是 Kumi 自带、随 Kumi 版本更新的一类能力，和工作空间自己做的**自定义应用**并列（区别见 [APPS.md](APPS.md)「官方模块与自定义应用」）。
现在有三个：落地页、表单、企划。

| 模块 | 资产类型 | 列表 / 新建 / 编辑 | 搭建类型与技能 |
|---|---|---|---|
| 落地页 | `landing_page`（默认私有） | `#/landing-pages`、`#/landing-pages/new`、`#/landing-pages/:id[/preview\|publish\|data]` | `landing_page`；`lp-generation`（照 Figma 还原时另有 `lp-figma`） |
| 表单 | `form`（默认分享到工作空间、可编辑） | `#/forms`、`#/forms/new`、`#/forms/:id[/logic\|theme\|languages\|preview\|publish/:section\|analytics/:tab]` | `form`；`form-designer` |
| 企划 | `plan`（默认私有） | `#/plans`、`#/plans/new`、`#/plans/:id[/:step]` | `plan`；`plan-messaging` / `plan-outline` / `plan-wireframe`（按页面类型另挂 `lp-type-*`，线框阶段挂品味技能），见 §5 |

另有一种随落地页而来的资产 `lp_component`（组件，见 §4）。

注册表 `shared/modules/registry.ts`（`OFFICIAL_MODULES`）是唯一出处：前端入口、服务端开关、AI 编辑层工具（module 参数、步骤名、编辑器地址 `url(id)`）、搭建种类与搭建开关（`editorFlag`）、搭建工具表 `BUILD_TOOL_KINDS`、内置技能组都从它派生。企划的服务端与界面见 §5（列表、新建、诉求设计、构成看板、线框画布、模拟用户、导出、做成页面与回流）。另外两种与模块配套、但不是模块的资产：设计规范 `design_spec` 与图片 / 字体（`file` 资产），都在 §4 里各有一条。

- **入口**：工作空间菜单「Kumi 自带」一组（带数量）、全部应用「探索」页签最上面的「Kumi 自带」、输入框「+ → 创建 → 新建落地页 / 新建表单 / 新建企划」、⌘K（三个列表页与对应资产）、对话里直接说（意图路由进对应搭建）。
- **开关**：「工作空间设置 → Kumi 助手」里每个模块一个开关（所有者可改，`PUT /api/modules/:id`，审计 `settings.modules`）。关掉后入口全部不出现、Agent 拿不到该模块的工具、进不了它的搭建（403 `module_disabled`）；已有资产保留，资产库里仍可见。默认都开。
- **权限**：建、改、发布 = 编辑者以上；查看者只读（编辑器能浏览，改页面的控件锁住）；资产本身沿用资产 ACL。

## 2. AI 编辑层契约

编辑器右侧的 AI 面板就是一个绑定到这份资产的 **Kumi 会话**（同一套消息、卡片、模型配置、记忆与计量），不是另一套聊天。
打开编辑器不建会话；第一次在面板里发送时 `POST /sessions` 带 `build { kind, target: { id } }` 新建，之后接着用（`GET /api/modules/:id/session`）。

Agent 只能经过「读 → 出改动 → 校验 → 应用 → 可撤回」改东西（`server/modules/tools.ts`，适配器接口 `server/modules/adapter.ts`）：

| 工具 | 作用 |
|---|---|
| `module_create { module, name, initial? }` | 建资产，会话的 `build.target` 指向它；返回 `id`、`rev`、编辑器地址 `open` |
| `module_read { id, part? }` | 当前 `rev` 与可编辑内容。表单：整份可编辑表单（不含收集规则、事件、密钥）；落地页：区块 › 容器 › 叶子的结构摘要，可按 id 取局部 HTML，`part: "settings"` 取 SEO 与分享设置和预检缺项，`part: "code"` 取继承来的与本页的代码标签 |
| `module_edit { id, baseRev, label, change }` | 一笔事务。表单的 `change` 是改好的整份表单（`repairForm` 补缺省、保住老题 key 与选项 value、清掉坏逻辑）；落地页的 `change` 是 v4 `ops[]`（服务端 lp-editor-core + jsdom 先在克隆文档上补 `data-pt-id`、过护栏与校验，任一条失败整笔不生效），或 `{ settings: {…} }` 改 SEO 与分享（同样修订号 +1、可撤回，快照只记改之前的设置）。`baseRev` 过期拒收（`stale_rev`）。`change`（以及落地页的 `ops`、企划的 `objects`）被写成 JSON 字符串时先解析；形状不对时错误里带 `expected`（期望形状）与 `example`（一条示例），落地页还带 `params.problem`（第几步缺哪个字段） |
| `module_undo { id }` | 撤回本会话最近一笔 AI 修订；之后有人手改过就拒绝 |
| `module_publish { id, action, domainId?, path? }` | 发布 / 暂停 / 恢复：一律出确认卡（标题带目标地址、改了什么、阻止项），有阻止项时直接拒绝；落地页的 publish 带 `domainId` / `path` 发到客户域名（卡上写旧地址怎么处理、装哪个档案的追踪代码），`domainId: null` 发回 Kumi 默认地址（卡上写旧的客户地址下线、追踪代码不再自动装） |
| `module_stats { id, period? }` | 程序算好的数（表单：份数、完成率、漏斗、逐题分布；落地页：打开 / 点击 / 提交按天），Agent 只转述 |
| `figma_read`、`lp_component_save` | 只在落地页搭建里：读 Figma 设计稿（导出的图存成图片资产，来源「来自 Figma」）；把一段 html / css / js 存成组件资产 |
| `web_search { query, lang? }`、`web_fetch { url }` | 只在企划搭建里（联网调研，`server/engine/web-tools.ts`）：搜索返回最多 8 条 `{ title, url, snippet }`；读网页返回标题、描述、可见正文（≤10000 字）与绝对链接（≤100）。只读、平时免确认、按外部内容处理；本轮读过外部内容后，`web_fetch` 只放行出现在用户这次消息、搜索结果或读过的页面链接里的完全相同的网址，别的网址出确认卡（Solo 也不放行）；网页在 worker 线程里解析，嵌套过深 / 解析超时给明确说明；按工作空间跨节点限流（搜索 30 次 / 分钟、读网页 60 次 / 分钟）；失败如实返回原因（没搜到、内网、非网页、HTTP 错误），不编造 |
| `module_adopt { id, act, hash, items? }` | 只在企划搭建里：按候选 hash 采用一幕的待采用候选（全部或逐项，见 §5） |

和打开着的编辑器同步：服务端草稿是唯一真相，`draftRev` 是乐观锁。编辑器手改防抖自动保存（`PUT …/draft { baseRev }`，冲突 409 后重载）；
每应用一笔服务端发运行事件 `module_edited { assetId, module, rev, baseRev, label, ops? | form? | settingsOnly? }`，编辑器落地页用同一组 op 应用（只改了 SEO 设置时只接修订号）、表单直接换草稿，
rev 跳号或应用被拒就整份重载。修订记在 `module_revisions`（每个资产最近 50 条）。AI 一轮进行中编辑器处于 AI 锁定，只能看、能停止；⌘Z 撤编辑器自己的历史（含 AI 应用的那一步）。

新增一个模块：在注册表加一项（`editorFlag`、`url`、`toolLabel` 等）、实现 `ModuleAdapter` 并 `registerModuleAdapter`；另加资产类型（`server/assets/codecs.ts` 等）、`AgentConfig` 上的开关字段、搭建做法（`server/engine/build-modes.ts` MODULE_MODES）与内置技能组（照 `plan` 的提交）。

## 3. 表单

搬自 survey-form（同步到 1.21.2，Ptengine 宿主相关的三项除外，见设计 §15）：15 种题型、多步骤、显示条件与跳转、答案引用与选项继承、多结束页、外观主题、
7 种语言（含阿拉伯语 RTL）与 AI 翻译、预览链接、版本 / 回滚 / 暂停、公开链接 + 二维码、网页内嵌、弹窗、手动触发、提交接口 + 密钥 + 测试提交、
答卷转发、自定义事件、收集规则、分析（概览、漏斗、逐题、筛选、单份答卷、导出 CSV / XLSX / JSON）、AI 报告、导入 JSON、推送到 Shopify（用工作空间已有的 Shopify 集成）。

- 填写端 runtime 源码在 `server/forms/runtime/src/`，`npm run build:form-runtime` 打成 `server/forms/runtime.generated.ts`（`npm run build` 会先做这一步）。
- **答卷进本体**（「答卷去哪」两个开关，默认开）：表单发布时确保原生类型「表单答卷」(`form_response`)、「线索」(`lead`，有邮箱 / 电话题时)。
  发布人能发布公共本体就直接发布，否则进本体草稿。「线索」含联系方式，要**工作空间所有者在本体页「待处理」里点「同意保存」**后才能发布；
  非所有者看到的是「请所有者同意」与「撤回」。类型发布前只存答卷，之后下一次提交或打开分析页时补写（最多 500 份，幂等）。
- 自定义事件只在表单内嵌或弹窗放到用户自己网站上时派发（CustomEvent、`dataLayer`、页面上有 `ptengine.track` 时也调）；内置的 `kumi_form_submit` / `kumi_form_step_complete` 三路同名（Kumi 落地页在客户域名上的表单提交也是它）；Kumi 托管的链接页不派发。

## 4. 落地页与组件

编辑器是 `@ptengine/lp-editor` 1.0.1（v4 格式，源与成品分开）+ Kumi 宿主：双帧画布、图层、插入、浮动工具条、富文本、样式 / 动画 / 动作 / 设置面板、预览帧、页面检查、版本。
新建几条路进同一个编辑器：一句话（Agent 先出结构确认，再逐块生成）、照 Figma 还原、导入已有网页、空白页。

- **成品一律服务端编译**（lp-editor-core + jsdom 的 `exportDocument`，启动后第一次用到时跑包内 golden 自检，不一致 503 `lp_core_mismatch`）；版本只在「存为版本」与发布时生成，留最近 50 个，发布过的不淘汰。
- **图片**：图片是 `file` 资产（`server/images/`，规则 `shared/images.ts`）。上传、粘贴、Figma 导出、贴外链图片地址都存成图片资产并登记为这份页面的引用（`module_media`：拥有资产 → 图片资产），编辑器里用与页面无关的地址 `/api/files/<图片资产>/<sha>.<ext>`（读权限 = 能看图片资产或任一引用它的资产），发布时缺 alt 的 `<img>` 用图片资产的替代文字补上、地址改写成 `img/<sha>.<ext>` 随页面发出。资产按人各一份：同一用户同一张图复用；用户传的归本人，自动入库的（外链下载、Figma、AI 生成、迁移）归页面所有者、来源记在 `origin`。服务端来源转 WebP（纯 wasm 的 `@jsquash/*`，长边 ≤ 4096；gif / webp / avif 原样）。新图片后台由 AI 看图写替代文字（`completeOnce` 带图片；模型不收图片时不写）。主应用 CSP 不放宽（画布是 srcdoc 帧，继承主应用的 img-src）。
- **选图与资产库「图片」视图**（`src/features/images`）：编辑器换图 / 插图、表单图片题与开始 / 结束页都用统一选图器 `ImagePicker`（第一屏「上传图片」「贴图片地址」，与原来的换图对话框同样的步数；下面是资产库里已有的图；「生成」按描述出图，见下一条「出图」）。上传先在浏览器压缩（`uploadPipeline.ts`：源 ≤ 100MB；GIF 原样、边 ≤ 8000；SVG / ICO 不收；JPEG / PNG / WebP / AVIF → WebP q0.95、长边 ≤ 4096、保留透明；Worker + OffscreenCanvas，失败回退 DOM canvas；压缩 2 张 / 上传 4 张并发，可取消、可重试）。表单字段保留直接贴 https 地址的用法，旁边多一个「选图」按钮。资产库 #/assets/images：网格、搜索、来源筛选、按引用分组、详情（替代文字、标签、可见范围、被谁用着、整体替换、复制地址）、回收站；草稿里还用着的图不能进回收站（列出引用可跳转），资产库「所有类型」默认不列自动入库的图。
- **出图**（设计 2026-11-19 §1「生图」、§6；`server/engine/images-gen.ts`、`server/images/generate.ts`、`shared/images-gen.ts`、`src/features/images/generate/`、`src/features/landing-pages/editor/quick-image/`）：模型连接上的能力位「图像生成」+ 出图模型 ID（只有 OpenAI 兼容 / OpenRouter，含内置列表里的这两家；不新增 provider 类型），调用人看得到（别人私有的不算）、开了出图、有密钥、不是沿用来的连接里默认模型优先；工作空间没有自带出图连接时，平台配了 `KUMI_MODEL_KEY_OPENROUTER`、`KUMI_IMAGE_MODEL` 与 `KUMI_IMAGE_PRICE_MICROS` 就用平台托管（Key 经 `kumi-catalog.ts hostedImageKey()` 现取；积分闸 `canStart(managed)`；成本取 max(服务返回的 `usage.cost`, 张数 × 单价) 换算积分扣减，带 `meterKey` 重放去重；托管时计量写不进去这一轮就失败、不交图）。读参考图与 `/api/files` 同一条读权限（经引用资产可读也算）；出图总时限比定时任务超时短 30 秒，超时写进任务、不重试。`generateImages()` 与 `completeOnce` 并列：主路径 `POST {baseUrl}/images`（`n`、`aspect_ratio`、`output_format: jpeg`、参考图 `input_references`），OpenAI 兼容服务没有这条路径时退到 `/images/generations`（`size`，不收参考图——有参考图时报错，不悄悄变成纯文生图）；商品图保真段照 mastra `product-images.ts` 追加（输入图顺序 = 商品图…、风格参考），人像只做构图与氛围、图里不放字，有设计规范时附品牌色；线框配图 `style: "wireframe"`（画风与墨线规则照 mastra `wireframe-illustration.ts`，`quality: low`，企划线框用）。积分闸 `canStartWithProvider` + 计量 `meterModelUsage`（来源 `image_gen`，成本取服务返回的 `usage.cost`）按调用人。出图是后台任务（定时任务种类 `image_gen`，键 = 任务 id）：`POST /images/generate` 立即 202，worker 认领，每存好一张写进任务（前端 1.5 秒轮询逐张拿到），节点挂了换节点重跑时只为还没出的格出图（不重复入库），结果留一小时。每张经 `storeImage` 存成图片资产（origin `ai`，资产库「AI 生成」；归发起人、出图时不登记引用——用上后由保存草稿 / 设置按源登记；`ownerAssetId` 只用于编辑权校验与计量来源）；分享图（`aspect: og`）按 16:9 出、在图片 worker 里居中裁成 1200×630。入口：编辑器选中图片 → 工具条「AI 生图」（快捷出图卡片：描述默认取 `data-pt-image-prompt` / 替代文字，参考当前图 / 另选参考 / 最多 3 张商品图，1–3 张，比例按图位实测取最近，切换候选只在画布上瞬态预览，单格重试，「用这张」一笔改动可撤回，AI 改页面时锁定）；选图器「生成」页签；SEO 页签分享图「AI 生成分享图」（按标题 / 描述预填，不截首屏）。没有能出图的连接时入口照常显示，点开是说明 + 「去设置模型连接」。换上资产库的图时（同源地址，包的 `replaceImage` 只收 https）一并去掉占位标记 `data-pt-placeholder` / `data-pt-image-prompt`（与包的占位处理一致，不然发布检查仍当它是占位）。
- **表单里的图片**：表单草稿里的资产库图片（`/api/files/…`）在保存 / AI 改动 / 撤回 / 翻译 / 回滚时按草稿重算引用（`syncFormImages`，keep = 各版本与修订快照里的图）。匿名访客读不了 `/api/files`：填写页 `/f/<公开码>` 与预览页 `/f/p/<预览码>` 下发定义前把这些地址改写成同源的 `/f/<公开码>/img/<sha>.<ext>` / `/f/p/<预览码>/img/<sha>.<ext>`（`server/forms/public.ts` `imagesForVisitors` / `handleFormImage`：只出这份定义里写着、且登记在这份表单名下的图；图片资产后来进回收站或被彻底删除不影响已发布的填写页），填写页 CSP 的 img-src 加 `'self'`，runtime 认这种同源地址。编辑器中间的预览把资产库图片取成 data: 地址再推给预览帧。
- **组件是资产**（设计 §16）：资产类型 `lp_component`，内容是 v4 库组件目录项（html / css / js / 设置项）。编辑器左栏「组件 → 把选中的保存到组件库」或 Agent 的 `lp_component_save` 存；
  别的页面从「组件 → 组件库」插入（源里只有壳，渲染时交付目录项）。引用记在 `landing_page_components`，组件详情显示「被哪些落地页使用」；
  编译成品时组件按当时内容展开（之后改组件不影响已发布页面，重新发布才更新）；引用了看不到或已删除的组件 `COMPONENT_MISSING` 阻止发布。
  内置组件「Kumi 表单」：设置项是一份表单，发布时换成 `/f/embed.js` 挂载的内嵌表单（表单没发布 `FORM_NOT_PUBLISHED` 阻止发布）。
- **数据**：成品里注入数据信标（只在发布产物里），打开、带埋点名的点击、Kumi 表单提交 → `POST /api/public/landing-pages/:id/events`，按工作空间时区按天聚合进 `landing_page_stats`，节流写进本体「落地页每日数据」。页面上有 Ptengine 追踪代码（`window.ptengine`）时，埋点点击同时 `ptengine.track(<埋点名>, { 写死的属性, label, id })`（与 Ptengine 落地页运行时同一口径）；表单提交由表单的 `kumi_form_submit` 发，不重复。
- **区块**：成品里每个顶层区块多一个 `data-pt-block="<块 id>"`（= `data-pt-id`，改版稳定；源与画布不带）。顶层区块从 `<body>` 往下穿过只有一个子元素的普通包裹层找（没有背景、上边框、flex / grid——与导入网页找区块同一条规则，`server/landing-pages/wrapper.ts`）。存版本时区块清单（区块名、选择器、对应企划段落；块名页内唯一）进对象存储（版本行 `blocksSha`）。发到绑了档案的客户域名后，后台任务 `lp_block_config` 按线上那一版写 Ptengine 区块配置：worker 上用 Chromium 量 PC 1440 / 手机 375 的坐标，写 page-analysis 配置（`server/landing-pages/blocks.ts`；开关 `PTENGINE_BLOCK_CONFIG_WRITE` 默认关，只算区块清单存快照）。
- **Ptengine 分析状态与区块数据**（`server/landing-pages/block-metrics.ts`）：发布页、编辑器数据层、Agent 共用一份状态推导（`GET /api/landing-pages/:id/analysis`：Kumi 地址 / 域名没绑档案 / 等待登记 / 未开通新版分析 / 区块配置各状态 / 采集中 / 就绪 / 需要重新连接，每个带下一步动作）；区块数据（`GET …/block-metrics`）由服务端用档案连接凭证调 Ptengine `page_block_metrics`，按块名对回 `data-pt-block`，默认这一版上线以来，带全页平均、上一版对比（上一版的区块数据在改版写入新配置前冻结）、样本不足、新加区块、草稿已改未发布；区块配置不是写成状态或对不上时退到页面级。同参数缓存 5 分钟、跨节点失效。
- **发布页「Ptengine 分析」**（`src/features/landing-pages/publish/{PtengineSection.tsx,ptengineModel.ts}`、`src/features/landing-pages/usePageGoal.ts`；设计 2026-11-22-ptengine-native §3.1，计划 Task 14）：右栏原「网站数据」换成这一区，结构不变。按 `GET …/analysis` 的状态写一句话与按钮（`analysisCopy`，编辑器数据层未就绪时用同一份）：按钮只给 `allowed` 的动作，不能做时写该找谁（`contact`）；「发布」打开发布框，「发布到我的域名」让地址行滚到视口中间并展开域名下拉（焦点落进选项），「选择档案」打开域名的更改档案对话框，「重新连接」打开 Ptengine 登录，「重新检查」走只读接口（新版分析一分钟一次，429 照实说），区块配置冲突给「接管」（二次确认、说明整份覆盖，`POST …/block-config/takeover {confirm:true}`）与「保留」（`POST …/block-config/keep {keep}`，记在服务端 `keptBy` / `keptAt`，全团队、各设备一致；保留期间发布不测量、不写入；之后显示「已保留你在 Ptengine 的区块配置（谁选的）」并可改为接管，toast 可撤回），没写进去 / 写失败给原因与重试（`POST …/block-config/retry`）。能取到数（level 不是 none，采集中刚上线时除外）时显示这一版上线以来的访客、平均停留、转化率（页面整体，`GET …/block-metrics` 的 `page`）；转化率按页面设置 `settings.analysisGoal`（`usePageGoal`：目标列表经只读代理调 catalog；界面叫「Ptengine 转化目标」——Ptengine 自己的叫法是 转化目标 / Conversion goals / コンバージョン目標，GA4 叫 key event，带上 Ptengine 前缀与本体那句「转化目标」区分；没设时默认名为 `kumi_form_submit` 的目标，显示「Kumi 表单提交」，档案里没有时写明并给「去 Ptengine 建」；有页面 edit 才能换、存进页面设置、大家看到同一个，编辑器数据层用同一个 hook），样本不足、取数失败（只这一区报错、重试带 fresh）各有说法；PV 用量按 CP-6 只写「计入档案的月 PV 配额」。热图：开关 `PTENGINE_HEATMAP_LINK` 开着时「打开热图」（PC / 手机；要页面 edit）调 `POST …/heatmap-link`，先同步开空白标签页再跳到带令牌的客户页面（区块热图 `pt_slpo=2`；不被拦截，失败关掉并说原因）——这是长期有效的分享链接，菜单里写明「拿到这个链接的人都能看这页的热图，链接目前无法作废」，底部有「在 Ptengine 打开档案」；关着时就绪给「在 Ptengine 打开」档案首页。冲突时多一行「先看看 Ptengine 里现有的区块」（能开热图时用区块热图看，否则在 Ptengine 打开档案）。「发布到我的域名」：请求处理一次就清零（`usePickRequest`，切分区回来不再自动弹下拉），选好域名后焦点给「发到新地址」并写「还差一步」。正在写区块配置时每 5 秒、采集中到预计时间、等登记 / 未开通每分钟、切回标签页时自动刷新状态。
- **编辑器区块数据层**（`src/features/landing-pages/editor/block-data/*`）：顶栏「区块数据」开关（与 PC / 手机同一行，默认关，快捷键 D；地址 `#/landing-pages/<id>/edit/data`，发布页「在编辑器里看区块数据」链过来就开着）。打开后是专注布局：AI 面板不停靠（收成顶栏「AI」开关，照常能开）、左栏收起；有区块数字时焦点那一帧放大到画布宽度并移到左边，另一帧整个落在视野外（1440 下 PC 约 50%、手机 100%），画布变宽变窄（检视面板停靠）时按新宽度重排，关掉后回到打开前的缩放与位置、左栏与 AI 面板回来。画布上方一条：时间范围（这一版上线以来 / 最近 7 天 / 30 天 / 自定义 / 看上一版）、转化目标（页面设置 `settings.analysisGoal`，与发布页同一个 `usePageGoal`）、数据来源（设备 · 版本，档案与日期在提示里）、曝光率色阶图例（窄时只留色阶）、刷新、关闭；状态提示也在这条里。画布右边一栏是与块对齐的表：列头固定（曝光 / 停留 / 流失 / 转化，悬停看定义），每块一行、顶对齐画布上那一块并跟着相机移动，同列同项；行首色条只表示曝光率的相对高低，数字始终写着；最显著的 1–2 块标红带箭头（流失明显偏高 / 停留明显偏短；首屏块的流失含只看首屏就走，预期取全页平均与跳出率中较高的）。草稿与线上那一版按 `data-pt-id` 逐块比（`GET …/versions/:v/source`），改过的块虚线边、草稿新加的块写「还没发布」；未就绪用发布页同一句话与按钮（`analysisCopy`）；取数失败给重试；只有整页数据时说明原因并给整页数字。选中区块（或区块里的元素）时检视面板顶上「这块的数据」：四项（悬停看定义）、与全页平均比、与上一版比。行可 Tab 聚焦（在画布之前；块不在视野时相机带过去并描边，回车选中），读屏读「区块 3（…） · 曝光率 62%，平均停留 8 秒，流失率 21%」；Esc 关闭。地址可以带定位：`#/landing-pages/<id>/edit/data?block=<data-pt-block>&device=pc|phone&from=YYYY-MM-DD&to=YYYY-MM-DD`（企划构成里点某一段的数字过来，Task 17）——切到那种设备的帧、按同一段日期取数，区块数字出来后滚到那一块并选中，之后把定位参数从地址里去掉。
- **AI 读区块数据给可撤回改动**（计划 Task 16，设计 §3.4；`server/landing-pages/block-tools.ts`、`server/engine/builtin-skills/landing-page-analysis/`、`src/features/landing-pages/editor/block-data/{BlockSuggestionsCard,SuggestionPreviewBar,previewCanvas,suggestionHost,suggestionText}.ts*`）：数据层开着时 AI 输入框上方出能力芯片「根据区块数据给建议」（有红标块时多一句「为什么第 N 块流失多 / 停留短」；还没有区块数据时换成「先按页面内容给建议」，AI 同时指向数据层空状态框里已有的按钮，例如「发布到我的域名」）；检视面板「这块的数据」小卡底部、数据条红标那一行（其余行悬停时）有「AI 改进建议」。芯片与入口都用技能 landing-page-analysis 发（斜杠命令同一条路，只带块与数据层的设备、范围，数字由 AI 用工具取）。两个 Agent 工具跟着这个技能按需激活（`DeferredGroup` family `skill`：用芯片 / 斜杠命令选了它首轮就有，模型自己 `load_skill` 时下一步就有；平时不进首轮）：`ptengine_page_blocks`（只读，复用 `blockMetrics`，权限同数据层；转化目标与界面同一套 `defaultGoal`——页面设置里存的还在就用它，否则档案的 kumi_form_submit；每块第几块、四项数字、与全页平均 / 上一版的差；没数据时说怎么接上；看不到档案时拒绝并说找谁）、`lp_block_suggest`（交 1–3 条建议，不改页面：证据的数字服务端从区块数据取，`why` 只写推断——里面出现的数字要能在本条证据、区块数据或页面原文里找到，否则退回（语言无关，只按数字认）；改动按 `applyOps` 校验，记下碰到的顶层区块指纹；结果 details 是建议卡，`TOOL_CARDS.lp_block_suggest`）。建议卡每条：证据（悬停在画布上描出那一块）、为什么、改动摘要（移动写「把「X」移到「Y」前」）；**看改动**在画布上面另开一层只读编辑器（`previewCanvas.ts`：载入现在的源再应用这组 op，相机对齐焦点帧与缩放；用户的编辑器、草稿、撤销 / 重做历史、选区都不动，进入时清掉选中），改到的地方独有强调描边与「改后」角标，浮条逐处写「现在 → 改后」、← → 切换（带进可视区时算上浮条的高度）、焦点在「退出对照」、Esc 退出；这期间数据条淡下去（它对的是现在的页面），AI 改好一笔 / 发消息 / AI 开始改都先退出对照（`useLpEditor` 的 previewGuard），AI 输入框上方写「正在看改动：发消息前会先退出对照」；**采用**（`POST …/block-suggestions/adopt`，一笔修订，画布照返回的 ops 应用并进撤销栈，toast「已改 · 撤回」；撤回走 `revisions/:rev/undo`，画布没再改过时本地撤掉那一步）；用户在对话里说「按第 N 条改」时 AI 用 `module_edit { id, baseRev, suggestion: { step, key } }`，与卡上的采用是同一个函数（来源、依据、origin、碰到的块改过拒绝），卡片同步显示已采用。状态从服务端取（只读那一条工具结果；随草稿修订号变时停 600ms 再取）：已采用 / 已撤回 / 碰到的块改过了 → 「按现在的内容重新给建议」。「做成 A/B 测试」第 3 期连同动作一起加。数据层开着、宽屏且点开 AI 时 AI 面板停成一列、画布让位，不盖数据条；窄屏是抽屉，看改动时先收起、退出后放回。会话页里卡片只给「在编辑器里打开」。不会自动发布。
- **搭建模式的首轮工具**（Task 16 评审 I5，`server/engine/tools.ts`）：本体搭建以外的搭建里，本体写入类工具（导入三件、提议变更、自动规则四件、背景信息写入四件、外部信号）记成 `load_integration` 目录里的「写入本体」一组按需加载，读本体的工具留在首轮。有本体和系统集成（且配齐自定义域名）的工作空间里，本体搭建以外的八种搭建首轮都 ≤ 40（`tests/build-modes-first-round.test.ts`）；本体搭建本身首轮约 64 个，要按构建阶段激活构建工具，另行处理。
- **本体**：发布后确保原生类型「落地页」(`landing_page`)、「落地页每日数据」(`landing_page_daily_stats`) 并写对象（`server/landing-pages/ontology.ts`）。落地页对象的所属站点存 Ptengine 档案的 sid（`site`，与多站点设计的站点实体 `site.site_id` 同一个键，将来按外键关系直接连上），档案名只用于显示（`site_name`）；写入区分「不动」与「清空」，离开客户域名、下线后托管方式 / 域名 / 站点等清空；域名换档案、档案改名后由可恢复的后台任务 `lp_onto_rewrite` 重写受影响页面的对象（只改已有的）；本体里已有带落地页地址的广告对象时，发布页显示「广告落地页匹配：已对上」。
- **其他出口**：下载 ZIP 自托管（带信标与合并后的代码标签）、复制成品到资产库（成为页面资产，不带信标）。
- **代码标签（代码继承）**（设计 2026-11-19 §7、§10-4；`server/landing-pages/code.ts`、`shared/landing-pages/code.ts`、`src/features/landing-pages/code/`）：GTM 容器（只填容器 ID）与自定义代码（head / body 开头 / body 结尾）。
  入口：资产库里文件夹的「⋯ → 代码标签设置…」（对文件夹有编辑权、工作空间编辑者以上；里面所有落地页从根到叶累加带上），编辑器左栏「代码 → 代码标签」（只读列出继承来的 + 逐条「本页启用」开关，下面是本页自己的；左栏「代码 → 页面源码」是原来的源码视图）。
  每个动作立即保存（添加 / 编辑、启停、删除、拖动或键盘调整顺序；乐观更新、失败只撤回那一个、写串行），没有统一保存按钮；会影响别人已发布的页面先确认并列出页面；每次保存写审计。
  改了即时生效：Kumi 托管页出页时注入，发布在边缘的页面用已发布版本重新部署（不出新版本；文件夹的改动是后台任务，每次最多 200 页，进度与结果 全部 / 部分 / 截断（继续）/ 失败（重试）在对话框顶上，可以离开再回来）。
  预览与编辑器画布不执行这些代码；托管页有代码标签时 CSP 放开 https 脚本（仍在沙箱、不透明源）。Agent 在落地页搭建里能读继承来的代码、改本页自己的（已发布的页面出确认卡，撤回同样出卡），文件夹上的代码不经 Agent 改。
  看不到的上级文件夹：编辑器和 Agent 只看到「上级文件夹里的代码」和类型 / 位置，不给名字和代码；ZIP 导出只给对这页有编辑权的人带上这些代码。编辑器里「本页停用」（划线 + 徽标）与「文件夹里已停用」（淡显 + 徽标，开关禁用并说明原因）分开显示。
- **SEO 与分享**（设计 2026-11-19 §2；`server/landing-pages/seo.ts`，字段与计分 `shared/landing-pages/seo.ts`）：发布页多两个页签「SEO 与分享」「页面体检」，缺省页签「地址与版本」就是原来的发布页（发布按钮、发布框步数不变）。
  字段存 `landing_pages.settings.seo`（标题必填、描述、关键词、网站图标、分享卡片、收录、规范地址），改动修订号 +1、记修订（编辑器保存时期间只有设置改动不算冲突；发布页经 BroadcastChannel 告诉同一浏览器里打开着的编辑器接上修订号）；存版本时快照进对象存储（`settingsSha`），已发布页面的 SEO 随版本走（发回老版本 SEO 跟着回来）。
  预检分 = 100 − 未跳过缺项权重（标题 20、其余各 5）；**标题缺失阻止发布**——新建页面默认用页面名称当标题，标题清空后发布框里预填建议标题（草稿第一个标题或页面名称）、发布前检查里也能就地填，都是一步。
  网站图标默认取设计规范的 Logo（`designSpecLogoUrl`：页面记着的规范，没有就用最近改过的一套），存版本时生成 32 / 180 两档 PNG（worker 线程图片管线，`heavy` 种类 `image_icon`）。
  发布产物按快照注入 title / meta / og:*（og:image 绝对地址）/ 网站图标 / canonical / robots / JSON-LD（关闭收录时不注入）与一键优化的修补（`compile.ts finalizeHtml` → `seo.ts injectSeo`，文本与属性 HTML 转义、JSON-LD 的 `<` 写成 `\u003c`）。
  AI（`completeOnce`，用量来源 `lp_seo`；`server/landing-pages/seo-ai.ts`）：「AI 按页面内容写」一次写标题 / 描述 / 关键词；AI 体检 SEO 与 GEO（结果正文在对象存储，`settings.aiCheck` 只记 sha / 分数 / 草稿哈希），按草稿哈希（`draftSha`）判过时、只重跑过时项，关闭收录时不显示；「一键优化」= 发布时注入的修补 + 可选插入常见问题区块。
  三样都是**后台任务**（定时任务种类 `lp_seo_ai`，worker 认领、可中断重跑；状态在 `settings.aiTasks`）：发起立即 202，发布页轮询进度，离开再回来能看到结果与「撤回」；写入时重读修订号，AI 写不覆盖期间被人改过的字段，插入常见问题前核对草稿没变。做成的改动是 `module_revisions` 里的 AI 修订，「撤回」走 `POST …/revisions/undo`（规则同 `module_undo`，几笔一起撤，中途被打断如实报撤了几笔）。
- **设计规范**（设计 2026-11-19 §4；资产类型 `design_spec`，`server/design-spec/*`、`shared/design-spec/*`、`src/features/design-spec/*`）：资产库「新建 → 设计规范…」从官网地址 / 品牌手册（PDF、截图）解析，或从空白手填；页面（资产详情）四节——标志（含「不要这样用」）、色彩（占比合计 100）、字体、图片风格——加语气与禁用，读态空节隐藏、编辑态全显；右栏来源、用在哪、以前的版本（回到某一版 = 用旧内容再存一版）。
  解析是后台任务（定时任务种类 `design_spec_parse`）：解析中只锁这一条，失败给「重新解析 / 手动填写 / 删除」；官网只用 safeFetch + jsdom（不引入无头浏览器），靠脚本渲染的站点在页面上提示「只解析到静态样式」。品牌手册 PDF 在浏览器里用 pdf.js 抽文字、渲染首页图（`src/features/design-spec/pdf.ts`）。
  **用在落地页**：新建落地页时可选一套（不选 = 工作空间最近的一套；照 Figma 还原不套），颜色合进主题块、字体在服务端直接写进页面（与编辑器字体面板同一格式，`server/fonts/declare.ts`：字体库有就绑、Google 字体有就声明、都没有在 `module_create` 结果里报 `fontsMissed`），`settings` 记下 `designSpecId / designSpecVersion`——不打开编辑器直接发布字体也生效；编辑器 AI 面板顶上一行「设计规范」：套用 / 换一套（一笔 ai 修订 + 编辑器同一组 op，撤回走提示或 ⌘Z），规范之后改了提示「套用最新」，不自动改页面。映射照 frontend-base `designSpecTheme.ts`：占比降序去重 → `--color-brand-1…N`，`--color-primary` = brand-1，`--color-accent` = 第一个 CTA 色；字体按字体库 → Google 字体目录（`shared/fonts/googleFontsCatalog.json` 快照）的顺序认，都没有的提示未命中。网站图标默认取它的 Logo。
  **表单外观**「用设计规范」：强调色 = CTA 色、背景 / 文字色、正文字体一步写进外观（⌘Z 撤回）。**AI**：`module_create` 结果与 `module_read` 结构摘要带页面所用规范的摘要（配色、字体、语气与禁用），`search_assets` / `read_reference` 能读设计规范；语气与本体里的品牌背景各自独立、不同步。
- **字体**（设计 2026-11-19 §7；`shared/fonts/*`、`server/fonts/*`、`src/features/landing-pages/editor/fonts/*`）：
  **字体资产**：上传 ttf / otf / woff / woff2（≤ 20MB），浏览器端解析家族名、字重、样式、字形数并用字体本身显示样张、可改元信息（几个文件归成一个家族）、提示网页嵌入授权；存成 `file` 资产（字节进对象存储，资产库能看样张、能删、能分享，可见范围与其它资产一样）。
  **声明格式**：与编辑器包 `setFontFamilies` 完全一致——主题块开头的字体段 `/* lpx-fonts:start */…/* lpx-fonts:end */`（字体库字体的 `@font-face … /* asset:<id> */`、`@theme { --font-<token>: …; /* 来源 */ }`、缺字重回退规则）+ `<head>` 里一条 Google css2 链接。`shared/fonts/declaration.ts` 照上游 dist 逐行实现，`tests/fonts-pure.test.ts` 在测试里加载上游 dist 的字体段代码做往返对照（上游一改格式就红）。编辑器里一律经 `setFontFamilies` 写（一个事务、⌘Z 撤回）；服务端（建页套规范、企划交接、Agent）用同一份纯函数写。字体库字体的地址是当前访问地址（`publicBaseUrl(req)`）下的绝对地址：编辑器包只收 https 的 face 地址；下发给编辑器的草稿、Agent 读到的主题 / 片段 / 结构摘要里，字体地址的主机部分一律换成当前访问地址（`rebaseFontUrls`，库里不改），换 `KUMI_PUBLIC_URL` 或在 http / https 入口间切换都不影响画布。本地要用上传字体从 https 入口打开（`KUMI_DEV_HTTPS_PORT`，见 DEPLOY.md「本地 https」），http 下面板提示这个办法。
  **上传安全**：WOFF / WOFF2 一律在 worker 里解开（解析元信息与子集化同一个 worker 池，有超时）；解开前按头部声明设上限（表数 ≤ 256、偏移不越界、各表解开大小之和 ≤ 头部 totalSfntSize 且 ≤ 64MB，每张表只解到声明的大小），防解压炸弹。
  **编辑器**：左栏「字体」——本页字体（来源、谁在用、Google 字体改字重、缺字重「补上」、移除在用字体先确认）、「添加字体」选择器（字体库 / Google 字体两页签，目录虚拟滚动、可视区按需加载名字预览、默认常规 / 粗体就近取档、日文等分类筛选）、上传；**缺字体检测**取三处并集（主题块字体段外的 `--font-*` token、元素 class 的任意值字体 `font-['…']`、页面样式里的 `font-family` 与字体清单 meta），排除 generic；**打开编辑器时（与 AI 改完一轮后）自动解析**：字体库有就绑、Google 有就声明，一笔可撤回的改动，提示里带撤回；都没有的在字体面板里**批量替换**（每种缺的字体选换成哪个，用到的字重按 CSS Fonts L4 预填落点、可改，单趟扫描、三处一起改，一笔改动）。带源建页（AI 首屏、企划交接、复制）时服务端也按同一级联补一次；发布确认卡对还没加载的字体提醒一句（不挡发布）。
  **发布**：上传 / 字体库字体按页面实际用字 + 语言包（ascii、拉丁扩展、假名、韩文、阿拉伯文按出现与否；汉字只按实际用字）子集化成 WOFF2（HarfBuzz hb-subset wasm `harfbuzzjs 1.6.4` + `woff2-encoder 2.0.0`，worker 线程、每个 30 秒超时、各字体并行受池限、整次发布总时限 60 秒；多节点在 worker 角色上做，heavy 种类 `font_subset`），结果记在版本行 `landing_page_versions.fonts`；托管页 / 边缘产物 / ZIP 带 `fonts/<子集 sha>.woff2`（内容哈希地址、长缓存，托管页的字体响应带 CORS）；子集失败或超时回退整字体并记日志。收字从成品文档（库组件已展开）里取，「用到这款字体」认 `font-<token>`、别名 token（`--font-x: 'F'` 或 `var(--font-y)`，最多 4 层）、任意值 `font-['F']`，加伪元素 `content-['…']` 的文字；页面样式（含 `@layer base`）里有 `font-family` 指向它时取全页。Kumi 表单在 iframe 里用表单自己的外观字体，页面字体不作用其中，不收表单文案。字体文件没登记成页面引用时页面检查给 `FONT_FILE_MISSING` 提醒（不挡发布）；编辑器预览把字体内联成 data:（沙箱 CSP 放行 `font-src data:`）。
  **Agent**：`module_read part=fonts`（本页字体与 class、没加载的字体、字体库），`module_edit { fonts: { add, resolveMissing } }`（同一级联，推给编辑器整份源）；lp-generation 技能写明用法。
- **导入已有网页**（设计 2026-11-19 §7「导入」、§8；`server/landing-pages/import.ts`、`import-core.ts`、`shared/landing-pages/import.ts`、`src/features/landing-pages/import/`）：新建落地页的第三个起点（与一句话、Figma 还原并列，不新增导航）。
  来源：上传 HTML（≤ 10MB，前端与服务端都先看前 4KB）/ ZIP（≤ 50MB；服务端先读中央目录，路径穿越、绝对路径、反斜杠、符号链接、加密、ZIP64、条目数 ≤ 3000、单个 ≤ 30MB、合计 ≤ 200MB、压缩比 > 100 一个字节都不解就拒，通过后再限量解压）/ 网址（与 `web_fetch` 同一条 safeFetch 链路 `fetchResource`：每一跳都查内网、整次截止时间、读取上限；外链样式表、图片、字体同样）。
  解析是后台任务（定时任务种类 `lp_import`，键 = 导入 id，任务行的 payload 就是导入的状态与进度，worker 节点认领，可离开再回来，24 小时后删）：jsdom 在 worker 线程里（有内存上限与超时，样式算不完时退一步只按结构转）找样式表与图片 → 取回 → 图片转 WebP 存对象存储 → 按桌面宽度算样式、转成 v4 初稿（区块 › 容器 › 容器 › 叶子；颜色按用途进 `@theme` token、字体进 `--font-*`、横排在手机上改竖排、大字号分两档；SVG 按白名单只留 SVG 图形元素与属性后内联；oklch / oklab 颜色换算成 sRGB；横向画廊 / 轮播（类名、scroll-snap、横向滚动，≥ 3 个带图的同类子项）转成内置轮播组件，不像轮播但同类图块 ≥ 4 的排成缩略网格；隐藏的抽屉、关着的对话框、inert、跳到正文的链接、没文字的覆盖链接不转）、原页精简结构、去掉脚本的预览 → 识别第三方脚本（GA / GTM / Meta Pixel / 外部表单 / 其他，同一个追踪 ID 的外链 + 内联 + noscript 合成一条；其余是页面脚本）。结果整份在对象存储。
  审阅：来源与识别结果、预览（`AssetFrame` 无脚本模式，图片内联成 data:）、第三方代码逐条保留 / 丢弃（默认保留）、页面脚本整体保留 / 丢弃（默认丢：页面按 v4 重建，旧脚本依赖旧结构）、还原风险（iframe、canvas、表单、轮播、动画、悬浮、没取到的图……）、页面名称、版权确认（必须勾选）。
  提交（先在占位地址上过一遍结构校验，不合格 409 `import_invalid`、一个资产都不建；并发只建一页、重复提交返回同一页、中途失败把刚建的页与这次新建的图片 / 字体资产彻底删掉；写审计 `landing_page.import`：来源、版权确认）：图片存成图片资产（`origin: import`，资产库「图片 → 来自页面」）、能取到的字体存成字体资产（`font.origin: import`；建页时按字体库 → Google 补上；和自动入库的图一样，资产库「所有类型」不列，按「文件」筛、字体选择器里照常有，人自己再传同一份就算人传的）、初稿一次写进新页面，保留的脚本进页面代码标签（GTM 认出容器 ID 用 gtm 类型，其余 custom；head 放不下的改到 body 结尾，超出 30 条 / 64KB 的记风险），还原风险与原页结构、开场指令记在 `settings.import`。
  进编辑器与其它建页入口一样：开场指令（以用户名义，只写人话、不写工具名，原页上的文字不进指令、区块用序号；附服务端算出的待处理区块清单（有还原风险或被降级处理过），要求处理完再结束、最后一句话说改了哪些还剩哪些；原页的表单在原位置留成 Kumi 表单区块，由页面检查提示选表单，运行中不问）直接发给落地页搭建会话（AI 锁定 + 进度、可停止），Agent 用 `import_page` 读原页精简结构（概览 / 单个区块，带截断，按外部内容处理）对照 `module_read` 补齐与润色；还原风险列在页面检查「导入时没还原的」（不挡发布，可「知道了」清掉，区块删了就不再列）。
- **页面体检**（`server/landing-pages/audit.ts`，照 Ptengine 的静态分析）：对「下次发布会是什么样」做静态分析——外部请求按主机归组（可能带出数据的第三方 / 只加载资源 / Kumi 自己的）、外链脚本库、阻塞的脚本与样式表、页面体积（随页面发出的图精确、外链经 safeFetch 只取响应头探测、测不到的说明原因）、可优化项。纯展示，不计分、不挡发布。


## 5. 企划

设计 `docs/superpowers/specs/2026-11-19-plan-and-assets-design.md` §5、§5.4（与 §5 冲突时以 §5.4 为准）；概念 `docs/superpowers/specs/2026-11-20-kikaku-concept.md`。
企划 = 视觉设计开工前要逐项确认的那部分：诉求设计（messaging）→ 构成（outline）→ 线框（wireframe）。**AI 出候选、人采用后才成为定稿**；交接后继续当「这页为什么这样做」的背景。

- **存储**：资产 `plan`（默认私有，文件夹 / 分享 / 回收站走资产机制）+ `plans` 一行；草稿（`shared/plans/schema.ts` `PlanDraft`：`intake` / `messaging` / `outline` / `wireframe` / `handoffs`）的 JSON 在对象存储（`draftSha`），`draftRev` 条件写，`stage` 是列表进度（messaging / outline / wireframe / done——交接过即完成，不锁定）。没有「存为版本」：AI 采用与手改都是 `module_revisions` 的自动修订，回到某版 = 再写一笔（`POST /plans/:id/revisions/:rev/restore`）。
- **提案 → 采用**（`server/plans/service.ts`）：会话里 `module_edit` 交 `{ act, objects, request? }`（对象协议 `shared/plans/ops.ts`，照 mastra 三个 agent：messaging = persona / overview / axes / zeitgeist / copies / reset；outline = storyline / audience（受众分析，整组替换；reset 不清它）/ section / replace-section / insert-section / delete-section / reset；wireframe = wf-section / replace-wf-section / reset），**不改定稿**，写成这一幕的待采用候选（`plan_candidates`，每幕最多一份，正文在对象存储；同一个会话接着交会叠到同一份上）。候选带 `hash`（正文哈希）与 `baseKey`（这一幕的输入摘要 + 定稿；诉求设计只算候选涉及的单元，审阅画像时标文案、再来一批文案不会让它作废）。过时与作废的摘要用系统身份取引用内容（与看的人无关），给 AI 的素材按调用人权限取。人（`POST /plans/:id/candidates/:act/adopt`）或 Agent / MCP（`module_adopt`，经 `ask_kumi` 同样可用）带 hash 全部或逐项（`items`：按画像名、卡片 facet、诉求轴、时代气氛、文案池、诉求假设、受众分析、区块名、顺序、线框块）采用 = 一笔修订；hash 不对 409 `candidate_hash_mismatch`；审阅期间这一幕的定稿或输入变了，候选作废 409 `candidate_stale`。`{ intake }` 改输入直接写。编辑器手改 `PUT /plans/:id/draft` 直接写。
- **校验在适配器**（`server/plans/adapter.ts`）：对象不合法整笔 400；完整性照 mastra `completeness.ts`（`shared/plans/completeness.ts`：画像五栏、≤3 个、竞品直接 / 间接各 ≥2 + 行业常规、诉求轴 ≥3、选择理由 ≥2 且四栏齐、占位语「待补充 / TBD / 要確認」视为空、素材有实测数据信号却没有数据卡算缺项）不拦，缺项写进工具结果与候选 `gaps`，Agent 补写（技能里写最多两轮）。线框每块用落地页同一份 lp-editor-core 校验（恰好一个顶层 `<section>`、无脚本 / 事件属性 / 内联样式 / 调色板类 / 不允许的前缀；`sm:` 改 `md:`、只有文字的元素补 `data-pt-type="text"`；不写 `data-pt-id`），名字必须与构成逐字一致；公共骨架由服务端生成（`server/plans/wireframe.ts`）。
- **离开条件**（§5.4-9，`leaveState`）：诉求设计 ≥1 画像；构成 ≥3 块；线框 ≥3 块且每块画完。AI 同样受约束（没有采用过画像不能写构成 409 `plan_step_locked`）。
- **过时判定**（§5.4-2，`shared/plans/outdated.ts`、`server/plans/refs.ts`）：构成 = 所引用本体对象 / 背景记录 / 资产的现内容 + 企划输入 + 渲染后的简报；线框 = 同上 + 构成（不含诉求假设）。只追加未采用的候选文案不触发。`GET /plans/:id/outdated`。
- **一次性能力**（`server/plans/oneshot.ts`，后台任务种类 `plan_ai`，completeOnce 计量来源 `plan_ai`、积分闸按发起人、按人共享限流）：文案再来一批（带方向）与补用途、单卡 / 单栏 / 单块 AI 修改（1 或 3 个版本，选一个「应用」才写）、查证来源（逐句四类来源 + 确信度，构成比例由 `shared/plans/sources.ts` 按字符算）、改写（可读用户指定的网页，safeFetch）、模拟用户（默认 / 严格两档，不存）。生成的内容先存进任务再写定稿：换节点重跑不重复调模型、不重复追加。
- **存回本体**（§5.4-7，`server/plans/context.ts`）：前提信息卡（画像、竞品、渠道、目标、数据洞察）记成背景记录「市场与受众洞察」（内置模板 `market_insight`，第一次存时按模板建这一类，与「学一下」同一条路）。
- **做成页面**（§5.4-3，`server/plans/handoff.ts`）：企划外壳最后一幕的主操作「做成页面」、AI 面板与会话里的 `module_handoff`（只在企划搭建里；企划搭建里 `module_create` 落地页被拦并指向它）同一个 `handoffPlan`。线框还有没采用的提案时 409 `candidate_pending`（界面给「采用全部并做成页面 / 去对照」）。线框画完了（≥3 块且每块画好）：服务端把公共骨架 + 各块整页转成 v4 落地页（`handoffSource`：规范化补 id、展平存量线框里超过两层的容器），套用企划选的设计规范（Task 5 主题映射），图位与 `data-pt-image-prompt` 保留，一次建页；没有线框：空白页。开场指令存在对象存储（页面设置 `plan.kickoffSha`），做成页面的人第一次打开编辑器时 `POST /landing-pages/:id/plan-kickoff` 读走即清；新建的页（`kickoffMode: send`）在刚做成过来的那个标签页里**直接发出，自动跑首轮正式设计**（换规范配色、按图位描述补配图、润色版式，文案与区块不动；没模型 / 积分不足时只预填并给「去配模型 / 看积分」），其余只预填。页面设置记 `plan { planAssetId, planRev, act, at, digest, sourceSha, copySha }`；企划的 `plans.handoffs` 一列记这一页（进度「已完成」，不锁定，可做多页，不动企划 `draftRev`）。「更新已做的那页」：摘要（线框整页 + 构成里确认的文案 + 设计规范）没变 `same`；页面草稿仍是上次写进去的那份 → 整页换成新线框、写一笔 source ai 的修订 `updated`（页面里 / `module_undo` 撤回后按更新前的摘要算，又提示「企划之后改过」、能再更新）；页面已被改过或只有构成 → 不覆盖，「企划改了哪些块：旧 → 新」预填进 AI 输入框 `kickoff`（改动指令被读走之前摘要不推进，页面仍提示「企划之后改过」）。撤回「从企划更新」那一笔（页面撤回、`module_undo`）时摘要与写入源换回更新前的（`updateRev`）。注意：页面「改过」按草稿是否还等于上次写入的那份算——首轮正式设计、手改、AI 改都算；套了设计规范的页面第一次打开编辑器时声明规范字体也会写一次草稿，此后的更新走预填改动、不整页覆盖。做好后界面一律进这页的编辑器（按钮直接跳；`module_handoff` 推带 `handoff` 标记的 `module_edited`，会话所在界面据此跳转），编辑器上「来自企划「X」」能回到企划。
- **结构规则**：线框每块的校验把它当一笔改动插进一份页面（落地页 `module_edit` 同一个 `applyOps`），容器最多两层（区块 › 容器 › 容器 › 叶子），过了企划校验的块插进落地页不会再被拒；技能 `plan-wireframe` 与参考块按这条写。
- **回流**（§5.4-6）：`planBasics(ctx, planAssetId)` / `planBasicsBlock`（01 前提信息摘要，出处只写域名），`GET /plans/:id/basics`。落地页搭建会话（改页面、看数据都在这里）的系统提示「搭建模式」一节后面带上来源企划的前提信息（`pagePlanBackground`；按画像 → 目标 → 渠道 → 商品 → 竞品 → 数据的优先级截到约 5000 字符，包在 `<plan-basics>` 里并声明是资料不是指令；只做背景、不覆盖用户指令）；落地页发布页「企划案信息」卡（画像、商品、渠道、转化目标、核心价值主张 + 打开企划；企划之后改过、企划删了都如实说）。**上线数据**（Task 17，`planSectionMetrics`，`GET /plans/:id/section-metrics`）：做成的页面上线、区块数据接上（分析状态到了区块级）后，构成看板上方一行出处「上线数据 · 落地页「…」第 N 版 · 近 14 天 · PC」（这一版上线不到 14 天写「这一版上线以来（11-20 起）」；设备取看到首屏的人多的那种），每段角色旁是对应区块（按交接时记下的 `plan.sections` 段落名对位）的曝光率与平均停留，写法与编辑器数据层相同（`fmtPct` / `fmtSec`），样本不足照样给数并注明；点数字去编辑器数据层并定位那一块（`?block=&device=&from=&to=`，数字与构成旁的一致）。没做成页面 / 没上线 / 没接上 / 看不到页面时什么都不显示，构成照原样。出处行「存回本体」把每段的上线数据记成「市场与受众洞察」里的「数据洞察」（数字服务端现取），后续企划从素材里引用。
- **技能**（`server/engine/builtin-skills/`）：`plan-messaging`（总流程 + 诉求设计；`lp-appeal-analysis` 与文案规则 `copywriting-general` / `copywriting-ja` 在 references）、`plan-outline`（`lp-structure-plan`、类型参考、16 个行业方法预设中日两版 + 英文索引）、`plan-wireframe`（`structure-to-wireframe-v4`；v4 格式 `references/v4-format.md` 与埋点 / 交互组件约定 `references/tracking-and-components.md` 都与 `lp-generation` 共用一份，符号链接）。这些规则搬自 Ptengine AI 服务的 `workspace/skills` 与方法预设（2026-11-20 的 e415417a），工具名与契约按 Kumi 改写，技能正文里不写出处。按目标企划另挂：`lp-type-{site,long-form,article,survey,catalog}` 按 lpType 只挂一个、`jp-page-taste`（日文）/ `web-de-slop`（其他）二选一（`server/plans/skills.ts` 写进有效配置 `planSkills`）。产物语言 `intake.language` 一次请求内固定；商品名、品牌名保持原文。`web_search` / `web_fetch`（Task 7）落地后在企划搭建里直接可用，技能已写「先调研再动笔，出处写完整 URL」。
- **界面**（`src/features/plans/`）：列表沿用模块列表骨架（进度列，行菜单复制 / 共享 / 移到回收站）；新建页三种起点 + 句子槽位（`SourcePicker`：跨类型搜索 `GET /plans/sources`、按类型浏览背景记录与对象、分群、Kumi 资产、直接写名字，每项可写备注）、LP 类型、产出语言、方法、设计规范、附件（广告起点要图、构思起点要文件）；「开始」= 建企划（intake）→ 开这份企划的搭建会话、第一句交给它 → 进编辑器。编辑器 `editor/PlanEditorPage.tsx`：三幕步骤条（离开条件、往后切到已过时的一步问「保留 / 重新生成」）、候选审阅条（逐项勾、全部采用、丢弃、作废时重新生成）、卡片级对照（新增 / 修改 / 删除、改过的栏、看原来的）、行内编辑（点选工具条：改字 / AI 改写 / 查证来源；回车改、Esc 放弃，每次一笔修订）、单卡 AI 修改（1 / 3 版对照）、查证来源（环形图 + 四类来源 + 确信度、修正资料、补充说明）、存回本体、文案三区；一次性能力的任务经 `GET /plans/:id/ai` 离开再回来接上（顶栏「AI 结果」）；撤回 = 回到最近一笔之前（⌘Z）、修订记录。纯函数 `model.ts`（tests/plans-ui-model.test.ts）。
- **构成界面**（`editor/OutlineStep.tsx`、`OutlineSettings.tsx`，纯函数 `outlineModel.ts`）：01 核心价值主张（诉求设计里星标的那条）+ 诉求假设（可改）+ 生成设置（方法：交给 AI / 团队的方法〔背景记录，`GET /plans/:id` 的 `teamMethod` 给现名〕/ 16 个预设，已有构成时换方法先问「按新方法重新生成？」；页面偏好：四条五档滑轨 + 标题形式 + 按钮形式三选一，选了自定义没写不能保存；改设置只保存，重新生成时生效）+ 受众分析（AI 写、人可改，冷 / 热流量构成只在素材里有实测数据时由服务端保留并显示出处）；02 区块看板：把手拖拽 / 键盘（空格拿起、方向键移动、空格放下、Esc 取消；Alt+↑↓ 直接挪）/ 上下移重排，删除二次确认（线框里同名那块一起删），折叠，区块名行内改（不能空、不能重名，线框同名那块一起改名），角色下拉，要点与完稿文案六栏行内改，「重新生成这一块…」= 单块 AI 修改（带意见，对照后应用）；整体重新生成（增加 / 精简 / 直接 / 自定义）交给右边的 AI 出提案，回来是差异审阅：诉求假设、受众分析、顺序 + 区块对照带（新增 / 修改〔看原来的〕/ 删除留在原位 / 没变的），勾上 = 接受、取消 = 拒绝，部分采用以现在的定稿为基线（`reviewRows` / `reviewResult` = `mergeItems`）。少于 3 块不能进入线框。
- **线框界面**（`editor/WireframeStep.tsx`，纯函数 `wireframeModel.ts`）：左栏构成缩略（点了滚到那块、滚动跟着高亮）；画布逐块放进沙箱帧（`AssetFrame`，帧里只有这一块 + `GET /plans/:id/wireframe-html?compiled=1` 编好的样式与画布附加样式 + 一段桥接脚本），按设计宽度（PC 1280 / 手机 375）渲染再缩放，按块根自动量高；帧是不透明源，点选经 postMessage 报「子元素序号路径」+ 位置，图片资产先换成 data: 地址再放进帧；工具条按点到的类别：改字（换成纯文字，换行写 `<br>`）、换图（统一选图器）、生成配图（`style: wireframe`，画法场景 / 界面示意由人选，比例按图位 `aspect-*`）、AI 修改（交给右边的 AI，只改这一块，回来逐块对照）、查证来源、删除（块根不能删）；每次改动 `PUT /plans/:id/draft` 一笔修订，⌘Z / ⌘⇧Z 在帧里按也走同一条撤回链；整体重新生成（更丰富 / 更精简 / 直接 / 自定义）后逐块对照（看原来的、勾选采用）；全屏（Esc 退出）。≥3 块且构成每块都画好才算完成。
- **右栏**：「AI / 模拟用户」两个页签（切页签不卸载 AI 面板）。模拟用户 = 一次性能力 `sim`：选扮演哪个画像、默认 / 严格，每幕 4 条建议问法，问答留一小时（`GET /plans/:id/ai` 接上）；「交给 AI 改」把结论填进 AI 页签的输入框，不自动发送。三幕都能用。
- **导出**（线框工具条「导出」与顶栏「更多」，`exportModel.ts`）：线框 HTML（服务端用 lp-editor-core 编译成自包含单文件，只含定稿）、构成 CSV（核心价值主张与诉求假设、受众分析、区块表：序号 / 区块名 / 角色 / 完稿文案六栏 / 四条要点）、诉求设计 CSV（01 / 02 / 03 同界面版式）；CSV 带 BOM、CRLF，公式前缀转成字面量，Excel 直接打开中日文。

## 6. 公开端与安全边界

所有匿名路由集中在 `server/modules/public-router.ts`，白名单路径；`/api/public/*` 在 CSRF 检查（`ensureOrigin`）之前分派，`/f/*`、`/s/*` 由 `server/index.ts` 在交给前端之前分派。

| 路径 | 内容 | 防护 |
|---|---|---|
| `GET /f/:code` | 表单填写页（发布版定义） | `noindex`、严格 CSP、`nosniff`，不读不发 Cookie |
| `GET /f/p/:token` | 预览页（草稿，提交不保存） | 同上；令牌可重置 |
| `GET /f/embed.js` | 内嵌 / 弹窗脚本 | 静态脚本 |
| `POST /api/public/forms/:code/responses` | 提交答卷（分步提交同一 `responseId` 覆盖） | 自带 CORS（来源白名单为空时 `*`，永不带凭据）；浏览器请求按「允许的来源域名」放行；没有 Origin 的调用要 `x-submit-key`；按 IP 每分钟 600 个请求 / 60 份提交、每表单每分钟 1,200 份、每 IP 每天 500 次分步更新；正文 ≤ 256KB；答案按定义校验与截断 |
| `GET /s/:slug/`、`/s/:slug/img/:file` | Kumi 托管的落地页 | 不发 noindex、不设 X-Frame-Options（允许嵌入）；CSP 带 sandbox 与脚本哈希（只放行平台自己的信标与表单嵌入）；页面有代码标签时放开 https 脚本（仍在沙箱） |
| `POST /api/public/landing-pages/:id/events` | 落地页数据信标 | CORS `*`、不带凭据；只收已发布页面；按 IP + 页面每分钟 120 次、每页每分钟 20,000 次；正文 ≤ 4KB；`key` 只收线上那一版的埋点白名单 |

匿名请求只能写答卷、读已发布定义与成品；用户内容进 HTML 前转义；落地页成品已过 core 护栏（无脚本、无事件属性），组件脚本只在发布页与画布的组件沙箱里运行。
答卷转发地址与请求头、Shopify 推送配置都不下发给填写者。

**Ptengine 代理（登录用户，不是公开端；`server/integrations/ptengine/proxy.ts`）**：模块以后要读 Ptengine 数据（热图区块、页面洞察、用户列表）一律经 `/api/ptengine/:profileId/{graphql,rest/*}`，用档案连接凭证、按 Kumi 资产权限放行。本期**只读白名单**：GraphQL 一个 `query` 操作、根字段限 `READ_GRAPHQL_FIELDS`（热图数据 / 曲线 / 页面列表 / 页面 · 区块 · 元素报表 / 选区指标 / 细分目录 / 区块与转化配置读 / 历史热图配置读 / 热图权限 / AI 额度 / 事件与属性目录；档案列表 profilesByPermission 不经代理），REST 限 `READ_REST`（`/api/v1/data-query` 及 catalog / stream / dispatch、`/schema-query/user-list`、`/insight`；页面分析的流式读本期不开放）；请求里所有站点编号必须是这个档案的。mutation 与 REST 写一律拒绝——模块要写 Ptengine（例如发布时写热图区块配置、登记域名）时逐项加白名单，并走编辑权限 + 确认 + 审计（docs/LAUNCH-CHECKLIST.md）。完整清单见 docs/API.md。

## 7. 托管：边缘还是 Kumi

| | 表单 | 落地页 |
|---|---|---|
| 平台配齐应用发布（`CF_ACCOUNT_ID`、`CF_API_TOKEN`、`CF_PUBLISH_NAMESPACE`、`CF_PUBLISH_URL_TEMPLATE`）且工作空间开了「应用发布」 | 仍由 Kumi 提供 `/f/<code>`（填写页要实时读收集状态，提交本来就回 Kumi） | 发到边缘：脚本按页面 id 稳定 `lpp-<hex>`（对外地址 `lp-<slug>.apps…` 经边缘 KV `alias:<slug>` 找到它，要配 `CF_EDGE_KV_NAMESPACE_ID`；改 slug 只换映射），`index.html` + `img/*` |
| 没开通 | `/f/<code>` | Kumi 托管 `/s/<slug>/` |

发布页写明实际地址与托管方式。平台配齐了客户自定义域名时，「地址」是一行 `[域名 ▾] / [路径]`（`src/features/landing-pages/publish/{AddressSection,DomainPathField,PublishResult,addressModel}`）：默认 Kumi 地址（右边是地址里的名字，发布仍是一个按钮）；选已连接的域名、写路径（实时规范化、路径占用防抖调 `GET /domains/:id/path-check`（只读，不透露占用的是哪一页；看得到的那页说出名字、给「打开它」）），有修改时「保存地址 / 发到新地址」与「取消」，没发布的改了能撤销；地址行上有效但没保存的修改，点「发布」也照它发；已发布写地址（复制 / 打开 / 二维码）、生效时间（`routes: queued` 写「稍后生效」）与 Ptengine 采集情况；表单允许来源不含新域名时提示并一键加入（服务端原子追加 `POST /forms/:id/allowed-origins`）。已发布、要换到会让旧地址失效的新地址时，发布框按钮是危险色「发布并停用旧地址」；本体里有广告还用着旧地址时写明。企划交接来的页面：企划引用的 Ptengine 档案下只有一个已连接的域名时预选它。改地址 = 发到新地址、旧地址下线（Kumi 托管的 /s/ 301 到客户域名，应用发布地址仍可打开，客户域名上的旧地址 1 分钟内 404）；下线、进回收站同样把边缘副本撤掉（平台关了应用发布时撤不掉，503 `lp_takedown_unavailable`，下线 / 回收 / 删除都不继续）。

## 8. 运维要点

- **`KUMI_PUBLIC_URL`**：表单公开链接、提交接口、预览链接、Kumi 托管的落地页地址都用它拼；生产必须设成正式地址（没设时按请求的 Host 拼，只适合本机）。
- **应用发布的四个变量**（见上表与 [APPS.md](APPS.md)「运维要点」）：配齐后落地页才发到边缘。
- **限流与缓存**：表单匿名提交、落地页信标的限流是跨节点共享计数（表 `rate_windows`，`server/cluster/ratelimit.ts`）；托管页成品、信标的埋点白名单与时区缓存经跨节点失效通道清（[DEPLOY.md](DEPLOY.md)「多节点与按角色部署」）。仍按节点各记一份的：外链图片取不到的失败缓存（只影响重试频率）；`maxResponses` 并发提交下可能多收 1–2 份，见 [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md)「配额、规模与多节点」。
- **后台任务**：`form_shopify`（推送到 Shopify，失败按 1 / 4 / 16 / 64 分钟退避、最多 5 次）。
- 本模块的环境变量：对象存储（`BLOB_STORE` / `BLOB_S3_*`，模块草稿、版本、修订快照与图片字节都在这里）、平台托管出图（`KUMI_IMAGE_MODEL` / `KUMI_IMAGE_PRICE_MICROS`）、Ptengine 档案（`PTENGINE_*`）、本地 https（`KUMI_DEV_HTTPS_PORT` / `KUMI_DEV_TLS_*`，只给开发），说明都在 [DEPLOY.md](DEPLOY.md)。
- 走查：`npm run build && node --import tsx scripts/modules-walkthrough.mjs`（不接模型，两个模块的首次使用旅程逐屏截图）。一句话新建、编辑器里 AI 改、对话里「发布吧」走确认卡由真实模型复测覆盖。
