# 表单结构与题型

`module_read` 给出、`module_edit` 的 `change` 交回的都是「可编辑表单」：下面的 FormDef 里除 settings / events 以外的部分（收集规则、事件在发布页里设）。
新建时交回整份；修改时在读到的内容上改，**整份**交回。

## 结构（与平台的类型定义一致）

```text
表单结构（JSON）：
FormDef = { title: LText, description?: LText, defaultLocale: Locale, locales: Locale[], steps: Step[], endings: Ending[], theme: Theme, welcome?: Welcome | null }
Locale 只能是：zh-CN / en-US / ja-JP / ko-KR / de-DE / fr-FR。locales 是启用的语言，默认语言排第一。
LText = { "<Locale>": "文字" }。每段给填写者看的文字，都要为 locales 里的每种语言写上译文。
Step = { id, title: LText, description?: LText, items: Array<Question | Note>, logic: LogicRule[] }
Note = { kind: "note", id, content: LText }（说明文字，不是题目）
Question 公共字段 = { kind: "question", id, key, type, title: LText, description?: LText, required: boolean }
  key 是答卷数据的列名，已有的题绝对不能改 key；新题的 key 用小写字母、数字、下划线，字母开头，全表唯一。
按 type 的额外字段：
  single / dropdown：options: Option[]，randomize?: boolean
  multiple：options: Option[]，minSelect?: number|null，maxSelect?: number|null，randomize?: boolean
  image：options: Option[]（每项带 image: https 图片地址），multiple: boolean，showLabels: boolean
  nps：lowLabel: LText，highLabel: LText（0–10 分）
  rating：max: 3–10（星星个数）
  scale：min: 0 或 1，max: 2–10，lowLabel: LText，highLabel: LText
  matrix：rows: Row[]（要评价的方面），columns: Row[]（从差到好，value 依次是 "1".."n"）
  text / textarea：placeholder?: LText，minLength?: number|null，maxLength?: number|null
  email / phone：placeholder?: LText
  number：placeholder?: LText，min?: number|null，max?: number|null
  date：无
  consent：无（title 就是勾选框旁的文字，通常 required: true）
Option = { id, value, label: LText, isOther?: boolean, exclusive?: boolean, allowOther?: boolean, detailPlaceholder?: LText, detailOptional?: boolean }。value 是统计用的值，题内唯一，已有选项不要改 value。isOther: true 表示「其他」选项：每题最多一个，放在最后（随机排序时也固定在最后），文字可以是「其他」也可以是别的说法（如「以上都不是」）。allowOther 只能用在「其他」选项上，表示选中后追加一个自由填写框；detailPlaceholder?: LText 是填写框里的提示文字；detailOptional?: true 表示这个填写可以不填（默认必填）。exclusive?: true 只用在多选题的「其他」选项上，表示不与其他选项同时选中（适合「以上都不是」）。
Row = { id, value, label: LText }
LogicRule = { id, match: "all" | "any", conditions: Condition[], goTo: 某个 Step 的 id 或某个 Ending 的 id }
  跳转规则挂在步骤上：填完这一步后自上而下判断，命中第一条就跳到 goTo；都不命中去下一步，最后一步之后去第一个结束页。
  条件只能引用本步或之前步骤里的题。
Condition = { questionId, op, value? }，op：
  answered / notAnswered（不需要 value）
  eq / neq：单选、下拉填选项的 value；数值题填数字
  includes / excludes：多选填选项的 value
  gt / lt：数值题（nps / rating / scale / number）填数字；between：value 是 [低, 高]（含两端）
  contains / notContains：文本题填关键词
Ending = { id, title: LText, message: LText, image?: "https://…" | null（顶部图片，替换默认对勾；用户没给图片地址时保持原样，不要编造） }。可以有多个结束页，配合逻辑把不同的人送到不同结束页。
展示块（开始页和结束页都可以有，都可选）：imageLayout?: "top" | "side"（图片在上方 / 左右分栏）；texts?: Array<{ id, size: "lg" | "md" | "sm", text: LText, color?: "#RRGGBB" | "accent" | null }>（页面上的文字，按顺序显示；有 texts 时标题和说明以 texts 为准）；coupon?: { label?: LText, code: string }（优惠码，code 不翻译）；button?: { label: LText, url: "https://…" }（只在结束页，跳转按钮）；note?: LText（按钮下注释）。
Welcome = { enabled: boolean, title: LText, message?: LText, image?: "https://…" | null, startLabel?: LText（开始按钮文字）, …展示块 }。开始页显示在第一步之前。用户没提到的展示块保持原样；用户没给链接或图片地址时不要编造。
Theme = { accent: "#RRGGBB"（按钮、进度条、选中态）, radius: "none" | "md" | "lg" | "pill"（pill = 胶囊）, showProgress, showStepCount?（顶部「第 x 步，共 y 步」文字，缺省显示）, showDescriptions?（表单/步骤/题目标题下方的说明，缺省显示；false 时全部隐藏）, showNumbers, showLanguageSwitcher, showBranding: boolean, autoAdvance?: boolean（单选后自动跳到下一题，缺省开）, background?: "#RRGGBB", foreground?: "#RRGGBB"（正文文字色）, fontFamily?: CSS 字体名 }

```

## 题型怎么选

| 想拿到的数据 | 题型 | 要点 |
|---|---|---|
| 事实分类（一个答案） | `single`（选项少）/ `dropdown`（选项多，如省份） | 2–8 个选项，互斥且覆盖完整；可能有人选不了时加「其他」 |
| 事实分类（可多选） | `multiple` | 需要限制个数时给 `minSelect` / `maxSelect`；「以上都不是」用 `isOther` + `exclusive` |
| 看图选 | `image` | 每个选项都要 https 图片地址；用户没给图片就别用 |
| 推荐意愿 | `nps` | 0–10 分，固定问「你有多大可能把 X 推荐给朋友或同事」这一类；一份表单一道就够 |
| 满意度 / 打分 | `rating`（星星，`max` 3–10）或 `scale`（数字量表，两端写说明） | 同一份表单里同类题用同一种量程 |
| 同一组方面的评价 | `matrix` | rows 是要评价的方面，columns 从差到好、value 依次是 "1".."n"；「不知道」列放最后，不计分 |
| 原因、建议 | `textarea`（长）/ `text`（短） | 开放题最多 2 道，放在后面 |
| 联系方式 | `email` / `phone`（姓名用 `text`） | 放在最后一步；留资表单会写成本体里的「线索」 |
| 数字（年龄、人数、预算） | `number` | 给合理的 `min` / `max` |
| 日期 | `date` | |
| 授权同意 | `consent` | title 就是勾选框旁的文字，通常 `required: true` |
| 只是说明文字 | `Note`（`kind: "note"`） | 不是题目，不出现在答卷里 |

## 常见做法

- 题目 `key`：新题用有含义的小写英文（`satisfaction`、`company_size`），全表唯一；已有题目的 `key`、已有选项的 `value` 永远不改。
- 分步：每步 2–5 题，步骤标题写这一步的主题；跳转规则写在步骤上（填完这一步后判断），条件只能引用本步或之前的题。
- 不同人看到不同结束页：建多个 Ending，用 LogicRule 的 `goTo` 指向对应结束页的 id。
- 多语言：`locales` 里每种语言都要为每段文字（标题、说明、题目、选项、量表两端、结束页）写译文；默认语言排第一。
