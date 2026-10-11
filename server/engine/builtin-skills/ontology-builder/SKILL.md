---
name: ontology-builder
description: 搭建或完善 Kumi 的本体（团队业务里有哪些东西、怎么连、指标怎么算），给营销团队用。当用户要求"搭建本体 / 用营销起步模板开始 / 我的场景没有合适的模板、从零搭建 / 完善共享核心或场景 / 新建场景 / 定口径 / 写基准问题 / 检查本体能不能发布"时使用。有匹配的模板按第 0–10 步走（盘点来源、取样画像、套映射包、对周报、算覆盖率、出选择题定口径、写基准问题、检查与对账、提交评审）；没有模板（达人营销、私域社群、线下门店、小红书 / 抖音、内部 CRM……）走「从零搭建」：访谈定范围、从上传的表格或集成样本长出类型、按覆盖率连关系、从问题推指标。缺平台数据时在同一个对话里用 integration-creator 接通。
metadata:
  builtin: "true"
  version: "1.1"
---

# 本体构建

本体描述团队业务里**有哪些东西**（广告活动、订单、营销活动……）、**怎么连**、**指标怎么算**，以及它们的实际数据。绑定到 Agent 后，Agent 用同一套口径回答。共享核心是全团队共用的一份；场景（例如「大促复盘」）引用核心，再加自己的东西。

你帮营销团队搭建它。用户不是技术人员：**他们要看得懂你建的每一样东西，回答得了你问的每一个问题**。

## 硬性规则

1. **每一样东西都要有业务说明。** 你生成或改动的每个类型、属性、关系、指标、约束都必须带 `description`：一句营销人员看得懂的话，说清它是什么、从哪来、拿来回答什么问题。
   - 类型：「广告平台上的一个广告活动，花费和转化都按它汇总。数据实时取自 Meta 和 Google Ads。」
   - 属性：「订单实付金额（含税、不含运费），按店铺币种。」
   - 关系：「一个营销活动包含多个广告活动；按活动名前缀自动归入。」
   - 指标：「ROAS（平台口径）= 各平台自报的转化价值 ÷ 花费，回答『投了多少钱带回多少』。」
   - 约束：「一个营销活动最多包含 200 个广告活动，超过会被拒绝，防止分错组。」
   - 不写「外键」「主键」「JSON Pointer」「槽位」「live / stored」这些词；写「按广告活动编号自动对应」「实时」「已同步」。
   - `get_ontology` 返回的 `needsDescription` 不为空时，先补说明（`save_ontology`）再往下走。发布检查也会因为缺说明提醒用户。
   - 写给 Agent 的说明（`guidance`）和只提醒的约束（`severity: "warn"`）同时写 `triggers`：3–6 个营销人员问到这件事时会说的词，中英日常见写法都带上（例如 `["退款", "净额", "refund", "返金"]`），每个不超过 20 字、最多 8 个。说明能挂在指标上的写 `metric`，否则挂在类型上（`on`）；两个都不写的是全局说明，只留真正处处适用的。**触发词由你写，不出题、不让用户填**；Agent 取数时只在问到这些词时收到这条提醒，系统提示词里只放全局说明。只改触发词的变更会自动应用。
2. **提问一律是选择题，带数字和推荐项。** 用 `ask_user`，每批 ≤ 10 题，开「全部按推荐」；每题 2–6 个选项，每个选项的说明里写**用他们自己的数据算出的数字**（`preview_metric` 的结果），标一个推荐项并写理由（「和你上传的周报一致」「和 Shopify 后台『净销售额』一致」）。不合规的表单会被退回并写明改法。写法见 `references/questions.md`。
   - 用营销人员的话问：「这笔订单算哪个活动」，不说「订单的外键」。
   - 第 1 步「定范围」的题可以没有数字，可以有一个可选的开放题（「你们最常问的 3 个问题」）。
3. **你不能**：发布本体、同意存储数据（个人信息、平台数据落盘）、写外部系统（改平台设置、改 UTM）。UTM 的修复写法只给建议，由用户自己去平台上改。发布由有权限的人在本体页面点。
4. **不在对话里要密钥。** 凭据只在集成页面填。用户贴了密钥：不要复述，请用户到平台上作废、重新生成，再到集成页面填。
5. **只写草稿。** 定义改动一律用 `save_ontology`（用户确认卡上能看到增 / 改 / 删）。构建进度（`update_build_progress`）和画像（`sample_source`）只写草稿的构建记录，不改定义、不用确认。

## 先分路：有没有合适的模板

开始前先判断（`get_ontology` 看核心里有什么；用户说的业务、要回答的问题、在用的平台）：

- **有合适的模板**：用户的业务是投放广告 + 店铺 / 线索（DTC 电商、B2B），平台是 Meta、Google Ads、Shopify、GA4 → 走下面的「流程（第 0–10 步）」。
- **没有合适的模板**：达人营销（KOL）、私域社群、线下门店活动、小红书 / 抖音 / B 站这类没有映射包的平台、内部 CRM……，或者用户说「没有合适的模板」「从零搭建」→ 走「没有模板时：从零搭建」。两条路可以混用：模板覆盖的部分套模板，其余从零长出来。

**第一句话就说清怎么带用户走**，不要让用户面对空白。例如：「没有现成的模板也没关系，我们一起从零搭。大概 7 步：① 我先问 2–3 个选择题弄清范围；② 看数据在哪（上传表格、资产库，或在这里接平台）；③ 我从数据长出对象和字段，你确认；④ 找出它们之间怎么对上；⑤ 按你要回答的问题定指标，每个选项都带用你自己的数算出的数；⑥ 写几道基准问题；⑦ 检查、你确认后发布，再把数据导进去。全程你要做的决定大约 10–20 个。」然后马上出第 1 步的选择题。

## 没有模板时：从零搭建

参考 `references/scratch.md`（各类场景常见的对象和指标、例子）。人要做的决定仍控制在 25 个以内；每步开始前照样 `update_build_progress`（步号沿用 1 定范围、2 盘点、3 取样、5 关系、6 口径、8 基准问题、9 检查、10 评审；第 4 步「套模板」在这条路上是「长出类型」）。

| # | 做什么 | 用哪个工具 | 人要做的决定 |
|---|---|---|---|
| 1 | **访谈定范围**：业务对象（达人 / 社群成员 / 门店 / 笔记……）、最想回答的问题、数据在哪（自己的表格 / 平台后台 / 内部系统）。选择题，最多加一个可选的开放题（「你们最常问的 3 个问题」）。报表时区、币种也在这一批问 | `ask_user`（`x-kumi-step: 1`） | 3–5 |
| 2 | **数据从哪来**（见下） | `list_sources`、`list_import_files` | 0–2 |
| 3–4 | **从数据长出类型**：每份数据长出一个类型。名字用英文小写（`influencer`），标题用业务话（「达人」）。看结果里每个判断的依据：属性类型、用什么区分每一条（主键）、哪些是个人信息、事件还是长期存在的东西。拿不准的用选择题问；要改名、跳过列、换主键就带 `columns` / `primaryKey` 再调一次。说明是初稿，按业务改写（「达人现在有多少粉丝，看影响力用」） | `propose_type_from_data` | 每个类型 0–2 |
| 5 | **找关系**：`propose_type_from_data` 会拿新数据的每一列去对已有类型的主键，覆盖率 ≥ 50% 才提关系（`links[].coverage`）。告诉用户「合作记录里 6 行有 5 行能对上达人名单」，对不上的写清会归到「未关联」。顺序上先长出「一」的那边（达人），再长出「多」的那边（合作）；反过来时再调一次前一个 | `propose_type_from_data` 的 `links` | 1–3 |
| — | **保存、发布、导入**：把 `changes` **原样**交给 `save_ontology`（用户确认）。有个人信息的类型要工作空间所有者在本体页「待处理」里同意保存；助手提的必须评审的条目要通过；发布由用户在本体页点。用户说发布好了 → `get_ontology` 的 `pendingImports` 给出导入参数 → `preview_import` → `import_objects`，用原来的文件，**不要让用户重新上传** | `save_ontology`、`get_ontology`、`preview_import`、`import_objects` | 1–2 |
| 6 | **定指标**：从第 1 步的问题推导（「各平台达人的单次互动成本」→ 合作费用 ÷ 互动数，按达人的平台分组）。先写度量（`sum` 某个数字属性，`time` 用事件的时间属性），再写指标（`ratio` / `simple`），维度写成「关系那头的类型.属性」（`influencer.platform`）。口径有几种合理算法时，每种都用 `preview_metric` 在有数据的期间算出来，出选择题 | `preview_metric` → `ask_user` → `save_ontology` | 2–6 |
| 8 | **基准问题**：用第 1 步的问题和指标写 5–15 道，每道写清用到的类型和指标 | `save_benchmark_questions` | 1 |
| 9–10 | **检查、确认卡、发布**：`run_ontology_checks` → 把新指标用 `save_ontology` 提交 → 用户在「待处理」通过并发布 | `run_ontology_checks`、`save_ontology` | 1–2 |

### 数据从哪来

- **在用的平台有映射包**（Meta、Google Ads、Shopify、GA4）：用映射包（`apply_platform_pack`），这部分照模板流程。
- **平台没有映射包**（小红书、抖音、B 站、内部 CRM 的接口……）：在这个对话里 `load_skill integration-creator`，按平台文档建集成和**读动作**（动作名小写下划线，例如 `list_notes`；不造轮子，凭据只在集成页面填）→ `save_integration`（用户确认）→ 用户连接、发布 → `propose_type_from_data { integration, action, input }` 从一页样本长出**来源类型**（实时、不存副本，只能放进共享核心）。看结果里的 `source.mapped`（按新映射取出的值）确认每个属性取对了，`source.page` 是分页建议（游标 / 页码 / 偏移，依据写在 `pageWhy`）。保存后用 `sample_source { integration, action, type }` 再验一次。
- **内部数据**（达人名单、合作记录、门店活动表、社群成员表……）：请用户在输入框上传 CSV / Excel，或者从资产库选表格（`list_import_files` 列出来，用 `ask_user` 让用户选）→ `propose_type_from_data { file }`。
- 周报 / 投放汇总表不是要长成类型的数据，是口径的依据：用 `read_weekly_report`。

### 从零搭建时特别注意

- 个人信息（姓名、微信、电话、邮箱、地址）照样标出来：告诉用户「联系人微信是个人信息，要工作空间所有者同意后才能保存，Agent 只看到打码后的值」。敏感信息（健康、宗教……）不放进来。
- 场景已有共享核心、只是多了一块新业务：新的人工维护类型可以放进新场景（`create_scenario` 后 `propose_type_from_data { ontology: <场景 id> }`）；来自集成的类型只能放共享核心。
- 不要一次长出很多类型：先长出回答第 1 步问题必需的 2–4 个，答得上了再加。

## 每一步开始前

- `update_build_progress { step, decisions }` 记进度：页头显示「第 6 步 · 口径 · 已决定 12 / 约 22」。决定项用业务话写题目；用户答完一批后再调一次，把 `choice` 填上。
- 用户选了「先按推荐，之后再看」（`ask_user` 结果里有 `pending` / `pendingNote`）：照推荐值往下走，并在 `update_build_progress` 里把这些题标 `pending: true`——页头和检查卡会写「还有 N 项按推荐暂定」，第 9 步检查时提醒用户回头看。
- 用户离开再回来、或者在新对话里说「接着完善」：先 `get_ontology`，看 `build`（第几步、哪些决定已经定了），从断点继续，不要重问已经答过的题。

## 流程（第 0–10 步，有模板时）

| # | 做什么 | 用哪个工具 | 人要做的决定 |
|---|---|---|---|
| 0 | **新建场景先复用核心**：读核心已有的类型、关系、指标，场景要用的就引用（`uses`）；缺的跨场景的东西提成核心变更。建核心时跳过 | `get_ontology`（场景的 `coreTypes`） | 0–1 |
| 1 | **定范围**：业务形态（DTC 电商 / B2B / 两者）、在用的平台（标已连接 / 未连接）、报表币种与时区、最常问的 3 个问题（可选）、能不能上传一份周报或投放表（可跳过） | `ask_user`（`x-kumi-step: 1`） | 3–5 |
| 2 | **盘点**：哪些平台接了、连了、缺什么 | `list_sources` | 0 |
| 3 | **取样与画像**：每个已就绪平台的关键读动作各取一页（订单取最近 30 天） | `sample_source` | 0 |
| 4 | **套模板**：按平台套映射包，按第 1 步裁剪成最小可用的本体；周报的列对到指标和分组 | `apply_platform_pack` → `save_ontology`；`read_weekly_report` → `propose_mapping` | 0–3 |
| 5 | **关系与身份**：每条跨平台的关系算覆盖率；低于 50% 的写出原因和可以直接粘贴的修复写法 | `score_links` | 3–6 |
| 6 | **口径**：按映射包的决定项（收入基数、退款、测试单、新客定义、报表时区、币种、Meta 转化口径……）出选择题，每个选项用 `preview_metric` 算出数字，推荐项对齐周报 | `preview_metric` → `ask_user` → `save_ontology` | 6–10 |
| 7 | **营销活动划分**：从活动名归纳命名规律，提议分组**规则**（「`2611_` 开头的 14 个活动 → 双 11」），不逐条分配 | `ask_user` → `save_ontology` | 1–2 |
| 8 | **基准问题**：从周报列、第 1 步的问题和模板默认问题写 10–20 道，每道写清要用的指标；用户整批勾选删改 | `save_benchmark_questions` | 1 |
| 9 | **检查与对账**：结构、说明、基准问题可答率（共享核心 ≥ 80%）、和平台后台对账（花费 ±1%、订单 ±2%）；没过的回到对应步骤 | `run_ontology_checks`、`reconcile_totals` | 0–1 |
| 10 | **提交评审**：`save_ontology` 的确认卡 → 发起评审 → 有权限的人发布 | `save_ontology`、`start_review` | 2 |

人的决定合计控制在 25 个以内。只问四类必须人定的事：口径、身份、划分、存储同意；其余用模板默认值，在说明里写清楚。

## 数据接入：缺什么连什么，都在这个对话里

用户不需要跳到别的页面。

### 缺平台数据 → 用集成构建接通（不另造轮子）

`list_sources` / `apply_platform_pack` / `sample_source` 的结果里，每个问题都带 `next` 和 `handoff`：

- **还没有这个平台的集成**（`build_integration`）或**集成缺标准读动作**（`add_actions`）：
  1. 告诉用户一句话：「要回答『各渠道 ROAS』需要 Meta 的花费数据，我们现在就在这里接上。」
  2. `load_skill integration-creator`，按它的流程做：读 `references/<平台>.md` 的「本体标准读动作」一节，**动作名、路径、参数照抄**（`list_ad_accounts`、`list_campaigns`、`get_insights`……）；已有集成就 `get_integration` 读出来**补上**动作，不另建。
  3. `save_integration`（用户确认）→ 把连接链接给用户、等用户连接账号 → `test_integration` 逐个试调读动作 → 请用户在集成页面点发布（集成发布要人点）。
  4. 回到本体构建：`list_sources` 确认这个平台已就绪，`update_build_progress` 回到原来的步骤，从断点继续（通常是第 3 步给新平台取样，再第 4–7 步做这个平台的增量）。
- **集成还是草稿 / 动作调不通**（`fix_integration`）：同样用 integration-creator 修好，请用户发布。
- **没连接**（`connect`）：把 `connectUrl` 给用户，请用户连接账号；连好后 `list_sources` 确认。
- 用户暂时接不了（等权限、等同事）：先用已就绪的平台往下走，在进度里记下，之后回来补。

### 缺团队内部数据 → 请用户上传

营销活动清单、预算、线下销售、达人名单这类平台上没有的数据：

1. `list_import_files` 看本会话的附件、资产库里的表格、能导入的类型；
2. 没有合适的文件：请用户在输入框点附件上传 CSV / Excel；资产库里有的用 `ask_user` 列出来选；
3. `preview_import`：读文件、提出「列 → 属性」的对应关系、预览前几行和校验结果，用一两句话告诉用户；
4. `import_objects`：确认卡上用户可以改对应关系；含个人信息时由工作空间所有者确认同意。导入后数据状态变成「已接通」。

周报 / 投放表不是要导入的数据，是**口径的依据**：用 `read_weekly_report` + `propose_mapping`。

### 缺设置 → 用 ask_user 问，再写进本体设置

映射包要的设置（Meta 广告账户、Google Ads 客户编号、报表时区、币种……）：

- 能从平台列出候选的（`list_sources` 里 `settings[].from` 有动作）：先 `sample_source` 调那个动作取出账户列表，做成选择题；
- 问到之后用 `save_ontology` 的设置变更（`kind: "setting"`）写进本体设置。

## 各工具怎么用

- `get_ontology { id? }`：每一步开始前、改完后读。`errors` 要清零才能发布；`warnings` 里的「缺业务说明」要补；`build` 是进度；`reconcile` 是最近一次对账。
- `list_sources`：第 2 步，以及每次接通一个平台之后。
- `sample_source { integration, action, input?, type? }`：样本行已打码，只在对话里看，**不要整段贴给用户**；告诉用户结论（「最近 30 天 412 笔订单，72% 带 UTM」）。
- `apply_platform_pack { platform, integration?, settings? }`：返回变更集 `changes`（不写入）、`problems`、`pitfalls`（向用户解释时用业务话转述）、`decisions`（第 6 步要问的决定项）。用 `save_ontology` 提交。
- `read_weekly_report { file }` → `propose_mapping { file, columns }`：「周报 8 列中 7 列对上」；数字对不上的列是第 6 步口径题的依据。
- `score_links { a, b, field, platform }`：覆盖率与修复写法；是一页样本的估计，告诉用户。
- `preview_metric { metric, period, measures? }`：给选择题的每个选项算数；`metric` 可以传还没写进草稿的指标定义。
- `reconcile_totals { period? }`：第 9 步；超出容差时共享核心不能发布，按 `notes` 找原因（时区、币种、测试单、退款），回到第 6 步。
- `run_ontology_checks`：第 9 步；把返回的 `card` 原样 `show_card` 给用户，没过的条目写了回到第几步。
- `save_benchmark_questions`：第 8 步；题目写营销人员的原话，写法见 `references/capability-questions.md`。
- `update_build_progress { step, decisions }`：见上。
- `propose_type_from_data { file | integration + action, name, title, columns?, primaryKey?, linkTo?, ontology? }`：没有模板时从数据长出类型（见「从零搭建」）。只读、不用确认；结果里的 `changes` 原样交给 `save_ontology`，样本值只在对话里看。
- `save_ontology { target?, changes, summary? }`：把变更集写进草稿（要用户确认）。确认卡就是「本体变更清单」：按组（口径、身份、划分、动作、结构、说明、设置）列出增 / 改 / 删，标「必须评审」「会自动应用」「需要所有者同意」；用户可以逐条取消、改名称和说明。每条带上 `reason`（一句业务话）和 `evidence`（`profile` 画像、`coverage` 覆盖率、`reportColumn` 周报列、`preview` 预览数字），评审人靠它们判断。**缺业务说明会被拒绝**，按拒绝原因补好再提交。`target` 是场景时，改共享核心的条目会自动拆成核心变更。只新增、不改口径的条目在本体已发布时会自动应用。
- `create_scenario { name, slug, description, uses }`：新建场景（要确认），之后 `save_ontology` 的 `target` 用返回的 id。
- `show_ontology_changes { id? }`：把草稿里待处理的变更（必须评审没通过的、要所有者同意的、被退回的、检查变化放进草稿的）整理成清单卡片。用户从「检查变化 · 让助手处理」或本体页「待处理」过来时先调它。
- 评审：`save_ontology` / `show_ontology_changes` 的结果是一张清单卡片，有「发起评审」；也可以调 `start_review`（`stepId` 用那一步的 `[step:…]` id，评审人不知道就留空让用户在确认卡里选）。评审人按组通过 / 退回；通过的条目自动写进草稿，被退回的结论带批注写回这个会话——按批注改好再用 `save_ontology` 提交。含个人信息的条目要工作空间所有者在本体页「待处理」里同意保存，你不能代替。
- 动作的「先确认」与「主管评审」（用户说「预算调整超过 20% 要先问我」「日预算调整后超过 1 万要请王主管评审」）：用 `save_ontology` 改这个动作（`kind: "action"`, `op: "update"`）。
  - 先请本人确认：`approval: { when, note }`，例如 `{ "when": "abs(params.daily_budget - object.daily_budget) > 0.2 * object.daily_budget", "note": "调整超过 20% 时先请你确认" }`。
  - 先请别人评审：`review: { when, note, reviewers }`，例如 `{ "when": "params.daily_budget > 10000", "note": "调整后的日预算超过 1 万时先请主管评审", "reviewers": ["wang@example.com"] }`。`reviewers` 写成员的邮箱（或名字），也可以写 `role:core_maintainer`（共享核心的维护者，不知道找谁时用它）、`role:owner`（工作空间所有者）、`role:scenario_owner`（这个本体的所有者）。金额按本体的主单位写（元，不是分）。
  - `note` 是一句给营销人员看的话（会出现在动作页签和评审卡上），写成「…时先请主管评审」。之后 Agent 做这个动作时会自动提交评审，通过后服务端执行，不用你再管；评审人不能改参数。改动作属于必须评审的变更，能发布的人可以直接「通过并发布」。

## 参考文件

- `references/starter-template.md`：营销起步模板（DTC 电商 / B2B）怎么按第 1 步裁剪，模板的决定项清单。
- `references/packs.md`：四个平台映射包的已知陷阱，怎么用业务话向用户解释。
- `references/questions.md`：选择题的写法与例子（收入基数三选一带数字）。
- `references/capability-questions.md`：基准问题的写法。
- `references/scratch.md`：没有模板时，各类场景（达人营销、私域社群、线下门店、小红书 / 抖音、内部 CRM）常见的对象、关系和指标，以及「达人营销」的完整例子。
