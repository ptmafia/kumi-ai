# 本体构建调研：本体到底怎么建出来

日期：2026-10-10　范围：成熟产品怎么建本体 / 语义模型 / 知识图谱 / 统一画像（Palantir、Microsoft Fabric IQ、Snowflake、Databricks、dbt、Salesforce Data 360、Segment / RudderStack / Hightouch、Glean、Stardog、Neo4j、Cognee、Zep Graphiti、Cube、AtScale、Looker），学术与工程方法和它们公开的准确率，构建原料，构建策略，营销起步模板与平台映射，落到 Kumi 的「本体构建」Agent 设计。

用户原话：「本体构建是最大的卡点，所以如何构建出来本体要做好调研」。

前置阅读：[第一轮本体调研](2026-10-10-ontology.md)，尤其是文末的用户决定——本体是业务世界的抽象层，**既有定义也有实例数据和关系**；业务数据和个人信息要客户确认后才能存；先服务没有数仓的中小营销团队；对外叫「本体（Ontology）」；Agent 只能自动应用「只新增、不改口径」的变更。本文是设计文档 `docs/superpowers/specs/2026-10-10-ontology-design.md`「构建」一节的主要输入。

> 标注：**【官方】** 厂商文档、博客、新闻稿、财报会；**【论文】** 学术论文（核对过摘要或正文）；**【第三方】** 媒体、咨询、合作方、从业者；**【判断】** 我们的推断。网页访问日期都是 2026-10-10，页面有日期的写在后面。
> 本文只是调研，没有改代码。

---

## 0. 结论（先看这一节）

### 0.1 一句话

**本体不是「让模型看数据猜出来」的，是「从模板起步、按团队最常问的问题裁剪、用数据验证、让人只拍几个板」拼出来的。** 业界所有做得成的产品，构建流程都收敛到同一个形状：**确定性代码搭结构 → LLM 补语义 → 人只裁决口径、身份和范围 → 用一组问题测 → 用量驱动增量长大**。没有一家让 AI 自动发布本体，也没有一家用 LLM 合并客户身份。

### 0.2 七条关键发现

1. **最可靠的原料是「已经存在的语义」，不是原始数据。** Fabric 从 Power BI 语义模型生成本体（表→实体、列→属性、关系→关系、DAX 度量→指标，全是确定性映射）【官方】；Palantir HyperAuto 从 SAP / CRM 的元数据「几分钟」生成本体【官方】；Snowflake Autopilot 从查询历史和 Tableau 文件里「找共识」【官方】。**中小营销团队没有数仓、没有 BI 模型、没有查询历史**——他们「已经存在的语义」只有三样：**广告 / 电商 / CRM 平台的标准数据模型**（公开、稳定、可以由 Kumi 预先写好）、**团队的周报和表格**（口径藏在这里）、**人脑里的命名规则和活动划分**。所以 Kumi 的构建必须以**平台映射包（模板）**为主干，而不是以「从数据推断」为主干。
2. **结构推断很准，语义判断不准，身份合并很危险。** 列类型识别在小而明确的类型集合上 F1 0.85–0.99【论文】；主外键用「数据画像 + 全局优化」可达 F1 约 0.9（Auto-BI，VLDB 2023）【论文】；但 LLM 抽「非层级关系」的 F1 只有 0.08–0.63（LLMs4OL 2024/2025 挑战赛）【论文】，自动生成的本体在概念命名上「语义接近但字面对不上」（OLLM 字面 F1 0.093）【论文】；实体对齐里**一次误合并会通过传递闭包把不相干的实体连成一团**（2026-07 的综述）【论文】。所以：结构交给代码，语义交给 LLM 起草，**身份规则只用确定性规则、由人选**。
3. **「问题驱动」是所有厂商和学术方法的交集。** 学术上叫能力问题（competency questions，Uschold & Gruninger 1996；eXtreme Design 把能力问题当单元测试）【论文】；Snowflake「从约 10 道代表性问题、5–10 张表起步」【官方】；Databricks「5 张表以内、10–20 道基准问题、准确率过 80% 再给业务用」【官方】；Fabric 本体 Agent 先问范围、发布后自动生成 5 道测试题【官方】；Stardog Voicebox 输入就是「范围 + 要回答的问题 + 数据源」【官方】。**推荐 Kumi 走「模板起步 + 问题裁剪 + 数据验证」的中间路线**（学术上叫 middle-out）。
4. **准确率的跃升主要来自「指标口径」和「业务规则」，不是来自更多的表和描述。** Databricks 官方案例：0%（命名差）→ 54%（名字、描述、join 键）→ 54%（加关系没变化）→ 77%（加指标定义）→ 100%（加业务规则和过滤）【官方，2026-02-06】；dbt 2026 基准：语义层在覆盖到的问题上 98–100%，纯 Text-to-SQL 64.5%，且语义层答不了时**明确报错而不是给错数**【第三方转述 dbt 官方博客】；data.world：16% → 54% → 加本体校验后 72%【论文】。**人的决定应该花在口径和规则上**，对象和字段让模板和代码自动搞定。
5. **人审最大的敌人是决策疲劳，不是人不懂。** Snowflake 工程博客：用户拒绝「一个大 diff」，哪怕评估分数变好了；50 条建议就是 50 个决定，改成逐条卡片、一次最多 10 条、带改前改后准确率【官方，2026-02-24】。文本到 SQL 的澄清研究：**选择题 + 数字预览**比开放式提问效果好得多（AmbiSQL：精确率 87.2%，精确匹配 +50%）【论文】。所以对营销人员的问法应该是「『转化』是指（a）下单（b）下单 + 留资？上个月分别是 412 和 1180」，而不是「请定义转化」。
6. **维护比构建更难，必须一开始就设计。** 语义网、生物医学本体大量死于「没人维护」（BioPortal 716 个本体的研究：资金、人力、被并入他处）【论文】；广告平台变化快：Google Ads API 2026 起**每月发版、每个大版本只活 1 年**【官方】；Meta 在 2026-01-12 删掉了 7 天 / 28 天浏览归因窗口，**请求被删的窗口会静默返回空数据而不报错**【官方 + 第三方】。漂移检测、对账和「只新增的自动应用」是本体的生命线。
7. **中小团队的首个可用本体：1 个工作日以内、15–25 个人工决定。** 前提是集成已经连好，且 Kumi 预置了平台映射包。最大的不可压缩耗时不在建模，而在**连集成**（Google Ads 的 developer token 审批可能要几天）和**团队内部对口径达成一致**（从业者原话：「在语义层里定义一个指标要一小时，让财务、产品、销售对它的含义达成一致要一个季度」【第三方，2026-03-18】）。

### 0.3 推荐的构建策略（一段话）

**模板优先、问题裁剪、数据验证、人拍口径、用量生长。** Kumi 预置「营销起步本体」（§5，约 20 个对象类型、20 多个核心指标、5 条身份规则）和每个平台的**映射包**（平台字段 → 本体属性，确定性代码，不靠 LLM）。构建助手先用 3–5 个选择题定范围（业务形态、在用平台、最常问的问题、能不能上传一份周报），据此**裁掉**用不到的部分（MVO：最小可用本体）；然后对每个已连接的集成试调取样、跑数据画像（确定性），把画像结果和映射包对上，生成**跨源连接的覆盖率**（「近 30 天 72% 的订单带 utm_campaign，其中 85% 能对上 Meta 的广告活动」）；只把**口径、身份规则、活动划分、存储授权**这四类问题推给人，用选择题加数字预览；最后把团队的问题转成 10–20 道**能力问题**，存为评估集，跑一遍、和平台报表对账，过线才能发布。发布后由用量（答不了的问题、被纠正的回答）和漂移检测驱动增量变更，「只新增」的自动应用，其余进评审单。

### 0.4 Kumi 构建助手流程（详见 §6）

| # | 步骤 | 谁做 | 人的决定 |
|---|---|---|---|
| 1 | 定范围：业务形态、平台、常问问题、上传周报 | LLM 问、人答 | 3–5 个选择题 |
| 2 | 盘点：已发布集成 / MCP / 数据表 / 附件，识别平台 | 确定性代码 | 0 |
| 3 | 取样与画像：试调读动作，算类型、空值率、基数、唯一性、格式（邮箱 / URL / UTM / 点击 ID / 币种 / 时区） | 确定性代码 | 0（样本不落盘） |
| 4 | 套模板：平台映射包直接映射；非标字段、自定义字段、表格列由 LLM 提议 | 代码为主、LLM 为辅 | 0–3（只问不确定的） |
| 5 | 关系与身份：候选连接打分（值重合率、格式、命名），算覆盖率；身份规则从规则库里选 | 代码打分、LLM 解释 | 3–6 |
| 6 | 口径：模板默认值 + 从周报反推，选择题 + 数字预览 | LLM 起草、人选 | 6–10 |
| 7 | 活动划分（跨平台的「营销活动」）：从命名规律提议分组 | LLM 提议、人确认 | 1–2 |
| 8 | 能力问题：从周报和对话生成 10–20 道，人删改 | LLM 起草、人确认 | 1（整批确认） |
| 9 | 校验与对账：结构 lint、跑能力问题、与平台报表数字核对 | 确定性代码 + 评估 | 0（看结果） |
| 10 | 评审单 → 发布；存储授权单独确认 | 人 | 2 |
| 11 | 维护：漂移检测、用量反馈、只新增的自动应用 | 代码 + LLM 提议 | 按需 |

### 0.5 用户需要决定的事（详见 §8）

1. Kumi 是否**预置并维护**平台映射包（推荐：是，首批 Meta、Google Ads、GA4、Shopify、HubSpot，这是构建能否「1 天可用」的关键，也是长期维护成本）。
2. 「我方归因」的默认口径（推荐：Shopify 订单的末次访问 UTM 归因，平台自报作对照；不做多触点模型）。
3. 构建时的样本和画像统计能不能落盘（推荐：样本只在会话内存里，画像只存聚合统计、不存原值）。
4. 本体构建是否要求先有定时运行能力（漂移检测、对账都要；推荐：首版构建不依赖，维护阶段依赖）。
5. 能力问题是否就是 Agent 评估集（推荐：是，复用评估模块）。

---

## 1. 成熟产品怎么建

### 1.1 一张总表

| 产品 | 构建原料 | 确定性自动化 | LLM 做什么 | 人必须决定 | 审核形态 | 质量怎么测 |
|---|---|---|---|---|---|---|
| **Palantir Foundry / AIP** | 已清洗的数据集；SAP / CRM 元数据（HyperAuto） | HyperAuto 按源系统元数据生成管道和本体（含链接）；对象类型向导：数据源→属性→主键 / 标题键 | AI FDE（2026-03-12 GA）对话式建对象、链接、动作；Pilot 用自然语言建本体（2026-03-05） | 主键（改了要删编辑）、链接用哪个键、对象是不是业务概念而不是源表 | **分支 + 提议**（Global Branch proposal / 代码 PR）；Palantir MCP 的改动也走提议 | 结构评审不够，要让**没参与建模的业务专家**做问答和限时下钻测验（官方「设计验证」） |
| **Microsoft Fabric IQ 本体**（预览） | Power BI 语义模型；湖仓 / 事件库表；附件（数据字典、需求，最多 10 个、每个 5 MB） | 从语义模型生成：表→实体、列→属性 + 绑定、关系→关系、DAX→指标 | 本体 Agent：发现（每表采几行）→ 起草 → 校验 → 应用；多个语义模型时「调和重叠概念」并说明理由 | 范围（Agent 先问「全部、一个主领域、还是一小组」）、补主键尤其复合键、关系绑定、友好名称 | **Plan 模式默认只读**，Act 模式才应用；补丁标出增 / 改 / 删、每条带理由、保留稳定 ID；**没有内置回滚** | 发布后自动生成 **5 道代表性问题**并用绑定数据回答 |
| **Snowflake 语义视图 / Autopilot**（2026-02-03 GA） | 表（建议起步 <10 张、每张 ≤50 列）、示例 SQL、Tableau / Power BI 文件、**查询历史** | 列名、类型、样本值、主键 / 唯一键、从查询和元数据抽关系 | 写描述、提议指标和过滤；对查询模式**聚类找共识口径**；每次最多提 10 条验证查询 / 过滤 / 指标 | 认证（`verified_by` / `verified_at`）、哪些问题做入门问题 | 逐条建议卡（从「一个大 diff」改过来）、显示改前改后准确率 | 约 10 道基准题；评估时把被测的验证查询临时拿掉，测的是泛化；生产中每周看建议和反馈 |
| **Databricks Genie** | Unity Catalog 表 / 视图 / 指标视图（建议 ≤5，硬上限 50）、工作空间查询历史 | UC 主外键 → join；值匹配、格式辅助默认开 | Genie Code 自动写表列描述、从查询历史提示例 SQL、提指令；「知识挖掘」从反馈提新表达式和 join | 指标表达式、业务规则；**SQL 熟练的领域分析师**当策展人 | 建议须接受或编辑才保存（UC AI 注释「保存前必须审」） | 10–20 道基准（上限 500），结果集比对自动判分；**过 80% 再做用户验收**；点赞点踩 + 每 7 天用量分析出改进建议 |
| **dbt 语义层** | 已有 dbt 模型（SQL、列、血缘、相邻 YAML） | `dbt parse` / `dbt sl` 校验 | Copilot「生成语义模型 / 指标」；Wizard（2026）先规划（粒度、主实体、候选维度和聚合）再生成 YAML；只在名字和 SQL 解释不了时才（经同意）取样 | 业务问题、选哪些模型、每个指标有没有业务意义（「不是每个数值列都是指标」） | 生成 YAML → 人审 → 保存；官方建议**并行建、对账、再淘汰旧表** | 和旧报表对账；dbt 官方基准 |
| **Salesforce Data 360** | 数据流 → 数据湖对象 | 「起步数据包」把 CRM / Commerce 自动映射到标准对象 | Auto Mapping 模型（MPNet + 精确 / 规范化 / 模糊名称匹配 + 同义词 + 本租户历史映射）提议字段映射 | 外部数据手工映射；**身份规则集**（匹配规则：精确 / 规范化 / 模糊；对账规则：最常见 / 最新 / 来源优先级） | 建议可改再部署 | 合作方建议：埋测试身份、看合并率、检查最大的 20 个画像 |
| **Segment / RudderStack / Hightouch** | 事件流、数仓表 | **全部确定性**：屏蔽值、每种标识符的数量上限、优先级；RudderStack 的 ID 缝合图 | 无（Segment 只在字段映射上有 AI 建议，基于 Claude Sonnet） | 标识符优先级和上限、屏蔽值 | Dev 空间试、Profile Inspector、最大簇审计（「alex@example.com 有 2503 条边，疑似过度缝合」） | 簇大小分布、合并率 |
| **Glean** | 各应用连接器（内容、人、活动信号） | 每个连接器按应用数据模型手写 | 「完全由机器学习推断实体」（项目、客户、产品、团队、流程）；每个客户单独微调 | 抓取范围、排除规则 | 未公开 | 未公开准确率 |
| **Stardog Voicebox** | **范围说明 + 要回答的问题** + 数据源 | — | 提议本体、源到本体的映射，并给每道问题「能否回答」的置信度 | 审映射、解决概念冲突、改低置信问题 | 引导式 | 问题可答性 |
| **Neo4j / Cognee / Graphiti / GraphRAG** | 非结构化文本（对话、文档） | 剪枝（按 schema 过滤）、阈值去重 | 从文本抽实体和关系；可以自己「发现实体类型」 | schema（不给 schema 质量明显差） | Neo4j：相似度 ≥0.90 自动合并、0.85–0.90 交人审 | 基本没有：GraphRAG 自动调优后实体从 1796 涨到 4896，微软承认「仍在研究怎么衡量图的质量」 |
| **Cube / AtScale / Looker** | 数仓表；LookML | AtScale：数值列→SUM 度量、字符串→维度、日期→时间维度，看不出意图的列丢掉；Cube 生成向导在开发分支里出 diff | Cube D3「AI 数据工程师」；Looker LookML 助手**只生成维度和度量，不生成视图和 explore** | 合并到生产 | Git 分支 / 开发模式 / LookML 校验器 + CI | CI |

来源：Palantir [创建对象类型](https://www.palantir.com/docs/foundry/object-link-types/create-object-type/)、[创建链接类型](https://www.palantir.com/docs/foundry/object-link-types/create-link-type/)、[HyperAuto](https://palantir.com/docs/foundry/hyperauto/overview/)、[Palantir MCP 工具](https://www.palantir.com/docs/foundry/palantir-mcp/available-tools/)、[AI FDE](https://www.palantir.com/docs/foundry/ai-fde/overview)、[2026-03 公告](https://palantir.com/docs/foundry/announcements/2026-03/)、[设计验证](https://www.palantir.com/docs/foundry/ontology/ontology-design-validation)；Fabric [从语义模型生成](https://learn.microsoft.com/en-us/fabric/iq/ontology/how-to-generate-from-semantic-models)（2026-09-09，更新 2026-10-01）、[本体 Agent](https://learn.microsoft.com/en-us/fabric/iq/ontology/how-to-use-ontology-agent)（2026-09-06，更新 2026-09-29）；Snowflake [Autopilot 文档](https://docs.snowflake.com/en/user-guide/views-semantic/autopilot)、[验证查询建议](https://docs.snowflake.com/en/user-guide/views-semantic/verified-query-suggestions)、[工程博客](https://www.snowflake.com/en/engineering-blog/using-ai-improving-ai/)（2026-02-24）；Databricks [设置](https://docs.databricks.com/aws/en/genie/set-up)（2026-10-09）、[最佳实践](https://docs.databricks.com/aws/en/genie/best-practices)（2026-09-11）、[知识库](https://docs.databricks.com/aws/en/genie/knowledge-store)、[基准](https://docs.databricks.com/aws/en/genie/benchmarks)、[生产博客](https://www.databricks.com/blog/how-build-production-ready-genie-spaces-and-build-trust-along-way)（2026-02-06）；dbt [Wizard 语义层](https://docs.getdbt.com/best-practices/how-to-use-wizard/wizard-7-semantic-layer)（2026-09-08）、[Copilot](https://docs.getdbt.com/docs/cloud/studio-ide/develop-copilot)；其余见文末来源。

### 1.2 Palantir：实际怎么落地

- **流程【官方】**：先有一份干净的「支撑数据集」（管道里清洗好），再在 Ontology Manager 里「选数据源 → 元数据 → 列映射到属性 → 设主键（每行唯一且确定）和标题键 → 可选生成标准编辑动作 → 保存」。一个数据源只能支撑一个对象类型；主键改了要删掉已有编辑；被应用引用的属性 ID 改不了。链接三种：外键（1:1、N:1）、连接表（M:N，只有这种能让用户编辑链接）、带元数据的对象支撑链接。**向导里没有自动外键识别，键由人选。**
- **自动化**：HyperAuto 对 SAP 等源系统，按源系统自带的数据字典生成管道和本体——这是**确定性、元数据驱动**的，不是 LLM【官方】。2026 年 AI 构建移到了 AI FDE（对话式建对象 / 链接 / 动作 / 转换，默认开分支，结果是待审的提议或 PR）和 Palantir MCP（建对象类型、链接类型、动作类型的工具都落在分支上、经提议合并）【官方】。
- **前线部署工程师（FDE）实际做的事【第三方】**：前 Palantir 员工 Natalie Meurer 在 AI Engineer World's Fair 2026 的演讲说，本体工作的本质是**把不同系统里的同一个东西在语义上对齐**（CRM 的客户和账单系统的客户是不是同一个），而不是映射字段；岗位描述的循环是「把领域建进本体 → 建喂它的管道 → 交付一个应用 → 再叠 AIP Agent」。
- **耗时**：Palantir 自称训练营「1–5 天从零到用例」，到 2024 Q1 已办 915+ 个组织的训练营；一家电信「在已有本体上新用例最快 24 小时交付」【官方，财报会】。注意「在已有本体上」——【判断】训练营的速度依赖数据已经接好。第三方咨询的说法是「前 6–12 周做出一个有真实用户的工作流」【第三方】；Lokad（2026-04）的评价是「先要接七个 ERP 才有价值」「部署很重」「形成强引力中心」（锁定）【第三方】。
- **反模式【官方】**（[ontology anti-patterns](https://www.palantir.com/docs/foundry/ontology/ontology-anti-patterns)）：系统孤岛（每个源系统一个类型）、大杂烩（把 ETL 列都放进来）、部门孤岛、上帝对象、动作泛滥、时光机（把版本建成单独对象）、含糊命名（value、type、date）。核心原则：「本体模拟现实世界，不是源数据」。**这几条直接适用于 Kumi**：Meta 的 Campaign 和 Google 的 Campaign 应该是同一个对象类型「广告活动」的两个来源，不是两个类型。

### 1.3 Fabric：最接近 Kumi 形态的参照

Fabric 本体 Agent 是目前公开资料里**和 Kumi 构建助手最像的东西**，几个细节值得照搬【官方】：

- 开始前先问范围：多个领域时问「建全部、一个主领域，还是一小组」。
- 发现阶段**每张表只采几行**。
- 草稿是**只读预览**，在画布上标出增、改、删，每条带「改了什么、为什么」；删除在确认前一直可见。
- 补丁**保留稳定 ID**，下游不坏。
- 发布后自动出 5 道测试题并作答。
- 局限也值得引以为戒：没有内置回滚（要手动命名版本）、对话刷新就丢、24 小时上限。
- 第三方咨询 Team400（2026-05-07）：从语义模型生成的本体在简单领域「大概七到八成完整」，要当草稿看；Decimal 列返回空、特殊字符列名会让生成失败；「乱的模型生成出来是一个形式化的乱」【第三方】。

### 1.4 Snowflake Autopilot：「从查询历史找共识」与审核疲劳

- 思路【官方，2026-02-03】：「语义已经定义在查询历史、用法和仪表盘里了」，对查询模式聚类，找每一段业务逻辑**最常见的写法**作为候选口径；「障碍不是 AI 能力，而是数据定义」。
- 审核教训【官方，2026-02-24 工程博客】：一次性给一个大 diff，用户不接受；50 条细粒度建议又变成 50 个决定（**决策疲劳**）；改成逐条卡片，每批最多 10 条，显示改前改后的准确率和改了几条描述；方向是「Agent 做调查，人保留决定权」。
- 建模建议【官方】：起步 5–10 张表；**描述是准确率最重要的单一因素**；近期评估显示同义词「基本不加分」；先把表、列、描述做扎实，**再**加验证查询，「不要用验证查询弥补不完整的模型」；从星型模型起步；**先做销售或营销，不要先做财务或法务**。
- 准确率【官方，厂商自测】：Cortex Analyst 在真实用例上「90%+ SQL 准确率」，单提示 GPT-4o 是 51%。

### 1.5 dbt：口径从哪来

- 实践中指标由分析工程师在已有模型上手写 YAML；现在有 Copilot 和 Wizard 起草。Wizard 的规划阶段先识别**粒度和主实体**，再提维度和聚合，并明确「不是每个数值列都是有用的指标」——人要确认每个指标的业务含义【官方】。
- 官方推广建议：「不要直接改生产代码，**并行建**」，和现有报表对账后再逐步淘汰旧的【官方】。
- 从业者实验（2026-03-18）：同一个指标在 MetricFlow、Cube、LookML、DataJunction 里定义，三个得 381 万、一个得 384 万，差异来自币种换算的数据路径而不是公式；「定义指标一小时，让财务、产品、销售对含义达成一致要一个季度」【第三方】。

### 1.6 身份解析：全行业都是确定性规则

- **Salesforce Data 360**：Individual 为根，1:N 挂 Party Identification（会员 / 客户 ID）、Contact Point Email / Phone / Address；规则集 = 匹配规则 + 对账规则，一个规则集里多条匹配规则是**「或」**关系（加规则是放宽匹配，很多人以为是收紧）；模糊匹配只用于名字，只能作次要条件【官方 + 第三方合作方，2026-04-21】。
- **Segment Unify**【官方，2026-06-26】：三条规则——屏蔽值（正则 `^[0-]*$`、`-1`、`null`、`anonymous`、测试值）、每种标识符的数量上限（默认 user_id 1 个、其余 5 个）、优先级（user_id > email > 其余）；超上限时降级低优先级标识符重算。文档原话：一台共用 iPad 的设备 ID「可能让上百个画像被错误合并」。
- **RudderStack Profiles**：YAML 声明 id_types 和 id_stitcher，审计工具报簇大小分布（例子里最大簇 13,711 个 ID、99 分位是 4），并示例「一个公司域名 acme.com 把两家公司连在了一起」【官方】。
- **Hightouch**：优先级 + 上限，「从保守开始、谨慎放宽」，警惕「超级簇」；「瀑布」先跑严格规则再跑宽松规则【官方】。
- **共同的过度合并机制**：占位值（test@test.com）、共用联系点（家庭 / 办公室电话）、传递链（A 和 B 邮箱相同、B 和 C 电话相同）；对账规则救不回已经过度合并的画像【第三方合作方】。
- 【判断】这直接印证上一轮的建议：**Kumi 的身份层只用确定性规则 + 屏蔽值 + 上限 + 最大簇审计**，LLM 只负责解释和提议规则。

### 1.7 从文本建知识图谱的工具：能借鉴什么、不能借鉴什么

- 共同失败模式【官方 + 论文】：分块独立抽取导致**同一实体出现多份**；不给 schema 时标签自由漂移（Cognee：无本体时「LLM 自由产生节点标签和关系名」）；关系名不受本体约束（Cognee 的 strict 模式也只校验节点）；「结构性幻觉」——形式像本体但节点和边是错的（arXiv:2603.01341）。
- 可借鉴的：**Graphiti 的双时间模型**（valid_at / invalid_at + created / expired；矛盾的事实让旧边失效而不是删除）——适合本体实例里「活动状态」「客户生命周期阶段」的历史；**Neo4j 的两段阈值**（高置信自动合并、中间段交人审，「不要选一个没测过的『安全』通用阈值」）——适合业务对象（不是人）的对齐。
- 【判断】营销本体的主干是结构化平台数据，文本 KG 工具只适合把 brief、周报、会议纪要里的**命名规则和口径**抽出来作为构建原料（§3）。

---

## 2. 学术与工程方法：能自动到什么程度

### 2.1 按构建环节的可靠度

| 环节 | 方法 | 公开结果 | 典型失败 | Kumi 怎么用 |
|---|---|---|---|---|
| **列 / 字段类型识别** | Sherlock、Sato、DODUO、ArcheType（零样本 LLM）、Korini & Bizer ChatGPT CTA | Sherlock 78 类加权 F1 0.89；Sato 加权 0.925 但**宏平均 0.735**（稀有类型差很多）；SOTAB 上 DODUO 微 F1 84.8；ChatGPT 两步法（先判表的实体类，再在受限词表里标列）零 / 单样本 >85%，相当于用 356 条标注微调的 RoBERTa【论文】 | 稀有类型；code / id / name 分不清；没有表头语义的数值列 | **先用正则和格式检测器**（邮箱、URL、UTM、gclid、币种代码、ISO 时间、电话），再让 LLM 在**受限词表**（模板属性）里选——就是 Korini & Bizer 的两步法 |
| **主键 / 外键 / 关系** | 包含依赖发现（SPIDER、BINDER、FAIDA）+ 机器学习过滤；HoPF；Auto-BI；2026 年 LLM 混合法 | 一个 176 表的库有 **40,415 条包含依赖**，人工核 673 条只有 526 条是真外键【论文，Rostin 等 2009】；HoPF 找到 88% 主键、91% 外键【论文】；**Auto-BI（VLDB 2023）在 10 万+ 真实 BI 模型上 F1 >0.9**【论文】；LLM-FK（arXiv:2603.07278）F1 >93%【论文】 | **假包含依赖**：每张字典表的代理键都从 1 开始互相包含；0/1 布尔列被几乎所有整数列包含 | 真外键的特征可直接用作打分：约 60% 真外键覆盖被引用主键的全部值、没有一个低于 10%；越界值 <5%；列名后缀 id / key / nr。**平台之间的连接不靠推断**，靠映射包里写好的键；推断只用于客户自建表格 |
| **函数依赖 / 约束** | TANE、HyFD；近似函数依赖 | 精确算法完整，但真实数据上返回**大量偶然成立**的依赖【论文 / 常识】 | 样本小时尤其严重 | 不自动推约束；约束从模板来（如「订单金额 ≥ 0」「活动属于且只属于一个广告账户」），画像只用来**验证**模板约束是否成立 |
| **状态机 / 生命周期** | 过程挖掘（Alpha、Heuristics、Inductive Miner；对象中心过程挖掘） | 没找到 LLM 推断状态机的可靠准确率【论文缺失】 | 状态列只存当前值、看不到转换；批量回填的时间戳 | 状态机从模板来（HubSpot 生命周期阶段、交易阶段管道是平台给的；Meta 活动状态是枚举）；只在客户有变更历史时才验证 |
| **本体学习（术语分类、层级、关系）** | LLMs4OL 2023 / 2024 / 2025 挑战赛；OLLM（NeurIPS 2024） | 术语分类：类型少时 0.9+，GeoNames 0.59，GO 0.27；层级发现：schema.org 0.62、DBpedia 0.21；**非层级关系 2024 最好 F1 0.078**，2025 年 0.0084–0.63；2025 年最好的队伍平均 F1 只有 0.374【论文】；OLLM 模糊 F1 0.915 但**字面 F1 0.093** | 类型空间大、行话多时崩；召回导向的 RAG 方案带来大量误报 | **不要让 LLM 从零发明本体**。对象类型和关系从模板来，LLM 只做「把客户的字段 / 叫法对到模板上」 |
| **从能力问题生成本体** | Ontogenia、CQbyCQ（Lippolis 等，ESWC 2025）；Saeedizade & Blomqvist（ESWC 2024）；OntoChat | o1-preview + Ontogenia 优于学生作业；只有 GPT-4 级模型「接近新手建模者」【论文】 | 一个属性多个定义域 / 值域、同一问题建出冗余属性（employedSince 和 employmentStartDate）、逆关系写错 | 用能力问题**裁剪和验证**模板，而不是生成本体；结构 lint 抓冗余属性（类似 OOPS! 的 41 类陷阱） |
| **Schema 匹配** | Valentine 基准、Magneto（VLDB 2025）、Parciak 等（VLDB 2024 workshop） | 没有单一赢家；Magneto 小模型召回 + LLM 重排，MRR 约 0.87【论文】；**上下文太少和太多都会变差**【论文】 | 真匹配不在召回的前 k 里就救不回；对提示措辞敏感 | 平台字段→模板属性是**写死的映射包**，不跑匹配；只有客户自建表格、自定义字段才跑「候选召回 + LLM 选择」 |
| **实体对齐（业务对象）** | Peeters 等（EDBT 2025）、BatchER（ICDE 2024） | GPT-4 零样本商品匹配平均 F1 88.9；每千对成本 GPT-4 约 4.74 美元、GPT-4o-mini 约 0.06 美元；BatchER 批量提问省 4–7 倍【论文】 | 忽略型号这类关键小差异（假阳性）；**没有通用最佳提示** | 只用于对齐**少量业务对象**：跨平台的活动分组、产品对 SKU；结果进评审 |
| **实体对齐（人）** | Fellegi–Sunter、Splink；确定性规则 | 2026-07 综述：六个基准上无单一赢家；**精确率靠硬规则否决**；一次误连通过传递闭包悄悄合并无关实体【论文】 | 传递闭包、占位值、共用联系点 | **只用确定性规则**（§5.4），不用 LLM，不用概率模型 |
| **问答准确率（有无语义层）** | BIRD、Spider 2.0、data.world、dbt 基准 | Spider 2.0 企业工作流 o1-preview 只解 21.3%【论文】；data.world 16% → 54% → 72%【论文】；dbt 2026：Text-to-SQL 64.5%，语义层覆盖题 98–100%【第三方转述官方】 | 错误 join 和扇出（重复计数）、按名字猜列义、指标名歧义、时间粒度 | `compute_metric` 由服务端按定义算；答不了时明确说「本体里没有这个指标」，不让模型现编 |

论文出处见文末。

### 2.2 结论【判断】

- **可以自动、只需抽查**：字段格式识别、平台对象映射（映射包）、描述和同义词起草、画像统计、覆盖率计算。
- **可以自动提议、必须人确认**：客户自建表格的列含义、跨平台活动分组、产品对齐、关系的依据。
- **只能人定**：指标口径（收入基数、退款、税、运费、币种、时区、归因窗口和来源）、身份规则、新客定义、范围、存储授权。
- **不要做**：让 LLM 从零生成本体、用 LLM 合并人、自动推约束和状态机。

---

## 3. 构建原料：从哪里来

| 原料 | 能贡献什么 | 可靠性 | 获取成本 | 中小营销团队有没有 |
|---|---|---|---|---|
| **平台标准数据模型**（Meta、Google Ads、GA4、Shopify、HubSpot 的官方对象层级、字段、ID） | 对象类型、属性、平台内关系（活动→广告组→广告）、平台内主键、枚举、状态机、平台自报指标的定义 | **高**（官方文档，稳定，但每年有版本变化） | Kumi **一次性写好、所有客户复用**；客户侧零成本 | 都有 |
| **已连接集成的实际 schema 与样本**（试调读动作） | 实际启用了哪些字段、自定义字段、币种、时区、账户数、命名习惯、UTM 实际填写率 | 高（就是真数据），但**样本小**、受凭据权限限制 | 连集成：OAuth 几分钟到几天（Google Ads developer token 要审批）；取样几秒 | 有（前提是连了） |
| **数据画像统计**（空值率、基数、唯一性、值域、格式、跨源值重合率） | 主键候选、关系候选与覆盖率、约束验证、UTM 规范程度 | 高（确定性），但只代表样本时间窗 | 低：代码算 | 有 |
| **团队周报 / 看板截图 / 表格**（Sheets、Excel、飞书） | **真正在用的指标和口径**（「ROAS = 店铺实付 / 投放花费」）、维度切法、活动划分、目标值 | 中高：是团队实际口径，但常有手工错误、口径隐含 | 用户上传一份即可；Kumi 已能结构化读 CSV / XLSX | **几乎都有**，最高价值原料 |
| **团队文档**（Notion brief、UTM 命名规范、活动日历、品牌 / 产品目录） | 命名规则、活动层级、产品线、术语表、同义词 | 中：常过时 | 低到中（需要 @ 或集成） | 部分有 |
| **对话中的提问**（团队在 Kumi 里问过的问题） | 能力问题、常用维度、缺失的概念 | 高（真实需求） | 零，但**冷启动时没有** | 上线后才有 |
| **访谈 / 问卷**（构建助手的选择题） | 范围、口径决定、身份规则、业务形态 | 高（是人的决定） | 每题约 10–30 秒；**总题数是关键成本** | — |
| **行业模板**（Kumi 的营销起步本体） | 对象骨架、关系、默认指标、约束、默认身份规则 | 中高：通用但需裁剪 | Kumi 写一次 | — |
| **查询历史 / BI 模型** | Snowflake / Fabric 式的共识口径 | 高 | — | **基本没有**（目标客户没有数仓） |

【判断】中小团队的原料优先级：**平台映射包 > 周报 > 样本画像 > 选择题 > 文档 > 对话历史（上线后）**。构建助手开头最值得问的一句话是「能上传一份你们现在的周报或投放表吗」——它一次性提供了指标、口径、维度和活动划分。

---

## 4. 构建策略

### 4.1 三种路线

| 路线 | 做法 | 优点 | 缺点 | 适合谁 |
|---|---|---|---|---|
| 自上而下（模板 / 标准模型先行） | 先给完整的行业模型，再映射数据 | 快、命名统一、能复用 | 模型过大、过抽象；客户不用的部分成噪音（Palantir 的「大杂烩」） | 有标准平台的行业（营销正是） |
| 自下而上（从数据推断） | 画像、推断键、聚类、命名 | 贴合实际数据 | 细节过多、返工多（Uschold & Gruninger 1996）；推断出来的是「源数据的形状」不是业务概念（Palantir 的「系统孤岛」） | 有数仓、有大量自建表的客户 |
| 问题驱动（能力问题倒推） | 从常问问题出发，只建回答它们需要的部分 | 范围小、可测、有用；问题即测试 | 冷启动时团队说不全问题；容易漏掉「以后会问」的 | 所有人，作为裁剪器和测试 |

**推荐：模板起步 + 问题裁剪 + 数据验证（middle-out）。** 理由：营销的平台数据模型是公开且稳定的，自上而下的成本由 Kumi 一次性承担；问题驱动决定这个团队用模板的哪一部分；数据只用来验证（覆盖率、约束、口径对账），不用来发明结构。这与 Uschold & Gruninger 的 middle-out、eXtreme Design「故事→能力问题→套模式→问题当单元测试」、Stardog Voicebox「范围 + 问题 + 数据源」、各厂商「从 5–10 张表、10–20 道问题起步」完全一致。

### 4.2 最小可用本体（MVO）

「最小可用本体」是从业者说法，没有权威定义【第三方】。我们给 Kumi 的操作性定义【判断】：

> **一个本体是「可用」的，当且仅当：团队确认的 10–20 道能力问题中，至少 80% 能被 Agent 只用本体工具回答，且回答里的核心指标与平台原生报表对账误差在容差内（花费 ±1%，订单数 ±2%，收入按口径说明差异来源）；答不了的问题明确说缺什么。**

80% 来自 Databricks「过 80% 再给用户验收」【官方】。规模参考：3–5 个北极星指标 + 15–30 个支撑指标和维度 + 10–20 道问题，按周而不是按月【第三方综合 + 判断】；营销方法论也建议结果指标「不超过三四个」（Avinash Kaushik / CMI）【第三方】。

MVO 的分层（按团队形态裁剪）：

| 层 | DTC 电商团队 | B2B 线索团队 |
|---|---|---|
| 必有 | 渠道、广告账户、广告活动、广告组、广告、每日投放事实、订单、客户（哈希）、营销活动（跨平台）、落地页 / 会话汇总 | 渠道、广告账户、广告活动、广告组、广告、每日投放事实、联系人（哈希）、公司、交易、营销活动 |
| 可后加 | 订单行 / 商品 / SKU、退款、邮件发送、受众、素材 | 表单提交、会议、交易阶段历史、邮件 |
| 不建 | 用不到的平台对象（像素、商务管理器、目录） | 同左 |

### 4.3 增量生长

- **用量驱动**（Halevy 等的 pay-as-you-go：「把费力的部分推迟到确实需要时」【论文】）：Agent 答不了的问题（「本体里没有退款」）、被用户纠正的回答、`resolve_entity` 解析失败的叫法，都作为**本体改进提议**的输入。这正是 Databricks「每 7 天分析用量提改进建议」、Snowflake「从用法提新验证查询」的做法【官方】。
- **新集成接入**：连上新平台时，构建助手只为这个平台跑步骤 3–7，生成增量补丁。
- **自动应用的边界**（用户已决）：只新增、不改口径——新同义词、新字段描述、新出现的活动归入已有分组规则能明确判定的营销活动、新枚举值。凡是动到指标定义、身份规则、关系依据、删除的，进评审单。

### 4.4 人审 UX：哪些必须人定、怎么问

**必须人定的四类**：

1. **口径**：收入基数、退款 / 税 / 运费、币种、报表时区、归因来源与窗口、「转化」是什么、新客定义。
2. **身份**：用哪些标识符、优先级、屏蔽值（测试邮箱、内部员工）。
3. **划分**：跨平台「营销活动」的分组、渠道分类（「Instagram 自然流量算不算社媒渠道」）。
4. **范围与授权**：建哪些部分；业务数据和个人信息存不存、存多久（用户已决：必须客户确认）。

**问法规则**（综合 AmbiSQL、Snowflake、OAEI 交互赛道、Fabric【论文 + 官方】）：

- **选择题，不要填空**；每个选项带**用他们自己的数据算出的预览数字**：「上个月按（a）实付含税 = ¥1,284,000；（b）实付不含税不含运费 = ¥1,102,000；（c）扣除退款后 = ¥1,051,000。你们周报里用的 ¥1,102,000 和（b）一致，建议选（b）。」
- **永远有推荐默认项**，并说明推荐理由（「和你上传的周报一致」「和 Shopify 后台『净销售额』一致」）。
- **相关决定打包**：OAEI 交互赛道每问最多捆 3 条相关映射【论文】；Kumi 一张提问卡问一组（例如「收入」的三个子问题）。
- **每批不超过 10 条**（Snowflake 的做法），按影响排序；低影响的给「全部按推荐」按钮。
- **用业务话，不用建模话**：不说「对象类型 / 外键 / 基数」，说「广告活动」「这笔订单算哪个活动」「一个客户可能有几个邮箱」。
- **可以说「不确定」**：选「先按推荐，之后再看」，记为待定，评估时标出受影响的问题。
- **人会答错**：OAEI 显示用户每错一档，有的系统 F 值掉 6–9 个点【论文】。所以高影响决定在发布前用**对账**再核一次（§4.5）。

### 4.5 质量怎么测

四层，从便宜到贵：

1. **结构 lint（确定性，构建时每次跑）**：对象没主键、关系没写依据、指标缺币种 / 时区 / 窗口、同一概念两个对象（「系统孤岛」）、冗余属性、含糊命名（value、type、date）、孤立对象、指标引用不存在的属性。参照 OOPS! 的陷阱目录（41 类，33 类可自动检测）和 Palantir 反模式【论文 + 官方】。
2. **覆盖率（确定性）**：每条跨源关系的连接率（订单带 UTM 的比例、UTM 能对上活动的比例）、每个对象的空值率、能力问题的可答率（每道问题需要的对象和指标是否都已定义——CQ4OE 的做法【论文】）。
3. **对账（确定性 + 读平台报表）**：每个核心指标和平台原生数字比——花费对 Meta / Google 报表、订单数和净销售额对 Shopify、会话对 GA4。差异超容差的列出原因（时区、币种、退款时间）。这是给没有数仓的团队**最有说服力**的测试，也最接近 dbt 的「并行建、对账、再淘汰」【官方】。
4. **能力问题评估（复用 Kumi 评估）**：10–20 道问题，每道带期望答案来源（「用 compute_metric 的 roas、按渠道分组」）和可选的期望数值；结果集比对自动判分（Databricks 的「数值 4 位有效数字一致」）【官方】，判不了的交评判模型。基线、版本间对比、低分加入评估集——Kumi 评估模块已有。Palantir 还建议让**没参与建模的人**来问【官方】。

### 4.6 漂移检测与维护

| 漂移 | 例子 | 检测 | 处理 |
|---|---|---|---|
| Schema 漂移 | 平台新增 / 删除 / 改名字段；API 版本下线 | 定时取样比对字段集合；映射包按 API 版本标注 | 新增→只新增变更自动应用；删除 / 改名→提议 |
| **静默语义漂移** | Meta 删 7d_view / 28d_view 后请求返回空数据不报错；Google Ads 每月发版；平台改归因默认值 | **对账**：指标值突变而定义没变→报警；映射包里记录每个字段的已知变更 | 提议 + 通知负责人 |
| 命名漂移 | UTM 出现 Facebook / FB / fb；新活动不符合命名规范 | 新值不匹配规范正则；归不进任何营销活动的新活动 | 提议归组；周期性「UTM 体检」 |
| 业务漂移 | 新产品线、新市场、新渠道、口径改了 | 用量：解析失败的叫法；用户纠正 | 构建助手提议 |
| 数据迟到 / 回补 | Meta 转化在窗口内持续回补；Google Ads 按点击日回补；GA4 处理 24–48 小时 | 按平台的回补窗口重拉（§5.5） | 同步策略（P1） |

平台节奏【官方】：Meta Marketing API 约每 4 个月一个版本、旧版至少支持 90 天；Google Ads API 2026 年起每月发版、每年 4 个大版本、每个只活 1 年（2025-09-04 宣布）。【判断】映射包是 Kumi 需要**长期维护的产品资产**，至少每季度按平台更新一次。

---

## 5. 营销起步模板

### 5.1 对象类型

```
组织      Brand(品牌/工作空间)  Market(市场: 币种, 时区, 国家)
投放      Channel(渠道: paid_social / paid_search / email / organic / referral / direct …)
          AdPlatform(Meta / Google Ads / TikTok …)
          AdAccount ─ Campaign ─ AdGroup ─ Ad ─ Creative
          MarketingInitiative(营销活动: 「双 11」「春季新品」, 跨平台, 人定义)
          SpendDaily(每日投放事实: 平台×账户×活动×广告组×广告×日期, 花费/展示/点击/平台转化/平台转化价值)
网站      LandingPage   SessionDaily(会话汇总: 日期×来源×媒介×活动×落地页, 会话/用户/关键事件)
交易      Order ─ OrderLine ─ Product ─ SKU   Refund
客户      Person(人, 只存哈希标识) ─ ContactPoint(email_sha256 / phone_sha256 / 平台用户 ID)
B2B       Company ─ Contact(=Person) ─ Deal(交易: 管道, 阶段, 金额, 关闭日)   LifecycleStage
触达      MessageSend(邮件/短信, 可后加)
规则      AttributionRule(归因规则)  NamingRule(命名规则)  Target(目标值: 月×渠道×指标)
```

### 5.2 关系与依据

| 关系 | 基数 | 依据（必须写明） | 可靠度 |
|---|---|---|---|
| AdAccount → Campaign → AdGroup → Ad → Creative | 1:N 链 | 平台 ID（映射包） | 确定 |
| Campaign → MarketingInitiative | N:1（可空） | 命名规则（活动名前缀 / 正则）或人维护的映射表 | 人定规则，代码执行 |
| SpendDaily → Ad / AdGroup / Campaign | N:1 | 平台 ID | 确定 |
| Order → Campaign（我方归因） | N:0..1 | Shopify `customerJourneySummary.lastVisit.utmParameters` 的 campaign / utm_id 对上平台活动 ID 或名称 | 取决于 UTM 质量，**必须显示覆盖率** |
| Order → Channel | N:1 | 末次访问的来源 / 媒介按渠道分类规则 | 规则人定 |
| SessionDaily → Campaign | N:0..1 | GA4 `sessionCampaignId`（Google Ads 自动标记原生有；其他平台靠 utm_id） | 中 |
| Order ↔ GA4 transaction | 1:1 | 订单号对 `transactionId`（约定用哪种格式，见 §5.4） | 高（约定好的话） |
| Person → ContactPoint | 1:N | 确定性身份规则 | 高（规则正确的话） |
| Order → Person | N:1 | Shopify 客户 ID；无则邮箱哈希 | 高 |
| Contact → Company；Deal → Contact / Company | N:1；M:N | HubSpot 关联 API | 确定 |
| Contact → Channel / Campaign（首次来源） | N:0..1 | HubSpot `hs_analytics_source` / `_data_1`（付费搜索时通常是 utm_campaign） | 中 |

### 5.3 关键约束（模板自带，画像验证）

- 主键唯一：每个平台对象 `(platform, id)`；订单 `(shop, gid)`；`SpendDaily (platform, ad_id, date)`。
- 金额：花费 ≥ 0；订单金额 ≥ 0；退款 ≤ 订单金额。
- 每个 Campaign 属于且只属于一个 AdAccount；每个 AdAccount 有固定币种和时区（Meta、Google 的账户时区创建后不能改【第三方综合】）。
- SpendDaily 的日期按**广告账户时区**；订单日期按**店铺时区**（`shop.ianaTimezone`）——跨源指标必须声明换算规则。
- 状态枚举（活动：启用 / 暂停 / 删除 / 归档；交易阶段按 HubSpot 管道读取，因门户而异）。
- 测试订单（`test=true`）、取消订单、0 元订单默认排除（口径决定项）。
- 身份：每个 Person 的邮箱数量上限（建议 3）、屏蔽值列表、内部员工域名。

### 5.4 身份与 ID 解析规则（确定性）

| 规则 | 做法 | 坑 |
|---|---|---|
| **活动键优先用 ID 不用名字** | Meta 链接参数用 `{{campaign.id}}`、`{{adset.id}}`、`{{ad.id}}`；Google Ads 在 `final_url_suffix` 里放 `{campaignid}`、`{adgroupid}`；建议统一写进 `utm_id` 或 `utm_content`【第三方 + 官方】 | 名字会被改；GA4 的值**区分大小写**（Facebook / facebook 是两行）；Meta 目录广告、Advantage+、加热帖常常没有 URL 参数；跳转（http→https、短链、Shopify 折扣链接）会丢参数；GA4 里 Google Ads 流量默认自动标记优先于 UTM |
| **点击 ID** | gclid / gbraid / wbraid（Google）、fbclid（Meta，像素存在 `_fbc`）、ttclid（TikTok） | **Safari 链接追踪保护（iOS 17+）在无痕、邮件、信息里剥掉 gclid、fbclid**，UTM 不被剥【第三方】；iOS ATT 削弱应用内信号；点击 ID 只能和平台回传对上，Kumi 拿不到平台的点击明细（Google 的 click_view 一次只能查一天、约 90 天）——**不作为首版主键** |
| **订单号** | 规范键用 Shopify GID / `legacyResourceId`；`name`（#1001）只在单店内唯一、受前后缀设置影响；GA4 `transactionId` 和 Meta 的 order_id 必须约定同一种格式，三种都存、任一匹配即可【官方】 | 不同 Shopify 应用发给 GA4 / Meta 的格式不一致【未核实】 |
| **邮箱哈希** | 去首尾空格 + 小写 + SHA-256（Meta CAPI 规范）；Google 增强转化**仅对 gmail.com / googlemail.com** 再去掉点和 + 后缀；建议存两个哈希 `email_sha256_basic` 与 `email_sha256_google`【官方】 | 对非 Gmail 域名去点会误合并；访客结账和重复客户记录会把一个人拆成多个；共用邮箱（家庭、公司 info@） |
| **手机哈希** | E.164 后 SHA-256；Meta 要求只留数字且带国家码【官方】 | 本地格式缺国家码；共用电话 |
| **屏蔽与上限** | 屏蔽 test@、example.com、内部员工域名、空值、`-1`；每人邮箱 ≤3、手机 ≤2；超上限不合并 | 不设上限就会出「超级簇」（Segment / Hightouch / RudderStack 都警告过）|
| **不做** | 不用 GA4 `user_pseudo_id` 当人（它是每设备每浏览器）；不用名字模糊匹配人；不用 LLM 合并人 | — |

### 5.5 核心指标定义（模板默认值，带决定项）

| 指标 | 默认定义 | 必须人定的参数 | 陷阱 |
|---|---|---|---|
| 花费 Spend | SpendDaily.spend 之和（Google `cost_micros / 1e6`） | 报表币种与汇率来源 | 账户币种不同；账户时区不同 |
| 平台转化 / 平台转化价值 | Meta：选**一个** action_type（推荐 `omni_purchase` 或像素 purchase）；Google：`conversions` / `conversions_value`（主要转化操作） | 选哪个转化动作 | Meta 的 purchase、omni_purchase、pixel_purchase 会重叠，**绝不能相加**；Google `conversions` 与 `all_conversions` 不同 |
| 平台 ROAS | 平台转化价值 / 花费，按平台自己的归因设置 | 只读，不可改；标「平台口径」 | Meta 默认 7 天点击 + 1 天浏览；Google 按点击日期回补，数据驱动归因；**各平台相加远大于实际** |
| 净销售额 Net Revenue | Shopify 订单金额，按选定基数 | **基数**（含税含运费 / 不含 / 扣退款）、是否含 POS、是否排除测试和取消单、按下单日还是退款日扣退款 | `totalPriceSet` 是退货前含税含折扣；`currentTotalPriceSet` 是退货 / 编辑后；退款落在退款日；店铺币种 vs 买家支付币种 |
| 订单数、AOV | 订单数；净销售额 / 订单数 | 同上 | 0 元单、测试单 |
| **混合 ROAS / MER** | 净销售额 / 全平台投放花费（同日期范围、同时区、同币种） | 收入基数；是否含非付费渠道收入（MER 含） | 时区对不齐时日级数字会抖 |
| **归因收入 / 归因 ROAS（我方口径）** | 订单按末次访问 UTM 归到活动；归因收入 / 该活动花费 | 归因来源（推荐 Shopify 末次访问 UTM）；是否只算付费渠道；未归因订单怎么展示 | **覆盖率**：没带 UTM 的订单进「未归因」，必须展示占比；Shopify `customerJourneySummary` 对 POS、草稿单、API 单和未同意追踪的访客常为空 |
| 新客数 | 首单客户数：`customerJourneySummary.customerOrderIndex = 1`，或按邮箱哈希首单 | **新客定义**（店铺客户 ID 还是邮箱）、回溯期 | 访客结账、重复客户记录会虚增 |
| CAC | 混合：总营销花费 / 新客数；付费：付费花费 / 归因到付费的新客 | 选哪种；花费是否含工具费、代理费 | 和新客定义绑在一起 |
| CPA | 花费 / 某个转化动作的转化数 | 转化动作 | 主要 vs 次要转化 |
| 转化率 | 会话口径：订单 / 会话；用户口径：购买人数 / 用户 | 选口径；会话来源（GA4 还是 Shopify） | **Shopify 的会话 ≠ GA4 的会话**；同意模式下被拒的会话是建模的或缺失的 |
| 线索 / MQL / SQL / 管道 / 赢单（B2B） | HubSpot 生命周期阶段与交易阶段 | 阶段映射（门户自定义）、首次来源还是最近来源 | 阶段 ID 因门户而异，要从管道 API 读 |

**跨指标规则**（模板写死，构建时确认）：

- **报表时区**：选一个（推荐店铺时区），其他源标注偏差；日级数字附说明。
- **币种**：选报表币种和汇率来源与日期；日本市场等用户可指定「不换算」（上轮调研的规则示例）。
- **回补窗口**（同步与对账用）：Meta 7–28 天；Google Ads 到转化窗口（30–90 天）；GA4 3 天；Shopify 按 `updatedAt` 增量。
- **平台口径和我方口径永远并列**，不相加平台口径。

### 5.6 首批平台映射路径

每个映射包是一份**确定性规格**：平台对象 → 本体对象、字段 → 属性（含单位换算）、主键、关系键、需要的读动作、样本校验（字段存在、类型对）、已知陷阱、所需 OAuth 权限、回补窗口。LLM 不参与映射本身。

**Meta Ads**【官方 + 第三方】

- 读：广告账户列表、`/{act}/campaigns|adsets|ads`、`/{object}/insights?level=ad&time_increment=1`。
- 映射：`act_{id}`→AdAccount（currency、timezone_name）；campaign / adset / ad / adcreative → Campaign / AdGroup / Ad / Creative；insights → SpendDaily（spend、impressions、clicks、所选 action_type 的 actions / action_values）。
- 关系键：ad.adset_id、adset.campaign_id；creative 的 `url_tags`（具体挂在 Ad 还是 AdCreative 上待核实）里解析 UTM 规范。
- 检查项：url_tags 里有没有 `{{campaign.id}}`；不再请求 7d_view / 28d_view（2026-01-12 后静默返回空）；统一归因设置（2025-06 起始终开启）意味着 API 数字跟随每个广告组自己的设置。

**Google Ads**

- 读：GAQL 查 `customer`、`campaign`、`ad_group`、`ad_group_ad`，`segments.date` 的 metrics（cost_micros、clicks、impressions、conversions、conversions_value）。
- 映射：customer→AdAccount（currency_code、time_zone）；campaign / ad_group / ad_group_ad → Campaign / AdGroup / Ad；cost_micros÷1e6。
- 检查项：自动标记是否开、`final_url_suffix` 有没有带 `{campaignid}`；转化默认按点击日计、会回补；需要 developer token（Kumi 现有「额外密钥头」支持）；API 月更。2026-06-15 起从未上传过的 developer token 不能再用 UploadClickConversions、要转 Data Manager API【官方】——只影响回传，不影响读。

**GA4**

- 读：Data API `runReport`（维度 date、sessionSource、sessionMedium、sessionCampaignId、sessionCampaignName、landingPage、transactionId；指标 sessions、totalUsers、keyEvents、purchaseRevenue、transactions）。
- 映射：→ SessionDaily、LandingPage；transactionId → 与 Order 的对照。
- 检查项：「转化」2024-03 改名「关键事件」（API `keyEvents`），且标记**不追溯**；`(not set)` 比例；阈值处理（开了 Google 信号时小数据被隐藏）；数据 24–48 小时内会变；Data API 拿不到用户级明细（要 BigQuery 导出，目标客户一般没有）；配额。GA4 收入只是**旁证**，收入以 Shopify 为准。

**Shopify**

- 读：Admin GraphQL `orders`（id、legacyResourceId、name、createdAt、processedAt、test、cancelledAt、currencyCode、presentmentCurrencyCode、totalPriceSet、currentTotalPriceSet、subtotalPriceSet、totalTaxSet、totalShippingPriceSet、totalDiscountsSet、totalRefundedSet、sourceName、customer { id }、customerJourneySummary { customerOrderIndex, firstVisit, lastVisit { source, landingPage, utmParameters } }）、`customers`、`products`；`shop { ianaTimezone, currencyCode }`；可选 `shopifyqlQuery`（需 read_reports，2025-10 起）。
- 映射：→ Order、OrderLine、Product、SKU、Person（客户 ID + 邮箱哈希，原文不落盘）、Refund。
- 检查项：Order 上的 `landingPageUrl` / `referrerUrl` 已弃用，用 `customerJourneySummary`；`ready=false` 表示还在处理；UTM 覆盖率是整个归因的命门。

**HubSpot**（B2B）

- 读：`/crm/v3/objects/contacts|companies|deals`（properties：lifecyclestage、hs_analytics_source、hs_analytics_source_data_1/2、hs_latest_source、amount、closedate、dealstage、pipeline、hs_is_closed_won）、`/crm/v4/associations`、`/crm/v3/pipelines/deals`。
- 映射：→ Contact(Person)、Company、Deal、LifecycleStage；首次来源 → Channel；`_data_1` → Campaign 候选（付费搜索时一般是 utm_campaign）。
- 检查项：来源属性是只读、由跟踪代码写入；API 导入的联系人来源是「离线来源」；交易阶段 ID 因门户而异。

**其他（第二批）**：TikTok（advertiser → campaign → adgroup → ad，ttclid，默认 7 天点击 + 1 天浏览）；Klaviyo（profiles、events、campaigns / flows；归因默认邮件 / 短信 5 天、推送 24 小时，按打开或点击计——Apple 邮件隐私保护的自动打开会虚增）；Salesforce（Campaign、CampaignMember、Lead / Contact / Opportunity、`Opportunity.CampaignId`、Campaign Influence）。

以上平台细节的未核实项：Meta `url_tags` 的位置、Shopify `Order.attribution` 新字段、GA4 是否已支持按关键事件分别设归因、GA4 阈值元数据字段名、TikTok 去重窗口、HubSpot Campaigns API v3、iOS 26 链接追踪保护的范围。映射包落地前逐条按官方文档核一次。

---

## 6. 对 Kumi 的意味

### 6.1 「本体构建助手」的设计

**形态**：第三个内置构建助手（每个工作空间一个，照 `server/integrations/assistant.ts`），带内置技能 `ontology-builder`，技能的 `references/` 里放模板（§5）和每个平台的映射包说明；映射包本身是**服务端代码 / 数据**（确定性），技能文档只教模型何时调用、怎么解释。

**工具（建议）**

| 工具 | 确定性 / LLM | 确认 | 输入 → 输出 |
|---|---|---|---|
| `list_sources` | 确定性 | 免 | → 已发布集成、MCP、数据表、本会话附件；按 baseUrl / 动作指纹识别平台（meta / google_ads / ga4 / shopify / hubspot / unknown） |
| `sample_source(sourceId, action, params)` | 确定性 | 免（只读） | 调读动作取一页样本，**只留在会话内存**，返回脱敏样本 + 画像（类型、空值率、基数、唯一性、格式标签、值域、时间跨度） |
| `apply_platform_pack(platform, sourceId)` | 确定性 | 免 | → 本体草稿片段（对象、属性、关系、主键、默认指标）+ 校验结果（字段缺失、权限不足） |
| `propose_mapping(sourceId, columns)` | LLM（受限词表） | 免 | 非标字段 / 自建表格列 → 模板属性候选 + 理由 + 置信度 |
| `score_links(a, b)` | 确定性 | 免 | 两个字段间的值重合率、格式一致性、越界率 → **覆盖率**（「近 30 天 72% 订单带 UTM，其中 85% 对上 Meta 活动」） |
| `preview_metric(metricDraft, period)` | 确定性 | 免 | 按草稿口径用样本 / 实时读算出数字，用于选择题的选项预览和对账 |
| `ask_user`（已有） | — | — | 选择题 + 预览数字 + 推荐项 |
| `save_ontology(draft)` | 确定性校验 | **要确认** | 存草稿（照 `save_integration`），先跑结构 lint |
| `run_ontology_checks` | 确定性 + 评估 | 免 | lint、覆盖率、对账、能力问题评估 → 一张结果卡 |
| `start_review`（已有） | — | 要确认 | 把需人定的条目按组发评审单 |
| 发布 | 人在界面上做 | — | 版本 +1，绑定的 Agent 生效 |

**流程细化**

1. **定范围（3–5 题）**：业务形态（DTC 电商 / B2B 线索 / 两者 / 其他）、在用平台（勾选，标出已连接 / 未连接，未连的给「去连接」入口）、主报表币种和时区、「最常问的 3 个问题」（可选，给示例）、「上传一份周报或投放表」（可跳过）。
2. **盘点**：`list_sources`；未连接的关键平台提示连接（这一步可能卡几天，构建可以先跑已连的部分）。
3. **取样与画像**：每个平台的关键读动作各取一页（订单取最近 30 天一页），只存画像聚合数，不存原值。
4. **套模板**：`apply_platform_pack`；按步骤 1 的业务形态裁剪 MVO；周报的列用 `propose_mapping` 对到指标和维度（「周报里『投产』列 = ROAS，数值与按（b）口径算的一致」）。
5. **关系与身份**：`score_links` 对模板里的跨源关系逐条算覆盖率；覆盖率低于阈值（如 50%）的，把原因摆出来（「Meta 广告的链接里没有 UTM」）并给修复建议（「在 Meta 的 URL 参数里加 `utm_id={{campaign.id}}`」）——**这个建议本身就是很大的价值**；身份规则给模板默认，问 1–2 题（屏蔽哪些域名、是否用手机）。
6. **口径**：按 §5.5 的决定项出选择题，每题带 `preview_metric` 算出的数字，推荐项对齐周报；一次一组、每批 ≤10。
7. **营销活动分组**：LLM 对活动名做模式归纳（「名字以 `2611_` 开头的 14 个活动，跨 Meta 和 Google」），提议分组规则（正则 / 前缀）而不是逐条分配；人确认规则。
8. **能力问题**：从周报列、步骤 1 的问题和模板的默认问题生成 10–20 道，每道写清楚要用的对象和指标；人整批勾选删改；存为该本体的评估集。
9. **校验**：`run_ontology_checks`——lint 0 错误、能力问题可答率 ≥80%、核心指标对账在容差内；不过线的列出缺什么。
10. **评审与发布**：`save_ontology` → 评审单（口径组、身份组、分组规则组，各自可整组通过）→ 人发布；**存储授权单独一张卡**（存哪些对象、存多久、怎么删、谁能看），不授权就只实时读。
11. **维护**：漂移检测（定时比对字段、对账突变、命名不规范的新活动）、用量反馈（解析失败、答不了、被纠正）→ 只新增的自动应用并记审计，其余进评审单。

**纠正怎么回流**

- 用户在会话里纠正（「ROAS 不是这么算的」）→ Agent 不写记忆，而是起草本体修改提议（上轮调研已定的原则）→ 进评审单 → 发布新版本 → 受影响的能力问题自动重跑。
- 评审单里「退回 + 批注」→ 构建助手读批注改草稿再提交。
- 低分评估结果 → 加入评估集（现有能力）→ 下次改本体时作回归。

### 6.2 确定性代码 vs LLM 的分工

| 确定性代码 | LLM |
|---|---|
| 平台识别、映射包套用、单位换算 | 非标字段 / 自建表格列的含义（受限词表内选） |
| 画像统计、格式检测、哈希与规范化 | 描述、同义词（中英日）、术语表 |
| 关系打分与覆盖率、对账 | 活动命名规律归纳、分组规则提议 |
| 指标计算（`preview_metric` / `compute_metric`） | 从周报反推口径、把平台字段对上周报列 |
| 结构 lint、能力问题可答性检查 | 能力问题起草、选择题的措辞和推荐理由 |
| 身份合并（规则执行） | 解释覆盖率低的原因、给修复建议 |
| 漂移检测 | 漂移的修改提议 |

### 6.3 端到端模拟：一个真实规模的团队

**团队**：跨境 DTC 护肤品牌，营销 4 人（负责人、投放、内容、数据兼职），投 Meta（2 个广告账户）+ Google Ads（1 个账户），Shopify 一个店，GA4，Klaviyo；每周一出一张 Google Sheets 周报（分渠道花费、订单、收入、ROAS、新客、CAC）。

| 阶段 | 内容 | 耗时（人） | 人的决定 |
|---|---|---|---|
| 连接集成 | Meta、Shopify、GA4 OAuth 各几分钟；Google Ads 要 developer token（**基础访问权限的审批可能要几个工作日**【判断，需核实当前审批时长】）；Klaviyo API Key | 30–60 分钟 + 等审批 | 0 |
| 1 定范围 | 5 题，上传周报 CSV | 5 分钟 | 4 |
| 2–4 盘点、取样、套模板 | 自动；助手展示「识别到 5 个平台，按 DTC 电商裁剪出 14 个对象、22 个指标」；周报 8 列中 7 列对上 | 5–10 分钟（看） | 1（第 8 列「自然流量收入」怎么算） |
| 5 关系与身份 | 订单 UTM 覆盖率 68%，Meta 活动能对上 81%、Google 92%；提示 Meta 的 Advantage+ 活动没带 UTM，给出参数写法；身份 2 题 | 10 分钟 | 3 |
| 6 口径 | 收入基数、退款、测试单、新客定义、CAC 口径、报表时区、币种、Meta 转化动作、我方归因来源 | 15–20 分钟 | 9 |
| 7 活动分组 | 助手归纳出 3 条命名规则覆盖 85% 的活动 | 5 分钟 | 1 |
| 8 能力问题 | 生成 16 道，删 2 道、改 1 道 | 5 分钟 | 1 |
| 9 校验 | 可答率 14/14；对账：花费差 0.3%、订单数差 0.8%、收入与周报差 2.1%（原因：周报按北京时间、店铺按太平洋时间）→ 回到步骤 6 改一题 | 5 分钟 | 1 |
| 10 评审发布 | 负责人审口径组和身份组（另一个人），存储授权：只存每日投放事实和订单汇总、保存 13 个月 | 15 分钟 | 2 |
| **合计** | | **约 1.5–2 小时人工投入，跨 1 个工作日（不含等 Google 审批）** | **约 22 个** |

B2B 团队（HubSpot + Google Ads + LinkedIn + GA4）类似，决定数相近，多了「生命周期阶段映射」「交易阶段映射」「线索归属首次来源还是最近来源」三题，少了退款、税这类电商题。

**和行业对比**【判断】：Palantir 训练营 1–5 天（数据已接好）、从业者说语义层首次价值 30–60 天、Thoughtworks 说本体每轮迭代 4–8 周【第三方】。Kumi 能压到 1 天，**不是因为技术更强，而是因为范围窄（营销 + 5 个标准平台）、映射包预置、决定只有 20 个左右**。这个估算依赖映射包的质量，未经真实用户验证。

### 6.4 风险与对策

| 风险 | 说明 | 对策 |
|---|---|---|
| **UTM 质量差** | 跨源 ROAS 的覆盖率由客户的 UTM 习惯决定；覆盖率低时我方口径没法用 | 永远展示覆盖率和「未归因」；构建时给出可直接粘贴的 URL 参数写法；漂移检测里做「UTM 体检」；平台口径作为兜底并列 |
| **决策疲劳 / 用户不愿审** | 一次问 50 个问题，用户会全选默认或放弃 | 只问四类必须人定的；每批 ≤10；推荐项对齐周报；「全部按推荐」+ 事后对账兜底 |
| **口径争论是组织问题** | 负责人和投放对 ROAS 理解不同 | 评审单分组发给有决定权的人；允许并存多个命名指标（「ROAS（老板版）」）而不是强行统一；口径变更留版本 |
| **映射包维护成本** | Google Ads 月更、Meta 每 4 个月、平台静默改语义 | 映射包按 API 版本标注；定期（每季度）核；对账突变报警；把映射包维护算进产品路线图 |
| **假关系 / 假键** | 推断出的关系看起来成立其实是巧合 | 跨源关系只用映射包里写好的键；推断只用于自建表格，且必须写依据、过覆盖率阈值、人审 |
| **身份误合并** | 隐私事故 | 只用确定性规则、屏蔽值、上限、最大簇审计；不做概率合并 |
| **PII 与存储** | 构建时取样也会碰到邮箱、地址 | 样本只在内存、画像只存聚合；哈希在读取时完成；存储授权单独确认（用户已决） |
| **样本不代表全量** | 一页样本看不到稀有枚举、季节性 | 画像标注样本时间窗；漂移检测补；关键约束在同步时（P1）全量再验 |
| **集成没连好 / 权限不足** | 构建卡在第一步 | 构建可分平台增量进行；`apply_platform_pack` 报出缺哪个权限范围 |
| **「完整」期望** | 用户以为建完就能回答一切 | 明确用能力问题定义「可用」；答不了时说缺什么；用量驱动生长 |
| **缺定时运行** | 漂移检测、对账、同步都需要 | 首版构建不依赖；维护阶段依赖——与 P1 同步一起做 |

### 6.5 可以复用的 Kumi 现有能力

| 现有能力 | 位置 | 在构建里的用途 |
|---|---|---|
| 构建助手框架 + 内置技能 | `server/integrations/assistant.ts`、`server/engine/builtin-skills/integration-creator/` | 照抄成「本体构建助手」+ `ontology-builder` 技能；平台参考文档（已有 `meta.md`、`google.md`）扩展为映射包说明 |
| 系统集成读动作 + 试调 | `server/integrations/engine.ts`、`test_integration` | 取样；用运行者凭据；256 KB / 30 秒限制对取样够用 |
| `save_*` 需确认 + 草稿 / 已发布 / 版本 | `save_integration`、资产模型 | `save_ontology` 同模式 |
| 表格附件结构化读取 | `server/engine/tabular.ts`（CSV / TSV / XLSX / JSON，≤500 行） | 读周报、读活动映射表 |
| 提问卡 `ask_user` | `server/engine/cards/ask-user.ts`、`shared/schema-form.ts` | 选择题 + 预览数字 + 推荐项；评估运行里是记录模式 |
| 交互卡片 + `$ref` 来源核对 | `show_card`、`shared/cards/resolve.ts` | 覆盖率卡、对账卡、草稿 diff 卡，数字可核对 |
| 先预览后确认 + 可编辑参数 | `server/engine/approval.ts`、`ToolContext.previews` | `save_ontology` 的确认里展示增 / 改 / 删（Fabric 式补丁预览） |
| 评审单 | `server/engine/reviews.ts`、`start_review` | 口径组、身份组、分组规则组分别审；结论写回会话，助手据批注修改 |
| 评估（评估集、基线、对比、低分入集） | `server/evals/` | 能力问题 = 本体的评估集；发布前门槛；版本间回归 |
| 应用数据表 | `server/engine/tables/` | P1 物化的参考实现（现在是应用私有、不能 join、每表 5 万行，要扩成工作空间级） |
| 审计 | 现有审计 | 自动应用的「只新增」变更逐条记审计 |

**缺的**：映射包（新）、画像与关系打分代码（新）、`preview_metric` / `compute_metric` 计算器（新）、结构 lint（新）、定时运行（漂移、对账；平台级新能力）、工作空间级数据表（P1）。

---

## 7. 不要做

| 不做 | 原因 |
|---|---|
| 让 LLM 从原始数据「发现」本体 | 非层级关系 F1 0.08–0.63，命名字面 F1 0.09；营销的结构是公开的，不需要发现 |
| 把每个平台建成独立的对象类型 | Palantir「系统孤岛」反模式；Meta 和 Google 的活动是同一个「广告活动」 |
| 一次给用户一个大 diff 或 50 个问题 | Snowflake 的实测教训 |
| 开放式提问（「请定义 ROAS」） | 非技术用户答不了；选择题 + 数字预览更准 |
| 用 LLM 或概率模型合并人 | 传递闭包误合并；全行业都用确定性规则 |
| 把平台自报转化相加 | 同一订单被多个平台各算一次 |
| 没有对账就发布 | 口径错一次，信任就没了 |
| 依赖查询历史起步 | 目标客户没有；上线后用 Kumi 自己的对话历史补 |

---

## 8. 需要用户决定的问题

1. **是否预置并长期维护平台映射包**：推荐是。首批 Meta、Google Ads、GA4、Shopify、HubSpot；第二批 TikTok、Klaviyo、Salesforce、巨量、Ptengine（自家产品）。这是「1 天可用」的前提，也是每季度的维护负担。
2. **「我方归因」的默认口径**：推荐 Shopify 订单末次访问 UTM 归因、平台自报并列、不做多触点模型；B2B 默认 HubSpot 首次来源。
3. **构建时样本与画像的落盘**：推荐样本只在会话内存，画像只存聚合统计（空值率、基数、格式），不存任何原值。
4. **定时运行的顺序**：推荐首版构建不依赖；漂移检测和对账在 P1 与同步、定时运行一起做。
5. **能力问题是否就是 Agent 评估集**：推荐是，发布门槛设为可答率 ≥80% 且核心指标对账在容差内；门槛是否硬拦截（不过线不能发布）还是只警告，需要定。
6. **允许并存多个同名口径吗**（「ROAS（老板版）」「ROAS（投放版）」）：推荐允许命名区分，但每个 Agent 默认只用一个。
7. **构建助手要不要主动给「改 UTM 设置」的写操作**（例如直接改 Meta 的 URL 参数）：推荐首版只给建议文字，不执行写操作。

---

## 来源

官方（厂商文档、博客、财报会）：

- Palantir · Create an object type：https://www.palantir.com/docs/foundry/object-link-types/create-object-type/
- Palantir · Create a link type：https://www.palantir.com/docs/foundry/object-link-types/create-link-type/
- Palantir · Pipeline Builder ontology output：https://www.palantir.com/docs/foundry/pipeline-builder/outputs-add-ontology-output
- Palantir · HyperAuto：https://palantir.com/docs/foundry/hyperauto/overview/
- Palantir · Palantir MCP available tools：https://www.palantir.com/docs/foundry/palantir-mcp/available-tools/
- Palantir · AI FDE：https://www.palantir.com/docs/foundry/ai-fde/overview ；2026-03 公告：https://palantir.com/docs/foundry/announcements/2026-03/
- Palantir · Ontology best practices / anti-patterns / design validation：https://www.palantir.com/docs/foundry/ontology/ontology-best-practices ；https://www.palantir.com/docs/foundry/ontology/ontology-anti-patterns ；https://www.palantir.com/docs/foundry/ontology/ontology-design-validation
- Palantir 财报会：Q4 2023（2024-02-05）https://www.fool.com/earnings/call-transcripts/2024/02/05/palantir-technologies-pltr-q4-2023-earnings-call-t/ ；Q1 2024（2024-05-06）https://www.fool.com/earnings/call-transcripts/2024/05/06/palantir-technologies-pltr-q1-2024-earnings-call-t/
- Microsoft · Generate ontology from semantic models（2026-09-09，更新 2026-10-01）：https://learn.microsoft.com/en-us/fabric/iq/ontology/how-to-generate-from-semantic-models
- Microsoft · Use the ontology agent（2026-09-06，更新 2026-09-29）：https://learn.microsoft.com/en-us/fabric/iq/ontology/how-to-use-ontology-agent
- Microsoft · Ontology tutorial（更新 2026-10-07）：https://learn.microsoft.com/en-us/fabric/iq/ontology/tutorial-1-create-ontology
- Microsoft · Data agent configuration best practices（2026-08-27）：https://learn.microsoft.com/en-us/fabric/data-science/data-agent-configuration-best-practices
- Snowflake · Semantic View Autopilot 文档：https://docs.snowflake.com/en/user-guide/views-semantic/autopilot ；博客（2026-02-03）：https://www.snowflake.com/en/blog/semantic-view-autopilot/
- Snowflake · 建模最佳实践：https://docs.snowflake.com/en/user-guide/views-semantic/best-practices-modeling ；开发者指南（2026-02-03）：https://www.snowflake.com/en/developers/guides/best-practices-semantic-views-cortex-analyst/
- Snowflake · Verified query suggestions：https://docs.snowflake.com/en/user-guide/views-semantic/verified-query-suggestions ；VQR：https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-analyst/verified-query-repository ；Evaluations：https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-analyst-evaluations
- Snowflake · Using AI to improve AI（2026-02-24）：https://www.snowflake.com/en/engineering-blog/using-ai-improving-ai/ ；Cortex Analyst 准确率（2024-08-29）：https://www.snowflake.com/en/blog/engineering/cortex-analyst-text-to-sql-accuracy-bi/
- Snowflake-Labs · semantic-model-generator（已弃用）：https://github.com/Snowflake-Labs/semantic-model-generator
- Databricks · Genie set up（2026-10-09）：https://docs.databricks.com/aws/en/genie/set-up ；best practices（2026-09-11）：https://docs.databricks.com/aws/en/genie/best-practices ；knowledge store（2026-10-09）：https://docs.databricks.com/aws/en/genie/knowledge-store ；benchmarks（2026-09-17）：https://docs.databricks.com/aws/en/genie/benchmarks ；monitor：https://docs.databricks.com/aws/en/genie/monitor ；AI comments：https://docs.databricks.com/aws/en/comments/ai-comments
- Databricks · Production-ready Genie spaces（2026-02-06）：https://www.databricks.com/blog/how-build-production-ready-genie-spaces-and-build-trust-along-way
- dbt · Wizard semantic layer（2026-09-08）：https://docs.getdbt.com/best-practices/how-to-use-wizard/wizard-7-semantic-layer ；Copilot：https://docs.getdbt.com/docs/cloud/studio-ide/develop-copilot ；semantic layer conclusion：https://docs.getdbt.com/best-practices/how-we-build-our-metrics/semantic-layer-9-conclusion ；pitfalls（2025-06-13）：https://www.getdbt.com/blog/semantic-layer-pitfalls ；2026 基准：https://docs.getdbt.com/blog/semantic-layer-vs-text-to-sql-2026
- Salesforce · Auto Mapping model card（仅搜索摘要）：https://help.salesforce.com/s/articleView?language=en_US&id=sf.c360_a_auto_mapping_model_card.htm&type=5 ；身份规则集 Trailhead：https://trailhead.salesforce.com/content/learn/projects/quick-start-create-identity-resolution-ruleset/get-started-with-identity-resolution-ruleset ；必需对象映射：https://trailhead.salesforce.com/content/learn/modules/data-and-identity-in-salesforce-cdp/map-required-objects
- Segment · Identity resolution settings（2026-06-26）：https://www.twilio.com/docs/segment/unify/identity-resolution/identity-resolution-settings ；Suggested mappings（2025-10-23）：https://www.twilio.com/docs/segment/connections/reverse-etl/suggested-mappings-nutrition-facts
- RudderStack · ID stitcher：https://www.rudderstack.com/docs/profiles/dev-docs/profiles-yaml/id-stitcher/ ；audit：https://rudderstack.com/docs/profiles/dev-docs/profiles-audit
- Hightouch · Identifier rules：https://hightouch.com/docs/identity-resolution/identifier-rules ；monitor：https://hightouch.com/docs/identity-resolution/monitor
- Glean · Knowledge graph（更新 2026-09-29）：https://docs.glean.com/security/knowledge-graph ；Enterprise Graph：https://www.glean.com/enterprise-context/enterprise-graph
- Stardog · Guided ontology creation：https://docs.stardog.com/voicebox/guided-ontology-creation-and-mapping/
- Neo4j · LLM Graph Builder：https://neo4j.com/labs/genai-ecosystem/llm-graph-builder/ ；KG builder：https://neo4j.com/docs/neo4j-genai-python/current/user_guide_kg_builder.html ；去重：https://neo4j.com/labs/agent-memory/how-to/deduplication/
- Cognee · Ontologies：https://docs.cognee.ai/core-concepts/further-concepts/ontologies
- Microsoft Research · GraphRAG auto-tuning（2024-09-09）：https://www.microsoft.com/en-us/research/blog/graphrag-auto-tuning-provides-rapid-adaptation-to-new-domains/
- Cube · D3（2025-06-05）：https://cube.dev/blog/unleashing-agentic-analytics-with-cube-d3 ；AtScale 自动生成（2024-08-22）：https://www.atscale.com/blog/automatic-semantic-model-generation-in-atscale/ ；Looker LookML 助手（更新 2026-10-06）：https://docs.cloud.google.com/looker/docs/write-lookml-gemini
- GA4 Data API schema：https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema ；数据新鲜度：https://support.google.com/analytics/answer/11198161
- Google Ads · 归因模型下线（2023-04）：https://ads-developers.googleblog.com/2023/04/first-click-linear-time-decay-and.html ；点击转化上传：https://developers.google.com/google-ads/api/docs/conversions/upload-clicks ；月更公告（2025-09-04）：https://ads-developers.googleblog.com/2025/09/more-frequent-releases-coming-for.html
- Meta · Insights 指标可用性变更（2025-10-16，2026-01-12 生效）：https://developers.facebook.com/blog/post/2025/10/16/ads-insights-api-metric-availability-updates/ ；CAPI 去重：https://developers.facebook.com/docs/marketing-api/conversions-api/deduplicate-pixel-and-server-events ；客户信息参数：https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/customer-information-parameters ；版本：https://developers.facebook.com/docs/marketing-api/overview/versioning
- Shopify · Order（2026-10）：https://shopify.dev/docs/api/admin-graphql/latest/objects/Order ；CustomerJourneySummary：https://shopify.dev/docs/api/admin-graphql/latest/objects/customerjourneysummary ；ShopifyQL：https://shopify.dev/changelog/shopifyqlquery-now-available-in-graphql-admin-api
- HubSpot · 流量来源属性：https://knowledge.hubspot.com/properties/understand-traffic-source-properties
- Klaviyo · 转化追踪（更新 2026-03-26）：https://help.klaviyo.com/hc/en-us/articles/115005248128-Understanding-message-conversion-tracking
- Fivetran schema 变更：https://fivetran.com/docs/getting-started/fivetran-dashboard/connectors/schema ；Airbyte：https://docs.airbyte.com/platform/using-airbyte/schema-change-management

论文：

- Babaei Giglou 等，LLMs4OL，ISWC 2023，arXiv:2307.16648
- LLMs4OL 2024 挑战赛综述，arXiv:2409.10146；2025 挑战赛：https://www.tib-op.org/ojs/index.php/ocp/article/view/2913
- Lo 等，OLLM，NeurIPS 2024，arXiv:2410.23584
- Caufield 等，SPIRES / OntoGPT，Bioinformatics 2024，arXiv:2304.02711
- Saeedizade & Blomqvist，Navigating Ontology Development with LLMs，ESWC 2024
- Lippolis 等，Ontology Generation using LLMs，arXiv:2503.05388（ESWC 2025）
- Zhang 等，OntoChat，arXiv:2403.05921；Bench4KE，arXiv:2505.24554；CQ4OE，arXiv:2609.26029
- Uschold & Gruninger，Ontologies: Principles, Methods and Applications，KER 1996
- Presutti 等，eXtreme Design：https://oro.open.ac.uk/39265
- Halevy 等，Pay-as-you-go data integration：https://research.google/pubs/web-scale-data-integration-you-can-only-afford-to-pay-as-you-go/
- Koutras 等，Valentine，ICDE 2021，arXiv:2010.07386；Liu 等，Magneto，PVLDB 18(8) 2025，arXiv:2412.08194；Parciak 等，arXiv:2407.11852
- Sherlock（KDD 2019）；Sato，arXiv:1911.06311；DODUO，arXiv:2104.01785；Korini & Bizer，arXiv:2306.00745；ArcheType，arXiv:2310.18208；CHORUS，arXiv:2306.09610
- Peeters、Steiner、Bizer，Entity Matching using LLMs，EDBT 2025，arXiv:2310.11244；Fan 等，BatchER，arXiv:2312.03987；Entity Resolution in Practice，arXiv:2607.26298
- Rostin 等，A Machine Learning Approach to Foreign Key Discovery，WebDB 2009；Jiang & Naumann，HoPF，JIIS 2020；Lin、He、Chaudhuri，Auto-BI，PVLDB 16，arXiv:2306.12515；arXiv:2603.04176；LLM-FK，arXiv:2603.07278
- BIRD，arXiv:2305.03111；Spider 2.0，arXiv:2411.07763；Sequeda 等，arXiv:2311.07509；Allemang & Sequeda，arXiv:2405.11706
- Poveda-Villalón 等，OOPS!，IJSWIS 2014：https://www.semantic-web-journal.net/node/989
- AmbiSQL，arXiv:2508.15276；Sphinteract，PVLDB 18：https://www.vldb.org/pvldb/vol18/p1145-zhao.pdf；BDIViz，arXiv:2507.16117
- OAEI 交互匹配赛道 2023 / 2024：https://oaei.ontologymatching.org/2024/results/interactive/
- Rasmussen 等，Zep / Graphiti，arXiv:2501.13956
- How Sustainable are Biomedical Ontologies?，AMIA 2018：https://pubmed.ncbi.nlm.nih.gov/30815087/

第三方：

- Natalie Meurer，The Dirty Secret of Forward Deployed Engineering（AI Engineer World's Fair 2026）：https://ai.engineer/talks/the-dirty-secret-of-forward-deployed-engineering
- Lokad · Review of Palantir（2026-04）：https://www.lokad.com/review-of-palantir-com
- Team400 · Fabric IQ ontology from semantic model（2026-05-07）：https://team400.ai/blog/2026-05-fabric-iq-ontology-from-semantic-model
- Anusha Kovi · I defined the same business metric in 4 semantic layers（2026-03-18）：https://hackernoon.com/i-defined-the-same-business-metric-in-4-semantic-layers-3-of-them-disagreed
- mindblaze · Identity resolution in Data 360（2026-04-21）：https://mindblaze.ai/blog/identity-resolution-data-360/ ；scandiweb（2025-06-02）：https://scandiweb.com/blog/identity-resolution-in-salesforce-data-cloud/
- Thoughtworks · Why ontologies fail, build anyway（2026-06-17）：https://www.thoughtworks.com/insights/blog/data-strategy/why-ontologies-matter-fail-build-anyway
- Supermetrics · Meta 2026-01-12 变更：https://docs.supermetrics.com/docs/facebook-ads-new-historical-limitations-attribution-window-and-metric-removals-january-12-2026
- Adswerve · GA4 BigQuery 流量来源：https://adswerve.com/technical-insights/four-different-ga4-traffic-flavors-in-the-bigquery-export
- InfoTrust · iOS 17 链接追踪保护：https://infotrust.com/articles/advanced-tracking-and-fingerprint-protection-in-ios17/
- Terminus · Meta UTM 跟踪：https://www.terminusapp.com/blog/meta-facebook-ads-utm-tracking-2026/
- KP Playbook · GA4 关键事件改名：https://kpplaybook.com/resources/complete-guide-to-key-events-conversions-in-ga4-new-march-2024/
- Content Marketing Institute · critical few metrics：https://contentmarketinginstitute.com/content-optimization/content-marketing-optimization-focus-on-critical-few-metrics
- Sealmetrics · UTM governance：https://docs.sealmetrics.com/guides/utm-governance
- thisandthat · Semantic web failed on upkeep：https://www.thisandthat.chat/blog/semantic-web-failed-on-upkeep/

未能核实（使用时注意）：Palantir 训练营博客正文（403）、Palantir MCP 工具数、Fabric 官方限制页、Salesforce Auto Mapping 准确率、Glean 抽取方法与准确率、Cube 生成向导是否用 LLM、Fabric 数据 Agent「≤25 张表」等旧数字、「最小可用本体」的权威定义、Google Ads developer token 当前审批时长、§5.6 末尾列出的平台细节。

---

## 核实记录（2026-10-10，M2-1）

§5.6 的未核实项按官方文档逐条核对，结论已写进 integration-creator 的 references（`server/engine/builtin-skills/integration-creator/references/`）：

| 项 | 结论 | 出处 |
|---|---|---|
| Meta `url_tags` 的位置 | 在**广告创意（AdCreative）**上，广告（Ad）没有这个字段。读法：`GET /{creative_id}?fields=url_tags`，或广告上 `fields=creative{url_tags}` | https://developers.facebook.com/docs/marketing-api/reference/ad-creative ；https://developers.facebook.com/docs/marketing-api/reference/adgroup |
| Meta 当前版本 | `v26.0`（2026-07-29），上一版 `v25.0`（2026-02-18） | https://developers.facebook.com/docs/graph-api/changelog |
| Meta insights 参数 | `time_range` 为 `{'since','until'}`；`time_increment` 1–90 / monthly / all_days；`level` account / campaign / adset / ad；`spend` 为数字字符串；`actions` / `action_values` 为 AdsActionStats 列表；游标分页 | https://developers.facebook.com/docs/marketing-api/reference/ad-account/insights/ |
| Meta 7d_view / 28d_view | 2026-01-12 起不再返回数据（空、不报错）；1d_click / 7d_click / 28d_click / 1d_view / 1d_ev 保留（多家第三方一致；Meta 开发者博客的变更公告只找到链接、未逐字核对；官方参考页仍列出窗口名） | https://developers.facebook.com/blog/post/2025/10/16/ads-insights-api-metric-availability-updates/ ；https://ppc.land/meta-restricts-attribution-windows-and-data-retention-in-ads-insights-api/ |
| Shopify `Order.attribution` | 已存在，类型 `OrderAttribution`，只有 `displayName`、`handle`、`icon`（渠道显示用），**没有 UTM**；归因仍用 `customerJourneySummary`（`customerOrderIndex`、`firstVisit` / `lastVisit.utmParameters`、`ready`）。`landingPageUrl` / `referrerUrl` 已弃用 | https://shopify.dev/docs/api/admin-graphql/latest/objects/Order ；https://shopify.dev/docs/api/admin-graphql/latest/objects/OrderAttribution ；https://shopify.dev/docs/api/admin-graphql/latest/objects/CustomerJourneySummary ；https://shopify.dev/docs/api/admin-graphql/latest/objects/CustomerVisit |
| Shopify 版本与查询 | 最新 `2026-10`；五个固定查询经 Shopify 官方 schema 校验通过（`list_orders` 需 `read_orders` + `read_customers`）；`Customer.email` 已弃用，改用 `defaultEmailAddress`；`ordersCount(limit: null)` 不设 10,000 上限；单次查询成本上限 1,000 点（`list_orders` 每页最多约 40 条） | https://shopify.dev/docs/api/admin-graphql/latest/queries/orders ；https://shopify.dev/docs/api/admin-graphql/latest/objects/Customer ；https://shopify.dev/docs/api/admin-graphql/latest/queries/ordersCount ；https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits |
| Shopify 认证 | Admin API 只认 `X-Shopify-Access-Token`；2026-01-01 起后台不能新建旧式自定义应用，新应用走 Dev Dashboard，客户端凭据令牌 24 小时过期；授权码流程的新公开应用要用会过期的离线令牌（`expiring=1`，refresh token 90 天） | https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/authorization-code-grant ；https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant ；https://community.shopify.dev/t/starting-january-1-2026-you-will-not-be-able-to-create-new-legacy-custom-apps-this-will-not-impact-any-existing-apps/26798 |
| GA4 阈值元数据字段名 | `metadata.subjectToThresholding`（布尔）；另有 `dataLossFromOtherRow`、`samplingMetadatas`、`dataTruncationReasons`、`currencyCode`、`timeZone`、`emptyReason` | https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/ResponseMetaData |
| GA4 维度 / 指标名 | `sessionSource`、`sessionMedium`、`sessionCampaignId`、`sessionCampaignName`、`sessionDefaultChannelGroup`、`landingPage`、`landingPagePlusQueryString`、`transactionId`；`sessions`、`totalUsers`、`keyEvents`、`transactions`、`ecommercePurchases`、`purchaseRevenue` 均存在。没有 `keyEvents:事件名`，只有 `sessionKeyEventRate:事件名` / `userKeyEventRate:事件名` | https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema |
| GA4 `runReport` | `POST /v1beta/properties/{id}:runReport`；`limit` 默认 10,000、最多 250,000；`offset`；响应带 `rowCount`；scope `analytics.readonly` | https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runReport |
| GA4 按关键事件分别设归因 | **仍未核实**：第三方文章称已支持按关键事件设归因模型与回溯期，官方帮助页（support.google.com/analytics/answer/10597962）本次抓取被拦，未能确认。P0 不依赖它 | https://www.1clickreport.com/blog/ga4-per-conversion-attribution-settings-2026 |
| Google Ads 当前版本 | REST 参考列出 v25（最新）、v24、v23 | https://developers.google.com/google-ads/api/rest/reference/rest |

本次没有核对：TikTok 去重窗口、HubSpot Campaigns API v3、iOS 26 链接追踪保护（P0 不涉及）。
