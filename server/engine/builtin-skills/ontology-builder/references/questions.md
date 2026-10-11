# 选择题的写法

本体构建的 `ask_user` 会被检查（不合规就退回并写明改法）：每批 ≤ 10 题、开「全部按推荐」、每题 2–6 个选项、有推荐项（同时是 default）和推荐理由、每个选项写依据，第 1 步以外的依据里要有数字；不出现建模术语。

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

## 写法要点

- 问业务问题，不问建模问题：「一个客户可能有几个邮箱？」而不是「客户的基数」。
- 选项说明写**他们自己的数**和差多少，推荐理由写和什么一致。
- 一批按影响排序，低影响的放后一批；用户选「先按推荐，之后再看」的题，`update_build_progress` 标 `pending: true`。
- 不出题的：说明和约束的触发词（`triggers`）由你按营销人员的说法直接写（见 SKILL.md 硬性规则 1），用户不用填。
- 用户的语言出题；英文 "Which campaign does this order count toward?"，日文「この注文はどのキャンペーンに数えますか？」。
