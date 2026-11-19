# 表单结构与题型

`module_read` 给出、`module_edit` 的 `change` 交回的都是「可编辑表单」：下面的 FormDef 里除 settings / events 以外的部分（收集规则、事件在发布页里设）。
新建时交回整份；修改时在读到的内容上改，**整份**交回。

## 结构（与平台的类型定义一致）

```text
表单结构（JSON）：
FormDef = { title: LText, description?: LText, defaultLocale: Locale, locales: Locale[], steps: Step[], endings: Ending[], theme: Theme, welcome?: Welcome | null }
Locale 只能是：zh-CN / en-US / ja-JP / ko-KR / de-DE / fr-FR / ar。locales 是启用的语言，默认语言排第一。
LText = { "<Locale>": "文字" }。每段给填写者看的文字，都要为 locales 里的每种语言写上译文。
Step = { id, title: LText, description?: LText, items: Array<Question | Note>, logic: LogicRule[] }
Note = { kind: "note", id, content: LText, size?: "lg" | "md" | "sm"（大 / 中 / 小，缺省中）, color?: "#RRGGBB" | "accent" | null }（说明文字，不是题目）
Question 公共字段 = { kind: "question", id, key, type, title: LText, description?: LText, required: boolean, name?: string, showIf?: ShowIf | null }
  key 是答卷数据的内部存储键，已有的题绝对不能改 key；新题的 key 用小写字母、数字、下划线，字母开头，全表唯一。
  name 是字段名（导出的列名、提交 API 的字段名），用户要求起字段名时写这里；不写 = 用题目文字。
  showIf 是显示条件：满足时才显示这道题，不满足时不显示、不用回答、答案不提交。ShowIf = { match: "all" | "any", conditions: Condition[] }，条件只能引用排在这道题前面的题（前面步骤的，或同一步里在它上面的）。
  同一个问题要按前面的答案给不同人看不同版本（如按人群给不同选项）时，优先把各版本放在同一步、各自设 showIf，而不是拆成多步再用跳转规则绕。
  题目等文字里可以**引用前面题的答案**：写成 {{a:题目id}}（id 就是被引用那道题的 id），填写时换成那个人自己的答案。
  能放引用的位置：题目的 title / description、说明块的 content、步骤的 title / description、量表与 NPS 的 lowLabel / highLabel、placeholder、结束页的文字。
  不能放的位置：选项的 label、矩阵的行列标签、表单标题与说明、开始页。
  被引用的题必须同时满足（否则引用会落空，发布会被拦下）：在**前面的步骤**里（同一步不行，离开本步前它还没提交）；required: true；自己没有 showIf；所在步骤不会被跳转规则绕过。
  **引用落空时会怎样**：题目和说明块自己的文字里的引用落空（来源题这次没显示、或没答），**这个 item 整个跳过**，填写者看不到残句；
  一步里的东西全跳过了，那一步也会被自动穿过去。所以来源是继承题、有可能一项都继承不到时，题干里的引用是安全的，发布不会被拦。
  但**步骤的 title / description 和结束页的文字没有「跳过」这个出口** —— 那几个位置的引用一旦可能落空，发布还是会被拦下，别把继承题引到那里去。
  题型只能是 single / dropdown / image（单选）/ text / textarea / email / phone / number / date / nps / rating / scale；multiple、matrix、consent 不能被引用。
  用户要「针对上一题的选择追问」「把上一题的答案带到这里」时就用它。来源题不是必填就顺手把它改成 required: true，别因此放弃引用；
  确实做不到时（比如来源是多选题、或和引用它的题在同一步）要在回复里说明原因并给出替代方案（改题型、拆成两步），不要默默不做。
  改写含引用的文字时，占位符原样保留。
  **选项继承**：选择题和矩阵可以写 optionsFrom = { questionId: "来源题 id", mode: "selected" }，
  意思是「这道题的选项 = 他在来源题里选中的那几项」（矩阵继承的是行）。设了它就不用再写 options / rows。
  来源题必须是**多选题**（multiple，或 multiple: true 的 image），并且和被引用的题一样：在前面的步骤里、required: true、
  自己没有 showIf、所在步骤不会被跳转绕过。用在「先多选问『哪些』，再追问『其中最主要的是哪个』」
  「对他选中的每一项逐个打分」这类地方。
  ⚠️ 这两个能力要配着用：**多选题不能被 {{a:…}} 引用**，但可以先用 optionsFrom 把它收敛成一道单选，
  再在后面的题干里引用那道单选。用户说「后面的题要带上他选的那个场景」而来源是多选时，就走这条路，不要直接放弃。
  来源题里有两种选项**带不下去**：exclusive 的（「以上都不是」），以及**没开 allowOther 的「其他」**
  （继承过去只能是「其他」两个字，选了等于没说；开了 allowOther 的「其他」照常继承，带过去的是他自己填的那个词）。
  只勾了这些的人一项都继承不到，会看不到这道题 —— 要提醒用户。
  这时**后面题干里引用这道继承题的题目也会跟着跳过**（见下面「引用落空」），不会出现残句，所以不必因此放弃引用。
按 type 的额外字段：
  single / dropdown：options: Option[]，randomize?: boolean，optionsFrom?: 见上
  multiple：options: Option[]，minSelect?: number|null，maxSelect?: number|null，randomize?: boolean，optionsFrom?: 见上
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
Option = { id, value, label: LText, isOther?: boolean, exclusive?: boolean, allowOther?: boolean, detailPlaceholder?: LText, detailOptional?: boolean }。value 是统计用的值，题内唯一，已有选项不要改 value；**新选项的 value 按标签写成小写下划线形式**（如 label 是 High heels 就写 high_heels）—— 它会直接出现在 CSV 导出里，写成 option_3 导出来看不出是哪一项；中日韩等非拉丁文字的标签留空不写，由系统生成。isOther: true 表示「其他」选项：每题最多一个，放在最后（随机排序时也固定在最后），文字可以是「其他」也可以是别的说法（如「以上都不是」）。allowOther 只能用在「其他」选项上，表示选中后追加一个自由填写框；detailPlaceholder?: LText 是填写框里的提示文字；detailOptional?: true 表示这个填写可以不填（默认必填）。exclusive?: true 只用在多选题的「其他」选项上，表示不与其他选项同时选中（适合「以上都不是」）—— 所以**一题最多一个互斥选项，而且它必须占着那个「其他」位**：一题既要真正的「其他」又要互斥，或者要两个互斥选项，现在表达不了，碰上了要照实告诉用户。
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
Theme = { accent: "#RRGGBB"（按钮、进度条、选中态）, radius: "none" | "md" | "lg" | "pill"（pill = 胶囊）, showProgress, showStepCount?（顶部「第 x 步，共 y 步」文字，缺省显示）, showFormDescription? / showStepDescription? / showQuestionDescription?（表单说明 / 步骤说明 / 题目说明，分开管，缺省显示）, showFormTitle?（页头的表单标题，缺省显示）, showStepTitle?（页头的步骤标题，缺省显示）, showNumbers, showLanguageSwitcher, showBranding: boolean, autoAdvance?: boolean（单选后自动跳到下一题，缺省开）, background?: "#RRGGBB", foreground?: "#RRGGBB"（正文文字色）, fontFamily?: CSS 字体名 }

```

## 题型怎么选

| 想拿到的数据 | 题型 | 要点 |
|---|---|---|
| 事实分类（一个答案） | `single`（选项少）/ `dropdown`（选项多，如省份） | 自己设计时 2–8 个选项（用户列了就照单全收）；可能有人选不了时加「其他」 |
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
- 只问一部分人：给题目写 `showIf`（条件只能引用前面的题，同一步里在它上面的也行）；同一个问题的几个人群版本放同一步、各设 `showIf`。
- 选项继承：「其中最主要的是哪个」写 `optionsFrom`，选项留空；来源题在更前面的一步、必填、自己没有 `showIf`。
- 引用答案：`{{a:题目id}}` 只引用前面步骤的必填单选 / 文本 / 数值类题；多选的答案先用继承收窄成单选再引用。
- 「否则去」：`Step.fallback` 写后面某一步或某个结束页的 id，规则都不命中时去那里（缺省 = 下一步）。
