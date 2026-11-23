# 一个本体接多个 Ptengine 档案：站点作为维度（C1，2026-11-22）

> 分支：`feat/ptengine-native`。决策来源：`2026-11-22-native-p1-no-compromise.md` C1（用户已定方向：本体接多个档案、站点作为维度；设置改档案列表；数据包按档案取数、每行带「站点」；指标能按站点切开或汇总；导入新档案自动加入）。
> 约束：Kumi 未上线，**可破坏性更新、不留兼容分支**；复用已有机制，不另起导航 / 存储 / 概念；本体要让业务人员看懂；用户会有 40+ 对象类型。
> 静态稿：`~/Downloads/kumi-mockups/ptengine-native/c1-*.html`（目录页 `index.html`「C1」一组；1440 / 1024 截图在 `shots/c1-*`）。静态稿不进仓库。
> 本文只做设计，不改代码；实现前按 `superpowers:writing-plans` 拆计划。

---

## 1. 现状（代码证据）

一个工作空间可以导入多个 Ptengine 档案（英国站 + 日本站），档案是数据 / 投放边界，域名与追踪代码按档案走（第 1 期）。但本体只认一个档案：

| 位置 | 现在的做法 | 后果 |
|---|---|---|
| `server/ontology/packs/ptengine.ts:37、63–85` | 设置 `ptengine_profile_id`（单值）、`ptengine_site_domain`（跟着带上）、`ptengine_goal_id`（单值）；所有来源 `profileId: "{{setting.ptengine_profile_id}}"` | 每个来源只取一个档案 |
| `server/integrations/ptengine/auth.ts:250`（`importProfiles`） | 一次导入多个档案，只对 `out.imported[0]` 调 `connectOntologySource` | 第二个起的档案不进本体 |
| `server/integrations/ptengine/auth.ts:263–282`（`connectOntologySource`） | 已经选了导入过的档案 → `kept`，不动 | 后导入的档案永远进不来 |
| `server/integrations/ptengine/init.ts:385–399`（`initView`） | 本体用的不是这个档案 → `ontology.state = "other"` | 完成页写「一个本体目前只接一个站点的数据；要换成这个档案，在本体设置里改「Ptengine 站点」」（`src/features/ptengine/InitChecklist.tsx:132`） |
| `server/integrations/ptengine/profiles.ts:223–245` | 依赖检查按 `values.ptengine_profile_id === sid` | 只有一个档案会被认为「被本体用着」 |
| `server/ontology/default-core.ts:255–258`（`basisDecisions`） | 口径说明「网站访问按 Ptengine 站点 {domain} 统计」 | 单站点措辞 |
| `src/features/ontology/settingsModel.ts:48`、`templateModel.ts:58`、`OntologySettingsDrawer.tsx` | 「来源参数」把 `ptengine_profile_id` 当一个文本框 + 选择器，字段名用 `<Code>` 显示 | 只能选一个；业务人员看到的是技术键名 |
| `ptengine.ts` 各类型 `primaryKey` | `["visit_date"]`、`["visit_date","source_channel"]`… | 两个站点同一天的行主键相同，合并 / 同步会互相覆盖 |
| `ptengine_goal_id` | 一个目标编号 | 目标是档案内的对象，日本站的目标编号在英国站不存在 |
| `help/…/zh/data/ptengine-profiles.md:13` | 写着「问『上周日本站哪个落地页跳出最多』时 Kumi 直接从 Ptengine 取数」 | 文档承诺了现在做不到的事 |

直接后果：页面发到 `lp.brand.jp`，数据进了日本档案，本体、Agent、「今天」、第 2 / 3 / 5 期都读不到。

已有可复用的机制（本设计全部建在它们上面）：
- **同一类型、多个来源合并**：Meta 与 Google Ads 产出同名同形的 `campaign` 类型，`platform` 属性区分，`primaryKey: ["platform", …]`，指标维度带 `platform`（`server/ontology/packs/ads.ts`）。站点维度是同一个模式。
- **沿外键关系分组显示对方标题**：`resolveDimension`（`server/ontology/metrics.ts:619`）支持维度写关系目标类型，分组值显示目标对象标题——「按站点分」显示「英国站 / 日本站」，不是编号。
- **实时取数的部分成功**：一个来源 / 日期块失败，其余照常，结果标 partial 并说明缺了什么（`server/ontology/live.ts` 头注释）。
- **档案来源调用按 `profileId` 分派**：`profileSourceCaller`（`server/integrations/ptengine/source.ts`）本来就按参数里的 sid 找档案、用它自己的连接凭证；没导入的 sid 回退 MCP。
- **按落地页主机对站点**：`server/ontology/landing-hosts.ts` 的 `normHost` / `suggestSite`。
- **多币种不下结论**：「今天」的广告落地页信号遇到多币种不下结论（`docs/ARCHITECTURE.md`「今天」一节）。

## 2. 目标

1. **一个本体接一个工作空间的全部 Ptengine 档案**，每个档案在本体里是一个「站点」。导入即加入，不用去设置页。
2. **站点是维度，不是复制**：类型、指标、AI 指令只有一份（40+ 类型规模下不因站点数翻倍）；每一行带「站点」，任何指标都能按站点切开、筛选或合计。
3. **按站点问就按站点答**：「英国站上周转化」只取英国站、按英国站的转化目标与当地日期；没说站点时给合计并分站点列出。
4. **一个站点出问题不拖垮全部**：日本站连接失效时英国站照常回答，回答里写明「不含日本站」。
5. **业务人员看得懂**：设置里看到的是「英国站 · brand.co.uk · 转化目标：表单提交」，不是 `ptengine_profile_id`。
6. 第 2 / 3 / 5 期所有按档案的数据都挂在同一个「站点」上。

非目标（本期不做）：Meta / Google Ads 多账户（机制按通用形状设计，但只迁 Ptengine，见 Q4）；跨站访客去重（不同域名的 Cookie 本来就不同，做不到也不该假装）；汇率换算（见 §4.6）。

## 3. 叫法

| 地方 | 叫法 | 理由 |
|---|---|---|
| 本体（类型、维度、回答） | **站点**（英 Site，日 サイト） | 业务人员自己就说「英国站 / 日本站」；GA4 汇总媒体资源、Shopify Markets 一类产品在报表里也按「站点 / 市场」切；与本体里已有的「平台」维度并列好懂 |
| 资产库、导入、档案详情 | **Ptengine 档案** | Ptengine 自己的叫法（プロファイル / profile），档案是资产 |
| 二者关系 | 「站点 = 一个 Ptengine 档案」，设置里一行说明 | 一句话讲清楚，不再解释第二遍 |

站点的名字 = 档案资产名（单一事实来源；资产改名，本体里的站点名跟着变，见 A16）。技术编号（sid）只出现在「技术细节」里。

## 4. 数据模型

### 4.1 本体设置：账户清单（`accounts`）

`OntologySettings`（`shared/ontology/types.ts:437`）加一个结构化字段，替换三个 Ptengine 单值设置：

```ts
export type OntologySettings = {
  // …原有字段不变（values 只留单值设置：Meta 广告账户等）
  /** 一个平台接多个账户时的清单（本期只有 ptengine；顺序 = 界面与回答里的排列顺序） */
  accounts?: Partial<Record<Platform, SourceAccount[]>>;
};

export type SourceAccount = {
  /** 平台里的编号（Ptengine：sid） */
  id: string;
  /** 每个账户自己的设置（数据包里标 perAccount 的项）：Ptengine 的 goal_id */
  values: Record<string, string>;
  addedAt: number;
  addedBy: string;
  /** 怎么加进来的：import 导入档案时自动 / settings 人在设置里加 / agent 对话里确认 / default 生成默认本体时 */
  addedVia: "import" | "settings" | "agent" | "default";
};
```

- **不存名字、域名、时区、状态**：这些从档案行（`ptengine_profiles`）和资产读，永远是当前值，不会有改名后残留（与 A16「存 sid、换档案 / 改名后重写」同一原则，这里干脆不存副本）。
- 删掉 `values.ptengine_profile_id`、`ptengine_site_domain`、`ptengine_goal_id`；删掉 `COMPANION_SETTINGS`、`PICKABLE_SETTINGS` 里的 Ptengine 项（`siteDomain` 这个设置标记也随之删除，`landing-hosts.ts` 改为直接读档案的采集域名）。
- 写口唯一：`setAccounts(ctx, platform, next, { via })`（`server/ontology/defs.ts` 里与 `patchOntology` 同一事务、同一乐观锁），导入、设置页、Agent 都调它；变更进审计（`ontology.accounts.add/remove/update`）。
- 设置仍然**立即生效、不进草稿、不进版本历史**（与现有本体设置一致）。理由见 Q3。

### 4.2 数据包：按账户展开（`perAccount`）

`PlatformPack`（`server/ontology/packs/types.ts`）加：

```ts
/** 这个平台按账户清单展开：每个来源对清单里的每个账户各取一次，行上写账户编号 */
accounts?: {
  /** 每一行写进哪个属性（Ptengine："site"） */
  property: string;
  /** 账户实体类型名（Ptengine："site"） */
  entity: string;
};
```

`PackSetting` 加 `perAccount?: true`（Ptengine 的 `goal_id`），它出现在每个站点那一行里而不是全局设置里。

`SourceBinding`（`shared/ontology/types.ts:186`）加：

```ts
/** 对本体设置 accounts[platform] 里的每个账户各取一次；input / map 里可以用 {{account.id}}、{{account.<perAccount 设置>}}；取回的每行写 property = 账户编号 */
perAccount?: { platform: Platform; property: string };
```

Ptengine 数据包 v3（`PTENGINE_PACK_VERSION = "3"`）：
- 所有来源 `profileId: "{{account.id}}"`；留资来源 `conversions: ["{{account.goal_id}}"]`、`goal_{{account.goal_id}}_count`。
- 每个日类型加属性 **站点**（`site`，`identifier`，说明「这条数据来自哪个站点（Ptengine 档案）。问『英国站』『各站点』时按它分」，同义词：站点、网站、サイト、site、property、档案、プロファイル），`primaryKey` 前面加 `site`：`["site","visit_date"]`、`["site","visit_date","source_channel"]` …
- 新增实体类型 **站点**（`site`，`entity`，`live`）：主键 `site_id`；属性：站点名、主域名、采集域名、时区、转化目标（名字）、数据状态（正常 / 需要重新连接 / 没开通查询权限 / 档案在回收站）、Ptengine 档案编号（`identifier`，技术细节）。来源：档案来源的新读动作 `Get-Profile { profileId }`（在 Kumi 库里答，不调 Ptengine），`perAccount` 展开。站点的同义词由站点名 + 域名 + 档案名组成（运行时生成，不进定义；见 §6）。
- 每个日类型加关系「属于站点」（`many_to_one`，外键 `site → site.site_id`）。
- 所有指标 `dimensions` 加 `site`（`daily_dims("site", …)`）。
- `campaign_param`（活动参数）主键改为 `["site","utm_campaign"]`，两条 UTM 关系外键改为 `["site","utm_campaign"]`。跨平台关系「Meta 活动落地页 → 活动参数」（`withSiteLinks`）需要站点：活动落地页按落地页主机对站点（`landing-hosts.ts` 的 `normHost`，与站点采集域名同域或子域），得出 `site` 后按 `["site","utm_campaign"]` 对；对不上站点的落地页不连（与现在「对不上不提」同一规则）。
- 新增 AI 指令 `ptengine_sites_note`（挂 `site_visit_daily`，触发词：站点、各站、合计、全部站点、時差…）：「多个站点时，日期按各站点当地日期；访客数按站点相加，不跨站去重；各站点的留资按各自的转化目标算」。

不选站点、站点清单为空时：Ptengine 类型照常在本体里，取数返回「本体还没接 Ptengine 站点」+「导入 Ptengine 档案」（与现在缺设置的引导同一处，`publish.ts:430` 的必填检查改为「accounts.ptengine 非空」）。

### 4.3 取数引擎（`server/ontology/live.ts`）

- **展开**：`runSource` 遇到 `perAccount`，对「清单 ∩ 调用者看得到的档案」里每个账户渲染一次 input（变量多一个 `account`），每个账户内部照旧按日期块 / 分页 / 并发 / 重试；行上写 `site`。缓存键本来就含渲染后的 input（含 sid），不用改。
- **筛选下推**：查询条件里有 `site = X` / `site in (…)` 时，只展开这些账户（新的下推种类，不调用不需要的站点）——「英国站上周转化」只调英国站。
- **预算**：调用次数上限按站点数放大（交互式每个站点 25 次，总数不超过 `liveEngineMaxRows` 对应的上限；超出时按现有截断规则写明「只取了 N 个站点」，并建议按站点问或同步到 Kumi）。按平台限流照旧（同一 Ptengine 区域共享）。
- **部分成功按站点写**：某个站点失败（连接失效、没开通查询权限 `PROFILE_NOT_AUTHORIZED`、新版数据未开通）→ 其余站点照常；`LiveResult.failed` 带 `site`，`partialWarning` 写成「不含日本站：Ptengine 档案『日本站』的连接已失效」，修法沿用现有（「去重新连接」指向那个档案详情）。合计值标「部分站点」。
- **权限**：调用者在 Kumi 里看不到的档案，不展开，结果写「不含你没有权限查看的 1 个站点」（不写名字，避免泄露名字；见 Q2）。
- **时区**：`{{range.from}}`/`{{range.to}}` 仍是日历日期；Ptengine 按档案时区切日。「上周」「昨天」相对哪一天，按本体时区算出日历日期后发给每个站点（见 §4.5）。

### 4.4 同步与快照（`server/ontology/sync*.ts`）

- 同步行的主键含 `site`，`_oid` 由主键算（`shared/ontology/ids.ts`），两个站点不再互相覆盖。
- **覆盖范围按站点记**：同步覆盖（`coveredFrom` / `coveredTo` / 快照类型的 `covered`）从「每类型一份」改为「每类型 × 站点一份」（同步状态 `onto_sync_states` 现在按 `(workspaceId, ontologyId, source)` 唯一，`server/db/entities.ts:1386`；加 `partition` 列并入唯一索引，值 = 站点编号，不按账户展开的来源 `partition = ""`；游标、状态、失败计数都按分区记）。新站点加入 → 只为它排一次回填；指标的「覆盖到哪天」取所有在用站点的交集，回填中的站点在提示里点名（「日本站还在回填，算到 11-15 为止」）。
- 站点移出本体 → 停止它的同步，已同步的行按现有回收规则清掉（`server/ontology/retention.ts`）。
- 默认本体快照（`default-core.ts` 的 `CoreSnapshot`）里 Ptengine 平台的就绪判断改为「至少一个站点能取数」。

### 4.5 时区

- **日期 = 站点当地日期**。Ptengine 只提供按档案时区切好的日数据，换算成另一个时区需要小时级数据，做不到也不该近似。
- 「上周」按本体的「每周开始于」与本体时区算出日历日期（例：11-10 至 11-16），发给每个站点；每个站点返回自己当地这 7 天。合计 = 各站点各自当地 7 天相加。
- 站点时区不同时，**卡片出处与指标抽屉写明**「日期按各站点当地时间（英国站 伦敦时间、日本站 东京时间）」；全部站点同一时区时不写。
- 「今天」「昨天」的边界：本体时区已经到了周一、某站点当地还是周日时，那个站点的「今天」数还在增加——沿用现有回补窗口（`backfill.days = 1`）与「今天的数还在增加」提示，不另做机制。

### 4.6 币种

- Ptengine 现有数据包没有金额（访问、点击、留资都是次数），**本期没有币种问题**。
- 规则先定下（第 5 期站内触达、将来的转化价值会用到）：金额属性的币种跟站点（`site.currency`，取档案设置）；同一个指标里站点币种不同 → 不合计，按站点分开列，合计格写「币种不同，不合计」（与「今天」多币种不下结论同一规则）；不做汇率换算（见 Q5）。

### 4.7 比率与跨站合计的口径

| 指标 | 合计怎么算 | 说明 |
|---|---|---|
| 访问次数、浏览量、点击、留资数 | 各站点相加 | — |
| 访客数 | 各站点相加 | 不跨站去重（AI 指令写明；不同域名的访客本来就是不同 Cookie） |
| 跳出率、平均访问时长 | 分子分母分别相加再除（已按访问次数折算，`visitMap`） | 天然正确 |
| 留资率 | Σ 各站点留资数 ÷ Σ 各站点活跃访客 | 每个站点用**自己选的转化目标**；没选目标的站点不进分子分母，合计标「不含日本站（还没选转化目标）」 |

### 4.8 Agent 查询口径

- `describe_ontology` 的结果里多一段「站点」（运行时从清单生成，不进定义）：每个站点的名字、域名、时区、转化目标名、状态，加一句用法：「按站点问时 filters 写 site；用户没说站点时 groupBy 加 site，回答先给合计再分站点各一句；站点时区不同时第一句写明按各站点当地日期」。
- 站点名、域名、档案名作为 `site` 实体的叫法进 `resolve_entity`（模型声明「英国站 / UK / brand.co.uk / イギリスサイト」指的是哪个站点，规则不猜语言，见「不靠规则猜语言/意图」）。
- `compute_metric`：`filters: { site: "<sid>" }` 或 `groupBy: ["site"]`；不改工具形状（维度机制已支持）。
- 问到没接进本体的站点（「美国站上周访问」，工作空间里没有这个档案）：回答「Kumi 里还没有美国站的 Ptengine 档案」+ 导入档案的入口卡（A17 的初始化工具）；有档案但被人移出了本体：说明并给「加回本体」确认卡。
- 回答卡片出处：「来自 Ptengine · 英国站」/「来自 Ptengine · 2 个站点（英国站、日本站）」。

## 5. 导入与初始化：自动加入

### 5.1 导入时

`importProfiles`（`auth.ts`）对**每一个**导入的档案调 `addOntologySite(ctx, sid, { via: "import" })`（取代 `connectOntologySource`）：
1. 没有公共本体 → 什么都不做（之后生成默认本体时，清单 = 工作空间里全部已连接的档案，`addedVia: "default"`）。
2. 已在清单里 → 不动。
3. 否则追加到清单末尾。
4. **转化目标**：档案只有一个目标 → 直接用；有多个 → 留空、完成页给一行「选日本站的转化目标」（下拉就地选，不跳页）；读不到目标列表 → 同样留空、给「重试」。不按名字猜目标（同名不等于同口径）。
5. 公共本体里还没有 Ptengine 类型 → `ensurePlatformPack`（已有逻辑，只调一次，不按档案重复）。

`ImportResult.ontology` 改为 `{ status: "added" | "kept" | "none" | "failed"; sites: number }`（加入后本体共有几个站点）。

### 5.2 初始化清单（`init.ts`、`shared/ptengine.ts`）

`PtengineInitView.ontology` 的 `other` 状态删除，改为：

| 状态 | 完成页那一行 | 动作 |
|---|---|---|
| `ready` 且是第一个站点 | 「本体：接上了英国站的数据，现在就能问」 | — |
| `added`（`sites ≥ 2`） | 「本体：日本站加进了本体，和英国站一起统计」说明「全站合计现在包含 2 个站点；问『日本站…』只看日本站」 | 「从本体移除」（可撤回，见 §7.4） |
| `goal`（加入了但没选转化目标） | 「选日本站的转化目标」说明「留资数、留资率按它算；不选时合计不含日本站的留资」 | 就地下拉 + 「保存」 |
| `review` | 「本体：Ptengine 数据包已放进本体草稿」（已有） | 「去本体确认 N 项」 |
| `running` / `failed` / `later` | 已有 | 已有 |

`initItems` 里 `goal` 记作 `todo`；`added` 记作 `done`。

### 5.3 档案进回收站、恢复、彻底删除

- 进回收站**不再被拦**（删掉 `assertProfileUnused` 的 409 `profile_in_use`）：确认对话框写明「本体将不再取『日本站』的数据；恢复后自动接回」。清单里的这一行保留，状态「档案在回收站」，取数跳过并在结果里说明。
- 恢复 → 自动接回（清单本来就在）。
- 彻底删除 → 从清单移除，停同步、清同步数据。
- `profileDependents` 改为查 `accounts.ptengine[].id`；档案详情「用在哪」写「本体『公共本体』的站点之一」。

## 6. 本体页怎么展示（40+ 规模）

原则：站点只是一个维度。只有带站点的类型 / 指标出现站点控件；本体页不加全局站点开关（40+ 类型里大部分来自 Meta / Shopify / 团队维护，没有站点，全局开关会让人以为它们也被筛了）。

### 6.1 本体设置 ·「数据源」

`OntologySettingsDrawer` 的「来源参数」拆成两块：
- **Ptengine 站点**（新，排第一）：一张列表，每行一个站点——站点名、采集域名、时区、转化目标（下拉，就地改）、状态点（正常 / 需要重新连接 / 没开通查询权限 / 新版数据未开通 / 档案在回收站）、行菜单（在资产库打开、从本体移除）。列表上方一句说明：「每个站点是一个 Ptengine 档案。站点之间合计统计，也可以按站点分开看。导入新档案会自动加进来。」列表下方「添加站点」：弹出工作空间里还没加入的已导入档案（勾选，可多选）+「导入新的 Ptengine 档案…」（在当前位置打开导入对话框，导入完自动加入，不跳页）。
- **其他来源参数**（原有，留给 Meta 广告账户等单值设置）：标签改成数据包里的业务名（「Meta 广告账户」），技术键名移到说明行末尾的「技术细节」里（顺带修掉现在用 `<Code>{key}</Code>` 当标签的问题，只对有数据包标题的项生效）。

形态：只有一个站点时列表照样显示一行（不藏），「添加站点」仍在；没有站点时空状态「还没有 Ptengine 站点 · 导入 Ptengine 档案」；成员只读（无下拉、无菜单）。修改即时保存（与现有设置一样点「保存」生效；移除走确认 + 撤销 toast）。

### 6.2 指标抽屉（`MetricDrawer`）与指标页签

- 「怎么算」区加一行「站点」：「2 个站点合计（英国站、日本站）；可以按站点分开」。站点时区不同时，「按时间看」写「日期按各站点当地时间（英国站 伦敦、日本站 东京）」。留资类指标多一行「转化目标：英国站『表单提交』、日本站『購入完了』」。
- 「试算」加「站点」选择（全部站点 / 单个站点，多选），「分组」选项里多「站点」。结果在按站点分组时显示每站点一行 + 合计行；某站点失败时那一行写原因和「去重新连接」，合计标「部分站点」。
- 指标页签的列表不加列（40+ 指标下不加宽），只在带站点维度的指标「可按」里多出「站点」。

### 6.3 对象页签 / 数据视图

带站点的类型（网站每日访问等）表头工具条加「站点」筛选（多选，默认全部），表格首列显示站点名（经关系取标题）。不带站点的类型不显示这个控件。

### 6.4 业务地图与概览

- 业务地图里「站点」是一个节点（不按站点复制节点），6 个网站类型都连到它；节点副标题「2 个站点」。40+ 规模下网站这一组照现有分组规则折叠成「网站（Ptengine）· 7 类」。
- 概览「数据接入」里 Ptengine 那一行写「2 个站点：英国站、日本站」，有问题的站点点名（「日本站需要重新连接」）。
- 口径说明（`basisDecisions`）：「网站访问按 Ptengine 站点 英国站、日本站 统计的访问次数，合计为各站点相加」；超过 3 个时「按 5 个 Ptengine 站点（英国站、日本站等）」。

## 7. 交互细节

### 7.1 添加站点

弹层列出「可以加的档案」（已导入、未加入、调用者看得到）；每行档案名 + 域名 + 状态；勾选后「加入本体」。没有可加的 → 只显示「导入新的 Ptengine 档案…」。加入后 toast「已加入英国站 · 撤销」。

### 7.2 选转化目标

下拉列出该档案的目标（`List-Catalog kind=goals`，按档案取）；加载中骨架；读不到时「没能读到日本站的目标 · 重试」；改目标是口径变化：保存时 toast 写「日本站的留资数改按『購入完了』算」。

### 7.3 状态

| 状态 | 设置里那一行 | 取数时 |
|---|---|---|
| 正常 | 绿点「正常」 | — |
| 需要重新连接 | 橙点 + 「重新连接」（档案管理者）/「请 X 重新连接」 | 跳过，结果写「不含日本站：连接已失效」 |
| 没开通查询权限 / 新版数据未开通 | 橙点 + 原因 +「到 Ptengine 开通 ↗」 | 跳过并说明 |
| 档案在回收站 | 灰点「档案在回收站」+「恢复」 | 跳过并说明 |
| 没选转化目标 | 目标格「还没选」橙字 | 留资类跳过该站点并说明 |

### 7.4 移除与撤回

「从本体移除」确认对话框：「移除后，本体的合计不再包含日本站，问『日本站…』会回答它没接进本体。档案本身不受影响，随时可以加回。」主按钮「移除」；完成 toast「已移除日本站 · 撤销」（撤销 = 原样加回，含转化目标）。

### 7.5 键盘与读屏

站点列表是 `role="list"`，每行可聚焦，`Enter` 打开行菜单；下拉与菜单 `Esc` 关闭并把焦点还给触发按钮；状态点带文字（不只靠颜色）。

## 8. 对后续各期的影响

| 期 | 影响 | 要改的 |
|---|---|---|
| 第 2 期 区块数据 | 页面的区块数据**必须**按页面所在域名的档案取，而不是「本体的站点」——没有 C1 时日本站页面的区块数据取不到 | 区块指标类型带 `site`；来源 `profileId` 取自页面（落地页 → 域名 → 档案），不按清单展开；落地页对象加「站点」关系（域名归属档案 = 站点） |
| 第 3 期 A/B 测试 | `ab_tests` 已记 sid；本体「A/B 测试」「测试版本」「测试日成绩」（原生接入 Task 23，数据包 v4）每行都带 `site`（档案 sid）与 `site_name`，不读设置里的单个站点；设计里已有「A/B 测试 → 站点」关系，现在有了真实的站点类型可连 | 加外键 `ab_test.site → site.site_id`（另两个类型经 `ab_test` 走到站点），`site_name` 改经关系取 |
| 第 5 期 站内触达 | 每条触达属于一个档案；从本体人群出发时人群要限定在那个站点（Ptengine 访客身份按档案）；日成绩带 `site` | 新建触达时「投到哪」决定站点；人群预览只数该站点的访客 |
| 「今天」广告落地页信号（`siteSignals`） | 活动访问按活动参数对齐：活动只落在自己的站点，跨站相加不失真；全站访问骤降检查要按站点（不然日本站埋点坏了会被英国站淹没） | 全站骤降按站点判断，信号文案点名站点 |
| 网站 × 广告指标（`withSiteMetrics`） | 点击到站率等按活动参数归因，汇总跨站 | 无需改口径；出处写站点 |
| 先答后建 / 默认本体 | 生成时站点 = 全部已连接档案；不再需要「选一个站点」的候选卡 | 删掉 Ptengine 的 `state: choose` 分支与 `suggestSite` 的站点候选用途（`landing-hosts` 留给 §4.2 的活动落地页 → 站点） |

## 9. 迁移（未上线，直接改）

- 数据包升 v3，删掉 v1/v2 的 Ptengine 设置键与 `siteDomain`；`shared/ontology/upgrade.ts` **不加**旧键改写分支。
- 本地 / 测试库一次性脚本（放进未上线的迁移序列，跑一次即删，不留运行时兼容）：把 `values.ptengine_profile_id` + `ptengine_goal_id` 转成 `accounts.ptengine = [{ id, values: { goal_id } }]`，并把工作空间里其余已连接档案追加进去；公共本体草稿按 v3 重新套 Ptengine 片段（主键变化走评审，`ensurePlatformPack` 已有逻辑）；已同步的 Ptengine 行清掉重新回填（主键变了）。
- 文档同步改：`docs/ARCHITECTURE.md`（Ptengine 包、导入优先两段）、`docs/API.md`（导入结果、初始化视图）、帮助站 `data/ptengine-profiles.md`、`data/ptengine.md`、`ontology/data-packs.md`、`ontology/public-and-scenario.md`（三语）。

## 10. 测试要点

只测改到的路径（「测试量要相称」）：
1. **纯函数**：`perAccount` 渲染（`{{account.id}}`、`{{account.goal_id}}`）；主键含站点后两站同日不冲突；跨站合计、比率（跳出率按访问加权、留资率跳过没选目标的站点）；`basisDecisions` 多站措辞。
2. **取数**：两个档案（假后端）各返回不同数 → 合计 = 和、按站点分组各一行、`site` 筛选只调一个站点（断言调用次数）；一个站点 409 → 另一个照常、结果 partial 且点名；调用者看不到一个档案 → 跳过并写「不含你没有权限查看的 1 个站点」。
3. **导入**：一次导入两个档案 → 两个都进清单；再导入第三个 → 追加；已在清单 → 不重复；只有一个目标 → 自动选上；多个目标 → `goal` 待办；并发导入（双实例）清单不丢项（乐观锁）。
4. **回收站**：进回收站不被拦、取数跳过、恢复后接回；彻底删除从清单移除。
5. **同步**：新站点加入只回填它；覆盖范围取交集、提示点名回填中的站点。
6. **Agent 小对照**（模型可见改动：describe 的站点段、AI 指令）：真实模型 + 真实测试档案，「英国站上周转化」「上周转化」「日本站哪个落地页跳出最多」「美国站上周访问」（不存在）各 2 次，基线 / 修后对比；检查取对站点、合计 + 分站、时区说明、不存在时给导入入口。
7. **界面**：设置抽屉、指标试算、完成页的全部状态在 1440 / 1024 两宽不遮挡不截断；键盘可达。
8. 回归：sqlite 与 pg 各跑一次全量（合并后统一跑）。

## 11. 实现任务拆分（建议）

| # | 任务 | 规模 | 依赖 |
|---|---|---|---|
| T1 | 类型与写口：`OntologySettings.accounts`、`SourceAccount`、`setAccounts`（乐观锁、审计）；设置接口收发 `accounts`；必填检查改为清单非空 | M | — |
| T2 | 引擎：`SourceBinding.perAccount` 展开、`{{account.*}}` 渲染、站点筛选下推、按站点预算、按站点部分成功与权限跳过 | L | T1 |
| T3 | Ptengine 数据包 v3：`site` 属性 / 主键、`site` 实体 + `Get-Profile` 读动作、关系、维度、`campaign_param` 复合键、AI 指令、目标改 `perAccount` | M | T2 |
| T4 | 同步状态按站点分区（`onto_sync_states.partition`）、新站点只回填它、移除时停同步清数据 | M | T3 |
| T5 | 导入与初始化：`addOntologySite`（每个档案）、目标自动选、`ImportResult.ontology` 与 `PtengineInitView.ontology` 新状态、完成页就地选目标与「从本体移除」；回收站不拦 + 恢复接回；`profileDependents` 改查清单 | M | T1 |
| T6 | 默认本体 / 先答后建：站点 = 全部已连接档案；删 Ptengine 的选站点候选；`basisDecisions` 多站措辞；活动落地页按主机对站点（`withSiteLinks`） | S | T3 |
| T7 | 本体设置「Ptengine 站点」列表（添加、移除、目标、状态、空 / 只读）；「其他来源参数」改业务名标签 | M | T1、T5 |
| T8 | 指标抽屉站点行与试算站点选择 / 分组、对象视图站点筛选、业务地图节点副标题、概览数据接入 | M | T3 |
| T9 | Agent：`describe_ontology` 站点段、站点叫法进 `resolve_entity`、出处写站点；不存在 / 被移除站点的回答与卡片；小对照 | S | T3 |
| T10 | 「今天」全站骤降按站点、信号点名站点 | S | T3 |
| T11 | 一次性迁移脚本；文档与三语帮助站 | S | 全部 |
| T12 | 收尾整改批次 3 留下的单站点痕迹：① `server/integrations/ptengine/init-tool.ts` 的 `forModel` 里「本体目前接的是「X」的数据（一个本体只接一个站点）」改成按站点清单说（这个档案在不在本体里、要加进来去设置）；② 落地页类型（`server/landing-pages/ontology.ts`）加外键关系 `landing_page.site → site.site_id`，删掉 `site_name` 副本（站点名经关系从站点实体取，改名不再要后台重写）、`lp_onto_rewrite` 只留按域名换档案那一种 | S | T3 |

| T13 | 落地页区块（`landing_page_block`，原生接入 Task 17 已做）接到站点清单：① 区块行按本体的站点清单过滤（现在按调用者看得到、区块数据已接上的全部页面出，每行已带 `site` = 档案 sid）；来源 `List-Page-Blocks` 不按账户展开（页面本身决定站点），在 Kumi 里按清单筛；② 加外键 `landing_page_block.site → site.site_id`，`site_name` 改经关系取；③ 数据包版本：Task 17 已用掉 v3、原生接入 Task 23（A/B 测试三个类型）v4、Task 28（人群）v5、Task 31（站内触达、触达日成绩）v6、Task 32（站内触达的可选 A/B 三个属性）v7（`PTENGINE_PACK_VERSION = "7"`），本设计 §4.2 的「数据包 v3」顺延为 v8，升级走 `upgradePlatformPack`（版本记在设置 `packs`，人确认过的本体进草稿评审） | S | T3 |

关键路径：T1 → T2 → T3 →（T4、T8、T9 并行）；T5、T7 可与 T2 并行。

## 12. 需要用户确认的问题（附推荐）

| # | 问题 | 推荐 | 理由 |
|---|---|---|---|
| Q1 | 跨站汇总按什么日期？ | **各站点当地日期**，时区不同时卡片写明 | Ptengine 只有按档案时区切好的日数据，换算到统一时区需要小时级数据；各站当地日期也是业务人员看各站后台时的口径 |
| Q2 | 成员看不到某个档案（资产可见范围没分享给他）时，本体合计里含不含它？ | **不含**，回答写「不含你没有权限查看的 1 个站点」（不写站点名） | 权限全在 Kumi（§15.2）：数据可见性跟档案资产走；如果想让全员都看到，把档案分享给全员即可 |
| Q3 | 导入新档案自动加入，是否要人在本体里确认（进草稿）？ | **不进草稿，立即生效**；完成页那一行写清「全站合计现在包含 2 个站点」并给「从本体移除」，撤回一步到位 | 导入本身就是人的明确动作；站点清单是本体设置（和换广告账户一样立即生效），不是定义变更；进草稿会让「导入即能问」退化成多一步确认 |
| Q4 | Meta 广告账户、Google Ads 客户账号要不要同时支持多个？ | **本期不做**；机制按通用形状设计（`accounts[platform]`、`perAccount`），有真实需求时只需改数据包 | 只修有真实失败例的问题（「不要过度设计」）；现在的真实失败只在 Ptengine 多站点 |
| Q5 | 将来有金额且站点币种不同时，合计怎么办？ | **不合计、按站点分开列**，不做汇率换算 | 汇率口径（哪天的汇率、谁的汇率）本身是一个要团队定的口径；与「今天」多币种不下结论一致。真要换算时作为单独口径设置再做 |
| Q6 | 各站点的转化目标不同（英国站「表单提交」、日本站「購入完了」），留资合计是否直接相加？ | **相加**，指标抽屉与回答出处列出每个站点用的目标；没选目标的站点不计入并说明 | 「留资」在业务上就是「各站点的转化」；目标由人逐站选定，等于人确认了它们算同一类事 |
| Q7 | 档案被本体用着，还要不要拦住进回收站？ | **不拦**，确认框写明影响；回收站里的站点取数跳过，恢复后自动接回 | 现在的 409 是单站点时代的保护；多站点下进回收站可逆、影响可说清，拦住反而多一步去设置页 |
