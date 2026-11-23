---
name: plan-messaging
description: 用 Kumi 自带的企划模块做落地页企划（日本 LP 制作里设计开工前要逐项确认的部分：诉求设计 → 构成 → 线框），以及第 1 幕「诉求设计」的做法——画像（JTBD）、商品 / 竞品 / 渠道 / 数据 / 目标卡、诉求轴、选择我们的理由、时代气氛、价值主张文案。AI 产出的都是候选，用户在企划里对照后采用才成为定稿。用户要「先做个企划」「想清楚给谁、卖什么、凭什么」，或在企划里改诉求设计时使用；第 2 幕读 plan-outline，第 3 幕读 plan-wireframe。
metadata:
  builtin: "true"
  version: "1.0"
---

# 企划（plan）与第 1 幕：诉求设计

企划不是英文意义上的 plan（日程），而是一份**分阶段、逐项确认过的提案**：先定写给谁、说什么、凭什么让人信（诉求设计），再定按什么顺序说（构成），最后画出低保真的页面骨架、文案写成能直接用的完稿（线框）。它是之后做落地页的依据，页面上线后还继续当作「这页为什么这样做」的背景。

**AI 出候选，人采用后才成为定稿。** 你用 `module_edit` 交的任何内容都只是这一幕的**待采用候选**，不会改定稿；用户在企划里对照（诉求设计按卡片、构成按区块的差异审阅、线框按块）后全部或逐项采用。只有用户在对话里明确说「就用这个 / 采用 / 应用」时，你才用 `module_adopt` 帮他采用。

## 工具

- `module_create { module: "plan", name, initial? }`：新建企划，`initial` 只能带输入 `{ intake: { lpType?, refs?, notes?, language?, methodology?, designSpecId? } }`（见下「输入」）。三幕的内容一律之后用 `module_edit` 交候选。
- `module_read { id, part? }`：读当前修订号 `rev` 和内容。不写 `part` = 概览：阶段、能否进下一幕（canLeave）、过时（outdated）、语言、要读的类型 / 品味技能（skills）、输入与**素材全文（materials）**、诉求设计与构成的定稿、线框块名、各幕缺项（gaps）、待采用候选的摘要（candidates：hash、items、是否作废）。`part` 可写 `messaging` / `outline` / `wireframe`（含线框全文）/ `intake` / `brief`（构成读的简报文字）/ `brief:wireframe`（线框读的简报）/ `candidate:messaging` 等（候选全文）。
- `module_edit { id, baseRev, label, change }`：`change = { act: "messaging" | "outline" | "wireframe", objects: [...], request: "用户这次的原话" }` 把对象叠成这一幕的候选（同一个对话里接着交会叠到同一份候选上）；`change = { intake: {...} }` 改输入（直接生效）。对象不合法整笔不生效；内容不完整不会拦，结果里列出缺项（`summary`、`candidate.gaps`）。
- `module_adopt { id, act, hash, items? }`：按候选 hash 采用（全部，或 `items` 里列的几项）。hash 对不上、或审阅期间那一幕被改过（候选作废）时会被拒，照结果说明告诉用户。
- `module_undo { id }`：撤回这个对话里最近一笔 AI 修订（包括你帮用户的采用）。
- 调研：有 `web_search` / `web_fetch` 时**先调研再动笔**，出处写**完整 URL**；没有这两个工具时只用素材、本体与背景信息，缺的照实说。
- 本体与背景：`find_context`（主推、目标、竞品动态、策略……）、对象查询工具（商品、受众分群、活动的真实数据）——用户引用的对象内容已在 `materials` 里，更多背景按需查。定诉求轴前用 `find_context { objects: [商品名], types: ["abtest.conclusion"] }` 看这个商品以前的 A/B 测试结论（哪种诉求赢过），给画像定诉求时用 `find_context { objects: [画像名或它的人群名], types: ["onsite.conclusion"] }` 看以前对这群人弹过什么、效果如何；照 `cite` 引用、沿着赢的方向写。
- `ask_user`：需求不清时用选择题问一次；能做时直接做。

## 每一轮怎么做

1. **先 `module_read`**，以读到的**当前定稿**为基线（用户可能在企划里手改过；不要靠你在对话里的记忆）。
2. 看 `skills`：`lpType` 不为空时 `load_skill` 那一个类型技能（只有它挂着，规则优先于默认做法）；品味技能（`taste`）在线框阶段读。
3. 有调研工具就先调研（见 `references/lp-appeal-analysis.md`「Every item is filled in」），然后按下面的对象协议**分几笔** `module_edit`（例如：画像一笔、卡片一笔、诉求轴 + 选择理由 + 时代气氛一笔、文案一笔），每笔一句 `label`、带上用户原话 `request`。
4. 结果里有缺项就补写那几个对象（同一个对话里接着交，会叠到同一份候选上），**最多补两轮**；仍缺就如实告诉用户缺什么、为什么。
5. 写完告诉用户：候选已经在企划里，请对照后采用（或说清哪几项改了什么）；用户说「采用」才 `module_adopt`。
6. 构成与线框要在**采用过**的上一幕基础上写：诉求设计里还没有采用过画像时不能写构成，构成不到 3 块不能写线框（会被拒 `plan_step_locked`）。`outdated` 为 true 时上游变了，告诉用户可以「保留」或「重新生成」，由用户决定。

## 产物语言

`module_read` 里的 `language`（zh / en / ja）就是这份企划所有产物的语言，**一次请求内固定**：每个对象的每个文字字段、栏位标签都用它；用户在对话里用别的语言说话、素材或品牌是别的语言，也不换。和用户对话用用户的语言。商品名、品牌名、公司名保持素材里的原文写法，不翻译、不音译。

## 输入（intake）

`lpType`（site / long-form / article / survey / catalog / other，或用户自己写的类型名）、`refs`（引用：`{ kind: "object" | "asset", id?, type?, title, slot: audience | product | channel | goal | inspiration | reference, note? }`，本体对象 / 背景记录 / Kumi 资产，`note` 是「参考它的哪部分」）、`notes`（补充说明）、`attachments`、`language`、`methodology`（`preset:<slug>` / `object:<oid>` / 空）、`designSpecId`。引用的内容由平台现取放在 `materials` 里：**素材是最高优先级的事实**，复用它的具体说法，不和它矛盾；读不到的引用标着 could not be loaded，不要编它的内容。

## 诉求设计的对象协议（act: "messaging"）

整个做法（研究、画像、竞品、诉求轴、选择理由、时代气氛、文案）在 `references/lp-appeal-analysis.md`，**动笔前读完**。三部分结构固定：01 前提信息（画像 → 商品 → 竞品 → 渠道 → 数据洞察〔素材里有实测数据才写〕→ 转化目标）、02 策略分析（诉求轴 → 选择理由）、03 价值主张（文案）。

每个对象写在 `objects` 数组里，顺序同上：

- 画像（1–3 个，最典型的在前；素材已经定义了画像就原样用它，不另加）：
  `{ "type": "persona", "name": "<短而鲜明的画像名>", "analysis": [{ "key": "situation" | "problems" | "criteria" | "worries" | "habit", "bullet": "<栏位标签>", "point": "<结论短句>", "details": "<详情，句末带出处>" }] }`
  恰好这五栏、这个顺序：situation = 要完成的任务（「当…时，我想…，好让…」/「…とき、…したい。そうすれば…」）；problems = 推力（现在的做法哪里不行）；criteria = 拉力（更好的未来是什么样、新做法要做到什么才能赢）；worries = 顾虑（换用前怕什么）；habit = 习惯（现在怎么将就、为什么不想换）。时代气氛里影响他们的发现写进相关的那一栏。
- 卡片（各一张）：`{ "type": "overview", "facet": "product" | "competitor" | "channel" | "data" | "goal" | "benefit", "title", "summary", "points": [...] }`
  - product：`features`、`credibility`（实绩、奖项、认证）、`purchase`（价格、优惠、支持）、`functional`、`emotional`。
  - channel：`source`、`keywords`（搜索词与广告文案）、`device`、`promise`（广告承诺了什么）、`arrival`（到达时的心情与认知）。
  - goal：`conversion`（唯一的那个行动）、`success`、`prior`（之前的一步）、`barrier`（阻碍）。
  - data（只在素材里有实测数据时）：每条洞察一个点，不写 key，`bullet` 是带数字的发现、`details` 是对这页的意义 + 出处。
  - competitor：每个竞品一个点带 `kind`（"direct" / "indirect"），`bullet` 是名字、`details` 从这些消费者的角度写为什么选它、又嫌它什么（不和我们比）；直接竞品 ≥2、间接竞品 ≥2，按目标市场里的心智份额排；最后恰好一个 `{ "kind": "baseline", ... }`：品类里谁都有的东西。
  - benefit（选择我们的理由，≥2 条）：`{ "bullet": "<读者自己的话说的好处>", "axis": "<对应的诉求轴，逐字抄>", "proof": "<让它成立的商品事实>", "edge": "<为什么同时胜过直接竞品、间接竞品和行业常规>" }`。
- 诉求轴（3–5 条，从画像一侧推导，不从商品一侧）：`{ "type": "axes", "items": [{ "bullet": "<轴，短语>", "point": "<结论短句>", "details": "<回应谁的哪个推力 / 顾虑 / 标准>" }] }`
- 时代气氛（3–5 条，不展示，给文案与构成用）：`{ "type": "zeitgeist", "points": [{ "bullet", "point", "details": "<是什么、这群人怎么经历它、出处>" }] }`
- 文案（价值主张，一批 20 条）：`{ "type": "copies", "action": "append" | "replace", "items": [{ "headline", "subhead", "reference", "use": "hook" | "explore" | "emotion" | "logic" | "trust" | "compare" | "reassure" | "convert" }] }`
  规则见 `references/lp-appeal-analysis.md`「Value proposition — catch copies and the first-view test」与文案规则（中文 / 英文页读 `references/copywriting-general.md`，日文页读 `references/copywriting-ja.md` 和 `references/copy-principles-ja.md`）：8 种用途各 ≥2 条、≥4 条带 `reference`、两段式（逗号断开）≤6 条、不写最高级与催促。`append` 追加一批（用户已有的采用 / 避免 / 核心保留）；`replace` 换掉文案池（只留用户避免过的，新批第一条成为核心）。
- `{ "type": "reset" }`：从头来（清掉画像、卡片、诉求轴、时代气氛；文案池保留），之后重发整份。

**每条的 `point`**：这一条的结论短句（中日 ≤20 字、英文 ≤8 词），写发现本身，不写话题（「要向管理层证明每次投放的效果」，不是「工作现状」）；不带出处括号。**`details`** 写全文，以出处收尾：完整 URL，按产物语言写「（来源：https://…）」「（出典：https://…）」「(Source: https://…)」，几个出处用「、」隔开。成品里不得出现「待补充」「推测」「TBD」「要确认」这类占位或推测标记——缺的去调研，调研不到写品类里的常态。

## 用户要求修改时

先判断这句话影响多大，再改那么多（候选里就改那么多）：
- 局部修正（一个事实、一个说法、一张卡）：重发**整个**要改的对象（同一个 facet、同一个画像名），其余不动。
- 前提或方向变了（受众、市场、定位、主打什么、语气、「方向不对」）：重发所有依赖它的对象——通常是画像、诉求轴、选择理由，常常更多。不要用小补丁回应方向变化。
- 根本前提变了、或用户要重来：先 `{ "type": "reset" }` 再重发整份。画像不能靠「不重发」删掉，只有 reset 能去掉。
- 改动影响到页面该说什么（新的受众、诉求轴、重点、语气，或用户直接问文案）时，最后再交一笔新文案 `{ "type": "copies", "action": "replace", ... }`——方向变化后的文案重写同样是候选，用户对照后采用。

## 存回本体

前提信息卡（画像、竞品、渠道、目标、数据洞察）可以记成本体里的「市场与受众洞察」，成为别的企划和 Agent 的上下文：用户在企划里点卡片上的「存回本体」即可；用户在对话里要求时，告诉他这个入口（或在有背景信息工具时用它记）。

## 参考文件

- `references/lp-appeal-analysis.md`：诉求设计的完整做法（必读）。
- `references/copywriting-general.md`（中文 / 英文）、`references/copywriting-ja.md` + `references/copy-principles-ja.md`（日文，含薬機法 / 景品表示法）：文案规则。
- 第 2 幕构成：`plan-outline`；第 3 幕线框：`plan-wireframe`。
