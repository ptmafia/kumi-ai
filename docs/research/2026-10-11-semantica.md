# Semantica 调研：对 Kumi 本体有没有参考价值（2026-10-11）

对象：Semantica，官网 https://getsemantica.ai ，开源仓库 https://github.com/semantica-agi/semantica （原 `Hawksight-AI/semantica`，现在跳转到这里）。PyPI 包名 `semantica`，当前版本 0.7.0，MIT 许可。源码浅克隆到 `/tmp/semantica-src/repo`（commit `6d7364d`，2026-10-10），只读，没有安装依赖，也没有运行。

**同名混淆**：`semantica.ai` 是另一回事。它现在是法国一个计算人文学团队做的维特根斯坦《逻辑哲学论》AI 阅读器，2017–2018 年是一家电商语义搜索公司，和本报告无关。本报告只讲 getsemantica.ai。

## 结论

**Semantica 是一个面向开发者的 Python 库，加一个自带的图谱浏览器（Explorer）。** 定位是「给企业 AI 用的、受治理的上下文与语义层」，卖点是：
- 知识图谱 / 上下文图谱；
- 决策记录与追溯；
- W3C PROV-O 溯源；
- OWL / SKOS / SHACL 本体；
- 确定性推理（Datalog、Rete、SPARQL）。

目标客户是受监管行业（能源、金融、医疗、法律）里能写 Python 的数据和 AI 工程师。公开的两个案例（Ausgrid 监管文件、Nereus 海洋生态金融）都是「把大量 PDF 抽成带出处的图谱」。

**对 Kumi 本体的参考价值：低到中。** 方向不同：
- Semantica 从文档里抽实体建图，本体是 RDF / OWL 意义上的类和属性，使用者是工程师。
- Kumi 从营销平台的结构化数据出发，本体管的是口径、关系、约束和动作，使用者是营销人员。

Kumi 在这些地方都明显更完整：
- 本体构建：模板、映射包、选择题定口径、基准题门槛、对账；
- 治理：评审单、发布检查、自动应用分流、回滚；
- Agent 实际怎么用本体：工具、口径出处、`metric_consistency`。

源码核实下来，Semantica 宣传的不少本体能力是空壳或只有骨架：
- HermiT / Pellet 推理校验没有实现；
- 宣称 5 个领域模板，实际只有 2 个；
- 审批流的状态存在进程内存里，也不校验审批人；
- Agent 侧的决策、策略、MCP 三条路径都没有读本体。

值得拿来用的是几条**设计规则**，不是它的实现。按价值排序：
1. 合并后的对象，每个属性都定好「以哪个来源为准」，并标出出处；
2. 动作的「决策记录 + 效果回看 + 先例」；
3. 缺省的置信度不算可信，自动应用要看「几个人、几个来源」佐证；
4. 把「收窄」判定写成明确规则，补进 `classifyChange`；
5. 从零搭建时，用出现频次和非空率决定「建不建类型、是否必填」。

都不新增入口。

## 1. Semantica 是什么

### 1.1 定位与目标用户（官网一手）

- 标题：「Governed Context & Semantic Layer for Enterprise AI」。
- 自我描述：「the graph-native layer of context, business semantics, and provenance beneath your LLM, vector store, and agents」。
- 强调「Deterministic core：Graph construction, reasoning, and provenance need no LLM」。
- 目标领域：能源、金融、医疗、制药、气候、法律等受监管行业，宣传语是「GDPR / EU AI Act / HIPAA audits are non-negotiable」。
- 交付形态：`pip install semantica`，通过 Python SDK、REST、MCP、CLI 接入。另有 Claude Code / Cursor 插件，见 `plugins/`。
- 「Trusted by」栏列了 BDT & MSD Partners、Ausgrid 等。只有 Ausgrid 和 Nereus 两篇案例有正文。

### 1.2 公司与团队

- 创始人 Kaif Ahmad，官网 About 页只列了他一个人。
- 贡献者头部是 KaifAhmad1（约 2,066 次提交）、Sameer6305（288）、ZohaibHassan16（146），其余是大量社区贡献者，属于社区众包型项目。
- 融资：Manifund 页面写着「has not raised formal grant funding in the last 12 months」，已筹 $0。没有查到风险投资。
- 仓库数据：2025-06 建库，约 13.9k star、1.6k fork。2026 年 5 月以来大约每 1–3 周发一个版本，仍是 0.x。
- 仓库里有一份增长手册 `GROWTH.md`，北极星目标是「1 万名真实使用的开发者」，说明项目目前偏市场驱动。

### 1.3 商业模式与定价

- 官网有 Pricing 入口，但页面抓不到：Cloudflare 拦截，Wayback 也没有存档。所以**定价未知**。
- 首页（2026-09 存档）写「Start free … Managed Cloud … Enterprise Forward Deployment … SLA-Backed Support」。但 Security 页（2026-08）写「Semantica has no managed cloud offering, and no plans to build one」，**两处互相矛盾**。
- 能确定的是：核心库是 MIT；收入来自定制部署和实施服务（案例页写的是「Contact for Custom Solution」）。

### 1.4 架构（README + 源码）

六个可以单独导入的模块：

| 模块 | 内容 | 实现程度（源码核实） |
|---|---|---|
| `semantica.ingest` | 30+ 连接器：Snowflake、Databricks、BigQuery、Salesforce、SAP、Looker、Power BI、文件、邮件、流、MCP 等 | 连接器是真的，外连都加了 SSRF 防护。**没有任何营销平台**（Meta、Google Ads、Shopify、GA4、HubSpot） |
| `semantica.semantic_extract` / `kg` | NER、关系 / 三元组抽取、去重、实体消解、图算法、双时态事实 | 较完整 |
| `semantica.ontology` | 从数据或文本生成本体、SHACL 生成与校验、质量门槛、能力问题、版本 | 有骨架，质量参差，见 §2 |
| `semantica.reasoning` | Datalog（半朴素不动点）、Rete、SPARQL、溯因 | 真实实现，但不读本体层级 |
| `semantica.context` | 上下文图谱、`record_decision`、先例检索、因果链、策略引擎、Agent 记忆 | 决策记录是真的；策略只做事后评估，不拦截 |
| `semantica.provenance` | W3C PROV-O 映射，导出 Turtle / JSON-LD | 完整 |

另外有一个 React Explorer（`explorer/`，约 6,000 行本体相关 TSX），提供本体编辑、提案评审、版本对比、SHACL Studio、SKOS 词表和对齐。认证只有一个 `SEMANTICA_API_KEY`，**没有多租户，也没有角色**。

## 2. 关键机制（写到能借鉴的程度）

### 2.1 构建：频次统计为主，LLM 很薄

- **结构化数据**：`RelationalSchemaMapper`（`semantica/kg/schema_mapper.py:83`）。
  - 一行 → 一个实体；外键 → 带类型的关系；联结表 → 只产生关系；
  - 每条记录带 `source`，供后面的冲突检测用。
- **类推断**：`ClassInferrer.infer_classes`（`semantica/ontology/class_inferrer.py:96-210`）。
  - 按实体 `type` 分组，出现次数 ≥ `min_occurrences`（默认 2）才建成类；
  - 类名转 PascalCase 单数，两个源类型归一后撞名就报错；
  - 在 ≥50% 实体里出现的键算作类的公共属性（:306-330）；
  - 层级推断实际上不起作用（按空格拆词，但类名已经没有空格）。
- **属性推断**：`PropertyGenerator`（`property_generator.py:159-222`）。
  - 关系的定义域和值域取两端实体的类型集合，取不到时填 `owl:Thing`；
  - 有一个日期类型的 bug：`2026-01-01T10:00` 会被判成 date（:389-406）。
- **草稿原则**：`bootstrap_schema()`（`bootstrap_schema.py:9-12, 62-122`）。
  - 频次只产生**提案**，固定带 `"draft": True`，文档写明「never applied automatically」；
  - 没过门槛的端点退回 `owl:Thing`。
- **LLM 生成**：`LLMOntologyGenerator`（`llm_generator.py`，133 行）。
  - 一个 prompt 加一个 JSON 示例；
  - 不和已有本体对齐，不去重，不校验，不做多轮。
- **领域模板**：docstring 说有 5 个领域，实际只有 healthcare（6 个类）和 finance（4 个类）（`domain_ontologies.py:77,109`）。
- **能力问题**：`CompetencyQuestion` 有 `question / category / priority / answerable / trace_to_elements` 字段（`competency_questions.py:42-73`）。
  - 但「能不能答」只是关键词子串匹配：问题里长度大于 3 的词出现在任一类名或属性名里，就算能答（:241-275）；
  - 覆盖率 = 能答数 ÷ 总数（`requirements_spec.py:184-254`）；
  - **它并不真的回答问题。**

### 2.2 质量：结构门槛是真的，但没接进发布流程

- `OntologyQualityGate`（`quality_gate.py:93-477`）是确定性的结构检查。
  - 问题码：`MISSING_DOMAIN`、`UNKNOWN_RANGE`、`ORPHAN_CLASS`、`ORPHAN_PROPERTY` 等，分 INFO / WARNING / ERROR / CRITICAL 四级；
  - 覆盖率 = 被属性引用的类的比例，与有端点的属性的比例，两者取平均；
  - 默认 `max_errors=0`；
  - **只作为 API 存在**，Explorer 的提案和发布都没有调用它。
- SHACL：从本体生成 SHACL 形状，分三档（`ontology_generator.py:808, 1156-1205`）。
  - basic；
  - standard：加枚举和格式；
  - strict：closed，不允许出现未声明的属性。
  - 用 pySHACL 校验，生成结构化报告（`ontology_validator.py:148-200`）。
- `OntologyValidator` 号称用 HermiT / Pellet 做一致性推理，实际是 `pass`（`ontology_validator.py:340-355`）。

### 2.3 维护与治理

- **变更影响分级**：`ChangeLogAnalyzer`（`change_management/change_log.py:167-273`）。
  - 删除类或属性 → CRITICAL / BREAKING；
  - 新增 → INFO / NON_BREAKING；
  - 定义域、值域或基数**收窄**（新集合是旧集合的真子集）或置空 → HIGH / BREAKING；
  - 父类、等价、互斥关系变化 → POTENTIALLY_BREAKING。
- **审批流**（只在 Explorer 后端，`semantica/explorer/routes/ontology.py:3181-3570`）。
  - 流程：草稿 → 提案（附 diff、空壳校验、可选的全量 SHACL 结果，都只是参考）→ 通过 / 退回 / 评论 → 发布；
  - `approve` 不校验身份和当前状态，已退回的提案也能直接通过（:3404-3416）；
  - 发布时只落地新增的类和属性，删除和约束变更不会生效；
  - 所有状态都在 `app.state` 内存里，重启就丢。它自己的文档 `docs/guides/ontology.md:354, 406` 也承认这一点；
  - 上面的影响分级和质量门槛都**没有接进**这个流程。
- 版本管理有两套互不一致的实现：`ontology_version_manager.py` 和 `managers.py`。
- **冲突**：`semantica/conflicts`。
  - 5 类冲突：值、类型、关系、时间、逻辑；
  - 解决策略可以按「实体.属性」单独设置（`conflict_resolver.py:102-111, 584-611`），可选：投票 / 按来源可信度加权 / 最新 / 最早 / 最高置信度 / 人工；
  - `SourceTracker` 在属性级记录来源和来源可信度；
  - 「人工」策略只是在 metadata 上打标记，没有队列。
- **信任分层**：`TierCalculator`（`context/tiers.py:15-30`）。
  - 按「几个来源佐证」为主、「抽取置信度」为辅，分 gold / silver / bronze / quarantine 四档；
  - 关键一条：**抽取器缺省填的 1.0 当作「没测过」，不当作可信**。缺数据只会降档，不会默认给高分。
- **双时态**：`BiTemporalFact`（`kg/temporal_model.py:17-67`）同时记 `valid_from / valid_until`（业务上的有效期）和 `recorded_at / superseded_at`（系统记录时间），支持 `state_at(时间点)` 回放。只作用于实例事实，不作用于本体定义。

### 2.4 Agent 怎么用

- **决策记录**：`record_decision(category, scenario, reasoning, outcome, confidence, entities)`（`context/agent_context.py:1690-1770`、`decision_recorder.py:196-240`）。
  - 写一个决策节点，连到相关实体，可以写入溯源；
  - `find_precedents` 按 reasoning 的向量相似度找以往决策，`trace_decision_chain` / `analyze_decision_influence` 沿因果边走；
  - **本体不参与**：`category` 和实体都不对照本体校验。
- **策略引擎**：`policy_engine.py:916-959`。
  - 只是对 metadata 做键值比较（`min_*` / `max_*` / `required_*`），而且有分支走不到的 bug；
  - 不拦截，只在事后写一条「应用了某策略」的边；
  - 文档说的「多级审批」实际只是事后记录外部审批。
- **MCP**：两套 MCP 工具（`semantica/mcp_server/__init__.py:671-881`、`semantica_mcp/mcp/tools/`）**都没有读写本体的工具**。
  - 唯一的本体资源 `semantica://ontology/schema` 引用了一个不存在的 `OntologyManager`，所以恒返回「not available」（`semantica_mcp/mcp/resources/registry.py:81-93`）。
- 总结：Semantica 的本体主要用来约束抽取（`semantic_extract/schema_validator.py:33`），以及导出给外部推理工具，**不约束 Agent 运行时**。

## 3. 和 Kumi 逐项对比

| 维度 | Semantica | Kumi | 判断 |
|---|---|---|---|
| 起点 | 从文档或表格抽实体，频次统计建类 | 平台映射包 + 营销起步模板；没有模板时由构建助手从上传的表格或集成样本搭建 | **Kumi 更好**：营销场景有现成结构，不用从零猜 |
| 口径（指标） | 没有指标概念 | 选择题，每个选项带用自家数据算出的数字和推荐项；指标版本、对账 | **Kumi 独有** |
| 能力问题 | 关键词子串匹配，不真的回答 | 基准题用评估模块真跑，可答率 ≥80% 是核心发布的硬门槛；P1 加改前改后对比 | **Kumi 更好** |
| 约束 | SHACL，三档严格度（工程师用） | 字段级、表达式、跨对象、状态流转，编译成 JS 和 SQL；error / warn；同步不拒绝只记违反 | **Kumi 更好**，而且营销人员看得懂 |
| 变更治理 | 影响分级规则清楚，但没接进流程；审批在内存里、不校验人 | `classifyChange` 分 auto / review / owner；发布检查；评审单；自动应用；回滚 | **Kumi 更好**；它的「收窄」判定可以补进来（建议 4） |
| 身份与合并 | 相似度去重（默认阈值 0.7，概率匹配），多种合并策略 | 只用确定性规则，冲突不自动合并，可拆开 | **Kumi 更稳**；但缺「属性以哪个来源为准」（建议 1） |
| 溯源 | 每条事实都有 PROV-O 出处，可导出 | 卡片口径出处（指标、版本、数据截至）、实例 `sources`、关系 `evidence` | 各有侧重；Kumi 对用户更有用，PROV 导出不需要 |
| 冲突与信任 | 按属性选策略、来源可信度、信任分层 | 漂移检测、对账突变、身份冲突 | 可以借「缺省不当可信」（建议 3） |
| Agent 使用 | 决策记录 + 先例 + 因果链，但不读本体 | 绑定、摘要、`resolve_entity` / `query_objects` / `compute_metric` / 动作工具，`metric_consistency` | **Kumi 远好**；它的「决策 + 先例」值得借（建议 2） |
| 时间 | 双时态，`state_at` 回放 | 定义有版本；实例记「数据截至」；指标考虑回补窗口 | 营销场景不需要双时态 |
| 界面 | Explorer：图谱、SHACL Studio、SKOS、提案评审，面向工程师 | 本体页、业务地图、变更清单、一句话加确认卡，面向营销人员 | **Kumi 的方向对**；它的界面是反面参照（术语密集） |
| 接数据 | 30+ 数据仓库和企业系统连接器，没有营销平台 | 集成构建 + 映射包（Meta、Google Ads、GA4、Shopify、HubSpot） | Kumi 对口；它的连接器对我们用处不大 |
| 多租户 | 无，单 API Key | 工作空间隔离、字段级个人信息、审计 | Kumi 独有 |

### 不适合我们的，以及原因

- **OWL / SKOS / SHACL / RDF 这套标准**：营销人员看不懂，我们也不需要和外部本体对齐。导出 Turtle 或 JSON-LD 没有用户需求。
- **从文档抽图谱（NER、三元组）**：Kumi 的数据是平台的结构化数据。抽取出来的结果有噪音，和「本体要让人看得懂、口径必须人定」相冲突。
- **概率去重或实体消解**：P0 已经定了只用确定性规则（调研 §1.6），营销场景误合并的代价很大。
- **通用推理引擎（Datalog、Rete、溯因）**：我们的约束表达式和分群已经覆盖了营销需要的判定；多一套规则语言，交互就会变复杂。P1 也明确不做规则链。
- **双时态与历史回放**：成本高，营销问题基本只需要「现在」和「某个时间段的指标」。
- **它的 Explorer 交互**：页签多、术语多，正是我们第一约束要避免的。

## 4. 可落地建议（按价值 ÷ 成本排序）

| # | 借鉴什么 | 放进 Kumi 哪里 | 对用户的好处 | 交互 | 工作量 | 与 P1 的关系 |
|---|---|---|---|---|---|---|
| 1 | **属性取值以哪个来源为准，并标出出处**：参照它按「实体.属性」设置冲突策略、属性级来源追踪（§2.3）。合并后的客户或订单，同一个属性在两个来源里的值不同时（例如电话在 Shopify 和 HubSpot 不一样），按规则选一个：映射包给默认（订单金额以 Shopify 为准、生命周期阶段以 HubSpot 为准、其他取最近更新），可以改。实例抽屉里属性旁边显示「来自 Shopify · 10-10」，两个来源不一致时多一个小标记 | `identityRules` 旁加 `survivorship`（映射包默认）；同步写入；实例抽屉 | 合并后的对象不会出现「这个值哪来的」的困惑；Agent 回答能说清出处 | 默认不需要操作；抽屉里多一行小字 | 0.5–1 人周 | **重叠 P1b**（ID 映射 + 跨源），建议一起做 |
| 2 | **动作的决策记录、效果回看与先例**：参照 `record_decision` 和 `find_precedents`（§2.4），但接上本体。本体动作（暂停活动、调预算）执行时已经写了 `ontology.action` 审计，再补两件事：① 记下 Agent 给的理由和执行前的关键指标；② 7 天后自动用同一口径的 `compute_metric` 回填执行后的值。Agent 下次准备同类动作时，确认卡上多一行「上次类似：10-02 暂停『2611_秋促』，7 天后 ROAS 1.2 → 1.6」 | 动作执行与 `actions` 记录；定时任务复用 P1 自动规则的检查器；确认卡 | 营销人员看得到动作有没有用；Agent 的建议有依据 | 确认卡多一行；没有先例时不显示 | 1–1.5 人周 | **和 P1 §3（平台写操作）、§4.4（请 Agent 分析）衔接**；建议 P1 动作上线后接着做 |
| 3 | **缺省值不算可信，用佐证计数**：参照 `TierCalculator`（§2.3）。① 自动应用同义词时，看「几个人提到」，不只看次数（例如 `count ≥ 3` 且 `users ≥ 2`），防止一个人反复问就把错误叫法加进本体；② `propose_mapping` 的 LLM 置信度缺失或是缺省值时，一律按低置信处理，进评审，不进「全部按推荐」 | `shared/ontology/gaps.ts` 的门槛；`propose_mapping` 结果处理 | 本体少被单个人的口头习惯带偏 | 不变 | 0.2–0.3 人周 | **重叠 P1 §12.1**（使用缺口门槛），直接改常量即可 |
| 4 | **「收窄」判定写成明确规则**：参照 `ChangeLogAnalyzer`（§2.3）。`classifyChange` 里把这些都判为收窄、一律进评审：选项、关系端点或基数的新集合是旧集合的真子集，或者从「有值」改成「空」。新增和放宽保持自动 | `shared/ontology/` 的 `classifyChange` 与单元测试 | 不会有人误把收窄当放宽自动发布 | 不变 | 0.2 人周 | 补强 P0 §1.9 / §3.7；先核对现有实现是否已经覆盖 |
| 5 | **从零搭建时用频次和非空率定结构**：参照 `bootstrap_schema` 的 `min_occurrences` 和 ≥50% 公共属性（§2.1）。从上传的表格或样本长类型时：<br>• 行数太少（例如 < 3）的候选类型不单独建，只建议「合并到某个类型或忽略」；<br>• 非空率 ≥95% 的列建议必填；<br>• 非空率 < 50% 的列建为可选，而且不进系统提示词摘要；<br>• 理由写进变更清单的依据 | `ontology-builder` SKILL 规则 + 画像结果（`profiles`） | 生成的本体更干净，摘要更短 | 不变 | 0.3 人周 | 补强 P0 §3.1.1（从零搭建）；先确认现状 |

### 只记下、暂不做

- **本体对外 MCP 端点**：让客户自己的 Claude Code / Cursor 用同一套口径。这是 Semantica 的主要分发方式，等有企业客户提出再做（P2）。
- **约束分档严格度**（类似 SHACL basic / standard / strict）：我们已经有 error / warn，够用。

## 5. 信息可信度与来源

| 内容 | 级别 | 来源 |
|---|---|---|
| 产品定位、模块、部署方式、「Trusted by」 | 官方一手（营销文案） | https://getsemantica.ai 首页（Wayback 2026-09-24 存档）、https://docs.getsemantica.ai/ |
| 创始人、开源理由 | 官方一手 | https://getsemantica.ai/about （Wayback 2026-08-13） |
| 「没有托管云」 | 官方一手，与首页矛盾 | https://getsemantica.ai/security （Wayback 2026-08-13） |
| 案例 Ausgrid、Nereus 的数字（3 秒、约 20%、$1.62B） | 官方一手、自报，**未经第三方核实**；Ausgrid 用的是公开监管文件，Nereus 是合作研究项目 | https://getsemantica.ai/case-studies/ausgrid 、https://getsemantica.ai/case-studies/nereus |
| 定价 | **未知**：页面被 Cloudflare 拦截，也没有存档 | — |
| 融资：未获正式资助 | 二手平台上的自报 | https://manifund.org/projects/semantica-open-infrastructure-for-explainable-and-auditable-ai-systems |
| star、fork、贡献者、发布节奏 | 一手（GitHub API，2026-10-11 查询） | https://github.com/semantica-agi/semantica |
| 机制细节、空壳与 bug | **一手（源码核实）**，文中都附了文件和行号；HermiT 空壳、`OntologyManager` 不存在、`approve` 不校验、能力问题用子串匹配这几条已亲自复核 | 本地克隆 `/tmp/semantica-src/repo` @ `6d7364d` |
| 「开源 Palantir」「GitHub Trending 第一」 | 二手媒体 | https://www.besthub.dev/articles/open-source-palantir-tops-github-trending-ontology-becomes-the-next-agent-layer-80399353f094 |
| `semantica.ai` 是另一家 | 一手（站点 JS 包 + Wayback 历史） | https://semantica.ai 、Wayback 2017 / 2022 / 2026 存档 |
| 「对 Kumi 价值低到中」与各条建议 | **本报告的判断** | — |

## 6. 许可证：能不能直接复用代码

- MIT，Copyright (c) 2026 Semantica（仓库 `LICENSE`）。允许复制、修改、商用，条件是保留版权和许可声明。
- 实际上**不建议复用代码**：
  - 语言不同（Python 对 TypeScript）；
  - 本体部分的实现质量参差（空壳、bug、两套版本管理）；
  - 我们要借的是规则（收窄判定、佐证计数、属性来源优先级、频次门槛），照着思路自己写就行，几十行的量。
- 如果真的逐段移植某个文件，比如 `change_log.py` 的分级逻辑，在文件头注明出处并附上 MIT 声明即可。
