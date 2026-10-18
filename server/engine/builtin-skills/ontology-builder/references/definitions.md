# 度量、指标、验证规则、基准问题的完整写法

`save_ontology` 在出确认卡之前会跑和发布检查同一套结构校验：缺字段、引用写错、维度对不上，都会带改法退回（没写进草稿，用户也没看到确认卡）。照下面的完整例子写，一次就能过。引用一律写**名字**（`name`，英文小写），不写标题（「达人」）。

## 度量（kind: "measure"）

```json
{ "op": "add", "kind": "measure", "name": "collab_cost",
  "value": { "name": "collab_cost", "on": "collaboration", "agg": "sum", "property": "cost", "time": "publish_date", "title": "合作费用" } }
```

- `on`：作用于哪个类型（类型名）。**必填**。
- `property`：只写属性名（`"cost"`），不写成 `"collaboration.cost"`。`agg` 是 `count` 时可以不写。
- `agg`：`sum` / `count` / `count_distinct` / `avg` / `min` / `max`。
- `time`：按哪个日期属性切「上个月」；不写时用类型的时间属性。
- `filter`（可选）：只算一部分，例如排除测试单 `"!(influencer_name in ['路人甲', '小白测试号'])"`、只算获得记录 `"kind == '获得'"`。**排除哪些、分母算哪些记录是业务决定，先用选择题问用户**，不要自己定。filter 只能用这个类型的属性；写了不存在的属性、把关系名当属性（`member_po != null`）会报错。
- **排除对不上名单的记录**（流水里的会员号在会员表里找不到）：写成按关系筛 `"exists(link.<关系名>)"`（只算关联到了会员的记录），只看对不上的写 `"!exists(link.<关系名>)"`。**不要把现在对不上的编号写死**成 `!(member_no in ['M3050', 'M0999'])`——以后新来的对不上的记录不会被排除，会被退回。
- 按人数算用 `count_distinct`（同一类型上按人去重）：`{ "on": "member_points.points_record", "agg": "count_distinct", "property": "member_no", "title": "会员人数" }`，算的是「有记录的人数」。只算有某种记录的人（「有订单的会员」）要加上同样的 `filter`（`"order_amount > 0"`），否则只有兑换记录、没下单的人也会算进分母。
- **分母是另一个类型的数**（「订单金额 ÷ 该等级在会员表里的全部人数」）：两个类型之间有关系（积分流水 → 会员）就能算——分子 `{ "on": "member_points.points_record", "agg": "sum", "property": "order_amount" }`，分母 `{ "on": "member_points.member", "agg": "count" }`，维度写两边都对得齐的 `member_points.member.level`。分母一侧的度量不写 `time` 时不按期间切（是「现在有多少」）。两个类型之间没有关系时算不出来，这个选项不能推荐。
- 只能写上面这些字段（外加 `description`）；不认识的字段会被退回。

## 指标（kind: "metric"）

```json
{ "op": "add", "kind": "metric", "name": "cost_per_engagement",
  "value": { "name": "cost_per_engagement", "title": "单次互动成本", "description": "合作费用 ÷ 互动数，回答「哪个平台、哪个达人花得值」。",
    "type": "ratio", "numerator": "collab_cost", "denominator": "collab_engagements",
    "dimensions": ["influencer", "influencer.platform", "campaign"], "grains": ["day", "week", "month"],
    "timezone": "Asia/Shanghai", "currency": "CNY", "perspective": "ours", "format": "currency" } }
```

- `type`：`simple`（写 `measure`）/ `ratio`（写 `numerator`、`denominator`）/ `derived`（写 `expr`，只引用指标名）。分子分母的度量要么草稿里已有，要么放进**同一批** changes。
- `dimensions`：能按什么拆。本类型的属性名（`campaign`），或一跳关系那头的类型（`influencer`，按单个达人拆）和「类型.属性」（`influencer.platform`）。**有关系时把对方类型本身也加上**，否则答不了「哪个达人最贵」（漏了的话服务端会自动补上，确认卡上写「已自动加上按『达人』拆」，用户可以取消）。不拆写 `[]`。
- 场景里的类型名带场景前缀（`member_points.member`），维度写全名、全名.属性（`member_points.member.level`）、短名（`member.level`）都认；退回时列出的「这个指标能用」原样写就能过。
- `multiplier`（只用于 `ratio`）：结果再乘一个数。每千次阅读成本：

```json
{ "name": "cost_per_mille", "title": "每千次阅读成本", "description": "成本 ÷ 阅读数 × 1000，回答「每一千次阅读花多少钱」。",
  "type": "ratio", "numerator": "cost_total", "denominator": "reads_total", "multiplier": 1000,
  "dimensions": ["channel"], "perspective": "ours", "format": "currency" }
```

  不要写 `scale`、`factor` 这类字段（会被退回）；度量本身不能乘。
- `timezone` / `currency` 不写时按本体设置补上。
- `restatementDays`：数据来自广告平台或 GA4、最近几天的数之后还会变（平台回补）时写回补天数（Meta 转化 28、Google Ads 转化 30、GA4 2；不回补写 0）。发布检查只看这个字段，不看说明文字。

## 验证规则（kind: "constraint"）

验证规则是**写入数据时必须成立的检查**，不是筛选规则：

```json
{ "op": "add", "kind": "constraint", "name": "cost_not_negative",
  "value": { "name": "cost_not_negative", "on": "collaboration", "check": "cost >= 0", "severity": "error", "message": "合作费用不能是负数", "description": "录入合作记录时费用不能是负数，防止填错。" } }
```

- 只有这几个字段：`name`、`on`、`check`（表达式）、`severity`（`error` 拒绝写入 / `warn` 只提醒）、`message`、`description`，以及可选的 `triggers`、`excludeFromStats`。
- `excludeFromStats: true`：这条规则的本意是「这些数据不算进统计」（任何语言说的都一样，按意思判断）。同一批里要有作用在同一类型上、带 `filter` 的度量，否则退回；只在录入时提醒的不写。
- `type: "exclusion"`、`target`、`condition` 这类写法不支持，会被拒绝。要在指标里排除测试单，用度量的 `filter`（见上）。
- `check` 要引用属性；`"true"`、`"1 == 1"` 这种永远成立的会被拒绝。只是想说明一件事（「对不上的会归到未关联」）写进关系或类型的说明。
- 用户在选择题里选了「排除 X」之后，改口径的那一批变更里**必须**有带 `filter` 的度量，否则整批退回。描述效果前先 `preview_metric` 算包含 / 不包含（同一期间），把对比写进 `evidence.preview`。

## 按名称规律分类 → 分群（kind: "segment"）

用户想按名称里的规律给对象分类（「按活动名里的投放目的分：销量-合创 / 销量-图文 / 大组」）：在场景里**每一类建一个分群**，条件写名称规律。

```json
{ "kind": "segment", "op": "add", "name": "goal_sales_cocreate",
  "value": { "title": "销量-合创", "on": "campaign", "where": "contains(name, '销量-合创')",
             "description": "活动名里带「销量-合创」的活动，回答「销量-合创这类活动花了多少、ROAS 多少」时用" } }
```

- `on` 写要分类的类型，场景引用（`uses`）的公共类型也行；`where` 用 `contains(name, '…')`、`startsWith(name, '…')`，可以用 `||` 合并几种写法。
- 常见的几类各建一个，其余先不分（或问用户要不要建「其他」）。分群建好后，问「销量-合创这类活动花了多少」就按它算。
- **分群看哪段时间写在 `window`**：按期间筛（「上个月订单金额超过 1000 的会员」）用 `metric('<指标名>', 'last_month') > 1000`，`window` 写同一个期间预设；条件只有沿关系的汇总（`sum(link.流水, 订单金额) > 1000`，全部时间累计）时写 `"window": "cumulative"`，标题、说明也写「累计」。没写 `window` 的累计条件、期间和条件对不上的会被退回（看 `window`，不看标题里写的「上个月」）。
- **不要用分组规则（`groupingRule`）**：分组规则只在公共本体里生效，作用是把对象归到团队维护的目标对象上（例如把 `2611_` 开头的活动归到营销活动「双 11」，要一条手动关联）；场景里提交会被退回。退回后也不要转去往公共本体写分组规则或负责人规则绕过。

## 基准问题（save_benchmark_questions）

```json
{ "questions": [
  { "input": "上个月各平台达人的单次互动成本", "types": ["collaboration", "influencer"], "metrics": ["cost_per_engagement"] },
  { "input": "哪个达人最贵", "types": ["influencer"], "metrics": ["cost_per_engagement"] }
] }
```

- `types` / `metrics` 写名字；写了标题也认（会换成名字），对不上的当场退回并列出现有的名字。
- 先让用户整批勾选（见 `questions.md` 的「勾选清单」），再保存。

## 选项里的数字

选择题每个选项的数字都用 `preview_metric` 算：还没写进草稿的度量可以放进 `measures`，或直接写在指标的 `numerator` / `denominator` / `measure` 里（`{ "on": "collaboration", "agg": "sum", "property": "cost", "title": "合作费用" }`）。从文件长出的类型要先发布、导入（`pendingImports`）才算得出数；**不要用 bash 读文件手算**。
