# 本体（Ontology）设计

日期：2026-10-10 · 分支 `spec/ontology` · 状态：**待用户确认**（只写设计，不改产品代码）

来源：
- 调研 [docs/research/2026-10-10-ontology.md](../../research/2026-10-10-ontology.md)，以文末「决定（2026-10-10，用户）」为准；
- 用户改正：本体不是「业务背景知识」，而是业务（物理）世界的抽象层——既有**定义**（对象类型、属性、关系、验证规则、指标口径、动作），也有**对象数据与关系**（具体客户、活动、订单及其连接）。验证规则在写入与动作执行时生效；Agent 查询、遍历、计算、执行的对象就是本体对象。调研 §0 / §3 里「本体只存定义、不存业务数据」的建议作废；
- 业务数据与个人信息由工作空间所有者明确同意后才落盘；同意前只实时查询、不落盘；同意时写明存哪些、存多久、怎么删；
- 先服务没有数仓的中小营销团队；对外叫「本体（Ontology）」；本体可以直接绑定到 Agent；Agent 只能自动应用「只新增、不改口径」的变更，其余要人审；
- 用户追问「一个工作空间里有很多业务场景（广告优化、会员运营、内容、大促……），每个场景应该是一个本体」后定的结构：**公共本体 + 多个场景本体**（§1.1）。

> 第 3 节「构建」依据专项调研 [docs/research/2026-10-10-ontology-construction.md](../../research/2026-10-10-ontology-construction.md)。

---

## 0. 一句话与边界

**本体 = 一份受治理的业务世界模型（定义）+ 按这份定义存放或实时取到的对象（对象与关系）+ 一组在对象上执行的动作。** 一个工作空间里是**一个公共本体**（跨场景的客户、订单、商品、渠道、广告账户与活动……，对象只存一份）加**多个场景本体**（广告优化、会员运营、大促……，引用公共本体、加自己的对象与口径）。 Agent 绑定本体后，用本体的词说话（「双 11」「ROAS（自有口径 v3）」），用本体的工具取数、走关系、算指标、做动作；所有写入与动作都过验证规则检查与确认。

谁是什么（取代调研 §4.4 的表）：

| 东西 | 角色 |
|---|---|
| 外部系统（广告平台、店铺、分析、CRM） | 数据的**来源**。同步类对象以来源为准，来源改了本体跟着改 |
| 本体的定义 | 含义、口径、验证规则、动作的**唯一事实源**：公共本体对跨场景实体负责，场景本体对自己加的东西负责 |
| 本体的对象 | Agent 和人操作的业务对象。三种来历：同步自来源（需所有者同意后才落盘）、实时取自来源（不落盘）、在 Kumi 里团队维护（如「营销活动」与它包含哪些广告活动——Kumi 是它的唯一事实源） |
| 系统集成 / MCP | 取数与执行动作的**通道**；本体绑定到集成的读写动作，不另开执行路径 |
| 应用数据表 | 应用私有的存储，**不是**本体的存储（容量、无 join、属于应用，见调研 §3.1） |
| 记忆 | 个人或团队的偏好与经验，不存口径和定义 |

---

## 1. 模型

### 1.1 公共本体与场景本体

#### 1.1.1 结构

一个配置类资产 `ontology`（`AssetKind` 加 `ontology`，明细表 `asset_ontologies`），用 `layer` 分两层：

| | 公共本体（`layer: core`） | 场景本体（`layer: scenario`） |
|---|---|---|
| 数量 | 每个工作空间**正好一个**，第一次打开本体时自动建（空的） | 任意多个（广告优化、会员运营、内容、大促……） |
| 放什么 | 跨场景的实体：客户（person）、联系点、订单、商品、渠道、广告账户、广告活动 / 广告组 / 广告、每日花费……；**所有来自集成的对象类型都在公共本体**（§9 Q1b）；ID 映射规则；公共本体的关系；公共指标与验证规则 | 场景自己的东西：团队维护的对象类型（营销活动、大促预算、会员分层规则……）、对公共本体对象的**扩展**（场景专用属性与关系）、场景指标、场景验证规则、场景动作 |
| 同步与存储同意 | **只在这里管**：来源绑定、同步计划、同步账号、存储同意都只有一份 | 没有来源绑定；场景里含个人信息的团队维护类型同样受工作空间的存储同意验证规则 |
| 对象 | 公共类型的对象只存一份，所有场景共用 | 场景类型的对象；对公共本体对象的扩展值另存（§1.7.1 `onto_extensions`） |
| 负责人与权限 | 工作空间所有者 + 被授予「管理」的公共本体的管理者 | 场景的负责人（建它的人，可转移）+ 资产授权 |
| 草稿 / 发布 / 版本 | 自己一套 | 每个场景各一套 |

- 场景**引用**公共类型（`uses: ["person", "order", "campaign"]`），引用了才看得到、才能在自己的关系、指标、动作里用。
- 命名：公共类型用短名（`campaign`）；场景类型自动带场景标识前缀（`big_promo.initiative`），工作空间内全局唯一，对象存储里不会撞名。指标同理：`roas`（公共本体）/ `big_promo.roas`（场景）。
- 每个本体的定义有 `draft`（编辑中）与 `published`（生效中，带版本号 `v`，从 1 递增）。发布 = 把草稿冻结成新版本，快照进 `onto_versions`（不可改）。本体**不进**资产库的通用版本历史（`VERSIONED_KINDS`）——草稿保存频繁，进去会挤掉 20 条历史；版本历史就是 `onto_versions`，通用的 `/resources/:id/rollback` 与 `/resources` 增改对本体返回 400（`code: "use_ontology_api"`）。回滚 = 把某个旧版本复制成草稿再发布（版本号继续递增，不倒退）。
- 场景总是用公共本体的**最新已发布版本**；公共本体发布前检查会不会弄坏某个场景（§1.9）。
- 设置：公共本体上 `autoApply`（§3.7）、`piiAccess`（§6.2）、同步默认值；场景上 `autoApply`。
- 定义里**没有密钥、没有对象数据**（对象在对象存储里，§1.7）。

#### 1.1.2 冲突规则

1. **场景可以扩展公共本体对象，不能改公共本体定义。** 扩展 = 给公共类型加场景专用属性（`extends.customer.properties`）、加以公共类型为一端的场景关系、加只作用于扩展属性与场景关系的验证规则。改公共类型的属性、主键、来源、公共指标、公共本体验证规则、ID 映射 → 只能提「公共本体变更」，走公共本体的评审，由公共本体的管理者发布。
2. **同名指标：要么复用，要么显式声明场景口径。** 场景里写 `{ "reuse": "roas" }` 就是用公共本体的；要自己的口径必须写 `{ "name": "roas", "overrides": "roas", "reason": "大促按 14 天归因窗口" }`，标题自动带场景名（「ROAS · 大促口径」）。既不复用也不声明的同名指标发布时拒绝。卡片出处写明用的是哪一个（§4.5）。
3. **场景验证规则不能拦公共本体写入。** 场景验证规则只作用于场景类型、扩展属性、场景关系；场景动作的前置条件可以读公共属性。
4. **新建场景先复用公共本体。** 构建助手起草场景时先查公共本体里已有的类型，能引用就引用；缺的跨场景实体（例如新接了一个 CRM 的客户）作为公共本体变更提出（§3.4 第 0 步）。
5. **扩展属性想给别的场景用** → 提公共本体变更把它「提升」进公共本体（扩展值迁到公共本体对象上，原扩展停用）。

#### 1.1.3 为什么不让每个场景各自一个完全独立的本体

- **口径分叉**：每个场景各自定义「客户」「订单」「ROAS」，同一个数在两个 Agent 嘴里不一样——这正是本体要解决的问题。
- **数据同步两遍**：广告优化和大促都要广告活动与花费，独立本体就各拉一遍、各存一份、各自 ID 映射，调用限额、存储、存储同意都翻倍，两份还会不同步。
- **跨场景问题答不了**：「大促新客里有多少进了会员高价值层」横跨大促与会员运营；独立本体之间没有共同的对象和关系可以走。
- **业界做法**：
  - Palantir 建议一个组织一个本体，用项目上的角色划分团队，而不是另建本体：「Working with other teams is not a reason to create a second ontology. To control which teams can reach which resources, grant roles to groups on the projects.」【官方，[Ontologies overview](https://www.palantir.com/docs/foundry/ontologies/ontologies-overview/)，访问于 2026-10-10】；只有两个以上组织必须操作同一批对象时才用共享本体（同页）。
  - Microsoft Fabric 用「域」按业务部门组织数据、把部分治理下放给域，平台层仍是一个（OneLake）【官方，[Fabric domains](https://learn.microsoft.com/fabric/governance/domains)】。
  - dbt Mesh：各领域团队拥有自己的项目，通过跨项目 `ref` 引用别的团队的共享模型，并用模型契约、访问修饰符、版本保证上游不被随手改坏【官方，[dbt 博客 Hybrid Mesh](https://docs.getdbt.com/blog/hybrid-mesh)】。
  - 【判断】三家的共同点：**共享的实体与口径只有一份、按领域分权**——就是「公共本体 + 场景本体」；Kumi 的场景相当于 Palantir 的项目 / Fabric 的域 / dbt 的领域项目。

### 1.2 对象类型与属性

```jsonc
{
  "name": "campaign",                       // ^[a-z][a-z0-9_]{0,39}$；场景类型自动加「场景标识.」前缀；工作空间内唯一，发布后不能改（改名用 renamedFrom）
  "title": "广告活动",
  "synonyms": ["投放计划", "广告计划", "campaign"],
  "description": "一个广告平台上的一条投放活动",
  "kind": "entity",                         // entity：有状态、会变（客户、活动）；event：不可变的事实（每日花费、会话、发送记录）
  "origin": "source",                       // source：来自集成（只能在公共本体）；native：在 Kumi 里团队维护（公共本体或场景）
  "primaryKey": ["platform", "external_id"],// 1–3 个属性，组合后规范成字符串 = 对象的 key
  "titleProperty": "name",                  // 列表、卡片、resolve_entity 显示用
  "timeProperty": null,                     // event 必填：事件发生时间（指标的时间维度默认用它）
  "properties": [
    { "name": "platform", "title": "平台", "type": "single_select", "options": ["meta", "google_ads"], "required": true, "synonyms": ["渠道", "channel"] },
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
- **属性也有 `synonyms`**（和类型、指标一样）：用户的叫法对上属性。P0 用平台代替渠道：`platform` 的同义词写「渠道 / 平台 / channel」，「各渠道 ROAS」就对上 `groupBy: ["platform"]`；渠道类型（paid_social 等）放到 P1。
- **个人信息分级 `pii`**（决定存法与可见性，§6.2）：
  - `none`（默认）；
  - `contact`：可以直接联系到人的值（邮箱、手机、地址、OpenID）。**落盘时只存加盐哈希**（`sha256(工作空间盐 + 规范化值)`），原值不落盘；需要原值的动作在执行时由服务端从来源实时取（§4.4）。
  - `personal`：能识别到人但不能直接联系的（姓名、生日、会员号）。同意里选「加密存原值」或「不存」，默认不存。
  - `sensitive`：健康、宗教等敏感类。**不允许**定义成属性（发布检查拒绝），本体不碰。
- 系统字段（只读，每个对象都有）：`_oid`（对象 id）、`_key`、`_type`、`_origin`（sync / live / native / action）、`_createdAt`、`_updatedAt`、`_sourceUpdatedAt`、`_syncedAt`、`_version`、`_deletedAt`。

#### 1.2.2 来源绑定

来源绑定只能写在公共本体的类型上（§1.1.1）。一个对象类型可以有多个来源（Meta 与 Google Ads 的活动都是 `campaign`）；每个来源是一个已发布集成的**读动作**：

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
  "page": { "style": "cursor", "param": "/after", "next": "/paging/cursors/after", "hasNext": "/paging/next", "size": { "param": "/limit", "value": 100 } },
                                            // cursor | page | offset | link_header | none；param 是指向 input 的 JSON Pointer（Shopify GraphQL 的游标在 /variables/after）
  "rangeChunkDays": 7,                      // 可选：按日期切块调用（每块算一页、计入调用上限），Google Ads search 每页固定 10,000 行，切块避免单次响应过大；Meta insights 按 31 天切块（官方最佳实践：单次数据量有上限，按日期范围拆小）
  "filters": { "name": { "contains": "filtering" } },  // 可以下推到来源的筛选（实时查询用）；没写的在 Kumi 里过滤
  "incremental": { "param": "updated_since", "from": "_sourceUpdatedAt", "lookbackDays": 0 },  // 增量同步，§2.2
  "deletes": "full_scan"                    // 来源删了怎么知道：full_scan（定期全量比对）| flag（记录里有删除标记，写 path）| none
}
```

- `map` 里的表达式只有取值、常量、`lower` / `trim` / `scale` / `split` / `parseDate` / `regex`（取第一个分组）/ `find`（按条件从数组里取一个元素，例如 Meta `action_values` 按 `action_type` 取值；条件值可以写 `{{setting.x}}`），不执行任意代码。顺序：取值 → find → regex → split → trim → lower → parseDate → scale → default（`shared/ontology/map-expr.ts`）。正则只允许 RE2 子集：没有反向引用、前瞻 / 回看和嵌套量词，≤ 200 字符。
- `page.param`、`page.size.param` 都是指向 `input` 的 JSON Pointer（不是顶层参数名）：本体层按它把游标 / 页码 / 偏移写回 `input` 再调下一页（`callIntegration` 自己不翻页）。`hasNext` 指向「还有下一页」的标志，没有时按 `next` 是否为空判断。
- `rangeChunkDays`：有日期范围（`{{range.from}}` / `{{range.to}}`）的来源按这个天数切块，每块单独翻页；每块至少算一次调用，计入 live 的调用上限（§1.8）。
- 来源也可以是 MCP 工具（声明了 `readOnlyHint` 的），写法相同，`integration` 换成 `mcp` + `tool`（P1）。
- `origin: "native"` 的类型没有来源，对象只能经内部动作、资产库或应用写入。

### 1.3 关系（link types）

```jsonc
{
  "name": "initiative_campaigns",
  "from": "marketing_initiative", "to": "campaign",
  "title": "包含", "inverseTitle": "属于",          // 两个方向都能走，各有名字
  "cardinality": "one_to_many",                     // one_to_one | one_to_many | many_to_one | many_to_many（从 from 看）
  "basis": "manual",                                // 关系怎么得来：
                                                    //   foreign_key：另写 "foreignKey": { "from": ["platform", "campaign_id"], "to": ["platform", "external_id"] }，
                                                    //     to 必须等于目标类型的主键——live 时直接从键算出目标 _oid，不用取目标对象
                                                    //   id_rule：按一条 ID 映射规则（§2.3）
                                                    //   manual：人或内部动作建（Kumi 是事实源）
  "required": false                                 // from 一侧是否必须有至少一条（验证规则，§1.4）
}
```

- 关系对象统一存进 `onto_links`（§1.7），不分外键还是人工——遍历只有一种写法。外键类关系在同步写入时自动建 / 改 / 删；`id_rule` 在规则运行时建；`manual` 只经动作与界面。
- 每条关系对象记 `basis` 与 `evidence`（例如 `{ "rule": "utm_campaign", "value": "2026-1111-meta" }`），界面和 Agent 都能回答「为什么这两个连在一起」。
- `cardinality` 在写入时检查：`many_to_one` 的 from 一侧已经有一条时，新的一条是违反（同步类：替换旧的并记变更；人工类：拒绝，提示先解除）。

### 1.4 验证规则

验证规则分两类，对用户也这样分开显示：

| | 验证规则（constraints） | AI 指令（guidance） |
|---|---|---|
| 是什么 | 机器能检查的规则 | 写给 Agent 和人看的自然语言规则 |
| 例子 | 结束日期不早于开始日期；预算调整超过 20% 必须确认；活动状态只能 active → paused → archived | 「日本市场的金额单位是 JPY，不要换算」 |
| 何时生效 | 写入时、动作执行前、同步时（记违反） | 进系统提示词（§4.2），不强制 |

验证规则**不会把数据排除出统计**：要在指标里排除某些行，给度量写 `filter`。说明或提示里写「不算进统计」「不计入」而作用类型上没有带筛选的度量时（`shared/ontology/constraint-claims.ts`），保存会被退回（改成度量筛选，或把说法改成「仍算进统计」）；已经存在的这类规则，「规则与指令」页签在它下面写明「这些数据现在仍算进指标」，能编辑的人可以交给构建助手修正（走查 12 N15）。

**验证规则的四种写法**（都在定义里，草稿发布前编译校验，编不过不能发布）：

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

**表达式语言**（验证规则表达式，CEL 的小子集，服务端自写解析器、无 eval）：字面量、属性名、`this` / `old`（更新前的值，用于「调整超过 20%」：`abs(daily_budget - old.daily_budget) / old.daily_budget > 0.2`）、`== != < <= > >=`、`&& || !`、`+ - * /`、`in [...]`、函数 `len lower contains startsWith now() today() daysBetween(a,b) coalesce(a,b) abs`、一跳聚合 `count / sum / min / max / exists(link.<关系名>[, 属性][, 条件])`。不能写循环、不能调外部、不能跨两跳。同一份 AST 既在 JS 里对单个对象求值（写入、动作），也能编成三种数据库的 SQL 做全量检查（发布前对已存数据跑一遍，§1.9）。

取值规则（JS 与 SQL 一致，`shared/ontology/expr.ts` / `server/ontology/expr-sql.ts`）：`== !=` 对 null 安全（`null == null` 为真）；`< <= > >=` 有一边是 null 时为假；null 参与 `+ - * /` 结果是 null，除数为 0 结果也是 null；只有 `true` 算真。聚合的属性和条件里，裸属性名指关系对端的对象，`this.x` 仍指当前对象。`today()` 按调用方给的时区取日期。

**严重程度**：`error`（拒绝写入 / 阻止动作）或 `warn`（允许，记一条违反）。

**在哪里生效**：

| 写入来源 | error | warn |
|---|---|---|
| 团队维护（资产库、内部动作、应用） | 拒绝，错误写明哪条验证规则、哪个值 | 写入，记违反，界面提示 |
| 同步 | **不拒绝**——来源是现实，拒绝只会让本体和现实脱节。写入并记违反（`onto_violations`），同步记录里计数；类型转换失败的记录才进隔离区（§2.2） | 同上 |
| 动作执行前 | 阻止，预览卡上写原因；Agent 拿到原因 | 预览卡上标出，人确认时看得到 |

另有一种**动作验证规则**：`approval.when`（§1.6），满足条件时这次动作必须经人确认，自动运行与免确认名单都不能跳过。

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
      "description": "Shopify 实付收入 ÷ 广告花费；收入按 Shopify 订单的末次访问 UTM 归到活动（平台自报并列）",
      "type": "ratio",                                   // simple | ratio | derived
      "numerator": "revenue", "denominator": "spend",
      "dimensions": ["campaign.platform", "campaign", "marketing_initiative", "date"],   // 允许的分组；可以经 many_to_one / 关系走最多两跳
      "grains": ["day", "week", "month"],                // 允许的时间粒度
      "timezone": "Asia/Shanghai",
      "currency": "CNY",
      "attribution": { "path": "order.attributed_campaign", "model": "last_visit_utm", "unattributed": "show" },  // 跨源时怎么把分子和分母连到同一维度；默认 Shopify customerJourneySummary.lastVisit 的 UTM，不做多触点；未归因单独成一行并显示占比
      "perspective": "ours",                             // ours：自有口径；platform：平台自报口径
      "counterpart": "platform_roas",                    // 对照指标（可选），结果里一并返回
      "format": "ratio"                                  // number | currency | percent | ratio
    }
  ]
}
```

- `simple` = 一个度量；`ratio` = 两个度量相除（分母为 0 时结果为空，不是 0）；`derived` = 指标之间的四则运算（表达式语言同 §1.4，只能引用指标名）。
- `filter` 用验证规则表达式语言；时间维度默认是对象的 `timeProperty`，可在度量上覆盖。
- **版本**：每个指标有自己的 `version`（从 1 起）。发布时，口径相关字段（度量、公式、过滤、归因、时区、币种、维度路径）有变化的指标 `version + 1`；只改标题、说明、同义词不加。指标的引用写法 `roas@3`（公共本体）/ `big_promo.roas@1`（场景），结果里同时带所属本体、本体版本 `v` 与 `definitionHash`。
- **场景里的同名指标**：复用（`reuse`）或显式声明场景口径（`overrides` + `reason`），见 §1.1.2 第 2 条。
- **同一个本体里的多个口径**（「ROAS（老板版）」「ROAS（投放版）」，§9 Q18）：允许，但必须显式声明 `variantOf: "roas"` + `variantLabel` + `reason`；名字不同（`roas_boss`），标题带标签；没写 `variantOf` 的同义重复被 lint 拦下。Agent 默认用主口径，提到标签（「老板版」）时才用变体；卡片出处写明标签。
- **可计算性**：服务端在发布时检查每个指标能在哪种模式下算（§1.8）：全部度量在同一个实时类型上（「单来源」：每条记录自带分子和分母；同一类型的多个来源——Meta、Google Ads——把记录并起来算，不做跨来源连接，结果标「实时 · 含 Meta、Google Ads」，只有一个来源时写「只含 Meta」）→ 可以实时算；度量落在不同类型上（跨来源）→ 需要相关类型已落盘（stored）；否则标「暂不可算」并写原因（发布不拦，Agent 看得到原因）。P0 的原因有三种：「需要先同意存储数据（P1 提供）」（带归因、跨类型、落盘）、「引用的度量不存在」、「有来源没有映射需要的属性」；团队维护（native）类型上的指标按已存对象算，可算。
- **跨对象的比率（走查 11 严重 1）**：`ratio` 的分子、分母可以在两个类型上，条件是这两个类型之间有一条**直接的关系**（外键或手动关联）。例子：「人均订单金额 = 订单金额 ÷ 该等级在会员表里的全部人数」——分子 `{ on: "积分流水", agg: "sum", property: "order_amount" }`，分母 `{ on: "会员", agg: "count" }`，维度 `member.level`。计算时两边各算一遍、按**同一个维度名**的分组值对齐：分子一侧 `member.level` 沿关系取会员的等级，分母一侧它就是会员自己的属性（维度写类型本身 `member` 时，分母一侧按每个会员拆）；对象按 `_oid` 对齐、属性按值对齐。分母那边有、分子没有的组照样列出（分子按 0）。**期间只切分子**：分母一侧的度量没写 `time` 时不按期间切（它是「现在有多少」，例如该等级的全部会员）；要按注册日期切就在度量上写 `time`。分组、筛选只能用两边都对得齐的维度，对不齐时报错并列出能用的维度。两个类型之间没有关系、或 `derived` 引用的指标落在不同类型上，仍是「暂不可算」，原因写「先建一条关系，或在同一个对象上按人去重计数」；这种选项不能在选择题里标成推荐。
- **度量写错要报错（走查 11 严重 1）**：试算与计算时，度量的 `property` 必须在 `on` 的类型上，`filter` 只能用这个类型的属性和一跳关系；写错（例如属性不存在、把关系名当属性写成 `关系 != null`）返回 400 `bad_measure`，写明能用的属性与写法，不再悄悄算成 0。「关联到了 / 没有关联到」另一类对象写 `exists(link.关系)` / `!exists(link.关系)`（关系的全名、去掉场景前缀的短名都认；外键指向的对象不存在 = 没关联到）。「排除对不上会员名单的流水」要写成 `exists(link.…)`，不要把当前对不上的编号写死成 `!(member_no in [...])`——新来的对不上的流水不会被排除。
- **对不上的那一组（走查 11 一般 5）**：按关系那头分组时，对不上的记录（外键指向的对象不存在、没有关联）单独一组「（未关联到会员）」，结果的 `warnings` 写明「它们不属于任何会员，不是某个会员的属性为空」；属性值真为空的会员仍是空值那一组。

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
  "effects": [{ "set": { "daily_budget": "{{params.daily_budget}}" } }],   // 成功后对本体对象的写回（标「待同步校正」，下次同步以来源为准）
  "preconditions": ["status == 'active'"],
  "approval": { "when": "abs(params.daily_budget - object.daily_budget) / object.daily_budget > 0.2", "note": "预算调整超过 20%" },
  "preview": "inherit"                       // integration：沿用集成动作的预览声明；internal：自动生成前后对比
}
```

- **内部动作**（`kind: internal`）：只能改 `origin: native` 的类型——`create` / `update` / `delete`（软删）对象、`link` / `unlink` 手动关联。例：「新建营销活动」「把这 14 个广告活动归到双 11」。
- **执行顺序**（每一步失败都把原因交给 Agent 与界面）：
  1. 读对象最新值（stored 类型读对象；live 类型实时取一次）；
  2. 参数按 schema 校验；求 `preconditions` 与相关验证规则（状态流转、对象级、跨对象），把 `effects` 应用到一份副本上检查 error 验证规则；
  3. 生成预览：集成动作沿用 `ToolContext.previews` 与 lookups；内部动作生成 `diff` 预览（改了哪些属性、前后值、加 / 去哪些关系）；违反 warn 的验证规则标在预览上；
  4. 确认：动作一律需要确认（Agent 侧走现有审批钩子与「修改后执行」，改过的参数回到第 2 步重查）；`approval.when` 为真时这次**强制确认**——会话是自动运行、Agent 开了自动运行、工具在免确认名单里都不跳过，确认卡上写 `note`；
  5. 执行：集成动作经 `callIntegration`，**以运行者的凭据**；内部动作在一个事务里写对象、关系、版本记录；
  6. 写回 `effects`（集成动作成功后），记审计 `ontology.action`，对象版本 +1，`_origin = action`。
- 「由运行者以外的人审批」（例如负责人）P0 / P1 不做，见 §9 Q8。

### 1.7 对象存储（三种数据库）

#### 1.7.1 表

全部是一份迁移、运行时不做 DDL（与应用数据表 D1 同一原则）。所有表的第一列索引都是 `workspaceId`，查询一律带它。

| 表 | 主要列 | 索引 |
|---|---|---|
| `onto_objects` | `id`（`_oid`，由 `(workspaceId, type, key)` 确定性生成：`o` + sha256 前 20 位 base32；live 对象用同一算法，所以手动关联可以指向 live 对象，类型从 live 改成 stored 后 id 不变；ID 映射合并时保留先建的那个 id）、`workspaceId`、`ontologyId`（定义这个类型的本体：公共本体或场景）、`type`（VARCHAR 80，含场景前缀）、`key`（主键规范串，VARCHAR 255；超长时存 sha256）、`value`（非 PII 属性的 JSON）、`sealed`（加密的 `personal` 原值，可空）、`valueHash`、`origin`、`sources`（JSON：`[{ source, externalId, fetchedAt }]`）、`version`、`createdAt` / `updatedAt` / `sourceUpdatedAt` / `syncedAt`、`createdBy` / `updatedBy`、`deletedAt`、`deletedReason`、`expiresAt`、槽位 `t1..t6`（VARCHAR 255，二进制排序）、`n1..n4`（DOUBLE）、`d1, d2`（BIGINT 毫秒）、`u1, u2`（唯一） | 唯一 `(workspaceId, type, key)`；`(workspaceId, type, t1)`…`(workspaceId, type, d2)`；`(workspaceId, type, updatedAt)`；唯一 `(workspaceId, type, u1)` / `u2`；`(workspaceId, expiresAt)` |
| `onto_links` | `id`、`workspaceId`、`ontologyId`（定义这条关系的本体）、`link`（关系名，场景关系带前缀）、`fromId`、`toId`、`basis`、`evidence`（JSON）、`createdAt`、`createdBy`、`deletedAt` | 唯一 `(workspaceId, link, fromId, toId)`；`(workspaceId, link, toId)` |
| `onto_extensions` | 场景对公共本体对象的扩展值：`workspaceId`、`ontologyId`（场景）、`objectId`（公共本体对象）、`value`（扩展属性 JSON）、`version`、`updatedAt`、`updatedBy`、槽位 `t1..t3`、`n1..n2` | 唯一 `(workspaceId, ontologyId, objectId)`；`(workspaceId, ontologyId, t1)` … |
| `onto_identities` | `workspaceId`、`type`、`namespace`（如 `meta:campaign`、`email_sha256`、`utm_campaign`、`shopify:order`）、`value`（规范化或哈希后）、`objectId`、`rule`、`createdAt` | 唯一 `(workspaceId, type, namespace, value)`；`(workspaceId, objectId)` |
| `onto_object_versions` | `objectId`、`workspaceId`、`version`、`diff`（JSON，PII 只记「已改」）、`origin`、`by`、`at` | `(workspaceId, objectId, version)` |
| `onto_violations` | `workspaceId`、`constraint`、`objectId`、`detail`、`firstSeenAt`、`resolvedAt` | `(workspaceId, constraint, resolvedAt)` |
| `onto_sync_states` / `onto_sync_runs` | 每个来源一行的游标、计划、状态；每次同步一行的计数与错误 | 见 §2.2 |
| `onto_quarantine` | 转换失败的来源记录（脱敏后的原始片段、原因），7 天后清 | `(workspaceId, source, createdAt)` |
| `onto_consents` | 存储同意的每个版本（§2.1） | `(workspaceId, version)` |
| `onto_suppressions` | 个人删除后不再同步的标识哈希 | 唯一 `(workspaceId, namespace, value)` |
| `asset_ontologies` / `onto_versions` | 定义（`layer`、`slug`、草稿 / 已发布、设置、`uses`）/ 每个本体已发布版本的不可变快照（`ontologyId, v`） | 唯一 `(workspaceId, slug)`；`layer = core` 每个工作空间一行（应用层保证 + 唯一索引 `(workspaceId, coreMarker)`，公共本体行 `coreMarker = 1`、场景为 NULL） |

#### 1.7.2 槽位与查询

- 扩展值单独一张表的原因：公共本体对象归公共本体管，场景不能改公共本体行；删场景时扩展值整批删掉，不碰公共本体数据；每个场景的扩展互不可见（P1 的权限，§6.1）。查询公共类型时按 Agent / 页面所在的场景把 `onto_extensions` 左连进来，扩展属性和公共属性一起出现在结果里。一次查询只左连一个场景，扩展属性名又不允许与公共属性同名（发布校验），所以结果里的扩展属性名不带场景前缀，与场景验证规则里的写法一致（实现：`server/ontology/target.ts`）。

- 与应用数据表同一套机制（[app-tables §3](2026-10-09-app-tables-design.md)）：每个对象类型发布时给 `index` / `unique` / 主键之外的常用列分配槽位；文本槽二进制排序（pg `COLLATE "C"`、mysql `utf8mb4_bin`）、数值槽 DOUBLE、时间槽用 BIGINT 毫秒（指标按天 / 周 / 月分桶在三种数据库上用同一套整数运算 + 时区偏移表，避免各库日期函数不一致）。
- 每个类型最多 6 个文本、4 个数值、2 个时间、2 个唯一槽位；event 类型的 `timeProperty` 固定占 `d1`。没有槽位的属性用三种数据库各自的 JSON 函数过滤（同应用数据表 §3.2）。
- `contact` 类属性只以哈希形式存在 `onto_identities`（及需要时的一个文本槽），`value` 里没有它。
- 查询编译器复用 `server/engine/tables/query.ts` 的 where / sort / 游标 / 聚合写法，扩展两点：沿关系 join（`onto_links` 自连，最多 3 跳）与按时间槽分桶。

#### 1.7.3 写入、版本与删除

- **写入**按批（≤ 500 个）在事务里 upsert：TypeORM `upsert`（pg / sqlite `ON CONFLICT`，mysql `ON DUPLICATE KEY UPDATE`），`valueHash` 没变的跳过——不加版本、不改 `updatedAt`，同步不制造假变更。
- **版本**：每次实际变更 `version + 1`。`onto_object_versions` 记 native 类型与动作写入的全部变更（这些是 Kumi 是事实源的数据，要能追溯）；同步类只记最近 5 次（来源才是历史的主人，全记会撑爆存储）。
- **乐观并发**：内部动作、资产库编辑带 `expectedVersion`，不一致 409 `conflict`。
- **软删除**：来源删了（`deletes` 检出）、人删、对象类型下线 → 写 `deletedAt` 与原因，查询默认看不到；关系一并软删。**彻底删除**由保留期任务（`server/engine/retention.ts` 同一个循环）执行：软删 30 天后、`expiresAt` 到期、撤回同意、个人删除请求（后两种不等 30 天，§6.4）。
- **出处与更新时间**：每个对象带 `sources`（哪个来源、外部 ID、取到的时间）、`_sourceUpdatedAt`（来源里的更新时间）、`_syncedAt`；界面和工具结果都给「数据截至」。

#### 1.7.4 容量（超出单张数据表的上限）

- 不按「表」限行数：一个工作空间所有类型共享 `onto_objects`，靠 `(workspaceId, type, …)` 复合索引隔开。配额按工作空间：`ONTOLOGY_MAX_OBJECTS`（默认 2,000,000）、`ONTOLOGY_MAX_LINKS`（默认 4,000,000）、单个对象 `value` ≤ 16 KB；到 90% 通知所有者，到上限同步暂停（不丢已有数据）。默认值上线定价时再按套餐定（记进 LAUNCH-CHECKLIST）。
- 量级估算（中小团队）：3 个广告平台 × 300 个广告 × 400 天的每日花费 ≈ 36 万；订单 10 万 / 年；客户 5 万。默认配额够两年。
- 大的 event 类型（每日花费、会话汇总）用 `d1` 索引范围扫描；聚合在 5 万到 50 万行量级上是百毫秒到秒级。超过的情况（P2）：按天预聚合表 `onto_rollups`，或 pg 按 `workspaceId` 哈希分区——到时候按实测数据再定，不在 P0 / P1 做。
- sqlite（单实例默认）同样能跑，适合试用与小客户；正式多租户用 pg / mysql（与现有部署建议一致）。

### 1.8 两种模式：实时（live）与落盘（stored）

每个对象类型的 `storage` 决定对象从哪里来：

| | live | stored |
|---|---|---|
| 对象在哪 | 每次查询时调来源的读动作，用完即丢 | `onto_objects` / `onto_links` |
| 前提 | 无 | 存储同意覆盖这个类型（§2.1）；`origin: native` 且没有 `personal` / `contact` 属性的类型不需要确认（§9 Q2） |
| 凭据 | 运行者自己的 | 同步账号（§2.2） |
| 查询 | 筛选能下推的下推（`filters`），其余在内存里过滤；交互式每次最多 1,000 条（多个来源平分）、20 秒；指标计算（行只进引擎）最多 20,000 条、60 秒（2026-10-14 走查：Meta insights 一页 10–20 秒，20 秒只取到第一页 100 条）。带日期的来源按日期切块**并行**取（每个来源默认 4 路，Shopify 1 路；要取不止一页时切成约 2 × 并发数块，3 天 = 按天 3 块），块里游标串行。每个来源最多调 `ceil(分到的条数 ÷ 页大小) + 块数 − 1` 次（交互式不超过 25、指标不超过 400）。超出返回 `truncated`、覆盖率与停下的原因（`deadline` 到时限 / `budget` 调用次数 / `rows` 条数）；到时限是平台慢，提示里不叫用户缩小范围 | SQL，带索引 |
| 关系遍历 | `foreign_key` 关系逐条按键取；`manual` 关系（存在 `onto_links`，可以指向 live 对象的 `_oid`）先查关系再按键取；每步 ≤ 50 个、1 跳 | 任意关系，最多 3 跳 |
| 指标 | 只算所有度量在**同一个对象类型**上的指标（同一类型的多个来源把记录并起来，不跨来源连接），内存聚合；分组维度可以经 `manual` 关系落到 native 类型上（例如按营销活动分组 Meta 花费） | 任意（含跨源与归因） |
| 验证规则 | 动作执行前对取到的对象检查 | 写入时 + 动作前 + 发布前全量 |
| 结果里 | `mode: "live"`、`fetchedAt`、`truncated` | `mode: "stored"`、`asOf`（最近一次成功同步） |

**live 的细节**（P0 实现，`server/ontology/live.ts` / `metrics.ts`）：
- 来源映射里的常量（`platform: { const: "meta" }`）对不上筛选时，这个来源不调用（筛 Meta 时不调 Google Ads）；只支持 `in` 的下推会把 `eq` 包成数组。
- 带时刻的时间属性（Shopify `createdAt`）下推日期时两边各放宽一天，再按指标时区在内存里精确过滤；平台按天报的日期原样当当地日期。
- 一个来源失败（缺集成、没连接、401 / 429 / 5xx、自动拆到单日并减小页大小后单次响应仍过大、缺设置）只记在这个来源上，并给出下一步（到「集成构建」建、去连接、让集成构建助手改、去填设置、稍后重试）；结果标「实时 · 只含」实际取到数据的来源。全部失败才整次失败。
- 个人信息属性只能按完整值筛选（`eq` / `in` / `empty`），不能 `contains` 之类地试探。
- 指标维度可以经两跳走到团队维护的类型：外键出方向直接从键算 `_oid`，手动关联查 `onto_links`；没关联的记录单独一行「（未关联）」。按营销活动筛选时先查关系、取广告活动的键，换成对每日花费的 `campaign_id in [...]` 下推；有活动取不到键就不下推（以免漏掉）。
- 金额类度量在类型有 `currency` 属性时按每条记录的币种算（数据包要把账户币种映射到 `currency`）；出现多个币种按币种分行，不出跨币种合计。
- derived 指标引用的指标落在不同类型上（例如花费 ÷ 订单数）= 跨来源，和我方 ROAS 一样「暂不可算：需要先同意存储数据（P1 提供）」，发布时就标出。

**同意前就是 live 模式**：没有存储同意时，所有 `origin: source` 的类型都按 live 运行——不建对象、不缓存、不同步。查询结果和今天的集成工具一样进入会话记录（那是会话内容，不是本体存储）；为了不让个人信息借会话记录落盘，live 结果里的 `contact` / `personal` 属性**默认打码**（邮箱 `a***@example.com`、手机只留后 4 位），见 §9 Q3。

**上传导入的个人信息（P0 已做，计划 §F.2 / M2-10，用户裁定「客户确认后可存」）**：团队维护的类型可以有 `contact` / `personal` 属性，前提是工作空间所有者同意保存——同意记在 `onto_consents`（`scope.kind`：`upload_import` 是一次上传导入，写明文件、列、行数；`type` 是发布前对类型的同意），没撤回的同意覆盖的属性，`classifyChange` 不再归 owner（仍必须评审）、发布不再拒绝。含个人信息的上传导入要所有者同意：所有者自己导入时确认即同意；别人导入时挂起并通知所有者。已经被同意覆盖的列（类型级同意或以前的导入）不再问，导入对话框写一句「已经同意过保存」，只为还没同意的列写新的同意（真实模型走查 8：同一列前后同意 3 次）。本体页「待处理」里的「同意保存」先弹出同意书（哪些列、存在哪、谁能看、Agent 只看打码值）再生效；同意或撤回后「待处理」与「管理 · 个人信息与同意」的计数立即更新。P0 的存法与 §1.2.1 的落盘规则不同：原值存在对象的 `value` 里（不哈希、不加密），**读出时一律打码**（界面、导出、Agent 工具都只看到 `a***@example.com` / `***`），版本记录不留原值；哈希与加密随 P1 的同步落盘一起做。**撤回**：按 §6.4「撤回同意 → 删除同意范围内的数据」，这些属性不再被任何同意覆盖时立即从这个类型的全部对象里清掉（属性在主键里时整条删除），其余业务数据保留，Agent 再也拿不到。看起来像个人信息、但映射到没标个人信息的属性的列，同意书里如实写明「会按原样保存、Agent 能看到原值」。

### 1.9 定义的变更与发布检查

发布时（人点「发布」，或 §3.7 的自动应用）对已存对象做检查，规则沿用应用数据表 §5：

| 变更 | 处理 |
|---|---|
| 加类型、加可选属性、加关系、加指标、加动作、加同义词 / 说明 | 自动 |
| 改属性类型、加必填、加唯一、收紧 options / 范围 | 能转换且已有数据都合法 → 自动；否则拒绝发布，写明哪个类型、哪个属性、多少对象不合法 |
| 加 / 改 error 验证规则 | 对已存对象全量跑一遍（SQL）；有违反时**不拒绝**，发布确认框写「N 个对象违反，发布后它们不能再被修改，直到改正」，并列进违反清单 |
| 去掉属性 | 停用（数据保留、不返回，同名加回来恢复） |
| 去掉类型 | 确认框写明对象数，发布后对象软删，30 天后彻底删除 |
| 改主键 | 拒绝（建一个新类型） |
| 存储从 live 改成 stored | 需要存储同意已覆盖它；发布后触发第一次全量同步 |
| 存储从 stored 改成 live | 已存对象按「撤回」流程删除（§6.4） |

公共本体发布的额外检查：去掉或改坏了某个场景用到的公共类型、属性、关系、指标 → 拒绝，列出受影响的场景与引用处（先让场景改、或一起改）。场景发布的额外检查：引用的公共类型存在；同名指标已复用或显式声明；扩展属性名不与公共属性同名；没有改公共本体定义的变更混在里面（这类变更要拆成公共本体变更）。拆分前先按字段合并（没写的字段 = 不改）：和公共本体一样的条目不算变更、直接丢掉；新增（add）撞上公共本体已有而内容不同的退回给构建助手，不会悄悄变成「修改公共本体」（走查 12 N4）。

不能发布的情况：来源集成没发布或还没连接；表达式编不过；指标引用不存在的度量 / 维度；`sensitive` 属性；stored 类型没有同意覆盖；构建助手提出的、标了「必须评审」的条目没有通过（§3.8）；**公共本体**的能力问题可答率 < 80% 或公共指标对账超出容差（§3.2；场景只警告）。

---

## 2. 数据接入

### 2.1 存储同意

**范围**：存储同意是工作空间级的，在公共本体里管理，一份同意覆盖公共本体的全部类型和各场景里含个人信息的团队维护类型；新建场景不需要另签，除非它加了含个人信息的类型（属于扩大范围）。

**谁**：只有工作空间所有者能同意、修改、撤回。其他人在公共本体页看到「还没有同意存储，现在只实时查询」+「请所有者同意」（站内通知，未读期间不重复发）。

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
- 构建助手或自动维护**永远不能**扩大同意范围，只能在公共本体页上挂「需要所有者同意」。

### 2.2 增量同步

#### 2.2.1 平台能力：定时任务

同步、漂移检查、保留期删除，以及以后的「定时运行 Agent」（调研场景 C）都要定时执行，做成通用能力 `server/engine/scheduler.ts`，第一个使用者是本体同步：

- 表 `scheduled_jobs`（`id`、`workspaceId`、`kind`、`target`、`schedule`（`hourly` / `daily@HH:mm` + 时区 / `every:N分钟`，最短 15 分钟）、`nextRunAt`、`claimedBy`、`heartbeatAt`、`attempts`、`pausedAt`、`lastError`）。
- 认领沿用评估队列的做法（`eval_results`）：各实例按条件更新认领 `nextRunAt <= now AND (claimedBy IS NULL OR heartbeatAt 过期)`，心跳过期的重新排队，多实例安全；每个实例并发上限 `SCHEDULER_CONCURRENCY`（默认 2）。
- 系统身份运行（`ctx.system`），但每个任务只能用它登记时指定的凭据（同步账号），不能读别的。

#### 2.2.2 一次同步怎么跑

1. 读 `onto_sync_states` 的游标；按 `incremental` 拼参数（例如 `updated_since = 游标 − lookbackDays`）；广告花费类默认 `lookbackDays: 3`（平台会回补前几天的数）。
2. 按 `page` 翻页调读动作。同步走 `callIntegration` 的同一条通道（凭据、OAuth 刷新、`safeFetch`、脱敏），但响应上限单独放宽到 `ONTOLOGY_SYNC_MAX_RESPONSE`（默认 5 MB），因为结果不进模型上下文。
3. 每页按 `map` 转成对象：类型转换失败 → 进 `onto_quarantine`；在 `onto_suppressions` 里的个人 → 跳过；其余批量 upsert、更新外键关系、跑 ID 映射规则（§2.3）、检查验证规则记违反。
4. 全部成功才推进游标（失败从上一个游标重来，upsert 天然幂等）。
5. `deletes: full_scan` 的来源每周做一次全量比对：这次没出现、上次出现过的对象软删（`source_deleted`）。
6. 写 `onto_sync_runs`：开始 / 结束、拉取 / 新增 / 更新 / 未变 / 删除 / 隔离 / 违反计数、调用次数、游标前后、错误。

#### 2.2.3 限额与错误

- 每个集成同一时间只跑一个同步；两次调用间隔 ≥ `minIntervalMs`（来源绑定上可设，默认 200 ms）；遵守 429 / 503 的 `Retry-After`，否则指数退避（1 s 起，最多 5 次）；每次同步最多 `maxCalls`（默认 2,000）次调用，用完就停、下次从游标接着来。
- 错误分类：
  - **凭据失效 / 需要重新授权** → 暂停这个来源的同步，通知同步账号本人与所有者；
  - **400 / 404**（多半是定义或平台 API 变了）→ 失败，交给漂移检查（§3.7）出修改提议；
  - **超时、5xx、网络** → 按计划下次重试；
  - 连续 3 次失败 → 暂停并通知所有者。
- 公共本体页「同步」页签显示每个来源的状态、上次 / 下次时间、计数、最近错误，可以「立即同步」「暂停」「恢复」。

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
  { "name": "order_campaign_by_last_visit_utm", "link": "order_attributed_campaign", "match": { "from": "last_visit_utm_id", "to": "campaign.external_id", "fallback": { "from": "last_visit_utm_campaign", "to": "campaign.utm_campaign" } }, "normalize": "lower_trim" },
  { "name": "order_by_number", "type": "order", "namespace": "order_no", "from": [{ "source": "shopify_orders", "path": "/name" }, { "source": "ga4_purchases", "path": "/transactionId" }], "normalize": "trim" }
]
```

- **规范化**：`email`（去空白、小写，存为 `email_sha256_basic`；另存一个 `email_sha256_google`——只对 gmail.com / googlemail.com 再去掉点和 `+` 后缀，用于对接 Google 增强转化，**不**用于合并；对非 Gmail 域名去点会误合并）、`phone`（E.164）、`lower_trim`、`trim`、`url_param:<名>`（从落地页 URL 里取 UTM / gclid / fbclid）。哈希是 `sha256(工作空间盐 + 值)`，盐存在工作空间密钥里，不同工作空间的哈希对不上。
- **屏蔽与上限**：屏蔽 `test@`、`example.com`、内部员工域名、空值、`-1` 这类值；每个人最多 3 个邮箱、2 个手机，超过就不再合并并记违反——防止「超级簇」。活动键优先用平台 ID（`utm_id={{campaign.id}}`），名字只作后备。不用 GA4 `user_pseudo_id` 当人。
- **合并**（`merge: true`）：同一个类型的两条来源记录在同一个 namespace 上值相同 → 同一个对象（`onto_identities` 唯一约束保证并发下也只有一个）。一条记录同时命中两个已有对象 → **不自动合并**，记一条「身份冲突」（`onto_violations`，验证规则名 `identity_conflict`），在公共本体页列出，由人处理（合并 / 保持分开）。
- **关系规则**（`link` + `match`）：在同步写入后对新增 / 变化的对象跑，建关系并记 `evidence`；规则改了 → 重新计算这条规则建的全部关系（后台任务）。
- **可撤销**：每个对象的 `sources` 与 `onto_identities.rule` 记着它是怎么合起来的；「拆开」把某个来源记录拆成新对象、关系按规则重算。
- **UTM 规范检查**：映射质量取决于团队的 UTM 命名。公共本体页「关系」里每条规则显示命中率（例如「订单 → 广告活动：已对上 62%」），并列出对不上的高频值，便于修正命名或加人工映射。

### 2.4 实时查询

见 §1.8。补充：
- live 查询在服务端做，模型拿到的是本体形状的结果（属性名、关系名），不是来源的原始 JSON；
- 同一次运行里同参数的 live 查询按 loop-guard 的 `remote` 只读工具处理（提醒收尾后才复用）；
- live 指标的结果标「实时 · 只含 {来源}」，卡片上照样显示口径版本。

### 2.5 平台数据包（首批）

**数据包**是 Kumi 预置并长期维护的产品资产（§9 Q13），每个平台一份**确定性规格**（服务端代码 / 数据，不靠 LLM）：平台对象 → 公共本体对象类型、字段 → 属性（含单位换算，例如 Google `cost_micros ÷ 1e6`）、主键、关系键、需要的读动作与 OAuth 权限、样本校验（字段在不在、类型对不对）、已知陷阱、回补窗口、适用的 API 版本。映射目标一律是**公共本体**。同时附带：集成定义草稿（动作、分页、预览；凭据由用户填）、营销起步模板里对应的指标默认值与决定项、构建助手的参考文档（解释陷阱，[构建调研 §5.6](../../research/2026-10-10-ontology-construction.md)）。

| 数据包 | 进公共本体的对象 | 理由 |
|---|---|---|
| **Meta 广告** | 广告账户、广告活动、广告组、广告、素材、每日投放事实 | 中小团队花费占比最高的平台之一；层级是投放侧的标准形状 |
| **Google Ads** | 同上（GAQL） | 与 Meta 合起来覆盖大部分花费；developer token 用现有「额外密钥请求头」 |
| **Shopify** | 订单、订单行、商品、SKU、客户（只存哈希）、退款 | 收入、订单、新客的分子都在这里；`customerJourneySummary.lastVisit.utmParameters` 是我方归因的依据 |
| **GA4** | 落地页、会话汇总（日 × 来源 × 媒介 × 活动 × 落地页） | 广告与订单之间的桥；收入只作旁证（以 Shopify 为准） |
| **HubSpot** | 联系人（=人，哈希）、公司、交易、生命周期阶段 | B2B 线索团队的客户与管道；首次来源连到渠道 / 活动 |

第二批：TikTok、Klaviyo、Salesforce、巨量引擎、Ptengine（自家产品）。

- 前四个合起来是 DTC 团队「花费 → 访问 → 订单」的最小闭环，P0 做；HubSpot 覆盖 B2B 团队，P1c 做（§7）。
- **P0 的每日花费是「活动 × 日」粒度**：`ad_spend_daily` 主键 `[platform, campaign_id, spend_date]`（日期属性叫 `spend_date`，`date` 含义不明被 lint 拦下），广告组 / 广告级放到 P1。数据包只引用标准读动作名（`shared/ontology/standard-actions.ts`），用 JSON Pointer 把平台原始响应映射到公共属性。
- **维护**：数据包按平台 API 版本标注；至少每季度按官方文档核一次（Google Ads 2026 年起每月发版、每个大版本只活 1 年；Meta 约 4 个月一版，且删过的归因窗口会静默返回空数据）；对账突变报警（§3.4 第 11 步）。这项维护算进产品路线图，不是一次性工作。
- 数据包落地前，调研 §5.6 列出的未核实项（Meta `url_tags` 的位置、Shopify 新归因字段等）逐条按官方文档核实。
- **P0 实现（2026-10-11，计划 M2-2）**：代码在 `server/ontology/packs/`，维护节奏见 [ARCHITECTURE.md](../../ARCHITECTURE.md)「平台数据包」。P0 进公共本体的类型（全部实时查询）：
  - Meta 广告与 Google Ads：广告账户 `ad_account`、广告活动 `campaign`、每日广告花费 `ad_spend_daily`（活动 × 日）；指标花费、曝光、点击、转化数 / 转化价值 / ROAS / 单次转化成本（平台口径）、单次点击成本、点击率。两个包的类型同名同形，合并后一个类型两个来源。广告组 / 广告 / 素材放到 P1。
  - Shopify：店铺 `shop`、订单 `order`（金额、测试 / 取消标记、第几单、末次访问 UTM，邮箱为联系方式）、客户 `customer`；指标订单数、订单金额、客单价、新客首单数、新客数、复购客户数、新客复购率（有效订单不含测试单和已取消的单）。订单行、商品、退款放到 P1。
  - GA4：每日访问 `session_daily`（日期 × 来源 / 媒介 × 活动名称，来源和媒介另拆两列）、每日落地页访问 `landing_page_daily`（日期 × 落地页）。主键最多 3 个属性，所以不在一张表里同时按来源、媒介、活动编号、活动名称、落地页五个维度切；活动编号（跨源归因用）放到 P1。
  - 缺集成、缺动作时给结构化的下一步：没有集成 → 打开集成构建助手新建（预填平台与标准读动作）；集成已有只少动作 → 让集成构建助手给这个集成补上（`add_actions`），不另建集成。

---

## 3. 构建

依据：[本体构建调研](../../research/2026-10-10-ontology-construction.md)。

### 3.1 策略

**模板优先 → 按团队常问的问题裁剪 → 用数据验证 → 人只拍口径 / 身份规则 / 活动与渠道划分 / 范围与存储同意 → 用量驱动生长。**

- **模板优先**：营销的平台数据模型是公开且稳定的，结构由 Kumi 预置的「营销起步模板」（约 20 个对象类型、20 多个公共指标、5 条身份规则，调研 §5）和数据包（§2.5）一次性承担，不让模型从原始数据「发现」结构（LLM 抽非层级关系的 F1 只有 0.08–0.63，调研 §0.2）。
- **问题裁剪**：团队最常问的问题决定用模板的哪一部分（最小可用本体：DTC 与 B2B 两种裁剪，调研 §4.2）。
- **数据验证**：数据只用来验证——覆盖率、验证规则、与平台报表对账——不用来发明结构。
- **人只做四类决定**：口径、身份规则、划分（跨平台营销活动分组、渠道分类）、范围与存储同意。对象和字段由模板与代码自动搞定。
- **第二个输入来源是团队的周报**：上传的周报 / 投放表用于反推口径（哪一列对应哪个指标、按哪种基数算得上），作为选择题的推荐依据。
- **用量生长**：答不了的问题、被纠正的回答、`resolve_entity` 没解析出来的叫法，变成改进提议（第 11 步）。

**P0 实现（计划 M2-8，`server/ontology/templates/`）**：两个模板 DTC 电商 / B2B。模板 = 已就绪平台的数据包 + 模板自己的部分（营销活动、它和广告活动的手动关系与「最多 200 个」验证规则、改预算动作、报表时区 / 币种不换算 / 回补窗口 / 平台口径与自有口径并列的说明、净销售额、自有口径 ROAS（暂不可算）；B2B 另有团队维护的公司与交易，HubSpot 数据包随后提供）+ 12 道营销人员口吻的基准问题 + 场景「大促复盘」（目标类型，复用平台口径 ROAS）。没就绪的平台不放进公共本体（集成不存在时发布检查会拦），缺的部分在概览「数据接入」里按「接上后能多回答几道题」排序、给直达按钮；接上后「再套一次模板」只补那个平台。订单数、订单金额、净销售额统一不含测试单和取消单，和数据包的对账同一个口径。一键起步在模板对话框里完成（选模板 → 每个平台的接入情况与一步就能完成的按钮 → 就地点选账户、预填时区币种 → 起步），之后两条路：检查并发布，或交给本体构建助手继续。

这条路线在学术上叫 middle-out，与 eXtreme Design「能力问题当单元测试」、Snowflake / Databricks「从 10–20 道问题起步、过 80% 再给业务用」一致（调研 §4.1）。

### 3.1.1 没有模板时：从零搭建（计划 M2-11，用户追加要求）

用户原话：「如果场景没有对应的模板，我也可以构建本体么，必须可以啊，通过构建助手驱动」。模板只覆盖「投广告 + 店铺 / 线索」；达人营销、私域社群、线下门店活动、小红书 / 抖音这类没有数据包的平台、内部 CRM 由构建助手**从用户自己的数据长出来**。和 §3.1「不让模型从原始数据发现结构」的取舍：结构不是模型猜的，而是确定性代码按一份具体的数据（一张表、一个读动作的一页样本）逐列给出，每个判断带依据，由人确认；范围按第 1 步的问题裁剪（先长出回答必需的 2–4 个类型）。

- **分路**：技能开头判断有没有合适的模板，没有就走从零搭建；两条路可以混用（模板覆盖的平台套数据包，其余从零长出）。助手第一句话说清 7 步怎么走，然后马上出第 1 步选择题，不让用户面对空白。
- **流程**：① 访谈定范围（选择题 + 最多一个开放题：业务对象、要回答的问题、数据在哪、时区币种）；② 数据从哪来——有数据包的平台用数据包，没有数据包的平台在同一个对话里用 integration-creator 建集成和读动作（不造轮子），内部数据请用户上传或从资产库选表格；③ 长出类型（`propose_type_from_data`）；④ 按覆盖率找关系；⑤ 保存（本体变更确认卡）、所有者同意个人信息、通过、发布，然后用原来的文件导入（不用重新上传）；⑥ 从用户的问题推指标，每个口径选项用 `preview_metric` 算出数字；⑦ 基准问题、检查、确认、发布。人要做的决定仍控制在 25 个以内（达人营销的例子约 11 个）。
- **长出类型的规则**（`shared/ontology/build/grow-type.ts`，确定性）：属性类型、个人信息复用 M2-3 的画像；主键 = 没有空值、每行都不一样的单列（编号类优先，再是名称类）→ 2–3 列组合 → 自动编号（来源类型不能用）；区分每一条的列、名称列、对应别的类型的列不做成选项；有「发布 / 发生 / 下单」这类日期列（或主键不是单列）就是事件，按它算期间；敏感信息不放进来；每个类型和属性都有一句业务说明初稿，助手按业务改写。
- **关系**：新数据的每一列对已有团队维护类型的主键值算覆盖率（`scoreLinks`），≥ 50% 才提外键关系，说明里写覆盖率，对不上的归到「未关联」。
- **非标准读动作**：map 是样本里字段的 JSON Pointer 路径；分页按响应字段名与动作参数名建议（游标 / 页码 / 偏移，都看不出时只取第一页），并给出按新映射取出的样本值供核对；保存后用 `sample_source { type }` 再验一次。来源类型只能放公共本体、只实时查询。

### 3.2 什么是「可以发布」

**最小可用**：团队确认的 10–20 道**能力问题**里，至少 80% 能被 Agent 只用本体工具答出来；公共指标与平台原生报表对账在容差内（花费 ±1%，订单数 ±2%，收入写明差异来源——时区、税、退款日）；答不了的问题明确说缺什么。

- **能力问题就是评估集**（§9 Q11）：建在被构建的本体上（公共本体一套、每个场景一套），用现有评估模块跑，每道题带期望用到的对象和指标、可选的期望数值；以后每次改本体都作回归。
- **发布门槛**（§9 Q17）：**公共本体硬拦截**——不过线不能发布（Agent 调用的公共本体口径错了，所有场景一起错）；**场景只警告**——确认框写明可答率与没过的题，人可以照样发布。
- 依赖落盘才能算的问题（跨源指标、多跳关系）在没有存储同意时单列为「同意存储后可答」，不计入分母；同意后计入。

### 3.3 本体构建助手

- 第三个内置构建助手，每个工作空间一个，照 `server/integrations/assistant.ts`（`ensureOntologyAssistant`），带内置技能 `ontology-builder`：技能教流程与解释，`references/` 放营销起步模板与每个数据包的说明；数据包本身是服务端代码 / 数据。
- 入口：总览「从已连接的系统开始」（建公共本体）与「新建场景」、公共本体页 / 场景页「让助手完善」、模板。
- 助手**不能**发布、不能改存储同意与同步账号、不能执行改外部系统的写操作（UTM 只给建议，§9 Q19）；对场景提的变更里夹着改公共本体的，服务端拆成公共本体变更。

**工具**

| 工具 | 确定性 / LLM | 确认 | 输入 → 输出 |
|---|---|---|---|
| `get_ontology` | 确定性 | 免 | `{ id? }`（不给 = 公共本体）→ 草稿与已发布定义、对象数、同步状态、违反与身份冲突摘要；场景另带引用的公共类型 |
| `list_sources` | 确定性 | 免 | 已发布集成、MCP、本会话附件；按基础地址与动作指纹识别平台（meta / google_ads / ga4 / shopify / hubspot / unknown）与连接状态 |
| `sample_source` | 确定性 | 免（只读） | `{ integration, action, input }` → 一页样本（只在会话内存、打码）+ **画像**（类型、空值率、基数、唯一性、格式标签：邮箱 / URL / UTM / 点击 ID / 币种 / 时区、值域、时间跨度）。画像只存聚合统计，写进草稿的 `profiles` 字段（§9 Q15） |
| `apply_platform_pack` | 确定性 | 免 | `{ platform, integration }` → 公共本体草稿片段（对象、属性、关系、主键、默认指标）+ 校验（字段缺失、权限不足、API 版本） |
| `propose_mapping` | LLM（受限词表） | 免 | 非标字段、自定义字段、周报 / 表格列 → 模板属性或指标的候选 + 理由 + 置信度 |
| `score_links` | 确定性 | 免 | 两个字段的值重合率、格式一致性 → **覆盖率**（「近 30 天 72% 的订单带 utm_campaign，其中 85% 能对上 Meta 的广告活动」）+ 对不上的高频值 |
| `preview_metric` | 确定性 | 免 | 用草稿口径和实时读取算数字，给选择题的选项预览与对账用 |
| `ask_user`（现有） | — | — | 选择题（规则见 §3.5） |
| `create_scenario` | 确定性校验 | **要确认** | `{ name, description, uses }` → 场景草稿（负责人 = 运行者） |
| `save_ontology` | 确定性校验 | **要确认** | `{ target: core \| <场景 id>, changes }` 写草稿（照 `save_integration`）；先跑结构 lint；确认卡预览增 / 改 / 删；返回每条的分类（`classifyChange`，§3.7） |
| `run_ontology_checks` | 确定性 + 评估 | 免 | lint、覆盖率、对账、能力问题评估 → 一张结果卡（数字可 `$ref` 核对） |
| `start_review`（现有） | — | 要确认 | 把需要人定的条目按组发评审单 |

已在用的 Agent 工具 `propose_ontology_changes`（§4.3）与 `save_ontology` 写的是同一种变更集，只是没有构建专用的取样与画像工具。

### 3.4 流程（12 步）

| # | 步骤 | 谁做 | 人的决定（DTC 示例） |
|---|---|---|---|
| 0 | **新建场景先复用公共本体**：读公共本体已有的类型、关系、指标，场景需要的就引用；缺的跨场景实体或新来源提成公共本体变更（走公共本体评审），场景草稿里只放场景自己的东西。建公共本体时跳过 | 确定性（`get_ontology`）+ LLM 判断该引用什么 | 0–1 |
| 1 | **定范围**：业务形态（DTC / B2B / 两者 / 其他）、在用平台（标已连接 / 未连接，未连的给「去连接」）、报表币种与时区、最常问的 3 个问题（可选，给示例）、上传一份周报或投放表（可跳过） | LLM 问、人答（`ask_user`） | 3–5 |
| 2 | **盘点**：`list_sources` 识别平台；关键平台未连接时提示连接——可以先跑已连接的部分 | 确定性 | 0 |
| 3 | **取样与画像**：每个平台的关键读动作各取一页（订单取最近 30 天一页） | 确定性 | 0 |
| 4 | **套模板**：`apply_platform_pack`；按第 1 步裁剪最小可用本体；非标字段与周报列用 `propose_mapping` 对到属性和指标（「周报里『投产』列 = ROAS，数值与（b）口径一致」） | 代码为主、LLM 为辅 | 0–3（只问不确定的） |
| 5 | **关系与身份**：`score_links` 对模板里的每条跨源关系算覆盖率；低于 50% 的写出原因和可以直接粘贴的修复写法（「在 Meta 的 URL 参数里加 `utm_id={{campaign.id}}`」）；身份规则给模板默认（§2.3），问屏蔽哪些域名、是否用手机 | 代码打分、LLM 解释 | 3–6 |
| 6 | **口径**：按模板的决定项（收入基数、退款、测试单、新客定义、CAC、报表时区、币种、Meta 转化动作、我方归因来源）出选择题，每个选项带 `preview_metric` 算的数字，推荐项对齐周报 | LLM 起草、人选 | 6–10 |
| 7 | **营销活动与渠道划分**：对活动名归纳命名规律，提议分组**规则**（前缀 / 正则，「`2611_` 开头的 14 个活动，跨 Meta 和 Google」）而不是逐条分配；渠道分类规则同理 | LLM 提议、人确认 | 1–2 |
| 8 | **能力问题**：从周报列、第 1 步的问题和模板默认问题生成 10–20 道，每道写清要用的对象和指标；人整批勾选删改；存成这个本体的评估集 | LLM 起草、人确认 | 1 |
| 9 | **校验与对账**：`run_ontology_checks`——lint 0 错误、可答率、对账（§3.2）；不过线的列出缺什么，回到对应步骤 | 确定性 + 评估 | 0–1 |
| 10 | **评审与发布**：`save_ontology` → 评审单（口径组、身份组、划分组，可整组通过，发给有决定权的人）→ 人发布；需要落盘的类型单独引导所有者到存储同意页（§2.1），不同意就只实时 | 人 | 2 |
| 11 | **维护**（发布后）：漂移检测（§3.7）、用量反馈（答不了、被纠正、解析失败）→ 只新增的自动应用，其余进评审单；受影响的能力问题自动重跑 | 代码 + LLM 提议 | 按需 |

- **确定性代码**：平台识别、数据包、单位换算、画像、格式检测、哈希与规范化、关系打分与覆盖率、指标计算、对账、lint、可答性检查、身份合并、漂移检测。
- **LLM**：非标字段含义（只在受限词表里选）、描述与三语同义词、活动命名规律与分组规则、从周报反推口径、能力问题与选择题的措辞和推荐理由、覆盖率低的原因与修复建议、漂移的修改提议。
- 新接一个平台时只为它跑第 3–7 步，生成增量变更。

**纠正怎么回流**：会话里用户纠正口径（「ROAS 不是这么算的」）→ Agent 不写记忆，用 `propose_ontology_changes` 起草变更 → 评审 → 发布新版本 → 受影响的能力问题重跑；评审单「退回 + 批注」→ 助手按批注改草稿再提交；低分评估结果加进评估集作回归。

### 3.5 提问规则

- **永远是选择题**，不让人填「请定义 ROAS」。每个选项带**用他们自己的数据算出的数字**：「上个月按（a）实付含税 = ¥1,284,000；（b）不含税不含运费 = ¥1,102,000；（c）再扣退款 = ¥1,051,000。周报里的 ¥1,102,000 与（b）一致，推荐（b）。」
- **永远有推荐项**，写理由（「和你上传的周报一致」「和 Shopify 后台『净销售额』一致」）。
- 相关的打包成一张提问卡（收入的三个子问题一起问）；**每批不超过 10 题**，按影响排序；低影响的一批给「全部按推荐」。
- 用业务话：「这笔订单算哪个活动」「一个客户可能有几个邮箱」，不说对象类型、外键、基数。
- 可以选「先按推荐，之后再看」：记为待定，能力问题评估时标出受影响的题。
- 人会答错：高影响的决定在第 9 步用对账再核一次。

### 3.6 人工投入估算

示例：跨境 DTC 护肤品牌，营销 4 人，投 Meta（2 个账户）+ Google Ads，Shopify 一个店，GA4，每周一张 Sheets 周报（调研 §6.3）。

| 阶段 | 人工耗时 | 决定 |
|---|---|---|
| 连接集成 | 30–60 分钟（不含 Google Ads developer token 审批，可能要几个工作日） | 0 |
| 第 1 步 | 5 分钟 | 4 |
| 第 2–4 步 | 5–10 分钟（看结果） | 1 |
| 第 5 步 | 10 分钟 | 3 |
| 第 6 步 | 15–20 分钟 | 9 |
| 第 7 步 | 5 分钟 | 1 |
| 第 8 步 | 5 分钟 | 1 |
| 第 9 步 | 5 分钟 | 1 |
| 第 10 步 | 15 分钟 | 2 |
| **合计** | **约 1.5–2 小时人工，跨 1 个工作日** | **约 22 个** |

B2B 团队决定数相近（多了生命周期阶段、交易阶段、首次 / 最近来源三题，少了退款与税）。这个估算依赖数据包的质量，没经过真实用户验证——P0 验收里要实测（§7）。

### 3.7 漂移检测与自动应用

- **漂移检查**：每天一次（定时任务，P1）+ 公共本体页「检查变化」（P0 就有）；只针对公共本体的来源。检查：字段消失 / 改名 / 类型变化、新字段、新枚举值、来源报错、**对账突变**（定义没变、指标值突变——抓平台静默改语义，例如 Meta 删掉的归因窗口返回空数据）、**命名漂移**（UTM 出现 Facebook / FB / fb、新活动归不进任何营销活动）。对账偏差超过 `reconcileThreshold`（默认 5%）提醒负责人。
- **能自动应用的**（`autoApply` 开着时，直接发布新版本，不经评审）：**只新增、不改口径**——
  - 加可选属性（非 pii，名字与样本都不像个人信息）、加同义词、补空着的说明、加来源里新出现的枚举值（放宽，不收紧）、加 `foreign_key` 关系（两端类型都已存在）、按已发布的分组规则能明确判定的新活动归入营销活动；
  - 不触及：指标、验证规则（收紧或新增 error）、ID 映射、关系依据、动作、pii 分级、存储模式、存储同意范围、来源绑定的已有映射、任何删除。
- 其余一律进评审。自动应用的版本照常记版本、审计 `ontology.auto_apply`、通知编辑者，可以一键回滚。
- 分类函数 `classifyChange(change, published) → "auto" | "review" | "owner"`（`owner` = 需要所有者同意存储）放在 `shared/ontology/`，助手、漂移检查、界面共用一份。

### 3.8 评审单

- 新卡片组件「本体变更清单」：按组（口径、身份、划分、结构、动作）列出每条变更的前后对比、依据（样本画像、覆盖率、周报列）与预览数字；可以整组通过。口径、身份、划分、pii、动作类条目标「必须评审」，§1.9 的发布检查要求它们全部通过。
- 评审结论写回草稿（通过的标 `reviewed`）；退回的回到助手会话（现有的「评审结论」写回机制）。
- 发布确认框按实际数据写：版本号、变更摘要、受影响的场景与 Agent 数、改了口径的指标（`roas 2 → 3`）、能力问题可答率与对账结果、需要所有者同意存储的类型。

### 3.9 风险与对策

| 风险 | 对策 |
|---|---|
| **UTM 质量差**：跨源 ROAS 的覆盖率取决于客户的 UTM 习惯 | 永远显示覆盖率和「未归因」占比；构建时给出可以直接粘贴的 URL 参数写法（只建议，不代改）；漂移检查里做「UTM 体检」；平台口径始终并列兜底 |
| **提问疲劳**：一次问 50 题，用户全选默认或放弃 | 只问四类必须人定的；每批 ≤ 10；推荐项对齐周报；「全部按推荐」+ 第 9 步对账兜底 |
| **口径争论**（负责人和投放对 ROAS 理解不同） | 评审单分组发给有决定权的人；允许并存多个显式声明的口径（「ROAS（老板版）」，§1.5），不强行统一；口径变更留版本 |
| **数据包维护**（Google Ads 月更、平台静默改语义） | 按 API 版本标注、每季度核一次、对账突变报警；列入产品路线图 |
| **身份误合并**（隐私事故，且会通过传递闭包连成一团） | 只用确定性规则、屏蔽值、每人邮箱 ≤ 3 / 手机 ≤ 2 的上限（超了不合并）、最大簇审计；不做概率合并（§2.3） |
| 假关系 / 假键 | 跨源关系只用数据包里写好的键；对自建表格的推断必须写依据、过覆盖率阈值、人审 |
| 样本不代表全量 | 画像标注样本时间窗；漂移检查与同步时的全量验证规则检查补上 |
| 「建完就能回答一切」的期望 | 用能力问题定义「可用」；答不了时说缺什么；用量驱动生长 |

### 3.10 复用的现有能力

| 现有能力 | 在构建里的用途 |
|---|---|
| 构建助手框架 + 内置技能（`server/integrations/assistant.ts`、`integration-creator`） | 照着做本体构建助手与 `ontology-builder`；`meta.md`、`google.md` 扩成数据包说明 |
| 系统集成读动作与试调用（`engine.ts`、`test_integration`） | 取样，用运行者凭据；单次 8 MB（引擎内部上限）/ 30 秒；仍过大时保留最近一半日期、再减小页大小自动重取 |
| `save_*` 需确认 + 草稿 / 已发布 / 版本 | `save_ontology`、`create_scenario` 同一模式；确认卡预览增 / 改 / 删 |
| 表格附件结构化读取（`server/engine/tabular.ts`） | 读周报、活动映射表 |
| 提问卡 `ask_user` | 选择题 + 预览数字 + 推荐项；评估运行里是记录模式 |
| 交互卡片与数字核对（`show_card`、`$ref`） | 覆盖率卡、对账卡、草稿差异卡，数字可核对 |
| 评审单（`reviews.ts`、`start_review`） | 口径组、身份组、划分组分别审，结论写回会话 |
| 评估（评估集、基线、对比、低分入集） | 能力问题 = 评估集；发布门槛；版本间回归 |
| 审计 | 自动应用的变更逐条记 |

新写的：数据包、画像与关系打分、`preview_metric` / `compute_metric` 计算器、结构 lint、`run_ontology_checks`。

---

## 4. Agent 消费

### 4.1 绑定

- Agent 配置加 `ontology`：`{ ids: string[], actions: string[] }`。
  - `ids`：绑定的一个或多个**场景本体**；场景引用的公共类型自动可见，没引用的公共类型看不到。也可以只绑定公共本体（适合通用分析类 Agent，看得到全部公共类型、看不到任何场景的东西）。摘要、工具、指标、扩展属性都按绑定范围裁剪。
  - 绑定了多个场景、它们有同名的场景口径指标时，工具与摘要里一律用带前缀的全名（`big_promo.roas`），公共本体的写 `roas`。
  - `actions`：Agent 能执行的动作，默认空——要逐个选上，与「有写操作的集成默认放进『可以再加』」同一思路。
- 这是「资产只通过 @ 给 Agent」原则的**唯一例外**（用户决定：本体可直接绑定），ARCHITECTURE.md 照此改写。
- 绑定的本体没有已发布版本时不产生工具；Agent 用的是每个本体（公共本体与各场景）的**最新已发布版本**，运行开始时固定（一次运行内版本不变，结果里都带所属本体与 `v`）。
- 新建 Agent 的起草（`allowedCapabilities`）：工作空间有已发布本体时，营销分析类描述推荐打开，动作进「可以再加」。

### 4.2 系统提示词里的摘要

- 一节 `<ontology core="7" scenarios="big_promo@3">`，用户语言写，放在指令之后、技能目录之前；按（公共本体版本 + 各场景版本 + 绑定范围）缓存，提示缓存命中。先写绑定的场景各一句话（是什么场景、负责人），再写下面的内容。
- 内容（预算 ≤ 3,000 tokens，超了按「指标 → 类型 → 关系 → 说明」顺序降级成只列名字，详细用 `describe_ontology` 读）：
  - 对象类型：名称、同义词、一句话说明、模式（实时 / 已同步，数据截至）、对象数；
  - 关系：`营销活动 —包含→ 广告活动`；
  - 指标：名称@版本、一句话口径、能不能算（不能时写原因）；
  - AI 指令（guidance）全文；
  - 绑定的动作与它们的前置条件、强制确认条件的一句话；
  - 规则提示：数字用 `compute_metric` 算、不要用平台自报值代替自有口径；提到「活动」「客户」先 `resolve_entity`；发现口径或定义问题时用 `propose_ontology_changes` 提议（编辑者以上运行时才有这个工具），不要写进记忆。

### 4.3 工具

全部按运行者的身份与权限执行（§6），结果带 `[step:…]`，卡片可以 `$ref`。

| 工具 | 只读 / 确认 | 参数 → 结果 |
|---|---|---|
| `describe_ontology` | 只读 | `{ type? \| metric? \| link? \| action? }` → 完整定义（含验证规则、口径、版本） |
| `resolve_entity` | 只读 | `{ text, type?, limit? }` → 候选 `[{ _oid, type, title, score, matchedBy: "synonym" \| "name" \| "identifier", mode }]`。先查同义词与 `titleProperty`（stored：索引 + `contains`；live：调来源的名称筛选），再查标识（订单号、外部 ID）；精确命中（名称或规范化后完全相同、标识相同）排在只是包含的候选前面，只有一个精确命中时结果标 `confident`，Agent 直接用并在回答里说明选了哪个（M1-8 裁定：「双 11」不该每次都追问）；不 confident 且候选不止一个时才用 `ask_user` 让人选（系统提示词里写明） |
| `query_objects` | 只读 | `{ type, where?, sort?, limit?, cursor?, include?: [{ link, where?, limit? }], select? }` → `{ rows, nextCursor, total?, mode, asOf \| fetchedAt, truncated }`。`include` 就是沿关系走（stored 最多 3 跳；live 走外键与手动关联、1 跳） |
| `compute_metric` | 只读 | `{ metric, filters?, groupBy?: [维度], grain?, period: { from, to } \| "last_7_days" …, compare?: "previous_period" \| "counterpart" }` → `{ metric: { name, version, title, summary }, v, definitionHash, mode, asOf, rows: [{ group…, value, numerator, denominator }], total, counterpart? }`。服务端按定义算，模型不自己加减乘除（CARDS「合计让工具算」的延伸） |
| 每个绑定的动作一个工具 `onto_<动作名>` | **需要确认**（§1.6 第 4 步） | `{ object: _oid, params }` → `{ ok, object（写回后）, integration?: { status } }`；走现有审批钩子、预览、修改后执行、幂等键 |
| `propose_ontology_changes` | 需要确认 | 与构建助手的 `save_ontology` 同一种变更集（`{ target, changes }`，§3.3）；只在运行者是编辑者以上时编译 |

- **loop-guard**：`describe_ontology` 登记为 `local` 只读；`resolve_entity` / `query_objects` / `compute_metric` 登记为 `remote` 只读（数据会因同步变）；动作是写操作，从不复用。
- **结果大小**：`query_objects` 一页默认 50、最多 200 行；单个结果超过 64 KB 截断并提示用 `select` / 翻页（与集成工具一致）。
- **个人信息**：结果里 `contact` 属性一律打码或只给哈希前 8 位；`personal` 原值只在运行者在 `piiAccess` 名单里、且属性标了 `exposeToAgent: true` 时给（默认 false）。需要用原值的动作（发邮件、建名单）参数里传 `_oid`，服务端执行时代填（§4.4）。
- **审计**：动作记 `ontology.action`（动作名、对象、参数摘要、结果，不记 PII 原值）；返回了 `personal` 原值的查询记 `ontology.pii_read`；其余查询只进 span（`kumi.ontology.query`，属性：类型、模式、行数、耗时），不进审计（量太大）。

### 4.4 服务端代填个人信息

动作参数里声明 `{"$pii": "person.email"}` 这类占位，服务端在执行那一刻：stored 类型从 `sealed` 解密（只有 `personal` 且同意了存原值的）；`contact` 类从来源实时按外部 ID 取原值（运行者凭据）。原值只进发往集成的请求，不进模型上下文、不进 `actions.args`（存占位），预览卡上显示打码值与人数。

### 4.5 卡片引用口径版本

- `show_card` 的来源核对已经能从 `compute_metric` 的结果取值；加一步：值的出处是 `compute_metric` 结果时，核对结果里记 `metric: { name, version, v, asOf, mode }`。
- 卡片底部「出处」里，这些数字显示「ROAS · 自有口径 v3 · 数据截至 10-10 06:00」；场景口径写出场景名（「ROAS · 大促口径 v1」），复用公共本体的写公共本体口径（live：「实时 · 只含 Meta」）；悬停看口径一句话说明，点开看完整定义（只读的指标抽屉：口径与版本历史，不试算；底部「查看步骤」滚到算出这个数的那一步。出处带本体 id `ontologyId`，旧卡片没有时公共本体按 core 打开、场景的退回跳到步骤）。模型不需要多写任何东西。
- 卡片上的数字如果引用的是平台自报字段，而本体里有同名的自有口径指标（按名称与同义词匹配），卡片底部标「平台口径」，避免混看。

### 4.6 评估

- 新的确定性指标 **「指标口径一致」**（`metric_consistency`）：这次运行里卡片上标了指标名（标签匹配本体指标的名称或同义词）的数字中，出处是对应 `compute_metric` 结果的比例；最终回答里指标名后面紧跟的数字也算（能在这个指标的 `compute_metric` 结果里按显示精度找到才算一致）；没有这类数字时不适用；默认通过线 0.9。质量页按天显示（同 `card_grounding`）。
- 评估集用例可以写 `expectedMetrics: [{ metric, filters, period, value, tolerance }]`：评估时比对 Agent 卡片 / 回答里的数值（确定性），stored 数据随同步变化，所以只对 `period` 已经结束且过了回补窗口的用例有意义（界面提示）。
- 评估运行里：查询照常（只读）；动作与 `propose_ontology_changes` 一律被拒绝、不执行（与现有带预览的写操作一致）。
- 本体自己的质量：每个本体（公共本体与各场景）有一套**能力问题**评估集（§3.2），构建时生成、发布门槛用它，每次改本体自动重跑作回归；结果在本体页「概览」显示（可答率、上次对账）。

---

## 5. 界面

导航：侧边栏「团队」分组加「本体」（所有角色可见：成员和查看者在这里查对象；改定义的按钮按角色显示）。地址：`#/ontology`（总览）、`#/ontology/core?tab=`（公共本体）、`#/ontology/:id?tab=`（场景）。资产库里公共本体与每个场景都是配置类资产，点开跳到对应页（`assetRoute.ts`）。

### 5.0 总览（公共本体 + 场景列表）

- 顶部一张「公共本体」卡：对象类型数、已同步的来源与健康、存储同意状态、待处理（违反、身份冲突、漂移提议、公共本体变更评审）；点开进公共本体页。
- 下面是「场景」列表：名称、负责人、引用的公共类型数、自己的类型 / 指标 / 动作数、绑定它的 Agent 数、状态（草稿 / 已发布 · v3 / 有未发布的修改）；搜索与「只看我负责的」。主操作「新建场景」（打开构建助手，§3.4 第 0 步）；「从模板开始」列出场景模板（例如广告投放优化、大促复盘）。
- 空状态（公共本体还是空的）：说明 + 「从已连接的系统开始」（先建公共本体）。

### 5.1 公共本体页与场景页

公共本体页与场景页用同一套页签，差别写在每个页签里。

**页头**：名称（「公共本体」/ 场景名）+ 状态（草稿有未发布的变更时「有未发布的修改」）+ 版本 `v7` + 数据状态（按本体实际的存储方式：只有平台来源「只实时查询」、只有团队维护 / 上传的数据「导入到 Kumi」、两者都有「实时查询 + 导入」；同意存储后「已同意存储 · 4 个类型」）。右侧：「让助手完善」（次要）、「发布」（主，有草稿变更时）、⋯（历史版本、导出定义 JSON、转移负责人（场景）、删除场景（负责人）/ 删除本体（公共本体，所有者；要求先删掉全部场景））。场景页页头另有「引用公共本体 v7」。

**页签**：

1. **概览**：一句话说明本体是什么（第一次进来时）；对象类型 / 关系 / 指标 / 动作计数；同步健康（正常 / N 个来源有问题）；待处理：违反、身份冲突、漂移提议、等所有者同意；最近版本与变更摘要；绑定了本体的 Agent。
2. **对象类型**：列表（名称、同义词、来源图标、模式、对象数、数据截至）。场景页分两组：「本场景的」与「引用的公共类型」（带「公共」标记，只读，下面列本场景加的扩展属性与关系；「提公共本体变更」从这里发起）。公共本体页每个类型显示「被 N 个场景引用」。点开右侧抽屉：属性表（名称、类型、必填、唯一、个人信息分级、来源字段）、来源绑定、验证规则、相关指标与动作、「查看对象」。
3. **关系**：关系图（节点 = 对象类型，边 = 关系，边上写名称与基数；场景页里公共类型的节点用虚线框，场景加的边用实线；自动布局 SVG，可缩放拖动；点节点 / 边打开对应抽屉）+ 同一份数据的表格视图（读屏与窄屏用；`图 / 表` 切换，与卡片「图表随时可切表格」一致）。ID 映射规则在这里，每条显示命中率与对不上的高频值。
4. **验证规则**：分「验证规则」与「说明」两组；验证规则行：作用对象、表达式（等宽）、一句话解释、严重程度、当前违反数（点开看对象）。
5. **指标**：列表（名称@版本、一句话口径、我方 / 平台、能不能算）。场景页每个指标标「复用公共本体」或「场景口径」（场景口径显示理由与对应的公共指标，抽屉里可以并排看两者差在哪）。抽屉：口径的结构化展示（度量、过滤、维度、粒度、时区、币种、归因）、版本历史（每版改了什么）、「试算」（选期间与分组，显示结果与平台口径对照）。
6. **动作**：列表（名称、作用对象、集成 / 内部、前置条件、强制确认条件、绑定它的 Agent）。
7. **对象**：左侧选类型，右侧表格（复用资产库的 `TableGrid`：列头排序、筛选栏、游标翻页、导出 CSV——导出记审计、个人信息打码）。点行打开抽屉：属性（个人信息打码，名单里的人有「显示」，记审计）、出处（来源、外部 ID、取到时间）、关系（按关系名分组，可点过去）、版本历史、违反。native 类型可新增 / 编辑（走验证规则）。live 类型显示「实时 · 来自 X · 最多 1,000 条」。
8. **同步**（只在公共本体页，有 stored 类型时）：每个来源一行——计划、同步账号、上次 / 下次、计数、状态；行内「立即同步」「暂停 / 恢复」；点开看最近 20 次同步记录与隔离区。
9. **数据与隐私**（只在公共本体页；场景页这一格是一行「存储同意在公共本体里管理」+ 链接；所有者编辑，其他人只读）：同意状态与版本、存什么、存多久、谁能看、同步账号；「修改同意」「撤回同意」；「删除个人数据」（输入邮箱或手机号 → 显示命中数 → 删除并加入不再同步名单）；删除进度。

公共本体页的「从模板开始」列出 §2.5 的平台模板（未接入的写「先接入 X」）；场景的模板在总览里。

**人能读懂（M1-13，计划 §F.1；已实现，优先于上面各页签里「表达式（等宽）」「边上写名称与基数」等早先的写法）**：

- 主视图只用业务名与整句说明；标识、表达式、键、来源字段收进抽屉底部默认收起的「技术细节」。句子由确定性纯函数生成（`src/features/ontology/readable.ts`）：关系「一个营销活动包含多个广告活动」（关系名约定是动词短语）与「按广告活动的平台、活动 ID 自动对应」；指标公式句「ROAS（平台口径） = 转化价值（平台自报） ÷ 花费」+ 数据来自哪些平台 + 可以按什么分组；验证规则先认比较、count(link…)、日期先后、非空、取值范围、取值列表，认不出来回退到 description、再回退到 message，并写违反会怎样（「保存时会被拦下 / 会提醒，但允许保存」）。
- 关系页签是「关系图 / 数据视图 / 表」：地图按关系排（2026-10-11 改版，见 `docs/research/2026-10-11-ontology-map-viz.md`：连通块分层，「一」在上、「多」在下，块按画布宽度换行，孤立的类型在「还没有关系」区）；数据来源（团队维护 / 广告平台 / 店铺 / 分析工具 / 其他）只作卡片色条与图例；只用到一个类型的指标收进类型卡片、点类型在右侧栏列出指标与公式，用到多个类型的指标才是胶囊并连到用到的类型；线从「一」指向「多」、写顺着箭头读的短句；有搜索，40 个类型起先看连通块概览、选中时只画两跳以内；节点写数据状态（已接通 / 缺集成 / 未连接 / 缺设置 / 有数据 / 空；由集成列表、连接状态、本体设置、对象有无判断，F.2 再完善），有图例，缩放有下限；数据视图从一个具体对象出发（对象抽屉「在图上查看」），展开关联对象与关键指标（按这个对象筛选试算，对象有起止日期时按它的期间）。
- 类型抽屉有 3–5 条样例数据与数据状态的下一步按钮。总览与公共本体页概览开头是业务摘要与 3–5 个「可以问的问题」（有基准问题用基准问题，否则按指标与维度生成；点了用绑定的 Agent 开新会话并预填，没绑定时引导去绑定）。
- 发布检查对缺业务说明的类型、关系、指标、验证规则各给一条提醒（不阻止发布），带「去补说明」（逐项写一句、存进草稿）。

### 5.2 构建流程

总览「从已连接的系统开始」/「新建场景」或公共本体页 / 场景页「让助手完善」→ 构建助手会话（与集成构建助手同一种页面）。会话里按 §3.4 的步骤出现：范围的提问卡（选择题）→ 盘点与画像卡（识别到哪些平台、裁剪出多少对象和指标、周报对上几列）→ 覆盖率卡（每条跨源关系的连接率、对不上的高频值、可粘贴的 UTM 写法）→ 口径提问卡（每批 ≤ 10 题，选项带数字与推荐，「全部按推荐」）→ 分组规则卡 → 能力问题清单（勾选删改）→ 校验结果卡（lint、可答率、对账，不过线的写缺什么并给「回到这一步」）→ `save_ontology` 的确认卡（增 / 改 / 删预览）→「发起评审」→ 结论写回 → 回到公共本体页或场景页，草稿差异高亮，页头「发布」；需要落盘的类型在发布确认框里给「去同意存储」（所有者）或「请所有者同意」。

页头一直有一条进度：「第 6 步 · 口径 · 已决定 12 / 约 22」，可以离开、回来接着做（会话就是进度）。

### 5.3 存储同意页

- 地址 `#/ontology/core?tab=privacy&consent=1`，**页面**而不是对话框（内容多、要对照看）。只有所有者能提交。
- 结构（从上到下）：标题「同意存储业务数据」+ 一句话（同意前只实时查询，不保存）；① 存哪些（按类型的卡片：来源、估计条数、属性清单；个人信息一组单独框出，每个 `personal` 属性一个「加密存原值 / 不存」）；② 用谁的账号同步（每个来源一行，user 凭据的显示「等待 X 同意」）；③ 谁能看到（可见范围、个人信息原值名单）；④ 存多久（每类型下拉）；⑤ 怎么删（固定文字，按 §2.1 第 5 条）；⑥ 存在哪里（区域）。底部：勾选「我已阅读以上内容，并有权代表团队同意」+「同意并开始同步」（主）/「取消」。
- 修改同意时只高亮新增的部分；撤回是 `ConfirmDialog`（`danger`）：「撤回后 24 小时内删除全部同步数据（N 个对象），Agent 改为实时查询。」

### 5.4 会话里的入口

- **页头 Agent 小卡片**：绑定了本体时一行「本体：大促复盘 v3 · 公共本体 v7 · 4 个类型已同步」（绑了多个场景时列名字，超出截断）。
- **步骤名**（`stepSummary.ts`）：「查找了「双 11」· 1 个营销活动」「查询了 广告活动 · 14 条 · 实时」「计算了 ROAS（v3）· 按渠道」「调整日预算 · 等待你确认」。
- **卡片出处**：§4.5。
- **确认卡**：动作的预览卡上方写「本体动作 · 调整日预算」，违反的 warn 验证规则与强制确认原因在卡片里。
- **`@` 选择器**（P1）：资产组之后加「本体对象」组（stored 类型的对象，按名称搜索）；选中后作为引用带进消息（`<references>` 里写类型、`_oid`、标题），Agent 用 `query_objects` 取详情。
- **提议修改**：Agent 调 `propose_ontology_changes` 后，会话里出现变更卡（与构建助手同一张），有「发起评审」。
- **通知**：漂移提议、同步失败、等所有者同意、身份冲突走站内通知，点了去公共本体页或场景页对应页签。

### 5.5 文案与术语

按 docs/copy-style.md：名字用业界词，解释只写在说明行。新增术语（实现时写进 copy-style 术语表与三语字典）：

| 概念 | 中文 | 英文 | 日文 |
|---|---|---|---|
| 本体 | 本体（第一次出现的说明行写「业务里有哪些东西、怎么连、怎么算、能做什么，以及它们的实际数据」） | Ontology | オントロジー |
| 对象类型 / 对象 | 对象类型 / 对象 | object type / object | オブジェクトタイプ / オブジェクト |
| 属性 | 属性 | property | プロパティ |
| 关系 | 关系 | link | リンク |
| 验证规则 / AI 指令 | 验证规则 / AI 指令（定义里的 constraint / guidance） | Validation rules / AI instructions | 入力規則 / AI 指示 |
| 指标 / 口径 | 指标；「口径」只在说明里（「自有口径」「平台口径」是固定标签） | metric；First-party / Platform-reported | 指標；自社計測値 / 媒体報告値 |
| 动作 | 动作 | action | アクション |
| 同步 / 实时 | 同步 / 实时 | sync / live | 同期 / リアルタイム |
| ID 映射 | ID 映射 | ID mapping | ID マッピング |
| 数据包 | 平台数据包 | platform package | プラットフォームパッケージ |
| 能力问题 | 基准问题（界面用 Databricks 等的「benchmark」叫法；设计里叫能力问题） | Benchmark questions | ベンチマークの質問 |
| 公共本体 / 场景本体 | 公共本体 / 场景本体（短写「公共」「场景」；2026-10-11 由「共享核心 / 场景」改名，见 docs/research/2026-10-11-ontology-terminology.md） | Shared ontology / Scenario ontology | 共通オントロジー / シナリオ別オントロジー |
| 存储同意 | 存储同意（页面标题「同意存储业务数据」；不用「确认」——「确认」只用于工具执行前） | Data storage consent | データ保存の同意 |
| 个人信息 | 个人信息 | personal information | 個人情報 |

---

## 6. 权限与安全

### 6.1 租户隔离与可见范围

- 所有本体表都带 `workspaceId`，查询一律限定；哈希盐按工作空间，跨工作空间的标识对不上。
- **公共本体**：工作空间所有者管理；所有者可以把「管理」授予几位成员作公共本体的管理者（能发布公共本体变更）；编辑者能提公共本体变更、不能发布；其余按资产 ACL 查看。
- **场景**：建它的人是负责人（管理）；P0 场景都是「工作空间成员可查看、编辑者可编辑」；P1 起场景可以设成私有或只分享给指定成员 / 目录（资产 ACL 原样适用），扩展属性与场景对象只对能看这个场景的人可见。
- **Agent 运行时**：运行者要能查看绑定的场景，以及公共本体（公共类型的对象）；看不到的那部分不编译进工具与摘要。
- 公共本体对象的可见性沿用资产 ACL：默认「工作空间成员可查看对象、编辑者可改定义」；**有 stored 的同步数据时**默认收紧为「仅所有者与编辑者可查看对象」（权限放大的缓解，§2.2.4），所有者可以在同意页放宽。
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
| `ontology.publish` / `ontology.auto_apply` / `ontology.rollback` | 哪个本体（公共本体 / 场景）、版本、变更摘要、改了口径的指标 |
| `ontology.scenario.create` / `transfer` / `delete` | 场景、负责人、绑定的 Agent 数 |
| `ontology.consent.grant` / `change` / `revoke` | 同意版本、范围摘要 |
| `ontology.sync_account` | 来源、成员、同意 / 撤回 |
| `ontology.action` | 动作、对象、参数摘要（PII 用占位）、结果 |
| `ontology.object.insert` / `update` / `delete` | 团队维护的写入（资产库、内部动作） |
| `ontology.pii_read` / `ontology.export` | 谁、哪个类型、多少条 |
| `ontology.erasure` | 命中数、哈希前缀（不记原值） |
| `ontology.identity.merge` / `split` | 处理身份冲突 |

### 6.4 删除

- **撤回同意 / 缩小范围**：标记相关类型为删除中，后台按批（每批 1,000）彻底删除对象、关系、身份、版本记录；24 小时内完成，公共本体页显示进度；完成后审计。
- **保存期限**：保留期任务每天删 `expiresAt` 已到的对象（彻底删除，不进软删）。
- **个人删除请求**：所有者在「数据与隐私」输入邮箱 / 手机 → 规范化、哈希 → 找 `onto_identities` → 删除这个人的对象，以及只描述这个人的 event（会话、发送记录等，由对象类型上的 `erasure: "delete" | "detach"` 决定，默认 delete）；订单这类业务事实设为 detach——保留，但断开与人的关系、清掉个人信息属性（删人不删账）→ 把哈希加进 `onto_suppressions`，之后同步跳过。页面写明「这只删除 Kumi 里的副本；来源系统里的数据请在来源系统删除」。会话记录里的打码结果不含原值，不受影响。
- **删除场景**：负责人操作，确认框写绑定它的 Agent 数、场景对象数与扩展值数；定义进回收站 30 天，场景对象与 `onto_extensions` 里这个场景的扩展值立即进入删除流程，公共本体数据不动。
- **删除本体（公共本体）**：所有者操作，要求先删掉全部场景；确认框写对象数；定义进回收站 30 天，对象立即进入删除流程（不随定义恢复）。公共本体在回收站里时总览不另建新公共本体（显示在回收站里，先恢复或彻底删除）；彻底删除后再打开本体会建一个新的空公共本体。
- **删除工作空间**：沿用现有流程，加本体表。

### 6.5 其他

- 来源绑定的 `input` 模板只能引用 `setting.*`（本体设置里的非密钥值）、`object.*`、`params.*`，不能引用凭据。
- 验证规则表达式与映射表达式都是白名单解析，没有执行任意代码的路径；表达式长度 ≤ 1,000 字符，AST 节点 ≤ 200。
- 同步调用照常经 `safeFetch`（拒绝内网、绑定 DNS、不跟随重定向）。
- 提示注入：来源数据进模型时与工具结果同等对待；本体摘要里的说明、同义词由编辑者写，助手写的要经评审（自动应用只加同义词与说明——同义词与说明长度限制 ≤ 50 / 300 字，自动应用的说明不进系统提示词的「AI 指令（guidance）」一节，只进类型描述）。

---

## 7. 分期

工作量按「一位熟悉代码库的全栈工程师 + Agent 协作」的人周估计，含测试、三语、文档、走查。

### P0：公共本体 + 1–2 个场景、定义 + 实时 + 团队维护的对象 + Agent 消费 + 构建（约 12–13 人周）

**交付**
1. 资产 `ontology` 两层：公共本体 + 场景（§1.1：引用、扩展、同名指标规则、公共本体变更拆分、公共本体发布对场景的检查、`onto_extensions`）；P0 场景用默认权限（工作空间成员可查看、编辑者可编辑）。定义模型（§1.2–§1.6，动作只有内部动作）、草稿 / 发布 / 版本 / 回滚、发布检查（§1.9）、`shared/ontology/` 的校验、表达式解析与求值、`classifyChange`。
2. 对象存储全套表与迁移（§1.7.1，三种数据库），P0 只写入 `origin: native` 且没有个人信息属性的类型（不需要确认）；验证规则在写入、内部动作、发布时生效；版本、软删、保留期删除。
3. live 模式（§1.8）：来源绑定、筛选下推、翻页上限、外键一跳遍历、单来源指标。
4. Agent：绑定、系统提示词摘要、`describe_ontology` / `resolve_entity` / `query_objects` / `compute_metric` / 内部动作工具；loop-guard 登记；卡片口径版本；`metric_consistency` 评估指标；live 结果的个人信息打码。
5. 构建（§3）：本体构建助手与 §3.3 的全部工具、第 0–10 步、选择题规则、能力问题评估集与发布门槛、本体变更清单评审、自动应用；漂移检查只做手动「检查变化」（含对账与命名漂移）。
6. 数据包（§2.5）：Meta 广告、Google Ads、Shopify、GA4 四个（确定性映射、样本校验、陷阱说明、按官方文档核实未核实项）+ 营销起步模板（DTC 与 B2B 两种裁剪）。
7. 界面：本体总览（公共本体卡 + 场景列表）、公共本体页与场景页（概览、对象类型、关系图与表、验证规则、指标含试算、动作、对象浏览与 native 编辑），空状态，会话入口（页头、步骤名、卡片出处、确认卡、提议修改卡）。
8. 文档：README、ARCHITECTURE（含「@ 原则的例外」）、API、CARDS（口径出处）、copy-style 术语、DATABASE（新表与方言）、.env.example（新变量）。

**验收**
- 三种数据库上：native 类型增删改、唯一 / 组合唯一 / 状态流转 / 一跳跨对象验证规则在并发下结果一致；发布检查对每类变更给出正确的通过 / 拒绝。
- 以构建助手接好的 Meta 广告、Google Ads 两个集成为来源（live）：Agent 回答「上周 Meta 各活动的花费」，花费来自 `compute_metric`，卡片底部显示「花费 · 自有口径 v1 · 实时 · 只含 Meta」，`metric_consistency` = 1。
- 两个场景（「广告投放优化」「大促复盘」）引用同一个公共本体：两个 Agent 各绑一个场景，同一期间的公共本体花费完全一致；大促场景显式声明 14 天归因的「ROAS · 大促口径」后，卡片出处区分两种口径；场景里改公共属性的提议被拆成公共本体变更、走公共本体评审；公共本体删掉被场景引用的属性时发布被拒并列出场景。
- 「双 11 复盘」走查：在「大促复盘」场景里人工建营销活动「双 11」并关联 14 个广告活动（内部动作，确认卡显示 diff）；`resolve_entity("双 11")` 命中；按营销活动分组的花费正确（live 来源 + native 关系）。
- 违反 error 验证规则的内部动作被阻止，Agent 收到原因并改正后重试成功；改过参数的「修改后执行」重新检查验证规则。
- 构建实测（§3.6 的 DTC 配置：Meta + Google Ads + Shopify + GA4 + 一份周报，脚本模型与真实模型各一次）：人的决定 ≤ 25 个、每批 ≤ 10 题、每题都是选择题且带数字与推荐项；公共本体发布前可答率 ≥ 80%、花费对账 ±1%、订单数 ±2%；不过线时发布被拦并写缺什么；场景不过线只警告。至少一位非开发人员实测人工耗时 ≤ 2 小时。
- 助手不能发布、不能改存储同意、不能改外部系统；自动应用只发生在 §3.7 允许的变更上（单元测试覆盖分类函数的每一类）；样本原值不出会话、画像只有聚合统计。
- live 结果里邮箱、手机打码；会话记录里查不到原值。
- 走查脚本 `scripts/ontology-walkthrough.mjs`（1280×800 / 1280×640 / 420 几何检查）。

**依赖**：系统集成引擎（读动作、凭据、预览）、构建助手框架、评审单、提问卡、卡片来源核对、评估、表格附件读取、应用数据表的查询编译器、保留期任务。不依赖定时任务（首版构建不依赖，§9 Q16）。

**不在 P0**：同步与存储同意、ID 映射规则（P0 构建时身份规则只起草、评审，同步时才执行）、跨源指标、集成动作、`@` 本体对象、定时漂移检查、HubSpot 数据包。

**工作量复核**：上一版 P0（7.5–8.5 人周）里构建只按「助手 + 评审」估了约 1.5 人周。按调研，「1 天可用」靠的是数据包和确定性的画像 / 覆盖率 / 对账，不是助手本身，所以数据包与完整构建流程放进 P0，P0 调整为**约 12–13 人周**，内部两个里程碑：
- **P0a 模型与消费（约 6.5–7 人周）**：交付 1–4、7 的公共本体页部分、8；用手写的公共本体定义（数据包产出的 JSON）验收 Agent 消费。
- **P0b 构建（约 5.5–6 人周）**：交付 5、6 与构建相关的界面；数据包约 0.6 人周 / 个，画像、覆盖率、`preview_metric`、lint、`run_ontology_checks` 约 1.5 人周，助手、技能、提问流程与发布门槛约 1.5 人周。
只做 P0a 不对外：没有构建，客户建不出本体。

### P1：同意后落盘、同步、ID 映射、跨源、集成动作、场景权限（约 10.5–12.5 人周，可分段交付）

- **P1 起的场景权限（约 1 人周，可并入 P1a）**：场景私有 / 指定分享，扩展属性与场景对象按场景可见，Agent 运行按运行者对各场景的权限裁剪；公共本体的管理者名单。
- **P1a 存储同意 + 定时任务 + 同步（约 4–5 人周）**：存储同意页与记录（§2.1、§5.3）；`scheduler.ts` 与 `scheduled_jobs`；同步引擎（§2.2：增量、回补、翻页、限额、错误、隔离区、全量比对删除）；同步账号同意流程；同步页签；撤回 / 缩小范围 / 保存期限的删除；配额。
  - 验收：Meta、Google Ads、Shopify、GA4 四个来源在 pg / mysql 多实例下按计划同步，杀掉一个对象后任务被接管、游标不丢不重；429 按 Retry-After 退避；撤回同意 24 小时内数据清空；扩大范围前新增类型保持 live。
- **P1b ID 映射 + 跨源 + 个人信息（约 3–4 人周）**：`identityRules`（§2.3）、身份冲突处理与拆开、命中率；stored 多跳遍历与跨源指标（归因）；`contact` 哈希、`personal` 加密、`piiAccess`、代填（§4.4）、个人删除请求与不再同步名单；`@` 本体对象。
  - 验收：调研场景 A 端到端——分渠道 ROAS（Shopify 实付 / 三平台花费、按订单末次访问 UTM 归因）与平台自报对照同卡显示；订单 → 活动命中率显示；同一邮箱在 Shopify 与 HubSpot 合并成一个客户、冲突不自动合并；按邮箱删除后再同步不回来。
- **P1c 集成动作 + 定时漂移 + HubSpot（约 2.5 人周）**：`kind: integration` 动作（前置条件、写回、强制确认）；每日漂移检查与对账（复用 P1a 的定时任务）、用量反馈进改进提议；HubSpot 数据包与 B2B 裁剪；数据包季度核对流程。
  - 验收：调研场景 C 的动作部分——「把 A 组日预算从 X 调到 Y」超过 20% 时自动运行下仍强制确认，预览正确，成功后对象写回并在下次同步校正；平台改字段名时第二天出现修改提议；新增枚举值自动应用并通知。

**依赖**：P0 全部；多实例部署（pg / mysql + `SESSION_STORE=db`）用于验收调度；客户侧的 OAuth 应用。

### P2：按客户需求

- 更多模板：巨量引擎 / TikTok、HubSpot / Salesforce、Klaviyo / LINE、企业微信；MCP 作来源。
- 直连数仓语义：读 dbt / Snowflake 语义视图 / Databricks 指标视图导入为指标（只引用、查询在数仓执行）；OSI 导入导出。
- 大数据量：预聚合表、pg 分区。
- 来源行级权限（stored 查询按运行者在来源里的可见范围过滤）。
- 由运行者以外的人审批（负责人审批动作，复用评审单）。
- 本体以 MCP 对外开放；应用 SDK `kumi.ontology.*`。
- 定时运行 Agent（复用 P1a 的定时任务）与基于验证规则的监控。
- 概率性身份匹配（只在客户没有 CDP 且明确要求时，全部人审）。

---

## 8. 不做什么

| 不做 | 原因 |
|---|---|
| OWL / RDF 推理、SPARQL、图数据库 | 营销问题是封闭世界的统计与动作；关系库 join 三跳够用；Fabric 也只把 RDF 当导入导出格式（调研 §2.8） |
| 用应用数据表承载本体对象 | 应用私有、每表 5 万行、不能 join（调研 §3.1） |
| 每个场景一个完全独立的本体 | 口径分叉、数据同步两遍、跨场景问题答不了；业界是「共享一份、按领域分权」（§1.1.3） |
| 场景之间互相引用（场景 A 引用场景 B 的类型） | 依赖链会让发布与权限变复杂；两个场景都要的东西就该提升进公共本体（§1.1.2 第 5 条） |
| 概率性合并个人身份 | 错一次就是隐私事故；CDP 的公共本体能力，不重做 |
| 同步时拒绝违反验证规则的来源数据 | 来源是现实；拒绝只会让本体悄悄缺数据。记违反、让人看见 |
| 让 Agent 发布本体、扩大存储同意、改口径 | 用户决定：只自动应用「只新增、不改口径」；口径错了所有 Agent 一起错 |
| 存 `contact` 类个人信息原值 | 哈希足够做 ID 映射；需要原值时从来源实时取。少存一份就少一份泄露面 |
| 自研通用 ETL / 数据管道（转换、清洗 DSL） | 只做「来源记录 → 本体属性」的映射；更复杂的转换属于客户的数仓或 CDP |
| 和客户已有的数仓语义层 / CDP 抢事实源 | 有就连（P2），没有才同步 |
| 让 LLM 从原始数据「发现」本体结构 | 营销的结构是公开的，由模板与数据包给出；LLM 抽关系不可靠（调研 §0.2） |
| 每个平台各建一套对象类型（Meta 活动、Google 活动） | 「系统孤岛」反模式；它们都是公共本体里的「广告活动」，平台是属性 |
| 一次给用户一个大 diff 或几十个开放式问题 | 决策疲劳；只问四类必须人定的，选择题 + 数字 + 推荐，每批 ≤ 10 |
| 不对账就发布公共本体 | 口径错一次信任就没了；公共本体发布门槛硬拦截 |
| 先「建全」再用 | 按用例长：最常问的 20 个问题、最常做的 5 个动作所需的对象和口径（调研 §0） |
| 在记忆里存口径 | 记忆按人隔离、可被 Agent 改，不是受治理的事实源 |
| 定义里放任意代码（函数） | 表达式白名单足够表达验证规则与指标；任意代码带来沙箱、审计、确定性问题。需要时 P2 再评估 |

---

## 9. 待决问题（每个都带推荐，按推荐先写进设计）

> **2026-10-10 用户确认**：全部按推荐采用。补充要求：(1) 平台数据包可以预置，但**接入平台的系统集成一律复用 integration-creator（集成构建）来建，不另做一套集成**——数据包只描述「标准集成对象 → 本体公共本体」的映射，引用集成构建产出的集成；(2) 交付标准是「可用、好用」，不是能力齐全但用不起来：以真实营销团队第一次使用的完整旅程验收。


| # | 问题 | 推荐 | 理由 |
|---|---|---|---|
| Q1 | 一个工作空间一个本体，还是每个场景一个？ | **公共本体（一个）+ 场景本体（多个）**（§1.1）；多品牌用公共本体里的 Brand 类型区分 | 场景各自负责、各自发布，又不分叉口径、不重复同步；见 §1.1.3 的业界做法 |
| Q1b | 场景能不能有自己的「来自集成」的对象类型？ | **不能**，来自集成的类型一律在公共本体，哪怕现在只有一个场景用 | 同步、ID 映射、存储同意只管一份；代价是接新来源要走公共本体评审（构建助手会自动拆成公共本体变更）。若公共本体的管理者成了瓶颈，再考虑允许场景有「只实时、不同步」的来源类型 |
| Q1c | P0 就做场景的细粒度权限吗？ | **不做**，P0 场景都是工作空间可见，P1 加私有 / 指定分享 | 中小团队人少，先验证「公共本体 + 场景」的结构；权限裁剪要动 Agent 编译与查询，单独一段做 |
| Q2 | 人在 Kumi 里维护、不含个人信息的 native 对象（营销活动、预算）需要存储同意吗？ | **不需要** | 它是在 Kumi 里写的内容，和页面、数据表一样；存储同意针对的是「把客户系统里的数据复制进来」和个人信息。含个人信息属性的 native 类型仍要同意 |
| Q3 | 同意前的实时查询结果会进会话记录，算不算「落盘」？ | 会话记录照旧保存（与现有集成调用一致），但**个人信息默认打码** | 不存会话结果会破坏重放、评审、评估；打码后会话里没有个人信息原值。若用户要求更严：live 结果只给模型、会话里只存摘要，代价是卡片无法回看出处 |
| Q4 | 每人凭据的集成（各人连自己的账号）怎么同步？ | 所有者指定一位成员作同步账号，本人同意；否则只实时 | 用一份凭据代表全工作空间是权限放大，必须是本人明确同意，且同意页写明后果 |
| Q5 | 默认保存期限 | entity：来源删除后 30 天 / 25 个月未更新；event：25 个月；`personal` 原值 13 个月 | 25 个月够做同比；13 个月是常见的个人信息保存上限；都可在同意里改短 |
| Q6 | 配额与收费 | 默认每工作空间 200 万对象 / 400 万关系；定义与实时查询所有版本都有，落盘按量计 | 实时没有存储成本；落盘的存储与调用成本随量增长。具体数字上线定价时定（LAUNCH-CHECKLIST） |
| Q7 | 数据区域 | 与工作空间的数据库同一区域，同意页写明；不做多区域 | 中小客户第一期不要求选区域；多区域是部署层的事 |
| Q8 | 高风险动作由谁审批 | P0 / P1：运行者本人强制确认（自动运行也跳不过）；P2：可指定负责人，复用评审单 | 现有确认机制只有「运行者确认」；跨人审批涉及等待、通知、超时，单独设计 |
| Q9 | stored 数据要不要按来源的行级权限过滤（CRM 里看不到的客户）？ | P0 / P1 不做，靠「同步数据默认只对所有者与编辑者可见」+ 同意页写明；P2 做 | 来源权限模型各不相同，通用实现成本高；中小团队人少，权限放大风险可由可见范围控制 |
| Q10 | 自动应用默认开还是关 | **开**，每次通知编辑者、可一键回滚 | 用户已决定允许；只新增不改口径，风险低；关着会让漂移提议堆积 |
| Q11 | 能力问题是否就是评估集 | **是**，复用评估模块，每个本体一套 | 构建时生成、发布门槛与以后每次改动的回归用同一套题，不另造测试机制 |
| Q12 | 首批数据包 | P0：Meta 广告、Google Ads、Shopify、GA4；P1：HubSpot；第二批 TikTok、Klaviyo、Salesforce、巨量引擎、Ptengine | 先服务 DTC 的最小闭环；HubSpot 覆盖 B2B；Ptengine 是自家产品，可以和第二批一起打磨 |
| Q13 | 是否预置并长期维护数据包 | **是**，列入产品路线图，至少每季度按官方文档核一次 | 「1 天可用」的前提；平台月更 / 季更、会静默改语义，不维护就会悄悄算错 |
| Q14 | 我方归因的默认口径 | Shopify 订单末次访问 UTM 归因，平台自报并列显示；不做多触点；B2B 默认 HubSpot 首次来源 | 确定、可解释、可对账；多触点需要用户级明细，目标客户没有 |
| Q15 | 构建时的样本与画像能否落盘 | 样本只在会话内存；画像只存聚合统计（空值率、基数、格式标签），不存原值 | 构建发生在存储同意之前，不能借画像把业务数据落盘 |
| Q16 | 首次构建是否依赖定时任务 | **不依赖**；漂移检查与对账的定时部分随 P1a 的定时任务一起做 | 不让构建等平台能力；P0 用手动「检查变化」 |
| Q17 | 发布门槛硬拦截还是警告 | **公共本体硬拦截，场景只警告** | 公共本体口径错了所有场景一起错；场景是团队自己的试验田，拦太死会没人用 |
| Q18 | 允许同一指标的多个口径吗 | **允许，但必须显式声明**（`variantOf` + 理由；跨场景用 `overrides`），Agent 默认用主口径 | 口径争论常是组织问题，强行统一会卡住构建；显式声明让卡片能说清用的是哪个 |
| Q19 | 构建助手要不要直接改 UTM 设置（改 Meta 的 URL 参数） | **首版只给建议文字**，不执行写操作 | 改投放设置影响线上广告，超出构建的范围；建议本身已经是主要价值 |
