# 本体（Ontology）设计

日期：2026-10-10 · 分支 `spec/ontology` · 状态：**待用户确认**（只写设计，不改产品代码）

来源：
- 调研 [docs/research/2026-10-10-ontology.md](../../research/2026-10-10-ontology.md)，以文末「决定（2026-10-10，用户）」为准；
- 用户改正：本体不是「业务背景知识」，而是业务（物理）世界的抽象层——既有**定义**（对象类型、属性、关系、约束、指标口径、动作），也有**实例数据与关系**（具体客户、活动、订单及其连接）。约束在写入与动作执行时生效；Agent 查询、遍历、计算、执行的对象就是本体实例。调研 §0 / §3 里「本体只存定义、不存业务数据」的建议作废；
- 业务数据与个人信息由工作空间所有者明确同意后才落盘；同意前只实时查询、不落盘；同意时写明存哪些、存多久、怎么删；
- 先服务没有数仓的中小营销团队；对外叫「本体（Ontology）」；本体可以直接绑定到 Agent；Agent 只能自动应用「只新增、不改口径」的变更，其余要人审；
- 用户追问「一个工作空间里有很多业务场景（广告优化、会员运营、内容、大促……），每个场景应该是一个本体」后定的结构：**共享核心 + 多个场景本体**（§1.1）。

> 第 3 节「构建」只有大纲与关键接口，标「待专项调研补全」：构建方法另有专项调研（`docs/research/2026-10-10-ontology-construction.md`），结论出来后补进来。其余各节是完整设计。

---

## 0. 一句话与边界

**本体 = 一份受治理的业务世界模型（定义）+ 按这份定义存放或实时取到的实例（对象与关系）+ 一组在实例上执行的动作。** 一个工作空间里是**一个共享核心**（跨场景的客户、订单、商品、渠道、广告账户与活动……，实例只存一份）加**多个场景本体**（广告优化、会员运营、大促……，引用核心、加自己的对象与口径）。 Agent 绑定本体后，用本体的词说话（「双 11」「ROAS（我方口径 v3）」），用本体的工具取数、走关系、算指标、做动作；所有写入与动作都过约束检查与确认。

谁是什么（取代调研 §4.4 的表）：

| 东西 | 角色 |
|---|---|
| 外部系统（广告平台、店铺、分析、CRM） | 数据的**来源**。同步类实例以来源为准，来源改了本体跟着改 |
| 本体的定义 | 含义、口径、约束、动作的**唯一事实源**：共享核心对跨场景实体负责，场景本体对自己加的东西负责 |
| 本体的实例 | Agent 和人操作的业务对象。三种来历：同步自来源（需所有者同意后才落盘）、实时取自来源（不落盘）、在 Kumi 里人工维护（如「营销活动」与它包含哪些广告活动——Kumi 是它的唯一事实源） |
| 系统集成 / MCP | 取数与执行动作的**通道**；本体绑定到集成的读写动作，不另开执行路径 |
| 应用数据表 | 应用私有的存储，**不是**本体的存储（容量、无 join、属于应用，见调研 §3.1） |
| 记忆 | 个人或团队的偏好与经验，不存口径和定义 |

---

## 1. 模型

### 1.1 共享核心与场景本体

#### 1.1.1 结构

一个配置类资产 `ontology`（`AssetKind` 加 `ontology`，明细表 `asset_ontologies`），用 `layer` 分两层：

| | 共享核心（`layer: core`） | 场景本体（`layer: scenario`） |
|---|---|---|
| 数量 | 每个工作空间**正好一个**，第一次打开本体时自动建（空的） | 任意多个（广告优化、会员运营、内容、大促……） |
| 放什么 | 跨场景的实体：客户（person）、联系点、订单、商品、渠道、广告账户、广告活动 / 广告组 / 广告、每日花费……；**所有来自集成的对象类型都在核心**（§9 Q1b）；ID 映射规则；核心关系；核心指标与约束 | 场景自己的东西：人工维护的对象类型（营销活动、大促预算、会员分层规则……）、对核心对象的**扩展**（场景专用属性与关系）、场景指标、场景约束、场景动作 |
| 同步与存储同意 | **只在这里管**：来源绑定、同步计划、同步账号、存储同意都只有一份 | 没有来源绑定；场景里含个人信息的人工维护类型同样受工作空间的存储同意约束 |
| 实例 | 核心类型的实例只存一份，所有场景共用 | 场景类型的实例；对核心对象的扩展值另存（§1.7.1 `onto_extensions`） |
| 负责人与权限 | 工作空间所有者 + 被授予「管理」的核心维护者 | 场景的负责人（建它的人，可转移）+ 资产授权 |
| 草稿 / 发布 / 版本 | 自己一套 | 每个场景各一套 |

- 场景**引用**核心类型（`uses: ["person", "order", "campaign"]`），引用了才看得到、才能在自己的关系、指标、动作里用。
- 命名：核心类型用短名（`campaign`）；场景类型自动带场景标识前缀（`big_promo.initiative`），工作空间内全局唯一，实例存储里不会撞名。指标同理：`roas`（核心）/ `big_promo.roas`（场景）。
- 每个本体的定义有 `draft`（编辑中）与 `published`（生效中，带版本号 `v`，从 1 递增）。发布 = 把草稿冻结成新版本，快照进 `onto_versions`（不可改），资产版本历史照常记。回滚 = 把某个旧版本复制成草稿再发布（版本号继续递增，不倒退）。
- 场景总是用核心的**最新已发布版本**；核心发布前检查会不会弄坏某个场景（§1.9）。
- 设置：核心上 `autoApply`（§3.5）、`piiAccess`（§6.2）、同步默认值；场景上 `autoApply`。
- 定义里**没有密钥、没有实例数据**（实例在实例存储里，§1.7）。

#### 1.1.2 冲突规则

1. **场景可以扩展核心对象，不能改核心定义。** 扩展 = 给核心类型加场景专用属性（`extends.customer.properties`）、加以核心类型为一端的场景关系、加只作用于扩展属性与场景关系的约束。改核心类型的属性、主键、来源、核心指标、核心约束、ID 映射 → 只能提「核心变更」，走核心的评审，由核心维护者发布。
2. **同名指标：要么复用，要么显式声明场景口径。** 场景里写 `{ "reuse": "roas" }` 就是用核心的；要自己的口径必须写 `{ "name": "roas", "overrides": "roas", "reason": "大促按 14 天归因窗口" }`，标题自动带场景名（「ROAS · 大促口径」）。既不复用也不声明的同名指标发布时拒绝。卡片出处写明用的是哪一个（§4.5）。
3. **场景约束不能拦核心写入。** 场景约束只作用于场景类型、扩展属性、场景关系；场景动作的前置条件可以读核心属性。
4. **新建场景先复用核心。** 构建助手起草场景时先查核心里已有的类型，能引用就引用；缺的跨场景实体（例如新接了一个 CRM 的客户）作为核心变更提出（§3.1）。
5. **扩展属性想给别的场景用** → 提核心变更把它「提升」进核心（扩展值迁到核心实例上，原扩展停用）。

#### 1.1.3 为什么不让每个场景各自一个完全独立的本体

- **口径分叉**：每个场景各自定义「客户」「订单」「ROAS」，同一个数在两个 Agent 嘴里不一样——这正是本体要解决的问题。
- **数据同步两遍**：广告优化和大促都要广告活动与花费，独立本体就各拉一遍、各存一份、各自 ID 映射，调用限额、存储、存储同意都翻倍，两份还会不同步。
- **跨场景问题答不了**：「大促新客里有多少进了会员高价值层」横跨大促与会员运营；独立本体之间没有共同的实例和关系可以走。
- **业界做法**：
  - Palantir 建议一个组织一个本体，用项目上的角色划分团队，而不是另建本体：「Working with other teams is not a reason to create a second ontology. To control which teams can reach which resources, grant roles to groups on the projects.」【官方，[Ontologies overview](https://www.palantir.com/docs/foundry/ontologies/ontologies-overview/)，访问于 2026-10-10】；只有两个以上组织必须操作同一批对象时才用共享本体（同页）。
  - Microsoft Fabric 用「域」按业务部门组织数据、把部分治理下放给域，平台层仍是一个（OneLake）【官方，[Fabric domains](https://learn.microsoft.com/fabric/governance/domains)】。
  - dbt Mesh：各领域团队拥有自己的项目，通过跨项目 `ref` 引用别的团队的共享模型，并用模型契约、访问修饰符、版本保证上游不被随手改坏【官方，[dbt 博客 Hybrid Mesh](https://docs.getdbt.com/blog/hybrid-mesh)】。
  - 【判断】三家的共同点：**共享的实体与口径只有一份、按领域分权**——就是「共享核心 + 场景本体」；Kumi 的场景相当于 Palantir 的项目 / Fabric 的域 / dbt 的领域项目。

### 1.2 对象类型与属性

```jsonc
{
  "name": "campaign",                       // ^[a-z][a-z0-9_]{0,39}$；场景类型自动加「场景标识.」前缀；工作空间内唯一，发布后不能改（改名用 renamedFrom）
  "title": "广告活动",
  "synonyms": ["投放计划", "广告计划", "campaign"],
  "description": "一个广告平台上的一条投放活动",
  "kind": "entity",                         // entity：有状态、会变（客户、活动）；event：不可变的事实（每日花费、会话、发送记录）
  "origin": "source",                       // source：来自集成（只能在核心）；native：在 Kumi 里人工维护（核心或场景）
  "primaryKey": ["platform", "external_id"],// 1–3 个属性，组合后规范成字符串 = 实例的 key
  "titleProperty": "name",                  // 列表、卡片、resolve_entity 显示用
  "timeProperty": null,                     // event 必填：事件发生时间（指标的时间维度默认用它）
  "properties": [
    { "name": "platform", "title": "平台", "type": "single_select", "options": ["meta", "google_ads"], "required": true },
    { "name": "external_id", "title": "平台 ID", "type": "text", "required": true },
    { "name": "name", "title": "名称", "type": "text", "required": true, "index": true },
    { "name": "status", "title": "状态", "type": "single_select", "options": ["active", "paused", "archived"], "index": true },
    { "name": "daily_budget", "title": "日预算", "type": "currency", "currency": "CNY" },
    { "name": "utm_campaign", "title": "UTM campaign", "type": "text", "index": true }
  ],
  "uniques": [["platform", "name"]],        // 组合唯一（可选）
  "sources": [ /* §1.2.2 */ ],
  "storage": "live"                         // live | stored，§1.8；stored 需要存储同意覆盖这个类型
}
```

#### 1.2.1 属性类型与标记

- 类型沿用应用数据表的列类型（[app-tables §2.1](2026-10-09-app-tables-design.md)：text、long_text、number、currency、percentage、date、datetime、boolean、single_select、multi_select、link、email、user、json），规范化与校验规则相同；加两种：
  - `phone`：E.164 规范化；
  - `identifier`：外部 ID，按字符串存、区分大小写、不做数字转换（订单号「00123」不能变成 123）。
- 标记：`required`、`unique`、`index`（进索引槽位，§1.7.2）、`maxLength`、`options`、`currency`、`min` / `max`、`pattern`（正则，RE2 子集，≤ 200 字符）、`renamedFrom`。
- **个人信息分级 `pii`**（决定存法与可见性，§6.2）：
  - `none`（默认）；
  - `contact`：可以直接联系到人的值（邮箱、手机、地址、OpenID）。**落盘时只存加盐哈希**（`sha256(工作空间盐 + 规范化值)`），原值不落盘；需要原值的动作在执行时由服务端从来源实时取（§4.4）。
  - `personal`：能识别到人但不能直接联系的（姓名、生日、会员号）。同意里选「加密存原值」或「不存」，默认不存。
  - `sensitive`：健康、宗教等敏感类。**不允许**定义成属性（发布检查拒绝），本体不碰。
- 系统字段（只读，每个实例都有）：`_oid`（实例 id）、`_key`、`_type`、`_origin`（sync / live / native / action）、`_createdAt`、`_updatedAt`、`_sourceUpdatedAt`、`_syncedAt`、`_version`、`_deletedAt`。

#### 1.2.2 来源绑定

来源绑定只能写在核心的类型上（§1.1.1）。一个对象类型可以有多个来源（Meta 与 Google Ads 的活动都是 `campaign`）；每个来源是一个已发布集成的**读动作**：

```jsonc
{
  "id": "meta_campaigns",
  "integration": "meta-ads",                // 集成标识（slug）
  "action": "list_campaigns",
  "input": { "account_id": "{{setting.meta_account_id}}", "fields": "id,name,status,daily_budget" },
  "items": "/data",                         // JSON Pointer：响应里的记录数组
  "map": {                                  // 属性 ← 记录里的值（JSON Pointer 或常量或小表达式）
    "platform": { "const": "meta" },
    "external_id": "/id",
    "name": "/name",
    "status": { "path": "/status", "lower": true },
    "daily_budget": { "path": "/daily_budget", "scale": 0.01 }
  },
  "page": { "style": "cursor", "param": "after", "next": "/paging/cursors/after" },   // cursor | page | offset | link_header | none
  "filters": { "name": { "contains": "filtering" } },  // 可以下推到来源的筛选（实时查询用）；没写的在 Kumi 里过滤
  "incremental": { "param": "updated_since", "from": "_sourceUpdatedAt", "lookbackDays": 0 },  // 增量同步，§2.2
  "deletes": "full_scan"                    // 来源删了怎么知道：full_scan（定期全量比对）| flag（记录里有删除标记，写 path）| none
}
```

- `map` 里的表达式只有取值、常量、`lower` / `trim` / `scale` / `split` / `parseDate` / `regex`（取第一个分组），不执行任意代码。
- 来源也可以是 MCP 工具（声明了 `readOnlyHint` 的），写法相同，`integration` 换成 `mcp` + `tool`（P1）。
- `origin: "native"` 的类型没有来源，实例只能经内部动作、资产库或应用写入。

### 1.3 关系（link types）

```jsonc
{
  "name": "initiative_campaigns",
  "from": "marketing_initiative", "to": "campaign",
  "title": "包含", "inverseTitle": "属于",          // 两个方向都能走，各有名字
  "cardinality": "one_to_many",                     // one_to_one | one_to_many | many_to_one | many_to_many（从 from 看）
  "basis": "manual",                                // 关系怎么得来：
                                                    //   foreign_key：{ "fromProperty": "campaign_id", "toProperty": "external_id" }
                                                    //   id_rule：按一条 ID 映射规则（§2.3）
                                                    //   manual：人或内部动作建（Kumi 是事实源）
  "required": false                                 // from 一侧是否必须有至少一条（约束，§1.4）
}
```

- 关系实例统一存进 `onto_links`（§1.7），不分外键还是人工——遍历只有一种写法。外键类关系在同步写入时自动建 / 改 / 删；`id_rule` 在规则运行时建；`manual` 只经动作与界面。
- 每条关系实例记 `basis` 与 `evidence`（例如 `{ "rule": "utm_campaign", "value": "2026-1111-meta" }`），界面和 Agent 都能回答「为什么这两个连在一起」。
- `cardinality` 在写入时检查：`many_to_one` 的 from 一侧已经有一条时，新的一条是违反（同步类：替换旧的并记变更；人工类：拒绝，提示先解除）。

### 1.4 约束

约束分两类，对用户也这样分开显示：

| | 约束（constraints） | 说明（guidance） |
|---|---|---|
| 是什么 | 机器能检查的规则 | 写给 Agent 和人看的自然语言规则 |
| 例子 | 结束日期不早于开始日期；预算调整超过 20% 必须确认；活动状态只能 active → paused → archived | 「日本市场的金额单位是 JPY，不要换算」 |
| 何时生效 | 写入时、动作执行前、同步时（记违反） | 进系统提示词（§4.2），不强制 |

**约束的四种写法**（都在定义里，草稿发布前编译校验，编不过不能发布）：

1. **字段级**：写在属性上——`required`、`unique`、`options`、`min` / `max`、`pattern`、`maxLength`、类型。
2. **对象级表达式**：`{ "name": "dates_ordered", "on": "marketing_initiative", "check": "end_date == null || end_date >= start_date", "severity": "error", "message": "结束日期不能早于开始日期" }`。
3. **跨对象**：表达式里可以沿**一跳**关系聚合或判断存在：
   - `count(link.initiative_campaigns) <= 50`
   - `sum(link.budgets, amount) <= budget_cap`
   - `exists(link.person)`（订单必须能对上一个客户——同步类只记违反）
   - 关系上的 `required` 与 `cardinality` 也属于这一类。
4. **状态流转**：写在 `single_select` 属性上
   ```jsonc
   "transitions": {
     "property": "status",
     "allowed": { "draft": ["active"], "active": ["paused", "ended"], "paused": ["active", "ended"] },
     "guards": [{ "to": "active", "check": "start_date != null && count(link.initiative_campaigns) > 0", "message": "先关联至少一个广告活动" }]
   }
   ```

**表达式语言**（约束表达式，CEL 的小子集，服务端自写解析器、无 eval）：字面量、属性名、`this` / `old`（更新前的值，用于「调整超过 20%」：`abs(daily_budget - old.daily_budget) / old.daily_budget > 0.2`）、`== != < <= > >=`、`&& || !`、`+ - * /`、`in [...]`、函数 `len lower contains startsWith now() today() daysBetween(a,b) coalesce(a,b) abs`、一跳聚合 `count / sum / min / max / exists(link.<关系名>[, 属性][, 条件])`。不能写循环、不能调外部、不能跨两跳。同一份 AST 既在 JS 里对单个实例求值（写入、动作），也能编成三种数据库的 SQL 做全量检查（发布前对已存数据跑一遍，§1.9）。

**严重程度**：`error`（拒绝写入 / 阻止动作）或 `warn`（允许，记一条违反）。

**在哪里生效**：

| 写入来源 | error | warn |
|---|---|---|
| 人工维护（资产库、内部动作、应用） | 拒绝，错误写明哪条约束、哪个值 | 写入，记违反，界面提示 |
| 同步 | **不拒绝**——来源是现实，拒绝只会让本体和现实脱节。写入并记违反（`onto_violations`），同步记录里计数；类型转换失败的记录才进隔离区（§2.2） | 同上 |
| 动作执行前 | 阻止，预览卡上写原因；Agent 拿到原因 | 预览卡上标出，人确认时看得到 |

另有一种**动作约束**：`approval.when`（§1.6），满足条件时这次动作必须经人确认，自动运行与免确认名单都不能跳过。

### 1.5 指标（metrics）

语义层写法，参照 dbt MetricFlow / Snowflake 语义视图 / Databricks 指标视图的公约数：

```jsonc
{
  "measures": [
    { "name": "spend", "on": "ad_spend_daily", "agg": "sum", "property": "amount", "title": "花费" },
    { "name": "revenue", "on": "order", "agg": "sum", "property": "paid_total", "filter": "status != 'refunded' && test == false", "title": "实付收入" },
    { "name": "orders", "on": "order", "agg": "count", "title": "订单数" },
    { "name": "new_customers", "on": "person", "agg": "count_distinct", "property": "_oid", "filter": "first_order_date != null", "time": "first_order_date" }
  ],
  "metrics": [
    {
      "name": "roas",
      "title": "ROAS",
      "synonyms": ["广告支出回报", "投产比"],
      "description": "Shopify 实付收入 ÷ 广告花费；收入按 UTM 末次点击、7 天窗口归到活动",
      "type": "ratio",                                   // simple | ratio | derived
      "numerator": "revenue", "denominator": "spend",
      "dimensions": ["campaign.platform", "campaign", "marketing_initiative", "date"],   // 允许的分组；可以经 many_to_one / 关系走最多两跳
      "grains": ["day", "week", "month"],                // 允许的时间粒度
      "timezone": "Asia/Shanghai",
      "currency": "CNY",
      "attribution": { "path": "order.attributed_campaign", "model": "last_click", "windowDays": 7 },  // 跨源时怎么把分子和分母连到同一维度
      "perspective": "ours",                             // ours：我方口径；platform：平台自报口径
      "counterpart": "platform_roas",                    // 对照指标（可选），结果里一并返回
      "format": "ratio"                                  // number | currency | percent | ratio
    }
  ]
}
```

- `simple` = 一个度量；`ratio` = 两个度量相除（分母为 0 时结果为空，不是 0）；`derived` = 指标之间的四则运算（表达式语言同 §1.4，只能引用指标名）。
- `filter` 用约束表达式语言；时间维度默认是对象的 `timeProperty`，可在度量上覆盖。
- **版本**：每个指标有自己的 `version`（从 1 起）。发布时，口径相关字段（度量、公式、过滤、归因、时区、币种、维度路径）有变化的指标 `version + 1`；只改标题、说明、同义词不加。指标的引用写法 `roas@3`（核心）/ `big_promo.roas@1`（场景），结果里同时带所属本体、本体版本 `v` 与 `definitionHash`。
- **场景里的同名指标**：复用（`reuse`）或显式声明场景口径（`overrides` + `reason`），见 §1.1.2 第 2 条。
- **可计算性**：服务端在发布时检查每个指标能在哪种模式下算（§1.8）：全部度量在同一个来源的实时类型上 → 可以实时算；跨来源 → 需要相关类型已落盘（stored）；否则标「暂不可算」并写原因（发布不拦，Agent 看得到原因）。

### 1.6 动作（action types）

```jsonc
{
  "name": "adjust_campaign_budget",
  "title": "调整日预算",
  "on": "campaign",                          // 作用的对象类型（可选：创建类动作没有）
  "kind": "integration",                     // integration | internal
  "parameters": { "type": "object", "properties": { "daily_budget": { "type": "number", "minimum": 1 } }, "required": ["daily_budget"] },
  "integration": {                           // kind = integration：一个已发布集成的写动作
    "slug": "meta-ads", "action": "update_campaign",
    "input": { "campaign_id": "{{object.external_id}}", "daily_budget": "{{params.daily_budget * 100}}" },
    "when": "object.platform == 'meta'"      // 一个对象类型多个平台时，按条件选写动作（多条按顺序取第一条满足的）
  },
  "effects": [{ "set": { "daily_budget": "{{params.daily_budget}}" } }],   // 成功后对本体实例的写回（标「待同步校正」，下次同步以来源为准）
  "preconditions": ["status == 'active'"],
  "approval": { "when": "abs(params.daily_budget - object.daily_budget) / object.daily_budget > 0.2", "note": "预算调整超过 20%" },
  "preview": "inherit"                       // integration：沿用集成动作的预览声明；internal：自动生成前后对比
}
```

- **内部动作**（`kind: internal`）：只能改 `origin: native` 的类型——`create` / `update` / `delete`（软删）实例、`link` / `unlink` 人工关系。例：「新建营销活动」「把这 14 个广告活动归到双 11」。
- **执行顺序**（每一步失败都把原因交给 Agent 与界面）：
  1. 读对象最新值（stored 类型读实例；live 类型实时取一次）；
  2. 参数按 schema 校验；求 `preconditions` 与相关约束（状态流转、对象级、跨对象），把 `effects` 应用到一份副本上检查 error 约束；
  3. 生成预览：集成动作沿用 `ToolContext.previews` 与 lookups；内部动作生成 `diff` 预览（改了哪些属性、前后值、加 / 去哪些关系）；违反 warn 的约束标在预览上；
  4. 确认：动作一律需要确认（Agent 侧走现有审批钩子与「修改后执行」，改过的参数回到第 2 步重查）；`approval.when` 为真时这次**强制确认**——会话是自动运行、Agent 开了自动运行、工具在免确认名单里都不跳过，确认卡上写 `note`；
  5. 执行：集成动作经 `callIntegration`，**以运行者的凭据**；内部动作在一个事务里写实例、关系、版本记录；
  6. 写回 `effects`（集成动作成功后），记审计 `ontology.action`，实例版本 +1，`_origin = action`。
- 「由运行者以外的人审批」（例如负责人）P0 / P1 不做，见 §9 Q8。

### 1.7 实例存储（三种数据库）

#### 1.7.1 表

全部是一份迁移、运行时不做 DDL（与应用数据表 D1 同一原则）。所有表的第一列索引都是 `workspaceId`，查询一律带它。

| 表 | 主要列 | 索引 |
|---|---|---|
| `onto_objects` | `id`（`_oid`，由 `(workspaceId, type, key)` 确定性生成：`o` + sha256 前 20 位 base32；live 实例用同一算法，所以人工关系可以指向 live 对象，类型从 live 改成 stored 后 id 不变；ID 映射合并时保留先建的那个 id）、`workspaceId`、`ontologyId`（定义这个类型的本体：核心或场景）、`type`（VARCHAR 80，含场景前缀）、`key`（主键规范串，VARCHAR 255；超长时存 sha256）、`value`（非 PII 属性的 JSON）、`sealed`（加密的 `personal` 原值，可空）、`valueHash`、`origin`、`sources`（JSON：`[{ source, externalId, fetchedAt }]`）、`version`、`createdAt` / `updatedAt` / `sourceUpdatedAt` / `syncedAt`、`createdBy` / `updatedBy`、`deletedAt`、`deletedReason`、`expiresAt`、槽位 `t1..t6`（VARCHAR 255，二进制排序）、`n1..n4`（DOUBLE）、`d1, d2`（BIGINT 毫秒）、`u1, u2`（唯一） | 唯一 `(workspaceId, type, key)`；`(workspaceId, type, t1)`…`(workspaceId, type, d2)`；`(workspaceId, type, updatedAt)`；唯一 `(workspaceId, type, u1)` / `u2`；`(workspaceId, expiresAt)` |
| `onto_links` | `id`、`workspaceId`、`ontologyId`（定义这条关系的本体）、`link`（关系名，场景关系带前缀）、`fromId`、`toId`、`basis`、`evidence`（JSON）、`createdAt`、`createdBy`、`deletedAt` | 唯一 `(workspaceId, link, fromId, toId)`；`(workspaceId, link, toId)` |
| `onto_extensions` | 场景对核心对象的扩展值：`workspaceId`、`ontologyId`（场景）、`objectId`（核心实例）、`value`（扩展属性 JSON）、`version`、`updatedAt`、`updatedBy`、槽位 `t1..t3`、`n1..n2` | 唯一 `(workspaceId, ontologyId, objectId)`；`(workspaceId, ontologyId, t1)` … |
| `onto_identities` | `workspaceId`、`type`、`namespace`（如 `meta:campaign`、`email_sha256`、`utm_campaign`、`shopify:order`）、`value`（规范化或哈希后）、`objectId`、`rule`、`createdAt` | 唯一 `(workspaceId, type, namespace, value)`；`(workspaceId, objectId)` |
| `onto_object_versions` | `objectId`、`workspaceId`、`version`、`diff`（JSON，PII 只记「已改」）、`origin`、`by`、`at` | `(workspaceId, objectId, version)` |
| `onto_violations` | `workspaceId`、`constraint`、`objectId`、`detail`、`firstSeenAt`、`resolvedAt` | `(workspaceId, constraint, resolvedAt)` |
| `onto_sync_states` / `onto_sync_runs` | 每个来源一行的游标、计划、状态；每次同步一行的计数与错误 | 见 §2.2 |
| `onto_quarantine` | 转换失败的来源记录（脱敏后的原始片段、原因），7 天后清 | `(workspaceId, source, createdAt)` |
| `onto_consents` | 存储同意的每个版本（§2.1） | `(workspaceId, version)` |
| `onto_suppressions` | 个人删除后不再同步的标识哈希 | 唯一 `(workspaceId, namespace, value)` |
| `asset_ontologies` / `onto_versions` | 定义（`layer`、`slug`、草稿 / 已发布、设置、`uses`）/ 每个本体已发布版本的不可变快照（`ontologyId, v`） | 唯一 `(workspaceId, slug)`；`layer = core` 每个工作空间一行（应用层保证 + 唯一索引 `(workspaceId, coreMarker)`，核心行 `coreMarker = 1`、场景为 NULL） |

#### 1.7.2 槽位与查询

- 扩展值单独一张表的原因：核心实例归核心管，场景不能改核心行；删场景时扩展值整批删掉，不碰核心数据；每个场景的扩展互不可见（P1 的权限，§6.1）。查询核心类型时按 Agent / 页面所在的场景把 `onto_extensions` 左连进来，扩展属性和核心属性一起出现在结果里（属性名带场景前缀以免同名）。

- 与应用数据表同一套机制（[app-tables §3](2026-10-09-app-tables-design.md)）：每个对象类型发布时给 `index` / `unique` / 主键之外的常用列分配槽位；文本槽二进制排序（pg `COLLATE "C"`、mysql `utf8mb4_bin`）、数值槽 DOUBLE、时间槽用 BIGINT 毫秒（指标按天 / 周 / 月分桶在三种数据库上用同一套整数运算 + 时区偏移表，避免各库日期函数不一致）。
- 每个类型最多 6 个文本、4 个数值、2 个时间、2 个唯一槽位；event 类型的 `timeProperty` 固定占 `d1`。没有槽位的属性用三种数据库各自的 JSON 函数过滤（同应用数据表 §3.2）。
- `contact` 类属性只以哈希形式存在 `onto_identities`（及需要时的一个文本槽），`value` 里没有它。
- 查询编译器复用 `server/engine/tables/query.ts` 的 where / sort / 游标 / 聚合写法，扩展两点：沿关系 join（`onto_links` 自连，最多 3 跳）与按时间槽分桶。

#### 1.7.3 写入、版本与删除

- **写入**按批（≤ 500 个）在事务里 upsert：TypeORM `upsert`（pg / sqlite `ON CONFLICT`，mysql `ON DUPLICATE KEY UPDATE`），`valueHash` 没变的跳过——不加版本、不改 `updatedAt`，同步不制造假变更。
- **版本**：每次实际变更 `version + 1`。`onto_object_versions` 记 native 类型与动作写入的全部变更（这些是 Kumi 是事实源的数据，要能追溯）；同步类只记最近 5 次（来源才是历史的主人，全记会撑爆存储）。
- **乐观并发**：内部动作、资产库编辑带 `expectedVersion`，不一致 409 `conflict`。
- **软删除**：来源删了（`deletes` 检出）、人删、对象类型下线 → 写 `deletedAt` 与原因，查询默认看不到；关系一并软删。**彻底删除**由保留期任务（`server/engine/retention.ts` 同一个循环）执行：软删 30 天后、`expiresAt` 到期、撤回同意、个人删除请求（后两种不等 30 天，§6.4）。
- **出处与更新时间**：每个实例带 `sources`（哪个来源、外部 ID、取到的时间）、`_sourceUpdatedAt`（来源里的更新时间）、`_syncedAt`；界面和工具结果都给「数据截至」。

#### 1.7.4 容量（超出单张数据表的上限）

- 不按「表」限行数：一个工作空间所有类型共享 `onto_objects`，靠 `(workspaceId, type, …)` 复合索引隔开。配额按工作空间：`ONTOLOGY_MAX_OBJECTS`（默认 2,000,000）、`ONTOLOGY_MAX_LINKS`（默认 4,000,000）、单个实例 `value` ≤ 16 KB；到 90% 通知所有者，到上限同步暂停（不丢已有数据）。默认值上线定价时再按套餐定（记进 LAUNCH-CHECKLIST）。
- 量级估算（中小团队）：3 个广告平台 × 300 个广告 × 400 天的每日花费 ≈ 36 万；订单 10 万 / 年；客户 5 万。默认配额够两年。
- 大的 event 类型（每日花费、会话汇总）用 `d1` 索引范围扫描；聚合在 5 万到 50 万行量级上是百毫秒到秒级。超过的情况（P2）：按天预聚合表 `onto_rollups`，或 pg 按 `workspaceId` 哈希分区——到时候按实测数据再定，不在 P0 / P1 做。
- sqlite（单实例默认）同样能跑，适合试用与小客户；正式多租户用 pg / mysql（与现有部署建议一致）。

### 1.8 两种模式：实时（live）与落盘（stored）

每个对象类型的 `storage` 决定实例从哪里来：

| | live | stored |
|---|---|---|
| 实例在哪 | 每次查询时调来源的读动作，用完即丢 | `onto_objects` / `onto_links` |
| 前提 | 无 | 存储同意覆盖这个类型（§2.1）；`origin: native` 且没有 `personal` / `contact` 属性的类型不需要确认（§9 Q2） |
| 凭据 | 运行者自己的 | 同步账号（§2.2） |
| 查询 | 筛选能下推的下推（`filters`），其余在内存里过滤；每次最多翻 5 页、1,000 条、20 秒，超出返回 `truncated` | SQL，带索引 |
| 关系遍历 | `foreign_key` 关系逐条按键取；`manual` 关系（存在 `onto_links`，可以指向 live 对象的 `_oid`）先查关系再按键取；每步 ≤ 50 个、1 跳 | 任意关系，最多 3 跳 |
| 指标 | 只算所有度量来自**同一个来源**的指标，内存聚合；分组维度可以经 `manual` 关系落到 native 类型上（例如按营销活动分组 Meta 花费） | 任意（含跨源与归因） |
| 约束 | 动作执行前对取到的对象检查 | 写入时 + 动作前 + 发布前全量 |
| 结果里 | `mode: "live"`、`fetchedAt`、`truncated` | `mode: "stored"`、`asOf`（最近一次成功同步） |

**同意前就是 live 模式**：没有存储同意时，所有 `origin: source` 的类型都按 live 运行——不建实例、不缓存、不同步。查询结果和今天的集成工具一样进入会话记录（那是会话内容，不是本体存储）；为了不让个人信息借会话记录落盘，live 结果里的 `contact` / `personal` 属性**默认打码**（邮箱 `a***@example.com`、手机只留后 4 位），见 §9 Q3。

### 1.9 定义的变更与发布检查

发布时（人点「发布」，或 §3.5 的自动应用）对已存实例做检查，规则沿用应用数据表 §5：

| 变更 | 处理 |
|---|---|
| 加类型、加可选属性、加关系、加指标、加动作、加同义词 / 说明 | 自动 |
| 改属性类型、加必填、加唯一、收紧 options / 范围 | 能转换且已有数据都合法 → 自动；否则拒绝发布，写明哪个类型、哪个属性、多少实例不合法 |
| 加 / 改 error 约束 | 对已存实例全量跑一遍（SQL）；有违反时**不拒绝**，发布确认框写「N 个实例违反，发布后它们不能再被修改，直到改正」，并列进违反清单 |
| 去掉属性 | 停用（数据保留、不返回，同名加回来恢复） |
| 去掉类型 | 确认框写明实例数，发布后实例软删，30 天后彻底删除 |
| 改主键 | 拒绝（建一个新类型） |
| 存储从 live 改成 stored | 需要存储同意已覆盖它；发布后触发第一次全量同步 |
| 存储从 stored 改成 live | 已存实例按「撤回」流程删除（§6.4） |

核心发布的额外检查：去掉或改坏了某个场景用到的核心类型、属性、关系、指标 → 拒绝，列出受影响的场景与引用处（先让场景改、或一起改）。场景发布的额外检查：引用的核心类型存在；同名指标已复用或显式声明；扩展属性名不与核心属性同名；没有改核心定义的变更混在里面（这类变更要拆成核心变更）。

不能发布的情况：来源集成没发布或还没连接；表达式编不过；指标引用不存在的度量 / 维度；`sensitive` 属性；stored 类型没有同意覆盖；构建助手提出的、标了「必须评审」的条目没有通过（§3.4）。

---

## 2. 数据接入

### 2.1 存储同意

**范围**：存储同意是工作空间级的，在共享核心里管理，一份同意覆盖核心的全部类型和各场景里含个人信息的人工维护类型；新建场景不需要另签，除非它加了含个人信息的类型（属于扩大范围）。

**谁**：只有工作空间所有者能同意、修改、撤回。其他人在核心页看到「还没有同意存储，现在只实时查询」+「请所有者同意」（站内通知，未读期间不重复发）。

**同意的内容**（每一项都由当前定义生成，大白话写；所有者逐项看过才能提交）：

1. **存哪些**：按对象类型列出——类型名、来自哪个系统、大约多少条（来自最近一次取样或来源的总数接口）、存哪些属性；个人信息单独一组：`contact` 类「只存不可还原的哈希，用于把同一个人在不同系统里对上」，`personal` 类每个属性选「加密存原值 / 不存」。
2. **用谁的账号取**：每个来源的同步账号（§2.2）。
3. **谁能看到**：本体的可见范围，与个人信息原值的可见名单（`piiAccess`）。
4. **存多久**：每个类型一个保存期限，默认 entity 类型「来源删除后 30 天」+「最长 25 个月未更新即删」，event 类型「25 个月」（够做同比），`personal` 原值「13 个月」。可选 3 / 6 / 13 / 25 个月或「来源删除后即删」。
5. **怎么删**：撤回同意后 24 小时内删除全部同步数据；保存期限到了每天自动删除；某个人要求删除时，在「数据与隐私」里按邮箱 / 手机删除（§6.4）；删除本体时全部删除。删除只删 Kumi 里的副本，**不影响来源系统**。
6. **存在哪里**：Kumi 的数据库所在区域（按部署写明，例如「东京区域」），不出境到别的区域。

**记录**：`onto_consents`（`version`、`scope`：类型 → 属性与 pii 处理、来源 → 同步账号、保存期限、可见范围、`text`：当时展示给所有者的全文快照、`signedBy`、`signedAt`、`revokedAt`）。审计 `ontology.consent.grant` / `change` / `revoke`。

**变更**：
- **扩大范围**（加类型、加属性、改 pii 处理为存原值、延长期限、换同步账号）→ 新版本同意，所有者重新同意之前，新增部分保持 live；
- **缩小范围** → 立即生效，多出来的数据按删除流程删；
- 构建助手或自动维护**永远不能**扩大同意范围，只能在核心页上挂「需要所有者同意」。

### 2.2 增量同步

#### 2.2.1 平台能力：定时任务

同步、漂移检查、保留期删除，以及以后的「定时运行 Agent」（调研场景 C）都要定时执行，做成通用能力 `server/engine/scheduler.ts`，第一个使用者是本体同步：

- 表 `scheduled_jobs`（`id`、`workspaceId`、`kind`、`target`、`schedule`（`hourly` / `daily@HH:mm` + 时区 / `every:N分钟`，最短 15 分钟）、`nextRunAt`、`claimedBy`、`heartbeatAt`、`attempts`、`pausedAt`、`lastError`）。
- 认领沿用评估队列的做法（`eval_results`）：各实例按条件更新认领 `nextRunAt <= now AND (claimedBy IS NULL OR heartbeatAt 过期)`，心跳过期的重新排队，多实例安全；每个实例并发上限 `SCHEDULER_CONCURRENCY`（默认 2）。
- 系统身份运行（`ctx.system`），但每个任务只能用它登记时指定的凭据（同步账号），不能读别的。

#### 2.2.2 一次同步怎么跑

1. 读 `onto_sync_states` 的游标；按 `incremental` 拼参数（例如 `updated_since = 游标 − lookbackDays`）；广告花费类默认 `lookbackDays: 3`（平台会回补前几天的数）。
2. 按 `page` 翻页调读动作。同步走 `callIntegration` 的同一条通道（凭据、OAuth 刷新、`safeFetch`、脱敏），但响应上限单独放宽到 `ONTOLOGY_SYNC_MAX_RESPONSE`（默认 5 MB），因为结果不进模型上下文。
3. 每页按 `map` 转成实例：类型转换失败 → 进 `onto_quarantine`；在 `onto_suppressions` 里的个人 → 跳过；其余批量 upsert、更新外键关系、跑 ID 映射规则（§2.3）、检查约束记违反。
4. 全部成功才推进游标（失败从上一个游标重来，upsert 天然幂等）。
5. `deletes: full_scan` 的来源每周做一次全量比对：这次没出现、上次出现过的实例软删（`source_deleted`）。
6. 写 `onto_sync_runs`：开始 / 结束、拉取 / 新增 / 更新 / 未变 / 删除 / 隔离 / 违反计数、调用次数、游标前后、错误。

#### 2.2.3 限额与错误

- 每个集成同一时间只跑一个同步；两次调用间隔 ≥ `minIntervalMs`（来源绑定上可设，默认 200 ms）；遵守 429 / 503 的 `Retry-After`，否则指数退避（1 s 起，最多 5 次）；每次同步最多 `maxCalls`（默认 2,000）次调用，用完就停、下次从游标接着来。
- 错误分类：
  - **凭据失效 / 需要重新授权** → 暂停这个来源的同步，通知同步账号本人与所有者；
  - **400 / 404**（多半是定义或平台 API 变了）→ 失败，交给漂移检查（§3.5）出修改提议；
  - **超时、5xx、网络** → 按计划下次重试；
  - 连续 3 次失败 → 暂停并通知所有者。
- 核心页「同步」页签显示每个来源的状态、上次 / 下次时间、计数、最近错误，可以「立即同步」「暂停」「恢复」。

#### 2.2.4 用谁的凭据

- `credentialScope: workspace` 的集成：用工作空间凭据。
- `credentialScope: user` 的集成：所有者在同意时指定一位成员为**同步账号**，这位成员要本人点「同意用我的账号同步」（站内通知 → 同意页）；没指定或本人没同意之前，这个来源只能 live。
- 页面与同意文本都写明后果：「同步进来的数据，能看本体的人都能看到——包括在来源系统里没有权限看这些记录的人」。这是权限放大，所以默认本体的可见范围是「仅所有者与编辑者」（§6.1）。
- live 查询**永远**用运行者自己的凭据。

### 2.3 确定性 ID 映射

只用确定性规则，不做概率匹配（调研 §5.2）。规则写在本体定义里：

```jsonc
"identityRules": [
  { "name": "person_by_email", "type": "person", "namespace": "email_sha256", "from": [{ "source": "shopify_customers", "path": "/email" }, { "source": "hubspot_contacts", "path": "/properties/email" }], "normalize": "email", "hash": true, "merge": true },
  { "name": "session_campaign_by_utm", "link": "session_campaign", "match": { "from": "utm_campaign", "to": "campaign.utm_campaign" }, "normalize": "lower_trim" },
  { "name": "order_campaign_by_landing_utm", "link": "order_attributed_campaign", "match": { "from": "landing_utm_campaign", "to": "campaign.utm_campaign" }, "normalize": "lower_trim", "window": { "days": 7, "time": "created_at" } },
  { "name": "order_by_number", "type": "order", "namespace": "order_no", "from": [{ "source": "shopify_orders", "path": "/name" }, { "source": "ga4_purchases", "path": "/transactionId" }], "normalize": "trim" }
]
```

- **规范化**：`email`（去空白、小写；gmail 的点和 `+` 后缀**不**去——那是概率性的）、`phone`（E.164）、`lower_trim`、`trim`、`url_param:<名>`（从落地页 URL 里取 UTM / gclid / fbclid）。哈希是 `sha256(工作空间盐 + 值)`，盐存在工作空间密钥里，不同工作空间的哈希对不上。
- **合并**（`merge: true`）：同一个类型的两条来源记录在同一个 namespace 上值相同 → 同一个实例（`onto_identities` 唯一约束保证并发下也只有一个）。一条记录同时命中两个已有实例 → **不自动合并**，记一条「身份冲突」（`onto_violations`，约束名 `identity_conflict`），在核心页列出，由人处理（合并 / 保持分开）。
- **关系规则**（`link` + `match`）：在同步写入后对新增 / 变化的实例跑，建关系并记 `evidence`；规则改了 → 重新计算这条规则建的全部关系（后台任务）。
- **可撤销**：每个实例的 `sources` 与 `onto_identities.rule` 记着它是怎么合起来的；「拆开」把某个来源记录拆成新实例、关系按规则重算。
- **UTM 规范检查**：映射质量取决于团队的 UTM 命名。核心页「关系」里每条规则显示命中率（例如「订单 → 广告活动：已对上 62%」），并列出对不上的高频值，便于修正命名或加人工映射。

### 2.4 实时查询

见 §1.8。补充：
- live 查询在服务端做，模型拿到的是本体形状的结果（属性名、关系名），不是来源的原始 JSON；
- 同一次运行里同参数的 live 查询按 loop-guard 的 `remote` 只读工具处理（提醒收尾后才复用）；
- live 指标的结果标「实时 · 只含 {来源}」，卡片上照样显示口径版本。

### 2.5 首批平台模板

**推荐 4 个必做 + 1 个按市场选**：

| 模板 | 理由 |
|---|---|
| **Meta 广告** | 中小营销团队花费占比最高的平台之一；Campaign → Ad Set → Ad → Creative 层级是投放侧对象的标准形状（调研 §2.9）；已有集成参考文档 `references/meta.md` |
| **Google Ads** | 搜索 + 效果最大化，与 Meta 合起来覆盖大部分花费；已有 `references/google.md`；官方 MCP 只读，正好对应同步 |
| **Shopify** | ROAS、AOV、新客的**分子**（收入、订单、客户）都在这里；订单的 `landing_site` 带 UTM，是把收入连到活动的关键；没有数仓的中小电商最常见 |
| **GA4** | 会话、落地页、转化与 UTM 来源，是广告和订单之间的桥；非电商（线索型）团队的转化也在这里 |
| **按市场第五个**：Ptengine（自家产品，日本市场，成本最低）/ 巨量引擎（中国）/ HubSpot（B2B 线索） | 推荐先做 Ptengine：可控、能联合打磨；巨量和 HubSpot 等第一批客户的市场定了再做 |

前四个合起来就是「花费 → 访问 → 订单」的最小闭环，能算我方口径的 CPA、ROAS、分渠道新客数——调研场景 A 的全部依赖。

**模板 = 一个包**：集成定义草稿（动作、分页、预览，凭据由用户填）+ 本体片段（对象类型、属性、来源绑定、关系、ID 映射规则、常用指标的我方 / 平台口径对、推荐的同步计划）+ 构建助手的参考文档（平台特有含义与口径陷阱）。安装模板 = 在构建助手里以它为起点起草，照样走评审与发布，不跳过人审（§3）。

---

## 3. 构建（待专项调研补全）

> **待专项调研补全**：构建是用户认为最大的卡点，构建方法另做专项调研（`docs/research/2026-10-10-ontology-construction.md`）。下面只定大纲与其他章节依赖的关键接口；流程细节、提示与参考文档、质量评估、自动化程度以调研结论为准补全。

### 3.1 大纲

0. **新建场景先复用核心**：读核心已有的类型、关系、指标，场景需要的能引用就引用；缺的跨场景实体或新来源作为**核心变更**提出（走核心评审），场景草稿里只放场景自己的东西。
1. **发现**：列出已发布、已连接的集成与 MCP 的读动作；逐个取样（运行者凭据、样本打码、不落盘）；读用户 @ 的表格 / 文档里的命名规则与周报（口径样本）。
2. **提议**：对象类型、属性与 pii 分级、主键、来源绑定、关系、约束、指标（先给最常见 5 个指标的我方 / 平台口径默认定义）、ID 映射规则；每条带依据（来自哪个样本、哪段文档）。
3. **人审**：评审单逐条通过 / 退回 / 批注；口径、身份、pii、动作类条目必须有人通过。
4. **发布**：人在核心页或场景页点「发布」，过 §1.9 的检查；涉及落盘的类型引导所有者去同意（§2.1）。
5. **维护**：漂移检查与自动应用（§3.5）。

### 3.2 本体构建助手（关键接口）

- 每个工作空间一个，与集成构建助手同一框架（`ensureOntologyAssistant`，带内置技能 `ontology-builder` 与各平台 / 营销核心模型的参考文档）；入口：核心页与场景页的「让助手完善」、总览的「新建场景」与「从已连接的系统开始」、模板安装。
- 工具（名称定稿以调研为准）：

| 工具 | 只读 / 确认 | 作用 |
|---|---|---|
| `list_sources` | 只读 | 已发布集成 / MCP 的读动作、连接状态、是否已被绑定 |
| `sample_source` | 只读（写动作不可用） | `{ integration, action, input }` → 推断出的字段结构、类型、基数、空值率，≤ 20 条打码样本 |
| `get_ontology` | 只读 | `{ id? }`（不给 = 核心）→ 草稿与已发布定义、各类型实例数与同步状态、违反与身份冲突摘要；场景另带它引用的核心类型 |
| `create_scenario` | 需要确认 | `{ name, description, uses }` 建一个场景草稿（负责人 = 运行者） |
| `propose_ontology_changes` | **需要确认** | `{ target: core \| <场景 id>, changes }`；一组结构化变更（`add_type` / `add_property` / `set_binding` / `add_link` / `add_constraint` / `set_metric` / `add_identity_rule` / `add_action` …）写进草稿，返回每条的分类（§3.5）与校验结果 |
| `start_review` | 需要确认（现有） | 把这批变更交给评审，卡片类型「本体变更清单」 |
| `test_metric` | 只读 | 用草稿定义试算一个指标（live 或 stored），返回结果与和平台自报值的对照 |

- 助手**不能**发布、不能改存储同意、不能改同步账号；对场景提的变更里夹着改核心的，服务端拆出来单独成核心变更。

### 3.3 评审单

- 新卡片组件「本体变更清单」：每条变更一项（新增 / 修改的前后对比、依据、样本），按类型分组；口径、身份、pii、动作类条目标「必须评审」。
- 评审结论写回本体草稿：通过的条目标 `reviewed`，退回的回到助手会话（现有的「评审结论」写回机制）。§1.9 的发布检查要求「必须评审」的条目全部通过。

### 3.4 发布

人在核心页或场景页点「发布」；确认框按实际数据写：版本号、变更摘要、受影响的 Agent 数、改了口径的指标（`roas 2 → 3`）、需要所有者同意存储的类型。

### 3.5 漂移检测与自动应用

- **漂移检查**：每天一次（定时任务）+ 核心页「检查变化」（漂移只针对核心的来源）；对每个来源取样、比对绑定：字段消失、类型变化、新字段、新枚举值、来源报错；关键指标与平台报表对账（近 7 天，偏差超过 `reconcileThreshold`，默认 5%，提醒）。
- **能自动应用的**（`autoApply` 开着时，由 Agent 或漂移检查直接发布新版本，不经评审）：**只新增、不改口径**——
  - 加可选属性（非 pii，名字与样本都不像个人信息）、加同义词、补空着的说明、加来源里新出现的枚举值（放宽，不收紧）、加 `foreign_key` 关系（两端类型都已存在）；
  - 不触及：指标、约束（收紧或新增 error）、ID 映射、动作、pii 分级、存储模式、存储同意范围、来源绑定的已有映射。
- 其余一律进评审。自动应用的版本照常记版本、审计 `ontology.auto_apply`、通知编辑者，可以一键回滚。
- 分类函数 `classifyChange(change, published) → "auto" | "review" | "owner"`（`owner` = 需要所有者同意存储）放在 `shared/ontology/`，助手、漂移检查、界面共用一份。

---

## 4. Agent 消费

### 4.1 绑定

- Agent 配置加 `ontology`：`{ ids: string[], actions: string[] }`。
  - `ids`：绑定的一个或多个**场景本体**；场景引用的核心类型自动可见，没引用的核心类型看不到。也可以只绑定核心（适合通用分析类 Agent，看得到全部核心类型、看不到任何场景的东西）。摘要、工具、指标、扩展属性都按绑定范围裁剪。
  - 绑定了多个场景、它们有同名的场景口径指标时，工具与摘要里一律用带前缀的全名（`big_promo.roas`），核心的写 `roas`。
  - `actions`：Agent 能执行的动作，默认空——要逐个选上，与「有写操作的集成默认放进『可以再加』」同一思路。
- 这是「资产只通过 @ 给 Agent」原则的**唯一例外**（用户决定：本体可直接绑定），ARCHITECTURE.md 照此改写。
- 绑定的本体没有已发布版本时不产生工具；Agent 用的是每个本体（核心与各场景）的**最新已发布版本**，运行开始时固定（一次运行内版本不变，结果里都带所属本体与 `v`）。
- 新建 Agent 的起草（`allowedCapabilities`）：工作空间有已发布本体时，营销分析类描述推荐打开，动作进「可以再加」。

### 4.2 系统提示词里的摘要

- 一节 `<ontology core="7" scenarios="big_promo@3">`，用户语言写，放在指令之后、技能目录之前；按（核心版本 + 各场景版本 + 绑定范围）缓存，提示缓存命中。先写绑定的场景各一句话（是什么场景、负责人），再写下面的内容。
- 内容（预算 ≤ 3,000 tokens，超了按「指标 → 类型 → 关系 → 说明」顺序降级成只列名字，详细用 `describe_ontology` 读）：
  - 对象类型：名称、同义词、一句话说明、模式（实时 / 已同步，数据截至）、实例数；
  - 关系：`营销活动 —包含→ 广告活动`；
  - 指标：名称@版本、一句话口径、能不能算（不能时写原因）；
  - 说明（guidance）全文；
  - 绑定的动作与它们的前置条件、强制确认条件的一句话；
  - 规则提示：数字用 `compute_metric` 算、不要用平台自报值代替我方口径；提到「活动」「客户」先 `resolve_entity`；发现口径或定义问题时用 `propose_ontology_changes` 提议（编辑者以上运行时才有这个工具），不要写进记忆。

### 4.3 工具

全部按运行者的身份与权限执行（§6），结果带 `[step:…]`，卡片可以 `$ref`。

| 工具 | 只读 / 确认 | 参数 → 结果 |
|---|---|---|
| `describe_ontology` | 只读 | `{ type? \| metric? \| link? \| action? }` → 完整定义（含约束、口径、版本） |
| `resolve_entity` | 只读 | `{ text, type?, limit? }` → 候选 `[{ _oid, type, title, score, matchedBy: "synonym" \| "name" \| "identifier", mode }]`。先查同义词与 `titleProperty`（stored：索引 + `contains`；live：调来源的名称筛选），再查标识（订单号、外部 ID）；多个候选时 Agent 用 `ask_user` 让人选（系统提示词里写明） |
| `query_objects` | 只读 | `{ type, where?, sort?, limit?, cursor?, include?: [{ link, where?, limit? }], select? }` → `{ rows, nextCursor, total?, mode, asOf \| fetchedAt, truncated }`。`include` 就是沿关系走（stored 最多 3 跳；live 走外键与人工关系、1 跳） |
| `compute_metric` | 只读 | `{ metric, filters?, groupBy?: [维度], grain?, period: { from, to } \| "last_7_days" …, compare?: "previous_period" \| "counterpart" }` → `{ metric: { name, version, title, summary }, v, definitionHash, mode, asOf, rows: [{ group…, value, numerator, denominator }], total, counterpart? }`。服务端按定义算，模型不自己加减乘除（CARDS「合计让工具算」的延伸） |
| 每个绑定的动作一个工具 `onto_<动作名>` | **需要确认**（§1.6 第 4 步） | `{ object: _oid, params }` → `{ ok, object（写回后）, integration?: { status } }`；走现有审批钩子、预览、修改后执行、幂等键 |
| `propose_ontology_changes` | 需要确认 | 同 §3.2；只在运行者是编辑者以上时编译 |

- **loop-guard**：`describe_ontology` 登记为 `local` 只读；`resolve_entity` / `query_objects` / `compute_metric` 登记为 `remote` 只读（数据会因同步变）；动作是写操作，从不复用。
- **结果大小**：`query_objects` 一页默认 50、最多 200 行；单个结果超过 64 KB 截断并提示用 `select` / 翻页（与集成工具一致）。
- **个人信息**：结果里 `contact` 属性一律打码或只给哈希前 8 位；`personal` 原值只在运行者在 `piiAccess` 名单里、且属性标了 `exposeToAgent: true` 时给（默认 false）。需要用原值的动作（发邮件、建名单）参数里传 `_oid`，服务端执行时代填（§4.4）。
- **审计**：动作记 `ontology.action`（动作名、对象、参数摘要、结果，不记 PII 原值）；返回了 `personal` 原值的查询记 `ontology.pii_read`；其余查询只进 span（`kumi.ontology.query`，属性：类型、模式、行数、耗时），不进审计（量太大）。

### 4.4 服务端代填个人信息

动作参数里声明 `{"$pii": "person.email"}` 这类占位，服务端在执行那一刻：stored 类型从 `sealed` 解密（只有 `personal` 且同意了存原值的）；`contact` 类从来源实时按外部 ID 取原值（运行者凭据）。原值只进发往集成的请求，不进模型上下文、不进 `actions.args`（存占位），预览卡上显示打码值与人数。

### 4.5 卡片引用口径版本

- `show_card` 的来源核对已经能从 `compute_metric` 的结果取值；加一步：值的出处是 `compute_metric` 结果时，核对结果里记 `metric: { name, version, v, asOf, mode }`。
- 卡片底部「出处」里，这些数字显示「ROAS · 我方口径 v3 · 数据截至 10-10 06:00」；场景口径写出场景名（「ROAS · 大促口径 v1」），复用核心的写核心口径（live：「实时 · 只含 Meta」）；悬停看口径一句话说明，点开看完整定义（只读抽屉）。模型不需要多写任何东西。
- 卡片上的数字如果引用的是平台自报字段，而本体里有同名的我方口径指标（按名称与同义词匹配），卡片底部标「平台口径」，避免混看。

### 4.6 评估

- 新的确定性指标 **「指标口径一致」**（`metric_consistency`）：这次运行里卡片上标了指标名（标签匹配本体指标的名称或同义词）的数字中，出处是对应 `compute_metric` 结果的比例；没有这类数字时不适用；默认通过线 0.9。质量页按天显示（同 `card_grounding`）。
- 评估集用例可以写 `expectedMetrics: [{ metric, filters, period, value, tolerance }]`：评估时比对 Agent 卡片 / 回答里的数值（确定性），stored 数据随同步变化，所以只对 `period` 已经结束且过了回补窗口的用例有意义（界面提示）。
- 评估运行里：查询照常（只读）；动作与 `propose_ontology_changes` 一律被拒绝、不执行（与现有带预览的写操作一致）。
- 「本体构建」本身的质量评估方法待专项调研（§3）。

---

## 5. 界面

导航：侧边栏「团队」分组加「本体」（所有角色可见：成员和查看者在这里查实例；改定义的按钮按角色显示）。地址：`#/ontology`（总览）、`#/ontology/core?tab=`（共享核心）、`#/ontology/:id?tab=`（场景）。资产库里核心与每个场景都是配置类资产，点开跳到对应页（`assetRoute.ts`）。

### 5.0 总览（核心 + 场景列表）

- 顶部一张「共享核心」卡：对象类型数、已同步的来源与健康、存储同意状态、待处理（违反、身份冲突、漂移提议、核心变更评审）；点开进核心页。
- 下面是「场景」列表：名称、负责人、引用的核心类型数、自己的类型 / 指标 / 动作数、绑定它的 Agent 数、状态（草稿 / 已发布 · v3 / 有未发布的修改）；搜索与「只看我负责的」。主操作「新建场景」（打开构建助手，§3.1 第 0 步）；「从模板开始」列出场景模板（例如广告投放优化、大促复盘）。
- 空状态（核心还是空的）：说明 + 「从已连接的系统开始」（先建核心）。

### 5.1 核心页与场景页

核心页与场景页用同一套页签，差别写在每个页签里。

**页头**：名称（「共享核心」/ 场景名）+ 状态（草稿有未发布的变更时「有未发布的修改」）+ 版本 `v7` + 数据状态（「只实时查询」/「已同意存储 · 4 个类型」）。右侧：「让助手完善」（次要）、「发布」（主，有草稿变更时）、⋯（历史版本、导出定义 JSON、转移负责人（场景）、删除场景（负责人）/ 删除本体（核心，所有者；要求先删掉全部场景））。场景页页头另有「引用核心 v7」。

**页签**：

1. **概览**：一句话说明本体是什么（第一次进来时）；对象类型 / 关系 / 指标 / 动作计数；同步健康（正常 / N 个来源有问题）；待处理：违反、身份冲突、漂移提议、等所有者同意；最近版本与变更摘要；绑定了本体的 Agent。
2. **对象类型**：列表（名称、同义词、来源图标、模式、实例数、数据截至）。场景页分两组：「本场景的」与「引用的核心类型」（带「核心」标记，只读，下面列本场景加的扩展属性与关系；「提核心变更」从这里发起）。核心页每个类型显示「被 N 个场景引用」。点开右侧抽屉：属性表（名称、类型、必填、唯一、个人信息分级、来源字段）、来源绑定、约束、相关指标与动作、「查看实例」。
3. **关系**：关系图（节点 = 对象类型，边 = 关系，边上写名称与基数；场景页里核心类型的节点用虚线框，场景加的边用实线；自动布局 SVG，可缩放拖动；点节点 / 边打开对应抽屉）+ 同一份数据的表格视图（读屏与窄屏用；`图 / 表` 切换，与卡片「图表随时可切表格」一致）。ID 映射规则在这里，每条显示命中率与对不上的高频值。
4. **约束**：分「约束」与「说明」两组；约束行：作用对象、表达式（等宽）、一句话解释、严重程度、当前违反数（点开看实例）。
5. **指标**：列表（名称@版本、一句话口径、我方 / 平台、能不能算）。场景页每个指标标「复用核心」或「场景口径」（场景口径显示理由与对应的核心指标，抽屉里可以并排看两者差在哪）。抽屉：口径的结构化展示（度量、过滤、维度、粒度、时区、币种、归因）、版本历史（每版改了什么）、「试算」（选期间与分组，显示结果与平台口径对照）。
6. **动作**：列表（名称、作用对象、集成 / 内部、前置条件、强制确认条件、绑定它的 Agent）。
7. **实例**：左侧选类型，右侧表格（复用资产库的 `TableGrid`：列头排序、筛选栏、游标翻页、导出 CSV——导出记审计、个人信息打码）。点行打开抽屉：属性（个人信息打码，名单里的人有「显示」，记审计）、出处（来源、外部 ID、取到时间）、关系（按关系名分组，可点过去）、版本历史、违反。native 类型可新增 / 编辑（走约束）。live 类型显示「实时 · 来自 X · 最多 1,000 条」。
8. **同步**（只在核心页，有 stored 类型时）：每个来源一行——计划、同步账号、上次 / 下次、计数、状态；行内「立即同步」「暂停 / 恢复」；点开看最近 20 次同步记录与隔离区。
9. **数据与隐私**（只在核心页；场景页这一格是一行「存储同意在共享核心里管理」+ 链接；所有者编辑，其他人只读）：同意状态与版本、存什么、存多久、谁能看、同步账号；「修改同意」「撤回同意」；「删除个人数据」（输入邮箱或手机号 → 显示命中数 → 删除并加入不再同步名单）；删除进度。

核心页的「从模板开始」列出 §2.5 的平台模板（未接入的写「先接入 X」）；场景的模板在总览里。

### 5.2 构建流程

（细节待专项调研补全。）框架：总览「新建场景」或核心页 / 场景页 →「让助手完善」打开构建助手会话（右侧或新页，与集成构建助手一致）→ 助手取样、提问、起草（会话里用卡片展示提议摘要）→「发起评审」（本体变更清单）→ 评审人在评审页逐条处理 → 结论写回会话与草稿 → 回到对应的核心页或场景页，草稿差异高亮 →「发布」。

### 5.3 存储同意页

- 地址 `#/ontology/core?tab=privacy&consent=1`，**页面**而不是对话框（内容多、要对照看）。只有所有者能提交。
- 结构（从上到下）：标题「同意存储业务数据」+ 一句话（同意前只实时查询，不保存）；① 存哪些（按类型的卡片：来源、估计条数、属性清单；个人信息一组单独框出，每个 `personal` 属性一个「加密存原值 / 不存」）；② 用谁的账号同步（每个来源一行，user 凭据的显示「等待 X 同意」）；③ 谁能看到（可见范围、个人信息原值名单）；④ 存多久（每类型下拉）；⑤ 怎么删（固定文字，按 §2.1 第 5 条）；⑥ 存在哪里（区域）。底部：勾选「我已阅读以上内容，并有权代表团队同意」+「同意并开始同步」（主）/「取消」。
- 修改同意时只高亮新增的部分；撤回是 `ConfirmDialog`（`danger`）：「撤回后 24 小时内删除全部同步数据（N 个实例），Agent 改为实时查询。」

### 5.4 会话里的入口

- **页头 Agent 小卡片**：绑定了本体时一行「本体：大促复盘 v3 · 核心 v7 · 4 个类型已同步」（绑了多个场景时列名字，超出截断）。
- **步骤名**（`stepSummary.ts`）：「查找了「双 11」· 1 个营销活动」「查询了 广告活动 · 14 条 · 实时」「计算了 ROAS（v3）· 按渠道」「调整日预算 · 等待你确认」。
- **卡片出处**：§4.5。
- **确认卡**：动作的预览卡上方写「本体动作 · 调整日预算」，违反的 warn 约束与强制确认原因在卡片里。
- **`@` 选择器**（P1）：资产组之后加「本体对象」组（stored 类型的实例，按名称搜索）；选中后作为引用带进消息（`<references>` 里写类型、`_oid`、标题），Agent 用 `query_objects` 取详情。
- **提议修改**：Agent 调 `propose_ontology_changes` 后，会话里出现变更卡（与构建助手同一张），有「发起评审」。
- **通知**：漂移提议、同步失败、等所有者同意、身份冲突走站内通知，点了去核心页或场景页对应页签。

### 5.5 文案与术语

按 docs/copy-style.md：名字用业界词，解释只写在说明行。新增术语（实现时写进 copy-style 术语表与三语字典）：

| 概念 | 中文 | 英文 | 日文 |
|---|---|---|---|
| 本体 | 本体（第一次出现的说明行写「业务里有哪些东西、怎么连、怎么算、能做什么，以及它们的实际数据」） | Ontology | オントロジー |
| 对象类型 / 对象 | 对象类型 / 对象 | object type / object | オブジェクトタイプ / オブジェクト |
| 属性 | 属性 | property | プロパティ |
| 关系 | 关系 | link | リンク |
| 约束 / 说明 | 约束 / 说明 | constraint / guidance | 制約 / ガイダンス |
| 指标 / 口径 | 指标；「口径」只在说明里（「我方口径」「平台口径」是固定标签） | metric；Our definition / Platform-reported | 指標；自社定義 / プラットフォーム報告値 |
| 动作 | 动作 | action | アクション |
| 同步 / 实时 | 同步 / 实时 | sync / live | 同期 / リアルタイム |
| ID 映射 | ID 映射 | ID mapping | ID マッピング |
| 存储同意 | 存储同意（页面标题「同意存储业务数据」；不用「确认」——「确认」只用于工具执行前） | Data storage consent | データ保存の同意 |
| 个人信息 | 个人信息 | personal information | 個人情報 |

---

## 6. 权限与安全

### 6.1 租户隔离与可见范围

- 所有本体表都带 `workspaceId`，查询一律限定；哈希盐按工作空间，跨工作空间的标识对不上。
- **核心**：工作空间所有者管理；所有者可以把「管理」授予几位成员作核心维护者（能发布核心变更）；编辑者能提核心变更、不能发布；其余按资产 ACL 查看。
- **场景**：建它的人是负责人（管理）；P0 场景都是「工作空间成员可查看、编辑者可编辑」；P1 起场景可以设成私有或只分享给指定成员 / 目录（资产 ACL 原样适用），扩展属性与场景实例只对能看这个场景的人可见。
- **Agent 运行时**：运行者要能查看绑定的场景，以及核心（核心类型的实例）；看不到的那部分不编译进工具与摘要。
- 核心实例的可见性沿用资产 ACL：默认「工作空间成员可查看实例、编辑者可改定义」；**有 stored 的同步数据时**默认收紧为「仅所有者与编辑者可查看实例」（权限放大的缓解，§2.2.4），所有者可以在同意页放宽。
- Agent 运行时：运行者对本体没有查看权限 → 本体工具不编译；API Key、应用运行按 Key / 应用的角色封顶。应用访问本体（`kumi.ontology.*`）放 P2。
- live 查询用运行者凭据，天然遵守来源的权限；stored 查询遵守本体可见性，**不**再按来源的行级权限过滤（P2，§9 Q9）。

### 6.2 字段级可见（个人信息）

| 分级 | 存储 | 界面 | Agent |
|---|---|---|---|
| `none` | 明文 | 照常 | 照常 |
| `contact` | 只存哈希 | 打码；名单里的人点「显示」= 从来源实时取（运行者凭据），记审计 | 打码 / 哈希前缀；动作经代填 |
| `personal` | 不存，或加密存原值（同意里选） | 打码；名单里的人可显示，记审计 | 默认打码；`exposeToAgent` + 运行者在名单里才给原值，记审计 |
| `sensitive` | 不允许定义 | — | — |

- `piiAccess` 名单默认只有工作空间所有者；改名单记审计 `ontology.pii_access`。
- 导出 CSV、`query_objects` 的 `select` 都遵守同一张表。
- 日志、span、审计、错误信息里不写个人信息原值（走现有脱敏清单，额外把 `contact` / `personal` 的值加进运行时脱敏）。

### 6.3 审计

| 动作 | 记录 |
|---|---|
| `ontology.publish` / `ontology.auto_apply` / `ontology.rollback` | 哪个本体（核心 / 场景）、版本、变更摘要、改了口径的指标 |
| `ontology.scenario.create` / `transfer` / `delete` | 场景、负责人、绑定的 Agent 数 |
| `ontology.consent.grant` / `change` / `revoke` | 同意版本、范围摘要 |
| `ontology.sync_account` | 来源、成员、同意 / 撤回 |
| `ontology.action` | 动作、对象、参数摘要（PII 用占位）、结果 |
| `ontology.object.insert` / `update` / `delete` | 人工维护的写入（资产库、内部动作） |
| `ontology.pii_read` / `ontology.export` | 谁、哪个类型、多少条 |
| `ontology.erasure` | 命中数、哈希前缀（不记原值） |
| `ontology.identity.merge` / `split` | 处理身份冲突 |

### 6.4 删除

- **撤回同意 / 缩小范围**：标记相关类型为删除中，后台按批（每批 1,000）彻底删除实例、关系、身份、版本记录；24 小时内完成，核心页显示进度；完成后审计。
- **保存期限**：保留期任务每天删 `expiresAt` 已到的实例（彻底删除，不进软删）。
- **个人删除请求**：所有者在「数据与隐私」输入邮箱 / 手机 → 规范化、哈希 → 找 `onto_identities` → 删除这个人的实例，以及只描述这个人的 event（会话、发送记录等，由对象类型上的 `erasure: "delete" | "detach"` 决定，默认 delete）；订单这类业务事实设为 detach——保留，但断开与人的关系、清掉个人信息属性（删人不删账）→ 把哈希加进 `onto_suppressions`，之后同步跳过。页面写明「这只删除 Kumi 里的副本；来源系统里的数据请在来源系统删除」。会话记录里的打码结果不含原值，不受影响。
- **删除场景**：负责人操作，确认框写绑定它的 Agent 数、场景实例数与扩展值数；定义进回收站 30 天，场景实例与 `onto_extensions` 里这个场景的扩展值立即进入删除流程，核心数据不动。
- **删除本体（核心）**：所有者操作，要求先删掉全部场景；确认框写实例数；定义进回收站 30 天，实例立即进入删除流程（不随定义恢复）。
- **删除工作空间**：沿用现有流程，加本体表。

### 6.5 其他

- 来源绑定的 `input` 模板只能引用 `setting.*`（本体设置里的非密钥值）、`object.*`、`params.*`，不能引用凭据。
- 约束表达式与映射表达式都是白名单解析，没有执行任意代码的路径；表达式长度 ≤ 1,000 字符，AST 节点 ≤ 200。
- 同步调用照常经 `safeFetch`（拒绝内网、绑定 DNS、不跟随重定向）。
- 提示注入：来源数据进模型时与工具结果同等对待；本体摘要里的说明、同义词由编辑者写，助手写的要经评审（自动应用只加同义词与说明——同义词与说明长度限制 ≤ 50 / 300 字，自动应用的说明不进系统提示词的「说明（guidance）」一节，只进类型描述）。

---

## 7. 分期

工作量按「一位熟悉代码库的全栈工程师 + Agent 协作」的人周估计，含测试、三语、文档、走查。

### P0：共享核心 + 1–2 个场景、定义 + 实时 + 人工维护的实例 + Agent 消费（约 7.5–8.5 人周）

**交付**
1. 资产 `ontology` 两层：共享核心 + 场景（§1.1：引用、扩展、同名指标规则、核心变更拆分、核心发布对场景的检查、`onto_extensions`）；P0 场景用默认权限（工作空间成员可查看、编辑者可编辑）。定义模型（§1.2–§1.6，动作只有内部动作）、草稿 / 发布 / 版本 / 回滚、发布检查（§1.9）、`shared/ontology/` 的校验、表达式解析与求值、`classifyChange`。
2. 实例存储全套表与迁移（§1.7.1，三种数据库），P0 只写入 `origin: native` 且没有个人信息属性的类型（不需要确认）；约束在写入、内部动作、发布时生效；版本、软删、保留期删除。
3. live 模式（§1.8）：来源绑定、筛选下推、翻页上限、外键一跳遍历、单来源指标。
4. Agent：绑定、系统提示词摘要、`describe_ontology` / `resolve_entity` / `query_objects` / `compute_metric` / 内部动作工具；loop-guard 登记；卡片口径版本；`metric_consistency` 评估指标；live 结果的个人信息打码。
5. 构建：本体构建助手与 §3.2 的工具、本体变更清单评审、自动应用（规则以专项调研补全为准）；漂移检查只做手动「检查变化」。
6. 界面：本体总览（核心卡 + 场景列表）、核心页与场景页（概览、对象类型、关系图与表、约束、指标含试算、动作、实例浏览与 native 编辑），空状态，会话入口（页头、步骤名、卡片出处、确认卡、提议修改卡）。
7. 文档：README、ARCHITECTURE（含「@ 原则的例外」）、API、CARDS（口径出处）、copy-style 术语、DATABASE（新表与方言）、.env.example（新变量）。

**验收**
- 三种数据库上：native 类型增删改、唯一 / 组合唯一 / 状态流转 / 一跳跨对象约束在并发下结果一致；发布检查对每类变更给出正确的通过 / 拒绝。
- 以构建助手接好的 Meta 广告、Google Ads 两个集成为来源（live）：Agent 回答「上周 Meta 各活动的花费」，花费来自 `compute_metric`，卡片底部显示「花费 · 我方口径 v1 · 实时 · 只含 Meta」，`metric_consistency` = 1。
- 两个场景（「广告投放优化」「大促复盘」）引用同一个核心：两个 Agent 各绑一个场景，同一期间的核心花费完全一致；大促场景显式声明 14 天归因的「ROAS · 大促口径」后，卡片出处区分两种口径；场景里改核心属性的提议被拆成核心变更、走核心评审；核心删掉被场景引用的属性时发布被拒并列出场景。
- 「双 11 复盘」走查：在「大促复盘」场景里人工建营销活动「双 11」并关联 14 个广告活动（内部动作，确认卡显示 diff）；`resolve_entity("双 11")` 命中；按营销活动分组的花费正确（live 来源 + native 关系）。
- 违反 error 约束的内部动作被阻止，Agent 收到原因并改正后重试成功；改过参数的「修改后执行」重新检查约束。
- 构建助手从 2 个已连接集成起草出对象类型、关系、5 个常见指标，发起评审、逐条通过、人发布；助手不能发布；自动应用只发生在 §3.5 允许的变更上（单元测试覆盖分类函数的每一类）。
- live 结果里邮箱、手机打码；会话记录里查不到原值。
- 走查脚本 `scripts/ontology-walkthrough.mjs`（1280×800 / 1280×640 / 420 几何检查）。

**依赖**：系统集成引擎（读动作、凭据、预览）、构建助手框架、评审单、卡片来源核对、评估、应用数据表的查询编译器、保留期任务。不依赖新平台能力。

**不在 P0**：同步与存储同意、ID 映射规则、跨源指标、集成动作、`@` 本体对象、定时漂移检查、模板包（P0 用构建助手 + 参考文档起草）。

### P1：同意后落盘、同步、ID 映射、跨源、集成动作、场景权限（约 11–13 人周，可分段交付）

- **P1 起的场景权限（约 1 人周，可并入 P1a）**：场景私有 / 指定分享，扩展属性与场景实例按场景可见，Agent 运行按运行者对各场景的权限裁剪；核心维护者名单。
- **P1a 存储同意 + 定时任务 + 同步（约 4–5 人周）**：存储同意页与记录（§2.1、§5.3）；`scheduler.ts` 与 `scheduled_jobs`；同步引擎（§2.2：增量、回补、翻页、限额、错误、隔离区、全量比对删除）；同步账号同意流程；同步页签；撤回 / 缩小范围 / 保存期限的删除；配额。
  - 验收：Meta、Google Ads、Shopify、GA4 四个来源在 pg / mysql 多实例下按计划同步，杀掉一个实例后任务被接管、游标不丢不重；429 按 Retry-After 退避；撤回同意 24 小时内数据清空；扩大范围前新增类型保持 live。
- **P1b ID 映射 + 跨源 + 个人信息（约 3–4 人周）**：`identityRules`（§2.3）、身份冲突处理与拆开、命中率；stored 多跳遍历与跨源指标（归因）；`contact` 哈希、`personal` 加密、`piiAccess`、代填（§4.4）、个人删除请求与不再同步名单；`@` 本体对象。
  - 验收：调研场景 A 端到端——分渠道 ROAS（Shopify 实付 / 三平台花费、UTM 末次点击 7 天）与平台自报对照同卡显示；订单 → 活动命中率显示；同一邮箱在 Shopify 与 HubSpot 合并成一个客户、冲突不自动合并；按邮箱删除后再同步不回来。
- **P1c 集成动作 + 漂移 + 模板（约 3 人周）**：`kind: integration` 动作（前置条件、写回、强制确认）；每日漂移检查与对账；§2.5 的四个模板包（+ Ptengine 视进度）。
  - 验收：调研场景 C 的动作部分——「把 A 组日预算从 X 调到 Y」超过 20% 时自动运行下仍强制确认，预览正确，成功后实例写回并在下次同步校正；平台改字段名时第二天出现修改提议；新增枚举值自动应用并通知。

**依赖**：P0 全部；多实例部署（pg / mysql + `SESSION_STORE=db`）用于验收调度；客户侧的 OAuth 应用。

### P2：按客户需求

- 更多模板：巨量引擎 / TikTok、HubSpot / Salesforce、Klaviyo / LINE、企业微信；MCP 作来源。
- 直连数仓语义：读 dbt / Snowflake 语义视图 / Databricks 指标视图导入为指标（只引用、查询在数仓执行）；OSI 导入导出。
- 大数据量：预聚合表、pg 分区。
- 来源行级权限（stored 查询按运行者在来源里的可见范围过滤）。
- 由运行者以外的人审批（负责人审批动作，复用评审单）。
- 本体以 MCP 对外开放；应用 SDK `kumi.ontology.*`。
- 定时运行 Agent（复用 P1a 的定时任务）与基于约束的监控。
- 概率性身份匹配（只在客户没有 CDP 且明确要求时，全部人审）。

---

## 8. 不做什么

| 不做 | 原因 |
|---|---|
| OWL / RDF 推理、SPARQL、图数据库 | 营销问题是封闭世界的统计与动作；关系库 join 三跳够用；Fabric 也只把 RDF 当导入导出格式（调研 §2.8） |
| 用应用数据表承载本体实例 | 应用私有、每表 5 万行、不能 join（调研 §3.1） |
| 每个场景一个完全独立的本体 | 口径分叉、数据同步两遍、跨场景问题答不了；业界是「共享一份、按领域分权」（§1.1.3） |
| 场景之间互相引用（场景 A 引用场景 B 的类型） | 依赖链会让发布与权限变复杂；两个场景都要的东西就该提升进核心（§1.1.2 第 5 条） |
| 概率性合并个人身份 | 错一次就是隐私事故；CDP 的核心能力，不重做 |
| 同步时拒绝违反约束的来源数据 | 来源是现实；拒绝只会让本体悄悄缺数据。记违反、让人看见 |
| 让 Agent 发布本体、扩大存储同意、改口径 | 用户决定：只自动应用「只新增、不改口径」；口径错了所有 Agent 一起错 |
| 存 `contact` 类个人信息原值 | 哈希足够做 ID 映射；需要原值时从来源实时取。少存一份就少一份泄露面 |
| 自研通用 ETL / 数据管道（转换、清洗 DSL） | 只做「来源记录 → 本体属性」的映射；更复杂的转换属于客户的数仓或 CDP |
| 和客户已有的数仓语义层 / CDP 抢事实源 | 有就连（P2），没有才同步 |
| 先「建全」再用 | 按用例长：最常问的 20 个问题、最常做的 5 个动作所需的对象和口径（调研 §0） |
| 在记忆里存口径 | 记忆按人隔离、可被 Agent 改，不是受治理的事实源 |
| 定义里放任意代码（函数） | 表达式白名单足够表达约束与指标；任意代码带来沙箱、审计、确定性问题。需要时 P2 再评估 |

---

## 9. 待决问题（每个都带推荐，按推荐先写进设计）

| # | 问题 | 推荐 | 理由 |
|---|---|---|---|
| Q1 | 一个工作空间一个本体，还是每个场景一个？ | **共享核心（一个）+ 场景本体（多个）**（§1.1）；多品牌用核心里的 Brand 类型区分 | 场景各自负责、各自发布，又不分叉口径、不重复同步；见 §1.1.3 的业界做法 |
| Q1b | 场景能不能有自己的「来自集成」的对象类型？ | **不能**，来自集成的类型一律在核心，哪怕现在只有一个场景用 | 同步、ID 映射、存储同意只管一份；代价是接新来源要走核心评审（构建助手会自动拆成核心变更）。若核心维护者成了瓶颈，再考虑允许场景有「只实时、不同步」的来源类型 |
| Q1c | P0 就做场景的细粒度权限吗？ | **不做**，P0 场景都是工作空间可见，P1 加私有 / 指定分享 | 中小团队人少，先验证「核心 + 场景」的结构；权限裁剪要动 Agent 编译与查询，单独一段做 |
| Q2 | 人在 Kumi 里维护、不含个人信息的 native 实例（营销活动、预算）需要存储同意吗？ | **不需要** | 它是在 Kumi 里写的内容，和页面、数据表一样；存储同意针对的是「把客户系统里的数据复制进来」和个人信息。含个人信息属性的 native 类型仍要同意 |
| Q3 | 同意前的实时查询结果会进会话记录，算不算「落盘」？ | 会话记录照旧保存（与现有集成调用一致），但**个人信息默认打码** | 不存会话结果会破坏重放、评审、评估；打码后会话里没有个人信息原值。若用户要求更严：live 结果只给模型、会话里只存摘要，代价是卡片无法回看出处 |
| Q4 | 每人凭据的集成（各人连自己的账号）怎么同步？ | 所有者指定一位成员作同步账号，本人同意；否则只实时 | 用一份凭据代表全工作空间是权限放大，必须是本人明确同意，且同意页写明后果 |
| Q5 | 默认保存期限 | entity：来源删除后 30 天 / 25 个月未更新；event：25 个月；`personal` 原值 13 个月 | 25 个月够做同比；13 个月是常见的个人信息保存上限；都可在同意里改短 |
| Q6 | 配额与收费 | 默认每工作空间 200 万对象 / 400 万关系；定义与实时查询所有版本都有，落盘按量计 | 实时没有存储成本；落盘的存储与调用成本随量增长。具体数字上线定价时定（LAUNCH-CHECKLIST） |
| Q7 | 数据区域 | 与工作空间的数据库同一区域，同意页写明；不做多区域 | 中小客户第一期不要求选区域；多区域是部署层的事 |
| Q8 | 高风险动作由谁审批 | P0 / P1：运行者本人强制确认（自动运行也跳不过）；P2：可指定负责人，复用评审单 | 现有确认机制只有「运行者确认」；跨人审批涉及等待、通知、超时，单独设计 |
| Q9 | stored 数据要不要按来源的行级权限过滤（CRM 里看不到的客户）？ | P0 / P1 不做，靠「同步数据默认只对所有者与编辑者可见」+ 同意页写明；P2 做 | 来源权限模型各不相同，通用实现成本高；中小团队人少，权限放大风险可由可见范围控制 |
| Q10 | 自动应用默认开还是关 | **开**，每次通知编辑者、可一键回滚 | 用户已决定允许；只新增不改口径，风险低；关着会让漂移提议堆积 |
| Q11 | 构建助手的工作方式与自动化程度 | 待专项调研 | 见 §3 |
| Q12 | 首批模板第五个选哪个 | Ptengine | 自家产品、日本市场、可联合打磨；巨量 / HubSpot 等第一批客户市场定了再做 |
