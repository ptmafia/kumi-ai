# 本体模块术语与文案系统检查（2026-10-11）

用户要求（2026-10-11）：「本体部分 共享核心特别不容易懂，你文案需要做一次系统检查，不能为了容易理解搞的不专业，应该关注大众认知和主流竞品」。之前的两条要求：「不要自己造，调研一下市场上的竞品看看人家文案命名参考，自己造的大白话会显得不专业」；「本体也要给人看，人看不懂肯定不行」。

原则沿用 [copy-style.md](../copy-style.md) 第 4 节和 [2026-10-10-terminology.md](2026-10-10-terminology.md)：**名称用行业通用术语，白话解释只放在说明行**。本文只做调研、出方案，没有改产品代码。代码基线是 `feat/ontology-p1`（6ff5a284）。

---

## 0. 结论

1. **「本体」这个名字保留，不换成「语义层 / 指标体系 / 数据模型」。**
   - Palantir 和 Microsoft Fabric IQ 的官方中文都写「本体」，日文都写「オントロジー」。
   - 国内媒体（界面新闻、虎嗅）和厂商（滴普）也都叫「本体」。
   - 「语义层」「指标体系」只覆盖指标和口径。Kumi 的本体还管对象、关系、动作和规则，这一点 Aloudata 和 Microsoft 都明确区分过。
   - 营销人对这个词陌生，办法是**给名称配一行固定的说明**（第 3 节），第一次出现的地方加英文「本体（Ontology）」。不在名称里造副标题。
2. **「共享核心 / 场景」改成「公共本体 / 场景本体」**。列表、页签这些空间小的地方简写成「公共 / 场景」。
   - 英文：Shared ontology / Scenario ontology。
   - 日文：共通オントロジー / シナリオ別オントロジー。
   - 依据：「公共」这个说法有阿里 OneData（数据公共层 CDM）和 FineBI 6.0（公共数据）的先例；「场景」有 DataWorks 的先例（「面向具体业务场景」）。两半都挂在「本体」这个正式名称上，读的人马上知道这是同一种东西的两层。
   - 「核心」没有任何主流产品这样用，读起来像 CPU 或「核心业务」，这是用户觉得难懂的根源。
   - 「共享」和 Kumi 的「分享 / 共享给成员」（权限）撞词，所以中文选「公共」。英文 Shared 不会撞词（分享在英文界面里写 Share），又和 Palantir 的 shared ontology、Power BI 的 shared semantic model 一致。
3. **对照竞品后，另外有 4 类问题要改**：
   - **自造词**：也叫、映射包、硬伤、业务地图、我方口径、数据存在 Kumi。
   - **把技术词露给业务用户**：实例、约束、核心类型。
   - **一词多义**：「说明」同时指 description 和 guidance；「负责人」同时指对象的负责人和资产的所有者。
   - **英日译名不统一**：同一个概念有 2–3 种译法，共 9 处（第 2.3 节）。
   - 「使用缺口」规定只在文档里用，但它出现在了自动规则的条件和审计记录里。
4. **数据字段名、接口、数据库都不用改。**
   - 内部标识 `core`、`uses`、`extends`、`segments`、`guidance`、`perspective: "ours" | "platform"` 用户看不到，保持原样。
   - 要改的是：中文源文案（同时也是 i18n 的键）、英日词典、Agent 提示词与工具描述、SKILL、README / docs、测试里的断言字符串。
   - 全部做完估计 **3.5–4.5 个工作日**，详细拆分见第 6 节。

---

## 1. 竞品调研摘要

**来源可信度说明**
- Microsoft Learn 的 Fabric 和 Power BI 中日文页面标了 `ms.translationtype: MT`（机器翻译）。
- Palantir 的 `/docs/zh`、`/docs/jp` 页面顶部写明「由 AIP 机器翻译，未校对」。
- Tableau 帮助中心的中日文是人工本地化。
- dbt、Cube 只有英文文档。Snowflake、Databricks 有日文、没有中文。
- 下表里「MT」表示机器翻译，「未核」表示没打开官方页面原文。

| 概念 | Palantir Foundry | Microsoft Fabric IQ 本体 | Power BI 语义模型 | dbt / Cube / Looker | Snowflake / Databricks | Salesforce Data 360 / Tableau | 国内 | 日本 |
|---|---|---|---|---|---|---|---|---|
| 整体 | Ontology / 本体（MT）/ オントロジー | ontology item / 本体（预览）项目 / オントロジー（MT） | semantic model / 语义模型 / セマンティック モデル | dbt: semantic model；Looker: model / 模型 / モデル | semantic view / セマンティックビュー；metric view / メトリクスビュー | Data Model Object / 数据模型对象 / データ モデル オブジェクト | 阿里：数仓规划、数据模型；Kyligence：语义层、指标平台；滴普：业务本体 | Treasure Data：マスターセグメント（数据模型） |
| 类型 | Object type / Object类型（MT）/ オブジェクトタイプ | entity type / 实体类型 / エンティティ型 | table | dbt: entity；Cube: cube；Looker: view / 视图 | logical table / 論理テーブル | DMO | Dataphin 3.3：维度改叫「业务对象」 | 属性テーブル / 行動テーブル |
| 实例 | Object / オブジェクト | entity instance / 实体实例 / エンティティ インスタンス | row | — | — | record | 神策：用户、物品 | ユーザー（KARTE） |
| 属性 | Property / 属性 / プロパティ；Shared property / 共享属性 / 共有プロパティ | property / 属性 / プロパティ | column | dimension / 维度 / ディメンション | dimension / ディメンジョン | field | 神策：事件属性、用户属性 | 属性 |
| 关系 | Link type / 链接类型 / リンクタイプ | relationship / 关系 / 関係 | relationship / 关系 / リレーションシップ | join / 联接 / 結合 | relationships / リレーションシップ | relationship | — | — |
| 度量 | — | — | measure / 度量值 / メジャー | measure（dbt 新规范改叫 simple metric）；Looker 衡量（MT）/ メジャー | measure / メジャー | Tableau：度量 / メジャー | — | — |
| 指标 | — | metric / 指标、度量（MT 混用）/ メトリック、指標 | — | metric | metrics / メトリクス | Tableau Pulse：metric definition / 指标定义 / メトリクス定義 | 阿里：原子指标、派生指标、统计口径 | 指標 / メトリクス并存 |
| 口径 | — | — | — | — | — | — | 阿里：统计口径；网易有数等：业务口径 / 技术口径 | 定義 |
| 分群 | Object set / 对象集 | — | — | Cube：segment（预定义筛选） | — | Segment / 细分 / 顧客区分、セグメント | 神策、火山：用户分群 | セグメント（KARTE、b→dash、Treasure Data） |
| 动作 | Action type / 操作类型（MT）/ アクションタイプ | — | — | — | — | — | — | — |
| 约束 / 规则 | — | rule / 规则 / ルール | — | — | — | Salesforce：Validation Rules（未核） | — | — |
| 给 AI 的说明 | — | — | AI instructions / AI 说明 / AI 命令（MT）；verified answers / 已验证答案 | — | Databricks Genie：instructions / カスタム指示 | — | — | — |
| 同义词 | — | — | Q&A 同义词 synonyms（未核） | — | Snowflake：synonyms | — | — | — |
| 基准问题 | — | — | — | — | Databricks：benchmarks / ベンチマーク，benchmark question / ベンチマークの質問，accuracy / 精度；Snowflake：verified query / 検証済みクエリ | — | — | — |
| 共享层 / 场景层 | shared ontology / private ontology（与 space 一一对应，用于跨组织协作） | 「共享业务词汇」，一次定义，处处复用 | shared semantic model + 复合模型 | dbt Mesh：hub（foundational）/ spoke project | Unity Catalog：catalog / schema | data space / データスペース | 阿里：数据公共层 CDM / 数据应用层 ADS；DataWorks：数据集市（面向业务场景）；FineBI：公共数据 / 我的分析 | 共通データモデル（Microsoft CDM） |
| 生命周期 | branch → proposal → merge | version history（命名版本、恢复） | — | — | Databricks：sandbox / production | 发布细分 | — | — |

**主要来源**
- Palantir 核心概念：https://www.palantir.com/docs/foundry/ontology/core-concepts/ ，中文 https://palantir.com/docs/zh/foundry/ontology/core-concepts/ ，日文 https://palantir.com/docs/jp/foundry/ontology/core-concepts/ ，共享本体与 space：https://www.palantir.com/docs/foundry/ontologies/ontologies-overview/
- Microsoft Fabric IQ 本体：https://learn.microsoft.com/zh-cn/fabric/iq/ontology/overview ，https://learn.microsoft.com/ja-jp/fabric/iq/ontology/overview ，IQ 总览（本体 vs 语义模型）：https://learn.microsoft.com/zh-cn/fabric/iq/overview
- Power BI：计算组 https://learn.microsoft.com/zh-cn/power-bi/transform-model/calculation-groups ，复合模型 https://learn.microsoft.com/zh-cn/power-bi/transform-model/desktop-composite-models ，共享语义模型 https://learn.microsoft.com/ja-jp/power-bi/connect-data/desktop-report-lifecycle-datasets ，为 AI 准备数据 https://learn.microsoft.com/en-us/power-bi/create-reports/copilot-prepare-data-ai
- dbt：semantic model https://docs.getdbt.com/docs/build/semantic-models ，Mesh 结构 https://docs.getdbt.com/best-practices/how-we-mesh/mesh-3-structures.md ，model access https://docs.getdbt.com/docs/mesh/govern/model-access
- Looker 术语：https://docs.cloud.google.com/looker/docs/lookml-terms-and-concepts?hl=zh-cn （另有 `?hl=ja` 日文版）
- Cube：https://docs.cube.dev/docs/data-modeling/cubes.md
- Snowflake：semantic view https://docs.snowflake.com/ja/user-guide/views-semantic/overview ，已验证查询 https://docs.snowflake.com/ja/user-guide/snowflake-cortex/cortex-analyst/verified-query-repository
- Databricks：benchmarks https://docs.databricks.com/aws/en/genie/benchmarks （日文 https://docs.databricks.com/ja/genie/benchmarks.html ），metric view https://docs.databricks.com/ja/metric-views/index.html
- Salesforce Data 360 术语（Tableau 帮助）：https://help.tableau.com/current/online/zh-cn/tableau_next_sf_datacloud_terms.htm ，细分：https://help.tableau.com/current/online/zh-cn/segments.htm ，数据空间：https://trailhead.salesforce.com/ja/content/learn/modules/data-spaces-in-data-cloud-quick-look/explore-data-space-functionality
- Tableau Pulse：https://help.tableau.com/current/online/zh-cn/pulse_create_metrics.htm （日文版是 ja-jp）
- 阿里 DataWorks 数仓规划：https://help.aliyun.com/zh/dataworks/user-guide/data-planning-overview ，分层：https://help.aliyun.com/zh/dataworks/principles-for-using-data-at-different-data-layers ，Dataphin 核心概念：https://help.aliyun.com/zh/dataphin/product-overview/core-concepts
- FineBI 6.0 公共数据：https://help.fanruan.com/finebi-en/doc-view-2093.html
- 神策数据模型：https://docs.sensorsdata.com/sa/docs/tech_knowledge_model
- KARTE：https://support.karte.io/guide/specification/aboutuser
- Treasure Data マスターセグメント：https://docs.treasure.ai/ja/products/customer-data-platform/data-workbench/parent-segments.md
- 本体在国内：界面新闻 https://www.jiemian.com/article/14757749.html ，虎嗅 https://www.huxiu.com/article/4835943.html ，Aloudata《本体论 vs 语义层》https://gitcode.csdn.net/6a180d5910ee7a33f27625bd.html

**没核实到的**
- Palantir 中文里 shared ontology、space 的译法。
- Power BI「共享语义模型」的中日文界面原文。
- Salesforce 中文里 Validation Rules 叫什么（一般写「验证规则」），日文是否叫「入力規則」。
- b→dash 的指标名。
- 网易有数、GrowingIO 的官方帮助（没找到）。

---

## 2. 全量术语对照表

**怎么读这张表**
- 「当前」一列取自 `shared/i18n/locales/{en,ja}/ontology.ts` 的实际译文。一个概念有多种译法时全部列出。
- 「影响面」一列的缩写：
  - U = 界面，包括 src 和 i18n 的三份词典。
  - P = Agent 提示词与工具描述（server/ontology/*-tools.ts、runtime.ts、agent-draft.ts）。
  - S = 构建助手的 SKILL 与 references。
  - D = README、docs/。
  - T = 测试与走查脚本里的断言字符串。
  - F = 数据字段名或接口。所有条目 F 都是「否」。
- 次数是在 worktree 里 grep 中文源词的出现次数，格式为 src / server / shared(不含词典) / SKILL / docs / tests，用来估工作量。
- 优先级：P0 = 用户点名的或会造成误解的；P1 = 自造词或不专业；P2 = 只统一译法。

### 2.1 结构类

| # | 当前 中 / 英 / 日 | 推荐 中 / 英 / 日 | 依据 | 影响面与次数 | 优先级 |
|---|---|---|---|---|---|
| 1 | 本体 / Ontology / オントロジー | **不变**；第一次出现写「本体（Ontology）」，并配固定说明行（第 3 节） | Palantir、Fabric 官方中文都是「本体」，日文都是「オントロジー」；Fabric 把本体和语义模型并列，说本体是「共享业务词汇」 | 只改说明行：U、D | P0（只加说明） |
| 2 | 共享核心 / Shared core / 共有コア | **公共本体 / Shared ontology / 共通オントロジー**；短标签写「公共」 | 阿里 OneData「数据公共层」、FineBI「公共数据」、Microsoft「共通データモデル」、Palantir「shared ontology」；「核心」没有任何产品这样用 | U、P、S、D、T；共享核心 91/100/14/15/85/87，「核心」单独出现 155/231/69/23/445/252（要逐条看） | **P0** |
| 3 | 场景 / Scenarios / シナリオ | **场景本体 / Scenario ontology / シナリオ別オントロジー**；列表、面包屑、按钮里简写「场景 / Scenario / シナリオ」 | DataWorks「数据集市：面向具体业务场景的数据出口」；营销人对「场景」最熟；和「公共本体」对称 | 同上；场景 121/224/65/30/513/248。多数地方保留短写，只改标题、新建对话框、说明行 | **P0** |
| 4 | 核心类型 / 引用核心 v3 / 标「核心」/ Core types / コアのタイプ | **公共类型 / 引用公共本体 v3 / 标「公共」/ Shared types / 共通のタイプ** | 跟着第 2 条改 | 同第 2 条 | **P0** |
| 5 | 对象类型 / Object type / オブジェクトタイプ | **不变** | Palantir 原词；Fabric 叫 entity type / 实体类型。对象类型更贴近业务 | — | — |
| 6 | 实例（页签）/ Objects / オブジェクト | **对象 / Objects / オブジェクト**（「对象类型 / 对象」成对） | Palantir 是 Object type / Object；Kumi 的英日文已经是 Objects，只有中文写成「实例」。「实例」是开发词（copy-style 第 1 节第 3 条） | U、D、T；实例 75/377/14/0/568/234（server 里大量是「运行实例」，只改本体相关的） | P1 |
| 7 | 属性 / Properties / プロパティ；扩展属性 / Extension property / 拡張プロパティ | **不变** | Palantir、Fabric 一致 | — | — |
| 8 | 关系 / tab 写 Link types、正文写 Link / リンク | **关系 / Relationships / リレーションシップ** | Fabric、Power BI、Snowflake 都用 relationship；Power BI、Snowflake 日文写 リレーションシップ。只有 Palantir 用 link type，而且 Kumi 自己的英文就没统一（页签 Link types、正文 Link） | U（en/ja 约 74 条）、D | P1 |
| 9 | 人工关系 / manual link / 手動のリンク | **手动关联 / Manual relationship / 手動のリレーションシップ** | 跟着第 8 条 | U | P2 |
| 10 | 按编号对应 / Matched by ID / ID で対応 | **不变** | 白话、准确，和 copy-style 一致 | — | — |
| 11 | 约束 / Constraints / 制約 | **验证规则 / Validation rules / 入力規則** | Salesforce 的 Validation Rules 是 CRM 和营销运营人员最熟的叫法（中日译名待核）；Fabric 本体也用 rule。Kumi 已有「自动规则 / 分组规则」，凑成「X 规则」一家。「约束」是数据库词 | U、P、S、D、T；约束 40/126/79/13/316/162 | P1 |
| 12 | 说明（给 Agent 的 guidance）/ Guidance / ガイダンス | **AI 指令 / AI instructions / AI 指示**；对象和字段的 description 继续叫「说明 / Description / 説明」 | Power BI「AI instructions」、Databricks Genie「instructions / カスタム指示」、Fabric data agent「instructions」。现在的「说明」和 description 同名：「去补说明」（description）和「1 条说明」（guidance）出现在同一页 | U、P、S、D；说明 76/255/157/33/829/554（只改 guidance 的那部分，要人工挑） | **P0** |
| 13 | 也叫 / Also called / 別名 | **同义词 / Synonyms / シノニム** | Power BI Q&A 和 Snowflake semantic view 都叫 synonyms；「也叫」是自造口语 | U、P、D | P1 |

> 第 12 条为什么用「AI 指令」：copy-style 第 1 节第 8 条要求「不说 AI，说具体是谁」，但「AI instructions」是 Power BI 的界面原词，指的又正是写给所有 Agent 的指令。同时 Agent 设置里已经有一项「指令」，加「AI」能把两者分开。如果坚持不出现「AI」，备选是「回答指令 / Answer instructions / 回答の指示」。

### 2.2 指标与口径类

| # | 当前 中 / 英 / 日 | 推荐 中 / 英 / 日 | 依据 | 影响面与次数 | 优先级 |
|---|---|---|---|---|---|
| 14 | 指标 / Metric / 指標 | **不变** | 阿里、Tableau Pulse、Fabric、dbt 都用；日文 Fabric 也用「指標」 | — | — |
| 15 | 度量 / Measure / メジャー | **不变** | Power BI「度量值 / メジャー」、Tableau「度量」、Looker / Databricks「メジャー」 | — | — |
| 16 | 维度 / Dimensions / ディメンション | **不变** | 通用 | — | — |
| 17 | 口径 / Definition / 定義 | **不变** | 阿里「统计口径」、网易「业务口径」；Tableau Pulse 的「metric definition / メトリクス定義」 | — | — |
| 18 | 平台口径 / Platform-reported / 日文混用「プラットフォーム基準」和「プラットフォーム報告値」 | **平台口径 / Platform-reported / 媒体報告値** | 中英文不变。日本营销圈把广告平台叫「媒体」（Kumi 日文已经用「広告媒体」），「媒体管理画面の数値」是常用说法 | U（16 条）、P、S、T（177） | P1 |
| 19 | 我方口径 / Our definition / 日文混用「自社基準」和「自社定義」 | **自有口径 / First-party / 自社計測値** | 「我方」像谈判用语。First-party（一方数据）是营销通用词，「自社計測」是日本广告运营常用说法 | U（5 条）、P、S、D、T | P1 |
| 20 | 场景口径 / Scenario definition / シナリオの定義 | **不变** | 跟着第 3 条 | — | — |
| 21 | 试算 / Try it / 試算 | **不变** | 已按 copy-style | — | — |
| 22 | 暂不可算 / Can't calculate yet / まだ計算不可 | **不变** | — | — | — |
| 23 | 对账 / Reconcile / 日文混用「突き合わせ」和「照合」 | 中英文不变，**日文统一为「突き合わせ」** | 统一译法 | U（18 条） | P2 |

### 2.3 运营类

| # | 当前 中 / 英 / 日 | 推荐 中 / 英 / 日 | 依据 | 影响面与次数 | 优先级 |
|---|---|---|---|---|---|
| 24 | 分群 / Segments / セグメント | **不变** | 神策、火山「用户分群」；Salesforce「细分 / セグメント」；Cube「segment」；KARTE、b→dash、Treasure Data「セグメント」 | — | — |
| 25 | 负责人（对象的）/ Owner / 担当者 | 不变，但**和资产的「所有者」分开**：「负责人是你，建好后是草稿」改成「所有者是你…」；英文「You'll be the owner」不变；日文「作成した人が担当者」改成「オーナー」 | 现在同一个词同时指对象负责人（Salesforce「所有人」那一类）和资产所有者，日文也混用 | U（approvalSummary.ts 一处，另查 rules.ts 注释） | P1 |
| 26 | 动作 / Actions / アクション | **不变** | Palantir Action type；日文アクション。中文「操作」也常见，但 Kumi 其他地方已经统一用「动作」 | — | — |
| 27 | 自动规则 / Automated rule / 自動ルール | **不变** | Fabric Activator「规则 / ルール」；HubSpot、Salesforce 叫 workflow / flow，但 Kumi 的这个功能就是规则 | — | — |
| 28 | 分组规则 / Grouping rules / グループ化ルール | **不变** | 和第 11、27 条凑成同一家族 | — | — |
| 29 | 待处理 / 英文混用「to review」「To do」「needs attention」/ 日文混用「要対応」「対応待ち」 | 中文不变；**英文统一为 Pending，日文统一为「対応待ち」** | 统一译法；Kumi 评审里已经用 Pending | U（17 条） | P1 |
| 30 | 使用缺口（规定界面不出现，实际出现在自动规则条件、审计记录、错误信息里）/ usage gaps / 利用ギャップ | **改进建议 / Suggestions / 改善提案**；自动规则条件写「当本体出现新的改进建议时」 | copy-style 已规定界面不出现「缺口」；会话步骤名本来就是「记下本体要改进的地方」 | U（4 条）、P（rule-tools）、D | **P0** |
| 31 | 检查变化 / Check for changes / 変更を確認 | **不变** | Fivetran、Airbyte 叫 schema changes。按钮用白话动宾结构，本来就合适 | — | — |
| 32 | 自动应用 / Auto-apply / 自動適用 | **不变** | — | — | — |
| 33 | 本体变更 / Ontology changes / オントロジーの変更 | **不变** | Fabric「proposal-first」；Palantir「proposal」 | — | — |

### 2.4 数据接入类

| # | 当前 中 / 英 / 日 | 推荐 中 / 英 / 日 | 依据 | 影响面与次数 | 优先级 |
|---|---|---|---|---|---|
| 34 | 平台映射包 / Platform mapping pack / プラットフォームマッピングパック | **平台数据包 / Platform package / プラットフォームパッケージ**（带平台名时写「Meta 数据包」） | dbt packages、Salesforce data bundles（未核）都用 package；「映射」是实现细节（copy-style 第 1 节第 3 条） | U（18 条）、P（packs）、S（18）、D（118）、T | P1 |
| 35 | 营销起步模板 / Marketing starter template / マーケティング スターターテンプレート | **不变** | starter template 是通用说法 | — | — |
| 36 | 来源 / Sources / 日文混用「ソース」「取得元」「データの取得元」 | 中英文不变，**日文统一为「データソース」**（短写「ソース」） | Fabric、Palantir 日文都用 データソース | U（72 条里的日文部分） | P2 |
| 37 | 数据接入 / Data connections / データ接続 | **不变** | — | — | — |
| 38 | 实时查询 / Live queries / 日文混用「リアルタイム照会」「リアルタイムクエリ」 | 中英文不变，**日文统一为「リアルタイム照会」** | 统一译法；Power BI 的 DirectQuery 中文界面直接写英文，没有可借的中文词 | U（48 条） | P2 |
| 39 | 数据存在 Kumi / Stored in Kumi / Kumi に保存 | **导入到 Kumi / Imported to Kumi / Kumi にインポート**；组合写「实时查询 + 导入」 | Power BI 的存储模式就叫「导入 / インポート」 | U（12 条）、D | P1 |
| 40 | 人工维护 / 英文混用「Maintained in Kumi」「manually maintained」/ 日文混用「Kumi で管理」「手動管理」 | **团队维护 / Maintained in Kumi / Kumi で管理** | readable.ts 的来源分组本来就叫「团队维护」；英日文去掉「手动」那种译法 | U（15 条）、P、S、T | P1 |
| 41 | 已同步 / Synced / 同期済み | **不变** | — | — | — |

### 2.5 质量与发布类

| # | 当前 中 / 英 / 日 | 推荐 中 / 英 / 日 | 依据 | 影响面与次数 | 优先级 |
|---|---|---|---|---|---|
| 42 | 基准问题 / Benchmark questions / ベンチマーク質問 | 中英文不变，**日文改为「ベンチマークの質問」** | Databricks Genie 的 benchmark question 原词，日文原文是「ベンチマークの質問」 | U（28 条） | P2 |
| 43 | 可答率 / answer rate / 回答率 | **不变**；说明行写「能回答的基准问题占多少」 | Databricks 用的是 accuracy / 精度，但 Kumi 量的是「能不能答」，不是「答得对不对」，借用会误导 | — | — |
| 44 | 改前改后 / Before / after / 変更前後 | **变更前后对比**，行内短写「前后对比」；英文不变；日文「変更前後の比較」 | 「改前改后」偏口语；日文本来就是「変更前後」 | U（18 条）、shared/ontology/compare.ts、D | P2 |
| 45 | 硬伤 / Regression / 重大な誤り | **严重退步 / Regression / 重大な劣化** | 「硬伤」是口语；Regression 是测试领域原词，中文对应「回归 / 退步」，营销人更容易懂「退步」，加「严重」和普通「退步」区分 | U（3 条）、shared、D、T | P1 |
| 46 | 变好 / 退步 / 持平 | **不变** | — | — | — |
| 47 | 本体构建助手 / Ontology builder / 日文混用「オントロジー作成アシスタント」「構築アシスタント」「作成アシスタント」 | 中英文不变（短写「构建助手」，英文去掉「builder assistant」），**日文统一为「オントロジー作成アシスタント」** | copy-style 第 4 节已经规定 | U（41 条） | P1 |
| 48 | 本体构建（Agent 开关）/ Ontology builder / オントロジーの作成 | **不变** | 和「技能构建 / 应用构建」同一家族 | — | — |
| 49 | 发布 / 草稿 / 版本 / 回滚 | **不变** | 全行业一致 | — | — |
| 50 | 业务地图 / Business map / ビジネスマップ | **关系图 / Graph / グラフ** | Fabric IQ 叫 graph / 图 / グラフ；Palantir 有 graph 视图。「业务地图」是自造的 | U（3 条）、D | P2 |
| 51 | 数据视图 / Data view / データビュー | **不变** | Palantir Object View / Object Explorer 的通用说法 | — | — |
| 52 | 技术细节 / Technical details / 技術的な詳細 | **不变** | — | — | — |
| 53 | 本体设置 / 来源参数 / 去填写 | **不变** | 已对齐 Airbyte、Fivetran | — | — |

---

## 3. 「共享核心 / 场景」专节

### 3.1 这对概念是什么

- 公共的一份：全团队共用，放所有来自集成的对象类型、指标和来源，只能有一份，归工作空间所有者。
- 场景：每个场景引用公共这一份里的类型，再加自己的对象、口径、动作，单独发布，可以绑定不同的 Agent。
- 业界最接近的结构是两个：阿里 OneData 的「公共层 CDM → 应用层 ADS」（规范：「ADS 优先调用公共层」），以及 dbt Mesh 的 hub / spoke。

### 3.2 候选组合

| 候选 | 中 / 英 / 日 | 竞品先例 | 营销人认知度 | 专业感 | 问题 |
|---|---|---|---|---|---|
| **A. 公共本体 / 场景本体（推荐）** | 公共本体 / 场景本体；Shared ontology / Scenario ontology；共通オントロジー / シナリオ別オントロジー | 「公共」：阿里 CDM、FineBI 公共数据；「Shared」：Palantir shared ontology、Power BI shared semantic model；「共通」：Microsoft 共通データモデル；「场景」：DataWorks | 高：「公共」和「场景」都是日常词 | 高：两半都挂在正式名称「本体」上，结构一眼能看懂 | Palantir 的 shared ontology 原意是跨组织，但中文用户不会接触到这一层，不影响理解 |
| B. 共享本体 / 场景本体 | 共享本体 / 场景本体；英日文同 A | Fabric 中文「共享业务词汇」、Power BI「共享语义模型」 | 高 | 高 | 「共享」和 Kumi 的分享权限（「共享给成员」「分享」）撞词，用户会以为是「别人分享给我的本体」 |
| C. 公共层 / 应用层 | 公共层 / 应用层；Common layer / Application layer | 阿里 OneData、数仓分层 | 低：营销人不熟 CDM、ADS 这套 | 数据团队眼里很专业 | 「应用层」和 Kumi 的「应用」撞词；分层是工程概念 |
| D. 基础模型 / 业务场景 | — | — | 中 | 低 | 「基础模型」普遍会被理解成大模型（foundation model），日文「基盤モデル」也一样；还丢了「本体」这个名称 |
| E. 主题域 / 业务域 | — | DataWorks、Dataphin | 低 | 中 | 数仓行话，而且「域」是分区，不是「共用 + 扩展」 |

**推荐 A，理由：**
1. 用户卡在「核心」上。换成「公共」，任何人都知道是大家共用的那一份。
2. 「场景」保留，营销人自己就这么说（「大促复盘场景」）。
3. 两个名字都以「本体」结尾，读的人知道它们是同一种东西，而不是两种功能。
4. 英文 Shared ontology 能在 Palantir 和 Power BI 里找到同构的说法；日文「共通」借的是 Microsoft 的「共通データモデル」，而不是自造的「共有コア」。

### 3.3 落地写法

- **新建对话框和概览标题用全称**：「公共本体」「场景本体：大促复盘」。
- **列表、页签、面包屑、徽标用短写**：
  - 「公共」徽标，替代现在的「核心」。
  - 「场景」列表。
  - 「引用公共本体 v3」。
- 现有说明行改写示例：
  - 「跨场景共用的对象类型、指标和来源，所有来自集成的类型都在这里。」改成「**公共本体**：全团队共用的一份。所有来自集成的对象类型、指标和来源都放在这里，各个场景本体直接引用。」
  - 「场景引用共享核心，加上自己的对象和口径，例如「大促复盘」。」改成「**场景本体**：在公共本体的基础上，加上某个业务场景自己的对象、口径和动作，例如「大促复盘」。每个场景本体单独发布，可以绑定到不同的 Agent。」
- 错误信息里的「共享核心」统一换成「公共本体」，例如「先删除全部场景本体，再删除公共本体」。
- 只写在注释和代码里的「核心维护者」「核心变更」改成「公共本体的管理者」「公共本体变更」。界面上出现的「核心变更」也一起改。

---

## 4. 「本体」专节

### 4.1 营销人认不认

| 说法 | 营销人熟悉度 | 覆盖 Kumi 的范围 | 先例 |
|---|---|---|---|
| 指标体系 / 指标口径 | 最熟，是日常工作语言 | 只覆盖指标和口径，不含对象、关系、动作、规则 | 阿里、帆软、神策 |
| 用户分群 / 标签 | 很熟 | 只覆盖分群 | 神策、火山、各家 CDP |
| 数据模型 | 熟，但偏技术 | 只覆盖对象、属性、关系 | Salesforce「数据模型对象」 |
| 语义层 | 数据和 BI 圈流行，营销人多半只是听过 | 指标、维度、口径 | Kyligence、Aloudata、衡石、数势 |
| 业务模型 | 人人能懂，但没有统一含义 | 不明确 | 没有产品用作正式名称 |
| **本体** | 2025–2026 年因为 Palantir 和 AI Agent 在投资圈、AI 圈很热，营销人多半「听过但说不清」 | **全部**：对象、关系、指标、动作、规则 | Palantir、Microsoft Fabric IQ 官方中文；界面新闻、虎嗅、滴普 |

### 4.2 推荐

**保留「本体」作为名称（日文 オントロジー，英文 Ontology）。不改名，也不在名称里加副标题。理解问题交给说明行解决。**

理由：
1. **不能换成「语义层」或「指标体系」。** Kumi 的本体管对象、关系、动作、自动规则，比语义层宽。Aloudata 的文章和 Microsoft Fabric IQ 都把「本体」和「语义层 / 语义模型」分开讲（Fabric：「语义模型提供可信的 KPI；本体为这些 KPI 定义共享的业务语言」）。换成更窄的词，名称就和功能对不上。
2. **头部产品都用这个词。** Palantir 和 Microsoft 两家头部产品的官方中日文都用它，用户去搜也能搜到同一个概念。
3. **不加副标题。** 名称后面挂副标题（如「本体 · 业务语义层」）会让侧栏、面包屑、按钮都变长，而且同一个概念出现两个名字，违反 copy-style「一个概念一个词」。

**补救办法：**
- **侧栏 tooltip 和本体列表页页头的说明行**：「团队业务的统一定义：有哪些对象、怎么关联、指标怎么算、能做哪些动作。Agent 按它取数、回答和操作。」
- **空状态第一次出现**：标题写「本体（Ontology）」，下面一句：「和指标体系、语义层类似，但除了指标口径，还包括业务对象、关系和 Agent 能做的动作。」用营销人熟悉的「指标体系」「语义层」做类比，只在这一处出现。
- 英文和日文不需要类比句，Ontology / オントロジー 在当地已经是 Palantir、Microsoft 的标准叫法。

---

## 5. 说明行（白话解释）写法示例

规则：名称用术语，说明行一句话说清「它是什么 / 拿来做什么」，最多两句。不写实现细节，不重复名称本身。

| 名称 | 中文说明行 | English | 日本語 |
|---|---|---|---|
| 本体 | 团队业务的统一定义：有哪些对象、怎么关联、指标怎么算、能做哪些动作。Agent 按它取数和回答。 | Your team's shared business definitions: objects, relationships, metrics and actions. Agents use it to fetch data and answer. | チームの業務を共通の定義にまとめたものです。オブジェクト、リレーションシップ、指標、アクションを定め、Agent はこれに沿ってデータを取得し回答します。 |
| 公共本体 | 全团队共用的一份。所有来自集成的对象类型、指标和来源都在这里，各场景本体直接引用。 | The one ontology your whole team shares. Every type that comes from an integration lives here, and scenario ontologies build on it. | チーム全体で使う共通のオントロジーです。連携から取り込むタイプ・指標・データソースはすべてここにあり、各シナリオ別オントロジーが参照します。 |
| 场景本体 | 在公共本体之上，加某个业务场景自己的对象、口径和动作，例如「大促复盘」。单独发布，可以绑定到不同的 Agent。 | Builds on the shared ontology with the objects, definitions and actions one use case needs, like "Sales event review". Published separately and bound to its own agents. | 共通オントロジーをもとに、特定の業務シナリオ（例：「セールの振り返り」）に必要なオブジェクト・定義・アクションを追加します。個別に公開し、別々の Agent に紐付けられます。 |
| 对象类型 | 业务里的一类东西，例如广告活动、订单、达人。 | A kind of thing in your business, like campaigns, orders or influencers. | 業務に出てくるものの種類です（例：キャンペーン、注文、インフルエンサー）。 |
| 关系 | 两类对象怎么连起来，例如「一个营销活动包含多个广告活动」。 | How two object types connect, like "an initiative contains many campaigns". | 2 つのオブジェクトタイプのつながりです（例：「1 つの施策に複数のキャンペーンが含まれる」）。 |
| 验证规则 | 录入或导入数据时检查是否合规；可以设成拦下或只提醒。不会把数据排除出统计。 | Checks records when they're entered or imported. Set it to block or just warn. It doesn't exclude data from metrics. | データの入力・インポート時にチェックします。保存を止めるか警告のみかを選べます。集計からデータを除外するものではありません。 |
| AI 指令 | 写给所有绑定了这个本体的 Agent 的提醒，问到相关的词时才用上，例如「退款单不算进销售额」。 | Notes for every agent bound to this ontology, used when a question mentions the related terms, like "refunds aren't part of sales". | このオントロジーに紐付く Agent への指示です。関連する言葉が質問に出たときに使われます（例：「返金は売上に含めない」）。 |
| 口径 | 一个指标具体怎么算：算哪些数、排除哪些、用什么时区和币种。 | Exactly how a metric is calculated: what's counted, what's excluded, time zone and currency. | 指標の具体的な計算方法です（対象、除外するもの、タイムゾーン、通貨）。 |
| 平台口径 / 自有口径 | 平台口径：用各广告平台自己报的数，归因方式各不相同，只做参考。自有口径：按你们自己的店铺和分析数据算。 | Platform-reported: each ad platform's own numbers; attribution differs, so use them as a reference. First-party: calculated from your own store and analytics data. | 媒体報告値：各広告媒体が報告した数値で、アトリビューションが異なるため参考値です。自社計測値：自社のストアや分析データで計算した値です。 |
| 分群 | 按条件圈出的一组对象，例如「最近 7 天 ROAS 高于 3 的广告活动」。Agent、筛选和自动规则都能用。 | A group of objects picked out by conditions, like "campaigns with ROAS above 3 in the last 7 days". Agents, filters and automated rules can all use it. | 条件で絞り込んだオブジェクトのまとまりです（例：「直近 7 日間の ROAS が 3 を超えるキャンペーン」）。Agent、フィルター、自動ルールで使えます。 |
| 平台数据包 | 某个平台预先定义好的对象类型、度量和指标，接上平台后直接套用。 | Ready-made object types, measures and metrics for one platform, applied once it's connected. | プラットフォームごとに用意されたオブジェクトタイプ・メジャー・指標です。接続後にそのまま適用できます。 |
| 基准问题 | 你们常问的 10–20 个问题。发布前检查本体能回答其中多少道，改动前后再比较一次答案。 | 10–20 questions your team often asks. Before publishing, Kumi checks how many the ontology can answer and compares answers before and after changes. | よく聞く質問 10〜20 問です。公開前にいくつ答えられるかを確認し、変更前後で回答を比較します。 |
| 同义词 | 同一个对象或指标的其他说法，例如「回报率」=「ROAS」。问到这些词也能找到它。 | Other names people use for the same object or metric, like "return" for ROAS. Questions using them still find it. | 同じオブジェクトや指標の別の呼び方です（例：「回収率」＝「ROAS」）。この言葉で聞かれても見つけられます。 |
| 改进建议 | Agent 回答时没找到、分不清或被纠正的地方，攒起来交给构建助手补。 | Things agents couldn't find, couldn't tell apart, or got corrected on, collected for the builder to fix. | Agent が回答時に見つけられなかった・区別できなかった・訂正された点をまとめ、作成アシスタントが補います。 |

---

## 6. 实施清单与工作量

### 6.1 做法

1. **中文源文案就是 i18n 的键。** 改一个中文词，要在 src / server / shared 里改源字符串，同时改 `shared/i18n/locales/{en,ja}/ontology*.ts` 里同名的键。
   - 先写一个一次性脚本，按「旧子串 → 新子串」同时替换源码和词典键，再人工检查长句里的语序。
   - `tests/i18n.test.ts` 会报漏译的键，用它兜底。
2. **数据字段、接口、数据库不动**，没有数据迁移：`core`、`uses`、`extends`、`guidance`、`perspective`、`segments` 等都保持原样。
3. **Agent 侧要同步改**：工具描述（server/ontology/*-tools.ts）、运行时提示（runtime.ts、agent-draft.ts）、`server/engine/builtin-skills/ontology-builder/SKILL.md` 及 references，然后重新生成 `builtin-skills.generated.ts`。否则 Agent 会继续对用户说「共享核心」。
4. **文档同步**：
   - copy-style 第 4 节术语表（本体相关 20 行左右）。
   - README「本体」一节。
   - docs/ 下的设计文档：只改「现行说明」类文档，历史计划和走查记录不追改。
5. **测试**：tests/ 和 scripts/ontology-journey-walkthrough.mjs 里按文案定位元素的断言要一起改，走查截图要重拍。

### 6.2 分批与工作量

| 批次 | 内容（第 2 节编号） | 估时 |
|---|---|---|
| 批 1（P0） | 2–4 公共本体 / 场景本体 / 公共类型；12 AI 指令与「说明」拆开；30 改进建议；1 本体说明行 | 1.5–2 天（「核心」单独出现、「说明」两种意思都要逐条人工判断；Agent 提示词和 SKILL 要重读一遍） |
| 批 2（P1） | 6 实例 → 对象；8–9 关系的英日译名；11 约束 → 验证规则；13 同义词；18–19 平台口径与自有口径；25 负责人与所有者；29 待处理英日统一；34 平台数据包；39–40 导入、团队维护；45 严重退步；47 构建助手日文统一 | 1.5–2 天 |
| 批 3（P2） | 23 对账日文；36 数据源日文；38 实时照会日文；42 日文基准问题；44 变更前后对比；50 关系图 | 0.5 天 |
| 合计 | — | **3.5–4.5 天**，含测试修复和一次三语走查 |

### 6.3 风险与注意

- **多个代理同时在改 ontology.ts 词典**，按键名批量替换容易冲突。建议改名放在 P1 收尾合并之后，由一个任务独占执行。
- **没有上线，不需要兼容**（见 autonomous-delivery-no-compat）。已保存的定义里没有这些中文词，不需要迁移。
- 第 11、12、34 条依据的 Salesforce Validation Rules 中日译名、Salesforce data bundle 的说法没核实到官方原文，落地前再核一次。核实不了时的回退：
  - 第 11 条：「约束」保留，只改英日文。
  - 第 12 条：用「回答指令」。
  - 第 34 条：用「平台模板」。
