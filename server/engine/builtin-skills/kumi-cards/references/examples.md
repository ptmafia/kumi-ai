# 卡片范例

## 投放日报顶部的 KPI（数据来自 call_report）

```json
{
  "type": "kpi",
  "title": "近 7 天投放",
  "subtitle": "10/1–10/7 · 对比前 7 天 · CNY",
  "data": {
    "items": [
      { "label": "花费", "value": { "$ref": "call_report#/totals/spend" }, "unit": "currency:CNY", "compare": { "value": { "$ref": "call_report#/previous/spend" }, "label": "前 7 天" }, "goodWhen": "down" },
      { "label": "转化", "value": { "$ref": "call_report#/totals/conversions" }, "compare": { "value": { "$ref": "call_report#/previous/conversions" }, "label": "前 7 天" }, "goodWhen": "up" },
      { "label": "CPA", "value": { "$calc": { "op": "ratio", "args": [{ "$ref": "call_report#/totals/spend" }, { "$ref": "call_report#/totals/conversions" }] } }, "unit": "currency:CNY", "goodWhen": "down" },
      { "label": "ROAS", "value": { "$calc": { "op": "ratio", "args": [{ "$ref": "call_report#/totals/revenue" }, { "$ref": "call_report#/totals/spend" }] } } }
    ]
  }
}
```

## 三版文案让用户挑

```json
{
  "type": "compare",
  "title": "双十一主文案，选 1–2 版",
  "data": {
    "select": "multi",
    "score": "stars",
    "items": [
      { "id": "A", "title": "A · 主打满减", "body": "满 300 减 80，新客首单再送 50", "tags": ["促销"], "meta": [{ "label": "字数", "value": "18" }] },
      { "id": "B", "title": "B · 主打品质", "body": "十年老店，每一件都经得起比较", "tags": ["品牌"] },
      { "id": "C", "title": "C · 主打限时", "body": "只到 11 月 11 日 24 点，错过等一年", "tags": ["紧迫感"] }
    ]
  },
  "actions": [
    { "id": "use", "label": "用选中的版本", "kind": "reply", "style": "primary", "requires": "selection" },
    { "id": "keep", "label": "存起来", "kind": "save" }
  ]
}
```

## 一张表单收齐 brief 信息

```json
{
  "title": "这次活动的几个关键信息",
  "description": "决定预算怎么分、文案往哪个方向写",
  "form": {
    "type": "object",
    "properties": {
      "goal": { "type": "string", "title": "目标", "oneOf": [{ "const": "acquire", "title": "拉新" }, { "const": "convert", "title": "转化" }, { "const": "brand", "title": "品牌" }], "x-kumi-widget": "choice", "default": "convert" },
      "budget": { "type": "number", "title": "总预算", "minimum": 0, "x-kumi-unit": "currency:CNY", "default": 50000 },
      "start": { "type": "string", "title": "开始日期", "format": "date" },
      "channels": { "type": "array", "title": "渠道", "items": { "oneOf": [{ "const": "meta", "title": "Meta" }, { "const": "google", "title": "Google" }, { "const": "email", "title": "邮件" }] }, "minItems": 1 }
    },
    "required": ["goal", "budget"]
  }
}
```
