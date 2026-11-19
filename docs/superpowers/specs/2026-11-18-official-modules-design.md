# Kumi 官方模块：表单、落地页与可复用的 AI 编辑层（2026-11-18）

> 状态：**已确认，执行中**。用户 2026-11-18 看过静态稿（`~/Downloads/kumi-mockups/official-modules/`，8 屏）后说「按照这种方式来实现吧，必须实现完整，面向生产 ready……遇到需要决策的根据上下文你自己先判断」。
> 文中「**我的判断**」标出的是用户没有明说、由实现方按上下文定下的地方，验收时请重点看。

---

## 0. 意图与为什么

Kumi 要成为以本体为核心驱动的 AI native SaaS。除了「看数 / 决策 / 执行」，营销团队每天要**做东西**：落地页、调研与留资表单。今天这些散在 Ptengine 的 LP 编辑器和一个独立的 survey-form 自定义应用里，做出来的东西和 Kumi 的本体、Agent、资产没有关系。

这次做三件事：

1. **官方模块**这一类：Kumi 自带、随 Kumi 版本更新、不可卸载（可隐藏），和用户自建的自定义应用并列；产物是资产，数据进本体。
2. **两个官方模块**：表单（搬 survey-form，完整能力）、落地页（v4 编辑器核心 + Kumi 宿主）。
3. **平台的 AI 编辑层**：编辑器里的 AI 就是一个绑定到这份资产的 Kumi 会话（pi 驱动的 Agent，不用 mastra），Agent 只能通过「读 → 出操作 → 校验 → 应用 → 可撤销」的契约改东西。两个模块共用，以后的模块也用。

用户在对话中已定的事（原话见会话记录）：

- Ptengine 是**原生数据源**，档案将成为 Kumi 资产——**这次不做**（「ptengine api 先晚点儿做，先做其他的」），只留位。
- 官方模块 = 官方提供的模块。
- 表单：参考 `~/Documents/Ptmind/custom-app/survey-form`，能力完整搬。
- 落地页：参考 `~/Documents/Ptmind/Ptengine/frontend-base` 的 v4 编辑器；Figma 上传也进入「从 0 构建」，只是照着设计稿还原；**不做 PSD**；直接 v4；AI 编辑**不用 mastra**，用 pi 驱动的 Agent。
- 架构选方案 C：核心在 Kumi 主程序，发布物走现有发布管线。

## 1. 目标、非目标、反目标

**目标**

- 从入口（工作空间菜单「Kumi 自带」、全部应用、输入框「+」、对话里直接说）到建、改、发、看数据，两个模块都能完整走通，生产可用。
- 表单：survey-form 的全部能力（15 题型、多步骤、逻辑、多结束页、主题、6 语言 + AI 翻译、AI 新建 / 编辑 / 报告、预览链接、发布 / 版本 / 回滚 / 暂停、公开链接 + 二维码、网页内嵌、弹窗、提交接口 + 密钥、答卷转发、自定义事件、收集规则、统计、漏斗、筛选、导出、导入 JSON）。
- 落地页：v4 编辑器的完整编辑能力（双帧画布、图层、插入、浮动工具条、富文本、样式 / 动画 / 动作 / 设置面板、预览帧、页面检查、版本）；从一句话建、照 Figma 还原、空白页；AI 面板改页；发布到地址；基础数据（打开、CTA 点击、表单提交）。
- 表单答卷、留资、落地页进本体，「今天」和自动规则能用。
- 文档（README、docs、help 站、.env.example）随功能更新。

**非目标（这次不做，留位）**

- Ptengine 原生源：档案成资产、发布页自动带采集代码、热图 / 事件 / A/B 回流。发布页上画成「网站数据（晚点）」。
- 自定义域名（写进上线清单）。
- PSD 导入；v1/v2/v3 落地页格式；Ptengine 的 LP 组件库网关与设计规范资产（Kumi 侧用本体背景与主题 token 代替）。
- 落地页 A/B、热图。
- 生图（配图用上传和 Figma 导出的图）。

**反目标（技术上能跑但算失败）**

- AI 直接覆盖文件、画面不即时变、不能撤销、悄悄改掉已收答卷的字段名。
- 编辑器里的 AI 和 Kumi 主会话是两套东西（两套记忆、两套模型配置、两套计量）。
- 只有界面没有后端能力的控件（「做不到的控件不放」）。
- 公开填写 / 发布页被 Kumi 的登录、CSRF 挡住，或反过来让匿名请求碰到工作空间数据。

## 2. 方案（已选 C）

| 方案 | 做法 | 取舍 |
|---|---|---|
| A 全在主程序 | 编辑、数据、AI 在 Kumi；公开页也由 Kumi 直接提供 | 最快；公开流量全打 Kumi |
| B 第一方应用 | 跑在 Workers for Platforms 上、预装成商店应用 | 要先造「第一方应用后端平台」；本体隔着应用边界 |
| **C（选定）** | 核心在主程序；落地页成品走现有静态发布管线；没开通发布时由 Kumi 托管 | 主程序是唯一真相，边缘托管复用现成管线 |

**我的判断**：表单的公开填写页**由 Kumi 直接提供**（`/f/<code>`），不发到边缘。原因：填写页要实时读收集状态（暂停、截止、上限）并且提交本来就回 Kumi；放到边缘只是多一次同步、多一个会过期的副本。落地页发到边缘（开通了发布时），否则 Kumi 托管（`/s/<slug>/`）。静态稿 04 里的 `forms.apps.…` 地址因此变成 Kumi 的地址。

## 3. 总体结构

```
src/features/modules/            官方模块的入口、注册、共用的编辑器外壳、AI 面板
src/features/forms/              表单：列表、新建、编辑器、预览、发布、分析
src/features/landing-pages/      落地页：列表、新建、编辑器（lp-editor 宿主）、发布、数据
shared/modules/                  模块注册表（id、资产类型、名字、图标、路由）
shared/forms/                    表单定义、校验修复、AI 提示词结构、报告计算、模板（搬 survey-form shared/）
shared/landing-pages/            v4 源的工具（空白页、id、图片地址改写、发布注入）
server/modules/                  编辑层（read / edit / create 工具、修订记录、事件）、模块隐藏设置
server/forms/                    表单服务、公开路由、统计、AI（新建 / 编辑 / 翻译 / 报告）、本体写入
server/forms/runtime/            填写端渲染器源码（搬 survey-form runtime/），esbuild 打成生成文件
server/landing-pages/            落地页服务、lp-editor-core（jsdom）、发布、公开托管、数据信标、Figma 读取
server/engine/builtin-skills/    form-designer、lp-generation（搬 ptx-lp-generation）、lp-figma
```

## 4. 官方模块框架

- **注册表** `shared/modules/registry.ts`：`OFFICIAL_MODULES = [{ id: "landing_page", assetKind: "landing_page", … }, { id: "form", assetKind: "form", … }]`，含显示名、说明、图标键、列表路由、新建路由、搭建类型（build kind）。前端入口和服务端开关都读它。
- **入口**（静态稿 01）：
  - 工作空间菜单在「固定的应用」上方加一组「Kumi 自带」，列出启用的模块，后面带数量。
  - 全部应用「探索」页签最上面一节「Kumi 自带」，卡片点开进模块列表。
  - 输入框「+」菜单的「新建」组加「落地页」「表单」（`kumiBuild.ts` 的搭建选项），选中后会话带 `build: { kind: "landing_page" | "form" }`。
  - ⌘K：固定页面里加两个模块列表页；资产搜索覆盖两种新资产。
  - `UI_NAV_KEYS` 同步加两项，界面配置能管到。
- **隐藏**（**我的判断**，静态稿注释说「可以在设置里按角色隐藏」，按「不过度设计」收成工作空间级开关）：工作空间设置里「Kumi 自带模块」每个模块一个开关（所有者可改），关掉后入口全部不出现、Agent 也拿不到该模块的工具；已有资产保留，资产库里仍可见。默认都开。
- **权限**：建、改、发布 = 编辑者以上（`requireEdit`）；查看者只读；资产本身沿用资产 ACL（私有 / 分享到工作空间）。表单默认分享到工作空间（答卷是团队数据）；落地页默认私有，和页面资产一致。**我的判断**。

## 5. 资产与数据

两种新资产类型 `form`、`landing_page`，照 automation 的样板：`assets` 表里一行（名字、所有者、可见性、软删、摘要），明细为 null，业务数据放自有表。都进资产库（图标、类型筛选、搜索、回收站、彻底删除时清业务表）。

新表（sqlite 与 pg 双写法，一次迁移）：

| 表 | 作用 |
|---|---|
| `forms` | `id`(=资产 id)、workspaceId、`draft`(JSON，FormDef)、`draftRev`、`code`（公开码，唯一）、`status`（draft / collecting / paused / closed）、`publishedVersion`、`settings`(JSON：收集规则、事件、转发、来源域名、本体开关)、`submitKeyHash`、`previewToken`、`updatedAt` |
| `form_versions` | formId、`version`、`def`(JSON 快照)、`publishedBy`、`publishedAt`、`note` |
| `form_responses` | id、formId、workspaceId、`version`、`answers`(JSON)、`locale`、`status`（partial / complete）、`endingId`、`durationMs`、`source`（link / embed / popup / api / import）、`clientId`（浏览器去重）、`meta`(JSON：referrer、utm、ua 摘要)、`objectId`（本体对象）、`createdAt`、`updatedAt`；索引 (formId, createdAt) |
| `form_reports` | AI 报告页签：formId、title、spec、result、markdown、createdAt |
| `landing_pages` | `id`(=资产 id)、workspaceId、`draft`(v4 源 HTML)、`draftRev`、`slug`（地址标识，唯一）、`publishedVersion`、`publishedUrl`、`host`（edge / kumi）、`settings`(JSON：转化目标、预览帧、语言)、`updatedAt` |
| `landing_page_versions` | pageId、`version`、`source`、`compiled`（成品 HTML）、`compilerVersion`、`issues`(JSON)、`note`、`createdBy`、`createdAt`、`published`(bool) |
| `landing_page_stats` | pageId、`day`、`kind`（view / click / submit）、`key`（埋点名，可空）、`count`；唯一 (pageId, day, kind, key) |
| `module_media` | 落地页 / 表单用到的图片：id、workspaceId、ownerAssetId、sha256、mime、bytes 存 `storeAssetBytes`、`createdAt` |
| `module_revisions` | 编辑层的修订：assetId、`rev`、`label`、`source`（user / ai）、`snapshot`、`sessionId`、`createdAt`；每个资产留最近 50 条 |

`tests/db-entities.test.ts` 的表数随之更新。

## 6. AI 编辑层（静态稿 08）

### 6.1 会话绑定

- 搭建类型新增 `form`、`landing_page`（`SessionBuildKind`、`BUILD_MODES`），`build.target.id` = 资产 id。开关 `formEditor` / `landingPageEditor` 打开模块工具；技能分别是 `form-designer`、`lp-generation`（Figma 还原另挂 `lp-figma`）。
- 编辑器右侧的 AI 面板是**同一个 Kumi 会话**的紧凑视图（复用会话的消息流、输入框、卡片、停止），不是另一套聊天。打开编辑器时：有这份资产最近的搭建会话就接着用，否则新开一个（标题「改「名称」」），面板顶部「历史」可切换 / 新开。
- 首页「+ → 落地页 / 表单」或对话里说「做个落地页」：Agent 用 `module_create` 建资产，build.target 记上新资产，生成过程中回资产卡片，点开进编辑器，编辑器里的 AI 面板接着这个会话。

### 6.2 工具（Agent 看到的）

| 工具 | 做什么 |
|---|---|
| `module_create` | 建一份表单 / 落地页（名称、可选初始内容），返回 id 与当前修订号；会话 build.target 指向它 |
| `module_read` | 读当前修订号与可编辑部分。表单：EditableForm（不含收集规则、密钥、事件）；落地页：源的结构摘要（区块 › 容器 › 叶子，带 data-pt-id、文字、class 摘要），可按 id 取局部完整 HTML、可取主题块 |
| `module_edit` | 提交一笔事务 `{ id, baseRev, label, change }`。表单的 change = 改好的整份 EditableForm；落地页的 change = `ops[]`（v4 EditOp 五种）。平台按模块校验，`baseRev` 不等于当前修订号就拒收并告诉 Agent 重读；通过则写草稿、修订号 +1、记修订、推事件；返回新修订号与差异摘要 |
| `module_undo` | 撤回本会话最近一笔 AI 修订（回到它之前的快照；之后若有人手改过则拒绝并说明） |
| `figma_read` | 读 Figma 链接的节点树（裁剪成布局要点）并把图片导出存进 `module_media`，返回可用的图片地址。只在落地页模块开着、且工作空间连了 Figma 时出现 |

候选（「给三个更短的版本」）不另做工具：Agent 用已有的 `ask_user` 给选项，用户点了再 `module_edit`。**我的判断**（复用已有能力，不做重复）。

### 6.3 校验器（模块各自提供）

- **表单**：搬 survey-form `shared/aiEdit.ts` 的 `repairForm`（补缺省、去重 id、保住老题 key 与选项 value、清掉坏逻辑）+ `shared/lint.ts`；差异由程序算（加 / 删 / 改了哪些题、步骤、结束页、语言）。
- **落地页**：服务端用 `@ptengine/lp-editor-core` + jsdom（钉精确版本，启动时跑一次包内 golden 校验，不一致则落地页 AI 编辑报错而不是悄悄分叉）。`insert` / `replace` 片段里缺 `data-pt-id` 的结构节点由服务端先在克隆文档上 `normalize` 补齐，再把补好 id 的 op 发给浏览器；护栏 `guards`（禁脚本、事件属性）与 `validate` 必过；任一条失败整笔不生效。

### 6.4 和打开着的编辑器同步

- 服务端草稿是唯一真相，`draftRev` 是版本号。编辑器手动改动自动保存（防抖 800ms）`PUT /…/draft { baseRev }`，冲突返回 409（别处改过）→ 编辑器提示并重载。
- 在 AI 面板里发消息前，编辑器先把未保存的改动存掉；AI 一轮进行中编辑器处于 AI 锁定（落地页用 `aiStartTurn/aiEndTurn`），用户只能看、能停止。
- 服务端每应用一笔就在会话事件流里推 `module_edited { assetId, rev, baseRev, label, ops | form }`。编辑器收到：落地页用 `aiApplyBlock` 应用同一组 op（core 保证两侧字节一致），表单直接换成新草稿；本地记下 rev。任何不一致（应用被拒、rev 跳号）都整份重载草稿，不尝试修补。
- 撤销：编辑器里 ⌘Z 撤的是编辑器自己的历史（含 AI 应用的那一步），撤完照常自动保存；对话卡片上的「撤销」走 `module_undo`。

## 7. 表单模块（静态稿 02–04）

搬 survey-form 的 `shared/`（form、lint、ai、aiEdit、aiReport、templates、api 契约改成 Kumi 路由）与 `runtime/`、`backend/` 逻辑；界面按 survey-form 的页面结构一比一用 Kumi 设计系统重做（不带 `@ptengine/design-components`）。

- **路由**（前端 hash）：`#/forms` 列表、`#/forms/new` 新建、`#/forms/:id/edit|logic|theme|languages`、`#/forms/:id/preview`、`#/forms/:id/publish/:section`、`#/forms/:id/analytics/:tab`。
- **新建**：一句话 + 附件 + @引用 → 进一个 `form` 搭建会话：Agent 先出题目（`ask_user` 确认卡，可改），确认后 `module_create` + `module_edit` 生成分步与样式，完成回资产卡并跳编辑器。也可从 8 个模板直接建、导入 JSON（survey-form 的导入只对名单开放；Kumi 里**我的判断**：编辑者以上都可导入，因为数据只进自己的工作空间）。
- **编辑器**：左题目树 + 选中项属性；中间是真实填写端渲染（同一个 runtime 渲染器，预览模式）；右 AI 面板。顶栏：编辑 / 逻辑 / 外观 / 语言、语言切换、预览、版本、发布。草稿自动保存。
- **语言**：zh-CN / en-US / ja-JP / ko-KR / de-DE / fr-FR；加语言时可一键 AI 翻译（一次性模型调用，见 §10）。
- **发布**：生成新版本（差异、版本记录、回滚）、暂停 / 恢复收集；分享：公开链接 `<KUMI_PUBLIC_URL>/f/<code>` + 二维码、网页内嵌、弹窗（立即 / 延时 / 滚动 / 退出意图 / 手动，频率控制）、手动触发；数据对接：提交接口（密钥可重置、测试提交）、字段说明与示例、答卷转发、自定义事件；收集规则：截止、上限、同一浏览器一次、逐步 / 最后提交、保存进度、允许的来源域名；预览链接（不计数、不存）。
- **公开端**（`server/forms/public.ts`，挂在 CSRF 检查之前，自带 CORS、按 IP + 表单限流、`noindex`）：
  - `GET /f/:code` 填写页（服务端渲染外壳 + 生成的 runtime 脚本 + 发布版定义）
  - `GET /f/p/:token` 预览页（草稿，不保存）
  - `GET /f/embed.js` 嵌入 / 弹窗脚本
  - `POST /api/public/forms/:code/responses` 提交（分步提交同一答卷 id 覆盖更新；校验来源域名、收满、截止、暂停；接口提交要密钥）
  - 安全：匿名请求只能写答卷、读已发布定义；不带 Cookie（`credentials: omit`）；正文大小上限；字段按定义校验并截断。
- **分析**：概览、漏斗（有答卷的人 → 完成每一步 → 提交）、逐题统计、文本检索、答卷列表与详情、条件筛选、导出 CSV / XLSX；AI 报告（AI 只规划分析规格 → 程序按原始答卷算 → AI 只基于算好的结果写洞察；追问修订、存为页签、导出 HTML）。
- **本体**（静态稿 04「答卷去哪」）：两个开关，默认开。
  - 「进本体」：首次用到时按模板建原生类型「表单答卷」（属性：表单、提交时间、是否完成、NPS 分〔有 NPS 题时〕、满意度分〔有评分题时〕、答案摘要），每份完整答卷写一个对象，关联表单资产。
  - 「留资写成线索」：有邮箱 / 电话题时建原生类型「线索」（姓名、邮箱、电话、来源表单、首次提交时间），按邮箱去重（u1 唯一槽），重复提交更新。
  - 这两类对象是已发布本体的原生类型，`compute_metric`、「今天」、自动规则自然能用。

## 8. 落地页模块（静态稿 05–07）

- **依赖**：`@ptengine/lp-editor` 与 `@ptengine/lp-editor-core` 钉精确版本（当前 1.0.1），jsdom 钉精确版本；依赖树里 core 只能一份（加测试断言）。
- **路由**：`#/landing-pages` 列表、`#/landing-pages/new`、`#/landing-pages/:id/edit`、`#/landing-pages/:id/publish`、`#/landing-pages/:id/data`。
- **新建**（三条路进同一个编辑器）：
  - 从一句话：`landing_page` 搭建会话，技能 lp-generation（28 种块、行业 × 流量温度的数量规则、七拍叙事、地域与行业知识，`ptx-lp-generation` 原样搬为内置技能，按 Kumi 的语言政策改「输出言語」一节为「跟用户的目标语言」）。先出结构（`ask_user` 确认），再 `module_create` 空白页、逐块 `module_edit` insert——用户在编辑器里看着页面长出来，可中途停止。品牌色板 / 字体：有本体背景（品牌、设计规范类背景）就取，写进 `@theme`。
  - 照 Figma 还原：贴链接 → `figma_read` 读节点与导出图片 → 按 v4 三层结构逐个顶层 Frame 生成区块；有 SP Frame 就对应 `max-md:`，没有按规则折叠。Figma 连接用**个人访问令牌**（**我的判断**：不需要注册 Figma OAuth 应用，工作空间所有者在「连接与能力」里加一次；内置平台模板「Figma」带接入步骤）。没连 Figma 时 Agent 引导去连，回到同一对话继续（「缺什么连什么」）。
  - 空白页：v4 空白骨架。
- **编辑器宿主**（参照 frontend-base `components/landing-page-editor-v4/` 与 `views/landing-pages/v4/editor-host/` 重做，用 Kumi 组件与设计 token）：顶栏（返回、名称、保存状态、阻止发布计数、撤销重做、插入组、PC / 手机 / ＋画布、页面检查、预览、版本、发布）；左栏（图层树、组件、字体、代码）；浮动工具条与右键菜单（uiSlots）；富文本工具条；检视面板（样式 / 动画 / 动作 / 设置，inspectorSlot）；预览帧；页面检查（CTA / 表单 / 埋点三个抽屉、CTA 高亮、AI 一键给埋点命名）；右侧 AI 面板。
- **图片**：上传、粘贴、Figma 导出的图片存进 `module_media`，编辑器里用 Kumi 同源地址 `/api/landing-pages/:id/media/<sha>.<ext>`（登录可见）。发布时成品里的这些地址改写成相对路径 `img/<sha>.<ext>` 并随页面一起发出。外部 https 图片原样保留。Kumi 前端 CSP 的 `img-src` 加 `https:`（画布 iframe 是 srcdoc，继承父页 CSP；字体加 Google Fonts 源）。**我的判断**：只放宽图片与字体这两类被动资源。
- **Kumi 表单组件**（静态稿 06 的「表单可以作为组件插进落地页」）：组件库里提供「Kumi 表单」库组件（`data-pt-component="lib"` 壳 + 设置项「表单」），画布上画该表单的静态预览；发布时替换成表单内嵌代码（embed.js + 容器）。如果库组件契约在 Kumi 宿主里实现不了，退回「按钮链接到表单地址」并在页面检查里说明——**由实现方按 core 实测定**。
- **发布**（静态稿 07）：
  - 发布前：`export()` 得到成品与 issues，阻止项（core `PUBLISH_BLOCKING_RULES` + 未绑定的 Kumi 表单 + 缺失图片）不清不能发。
  - 开通了应用发布（平台配置齐全且工作空间开启）：`publishStaticSite` 发到 `<slug>` 对应地址（`index.html` + `img/*`）。没开通：Kumi 托管 `GET /s/:slug/`（同样的文件、`noindex` 去掉、缓存头、`X-Frame-Options` 不设以便嵌入）。界面显示实际地址与托管方式。
  - 成品里注入一小段数据信标脚本（只在发布产物里，不进源）：打开、带埋点的点击、Kumi 表单提交 → `POST /api/public/landing-pages/:id/events`（CORS、限流、按天聚合）。
  - 版本：每次保存成品都留版本（最近 50 个），任一版可预览、可发布、可回到；改地址 = 发到新地址、旧地址下线。
  - 下载 ZIP 自托管；复制成品到资产库（成为页面资产）。
- **数据**页签：打开、CTA 点击（按埋点名）、表单提交、提交率，按天；虚线「网站数据（晚点）」说明 Ptengine 接通后的样子。
- **本体**：发布时 upsert 原生类型「落地页」对象（名称、地址、当前版本、发布时间、转化目标）；每日数据写成该对象的指标来源（「落地页日数据」原生类型：页面、日期、打开、点击、提交），「今天」与规则能读。**我的判断**：静态稿 07 的「广告落地页匹配」只在本体里已有带落地页 URL 的广告对象时显示「已对上」，没有就不显示这一行（不放做不到的控件）。

## 9. 公开端的安全边界

- 所有匿名路由集中在 `server/modules/public-router.ts`，在 `ensureOrigin` 之前分派，只认白名单路径；自带 CORS（`Access-Control-Allow-Origin` 按表单的来源域名白名单或 `*` 但不允许凭据）。
- 限流：按 IP、按资产，`ExpiringMap`；提交正文 ≤ 256 KB；答案字段按定义截断。
- 落地页托管与表单页的 HTML 都由服务端生成，用户内容进 HTML 前转义；落地页成品已过 core 护栏（无脚本 / 事件属性），注入的脚本只有平台自己的信标与表单嵌入。
- 公开页面与 Kumi 应用同域时（`/f/`、`/s/`），设置严格 CSP 与 `X-Content-Type-Options`，不读也不发 Cookie。

## 10. 一次性模型调用

把 `completeWithKumi` 提成公共函数 `server/engine/complete.ts`（Kumi 的模型、按调用人计量与积分、超时、demo 模型跳过），表单的 AI 翻译与 AI 报告用它；原两处调用改为复用。

## 11. 文案与多语言

界面文案全部走 `t()`，中英日三语齐（`tests/i18n.test.ts`）；给模型看的提示词按约定加 `i18n-ignore`。填写端与落地页的内容语言由用户决定，不受 Kumi 界面语言影响；填写端自身的系统文案（「下一步」「提交」等）沿用 survey-form runtime 的 6 语言表。

## 12. 测试与验收

- 服务端：表单 CRUD / 发布 / 公开提交（来源域名、限流、上限、暂停、分步提交、密钥）/ 统计 / 导出 / 本体写入；落地页 草稿冲突 / 编辑事务（id 补齐、护栏、拒收）/ 发布（边缘与 Kumi 托管）/ 信标；编辑层 baseRev、撤回、事件；模块隐藏后工具消失；sqlite 与 pg。
- 前端：纯函数与 `renderToStaticMarkup`（按仓库约定）；design-lint、i18n 测试通过。
- 端到端：本地起服务，用 Chrome 走查两个模块的首次使用旅程（入口 → 新建 → AI 改 → 手改 → 发布 → 匿名访问 / 提交 → 数据 → 本体可查）；两宽度截图核对遮挡与显示不全。
- 真实模型：用 Kumi 配置的真实模型各跑一次「从一句话建表单」「从一句话建落地页」「编辑器里 AI 改」，有问题修了再跑。

## 13. 留给实现方

- 各编辑器面板的具体布局细节，以静态稿为准、以 frontend-base v4 宿主为参照。
- Kumi 表单库组件的实现方式（§8，有退路）。
- 填写端 runtime 的打包方式（生成文件入库，测试校验与源同步）。
- 拆分文件、命名，遵守仓库现有约定（单文件 ≤ 500 行为宜）。

## 14. 施工方通读后补定的五件事（均为「我的判断」）

1. **Agent 在对话里能发布、能看数据。** 加两个工具：
   - `module_publish { id, action: "publish" | "pause" | "resume", note? }`：对外的真实写操作，一律走确认卡（`approvalPolicy` 登记，卡片显示将发布的地址、版本差异摘要、阻止项）。用户在卡上确认后才执行；有阻止项时工具直接拒绝并列出。
   - `module_stats { id, period? }`：只读。表单返回答卷数、完成率、漏斗、逐题分布（程序算好的数）；落地页返回打开 / 点击 / 提交按天。数字来自程序，Agent 只转述（与 AI 报告同一原则）。
2. **落地页版本只在两种时候生成**：用户点「存为版本」（可写一句说明）和发布。自动保存只更新草稿与修订号，不出版本。成品**一律在服务端编译**（lp-editor-core + jsdom 的 `exportDocument`），浏览器 `export()` 只用于本地预览校验，保证 Agent 不开编辑器也能发布。版本留最近 50 个，已发布过的版本不被淘汰。
3. **表单的自定义事件保留**，语义改成通用：提交 / 完成步骤时在宿主页派发 `CustomEvent("kumi-form:*")`、推 `dataLayer`，页面上有 `ptengine.track` 时也调用。界面写明「只在你把表单内嵌或弹窗放到自己网站时生效；Kumi 托管的链接页不派发」。
4. **答卷 / 线索进本体的身份与时机**：
   - 类型在**表单发布时**（发布人是登录的编辑者）按模板确保存在，照 `server/ontology/signals/service.ts` 的 `ensureEventType`：发布人能发布本体就直接发布，否则进草稿，发布页「答卷去哪」显示「等本体发布后开始写入」并给出去本体页的入口。
   - 匿名提交时，类型已发布就同步写对象；未发布就只存答卷，`objectId` 留空。类型发布后，下一次提交或打开分析页时补写最多 500 份未写的答卷（幂等，按答卷 id 关联）。
   - 模板键 `form_response`、`lead`；本体里已有同键类型就复用，不另建，也不去猜用户自建的其他「线索」类类型。
5. **不接套餐额度**：只做防滥用（按 IP、按资产限流，正文与答卷字段上限，单表单答卷上限由用户设）。是否按套餐限制答卷量、落地页数、发布站点数，记进 `docs/LAUNCH-CHECKLIST.md`，上线时再定。

## 15. 同步 survey-form 最新版（2026-11-19 用户追加）

用户：「调研表单记得更新最新代码后也同步一下最新特性」。最初搬的是 survey-form 1.8.3（本地分支 `feat/rabbit/experience-inline` 的 `56a5923`）；远端最新发布是 `origin/release/nigma/1.21.2`（2026-11-13，比 1.8.3 多 71 个提交，CHANGELOG 1.9.0 – 1.21.2）。参照签出在 `/tmp/survey-form-latest`（只读，不动用户本地分支）。

**同步**（我的判断，按 Kumi 定位取舍）：CHANGELOG 1.9.0 – 1.21.2 里所有与 Ptengine 宿主无关的表单能力与修复，包括阿拉伯语与 RTL、题干引用前面的答案（answer piping）、选项继承（carry forward）与「引用落空就跳过」、AI 新建结构先行与「做不到的要求先问」、隐藏说明文字 / 步数文字、「其他」与其他选项互斥、题号按实际走过的步骤、导出 CSV 按文字与答卷当时版本、图片选项不裁图、开始时间倒推、发布前检查的新口径与文案、显示条件等。数据结构只加字段（`normalizeForm` 兜底），Kumi 侧已做的改动（i18n 机制、step/device 列、服务端转发、本体写入）保持。

**推送到 Shopify**：同步这项能力，但改用 Kumi 工作空间已有的 Shopify 连接（连接与能力里的 Shopify 集成），不另存店铺 Client ID / Secret；表单级配置与逐题映射、推送记录与退避重试、手动重推照 survey-form。用户在发布页显式打开才会推送。

**不同步**：用户属性写入 Ptengine（`ptengine.identify`）、Ptengine 体验内嵌、ptx-preview 预发布数据——这些依赖 Ptengine 宿主，随 Ptengine 原生源一起做。

## 16. 落地页组件是资产（2026-11-19 用户追加）

用户：「落地页是资产啊，落地页中的组件也是资产」。落地页本身已是资产（§5）。补上：**组件也是资产**，对应 v4 的库组件（`data-pt-component="lib"` 壳 + 组件 id，渲染时由宿主经 `onLibraryComponentsNeeded` / `provideLibraryComponents` 交付目录项 `{ id, htmlTemplate, css, js, settings schema, defaultSettings }`）。

- **新资产类型 `lp_component`（界面叫「组件」）**：业务表 `lp_components`（id = 资产 id、workspaceId、html、css、js、settingsSchema、defaultSettings、缩略图可选、updatedAt），进资产库（图标、筛选、搜索、分享、回收站、彻底删除），带版本（VERSIONED_KINDS，改组件可回到旧版）。默认私有，可分享到工作空间，分享后整个工作空间的落地页都能用。
- **引用关系**：表 `landing_page_components(pageId, componentId)` 在保存草稿 / 发布时按源里的壳重算；组件详情显示「被哪些落地页使用」；落地页里引用了看不到或已删除的组件时画布画占位、页面检查列为阻止项（同 v4）。
- **交付与编译**：编辑器按需 `GET /api/landing-pages/:id/components?ids=` 拿目录项（按调用者可见性）；服务端编译成品时把引用到的组件按当时版本展开进成品（组件之后再改不影响已发布页面，重新发布才更新）。
- **AI**：落地页搭建会话里 Agent 可以把一段 html / css / js 存成组件（新工具 `lp_component_save { id?, name, html, css, js, settings? }`，建或改一个组件资产，返回组件 id），再用 `module_edit` 插入引用它的壳；编辑器里的「保存到组件库」= 把页内片段存成组件资产。组件脚本只在发布页与画布的组件沙箱里运行，进源的仍只有壳（v4 源不允许脚本的约束不变）。
- **Kumi 表单组件**（§8）落成一个内置组件：设置项是一份表单资产，画布显示表单预览，发布时替换为内嵌代码；表单资产被引用也记进引用关系。
