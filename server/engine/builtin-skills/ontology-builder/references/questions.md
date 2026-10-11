# 选择题的写法

本体构建的 `ask_user` 会被检查（不合规就退回并写明改法）：每批 ≤ 10 题、开「全部按推荐」、单选每题 2–6 个选项、多选（勾选清单）2–20 项、有推荐项（同时是 default）和推荐理由、每个选项写依据，**口径题**单选的依据里要有数字；不出现建模术语。

## 题目种类（x-kumi-kind）

| 种类 | 例子 | 要数字吗 | 数据要先导入吗 |
|---|---|---|---|
| `metric` 口径题 | 人均订单金额按笔数还是按会员人数；测试单算不算进 | 要（`preview_metric` 算的） | 要 |
| `structure` 结构题 | 成本按元还是按分存；用什么区分每一条 | 不要 | 不要 |
| `handling` 处理方式题 | 手机号导不进去怎么办；对不上会员名单的流水怎么办 | 不要 | 不要 |
| `scope` 范围题 | 放进哪个场景；先做哪块业务（第 1 步） | 不要 | 不要 |

写在题上（`"x-kumi-kind": "structure"`）或表单顶层（整批同一种）。没写时按题目认：题目里有「口径」「怎么算」「按……算」「分母」「算不算进」的当口径题，认不出的不要求数字。

- 选项要有给人看的 `title`：勾选清单的 `const` 可以是 `q1`，但 `title` 写题目原话；只有标识（`q1`、`cost_total`）会被退回。写了 `items.enum` 的，用 `enumNames`（和 enum 一一对应）带上文字也行。
- 「自己填」：单选里加 `{ "const": "custom", "title": "自己填", "x-kumi-other": true }`，选中后用户直接输入，回答的值是他填的文字（场景名、活动名这类）。

- 推荐项：只在推荐的那个选项上写 `"x-kumi-recommended": true`，并把这题的 `default` 写成它的 `const`；其他选项**不写**这个键（写 `false` 也行，当作没写）。只写了 `default` 的，`default` 那个选项就当推荐项。
- 同一题被退回第 2 次起，错误里会附一份按你的内容改好的完整 `form`：照抄（按提示补上数字）再问。
- 自动补上、不退回的：有 `oneOf` 没写 `"type": "string"`；多选写成 `items.enum`（换成 `oneOf`，`default` 当推荐，没写就全勾）；单选没写推荐理由（用推荐项的说明补）；`x-kumi-step` 写在每题上（提到顶层）。
- 不要求的：第 1 步时区 / 币种选项的说明；「两个都要」「都不要」「其他」这类组合选项的数字；勾选清单的推荐理由和选项说明。
- **数字要有出处**：选项说明里的金额、百分比、带小数或上千的数，要能在本会话 `preview_metric` 的结果里找到（可以四舍五入，不要自己加减——「¥1,367,000 − ¥180,000」这种自己算的数会被退回）。按销售、门店拆的数用 `groupBy` 算出来；数据还没导入就先发布、导入，再出带数字的口径题。
- 题按你写的顺序显示（第 1 步的时区、币种排在最后）。
- **提问失败也不能替用户做决定**：口径、身份、划分、存储同意（例如「哪些算测试单」）必须用户选。实在问不出去时，用最简单的单选题（2–3 个选项）再问一次，或者直接告诉用户「这一项需要你来定」，等用户回答，不要自己写进本体。

## 例子：收入基数（第 6 步）

先用 `preview_metric` 把三个选项各算一遍（同一个期间，例如上个月），再出题：

```json
{
  "title": "确认收入口径",
  "x-kumi-step": 6,
  "x-kumi-accept-recommended": true,
  "type": "object",
  "properties": {
    "revenue_basis": {
      "type": "string",
      "title": "「收入」按哪种算？",
      "x-kumi-reason": "和你上传的周报里 9 月的 ¥1,102,000 一致",
      "default": "net_ex_tax_shipping",
      "oneOf": [
        { "const": "gross", "title": "实付金额（含税、含运费）", "description": "9 月 = ¥1,284,000" },
        { "const": "net_ex_tax_shipping", "title": "不含税、不含运费", "description": "9 月 = ¥1,102,000 · 与周报一致", "x-kumi-recommended": true },
        { "const": "net_after_refunds", "title": "再扣掉退款", "description": "9 月 = ¥1,051,000 · 比周报少 4.6%" }
      ]
    }
  },
  "required": ["revenue_basis"]
}
```

## 例子：定范围（第 1 步，可以没有数字）

- 业务形态：DTC 电商（推荐：你们接了 Shopify）/ B2B 线索 / 两者都有
- 报表时区：东京（推荐：和店铺后台一致）/ 北京 / 洛杉矶
- 你们最常问的 3 个问题（可选的多行开放题，不能必填）

## 例子：勾选清单（第 8 步，保留哪些基准问题）

整批勾选用多选（`type: "array"`），2–20 项，`default` 是推荐保留的那些；每项的说明写能不能回答、用到什么，不要求数字：

```json
{
  "title": "这些基准问题保留哪些？",
  "x-kumi-step": 8,
  "x-kumi-accept-recommended": true,
  "type": "object",
  "properties": {
    "keep": {
      "type": "array",
      "title": "保留哪些",
      "x-kumi-reason": "都能用现在的数据回答",
      "default": ["q1", "q2"],
      "items": { "oneOf": [
        { "const": "q1", "title": "上个月各平台达人的单次互动成本", "description": "能回答 · 用到单次互动成本", "x-kumi-recommended": true },
        { "const": "q2", "title": "哪个达人最贵", "description": "能回答 · 按达人拆", "x-kumi-recommended": true },
        { "const": "q3", "title": "小红书上粉丝最多的达人是谁", "description": "能回答 · 用到达人名单" }
      ] }
    }
  }
}
```

## 写法要点

- 问业务问题，不问建模问题：「一个客户可能有几个邮箱？」而不是「客户的基数」。
- 选项说明写**他们自己的数**和差多少，推荐理由写和什么一致。
- 一批按影响排序，低影响的放后一批；用户选「先按推荐，之后再看」的题，`update_build_progress` 标 `pending: true`。
- 不出题的：AI 指令和验证规则的触发词（`triggers`）由你按营销人员的说法直接写（见 SKILL.md 硬性规则 1），用户不用填。
- 用户的语言出题；英文 "Which campaign does this order count toward?"，日文「この注文はどのキャンペーンに数えますか？」。
