# Ptengine Experience 端到端调研，以及 Kumi 怎样原生接入（2026-11-21）

> 用途：给 Kumi 接入 Ptengine Experience 定方案。范围是 Experience 的整条链路：制作（编辑器 + 浏览器插件）→ 保存 → 发布 → 页面端执行（SDK）→ 数据回收 → 统计 → 结束 / 推全，再加上 AI 能力。另一位同事在写热图与用户理解（`2026-11-21-ptengine-heatmap-experience-insight.md`），两份文档的交点在 §2.7（报告里的区块成绩）和 §5.4（从热图洞察提出假设），这两处互相引用。
>
> **依据**：全部来自只读源码（2026-11-21 的本地 checkout），没有靠猜。凡是本地没有源码的服务，都在 §2.9 明确写出「未读到」。
>
> **出处简写**（行号以本地 checkout 为准）：
>
> | 简写 | 仓库 / 路径 | 版本 |
> |---|---|---|
> | `EXP/` | `~/Documents/Ptmind/Ptengine/experience/src/`（Experience 子应用，被主站 x 以 iframe 加载） | `e373e04`，11-10 |
> | `X/` | `~/Documents/Ptmind/Ptengine/frontend-base/apps/x/src/`（Ptengine 主站，新版「Ptengine AI」前端） | `97d5b969`，11-21 |
> | `BASE/` | `~/Documents/Ptmind/Ptengine/ptengine-frontend/apps/base/src/pages/experience/`（老版 Experience 4.0，Vue） | `93f67b92`，10-22 |
> | `KIT/` | `ptengine-frontend/apps/ptengine-kit/`（Chrome 扩展 Ptengine Kit），**读的是 `origin/master` 20cbf50d（11-19）**，本地 develop-latest 分支上没有画布代码 | — |
> | `IC/` `IE/` | npm 包 `@ptengine/inline-core@0.3.2`、`@ptengine/inline-editor@0.3.30` 的 dist（在 `frontend-base/node_modules/.pnpm/` 下） | — |
> | `SDK/` | `~/Documents/Ptmind/Ptengine/ptengine-sdk/`（客户站点上的追踪 SDK V3） | `da252754`，09-24 |
> | `BE/` | `~/Documents/Ptmind/Ptengine/backend/src/`（NestJS + GraphQL） | `434662343`，11-20 |
> | `MS/` | `~/Documents/Ptmind/Ptengine/mastra-ai-lp-service/` | `ebe70cda`，11-21 |
> | `IAM/` | `~/Documents/Ptmind/Ptengine/iam-service/` | `9a1db283`，11-20 |
> | `KUMI/` | `/Users/nathan/Downloads/kumi-plan/`（本 worktree） | `ae9f1943` |

---

## 0. 一句话

**Experience 是 Ptengine 的「站内体验与实验」产品：不改客户网站的源码，由客户站上的 Ptengine 追踪代码（SDK）在访客浏览器里给页面换文案、插模块、弹窗、做 URL 跳转，按流量比例把访客分进几个版本，再用同一套采集数据按目标（ゴール）算出每个版本的成绩和「胜率（勝率，Probability to be best，贝叶斯）」。** 它覆盖整条 LPO / CRO 闭环：想法 → 做版本 → 定投放 → 发布 → 看报告 → 停止或推全。新版（5.0，内部叫 Harness）把「想法 → 版本」这一段交给 AI。

对 Kumi 的结论（详见 §5）：
- **Kumi 自己的落地页做 A/B 不需要插件。** 版本由 Kumi 自己的编辑器和 Agent 来做，改动按 `data-pt-id` 定位，翻译成 Ptengine 的 inline 改动清单（change list）。分发、分流、采集、显著性都交给 Ptengine。
- **客户自有站点上的「页面直接编辑」只能用 Ptengine Kit 插件**，Kumi 不重做。弹窗类和 Agent 生成配置不需要插件，可以在 Kumi 里原生完成。
- Experience 在 Kumi 里作为资产和本体对象（实验 / 版本 / 结果），结果回流成 AI 上下文。所有「影响真实访客」的写操作都走确认卡。

---

## 1. Experience 是什么、给谁用、完整用户旅程

### 1.1 三代产品并存（先分清，否则接口会接错）

| 代 | 在哪 | 数据 | 现状 |
|---|---|---|---|
| **3.0 / 4.0（老 Ptengine 的 Experience）** | `BASE/`（Vue 3）；3.0 页面还在 iframe 里（`BASE/router/*.ts` 的 `ExperienceV3` → `ExperienceIframe`） | `ptx_engage` 系表，`engage_version` 为 '3.0' 或 '4.0' | 线上主力。类型和投放规则最全：弹窗、吸顶吸底条、页面编辑、组合（アドバンス）、重定向、Bandit、自动化、表单 |
| **5.0「Harness」（AI 实验）** | `EXP/`（独立 Vite 应用，被 `X/` 以 iframe 加载，README 第 3-5 行）；整页 AI 创建对话留在 `X/views/experience/ai-create/` | 同一套 `ptx_engage` 表，`engage_version='5.0'`（`EXP/views/experience/create/inline/assembleInlineApi.ts:13-15`） | 灰度（邮箱白名单 `VITE_EXPERIENCE_EMAILS`，见 `EXP/../docs/extraction-scope.md` §1 路由）。只做三种：inline（页面编辑）、popup（弹窗）、redirect（**前端是假的**，见 §1.3） |
| **V2 资产化（新产品「Ptengine AI」）** | `IAM/src/v2/handlers/experience/` | 新表 `pacl_experience*`，发布快照 `pacl_experience_release` | 接口已建成。**投放侧（Redis 配置、按档案生成 SDK JS）明确不在 iam 范围**（`IAM/docs/superpowers/specs/2026-10-29-ptengine-ai-assets-design.md:22`），backend 里也找不到读 `pacl_outbox` 和 `pacl_experience` 的代码。也就是说 V2 建的实验现在还投不到页面上 |

> 这和 Kumi 的理念很接近：「Ptengine AI」的意图原话是「一切内容都是资产」（同上设计 :9）。所以 Kumi 的接入要对准 5.0 接口（能投放），同时数据形状对齐 V2（迟早要切过去）。见 §6 问题清单 Q1。

### 1.2 界面原词（日 / 中 / 英；日文是一手产品语言）

| 概念 | 日 | 中 | 英 / 代码 | 出处 |
|---|---|---|---|---|
| 产品名 | Experience（4.0 里也叫「体験」） | Experience / 实验 | experience；后端 engage | `EXP/i18n/experience-ja.ts` `newDialog.title`；`BASE/static/i18n/i18n-ja.json` |
| 单个实验 | 実験 / 体験 | 实验 | experiment / engage | `listPage.count`「{{count}} 件の実験」 |
| 页面编辑（inline） | ページ編集（4.0：ノーコードでページを編集） | 页面编辑 | INLINE | `harness.typeLabelInline`；`BASE i18n-ja.json:32-33` |
| 弹窗（popup） | ポップアップ；4.0 叫 **Web接客**（「网页接待」，日本对站内弹窗营销的通称） | 弹窗 | POPUP / STICKY_BAR | `harness.typeLabelPopup`；`BASE i18n-ja.json:39-40` |
| 重定向测试 | リダイレクトテスト（URL変更により転送テスト） | 重定向测试 | REDIRECT | `harness.typeLabelRedirect`；`BASE i18n-ja.json:56-57` |
| 组合 | アドバンス（ページ編集、Web接客を組み合わせ） | 高级 | ADVANCED | `BASE i18n-ja.json:46-47` |
| 版本 | バージョン / パターン（报告里） | 版本 | version（V2 改叫 variant） | `report.col.version`「パターン」 |
| 对照组 | 対照グループ・元のページ / 基準 | 对照组 | controlGroup | `detail.cfgVersionControl`；`report.baseline` |
| 流量分配 | トラフィック配分（均等 / カスタム） | 流量分配 | trafficMode AVERAGE / CUSTOM | `detail.trafficTitle` 等 |
| 分流方式 | バージョン分割方式：ABテスト / Bandit（5.0 没有接通） | 分流方式 | — | `detail.splitModeHint` |
| 对象页面 | 対象ページ（適用範囲） | 生效页面 | conditions / when | `detail.cfgUrl` |
| 受众 | オーディエンス（既存のセグメント / カスタム条件） | 受众 | usergroups / audienceConditions | `detail.cfgAudience`、`audFromSegments` |
| 触发 | 表示タイミング / 表示停止 / 表示頻度 | 显示时机 / 停止 / 频次 | trigger start / stop / frequency | `detail.cfgTriggerStart` 等 |
| 目标 | コンバージョンゴール（表示で達成 / クリックで達成） | 转化目标 | goal_message、goalBindings | `detail.cfgGoals`、`goalModeImpression` |
| 防闪烁 | アンチフリッカー | 防闪烁 | anti_flicker | `detail.cfgAntiFlicker` |
| 实验背景 / 假设 | 実験の背景 / 実験の仮説 | 实验背景 / 假设 | context_data.background / hypothesis | `blankDialog.background`、`hypothesis` |
| 状态 | 下書き / 運用中 / 定時運用中 / 停止中（4.0：配信中 / 予約中 / 停止中） | 草稿 / 运行中 / 定时运行中 / 已停止 | DRAFT / RUNNING / SCHEDULED / PAUSE | `detail.statusDraft` 等；`BE/common/common.enum.ts:268-273` |
| 报告指标 | 表示UU / ゴール到達UU / ゴール率 / 成績（uplift）/ 勝率 | 曝光人数 / 达成人数 / 达成率 / 提升 / 胜率 | viewUU / goalUU / goalRate / uplift / probabilityToBeBest | `report.col.*` |
| 有未发布的变更 | 未公開の変更があります | 有未发布的变更 | hasSync=false | `detail.unsyncedChanges` |
| 实际页面预览 | サイト上でプレビュー / エクスペリエンスプレビュー | 在网站上预览 | preview_ptx_token | `detail.realPreview` |

**状态里没有「结束」**：只有四个枚举（`BE/common/common.enum.ts:268-273`）。5.0 报告的生命周期 `evaluating / harvesting / ended` 是从 status 推出来的（`BE/components/ai-platform/experience-report/experience-report-wrapper.service.ts:132-141`）。

### 1.3 用户旅程（5.0 为主，4.0 只写差异）

**① 起点：两种进入方式**
- **AI 辅助**：列表页「新規実験」下拉里选 AI，弹出意图弹窗。五个选项是「明確な改善アイデアがある / 最適化したいページが決まっている / 最適化すべきページを見つけてほしい / コンバージョン経路の問題を調べたい / 自由に相談したい」，再填补充信息，组装成首条消息交给右侧 AI dock，自动发送（`EXP/views/experience/create-entry/NewExperienceDialog.tsx:1-35,64-72`；模板见 `experience-ja.ts` `newDialog.msg.*`）。另一个入口是整页 AI 创建 `/:sid/experience/new`（`X/views/experience/ai-create/ExperienceAiCreatePage.tsx`）。
- **手动**：「空の実験を作成」填实验名、背景、假设、对象页面，然后进页面编辑器（`blankDialog.*`）；或者「空白のポップアップを作成」直接进弹窗编辑器（`blankDialog.popupTitle`；`EXP/views/experience/create/blank/BlankPopupFlow.tsx`）。

**② AI 诊断 → 假设 → 方案**（AI 路线；详见 §2.8）
- agent 先查数（data-insight），再调 `focusPage` 打开**分析画布**：加载客户页面、叠上热图区块、整页截图切成瓦片，组成 `<page-model>` 交回同一个 run（`X/components/chat/analysis-canvas/useAnalysisCanvasHost.ts:4-15`）。
- 产出**假设卡**（改善案の提案）：按「课题 → 方案」组织，每条带「根拠」，维度标签有 情報 / 信頼 / 感情 / 構成 / 緊急性 / 手間（`experience-ja.ts` `chatCards.dimension`）。可以勾 2–3 个方案合成一个多版本实验（`chatCards.mergeVersions`）。

**③ 建草稿**
- AI 路线：`saveExperience` → `assemble_experience` 建 **DRAFT**。inline 型随后自动打开页面编辑器做首版（`MS/src/mastra/tools/save-experience.ts:740`；`X/components/chat/inline/useInlineEditorOpenHost.ts:1-21`）。
- 手动路线：在编辑器里点「保存して設定へ」时才装配落库（`EXP/views/experience/create/blank/BlankInlineFlow.tsx`）。

**④ 做版本**
- **页面编辑（inline）**：在**客户的真实页面**上点选元素，改文字、样式、图片，插入、移动、删除，改 HTML，追加代码。最多 4 个版本，不含对照组（`EXP/views/experience/detail/VersionPanel.tsx:48`）。PC 和手机分端（`inlineDeviceOff`）。**必须装 Ptengine Kit 插件**，没装就只显示安装引导卡（§3）。
- **弹窗（popup）**：在产品内的弹窗编辑器里做（内核是 npm 包 `@ptengine/lp-editor`，`EXP/../docs/popup-editor.md:7-13`），有表单、倒计时、轮播、关闭按钮等组件（`popupEditor.insert.*`）。**发布后（包括暂停后）不能再编辑，要复制一份**（`detail.editDisabledPublishedPopup`）。
- **重定向**：5.0 只有一个填 URL 的界面，`onStart` 只往前端本地 store 加一条，**不调后端**（`EXP/views/experience/create/ExperienceCreatePage.tsx:267-279`）。5.0 后端的装配接口也只收 popup 或 inline（`BE/components/engagev5/assemble-tool.service.ts:194-196`；`contracts.ts:294-306`）。**真能用的重定向测试只在 4.0。**

**⑤ 配投放（配信設定）**：详情页「設定」tab，可编辑项 `scope | audience | goal | trigger | schedule | traffic`（`EXP/views/experience/config/experienceConfig.types.ts:12`）。
- **对象页面**：6 种匹配，含む / を除く / 前方一致 / 後方一致 / 完全一致 / 正規表現。多行之间是「且」，一行内空格分隔的多个值是「或」（`EXP/views/experience/config/urlMatch.ts:16-60`）。还有「URL パラメータの照合」开关（`detail.scopeParamsHelp`）。
- **受众**：既有分群，多选按 OR；或者自定义条件（内联、不建分群行）。两者互斥（`EXP/views/experience/detail/experienceDetailApi.ts` 中 `UpdateExperiencePatch`）。
- **触发**：开始条件有停留 N 秒、浏览到 N%、N 秒没有操作、离开意图（仅 PC）；停止条件有展示 N 次、点过、关闭 N 次、提交过表单；频次有每次、每次访问 N 次、每 N 天 N 次（`EXP/views/experience/config/triggerSymbols.ts:15-72`）。**频次界面上标着「未適用」，SDK 不支持「按天」频次**（`harness.cfgTriggerFreqPendingHint`；与 §2.4 一致）。
- **目标**：从已有的「ゴール」或「コンバージョン」里选（`source: 'ptx' | 'pti'`），计算口径有人数 / 转化率 / 次数，归因窗默认 7 天（`experienceConfig.types.ts:24-31`）。
- **流量**：均等或自定义，合计必须 100%。运行中改比例要重新「公開」才生效，新访客按新比例分，已分好的访客不变（`detail.trafficSaveHintRunning`）。
- **防闪烁**：开关。前提是 Ptengine 标签直接放在 `<head>` 里，否则反而有害（`detail.cfgAntiFlickerCaveat`）。

**⑥ 预览**：「サイト上でプレビュー」输入客户页 URL，生成带 `preview_ptx_token` 的链接和二维码，在真实站点上强制显示指定版本（`EXP/views/experience/detail/ExperiencePreviewDialog.tsx`、`popupPreviewApi.ts`）。也可以开 Kit 的「检查器」侧栏看命中情况（§3.4）。

**⑦ 发布（公開）**：先过「公開前チェック」：创意是否完整、流量合计是否 100%、是否有对象页面、版本数、是否有目标。其中 **inline 空版本**和 **A/B 没有目标**两项是 error，会拦下发布；其余只是提醒（`EXP/views/experience/detail/publishChecklist.ts:1-14`）。确认文案是「公開すると現在の設定で実際の訪問者に適用され…」（`detail.publishConfirmDesc`）。「予約公開」在 5.0 没有接通（`detail.publishLaterDisabled`）。

**⑧ 运行与看报告**：「データ」tab。5.0 报告分几块（`experience-ja.ts` `report.*`）：
- 最終結果：每个版本的成绩和胜率，横幅写「{{version}} は基準に対して {{uplift}}」；
- パターン別の全体成績；
- 指標の推移；
- **ブロック成績**（按热图区块拆版本成绩，和热图调研文档交叉）；
- ディメンション別成績（页面 / 设备 / 来源 / 访客类型 / 国家 / 用户属性）。

另有 AI 洞察卡（`EXP/views/experience/report/insightApi.ts`）。

**⑨ 结束 / 推全**
- 停止：「公開を停止」→ PAUSE，数据保留（`detail.pauseConfirmDesc`）。
- 推全：4.0 有 `stopOtherVersionTraffic`，只留一个版本、流量设为 100%（`BE/components/engagev4/engagev4.resolver.ts:323`）。5.0 界面没有「推全」按钮。X 里落地页 A/B 的原型画了「晋级闸」，但整页是 mock（`X/views/landing-pages/ab-test/RunningView.tsx:1-7`）。
- 「把赢的版本写回网站源码」这一步 Ptengine 做不到：inline 改动永远是 SDK 在浏览器里叠上去的。**这一点正是 Kumi 页面的结构性优势（§5.1）。**

### 1.4 给谁用
- 日本的 EC / D2C 营销、LPO 担当、代理公司：用 ページ編集 改落地页和商品页的文案、首屏；用 Web接客 做离开挽留、限时优惠、留资；用 リダイレクトテスト 比较新旧 LP。
- 5.0 面向「不会设计实验的人」：一句话说目标，AI 做诊断、假设、版本（`harness.homeTitle`「今日は、何を改善しますか?」）。

---

## 2. 技术链路全图

### 2.0 总图

```
[制作]
  ├ 页面编辑：EXP InlineEditorHost ─chrome.runtime.sendMessage→ Ptengine Kit 后台 ─DNR 去掉 XFO/CSP→ <iframe 客户URL>
  │            Kit content script(agent) 改 DOM ← AI(ptengineAssistant: propose_inline_changes)
  │            → inline-core 生成 selector + change list → toWireFormat(53..58)
  ├ 弹窗：EXP popup-editor(@ptengine/lp-editor) → widgetNodes{html,css,commonStyle}
  └ 老 4.0：window.open(客户URL?ptengine_engage_editor_token=…) → 客户站 SDK 加载 ptx-editor/inject.js（要求已装 SDK）
        │
[保存] BE REST /api/v1/experience(-copilot)/tools/*（5.0）或 GraphQL createEngageV4/updateEngageV4（4.0）
        → MySQL ptx_engage / ptx_engage_version / ptx_engage_creative_terminal(.inline/.popup/.redirect/.code)
        │
[发布] GraphQL publishEngageV4 → status=RUNNING
        ├ 组装 collector 用 JSON → ptx_engage_release（每个实验一行）→ sync_config_tasks
        │     └ 每 5 秒的任务 → Redis Cluster HMSET ptx_config_engage_{sid}[engageId]
        └ INLINE / ADVANCED / REDIRECT：GET PTFENCE /merge/sdk/{sid}/refresh/1 → 每档案一份带配置的 SDK JS（S3 / CDN）
        │
[执行] 客户页 <script js.ptengine.*> （配置已内嵌）
        ├ 防闪烁 html.pt-async-hide（最多 4 秒）
        ├ 内嵌通道：redirect / inline 在客户端随机分流 → localStorage 记住版本 → 渲染
        └ 运行时通道：POST stats.ptengine.*/collect（page 包，带 renderedVersions）→ 响应 content[] = 本页命中的实验
              → 后端(collector)判定 时段 / 人群 / 设备 / 版本 → SDK 渲染 popup / code / 对照组 …
        │
[回收] 同一个 collect 端点：engage 包(view/click/close/submit + engageId/versionId)、track 包（目标事件）
        │
[统计] 5.0：BE /api/v1/data-query scenario experience_abtest_report → Prism → Doris
        4.0：Elasticsearch；胜率：ptx-new-ab-test 服务（贝叶斯，失败时本地 Beta 蒙特卡洛）
        │
[结束] pauseEngageV4（HDEL Redis + 重新合成 SDK）/ stopOtherVersionTraffic（推全）
```

### 2.1 制作：编辑器与插件（详见 §3）
- 5.0 页面编辑完全依赖 **Ptengine Kit 扩展**：扩展删掉目标站的 X-Frame-Options / CSP，让产品页可以 iframe 客户 URL；扩展的 content script 在 iframe 里执行选取和改 DOM。
- 改动用 inline-core 生成 selector，存成 change list。

### 2.2 保存：数据结构
- **主表 `ptx_engage`**（`BE/components/engagev4/engagev4.entity.ts:69-349`）的关键字段：
  - 基本：`profile_id`（sid）、`name`、`status`、`engage_type`、`engage_version`、`base_url`（inline 被编辑的页面）；
  - 投放：`conditions`（URL 规则 JSON）、`target_user_conditions`、`trigger`、`schedule`；
  - 目标与流量：`goal_message`、`traffic_mode`、`enable_ab_test`；
  - 其他：`anti_flicker`、`has_sync`（false 表示库已改、投放端还是旧的）、`context_data`（5.0 的背景 / 假设）、`calculate_confidence` / `calculate_days`（判胜门槛，默认 95% / 7 天）。
- **版本 `ptx_engage_version`**：`name`、`rate`（小数）、`control_group`、`screenshot`（:351-415）。对照组 id 固定为 `{engageId}_control_group`（`BE/migration/1680750535405-Ptx.ts:12`）。
- **分端创意 `ptx_engage_creative_terminal`**：`type`（1=手机、2=PC、4=平板）、`status`，内容放在 `popup` / `sticky_bar` / `inline` / `inlineV2` / `code` / `redirect` / `extra_config` 这几列（:453-527）。
- **其他表**：
  - `ptx_engage_release`：已发布配置，每个实验一行，**没有发布历史，回滚无从谈起**（:562-584）；
  - `ptx_engage_preview`：预览配置；
  - 关联表 `ptx_user_group_engage`、`ptx_goal_engage`。
- **5.0 详情的返回形状**以 `EXP/views/experience/detail/experienceDetailApi.ts:10-140` 的 `ExperienceDetail` 为准，契约源头是 `BE/components/engagev5/contracts.ts`。
- **保存语义**：创意**整表替换**，按 variants 顺序重建版本。少带一个版本就等于删掉它；带上 `versionId` 才能沿用原版本 id，运行中的报告按版本 id 统计（`experienceDetailApi.ts` 中 `updateInlineCreatives` 的注释）。
- **静默丢弃**：后端只放行 inline 类型 53/54/55/56，其他类型直接丢、不报错（`EXP/views/experience/create/inline/assembleInlineApi.ts:17-20`）。

### 2.3 发布：产物、分发、生效延迟（`BE/components/engagev4/engagev4.service.ts`）
1. **校验**：定时结束时间没过、至少一个版本有创意；5.0 INLINE 空版本拒绝发布（:1167-1176、:1356-1388）。
2. **事务内**：
   - 写 `status=RUNNING`、`has_sync=1`；
   - 组装给采集端的 JSON（`buildEngageStructureForCollector`，:2617-2690），字段有 engageId、trafficMode、deviceType、timezone、schedule、conditions、`versions[{versionId, rate, controlGroup, terminals}]`、userGroup、goals；
   - upsert 到 `ptx_engage_release`，再插一条 `sync_config_tasks`。
3. **异步同步 Redis**：每 5 秒轮询一次（要求 `CONFIG_SYNC_SCHEDULER='true'`），执行 `HMSET ptx_config_engage_{sid}`（field = engageId），同时更新 `ptx_config_{sid}.lastUpdateTime`（`BE/common/redis/redis.service.ts:28-29,234-266`；`BE/components/config-sync/config-sync.service.ts:56-148`）。Bandit 模式会初始化 `bandit_state_{engageId}`（Thompson Sampling，:379-408）。
4. **重新合成 SDK**（只对 INLINE / ADVANCED / REDIRECT）：`GET ${PTFENCE_SERVICE_URL}/merge/sdk/{sid}/refresh/1`（`BE/components/pte/pte.service.ts:225-239`）。PT-FENCE 把档案配置替换进 SDK 模板的占位符 `"SDK_DATA_REPLACE_FLAG"`（`SDK/src/hooks/states.ts:48-51`），客户拿到的是「每档案一份、带配置」的 JS。SDK 模板放在 `s3://pte-js-prod/data/template/sdk_v31.js`，`Cache-Control: max-age=300`（`SDK/upload.sh:35-46`）。
5. **生效延迟**：
   - 运行时通道（popup、对照组、code）：Redis 约 5 秒内，每个 PV 实时请求。
   - 内嵌通道（inline、redirect 的抢跑）：取决于 PT-FENCE 多快重新合成，加上客户 JS 的 CDN 缓存。**这两段的源码本地没有**，按 S3 模板 max-age=300 推，至少要算分钟级（Q4）。
6. **暂停 / 回草稿**：删 release 行 → 插一条 DEL 任务 → `HDEL` → 重新合成 SDK（:1455-1467,1497）。

### 2.4 页面端执行（`SDK/`）
- **加载**：
  - 脚本域名是 `js.ptengine.jp|com`（`SDK/src/utils/browser.ts:870-883`），script 标签可以带 `sample-rate`（:926-938）。
  - 构建产物为 IIFE `sdk.js` / `preview.js` / `ptengine-inlineRender.js`（`SDK/build/rollup.config.base.js:56-87`）。
  - **客户贴的追踪代码原文在仓库里找不到**（Q5；Kumi 设计 §14 也记了这个缺口）。
- **启动顺序**：`preInspection`（预览 → 编辑器 → 热图 → URL 排除 → 抽样）→ 防闪烁 → `insight.start`：先判断重定向，要跳就 return；再渲染 inline；再发 page 包；最后跨域、心跳、路由监听（`SDK/src/main.ts:18-70`；`SDK/src/modules/insight.ts:186-221`）。
- **防闪烁**：
  - 生效条件：`hasInline||hasRedirect`，且命中 `pageConditions`。
  - 做法：给 `<html>` 加 class `pt-async-hide`（`opacity:0 !important`），4 秒兜底（`SDK/src/hooks/antiFlicker.ts:21,36-38,149-153`；`constant.ts:54,98`）。
  - 解除时机：inline 渲染完成，或者 page 响应里没有要做的事；真要跳转时不解除（antiFlicker.ts:59-115）。
- **两条配置通道**：
  - **内嵌**：`SdkData.experienceList`（`SDK/src/types.ts:113-125,132-294`），只用于 inline / redirect 抢跑。
  - **运行时**：`POST https://stats.ptengine.*/collect`，请求体带 `renderedVersions`，响应 `content: ExperienceType[]` 是本页命中的实验（`SDK/src/modules/api.ts:422-426,484-495,591`）。
- **匹配**：
  - 端上只判断 URL 条件：`ALL`、`==`、`[()]`、`![()]`、`[(`、`)]`、`Rex`，去掉 www 和结尾斜杠；条件内是「且」，campaign 之间是「或」（antiFlicker.ts:117-258）。
  - **时段、人群、UTM / 来源、按天频次的判断在端上找不到，判定在 collector**（`SDK/src/modules/experience/experience.ts:67-68` 注释写明设备由后端判断）。
  - **风险**：inline / redirect 走内嵌列表时只判了 URL（`SDK/src/hooks/inline.ts:26`；`redirect.ts:192`）。PT-FENCE 有没有预先按时段、人群过滤，不可知（Q6）。
- **分流**：
  - `Math.random()*100` 落在按 rate 累加的区间里，**不是哈希**（`SDK/src/utils/number.ts:27-43`）。
  - 结果写进 localStorage `PTX_SID_{sid}:exp:versions`，最多 256 条（`SDK/src/modules/experience/render.util.ts:530-588`），随 page 包上报，后端 `selectVersionForEngage` 据此保持一致（`redirect.ts:344-351`）。
  - **一致性完全依赖 localStorage**：换浏览器或清存储会重新分。对照组也落库，保证分桶对称（`redirect.ts:440-458`）。
  - 重定向按列表顺序，命中第一个就停（:162-203）。其他冲突的优先级在代码里没找到。
- **渲染**：
  - **popup**：编辑器预编译好的 `widgetNodes{html,css,commonStyle}`，有 commonStyle 时渲染进 `<pt-experience>` 的 Shadow DOM（`SDK/src/modules/experience/popup/popup.ts:81`；`popupRender.ts:408-441`）。
  - **inline**：
    - 6 类改动（`types.ts:562-741`），用 `querySelector` 定位，找不到再去 Shadow DOM 里找；
    - 找不到元素时每 200ms 重试，最长 2 分钟；
    - 被页面覆盖后用 setInterval 守护，重新应用（`SDK/src/modules/experience/inline/inline.ts:92-115,208-223`；`observer.ts:51-72`）；
    - 不能改 BODY。
  - **redirect**：三种方式（`==` / REPLACE / PARAM_APPEND），先发 redirect 包，再 `location.replace`；目标等于当前页时不跳，防死循环（`SDK/src/hooks/redirect.ts:75-111,148-150,475-497`）。
  - **code**：用 `new Function` 或 `<script>` 执行（`SDK/src/modules/experience/code/code.ts:71,97`）。**在严格 CSP 下会失效。**
- **SPA**：劫持 `pushState` / `replaceState`，加上 popstate；200ms 防抖 → 卸载已渲染内容 → 重新判断重定向 → 重跑 inline → 发 vpv 包（`SDK/src/hooks/onpopstate.ts:120-180`；`insight.ts:44-52`）。
- **预览 / 编辑器入口**：
  - 预览：`preview_ptx_token` 加 `pt_sid` → `GET {PTX_BACKEND}/preview/config?key=`，直接渲染那个版本，不分流、不发包（`SDK/src/hooks/ptxPreview.ts:15-47`；`SDK/src/modules/experience/preview/preview.ts:62-99`）。
  - 老编辑器：`ptengine_engage_editor_token` 或 `window.name=ptengine_campaign_editor*` 时加载 `//{EDITOR}/inject.js`（`SDK/src/hooks/ptxEditor.ts:29-81`）。

### 2.5 数据回收
- 和热图、PV 走**同一个 collect 端点**，用 `type` 区分（`SDK/src/modules/api.ts:422-426`）。
- **engage 包**：`engageId, engageVersionId, engageAction(view|click|close|submit), properties{creativeId, creativeType}`（`types.ts:1101-1120`）。曝光要排在 page 包后面发，切页就丢（`api.ts:1112-1132`）。
- **目标**：端上只发 track 事件（`window.ptengine.track(eventName, props)`，`SDK/src/modules/ptengine.ts:242-262`），归因在后端。
- 可以同时发 GA4 事件 `pt_experience_impression/click/close`（`SDK/src/modules/integration.ts:288-340`）。

### 2.6 统计
- **5.0 数据源**：`POST /api/v1/data-query`，带 `{profile_id, scenario, params}`。scenario 有三个：
  - `experience_abtest_report`（`valueFormat:'raw'`）；
  - `experience_report`（dimension visitPage）；
  - `page_block_metrics`（按版本拆的区块成绩）。
  - 鉴权要求档案开了 **ptengineV5 灰度**（`EXP/views/experience/report/abtest/api/abtestScenarioApi.ts:1-13,63`）。
  - 后端经 Prism 查 Doris（`BE/components/ai-platform/data-query/services/experience-orchestrator.service.ts:63,100`）。
  - 另有汇总接口 `POST /api/v1/experience/report`（`EXP/views/experience/report/reportApi.ts`）。
- **4.0 数据源**：Elasticsearch `ptengine_{sid 前 2 位}_alias`（`BE/common/elasticsearch/elasticsearch.service.ts:217-220`）。
- **uplift** = (版本 − 基线) / 基线（`BE/components/engagev4/engagev4-es.service.ts:366-371`）。
- **显著性（贝叶斯，没有 p 值）**：
  - 主路径：外部服务 `${PTX_NEW_AB_TEST_URL}/api/abtest/result`，返回 probabilityToBeBest 和 95% / 50% 可信区间（`BE/common/ab-test/ab-test-calculation.service.ts:28`；`report.service.ts:1092-1290`）。
  - 本地兜底：Beta(成功+1, 失败+1)，蒙特卡洛抽 5000 次（`BE/components/engagev4/engagev4-calculate-ab-test.service.ts:20-41,145-209`）。
- **样本门槛与判胜**：
  - 表示UU 不到 100 的版本不显示胜率（`EXP/views/experience/report/abtest/utils/metrics.ts:245`）；
  - 判胜需要同时满足：胜率 ≥ 设定值（默认 95%）、每个版本表示UU ≥ 100、每个版本目标达成 ≥ 30、天数 ≥ 最小测试天数（默认 7）（`EXP/views/experience/report/abtest/utils/winnerRule.ts:1-30`；`BE/…/report.service.ts:1373-1403`；4.0 文案 `BASE/static/i18n/i18n-ja.json:352`）。
  - 5.0 汇总接口的口径更松：主目标上胜率最高的非对照版本就算胜者（`experience-report-wrapper.service.ts:43-65`）。**两个口径不一致**，Kumi 要选前端那套严格的（Q9）。
- **AI 洞察**：`POST /agent/mastra/experience-insight/generate`（`EXP/views/experience/report/insightApi.ts`）。

### 2.7 与热图的交点（引用热图调研文档）
- 报告里的「ブロック成績」用热图区块配置（`page_block_metrics`，每个版本用自己的区块配置），没配区块时引导去热图里配（`experience-ja.ts` `report.blocks.noConfigGuide`）。
- AI 创建时的分析画布读热图区块，生成 `<page-model>`（`X/stores/pageModel.ts`）。区块怎么定义、怎么采集，以热图调研文档为准。

### 2.8 AI 能力（`MS/`、`X/`）
- **真正在跑的是 `ptengineAssistant`**，不是 `VITE_EXPERIENCE_AGENT_ID=experience` 那个老 agent（`MS/src/mastra/api/agent-chat/mounts.ts:40-43`；`X/components/chat/utils/agent-config.ts:76`）。
- **相关工具**（`MS/src/mastra/agents/ptengine-assistant/index.ts:777-791`）：`presentHypotheses`、`focusPage`、`inspectBlocks`、`expandPageBlocks`、`saveExperience`、`presentExperienceCard`、`readExperience`、`proposeInlineChanges`、`manageVersions`、`proposeCustomCode`、`openInlineEditor`、`revertInlineChanges`、`generate-image`。
- **相关 skills**：ab-test-analysis、inline-edit、experience-hypothesis-design、experience-creative-design、lp-perception-audit（:218,230-233）。
- **写操作的边界**：
  - `saveExperience` 直接写库，**只建或改 DRAFT**（`MS/src/mastra/tools/save-experience.ts:1097`），没有审批卡；
  - **发布只能由人在界面上点**（ptengine-assistant/index.ts:430）；
  - inline 改动只落到画布，由人保存（:125）。
  - 在 V2 里，experience 的 publish / schedule 标了 `publicFacing`，**永不自动确认**（`IAM/src/v2/handlers/experience/experience-publish.ts:127-172`；`IAM/src/v2/framework/agent-policy.ts:236-254`）。
- **AI 回写的 8 种操作**：EDIT_TEXT / CHANGE_STYLE / INSERT_ELEMENT / MOVE_ELEMENT / DELETE_ELEMENT / CHANGE_IMAGE / SET_LINK / EDIT_HTML，过闸后变成 change。作用域两档：选中元素时最多 30 项，整页最多 60 项（`IE/kernel/ai/aiInlineApply.d.ts:16`；IE README）。
- **独立 AI 接口**：`/hypotheses/generate`（experience-planner 出 3–5 条假设）、`/experience-inline/generate`、`/experience-insight/generate`。**前两个在 x 里没有调用方**。
- **AI 生成配置**：backend 的 `generate_audience / generate_page / generate_goal / generate_trigger` 转发到 Cerebralink（`BE/components/ai-platform/experience-copilot/experience-copilot.controller.ts:18-59`）。

### 2.9 本地没有源码、未读到的部分（如实标出）
- **PT-FENCE（ptx-go-fence）**：按档案合成 SDK、CDN 路径与刷新。
- **collector（`engage.go`）**：服务端的匹配、人群、时段、版本选择。`EXP/views/experience/config/urlMatch.ts` 的注释提到它，`SDK/fixtures/redirect-target-parity.json` 是和它对拍用的数据。
- **ptx-new-ab-test**：贝叶斯服务本体。
- **Prism / Doris** 的 scenario 定义。

在 `~/Documents`、`~/Downloads` 全目录用 find 搜过，都没有。这些问题统一列进 §6.3。

---

## 3. 插件 / SDK 的作用与边界

### 3.1 Ptengine Kit 扩展到底做了什么
- **画布 = 直接 iframe 客户 URL**：不走代理、不带 token；`name="ptengine_canvas&<sessionId>&<device>&<zoom>"`（`IE/kernel/CanvasFrame.js:5-11`；`IC/protocol/index.js:217-219`）。
- **让 iframe 能加载**：画布打开时，扩展按 tab、按目标域名装一组会话级 declarativeNetRequest 规则，删掉 XFO / CSP / COOP / COEP / CORP，还能改 UA（`KIT/src/canvas/dnrRules.ts:87-95,262-328`；`KIT/src/entries/background/canvasEndpoint.ts:303-407`）。
- **在 iframe 里干活**：content script `canvas/agent.ts`（所有 frame、`document_start`，只认 `ptengine_canvas` 名字的子 frame）负责选取、读 DOM 树、应用和撤销改动、截图（`KIT/src/manifest.ts:36-73`）。
- **通信**：产品页用 `chrome.runtime.sendMessage(extId)` 加长连接 Port，协议是 `PTX_CANVAS` v12，27 条转发命令（`IC/protocol/index.d.ts:118-146,166-176,238,260`；`IE/kernel/useCanvasBridge.js:17-41`）。扩展 id 由扩展写在白名单页面的 `<html data-ptengine-kit-id>` 上（`KIT/src/manifest.ts:240-245`）。
- **白名单**：`externally_connectable` 只放行 ptengine.jp / .com、dev.ptmind.cn 和三个 experience 子应用域名（`KIT/src/manifest.ts:124-134`）。**Kumi 的域名不在里面。**
- **检查器（侧栏）**：在页面里设 `__pt_inspectorMode`，SDK 用 postMessage 上报命中、未命中和中断原因（`KIT/…/preview/usePreview.ts:43-47,271-317`；`SDK/src/modules/inspector.ts:43-79`）。只做检查，不做编辑。
- **安全问题（要转给 Ptengine 团队）**：静态规则 `public/rule/rules.json` 第 2 条对**所有** http 开头的 GET 主 frame / 子 frame 都删 CSP 和 XFO，不分站点（`KIT/public/rule/rules.json:20-37`，本文作者已逐行核对）。装了 Kit 的用户逛任何网站，CSP 都被剥掉了（Q12）。

### 3.2 没有插件时能做什么
| 能做 | 不能做 |
|---|---|
| 弹窗类实验的创建与编辑（产品内编辑器，不碰客户站） | 任何 inline 页面改动：手动编辑、AI 改页面、分析画布，都会被 `NO_EXTENSION` 拦下，整块换成「安装 Ptengine Kit」引导卡（`EXP/views/experience/create/blank/CanvasPluginGuide.tsx`；`gateHint.ts:18-22`） |
| 配投放、发布、预览链接（预览靠 SDK 执行，不需要扩展） | 检查器 |
| 读报告 | 5.0 的 redirect（不是缺插件，是根本没接通） |

老 4.0 的编辑器是靠客户站 SDK 注入的（`BASE/views/editor/ExperienceInlineEditor.vue:66-128`：`window.open(客户URL?ptengine_engage_editor_token=…)`，窗口名 `ptengine_campaign_editor&sid`，`BASE/../../config/base.config.ts:15,17`），不需要插件，但要求客户站已经装好 SDK，而且站点允许在页面里注入编辑器。5.0 里有这套的移植代码，但**没有人引用，是死代码**（`EXP/views/experience/create/editors/inline-bridge/useInlineEditor.ts`）。

### 3.3 Kumi 落地页：不需要插件
理由逐条对上实现：
1. **SDK 只认 `selector`**，执行就是 `querySelector`（`SDK/src/modules/experience/inline/textChange.ts:54,135`；`IC/selector/index.d.ts:136-149`）。Kumi 发布产物里**保留了 `data-pt-id`**：lp-editor-core 导出时只剥 `data-pt-name / -description / -image-prompt / -placeholder` 这几项（`KUMI/node_modules/@ptengine/lp-editor-core/dist/index.js:3142-3147`）。所以 `[data-pt-id="x"]` 就是稳定、唯一的 selector，比 `buildRobustSelector` 的启发式更稳；那个启发式的稳定属性表里本来也没有 `data-pt-id`（`IC/selector/index.js:144`）。
2. **改动格式是公开的 npm 契约**：直接构造明文 `InlineChange`，只用 53/54/55/56，即样式 / 内容（replace / insert / append / before / after）/ 属性 / 移动。再用 `@ptengine/inline-core/change-format` 的 `toWireFormat` 转成数值形态（`IC/types-*.d.ts:27-194`）。写进 `update_experience_creatives` 的 `inlineVariants[].changes`（或 `changesByDevice`）即可。
3. **Kumi 本来就有编辑器和画布**（v4 编辑器 lp-editor，同一个 DOM 模型），**不用在客户页上「找元素」**：版本 B 就是 Kumi 文档的另一份修订，和对照组按 `data-pt-id` 做差分就得到改动清单。`@ptengine/inline-editor` 的传输层写死了 `chrome.runtime.sendMessage`，没有同源模式（`IE/kernel/useCanvasBridge.js:14-31`），也就不该复用它。
4. **前提**（Kumi 要补的，见 §5.1）：
   - 发布页面上要有 Ptengine SDK，放在 `<head>` 里、同步加载，这样防闪烁才有效；
   - 页面域名要能对应到某个 Ptengine 档案（sid）；
   - **Kumi 托管页（`/s/:slug`）当前的 CSP 会挡掉 SDK**：`script-src` 只放行内联哈希和 Kumi 源，`connect-src` 只放行 Kumi 源，而且有 `sandbox` 不带 `allow-same-origin`，页面是不透明源，**localStorage 和 cookie 都不能用**，SDK 没法记住访客分到的版本（`KUMI/server/landing-pages/hosting.ts:76-90`）。
   - 边缘发布（独立域名的静态站点）不设 CSP，可以用（`KUMI/server/landing-pages/publish.ts:44-62`；`KUMI/server/engine/cloudflare-publish.ts` 里没有 CSP 头）。
   - 结论：**第一期只支持边缘发布的页面。** 托管页要支持，就得给托管页一个独立的公开域名，才能放开 `allow-same-origin`；这件事记进上线清单。

### 3.4 客户自有站点
- **页面直接编辑**：只能走 Ptengine Kit + Ptengine 编辑器。Kumi 在客户站上重做一个画布，就等于再造一个扩展，不划算，也和「不重做 Ptengine 已有能力」相悖。
- **弹窗 / 吸底条**：不需要插件。HTML/CSS 由 Kumi 的 Agent 或 Ptengine 的 `generate_creative` 生成，用 `assemble_experience` 的 `creatives` 落库。
- **Agent 直接生成 inline 改动**（不开画布）：技术上可以（`proposeInlineChanges` 的产物就是 change），但 selector 要在真实 DOM 上校验唯一性；不开画布就是盲改，Ptengine 自己也要求「人在编辑器里保存」。**Kumi 不做盲改**：客户站的 inline 一律深链进 Ptengine 编辑器（`/:sid/experience/:id/edit`，`X/utils/route-module.ts:131-173`）。

---

## 4. 可代理的接口清单

经 Kumi 设计 §14 的 Ptengine 代理转发（`/api/ptengine/graphql`、`/api/ptengine/rest/*`）。请求头带 `Authorization: Bearer <JWT>`、`sid`、`uid`、`ts`（`ts` 被后端当作同步任务的排序号，`BE/components/config-sync/config-sync.service.ts:286-288`，**代理必须透传或者自己生成**）。

### 4.1 读
| 接口 | 用途 | 量 / 备注 | 出处 |
|---|---|---|---|
| GQL `queryHarnessExperienceList(profileId)` | 5.0 实验列表（带 goals、tags、createBy、screenshot） | 轻量，单表 | `EXP/api/experience.ts:97`；`BE/components/engagev4/list/engagev4-list.resolver.ts:42` |
| GQL `queryEngageV4ConfigList(profileId, engageVersionScope)` | 4.0 列表 | 老档案量大 | 同上 :19 |
| REST `GET /api/v1/experience/experience/:id` | 5.0 详情（`ExperienceDetail`） | `@SkipAuthentication`，只比对请求头 sid（见风险） | `BE/components/engagev5/engagev5.controller.ts:14-22,56` |
| GQL `getEngageV4(id)` 的 `calculateConfidence`、`calculateDays` | 判胜门槛 | — | `EXP/api/experience.ts:112` |
| REST `POST /api/v1/data-query`，scenario 为 `experience_abtest_report` / `experience_report` / `page_block_metrics` | 报告明细 | **大数据量**；要求档案开 ptengineV5 灰度 | `EXP/…/report/abtest/api/abtestScenarioApi.ts` |
| REST `POST /api/v1/experience/report` | 报告汇总（bestVersion、lifecycle） | 判胜口径松（§2.6） | `EXP/…/report/reportApi.ts` |
| GQL `getEngageV4MetricsReport / CurveData / InsightReport / MultiVersion… / GoalsReport` | 4.0 报告 | 大数据量（ES） | `BE/…/report/engagev4-report.resolver.ts:22-79` |
| 目标 / 转化列表、分群列表 | 选目标、选受众 | — | `EXP/api/conversion.ts`、`EXP/api/user-group.ts` |

### 4.2 写（**全部影响真实访客或真实数据，都走 Kumi 确认卡**；只改草稿的可以按「低风险」处理，见 §5.4）
| 接口 | 用途 | 风险级 | 出处 |
|---|---|---|---|
| REST `POST …/assemble_experience`（加 `GET …/assemble_experience/status`，带幂等键） | 建 5.0 草稿（popup creatives 或 inlineVariants，1–4 个版本） | 草稿 | `BE/components/engagev5/engagev5.controller.ts:31,50`；`contracts.ts:285-330` |
| REST `POST …/update_experience` | 改配置：名称、背景、假设、URL 规则、受众、目标、防闪烁 | 草稿；运行中改了会置 `hasSync=false`，要再「公開」才生效 | `EXP/…/detail/experienceDetailApi.ts:209-266` |
| REST `POST …/update_experience_creatives` | 改创意，**整表替换** | 同上 | 同上 :267-340 |
| REST `POST …/update_experience_rates` | 改流量比例（只保存，发布时生效） | 同上 | 同上 :141-190 |
| REST `POST …/preview_inline_version`；GQL `previewKey` | 签发预览 key（`v4-<uuid>`） | 无副作用 | 同上 :417-462；`EXP/…/detail/popupPreviewApi.ts` |
| GQL `publishEngageV4(id)` | 发布 / 重新发布 | **高：对真实访客生效** | `EXP/api/experience.ts:127`；`BE/…/engagev4.resolver.ts:162` |
| GQL `pauseEngageV4(id)` | 停止发布 | 高 | `EXP/api/experience.ts:138` |
| GQL `stopOtherVersionTraffic` | 推全（只留一个版本，100%） | 高 | `BE/…/engagev4.resolver.ts:323` |
| GQL `copyEngageV4`、`deleteEngageV4` | 复制 / 删除 | 中（删除不可逆） | `EXP/api/experience.ts:155,166` |
| GQL `createEngageV4` / `updateEngageV4(gzipBase64Input)` | 4.0 的全量建 / 改（**redirect 只能走这条**） | 高；入参是 gzip 再 base64 | `BE/…/engagev4.resolver.ts:43,258-276` |

### 4.3 流式
- `agent/ptx-assistant/*`、`agent/mastra/*` 是 SSE，透传到 Mastra（`BE/components/ptx-assistant-ai/ptx-assistant-ai.controller.ts:116-133`）。**Kumi 不接 Ptengine 的 agent**：Kumi 有自己的 Agent，只调上面这些确定性接口。

### 4.4 需要 IAM 的
- Experience 接口**不经 IAM 转发**，全部在 backend 本地实现（`BE/components/acl-gateway/acl-proxy-operations.ts` 里搜不到 engage）。
- 只有 V2 资产接口（`/v2/assets/:id/actions/publish` 等）在 IAM，但 V2 的投放侧没建（§1.1）。
- 第一期只接 backend。

### 4.5 安全事实（代理必须自己兜住）
- 5.0 REST 用 `@SkipAuthentication`，信任请求头里的 sid / uid / authorization（`BE/components/engagev5/engagev5.controller.ts:14-19`，已核对）；报告接口同样如此。
- GraphQL 的 `getEngageV4` / `publishEngageV4` / `updateEngageV4` 按 id 取实体，**不比对 sid**（`BE/components/engagev4/engagev4.service.ts:271-285,1158,1705`）。
- **Kumi 侧必须做两道校验**：
  1. sid 在本登录的档案列表里（§14 已有）；
  2. **实验 id 属于该 sid**：先用列表或详情确认归属再写，并在 Kumi 资产里记下 `(sid, experienceId)`，以资产记录为准。

### 4.6 Kumi 侧要补的
1. §14 的代理本身（本 worktree 里还没实现：`grep api/ptengine` 无结果）。
2. 头部透传：`ts`、`traceId`、`ptengine-page-path`。
3. 发布页注入 Ptengine SDK 片段，要知道片段格式（Q5），以及页面域名和档案的绑定。
4. 用 `toWireFormat` 生成改动清单，需要引入 npm 包 `@ptengine/inline-core`（公开 npm，`IC/package.json`）。
5. 报告读取 + 判胜规则（照 `winnerRule.ts` 那套严格口径）。

---

## 5. Kumi 原生化方案（分层）

### 5.1 Kumi 落地页上的 A/B 与个性化（第一优先）

**和企划「两个版本」的关系**：企划 §5.4-4 把「做成页面时出两个版本（同一构成、两套核心文案）」记成了后续项（`KUMI/docs/LAUNCH-CHECKLIST.md:137`）。**它不该是 Kumi 自己的分流功能，而应是 Experience 的一个入口**：企划的诉求轴、核心文案候选就是天然的假设和版本，「做成两个版本」= 建一个 Ptengine 实验草稿，对照组是页面本身，版本 B 是另一套核心文案。

**做法**
1. **版本 = Kumi 页面的「实验版本」**：在落地页编辑器里「复制当前页为版本 B」，人或 AI 只改要测的块。版本存为同一资产下的修订分支，不另建页面。理由是 Ptengine 的 A/B 原型「物化成多张新页」得到的是互不相干的页（`X/views/landing-pages/ab-test/LandingPageABTestPage.tsx:300-330`），统计和推全都接不上。
2. **差分 → 改动清单**：按 `data-pt-id` 对比对照组与版本 B。
   - 某块内容不同 → `elementContent`，mode=replace，替换整块的 outerHTML；
   - 新块 → `elementContent`，按 before / after 插到邻居的 `data-pt-id` 旁；
   - 删块 → `elementStyle display:none`；
   - 移动 → `elementMove`。
   - 只用 53–56 这四类，selector 一律写 `[data-pt-id="…"]`，`identifier` 写同一个值。
   - 一个块整体替换比逐属性 diff 稳得多。SDK 的守护和重试机制对整块替换同样适用。
3. **CSS、脚本、图片要一起发**（关键坑）：Kumi 按页面实际用到的 class 编译 Tailwind，版本 B 新用的 class 在对照组的成品 CSS 里不存在；版本 B 新用的图片，对照组发布时也不会带上。**解决办法**：页面挂着运行中或草稿实验时，发布按「对照组 + 全部版本」的并集编译 CSS、收集图片和组件脚本（`KUMI/server/landing-pages/compile.ts` 的 `finalizeHtml` / `mediaFiles`）。版本的改动里只放 HTML，不放 CSS。信标的 `trackKeys` 白名单也要取并集。
4. **注入 SDK**：发布时在 `<head>` 最前面同步注入该档案的 Ptengine 标签，再加上 Kumi 信标。防闪烁默认开启，因为标签是 Kumi 自己放在 head 里的，满足 `cfgAntiFlickerCaveat` 的前提。只支持边缘发布的页面（§3.3）。
5. **目标**：
   - Kumi 页面的转化（Kumi 表单提交、带 `data-pt-track` 的点击）现在只进 Kumi 信标。
   - 发布时让信标脚本在 `window.ptengine` 存在时**同时**调用 `ptengine.track(name)`（`SDK/src/modules/ptengine.ts:242`）。
   - 在 Ptengine 侧按这个事件建或绑定一个目标（`generate_goal`，或选已有转化），写进实验的 `goalBindings`。
   - 这样 Ptengine 的贝叶斯胜率算的就是 Kumi 页面的真实转化。
6. **装配**：`assemble_experience`（inlineVariants、`inlineBaseUrl` = 页面对外地址、page.when = 对外地址的「完全一致」规则、hasControl、context 里放背景 / 假设 / `createdVia:'kumi'`、幂等键 = Kumi 资产 id + 版本修订号）→ 草稿。
7. **发布 / 停止 / 改流量**：走确认卡（§5.4）→ `publishEngageV4` 等。
8. **结论回到页面（Kumi 独有的推全）**：判出胜者后，「采用版本 B」= **把版本 B 写成页面的一笔新修订并重新发布**，同时停掉实验，或者先 `stopOtherVersionTraffic` 过渡。这样页面源码本身就是赢的那一版，不再依赖 SDK 在浏览器里叠改动：没有闪烁、对 SEO 友好。Ptengine 对客户站做不到这一步（§1.3 ⑨）。
9. **个性化**（按受众显示不同版本，不做 A/B）：同一机制，用单版本加受众条件（`audienceConditions`），对照组流量设为 0 或者不启用 AB（`enableABTest=false`）。第二期再做。

**整页不同的「两个版本」**（不同构成、不同布局）：
- 块级替换照样能做（整块替换就是整页替换），只是改动清单会很大，防闪烁期间页面整体隐藏。
- 真正干净的做法是 **REDIRECT**：两张 Kumi 页，SDK 在 A 页上跳到 B 页。但 5.0 装配接口不支持 redirect，只能走 4.0 的 `createEngageV4`，而那样建出来的实验不在 5.0 列表里（Q2）。
- 第一期用块级替换覆盖「同构成两套文案」，整页重排的情况放到第三期。

### 5.2 客户自有站点的 Experience
| 场景 | Kumi 怎么做 | 不做 |
|---|---|---|
| 弹窗 / 吸底条（Web接客） | Agent 按企划 / 本体（库存、季节导向、热点）生成弹窗 HTML/CSS（复用 Kumi 落地页组件与设计规范）→ `assemble_experience(creatives)` 草稿 → 预览链接 → 确认卡发布。**不需要插件** | 不在 Kumi 重做 Ptengine 的弹窗编辑器；要细改时深链到 Ptengine 弹窗编辑器 |
| 页面直接编辑 | Agent 提出假设和方案（带页面区块证据）→ 建 inline 空壳草稿（`assemble_experience`，只带 brief / page / goal）→ **深链进 Ptengine 编辑器**（需要 Kit），由人或 Ptengine AI 在画布上完成 | 不做客户站画布、不做盲改 |
| 读报告、停、推全、改流量 | Kumi 原生（代理 + 确认卡） | — |
| 嵌入 Ptengine 界面 | 不嵌 iframe。Experience 子应用依赖宿主协议，扩展白名单也不含 Kumi 域名（§3.1） | — |

### 5.3 Experience 作为资产 / 本体对象
- **资产**：一条 Ptengine 实验 = Kumi 资产（类型 `ptengine_experience`，记 `sid`、`experienceId`、来源页面资产 id、来源企划 id）。用已有资产类型与可见范围，不另起表。Kumi 页面的「实验版本」挂在页面资产的修订里。
- **本体对象**（与 Ptengine V2 的模型同形，便于以后切过去：`pacl_experience` / `variant` / `goal` / `segment`，`IAM/docs/…/2026-10-29-ptengine-ai-assets-design.md:72-90`）：
  - 「实验」：名称、类型（页面编辑 / 弹窗 / 重定向）、状态、背景、假设、开始和结束时间、主目标、判胜门槛、所属页面 / 企划；
  - 「实验版本」：名称、流量、是否对照、改动摘要（人话：「首屏标语 旧 → 新」）、截图；
  - 「实验日成绩」：日期 × 版本 × 目标，记曝光人数、达成人数、达成率、提升、胜率。由可恢复定时任务从 data-query 拉取，和「落地页日数据」写入方式一致（`KUMI/server/landing-pages/beacon.ts` 文件头）；
  - 关系：实验 → 页面 / 企划 / 受众（分群）/ 目标。
- **回流成 AI 上下文**：
  - 结束的实验自动生成一条背景记录（「在 X 页把首屏从『价格』诉求换成『信赖』诉求，胜率 97%，达成率 +12%」），挂到页面、企划、诉求轴上；
  - 后续企划的诉求设计、落地页 AI 会话、Agent 提假设时，都按页面或商品检索这些记录。这正是「资产回流」那一环，Ptengine 目前没有（它的实验结果只在报告里）。

### 5.4 Agent 能做什么
**流程**：
1. 企划（诉求轴、候选文案）、落地页数据（Kumi 信标与本体）、热图洞察（见热图调研文档，区块成绩和注意力）→ **提假设**（复用 Kumi 的提案 → 采用机制）；
2. → **生成版本**：Kumi 页面直接改修订；客户站的弹窗出 HTML；
3. → **建实验草稿** → 出预览链接让人看；
4. → **发布**（确认卡）→ **定时读结果**（规则和自动化里的「实验达到判胜条件」提醒）→ **推全 / 停止**（确认卡）→ **写回本体**。

**工具**（加进 Kumi 已有的工具体系，不另起概念）：
- 只读：`ptengine_query`（已在 §14 规划）覆盖列表、详情、报告；
- 写：作为本体动作（standard actions），复用 `kumi_list_actions` / `kumi_run_action` 与确认卡。

**确认卡分级**
| 动作 | 确认 |
|---|---|
| 建草稿、改草稿配置 / 创意 / 流量、签预览 key、复制 | 不影响访客。照 Ptengine 的做法可以直接执行，执行后在会话里给可撤回提示 |
| 发布 / 重新发布、停止、推全（`stopOtherVersionTraffic`）、运行中改流量后的重新发布、Kumi 页面「采用版本 B」重新发布页面 | **必须确认卡**，Agent 永远不能自动确认（对齐 Ptengine 的 `publicFacing`） |
| 删除实验 | 必须确认卡（不可逆） |

**为什么建草稿也要放在 Kumi 的资产记录里**：后端按 id 写、不比对 sid（§4.5）。Kumi 要拿自己的资产记录来认归属，防止 Agent 改到别的档案的实验。

### 5.5 明确不在 Kumi 重做（直接复用 Ptengine）
- 页面端执行：SDK、防闪烁、分流、SPA、触发器、频次、Shadow DOM 渲染。
- 配置分发：Redis、PT-FENCE、CDN。
- 采集、目标归因、受众（分群）求值（collector）。
- 统计：贝叶斯胜率、可信区间、报告查询（ptx-new-ab-test、Prism / Doris）。
- 客户站的可视化页面编辑器、Ptengine Kit 扩展、检查器。
- Ptengine 的弹窗编辑器。Kumi 只生成 HTML，细改深链过去。
- Kumi 信标**不扩展成第二套 A/B 统计**：信标只管页面级总数，版本级归因以 Ptengine 为准。

---

## 6. 依赖、风险、工程量、要问的问题

### 6.1 依赖
- §14 Ptengine 代理与登录（前置，还没实现）。
- Ptengine 档案 ↔ Kumi 页面域名的绑定，以及 SDK 片段格式。
- 边缘发布（独立域名），托管页暂不支持。
- npm `@ptengine/inline-core`（change-format）。版本要和 Ptengine 线上 SDK 能吃的格式对齐（Q8）。
- 测试环境 `devxbackend.ptengine.cn` 上要有开了 ptengineV5 灰度的档案（报告 scenario 需要）。

### 6.2 风险
| 风险 | 影响 | 应对 |
|---|---|---|
| 内嵌通道只判 URL，PT-FENCE 是否按时段 / 人群过滤未知（§2.4） | inline 实验可能投给不在受众里的人 | Q6；第一期 Kumi 页面的实验不加受众（全员 A/B），个性化等确认之后再做 |
| 分流靠 `Math.random` + localStorage | 跨设备、清存储会重新分；样本有少量污染 | 接受（与 Ptengine 线上一致），在报告说明里写明 |
| 防闪烁整页 `opacity:0` 最长 4 秒 | 影响 LCP、首屏体验 | 只在挂着实验的页面注入；实验结束就「写回页面」并撤掉 SDK 改动 |
| 生效延迟（PT-FENCE + CDN）不明 | 发布后「看不到效果」 | 发布后给预览链接，用预览验证；Q4 |
| 后端越权（按 id 不比对 sid；5.0 REST 跳过认证） | 代理被滥用时能改别人的实验 | §4.5 的两道校验；转告 Ptengine 团队（Q11） |
| Kit 的全局 CSP 剥离规则 | 编辑用户的浏览器安全被削弱 | 转告（Q12）。Kumi 方案不要求用户装 Kit（客户站 inline 除外） |
| V2 资产化后 5.0 接口可能被替代 | 接口要迁 | 本体和资产形状照 V2 定；接口层集中在一个适配器里（Q1） |
| 判胜口径两套（§2.6） | 胜者结论不一致 | 用前端严格口径；Q9 |
| 后端 inline 白名单之外的类型被静默丢弃 | 改动消失 | 只产出 53–56；保存后回读详情，校验改动条数 |
| 托管页 CSP sandbox 不能跑 SDK | 托管页不能做实验 | 第一期界面明确「需要先用自己的域名发布」；托管页独立域名记进上线清单 |

### 6.3 要问 Ptengine 团队的问题
1. **Q1**：Kumi 接 5.0（backend `experience-copilot/tools` + GraphQL）还是等 V2（iam `/v2` experience）？V2 的投放侧什么时候建？5.0 接口打算保留多久？
2. **Q2**：5.0 什么时候支持 REDIRECT 装配？用 4.0 `createEngageV4` 建 redirect、但 `engage_version='5.0'`，可以吗？
3. **Q3**：Kumi 用服务端代理调这些接口时，`ts`、`traceId` 怎么带？有没有面向内部服务的正式凭据（`CROSS_SERVICE_AUTH_TOKEN` / runtime delegation），用来代替用户 JWT？
4. **Q4**：PT-FENCE 合成 SDK 之后，客户 JS 的 CDN 地址、缓存时长、刷新方式是什么？从发布到 inline 生效的典型延迟是多少？
5. **Q5**：追踪代码的标准片段（按 sid 的 URL 格式）、有没有读取接口？同一档案能不能覆盖多个域名（Kumi 边缘域名、客户自有域名）？
6. **Q6**：内嵌的 `experienceList` 有没有被 PT-FENCE 按 schedule / 受众 / 设备预先过滤？collector 的判定顺序和冲突优先级是什么？
7. **Q7**：同一页面同时有多个 inline 实验时，冲突怎么处理？
8. **Q8**：inline change list 的数值格式（53–58）在 SDK 端的兼容承诺；`elementContent` 的 replace 整块 outerHTML 有没有大小限制（`ptx_engage_creative_terminal.inline` 列类型、collector 包大小）？
9. **Q9**：5.0 汇总接口和前端判胜规则口径不一致，以哪个为准？`calculate_confidence` / `calculate_days` 在 5.0 能不能改？
10. **Q10**：data-query 的 ptengineV5 灰度是按档案开的吗？Kumi 用户的档案怎么开？
11. **Q11**：转告：`publishEngageV4` / `updateEngageV4` / `getEngageV4` 按 id 取实体，不比对 sid；5.0 REST 和报告接口 `@SkipAuthentication`。
12. **Q12**：转告：Kit 的 `rules.json` 第 2 条对所有站点删 CSP / XFO；画布已经有会话级规则，这条全局规则是否还需要？
13. **Q13**：`stopOtherVersionTraffic` 在 5.0 实验上能不能用？有没有「结束实验」的正式状态？
14. **Q14**：实验报告能不能按 Kumi 自定义事件（`ptengine.track`）建目标？事件出现在目标列表里要多久？

### 6.4 工程量估计（人周，单人；含测试，不含等待 Ptengine 回复）
| 模块 | 内容 | 估计 |
|---|---|---|
| A. 代理与登录（§14） | 已在计划内，不重复计 | — |
| B. 档案绑定 + SDK 注入 | 页面 ↔ sid 绑定、发布时注入 head 标签、托管页提示 | 1 |
| C. 实验版本（Kumi 页面） | 页面修订分支「版本 B」、编辑器切换、并集编译 CSS / 图片 / 脚本 / trackKeys | 2.5 |
| D. 差分 → change list | 按 `data-pt-id` 块级差分、`toWireFormat`、回读校验、测试样例 | 1.5 |
| E. 实验适配器 | assemble / update / rates / preview / publish / pause / stopOther / copy / delete；归属校验；幂等 | 2 |
| F. 目标打通 | 信标同时调 `ptengine.track`；建 / 绑目标 | 1 |
| G. 报告与判胜 | data-query 读取、判胜规则、实验页的「数据」视图（复用落地页数据页签） | 2 |
| H. 资产与本体 | 实验 / 版本 / 日成绩对象、定时同步、结束记录回流 | 2 |
| I. Agent 与确认卡 | 动作定义、确认卡分级、技能（假设 → 版本 → 实验 → 读结果） | 1.5 |
| J. 「采用版本」写回 | 胜者写成页面修订 + 重新发布 + 停实验（一张确认卡） | 1 |
| K. 客户站弹窗（第二期） | Agent 生成弹窗 HTML、creatives 装配、预览 | 2 |
| L. 客户站 inline 深链（第二期） | 空壳草稿 + 深链 Ptengine 编辑器 + 回读 | 0.5 |
| **合计** | 第一期（B–J）约 **14.5**，第二期（K–L）约 **2.5** | |

---

## 7. 分期与每期「生产可用」验收标准

### 第 0 期（前置）：代理与档案
- §14 代理上线（登录、2FA、续期、头部白名单、sid 校验）；Ptengine 档案成为 Kumi 资产；页面可以绑定档案。
- **验收**：
  1. 测试环境真实账号列出档案；
  2. 用代理读一次 `queryHarnessExperienceList` 和一次实验详情；
  3. 伪造 sid、伪造实验 id 都被拦下。

### 第 1 期：Kumi 落地页 A/B（只做边缘发布的页面）
- 版本 B、差分改动清单、并集发布、SDK 注入、目标打通、实验适配器、报告与判胜、确认卡、「采用版本」写回、本体对象与回流。企划「两个版本」从这里接入。
- **验收（真实页面 + 真实访客，测试环境档案）**：
  1. 在一张已发布的边缘页上做版本 B（改首屏文案 + 新增一个块 + 删除一个块），预览链接里看到的版本 B 和编辑器画布完全一致，包括新 class 的样式和新图片；
  2. 发布要经过确认卡，Agent 发起的发布卡不能被自动确认；
  3. 两个浏览器各访问 20 次，分流比例在合理范围内，同一浏览器多次访问版本不变；开防闪烁时首屏不闪；
  4. Kumi 表单提交在 Ptengine 报告里计入版本 B 的目标达成；
  5. 报告样本不足时显示「—」，并说明还差多少（照判胜规则）；人工构造的数据达到门槛时标出胜者；
  6. 「采用版本 B」后，页面成品里直接就是版本 B 的 HTML、实验停止，再访问没有闪烁、没有 SDK 改动；这一笔页面修订可以撤回；
  7. 实验结束后生成一条背景记录，挂在页面和企划上，新的企划会话能引用到；
  8. 托管页（`/s/`）上的入口明确提示需要先用自己的域名发布，不会出现「能建、却跑不起来」的实验；
  9. 双实例部署下，定时同步和确认卡都不会重复执行（遵循多节点约定）。

### 第 2 期：客户自有站点
- Agent 生成弹窗实验（不需要插件）；inline 实验建空壳并深链 Ptengine 编辑器；Kumi 统一列出该档案的全部 5.0 实验（不管从哪里建的），提供读报告、停、推全、改流量。
- **验收**：
  1. Agent 从一句话（含本体里的库存 / 季节导向）建出弹窗草稿，预览链接在客户站上能显示，手机和 PC 两端都正常；
  2. 发布、停止、推全全部经过确认卡，执行后状态与 Ptengine 界面一致；
  3. inline 深链能打开 Ptengine 编辑器的那一条实验；在那边保存后，Kumi 回读到改动条数；
  4. 不属于本登录档案的实验 id 一律拒绝。

### 第 3 期：整页重定向与个性化（视 Q2 / Q6 的答复）
- 两张 Kumi 页之间的重定向测试（企划「不同构成」的两个版本）；按受众的个性化（不做 A/B）；Bandit。
- **验收**：重定向测试中 B 页不被算作新访次（`PT_REDIRECT_TARGET_URL` 机制）；个性化只投给受众内的访客，受众外的访客看到原页面（要先拿到 Q6 的确认，再用真实分群验证）。
