# Ptengine 的热图与用户理解：调研与 Kumi 原生接入方案（2026-11-21）

> 状态：调研 + 方案草案，还没实现。
> 范围：热图、用户理解两块走完整链路：采集 → 处理与存储 → 查询接口 → 前端呈现 → AI → 权限与计费。Experience 只写它和这两块的交点（§4），端到端调研另见 `2026-11-21-ptengine-experience.md`。
> 依据：只读源码。读的提交如下：
>
> | 简写 | 仓库 | 分支 | 提交 |
> |---|---|---|---|
> | `sdk/` | `~/Documents/Ptmind/Ptengine/ptengine-sdk/src/` | develop | `da252754`，2026-09-24 |
> | `be/` | `backend/src/components/` | feat/mcp-asset | `434662343`，2026-11-20 |
> | `fe/` | `frontend-base/apps/x/src/` | feat/mcp-connections | `97d5b969` |
> | `pf/` | `ptengine-frontend/apps/insight/src/`（经典热图引擎） | develop-latest | `93f67b924f` |
> | `iam/` | `iam-service/src/` | feat/mcp-asset | `9a1db283` |
> | `ms/` | `mastra-ai-lp-service/` | feat/mastra-harness | `3d6eca69` |
> | `kumi/` | `/Users/nathan/Downloads/kumi-plan/` | feat/plan-and-assets | — |
>
> 本地读不到的两处：热图子应用 `ptengine-ai-heatmap`（2026-10 起主站用 iframe 加载它，`fe/heatmap-frame/README.md:3`）不在本地，它的界面以搬家前的版本（`frontend-base` 提交 `3850d789^`）和经典引擎 `pf/` 为准；`sdk/` 是 9 月的 develop，比后端 11-16 才用上的「视口上报」（`ms/src/mastra/tools/semantic-query.ts:24-30`）旧，可能缺新字段。
> 写法沿用企画概念文档：Ptengine 界面原词（日 / 中 / 英）保留，并附解释。

---

## 0. 结论先说

1. **热图（ヒートマップ / 热图 / Heatmap）**：把访客在一页上点了哪里、看到哪里、在哪儿离开、哪块促成转化，叠在**真实页面上**看。不是服务端出的图：点击按「CSS 选择器 + 元素内相对位置」采集，回放时在活页面里按选择器找到元素再画点。所以它**天然适合 Kumi 自己的编辑器画布**——Kumi 有页面的 DOM，可以自己画。
2. **用户理解（ユーザー理解 / 用户理解 / Understanding）**：Ptengine 侧栏的这一项，现在就是「用户列表 + 用户分群 + 个体用户详情（会话时间线、AI 特征总结）」（`fe/router/index.tsx:790-796`）。资产库里还有一个同名分组，放的是 AI 写的定性画像「ペルソナ / 用户画像 / Persona」，和行为数据没有自动关联。
3. **Kumi 页面能不能被 Ptengine 采集——能，但现在装不上。**
   - 追踪代码是固定模板 `<script src="https://js.ptengine.{jp|com}/{sid}.js">`，不需要后端接口，按 sid 和账号区域就能拼出来（§3.1）。§14 里「安装代码接口没找到」的答案就在这里。
   - 现在装不上有三个原因：
     - Kumi 托管页的 CSP（`script-src` 只认哈希，且 `sandbox` 不带 `allow-same-origin`）会拦掉追踪代码，而且页面跑在不透明源里，SDK 依赖的 Cookie 用不了。
     - SDK 只在档案登记过的域名上采集。
     - Ptengine 自己发布落地页时会自动写热图区块配置，但对 v4 页面直接跳过（`iam/v2/handlers/page/page-publish.repo.ts:598`）。
4. **数据接口大多可以直接代理**，但 sid 归属要 Kumi 自己校验：
   - 热图的 GraphQL（`be/heat-map/heat-map.resolver.ts:66`）只校验登录，不校验 sid 是不是这个账号的，还有一批 `@SkipAuthentication` 接口。
   - 用户理解的 `/schema-query/*` 和 AI 取数的 `/api/v1/data-query` 有档案守卫，但**都要求档案开通 `ptengineV5`**（`be/../common/guard/profile-access.guard.ts:14`）。
5. **最该先做的，最能体现「Ptengine 背后的 AI 能力」**：
   - Kumi 落地页一键接上 Ptengine 采集（自动装码、登记域名、按 Kumi 区块写热图区块配置）。
   - 在编辑器和企划线框上叠区块热图，AI 读数据后直接给出可撤回的改动。
   - 把行为人群写进本体和企划画像。
   - 逐点热图浮层、App 热图、分群编辑器这些重界面，先用「在 Ptengine 打开」，不重做。

---

## 1. 热图

### 1.1 是什么、给谁、流程与产出

- **给谁**：做 LP / 站点优化的营销和运营（日本 LPO 场景为主），在 Ptengine 档案（sid）里看自家页面。
- **两条入口**：
  - 主站列表 `/:sid/heatmap`：「上位ページ / 热门页面 / Top pages」「上位ランディングページ / 热门落地页 / Top landing pages」「最近表示したページ / 最近查看 / Recently viewed」。候选是访问量前 200 页，排序和搜索在前端做（搬家前 `views/heatmap/heatmapApi.ts`，`git show 3850d789^`）。
  - 另有 App 热图 `/:sid/heatmap/app`，面向移动端，配对设备后截图画点，Kumi 用不上。
- **打开一张热图**，代码在 `frontend-base/packages/hooks/use-heatmap/open-overlay.ts:92-198`、`utils.ts:218-257`：
  1. 判定页面口径：URL 里带 `?` 就用原始 URL（`URL`），否则用合并参数后的 URL（`MERGE_URL`）。
  2. 没指定设备时，调 `getHomeUrlTerminalDetail`，取访问最多的设备。
  3. 前端生成 token：区域前缀 + md5。
  4. 调 `mutation setHeatMapWithToken`，把查询参数存在服务端。
  5. 新标签页打开**客户自己的页面**：`?ptengine_heatmap_token=…&pt_sid=…&pt_slpo=2`。
  6. 页面上的 SDK 认出 token，加载 `inject.js`（`sdk/hooks/heatmap.ts:17-46`）。`inject.js` 用 `document.write` 把整页换成全屏 iframe 编辑器（`pf/pages/heatmap/inject.ts:1-80`），编辑器再把客户页面装进 iframe，并在上面叠画布。
  7. 主站同时并行检测「页面有没有装追踪代码」：经 draw 服务 `/api/check/trackcode`，且页面不在档案主域名下一律算没装（`fe/views/heatmap/trackCode.ts:1-12,64-74`）。检测不拦打开，只提示。
- **产出**：浮层热图、页面 / 区块 / 元素指标、对比、历史快照、导出 Excel（异步发邮件）、服务端出图、AI 总结。

**界面用语**：

| 概念 | 日 | 中 | 英 | 说明 |
|---|---|---|---|---|
| 热图 | ヒートマップ | 热图 | Heatmap | |
| 点击 | クリック / クリックヒートマップ | 点击 / 点击热图 | Click / Click map | 按点击坐标画的热点 |
| 元素点击、区块点击 | 要素クリック / ブロッククリック | 元素点击 / 区块点击 | Element click / Block clicks | 按元素或区块汇总 |
| 停留 | 滞在 / アテンション | 停留 / 注意力热图 | Attention | 按纵向位置的阅读停留着色 |
| 区块停留 | ブロック滞在時間 | 区块停留 | Block duration | |
| 流失 | 離脱 | 流失 | Exit | 在哪个高度离开 |
| 浏览线 | スクロール到達率 | 浏览线 | Read line | 到达某高度的 PV 比例 |
| 转化贡献 | コンバージョン | 转化贡献 | Conversion | 看过 / 点过某块后转化 |
| 智能总结 | スマートサマリー | 智能总结 | Smart Summary | AI 总结 |
| 数据报告 | 数値レポート | 数据报告 | Data report | |
| 细分 | セグメント | 细分 | Segments | 热图里的筛选，不是用户分群 |
| 页面组 | ページグループ | 页面组 | Page Group | 多个 URL 合成一张热图 |
| 历史热图 | 歴史ヒートマップ | 历史热图 | Historical Heatmap | 冻结某天的页面底图 |
| 对比热图 | 比較ヒートマップ | 对比热图 | Compare heatmaps | |
| 原始页面 / 合参页面 | 元のページ / パラメーター除去後 | 原始页面 / 合参页面 | Original / Combined pages | 对应 `URL` / `MERGE_URL` |
| 首屏流失率 | — | 首屏流失率 | FV rate（`fvRate`） | 进页后没滚动、没转化、没去下一页的比例 |

- 出处：`pf/assets/i18n/locales/i18n-{ja,zh,en}.json`、`fe/i18n/locales/*`（`3850d789^`）。
- 类型枚举 `pf/slpo/types/heatmap.type.ts`：
  - 主类型：summary / attention / dropOff / click / conversion / report。
  - 子类型：attentionMap / attentionBlockMap / clickMap / clickElementMap / blockClickMap / conversionBlockMap / conversionElementMap / conversionBlockClickMap。

### 1.2 采集：追踪代码、SDK、事件模型

**追踪代码**：每个档案一份 JS，模板固定（`ptengine-frontend/apps/base/src/pages/master/hooks/service/useTrackCode.ts:17-22,151-155`）：

```html
<!-- Ptengine Tag -->
<script src="https://js.ptengine.jp/{sid}.js"></script>   <!-- 账号区域 EN → js.ptengine.com；测试区 devjs.ptengine.com -->
<!-- End Ptengine Tag -->
```

- `{sid}.js` 由 go-fence 把 SDK 基础模板和这个档案的配置合并生成（`ptengine-sdk/README.md`「采集更新」：`/merge/sdk/{sid}/refresh`）。
- SDK 源码里，配置位是占位符 `SDK_DATA_REPLACE_FLAG`（`sdk/hooks/states.ts:51`），合并时被替换成 `SdkData`（`sdk/types.ts:132-260`）。里面包括：
  - 域名列表 `domain[]`、`crossAnyDomain`、跨域设置
  - 抽样率、静默超时（会话切分）
  - 可视化事件、已发布实验列表、超量标记 `isExcess`
  - SPA 监听开关等

**预检**（`sdk/modules/bootstrap.ts:79-173`）。下面任一条命中都不采集：
- 重复装码。
- 浏览器开了 DNT（`:103`）。
- **域名不匹配（`:110`）**：当前 hostname 必须落在 `sdkData.domain` 里，或者档案开了 `crossAnyDomain`，或者是 Ptengine 自家 LP 域名 `lp(pager)?.ptengine.(jp|com)`（`sdk/hooks/states.ts:353-389`、`sdk/hooks/lp.ts:3-6`）。
- 是热图浮层页（`:147`，改为加载浮层）或实验编辑 / 预览页。
- 档案级 URL 排除（`:160`）。
- 抽样没抽中（`:166`）。抽样按设备 id 取模，是档案级配置（`sdk/hooks/sample.ts:11-29`）。

**事件模型**（`ptengine-sdk/docs/4.基础接口.md`），所有包都带 `profileId / pageViewId / sessionId / deviceId / accountId`：

| 包 | 采集什么 | 热图用在哪 |
|---|---|---|
| `page` | URL、title、referrer、屏幕、`readLineStart/End`、视口高 | 页面级指标、浏览线；响应里带回符合条件的实验 |
| `click` | `relativeX/Y`（点击坐标，横屏为负）、`absoluteX/Y`（元素坐标）、视口宽高、**`selector`（被点元素的 CSS 选择器）**、`oe`（点击时页面是否在变化，如弹出菜单）、阅读线、停留 | 点击热图、元素点击 |
| `scroll` / `heartbeat` | 滚动位置、阅读线、视口高 | 注意力 / 停留、流失、浏览线 |
| `track` | `ptengine.track(event, props)` | 转化目标 |
| `identify` | `ptengine.identify(accountId, props)` | 用户理解（§2.2） |
| `engage` | 实验曝光 / 点击 / 关闭 / 提交 | 按实验版本切热图（§4） |
| `load` | 加载时长 | `avgLoadTime` |

上报地址是 `stats.ptengine.{jp|cn}/collect`（`ptengine-sdk/build/env.config.js:74,87`）。

**页面识别与 URL 归并**：
- 每个 PV 记原始 URL。
- 查询时按口径选择：
  - `URL`：原始 URL 精确匹配。
  - `MERGE_URL`：按档案的 URL 合并规则去参数，这是默认口径（`be/heat-map/userlevel/heatmap-core.service.ts:66-79` 缓存合并结果）。
  - `PAGE_GROUP`：页面组，规则匹配多个 URL。
  - `SITE`：全站。
  - 枚举见 `be/heat-map/heat-map.graphql:74-79`。
- SDK 侧还有 `setURL / setVPV`（虚拟 URL）和 `useURLTrim`（是否保留末尾斜杠，`sdk/types.ts:190-240`）。
- 免费套餐比较页面时用宽松规则：去协议、小写、去 www、去查询串和末尾斜杠（`be/heat-map/heatmap-quota.util.ts`）。

**SPA**：
- 包装 `history.pushState / replaceState` 并监听 `popstate`（`sdk/hooks/onpopstate.ts:119-183`），可选监听 `hashchange`（`watchRouterHashChange`），去抖 200ms 后派发路由变化，重新发 `page` 包。
- `onlyWatchRouterPath` 时忽略 search 和 hash。
- 白名单站点会屏蔽「没有用户手势、只是去掉参数」的假跳转（`:100-113`）。

**iframe**：
- 默认不采 iframe 里的点击。
- 开了 `observeIframeClick` 后，给同源 iframe 绑定点击，选择器前缀是 iframe 的选择器，坐标加上 iframe 偏移（`sdk/modules/click.ts:177-205,246-247,427-435`）。跨源 iframe 采不到。
- 这意味着 **Kumi 落地页里以 iframe 内嵌的 Kumi 表单，点击只记到 iframe 这一个元素上**，字段级交互要靠表单自己发事件。

**shadow DOM**：查节点兼容 shadow DOM（`ptengine-sdk/README.md`「特别注意」）。

### 1.3 处理与存储

- **经典热图（ES）**：
  - `getHeatMapData` 等接口查 Elasticsearch，索引 `ptengine_{sid 前两位}_alias`（`be/heat-map/userlevel/heatmap-core.service.ts:168-180`）。
  - **停留时间用 ES sampler 抽样**，每分片默认 15000，白名单 sid 可以不抽（`heatmap-core.service.ts:36`、`be/heat-map/heat-map-es.service.ts:13-32`）。
  - URL 合并结果缓存在 Redis。
- **新口径（Doris）**：
  - 区块 / 元素 / 页面报表和 AI 取数查 Doris 的 `behavior_fact` 和 `user_dim`（`be/composite-query/utils/doris-schema.ts:3`）。
  - 区块到达 = 每个 PV 的最大视口底边 ≥ 区块上沿；区块停留只算视口与区块相交的 stay 事件（`be/composite-query/README.md:759-793`）。
  - 这条链路要求档案开通 `ptengineV5`。
- **区块 / 元素配置**：
  - 存在 MySQL 的 `page_config_index / page_block_config`，镜像在 `temp_lpo_*`，键是「档案 + URL + 设备 + 实验版本 + 历史热图」（`iam/v2/handlers/page/page-publish.repo.ts:637-720`）。
  - 区块由选择器加偏移定义（`be/lp-optimize/lp-optimize.graphql:38-54`）。
  - **没配置就没有区块 / 元素指标**：Open API 返回 4008 / 4016（`be/open-api/doc/Ptengine-Open-API-Documentation-ZH.md:1003-1011`）。
- **语义区块（新）**：
  - `be/page-semantics/page-semantics.graphql` 提供「打开页面 → 截图 → 规则或 AI 切块 → 校验 → 落库」的异步任务（`SemanticsJobStatus`：QUEUED → CAPTURING → RECOGNIZING → … → DONE），24 小时内复用。
  - mastra 明确区分两种区块数据，不能混用：「SDK 实测的语义区块」和「按滚动深度估算的热图区块」（`ms/src/mastra/tools/semantic-query.ts:24-30`）。
- **浮层 token**：配置和数据以 gzip 后的 hex 存在 `heatmap_config_data_cache`，进程内缓存默认 3600 秒。过期清理机制未知。
- **保留期**：
  - 套餐项 `HEATMAP_STORAGE_MONTHS` 换算成 `heatMapDay`（新套餐默认 30 天起，`be/np-package/np-package.service.ts:1877-1960`）。
  - 看实验热图时改用 PTX 的 `DATA_STORAGE_MONTHS`，起点是实验首次运行（同文件 `:1926-1951`）。
  - `heatMapDay` 只返回给前端，后端没找到强制拦截，**未确认**。
- **延迟**：代码里找不到 SLA 或延迟说明，**未知**，要问（§7）。AI 分析结果有 `isTodayExpired`（`be/page-analysis/page-ai-analysis.service.ts:348`），说明当天的数据会继续变。

### 1.4 查询接口（全部参数见出处）

**核心读接口 `getHeatMapData(input: QueryHeatMapDataInput)`**（`be/heat-map/heat-map.graphql:217-241`）：

| 参数 | 含义 |
|---|---|
| `sid` | 档案 |
| `startTime / endTime` | 毫秒时间戳 |
| `timeZone` | 时区 |
| `rangeType` | `URL / MERGE_URL / PAGE_GROUP / SITE` |
| `urlParam` | URL 或 pid / 页面组 id |
| `deviceType` | `PC / MOBILE / TABLET / OTHER / ALL`（`:46-52`） |
| `needData[]` | `BASE / READLINE / ATTENTION_MAP / CLICK_MAP / ANALYSIS_MAP / LOSSLINE / STAY_TIME_ATTENTION_MAP`（`:15-23`） |
| `filter[]` | 细分，`FilterMember{name, op, value, eventName, eventVariant}`（`:327-333`） |
| `engageConfig` | `{engageId, versionId, isControlGroup}`，按实验版本切 |
| `conversionId` | 转化目标 |
| `startPos / endPos` | 按高度分段取注意力 |
| `paramList / advanceRangeParam` | — |
| `sampleSession / sampleClick` | 仅 debug |

返回 `HeatMapData{baseData, readlineData, attentionMapData, stayTimeAttentionMapData, analysisMapData, clickMapData}`（`:173-200`）。`baseData` 含 pClicks / nClicks / pv / visits / uv / timeOnPage / newRate / entrance / exitRate / bounceRate / avgLoadTime / firstScreenChurnRate。

**接口清单**（Query / Mutation 全表在 `be/heat-map/heat-map.graphql:776-832`）：

| 用途 | 接口 | 读 / 写 | 鉴权 | 备注 |
|---|---|---|---|---|
| 页面列表 | `getPtiHeatMapUrlList`、`…ByPageGroupId`；REST `POST /insight`（`combinedPages.table`） | 读 | 只验登录 | ES 前 100–200 页 |
| 设备分布 | `getHomeUrlTerminalDetail` | 读 | 只验登录 | 选默认设备 |
| 热图数据 | `getHeatMapData`、`getHeatMapBaseDetail`、`getCurveData` | 读 | 只验登录（`heat-map.resolver.ts:66,128`） | **点阵很大、不分页**（注意力可按 startPos / endPos 分段） |
| 页面 / 区块 / 元素报表 | `getHeatMapPageMetricsReport`、`getHeatMapPageInsightReport`、`listBlockMetricsReport`、`listElementMetricsReport`、`listPageAnalysis*` | 读 | 只验登录 | 批量数组入参 |
| 选区指标 | `getBaseMetricsBySelectors`、`getDetailBy{Click}Selectors`、`getDetailByAttentionTime` | 读 | 部分 `@SkipAuthentication` | 可按渠道等维度拆 |
| 细分 | `listFilter`、`getFilterDictDetail`；`createFilter / updateFilter / deleteFilter` | 读 / 写 | 混合 | |
| 浮层 | `setHeatMapWithToken`（写）、`getHeatMap{Config,Data}WithToken`（`@SkipAuthentication`） | 写 / 读 | token | 打开客户页面用 |
| 区块配置 | `getLpoConfigs`、`saveLpoConfig(s)`、`scanPage`、`createLpoConfig`；`getSlpoConfigs`、`updateSlpoConfig(s)`（`be/lp-optimize/lp-optimize.graphql:99-114`、`be/page-analysis/page-analysis.graphql:152-203`） | 读 / 写 | 只验登录 | **Kumi 自动写区块的关键** |
| 页面转化配置 | `getHeatMapPageConversionConfig`、`saveHeatMapPageConversionConfig` | 读 / 写 | **写也免鉴权**（`resolver.ts:353-354`） | 风险 |
| 历史热图 | `getHistoryHeatMapConfigs`、`createHistoryHeatMap`（`be/pte/pte.graphql`） | 读 / 写 | — | 服务端浏览器抓底图，有额度 |
| 出图 | `heatmapScreenShot`；REST `POST /api/custom-app/heatmap-capture` | 写（任务） | — | 调 ptx-draw-img 的 `/api/heatmap2img`；capture 返回 zip，≤64MiB、≤330s |
| 导出 | `detailReportExport` 等；REST `/lpo/pageReport` | 写（异步邮件） | — | |
| 套餐 | `getHeatmapPrivilege(profileId)`（`be/np-package/np-package.graphql:466`） | 读 | — | heatMapCount / heatMapDay / heatMapFilter / 页面组数 / 历史热图数 |
| AI 总结与分析 | `getSlpoPageSummary`、`getSlpoBlockSummary`、`getSlpoBlockInsight`、`getSinglePageAiAnalysis`、`getComparePageAiAnalysis`、`getAiPackageInfo`；**SSE** `POST /api/page-analysis/{block-insight,ai-analysis/single,ai-analysis/compare}/stream`（`be/page-analysis/page-analysis-stream.controller.ts:44,66,327,357`） | 读（耗 AI 额度） | — | 流式 |
| AI 取数 | `POST /api/v1/data-query`（及 `/stream`、`/dispatch`）`scenario = heatmap_page_list / page_block_metrics / page_element_metrics / page_insight` | 读 | `ProfileAccessGuard`：sid 归属 + `ptengineV5` | 见下 |
| Open API | `POST /open-api/v1/heatmap/query`（`queryType = page_metrics / page_insight / block_metrics / element_metrics`）、`heatmap/snapshots`、`page-groups`、`conversion/goals`、`filter-values`、`capabilities`（`be/open-api/open-api.controller.ts:21-165`） | 读 | x-api-key 绑档案 | 限流：Free 3 次/分钟、100 次/天；Growth 30 次/分钟、3000 次/天 |
| 浮层链接（Custom App 桥） | `POST /api/custom-app/heatmap-link`（`be/custom-app/heatmap/heatmap-link-bridge.controller.ts:43-146`） | 写 | 并发 6、`assertProfileAuthorized`、consent `analytics:read`、免费配额 403 `HEATMAP_NOT_ALLOWED` | **Kumi 照这个做** |

**`page_block_metrics` 参数**（`be/ai-platform/data-query/scenario-registry/scenarios/page-block-metrics.scenario.ts:13-63`）：

| 参数 | 含义 |
|---|---|
| `pageUrl(s)` | 只收单页 |
| `deviceType` | 1–3 个：pc / phone / tablet，不收 ALL |
| `timeRange` | 时间范围 |
| `conversions[]` | 转化目标 |
| `dimension` | 一个拆分维度，可用 `userProperty.<key>` |
| `dimensionFilter` | 维度过滤 |
| `filters` | 细分 |
| **`userSegments`** | **用户分群条件** |
| 实验范围 | 按实验与版本限定 |
| `limit` | ≤1000 |

返回每个区块的：曝光、曝光率、流失、流失率、平均停留、截图 URL，以及 AI 生成的 `module_category / content_summary / routing_intent / visual_hierarchy / brand_impression`。
**也就是说，新口径的区块热图可以按用户分群切，经典逐点热图不行**（ES 只支持属性和实验细分，`be/heat-map/userlevel/heatmap-core.service.ts:838-856`）。

### 1.5 前端呈现：浮层如何对齐页面

- **点击热图**：
  - 每条点击数据带 `elementId`（选择器）和元素内坐标。
  - 渲染时在**当前活页面**里用选择器找到元素（含 shadow DOM），用元素的实时位置和尺寸换算出点的位置。
  - 渲染时会排除：找不到的元素（no-match）、零尺寸元素、被别的元素遮住的点（`elementsFromPoint` 校验）。fixed 元素按视口锚定（`pf/utils/heatmap.util.ts:545-670`）。
  - 统计量 `clickMapStats` 交给出图服务，判断「是否真画上了点」（`pf/pages/heatmap-engine/hooks/useClickMap.ts:30-36`）。
  - **页面改版后，选择器对不上的点就画不出来**：这是 Kumi 编辑器反复改页面时要处理的核心问题，见 §6.2。
- **注意力、流失、浏览线**：按纵向像素高度着色（`useAttentionMap / useStayTimeAttentionMap / useReadline`），依赖页面高度和采集时的视口高。
- **设备宽度**：浮层按设备模拟宽度装载页面，PC 1440、移动 375（`pf/slpo/config/heatmap.config.ts:97,110,221,226`）。
- **底图来源**：
  - 实时热图 = 客户**线上页面本身**，不截图。
  - 历史热图 = 服务端浏览器抓的快照（或插件 / 手动上传），装进 `about:blank` iframe 回放，SDK 靠 `window.name = ptengine_heatmap_iframe` 认出底图（`sdk/hooks/heatmap.ts:48-73`）。
- **动态页面**：
  - 点击包带 `oe` 标记（点击时页面在变化）。
  - 档案可以配「特殊对应」`HeatMapSpecialCorrespondence{regexp, jsContent}`：按 URL 正则在浮层里执行一段 JS，用来展开菜单、关掉弹窗等（`be/heat-map/heat-map.graphql:348-357`）。
  - 浮层里也能注入自定义 CSS / JS（`ptengine-frontend/apps/base/src/components/heatmap-code/HeatmapCode.vue`）。
- **服务端出图**：`heatmapScreenShot` 和 `heatmap-capture` 由 ptx-draw-img 用无头浏览器跑同一个渲染引擎出 PNG（只支持 PC / MOBILE，最多 4 种类型）。**Kumi 的 AI 要「看」热图时用它**。

### 1.6 AI 能力

- **后端（Ptengine 自己的模型调用）**：
  - 智能总结：页面、区块、对比（`getSlpoPageSummary` 等）。
  - 区块洞察：`getSlpoBlockInsight`，可流式。
  - 页面 AI 分析：`getSinglePageAiAnalysis / getComparePageAiAnalysis`。入参 sid、url、设备、时间、rangeType、filter、`pageText`；返回 results + conclusion + aiUsage，按 `getAiPackageInfo` 计额度（-1 表示不限）。提示词可在后台配置（`getSlpoAIConfigs`）。
  - 语义区块识别：`page-semantics`，引擎有 RULE / AI_NAME / AI_FULL 三种。
- **mastra**：
  - `focus-page` 在对话旁打开页面，返回页面模型和截图分片；没配区块时返回 `blockConfigMissing`，让用户选「去热图设置区块」还是「只用现有数据继续」。
  - `semantic-query` 按区块 / 元素问数。
  - 技能：`workspace/skills/landing-page-analysis`（分析方法：先任务后指标、区分观察与解释、`blocks=0` 时怎么办，`SKILL.md:1-60`）、`lp-perception-audit`、`ab-test-analysis`、`data-insight-query`（含 `scenarios/heatmap_page_list.md`）。
- **结论**：Ptengine 已经有「数据 + 方法」，缺的是「直接改页面」。Kumi 有可撤回的页面编辑和本体，两者接起来就是闭环。

### 1.7 权限与计费

- **套餐项**（`be/np-package/np-package.service.ts:1877-1960`）：
  - 可看热图页数 `heatMapCount`，1 表示免费，只能看设定页面，且不能用页面组。
  - 是否可用细分 `USE_SEGMENTATION`。
  - 保留月数 `HEATMAP_STORAGE_MONTHS`。
  - 页面组数 `CREATE_PAGE_GROUP`。
  - 历史热图数 `CREATE_HISTORICAL_HEATMAP`。
- **免费配额的拦截位置**：只在免鉴权的 token 接口、Custom App 桥和 data-query 里拦（`be/heat-map/heat-map.service.ts:226,335,419`）；登录态的 `getHeatMapData` 不拦。
- **月 PV 超量就停止采集**（`be/np-package/np-package.service.ts:2646-2652`：`stopDataCollection`）。**Kumi 页面的流量会算进 Ptengine 档案的 PV 配额**，用户必须知道。
- **角色**：热图读接口没有 `@Roles`。区块配置写入由 Ptengine 前端按角色控制，后端是否校验**未确认**。

---

## 2. 用户理解

### 2.1 是什么、给谁、流程与产出

- **导航**：侧栏「ユーザー理解 / 用户理解 / Understanding」（`fe/i18n/locales/shell-*.ts:18`）。
  - 原本是一个 hub，有四张卡：用户分群、数据源接入、数据设置、外部数据源。2026-07 精简后（`ptengine-frontend` 提交 `422e02f6d8`）路由 `understanding` 直接跳到 `users/all`（`fe/router/index.tsx:790-796`）。
  - 实际模块是 `/:sid/users/...`（`fe/router/index.tsx:557-580`）。
- **用户列表 / 分群详情**（`fe/views/users/segment-detail/SegmentDetail.tsx`）：
  - 固定 6 列：用户 ID、姓名、邮箱、最后活跃、总访问次数、最近地区（`:573-580`）。
  - 服务端分页，每页 50（`:143`）。
  - 顶部是条件构建器，统计卡显示「総ユーザー数 / 总用户数」「7日間アクティブ / 7天活跃」。
  - 操作：另存为分群、导出 CSV（前端拉，上限 5 万，`:100,1052`）、批量加用户属性、同步到 Shopify 客户标签（仅模板管理员）。
- **分群条件**（`fe/types/schema-segment.ts`、`fe/components/user-segment/docs/`）：
  - 顶层 `and / or / then`，`then` 表示先后顺序。
  - 组可以引用已存的分群。
  - 字段分两类：事件条件（次数，或某属性的 SUM / AVG / MAX / MIN / DISTINCT_COUNT，加时间范围）和用户属性条件。
  - 事件过滤可用 `eventProperty / pageProperty / visitProperty`：页面 URL、广告来源 / UTM、设备等。
  - 没有专门的 RFM 或「转化」条件类型，只能用事件拼。
- **个体用户详情**（`fe/views/users/user-detail/UserDetail.tsx`）：
  - 属性卡，可编辑，脱敏字段不可编辑。
  - 会话 → 页面 → 事件的时间线：近 600 天，≤ 5 万事件，排除 click / stay / engage_impression。
  - 表现卡。
  - AI：「AI特性要約 / AI 特征总结」「行動詳細 / 行为详情（逐日 AI 摘要）」。
  - **没有会话回放**。
- **资产库的同名分组**：「ユーザー理解 / 用户理解 / Audience」是 `studioAssets.nav.groups.audience`（`fe/i18n/locales/ja-JP.ts:5455`、`zh-CN.ts:5256`）。
  - 里面只有一种资产：「ペルソナ / 用户画像 / Persona」（`fe/views/landing-pages/assets/assetKindRegistry.tsx:242`、`fe/types/studio-asset.ts:140`）。
  - 结构是六节：谁 / 处境 / 现在怎么凑合 / 四力 / 关系人与信息源 / 说服要素。
  - 由 AI 生成，供企画和 `audience-simulator`（扮演目标用户评审页面）使用。

**界面用语**：

| 概念 | 日 | 中 | 英 |
|---|---|---|---|
| 导航 | ユーザー理解 | 用户理解 | Understanding |
| 全部用户 | 全ユーザー | 所有用户 | All users |
| 分群 | ユーザーセグメント / セグメント | 用户细分 / 用户分群（混用） | User Segments |
| 新建 | 新しいユーザーグループ | 新建用户组 | New Use Group（原文就是这样） |
| AI 生成分群 | AI生成 | AI 生成 | AI Generate |
| 总用户数 / 7 天活跃 | 総ユーザー数 / 7日間アクティブ | 总用户数 / 7天活跃 | Total users / 7-days Active |
| AI 特征总结 / 行为详情 | AI特性要約 / 行動詳細 | AI 特征总结 / 行为详情 | AI Summarized Characteristics / Behavior details |
| 同步到 Shopify | Shopifyへ同期 | 同步到 Shopify | Sync to Shopify |
| 用户画像（资产） | ペルソナ | 用户画像 | Persona |

### 2.2 数据来源与身份

- **采集**：同一份追踪代码（§1.2）。
  - `deviceId` 是匿名访客 id，存 Cookie `pt_{sid}`（`ptengine-sdk/docs/3.基础字段.md`）。
  - `accountId` 是实名用户 id，在调用 `ptengine.identify(accountId, properties?, source?)` 之后写进 Cookie，之后每个包都带它（`sdk/modules/api.ts:898-938`，长度 ≤ 512，`sdk/config/constant.ts:60`）。
  - Ptengine 自家弹窗表单提交时，自动 `identify('', 字段属性, 'engage')`。
- **存储**：
  - 行为在 Doris 的 `behavior_fact`，用户维度在 `user_dim`，经 Prism 服务查询（`be/schema-query-processor/services/prism-client.service.ts:42-43`，超时 60s；原始 SQL 封顶 1 万行，`:665`）。
  - 身份映射表 `identity_canonical_map`：一个 global_id 对多个账号 id（`be/composite-query/utils/user-identity-fields.ts`）。
- **分群定义**：存 MySQL 的 `user_segment`，树形，按 sid 隔离（`be/user-segment/user-segment.entity.ts`）。**不物化，每次查询实时算**。
- **脱敏**：姓名、邮箱、电话等在服务端出口按 `user_property_mask` 规则脱敏，响应带 `metadata.maskedFields`。代理不能绕过这一层。

### 2.3 查询接口

| 用途 | 接口 | 读 / 写 | 鉴权 | 备注 |
|---|---|---|---|---|
| 按条件查用户 / 人数 | `POST /schema-query/user-list`（`be/schema-query-processor/schema-query-processor.controller.ts:301`） | 读 | `AuthenticationGuard + SchemaQueryScopeGuard`（`:50-51`）：sid 归属 + `ptengineV5`；**只收用户 JWT** | 参数：userSegments、columns（`pt:*` 白名单）、limit / offset、sort、includeTotalCount；返回 `data.users.{columns, rows, total_rows}`（文档写的 `totalResults` 不对） |
| 个体轨迹 | `POST /schema-query/user-batch-trace`（`:441`） | 读 | 同上，只收用户 JWT | userId[] ≤ 100、timeRange 必填；**数据量大** |
| 通用指标 | `POST /schema-query/process`（`:70-71`） | 读 | 同上，也收服务身份 | 分群人数、7 天活跃 |
| 路径节点用户 | `POST /schema-query/path-node-users`（`:563`） | 读 | 同上 | |
| 分群增删改 | GraphQL `userSegments / userSegment`；`createUserSegment / updateUserSegment / deleteUserSegment / createUserSegmentFolder / moveUserSegment`（`be/user-segment/user-segment.graphql`） | 读 / 写 | `assertSegmentSidAccess`（`be/user-segment/user-segment.resolver.ts:82`） | 被运行中实验引用的分群不能删 |
| 事件与属性目录 | `getEventsWithProperties(sid)`、`dictData` | 读 | 只验登录 | 构建器用 |
| 写用户属性 | `createUserProperty / updateUserPropertyValue / deleteUserPropertyValue`（`be/usergroup/usergroup.resolver.ts:133-142`） | 写 | 只有 `@Roles`，**没有 sid 归属校验** | 风险 |
| AI 摘要缓存 | `getCharacteristicSummary`、`getBehaviorSummaries` 等（`be/user-summary/graphql/user-summary.graphql:257-318`） | 读 / 写 | **只查 sid 非空** | 风险 |
| AI 生成分群 | `POST /agent/user-segment/stream`（SSE） | 读（耗 AI） | `assertProfileAuthorized` | 单轮，输出 `<user-segment>` JSON |
| AI 个体摘要 | `POST /agent/user-summary/stream`（SSE） | 读（耗 AI） | — | characteristic / timeline，每批 ≤ 1800 条事件 |
| AI 取数 | `POST /api/v1/data-query`：`user_list`（≤20 列）、`user_segment_search`（分群目录 + 条件树，**条件可以直接当 userSegments 回传**）、`user_overview`（10 条并发 SQL）、`user_timeline`（近 20 个 session）、`user_session_detail`、`user_journey`（≤ 5 万事件）、`user_benchmark`、`user_form_submissions` | 读 | `ProfileAccessGuard`：sid 归属 + `ptengineV5`，**也收服务身份 + `x-account-id`** | 这些场景同样经 MCP `run-query` 暴露（每个 scenario 的 `exposeVia: 'run-query'`）；错误统一成 `{code, category, message, agentHint, retryable}` |
| 同步 Shopify | `POST /integration/shopify/sync-segment-tags` 等 | 写 | — | 异步任务 |

### 2.4 AI 能力

1. **AI 生成分群**（`fe/components/modal/AIGenerateUserSegmentModal` → mastra `user-segment-generator`）。预设提示有：近期活跃、高频购买、流失风险、Facebook 来源、新用户、弃购、看过价格页。
2. **个体用户 AI 特征总结和逐日行为摘要**（mastra `user-characteristic-summary`、`user-timeline-behavior-summary`），结果缓存在 `user_characteristic_summary / user_behavior_daily_summary`。
3. **技能**：`ms/workspace/skills/user-segment-analysis`（宏观 / 中观 / 微观三层）、`n1-user-analysis`（单个用户洞察，453 行）。
4. **画像资产**：studio-asset 生成器，加上 `audience-simulator` 读 ≤ 8 张画像扮演用户（`ms/src/mastra/api/audience-sim/persona-context.ts`）。
5. **没有的**：画像和行为分群之间的自动关联、RFM、趋势、会话回放。

### 2.5 权限与计费

- 所有用户理解接口都要求档案开通 **`ptengineV5`**，外部老档案会 403。
- 新版分群数量的套餐上限：代码里没找到（`getUserSegmentCount` 有定义，但没被调用）。老版 usergroup 有 `CREATE_USER_GROUP`。
- 敏感属性用作搜索条件时会记审计，但不拒绝。

---

## 3. Kumi 页面怎么接上 Ptengine 采集

### 3.1 追踪代码：不需要后端接口

- 模板见 §1.2，按 `sid` 和账号区域就能生成。区域来自登录返回的 `area`，§14 已经存了。
- Ptengine 自己发布落地页时也是这么做的（`iam/v2/domain/page/publish/track-events.ts:17-76`）：
  - 按 SID 去重注入 `trackingScriptTag()`，生成 `<!-- Ptengine Tag --><script src="${jsHost}/${sid}.js">`。
  - `resolveTrackingJsHost()` 的规则：可用环境变量覆盖；非生产用 `devjs.ptengine.com`；生产按 `account.area` 选，1 是 EN（`.com`），其余是 JP（`.jp`）。
  - 注入 `pt-sdk.js` 配置（`injectPtSdkConfig`）。
  - 给可交互元素自动加 `data-pt-track`，并把候选选择器入库。
- **Kumi 照抄这套纯函数即可**，不用等 Ptengine 提供「读安装代码」接口。§14 那条待问事项可以关闭。

### 3.2 现在装不上的三个原因

1. **CSP**：
   - Kumi 托管页（`/s/:slug/`）的 CSP 是 `default-src 'none'`，`script-src` 只认成品脚本的哈希和 Kumi 源，`connect-src` 只有 Kumi，外加 `sandbox`（不带 `allow-same-origin`）（`kumi/server/landing-pages/hosting.ts:13-14,75-89`）。
   - 追踪代码、`inject.js`、上报 `stats.ptengine.*` 都会被拦。
   - 不透明源里 `document.cookie` 不可用，SDK 的 `pt_{sid}` Cookie 和会话也就不成立。
   - 边缘发布（`{name}.apps.<域名>`，`kumi/docs/MODULES.md:136-143`）是独立域名，没有这层同源顾虑，应该是首选的采集场景。
2. **域名**：SDK 只在档案 `domain` 列表里的主机名上采集（`sdk/hooks/states.ts:353-389`）。
   - Kumi 发布地址（托管域名或边缘子域名）要么登记进档案，要么开 `crossAnyDomain`。
   - 登记可以用 GraphQL `updateProfile(data:{domain, primaryDomain}, where:{sid})`（`be/profile/profile.graphql:160,250-258`）：保存后 `syncProfile2Redis`（`be/profile/profile.service.ts:1491-1513`）。但它是**整串覆盖**，要先读再追加。
   - 这个 mutation 没有 `@Roles`，也没有 sid 归属校验，Kumi 侧必须自己挡住越权。
   - 改了之后 `{sid}.js` 多久生效（go-fence 缓存）**未知**，要问。
3. **区块配置**：Ptengine 发布时用 `saveBlockConfig` 写热图区块，但 **v4 页面直接 return**（`iam/v2/handlers/page/page-publish.repo.ts:591-598`）。
   - Kumi 页面都是 v4，所以没有区块指标。
   - Kumi 自己有区块结构（编辑器的顶层区块、企划构成的段落），发布时应该调 `saveLpoConfig` / `updateSlpoConfig`，把「区块名 + 选择器」写进去。
   - 选择器用稳定的 `[data-pt-block="<id>"]` 之类，不用会随改版变化的结构选择器。具体格式待和 Ptengine 确认（§7）。

### 3.3 信标和追踪代码：并存，分工

| | Kumi 信标（现有） | Ptengine 追踪代码 |
|---|---|---|
| 采什么 | 打开、带 `data-pt-track` 的点击、Kumi 表单提交，按天聚合（`kumi/server/landing-pages/compile.ts:173-191`） | 全量行为：点击坐标、滚动、停留、会话、来源、设备、身份 |
| 依赖 | 无，没有 Ptengine 也能用 | Ptengine 登录 + 档案 + `ptengineV5`（新口径和用户理解） |
| 用在 | 落地页每日数据进本体、发布页数字 | 热图、区块分析、用户理解、实验 |

- **建议**：信标保留。它是没连 Ptengine 时的底线，也是本体「落地页每日数据」的来源。连上 Ptengine 并选了档案的落地页，再**加装**追踪代码。
- **埋点命名统一**：两者都用 `data-pt-track`。Kumi 编辑器和 Ptengine 编辑器本来就同用这个约定（`kumi/docs/MODULES.md:113` 的 `tracking-and-components.md`），同一个埋点名在两边都是同一个事件。
- **不做第二套采集**：热图需要的坐标、滚动、选择器，用 Ptengine 的，不在信标里重做。
- **身份关联**：Kumi 表单提交时，宿主页上的信标已经知道 `submitted + code`。可以再调用：
  - `ptengine.track('kumi_form_submit', {form: code})`，作为转化目标。
  - 可选 `ptengine.identify(<Kumi 线索 id>)`。注意不要传邮箱等明文，避免 PII 进 Ptengine 身份。
  - 这样 Ptengine 的个体用户就能对上 Kumi 本体里的「线索 / 答卷」对象，对应「身份关联」这条通用机制。
  - 表单 runtime 在外部宿主上已经会调 `ptengine.track`（`kumi/server/forms/runtime/src/index.ts:439-445`），Kumi 自己托管的页面目前不派发，要补。

---

## 4. 和 Experience 的交点（端到端见 `2026-11-21-ptengine-experience.md`）

- **热图按实验版本切**：`getHeatMapData` 的 `engageConfig{engageId, versionId, isControlGroup}`、Open API `heatmap/query` 的 `engageConfig`、`page_block_metrics` 的实验范围参数。对照组和各版本可以并排看热图和区块数据，这是「实验结果为什么赢」的解释层。
- **保留期**：看实验热图时按 PTX 的 `DATA_STORAGE_MONTHS` 算，起点是实验首次运行（`be/np-package/np-package.service.ts:1926-1951`）。
- **分群是实验定向的人群**：`ptx_engage.target_user_conditions` 里有两种条目：`USER_GROUP` 引用 `user_segment` 的 id，`CONDITION` 是内联条件（AI 建实验走这条）。被运行中或定时实验引用的分群不能删。Kumi 在本体里记下的人群，可以直接成为实验定向的输入。
- **同一份 SDK**：实验投放、热图采集、身份都靠同一份追踪代码和域名登记。§3 做完，Experience 在 Kumi 页面上也就有了前提。
- **inline 实验预览会中断采集**（`sdk/modules/bootstrap.ts:115-144`），不会污染热图。
- **表单身份**：Ptengine 弹窗表单会 identify。Kumi 表单按 §3.3 处理，两边口径要统一。

---

## 5. 代理接口清单（Kumi 侧要做什么）

在 §14 代理（`/api/ptengine/graphql`、`/api/ptengine/rest/*`）上加的规则：

| 类别 | 接口 | Kumi 侧规则 |
|---|---|---|
| 只读、大数据 | `getHeatMapData`（CLICK_MAP / ATTENTION_MAP）、`user-batch-trace`、`user_journey` | 不进本体，只在界面上按需取；服务端不落库；注意力按 `startPos / endPos` 分段取；响应 ≤ 50MB 的上限照旧 |
| 只读、汇总 | `page_block_metrics`、`page_element_metrics`、`page_insight`、`heatmap_page_list`、`user_segment_search`、`user_list`（只要人数时 `limit=0`）、`user_overview`、`getHeatmapPrivilege`、`getAiPackageInfo` | 进本体的实时取数（`live.ts`），走缓存、限流、分块 |
| SSE | `/api/page-analysis/*/stream`、`/agent/user-segment/stream`、`/agent/user-summary/stream`、`/api/v1/data-query/stream` | 原样透传（§14 已有）；消耗 Ptengine AI 额度，界面要说明 |
| 写（要确认卡） | `updateProfile`（登记域名）、`saveLpoConfig(s)` / `updateSlpoConfig(s)`（区块）、`createUserSegment / updateUserSegment / deleteUserSegment`、`createHistoryHeatMap`、`createUserProperty` | Kumi 自动写区块（由发布触发，用户已同意接入）不弹卡，其余走已有确认卡 |
| 任务 | `heatmapScreenShot` / `heatmap-capture`、`detailReportExport`、语义区块任务 | 后台任务，可恢复（多节点） |
| **Kumi 必须自己校验 sid 的** | 热图全部 GraphQL、`/insight`、`updateProfile`、`createUserProperty` 系列、user-summary | §14 的「sid 必须在 `profilesByPermission` 里」对**所有**请求生效（body 里的 `sid / profileId / profile_id` 也要查，不只看头） |
| **禁止经代理调用** | `@SkipAuthentication` 的 `saveHeatMapPageConversionConfig`、`getHeatMap*WithToken`（只给浮层页用） | 白名单之外拒绝 |

- **`ptengineV5`**：档案列表里要标出哪些档案开通了。没开通的档案，Kumi 界面里的「区块数据 / 用户理解」显示「这个站点还没开通，到 Ptengine 开通」，不要等 403。
- **服务身份**：`data-query` 和 `schema-query/process` 接受服务 token + `x-account-id`，但 user-list 和 batch-trace 不接受。**Kumi 统一转发用户 JWT**，不用服务身份。

---

## 6. Kumi 原生化方案

### 6.1 原则

- **资产**：Ptengine 档案是资产（§14 已定）。
- **本体**：落地页、区块、人群是本体对象，热图和行为数据是它们的实时指标与背景记录。
- **Agent**：工具只读；改页面走已有的编辑与撤回。
- **界面**：长在 Kumi 已有的位置上（编辑器、企划、本体、资产库），不新开「热图」「用户」两个一级导航。
- **重界面不重做**：逐点浮层、App 热图、分群条件编辑器、个体时间线，用「在 Ptengine 打开」深链（`https://…/{sid}/heatmap`、`/{sid}/users/:id`）。Ptengine 是自家产品，用户本来就能登录。

### 6.2 热图

**界面**：
1. **落地页编辑器「数据」层**：画布上方加切换「区块数据 / 点击」，设备跟随画布宽度（PC / 手机）。
   - **区块数据**（第一期）：每个顶层区块右侧标注曝光率、平均停留、流失率、转化。数据来自 `page_block_metrics`，按 §3.2 写入的区块选择器对上。显示用颜色深浅加数字。键盘可聚焦；读屏读法如「区块 3，曝光率 62%」。
   - **点击**（第二期）：用 `getHeatMapData(CLICK_MAP)` 的选择器 + 元素内坐标，在 Kumi 画布帧里直接画（照 `pf/utils/heatmap.util.ts:545-670` 的匹配与遮挡规则）。
     - 对不上的点按「改版后对不上」计数，并给出提示：「这些点击发生在上一版，当前页面已改，n 次点击没法对位」，同时提供「看上一版」。版本是 Kumi 已有的发布版本。
     - 不叠逐点注意力浮层，看注意力用深链去 Ptengine。
   - 时间范围默认「这一版上线以来」。Kumi 知道每个版本的发布时间，Ptengine 不知道，这是原生化的价值。
2. **企划线框**：线框的段落和页面区块一一对应（企划交接时已记下 `handoffs`）。页面上线后，企划的「構成 / 构成」幕在每一段旁显示该区块的曝光率和停留，回答「这段到底有没有人看」。数据回流进企划，下一次改企划有依据。
3. **发布页「数据」页签**：页面级指标（`page_insight`：设备、来源、UTM、新老访客）和 Kumi 信标的数字并列。两边口径不同时写明来源。

**Agent 工具**：
- `ptengine_page_blocks(pageUrl|landingPageId, device, range, segment?, experience?)`：返回区块指标 + 区块名。
- `ptengine_page_heatmap_image(...)`：经 `heatmap-capture` 拿图，给多模态模型看。
- 复用 mastra `landing-page-analysis` 的分析方法（搬进 Kumi 技能，按 Kumi 工具名改写，与企划技能的处理方式相同）。
- 产出：可撤回的页面改动建议，走已有的 `module_edit`。例：「区块 4 流失率 48%，前移 CTA」，先出预览，用户采用后一笔可撤回。

**本体**：
- 「落地页」对象加区块子对象，或作为属性组：区块名、选择器、对应企划段落。
- 指标：曝光率、平均停留、流失率、点击、转化，**实时取数，不落库**，与 Ptengine 数据包同一机制（`kumi/server/ontology/packs/ptengine.ts`，从 MCP 改走代理）。
- 区块的 AI 语义字段（`module_category / content_summary / routing_intent`）作为背景记录回流，供 AI 写下一版页面时参考。

**非 Kumi 页面**（客户官网、Shopify 店）：
- Kumi 只做「列表 + 指标 + AI 解读」，打开浮层用 Custom App 桥同款的链接流程（`setHeatMapWithToken` → 新标签页打开客户页面）。
- 不重做浮层，不在 Kumi 里 iframe 客户页面（跨源、CSP、Cookie 都不可控）。

### 6.3 用户理解

1. **人群进本体**：
   - Ptengine 分群（`user_segment_search` 返回名字、id、条件树）作为本体对象「人群」，指标包括人数、7 天活跃、在 Kumi 页面上的转化。
   - 人群可以作为本体所有 Ptengine 指标的切片维度，透传 `userSegments`。
   - 分群定义不复制，只存 id 和条件快照。条件改了以 Ptengine 为准。
2. **企划画像加行为证据**：
   - 企划「前提情報 / 前提信息」里的「ペルソナ / 用户画像」目前是定性的（`kumi/shared/plans/brief.ts:48`）。
   - 连了 Ptengine 后，为每个画像推荐对应的行为人群（Agent 用 `user_segment_search`，或现场用 AI 生成分群），并附「这群人的规模、来源、常看页面、转化率」（`user_overview` 的聚合，不取个体）。
   - 画像卡上显示「有行为数据支撑 / 只是假设」。
   - 这正好补上 Ptengine 自己缺的「画像 ↔ 分群」关联。
3. **构成人群分析**：落地页上线后，对页面访客按人群拆区块数据（`page_block_metrics` 的 `userSegments`），回答「目标人群有没有读到第 3 段」。这一项放在编辑器的「区块数据」切换里，加一个人群选择。
4. **个体用户**：
   - 不在 Kumi 里做用户列表和时间线。
   - 本体里的线索 / 答卷对象，通过 §3.3 的身份关联，显示「在 Ptengine 看这个人的行为」深链。
   - Agent 可以在用户明确问到某个人时调 `user_overview`，按 Ptengine 脱敏后的结果回答，不把明细写进 Kumi。
5. **人群写回**：
   - 「把这群人存成 Ptengine 分群」用 `createUserSegment`，走确认卡。
   - 这样 Ptengine 的实验定向（§4）和 Shopify 同步都能直接用。

### 6.4 原生 vs 嵌入

| 能力 | 做法 | 原因 |
|---|---|---|
| 区块数据叠在 Kumi 编辑器 / 企划上 | **原生** | Kumi 有区块结构、版本、企划对应关系，Ptengine 没有 |
| Kumi 页面的点击热图 | **原生**（第二期） | Kumi 有页面 DOM，能按版本对位 |
| 客户官网的浮层热图、注意力浮层、历史热图、对比、App 热图 | **深链到 Ptengine** | 依赖客户页面环境和浮层引擎，重做成本高、收益低 |
| 热图 AI 解读 → 改页面 | **原生** | Kumi 的编辑和撤回是闭环 |
| 分群条件编辑器 | **深链** + Agent 用自然语言生成 | 构建器复杂，Agent 足够 |
| 人群作为本体对象与切片 | **原生** | 本体是核心 |
| 个体时间线、AI 特征总结 | **深链** | PII 留在 Ptengine，Kumi 不复制 |

---

## 7. 依赖与风险；要问 Ptengine 团队的问题

**风险**：
- **sid 越权**：Ptengine 侧大量接口不校验 sid 归属（§5）。Kumi 代理必须对所有请求体里的 sid 做归属校验，否则会成为越权跳板。另外向 Ptengine 报告，不在 Kumi 修。
- **`ptengineV5` 门槛**：新口径区块数据和用户理解都依赖它，老档案用不了。
- **PV 配额**：Kumi 页面流量计入 Ptengine 月 PV，超了**整个档案停止采集**（`be/np-package/np-package.service.ts:2646-2652`）。接入时要明说，并在发布页显示本月用量（来源待问）。
- **多档案**：一个工作空间可以选多个档案，每个 Kumi 落地页要绑一个档案（默认按域名推荐，已有 `kumi/server/ontology/landing-hosts.ts` 的思路）。
- **选择器漂移**：页面改版后点击对不上。区块用稳定属性可以规避，逐点只能按版本看。
- **数据延迟与当天数据变化**：未知。界面上不承诺「实时」。
- **AI 额度**：Ptengine 的 AI 分析计 Ptengine 额度，Kumi 自己的模型计 Kumi 积分。Kumi 优先用自己的模型 + Ptengine 原始数据，只有需要 Ptengine 专有能力（语义区块识别、出图）时才调它的 AI。

**要问 Ptengine 团队**：
1. **数据延迟**：ES 经典热图和 Doris 新口径各自从采集到可查要多久？当天数据何时稳定？
2. **域名登记**：`updateProfile` 改 `domain` 后，`{sid}.js` 多久生效？有没有更窄的「追加一个域名」接口？`crossAnyDomain` 由谁、怎么开？`updateProfile` 没有角色和 sid 归属校验，是否计划补上？
3. **v4 页面区块配置**：`saveBlockConfig` 对 v4 页面跳过（`page-publish.repo.ts:598`），Ptengine 自己的 v4 落地页怎么配区块？Kumi 直接调 `saveLpoConfig` 或 `updateSlpoConfig` 写「区块名 + 选择器」可以吗？两套配置（`page_*` 和 `temp_lpo_*`）以哪个为准？选择器格式有什么要求，比如属性选择器、`v2>` 前缀（`sdk/modules/click.ts:427-435`）？
4. **语义区块和 v4**：`page-semantics` 的任务能否用于 Kumi 页面？页面没变化时是否复用、如何计费？
5. **`ptengineV5`**：什么条件下开通？能否按档案批量开给 Kumi 试点客户？
6. **PV 用量**：有没有读「本月 PV 用量 / 上限」的接口（`getHeatmapPrivilege` 不含 PV）？
7. **托管页的跨站 Cookie**：SDK 在 sandbox 不透明源里能不能降级（不写 Cookie，用内存 id）？还是 Kumi 必须去掉 sandbox、改用独立域名托管？
8. **Kumi 托管域名**：多个 Kumi 客户的页面共享一个托管域名（`/s/:slug/`）时，同一个域名会被登记进多个档案。SDK 只按 sid 发包，会不会有串号或计费问题？
9. **`analytics:read` consent**：Custom App 桥会查 consent，Kumi 走用户 JWT 的代理是否也要登记成一个「应用」，在 Ptengine 侧可见、可撤销？
10. **`saveHeatMapPageConversionConfig` 等免鉴权写接口**、user-summary 和 `createUserProperty` 不校验 sid 归属：是否已知、何时修？
11. **SDK 视口上报**（11-16）：本地 develop 分支看不到。它是什么字段？是否已全量？
12. **身份**：Kumi 表单想用 `identify(<Kumi 线索 id>)` 关联个体，`source` 参数传什么合适？会不会和 Ptengine 弹窗表单的 `identify('', props, 'engage')` 冲突？

---

## 8. 优先级、分期与验收

**P1：Kumi 页面接上 Ptengine，区块数据进编辑器和本体**（最能体现「Ptengine 背后的 AI 能力」，且只用读接口加两个写接口）

- 发布页「数据」里「用 Ptengine 分析这个页面」：选档案 → 自动完成三件事：
  - 边缘发布产物注入追踪代码（§3.1 照抄）。
  - 登记域名，先读后追加，走确认卡。
  - 按 Kumi 区块写区块配置。
- 托管页的 CSP 和 sandbox 问题按问题 7 的答复处理；答复前只支持边缘发布。
- 编辑器「区块数据」层；本体「落地页」挂区块指标；Agent 工具 `ptengine_page_blocks`，加上读数据后给可撤回改动建议的技能。
- **验收（生产可用）**：
  - 测试环境真实账号：新发布一个页面，30 分钟内（以问题 1 的答案为准）编辑器能看到每个区块的曝光率和停留，与 Ptengine 热图界面的数字一致。
  - 改版再发布后，区块配置同步更新，没有残留的旧区块。
  - 代理拒绝 sid 越权（伪造 body sid 被拒）。
  - 档案没开 `ptengineV5` 时有明确说明。
  - Agent 在真实数据上给出一条建议，采用后一笔可撤回。
  - 多节点下：注入、登记、写配置都是可恢复的后台步骤。

**P2：企划回流 + 人群**

- 企划「構成」显示段落数据。
- 人群对象进本体；画像加行为证据。
- 区块数据按人群切。
- 「存成 Ptengine 分群」写回。
- **验收**：
  - 真实档案：企划每一段显示对应区块的曝光和停留。
  - 画像推荐的人群有规模、来源、转化，且和 Ptengine 用户列表的人数一致。
  - 按人群切换后，区块数据变化，并与 Ptengine `page_block_metrics` 同参调用的结果逐项一致。
  - 写回的分群在 Ptengine 列表里可见，可用于实验定向。

**P3：点击热图原生化 + 非 Kumi 页面**

- Kumi 画布里的点击热图（按版本对位、对不上的点计数并说明）。
- 非 Kumi 页面：热门页面列表 + AI 解读 + 打开 Ptengine 浮层。
- AI 看热图图片（`heatmap-capture`）。
- **验收**：
  - 在 PC 和手机两种宽度下，点位与 Ptengine 浮层截图目测一致（随机抽 20 个元素，点数误差为 0）。
  - 改版后对不上的点数与 `clickMapStats.noMatch` 一致。
  - 客户官网能一键打开 Ptengine 浮层（Safari 不被当成弹窗拦截，照 `fe/heatmap-frame/README.md` 的预开窗口做法）。

**P4（看需要）**：
- 和 Experience 联动：从企划或落地页生成实验，实验结果回流本体（见 Experience 文档）。
- 实验版本并排看区块数据。
- 身份关联的个体深链。

**不做**：
- 重做浮层引擎、App 热图、分群条件编辑器、个体时间线。
- 在 Kumi 信标里重做坐标和滚动采集。
- 把个体行为明细复制进 Kumi。
