# 与语言无关的理解与校验：设计（2026-10-17）

> 目标：去掉所有「靠正则 / 关键词理解自然语言并据此做决定」的实现，让 Kumi 在任何语言（含混写）下都做出正确决定。
> 基线：main fc3fffba。工作包拆分见 `docs/superpowers/plans/2026-10-17-language-agnostic-understanding-plan.md`。
>
> 输入：
> - 审计 `~/Downloads/kumi-research/2026-10-17-规则判断与多语言审计.md`：156 处，A 32 / B 63 / C 61。下文「#n」都指审计第 5 节全量清单的行号。
> - 调研与实测 `~/Downloads/kumi-research/2026-10-17-多语言意图与校验-业界做法与Jev.md`：12 种写法 × 142 条。数据在分支 worktree-agent-a3c004bb85f0d28b3 的 `docs/product-review/jev-multilingual/`。
> - Jev 中文评估：分支 eval/jev-decisions 的 `docs/product-review/jev-decisions/README.md`。
> - 用户已确认并入本设计的两件事：「答案骨架由系统搭、模型填空」（体验机会 #1），以及「线上质量把关，含 d2」（体验机会 #8）。

## 0. 目标与非目标

**目标**

1. 审计里的 156 处，每一处都有明确去向：
   - 换成与语言无关的机制；
   - 或者经论证，留作「命中即确定、没命中只会变慢」的快路。
2. B 类（静默失效）和 C 类（误伤）在 11 种语言加 4 种混写下都不再出现。验收用第 6 节的多语言评估集，审计里的例句全部收作回归用例。
3. 不降稳定性：凡是改了模型可见内容的工作包，都要跑稳定性对照，成功率不能降。

**非目标**

- 不给正则补新语言的词表。这条路没有尽头，混写照样会漏。
- 不用语言识别切换规则集。语言识别只用于决定用什么语言回复，而且这件事已经交给模型（fix/reply-language）。
- 不把 Jev 用在零容错的决定上：自动批准、隐私降级、拒绝用户的明确操作。
- 不考虑中国区。Jev 不可用时的退路是交给主模型，不是退回关键词。
- 不做向前兼容（系统还没上线）。旧的正则路径迁移完就删，不并存。

## 1. 三类判断与判定方法

### 1.1 三类

| 类 | 是什么 | 怎么做 | 规则还剩什么 |
|---|---|---|---|
| **一、本质确定** | 数对不对、引用存不存在、期间是哪段、有没有筛主推、用户选的是哪个口径、哪一列是编号 | **模型在结构化字段里声明，服务端确定性核对**：`$ref` / `$calc`、ISO 区间、`periodKind`、`featured`、`scope`、`basis`、`userQuote`、`x-kumi-kind` / `x-kumi-option-role` 等。说明类文字（排除了什么、替你做的选择、对比副标题）由**服务端生成并渲染**，模型只引用、不复述 | 只留与语言无关的格式规则：ID、指针、ISO、错误码、邮箱、密钥前缀。按地区处理的数字、日期、编码另见 1.3 |
| **二、理解语义** | 意图（搭建、自动化、接平台、写文案）、选哪个场景、要不要多想、回答里有没有写给系统的话、列名是不是个人信息 | 在主模型这一轮里能判断的，**由主模型在工具参数里声明**；必须在主模型之前或之外判断的，交给 **Jev**。Jev 拿不准、超时或出错时**交给主模型**，不退回关键词 | 只留「命中即确定」的快路，前提是「失败只会变慢」。例如 `recognizeFastQuestion`、名称完全命中某个场景 |
| **三、语言识别** | 用什么语言回答 | 由模型决定（fix/reply-language）。下游所有「按语言挑文案」的地方都改成中性写法：「用用户的语言」 | 不再有任何业务判断依赖语种 |

### 1.2 遇到一条规则时怎么判（新代码也照此执行）

```
这条规则的输入是不是自然语言（用户的话、模型写的话、列名、单元格文字）？
├─ 否：结构解析，保留（ID、ISO、指针、错误码）
└─ 是：没命中的后果是什么？
   ├─ 只是变慢或少一个提示，答案仍然对（A，「失败即安全」）
   │    → 可以保留作快路，但「没命中」不能当成「否」用于任何别的决定
   ├─ 质量保护静默失效（B），或做出错误决定（C）
   │    ├─ 能写成「某个字段的取值」吗？ → 一、模型声明 + 服务端核对（首选）
   │    ├─ 能由服务端从事实生成吗？    → 一、服务端生成并渲染，删掉事后检查
   │    ├─ 能看结构信号吗（有没有调工具、有没有出卡、确认过没有、effect=write）？ → 结构信号
   │    └─ 都不行，且必须在主模型之外判断 → 二、Jev，拿不准交给主模型
   └─ 零容错（批准、隐私降级） → 只能用确定性策略，不用 Jev
```

**代码约束**：新增 `// i18n-ignore` 的自然语言正则，必须在注释里写明「属于哪一类快路、没命中时的后果」。WP0 的 lint（`npm run lint`，`scripts/lint-i18n-ignore.mjs`）会扫这条约束：已有的按文件计数进基线，只许减少。

### 1.3 「结构化但和地区写法有关」的部分

数字、日期、编码、断句、字符范围属于结构，保留规则，但要按数据或地区处理，不按语言猜：

| 内容 | 谁做 |
|---|---|
| 数字格式、CSV 编码、合计行（#21–#23、#25、#26） | **fix/locale-numbers**：按数据推断 |
| 日期顺序与写法（#84、#85） | WP11：按整列推断；有歧义时按工作空间区域定默认值，再有歧义就由模型声明 |
| 断句、分词、字素计数（#40、#74、#106、#132、#139） | WP0：共用 `Intl.Segmenter` |
| 重音折叠（#88） | WP0 |
| 字符范围（谚文、泰文等）（#95、#98、#125、#127、#135） | WP20：按 Unicode script 判断，不按语言判断 |

## 2. 架构总览

```
 用户消息 ──┬─────────────────────────────── 提交给主模型（流式）
            │                                    │
            ├─(并行，预算 600ms)→ 决策服务 decide/   ← 一、二类中「必须在主模型之前」的判断
            │      ontology_pick / intent / route        结果只写进隐藏提示 / effort，不替模型定
            │      拿不准 → 把候选交给主模型（ontology_hint 列候选）
            │
            │                         主模型调用工具时，参数里带「声明字段」
            │                         （period / periodKind / featured / scope / basis / userQuote / x-kumi-*）
            │                                    │
            │                         declared/ 校验器：确定性核对 → 通过：执行；不通过：工具结果退回原因码
            │                                    │
            │                         答案骨架 answer/：结论句（数字只能是引用）+ 卡片 + 替你做的选择
            │                                    + 需要你定（按钮）+ 下一步（按钮）+ 补充说明（≤2 句）
            │                                    │
            └──────────────────────→ 质量把关 quality/（回答写完后，一次重写机会）
                                       确定性检查：未绑定的数、内部标识、引用没取全的数、声明与事实不符
                                       d2：规则 OR 决策服务 leak ≥ 0.6
                                       只记录：语气、把活推给人（决策服务打分）
                                       全部写 span，按天看命中率
```

新增的共用模块（都在 WP0、WP1、WP6、WP15 里建，其余工作包只往里接）：

| 模块 | 位置 | 职责 |
|---|---|---|
| 声明字段规范 | `shared/declared/`（types、validate、quote、period） | 字段类型、取值、校验函数、退回原因码；userQuote 匹配；ISO 区间核对 |
| 文字工具 | `shared/text/segment.ts`、`shared/text/fold.ts` | `Intl.Segmenter` 断句、分词、字素计数；NFKC + 大小写折叠 + 拉丁重音折叠 |
| 决策服务 | `server/engine/decide/`（由 feat/jev-ontology-pick 的 `intent-classifier.ts` 泛化而来） | Jev 调用封装：预算、并行发起、计量、开关、影子模式、失败交给主模型 |
| 答案骨架 | `server/engine/answer/`（以 fix/jobs-answer-text 的 `server/ontology/answer-text.ts` 为起点） | 最终回答的组装与渲染；正文数字引用的解析 |
| 质量把关 | `server/engine/quality/` | 回答写完后的检查管线（由 `loop-guard.ts` 的 `askNudgeFor` 拆出来）、span、按天统计 |

## 3. 统一机制

### 3.1 模型声明字段规范（一类）

**原则**

1. **声明放在已有的工具参数或卡片 / 表单 schema 里**，不另加「请声明」的工具，不多一轮调用。
2. **字段取值必须是封闭集合或可核对的值**：枚举、ID、ISO 日期、`$ref` 指针、用户原话里的一个片段。不接受自由文本作为判断依据。
3. **缺了必要声明就由工具退回**：返回原因码和一句给模型的修正说明（和现有 show_card / ask_user 的退回同一套）。
   - 对数字：没声明 = 没核对（fail-closed），在正文里标「未核对」，或要求重写（3.6）。
   - **「没声明」绝不能被当成「否」**，用来做任何别的决定。
4. **服务端只做确定性核对**：值在枚举内、ID 存在、ISO 合法且 start ≤ end、引用能解析、片段确实出现在用户消息里、声明与数据一致（例如 `role:"identifier"` 要求整列唯一）。
5. **工具说明里的字段描述用英文**，与其他工具说明保持一致；不随用户语言变化。

**字段目录**（WP0 定义类型和校验，各工作包接入；带 \* 的是新增字段）

| 字段 | 挂在哪 | 取值 | 服务端核对 | 替换的规则（#） |
|---|---|---|---|---|
| `$ref` / `$calc` | 卡片 data；**正文**（3.6 内联引用）；表单选项的数字 | 指针；`op` ∈ CALC_OPS，新增 \*`count_where{cmp,threshold}`、\*`rank` | 能解析；复算；按容差比 | 1 4 5 8 9 13 14 15 28 30 36 37 42 57 82 |
| `period` | compute_metric / query_objects（已有） | 预设 \| `{from,to}` ISO | `resolvePeriod`（已有） | — |
| \*`periodKind` | 同上 | `calendar` \| `rolling` | 和预设一致；`last_week` 必须是 calendar | 59 |
| \*`periodSource` | 同上 | `user` \| `default` | `default` 时才附「0 多半是时段不对」的提醒 | 113 |
| \*`periodQuote` | 同上（可选） | 用户原话片段 | quote 匹配；用于「替你做的选择」里写用户的说法 | 103 |
| `filters.featured`\* | compute_metric / query_objects / resolve_entity | `true` | 本体有 `role:"featured"` 的背景类型 | 10 60 |
| \*`scope` | resolve_entity / compute_metric | `single` \| `all_variants` | 同名候选 ≥ 2 时才有效 | 29 |
| \*`basis` | compute_metric | 族内指标全名的枚举，或它们组成的数组 | 在族内；数组 = 两个口径都要 | 80 112 146 |
| \*`basisSource` + `assetId` | compute_metric | `asset` | 本轮确实读过这份资产 | 78 |
| \*`part` | compute_metric | `numerator` \| `denominator` | 指标是比率 | 81 |
| \*`threshold` | compute_metric（排名 / 计数） | `{cmp, value}` | 用来出 thresholdCounts；正文核对时不把阈值当成指标值 | 16 82 128 |
| `limit` | compute_metric（已有）；卡片 \*`limit` | 整数，可带 \*`limitQuote` | 卡片行数 = limit；quote 里有这个数 | 35 |
| \*`remember` | compute_metric（口径） | `true` + `userQuote` | 本轮用户选过或说过口径 | 145 |
| \*`userQuote` | 地区、Agent 名、needs、自动化请求、记住口径等 | 用户原话片段（≥ 2 个字素） | 见下方「userQuote 匹配」 | 17 33 83 140 145 |
| 列 \*`period:{from,to}`、\*`field`；行 \*`date`、\*`role:"total"`；卡片 \*`compare`、\*`limit`、\*`highlights[]` | show_card | ISO、字段键、枚举 | 和引用的计算对得上 | 2 3 27 31 35 36 92 105 |
| `x-kumi-kind`（改为**必填**） | ask_user 表单字段 | `decision` \| `name` \| `setting` \| `info` … | repair 补不上就退回 | 68 122 123 |
| \*`x-kumi-option-role` | ask_user 选项 | `combo` \| `none` \| `other` \| `exclude` \| `new_scenario` \| `existing_scenario` | 角色和题型匹配；`existing_scenario` 带 \*`x-kumi-scenario` id | 20 55 63 87 |
| \*`x-kumi-binds` | 口径题选项 | `{on,agg,property,filter}`，或 `{previewRef}` | 用 metricFormula 和最终保存的指标精确比对 | 12 15 28 |
| \*`x-kumi-computable` | 口径题选项 | `boolean` | 推荐项不能是 false；或必须引用 preview 结果 | 69 |
| \*`window` | 分群定义 | `{period}` \| `cumulative` | 和 where 里的时间条件一致 | 64 |
| 列 \*`role`、\*`pii`、\*`periodGrain`、\*`timeProperty`、\*`blankTokens`、\*`boolMap`、\*`currency` | propose_type_from_data / 上传画像 | 枚举 + 值 | 用值的特征核对（唯一、全整数、等长、类型匹配）；`pii` **只升不降** | 6 11 34 66 67 86 104 118 120 121 152 153 |
| 约束 \*`excludeFromStats`、指标 \*`restatementDays`、背景类型 \*`role`、场景 \*`kind:"promo"`、guidance \*`from/to`、\*`labels{lang}` | 本体（save_ontology） | 枚举、ISO、多语言叫法 | 要求有对应的 filter；日期合法 | 41 58 60 99 101 124 147 150 |
| 记忆 \*`kind`、\*`term/aliases/rule`、\*`flags{secret,others_pii,business_number,one_off}` | remember 工具、consolidate 输出 | 枚举 + 结构 | flags 任一为真就拒绝写入；格式规则（sk-、JWT、Bearer、邮箱）照旧 | 7 47 96 |
| 平台 \*`platform` | start_build / request_data / 连接提议 | 平台目录的 id | 平台存在、集成状态 | 18 108 |

**userQuote 匹配**（`shared/declared/quote.ts`，与语言无关）

1. 两边都做 `fold()`：NFKC、大小写折叠、拉丁字母去重音（泰文等的组合符号不去），空白合并。
2. 片段必须是本会话用户消息（不含 Kumi 注入的块）的子串，长度至少 2 个字素。
3. 核对的是「用户确实说过这件事」，不核对模型从片段到取值的翻译（例如「서울」→ Seoul）。翻译交给模型；翻错了，确认卡上能看到。
4. 不通过时退回原因码 `quote_not_found`。这样就不会因为语言而拒绝用户。

### 3.2 服务端生成并渲染（一类）

以下文字由服务端从事实生成，界面直接渲染。模型只引用，不复述，所以也不需要事后检查：

| 内容 | 现在的检查（#） | 改成 |
|---|---|---|
| 排除说明（零转化分组等） | silentSampleOfRun（71） | 结果里带 `excluded:{count,reason,items}`，卡片脚注和「替你做的选择」都从它渲染 |
| 对比副标题 | claimsComparison、hasComparisonData（92、105） | 卡片声明 `compare`，副标题由服务端生成 |
| 「确认后生效 / 已生效」 | claimsPendingConfirm（39） | 确认卡状态行由服务端渲染；正文不写状态 |
| 可选标记、推荐前缀 | hasOptionalMark、stripRecommendPrefix（110、111） | 只看 schema 的 `required`；推荐理由放独立字段 |
| 退订链接 | hasUnsubscribe（109） | 看结构：`<a href>`、List-Unsubscribe 占位符，或 `unsubscribeUrl` 字段 |

**多语言前提**：服务端生成的说明只有 zh / en / ja 三份文案。用户用其他语言时，这类说明由服务端给出结构化事实，模型在同一位置**用用户的语言填一句**；服务端再核对其中的数字都是引用（3.6）。所以「服务端生成」在其他语言下的含义是：事实和数字由服务端定，措辞由模型写。

### 3.3 结构信号（一类）

运行记录里已经有、与语言无关的信号：

- 本轮有没有工具调用，`stopReason` 是什么；
- 有没有出卡，出了什么卡；
- 确认卡有没有、批准了没有；
- 调用的动作 `effect` 是不是 `write`；
- 有没有成功取数（哪些工具、结果是否完整）；
- 读过哪些资产；
- 决策服务在提交时给出的意图类别（3.4）。

用这些信号替代「模型说要做却没做」「问的是数却只讲口径」这类按措辞判断的规则（38、39、43、48–50、52、56）：

| 现象 | 结构判定 |
|---|---|
| 回答说要问用户，却没调 ask_user（48） | 骨架里「需要你定」有内容，但没有对应的卡 |
| 回答说要调工具，却没调（49） | 最后一条没有工具调用，`stopReason=stop`，骨架不完整：没有结论句，或「下一步」是空的 |
| 问的是数，却只讲了口径（52、56） | 意图类别是「问数」，本轮只调过 LOOK_ONLY 工具，结论句里没有引用 |

骨架（3.6）本身就是最强的结构信号：没有按骨架交付，就是「没做完」，与语言无关。

### 3.4 决策服务（二类，Jev 封装）

在 feat/jev-ontology-pick 的 `server/engine/intent-classifier.ts` 和 `server/ontology/ontology-pick.ts` 基础上泛化。

**接口**（`server/engine/decide/index.ts`）

```ts
export type DecisionKind = "ontology_pick" | "intent" | "route" | "leak" | "pii_columns" | "copy_absolute";
export type DecideMode = "on" | "shadow" | "off";          // KUMI_DECIDE_<KIND>=on|shadow|off；KUMI_DECIDE=off 全关
export type DecideStatus = "decided" | "unsure" | "timeout" | "error" | "unavailable" | "off" | "skipped";
export type Decision<T> = { status: DecideStatus; value?: T; p?: number; probs?: Record<string, number>; ms: number; model?: string };

/** 提交时发起：几道题合成一个 Jev 请求（共享一次延迟）；不阻塞，不抛错 */
export function decideAtSubmit(ctx: Context, rec: RunRecord, input: SubmitDecisionInput): SubmitDecisions;
/** 等某道题的结果：超过从发起算起的预算就返回 timeout */
export interface SubmitDecisions { get<K extends "ontology_pick" | "intent" | "route">(k: K): Promise<Decision<DecisionValue[K]>> }
/** 回答写完后（质量把关）、上传画像时：单独发起 */
export function decideOnce<K extends DecisionKind>(ctx: Context, k: K, input: DecisionInput[K], o?: { budgetMs?: number; signal?: AbortSignal }): Promise<Decision<DecisionValue[K]>>;
```

**每道题是一份注册项**（`decide/kinds/*.ts`），写明：

- 英文提示：说明和候选。候选**用英文写说明，名称保留原文**。
- 阈值；把 Jev 答案读成 `value` 的函数。
- 预算；失败时怎么交给主模型。
- 评估集的路径（WP2）和上线门槛。

| 题 | 什么时候问 | 预算 | 阈值 | 拿不准、超时、出错时 | 结果怎么用 |
|---|---|---|---|---|---|
| `ontology_pick` | 提交时；目录模式、多个场景、没有被点名的唯一命中 | 600ms | pick 0.8 / margin 0.1 / ask 0.1（沿用评估） | **候选交给主模型**：`ontology_hint` 列出候选，让主模型选，或出场景卡反问 | 只改 `relevant` 和隐藏提示 |
| `intent` | 提交时；不在搭建中，不走快速通道 | 600ms | 每类单独定（WP13 用评估集调） | 不给强提示；常驻的结构化信息（已接 / 未接平台、能力清单）和工具说明交给主模型 | 强提示（第一步 start_build / create_automation …），以及运行保护里的「问数 / 问定义」 |
| `route` | 提交时；不走快速通道 | 500ms | deep ≥ 0.6 | 按 normal 处理（只会慢，不会错） | effort 升档（**先做 A/B**，见 WP21） |
| `leak`（d2） | 回答写完，规则没命中时 | 600ms | ≥ 0.6 | 当作没问题 | 质量把关重写（共用一次重写机会） |
| `pii_columns` | 上传画像时，每张表一次，按表头和样本形状缓存 | 1500ms（不在首字路径上） | 每列 ≥ 0.5 就算 PII（只升不降） | 列标「未判定」，导入前的所有者同意卡照常出，并列出这些列 | 和规则、模型声明取并集 |
| `copy_absolute` | 回答写完；写营销文案时 | 600ms | ≥ 0.7 重写；0.5–0.7 只记录 | 当作没问题；中文规则仍是快路 | 质量把关 |

**共同约束**

1. **合并请求**：提交时的三道题（ontology_pick、intent、route）合成一个 Jev 请求，因为 System One 一次可以问多道题。合并后的准确率必须在 WP2 的评估集上**不低于分开问**，否则改成并行的几次请求。
2. **并行发起**：目录一算出来就发（沿用 jev-ontology-pick 的 `prepareKumiCatalog` 时机），和 `resolveKumiConfig`、会话打开等启动步骤并行，在提交第一条消息前才等结果。另外：长连接池、运行开始时预热、预算到点先让出两轮事件循环（都已在 jev-ontology-pick 里实现）。
3. **计量**：每次调用一行 `usage_events`，来源 `intent`（界面名「意图判断」）。平台托管时按积分扣，自带 Key 时只记不扣。
4. **span**：`kumi.decide.<kind>`，记录 status、value、p、ms、model、inputTokens。不记用户原文，只记长度和哈希。
5. **开关和影子模式**：每道题先用 `shadow` 上线（只记录，不影响行为），看一周的分布；达到门槛后切 `on`。
6. **固定版本**：用 `typesafe/jev-1.14`。换版本前必须重跑 WP2 的全量多语言评估。
7. **禁止的用途**：零容错的决定（自动批准、隐私降级、拒绝用户的明确操作）。
8. **Jev 只做选择题、判断题和打分**，不生成文字，所以「从回答里抽取说法」这类事不交给它。抽取交给主模型声明（3.6 的 highlights / claims）。
9. **界面上不露出 Jev / TypeSafe / OpenRouter 的名字**，只叫「意图判断」。

### 3.5 什么时候由主模型声明，什么时候问 Jev

| 情况 | 选择 |
|---|---|
| 判断发生在主模型这一轮之内（选参数、写卡片、写表单） | 主模型声明。没有额外延迟，多语言能力就是主模型本身的能力 |
| 判断必须在主模型开始之前做（给隐藏提示、选 effort、代答 prefill） | Jev；拿不准交给主模型 |
| 判断针对的是主模型写好的东西（回答外露、文案合规） | 先做确定性检查，再用 Jev 补召回；只用于「重写一次」，不做硬拒绝 |
| 判断针对的是用户上传的数据（列是不是个人信息） | 规则、Jev、主模型声明三方取并集，只升不降 |

### 3.6 答案骨架：系统搭、模型填空

**结构**（最终回答）

```
答案 = {
  结论句:     模型写，1–2 句；数字只能是内联引用
  卡片:       show_card（已有）；带 highlights 声明
  替你做的选择: 服务端生成（已有「我替你做了这些选择」）；排除说明并入这里
  需要你定:   只能是 ask_user / 确认卡（按钮），正文里不列选项
  下一步:     最多 3 个按钮（show_card.actions 或 next 字段）
  补充说明:   可选，≤ 2 句；数字同样只能是引用
}
```

**正文数字的内联引用**（首选方案，保留流式输出）

- **写法**：
  - `{{ref:<toolCallId>#<pointer>}}`
  - `{{calc:<op>(…)}}`
  - `{{card:<cardId>/<path>}}`
  - 约数写成 `{{ref:…|approx}}`。
- **渲染**：服务端用和卡片同一个格式化函数渲染（同一个数到处是同一种写法），金额带上数据的币种（取代 #57 的币种核对）。
- **流式**：遇到 `{{` 就把后面的内容先缓存，等 `}}` 闭合、解析完再推给前端。解析失败就显示「未核对」的占位，并记一次 unbound。
- **计数和合计**：「10 个里 7 个在 2 以上」写成 `{{calc:count_where(ref…, gt, 2)}}`，「合计」写成 `{{calc:sum(…)}}`，数由服务端算。count-claims、table-claims、card-text totalMismatch 这几类错误从根上消失（1、4、5）。
- **未绑定的数**：正文里出现没有用引用的数（日期、序号、用户原话里的数除外，按结构判断），质量把关就按「未绑定」要求重写一次；重写后仍有，就标「未核对」显示。这一步取代 ungroundedNumbers 的「找出处」（14）。原来的正则核对器留作兜底，只在骨架不适用的地方（自由对话里的数字）运行。
- **说法与事实**：比较、排名、「只有周五更高」这类说法，在卡片的 `highlights` 里声明为 `{rows, relation, against}`，由服务端对照数据核对（36、37）。正文措辞和声明是否一致，与语言无关的检查做不到。这部分由三样东西兜住：
  - 中英日的规则快路（命中即确定）；
  - 质量把关的记录；
  - 离线评估。
  这是已知的剩余风险（第 7 节）。

**备选方案**：最终回答改成一个终结工具 `answer({lead, numbers, notes, choices, next})`。
- 优点：结构最硬。
- 缺点：失去逐字流式输出，首字时间变差。
- WP6 第一步做对照实验，两种方案各跑一遍稳定性矩阵加首字时间，默认选内联引用；只有内联引用的遵守率低于 90%，才改用终结工具。

**和进行中分支的关系**：fix/jobs-answer-text 已经新增 `server/ontology/answer-text.ts`，并改了 tools.ts 的提示：去掉「正文复述口径 / 版本」的指令，卡片没出数时正文要写出数字。WP6 在它合入后以 answer-text.ts 为起点建 `server/engine/answer/`。

### 3.7 线上质量把关（含 d2）

`server/engine/quality/`：把 loop-guard `askNudgeFor` 里「回答写完以后」的检查拆成**有序的检查管线**。每项检查是一个注册项：`{id, run(rec, answer) → Finding | null, severity: rewrite | log}`。保留「每次运行一次重写机会」的约束；排在前面的检查先用掉这次机会。

| 顺序 | 检查 | 方式 | 动作 |
|---|---|---|---|
| 1 | 工具标记被写成文字、调用被吞（markup、swallowed） | 结构 | 重发 |
| 2 | 骨架不完整（3.3） | 结构 | 提醒补全 |
| 3 | 未绑定的数、引用没取全的数 | 确定性 | 重写，或标「未核对」 |
| 4 | 声明与事实不符（highlights、count_where 等） | 确定性 | 重写 |
| 5 | 内部标识外露：只认已知的工具名、本体标识、`$ref`、路径（#32 收窄 IDENT） | 确定性 | 重写 |
| 6 | 用人话写成的指令外露（d2） | 决策服务 `leak` ≥ 0.6，在 5 没命中时才问 | 重写 |
| 7 | 广告极限词 | 中文规则快路，加决策服务 `copy_absolute` | ≥ 0.7 重写；其余只记录 |
| 8 | 语气、把活推给人 | 决策服务打分 | 只记录 |
| — | 旧的正则核对器（中英日） | 规则快路，只在骨架不覆盖的自由文本上运行 | 重写 |

**记录**：每项命中都写 span `kumi.quality.<id>`。管理端按天统计命中率，作为上线后的哨兵。

**d2 阈值**：中文评估里 0.5 的召回最高；多语言实测里 0.6 让各语言准确率稳定在 89–97%（西语误报从 5 次降到 1 次）。所以上线用 0.6，先影子运行一周，看误报后再定。

### 3.8 回复语言（三类）

- fix/reply-language：回答用什么语言交给模型。
- 其余所有「按 zh / en / ja 挑文案」的下游（70、72、73、76、97、107、117）在 WP19 里改为：
  - 有 zh / en / ja 对应文案时照用；
  - 没有时用中性的 `unknown` 版（「用用户的语言」），不点名语种。
- 评测里的语言检查（54）不能依赖语言识别。改为：用户消息和回答用的文字系统一致，长回答可以加多语言语言识别，也可以由离线的模型评委判断。

## 4. 156 处逐条归类

图例：

- **机制**：
  - D-num 数字引用、D-time 期间、D-scope 取数范围、D-form 表单选项、D-card 卡片结构、D-col 列画像、D-onto 本体结构、D-mem 记忆结构、D-quote 原话引证；
  - R 服务端生成；S 结构信号；J 决策服务（拿不准交给主模型）；M 交给主模型（常驻信息加工具说明，删掉规则）；
  - L 按数据或地区的确定性解析；Q 检索（打分只作排序）；G 回复语言；K 保留规则（快路或结构）。
- **WP**：见计划文档。「进行中」表示由已在进行的分支负责。

| # | 文件:函数 | 类/影响 | 机制 | 处置要点 | WP |
|---|---|---|---|---|---|
| 1 | shared/cards/card-text.ts:totalMismatch | B 高 | D-num | 合计写成 `{{calc:sum}}`；正则只留作自由文本兜底 | WP7 |
| 2 | card-text:labelTime | B 高 | D-card | 列声明 `period{from,to}`，和引用那次计算的期间比 | WP5 |
| 3 | card-text:rowWhen / WEEKDAYS | B 高 | D-card | 行声明 `date`（ISO） | WP5 |
| 4 | shared/table-claims.ts:totalClaimMismatch | B 高 | D-num | 合计、平均引用 query_table / read_attachment 的统计 | WP7 |
| 5 | shared/ontology/count-claims.ts:countMismatch | B 高 | D-num | `count_where` calc，个数由服务端数 | WP7 |
| 6 | shared/pii-text.ts:personalColumn | B 高 | D-col + J + L | 列的 `pii` 取规则、决策服务、模型声明三方并集；值格式用 libphonenumber | WP3 |
| 7 | shared/personal-memory.ts:memoryRejectReason | B 高 | D-mem + K | 语义类改用 flags；格式类（密钥）规则保留 | WP4 |
| 8 | server/ontology/grounding.ts:measureMismatch | B 高 | D-num | 正文数字引用 compute 结果 | WP7 |
| 9 | grounding.ts:multiBasisMismatch | B 高 | D-num | 引用自带口径（每次计算对应一个 basis） | WP7 |
| 10 | tools.ts featuredAuto + context/retrieve.ts:saysFeatured | B 高 | D-scope | `filters.featured:true`；服务端不再猜 | WP8 |
| 11 | shared/ontology/build/profile.ts:piiByName | B 高 | D-col + J | 同 6 | WP3 |
| 12 | build/choice-check.ts:choiceMismatches | B 高 | D-form | `x-kumi-binds`，用 metricFormula 精确比对；backedFormulas 升为主路径 | WP10 |
| 13 | card-text:textCardMismatch | C 高 | D-num（L 过渡） | 正文引用卡片的数；locale-numbers 合入前先按数据推断解析 | WP7 |
| 14 | shared/cards/text-grounding.ts:ungroundedNumbers | C 高 | D-num | 改为「未绑定」检查；约数写成 `\|approx` | WP6 |
| 15 | build/number-provenance.ts:shownNumbers | C 高 | D-form | 选项里的数用 previewRef 引用 | WP10 |
| 16 | number-provenance:stripThresholds | C 高 | D-form | 选项声明 `x-kumi-threshold`；阈值不要求有出处 | WP10 |
| 17 | shared/automation-intent.ts:automationRefusedInBuild | C 高 | S + D-quote | 闸改成：要么用户在确认卡上确认，要么带 `userQuote`；不再看关键词 | WP12 |
| 18 | shared/connect-first.ts:recognizePlatformNeed | C 高 | J + D | 去掉 DATA_CUE；只有 `intent=connect_platform` 且平台 p ≥ 0.85 时才代答；其余交给主模型 | WP13 |
| 19 | server/ontology/scene-ask.ts:nowIntent | C 高 | D-time + S | period 是相对预设就当「当下」，场景闸看参数 | WP9 |
| 20 | scenario-choice.ts:hasNewScenarioOption | C 高 | D-form | `x-kumi-option-role:new_scenario` | WP10 |
| 21 | build/values.ts:parseNumberLike | C 高 | L | 按整列推断小数点 | 进行中 fix/locale-numbers |
| 22 | values.ts:TOTAL_LABEL | C 高 | L（+D-col） | 合计行用数值兜底；模型可以声明 `totalRows`（WP11） | 进行中 fix/locale-numbers |
| 23 | shared/ontology/import.ts:coerceCell | C 高 | L | 同 21 | 进行中 fix/locale-numbers |
| 24 | server/engine/language-reminder.ts:detectLanguage | C 高 | G | 回答语言交给模型 | 进行中 fix/reply-language |
| 25 | build/read-table.ts:detectEncoding | C 高 | L | 补编码候选，解出乱码时拒绝 | 进行中 fix/locale-numbers |
| 26 | server/engine/tabular.ts:cellValue | C 高 | L | 同 21 | 进行中 fix/locale-numbers |
| 27 | shared/cards/field-semantics.ts:labelSemantic | B 中高 | D-card | 列声明 `field`，和字段语义比；删掉列名正则 | WP5 |
| 28 | number-provenance:shownCounts | B 中高 | D-form | 条数引用 totalRows | WP10 |
| 29 | tools.ts:wantsAllVariants | B 中高 | D-scope | `scope:"all_variants"` | WP8 |
| 30 | card-text:kpiTextMismatches | C 中高 | D-num | 正文引用卡片；删掉 SCOPE_WORDS | WP7 |
| 31 | card-text:TOTAL_LABEL（totalRowProblems） | C 中高 | D-card | 行声明 `role:"total"` | WP5 |
| 32 | shared/implementation-leak.ts:IDENT | C 中高 | K（收窄）+ J | 只认已知的工具名 / 本体标识；人话指令交给 d2 | WP15 |
| 33 | server/engine/agent-draft.ts:requestedNeeds | C 中-高 | D-quote | 模型逐项声明 `needs[{need,userQuote}]` | WP12 |
| 34 | profile.ts:ID_NAME / grow-type ID_LIKE | C 中高 | L + D-col | 先看值的特征（全整数、唯一、等长），再看 `role:"identifier"` | WP11 |
| 35 | card-text:topNMismatch | B 中 | D-card | 卡片 `limit` 等于计算的 limit；`limitQuote` | WP5 |
| 36 | shared/cards/compare-facts.ts:claimProblems | B 中 | D-num（highlights） | 卡片 highlights 声明，对照数据核对；中文规则作快路 | WP7 |
| 37 | shared/cards/label-pairing.ts | B 中 | D-num | 数字引用自带行 | WP7 |
| 38 | shared/claim-text.ts:claimsConfirmCard | B 中 | S + R | 卡片只能来自骨架字段；规则作快路 | WP14 |
| 39 | claim-text:claimsPendingConfirm | B 中 | R + S | 确认状态由服务端渲染 | WP14 |
| 40 | claim-text:stripCardClaims | B 中 | L | 用 Intl.Segmenter 断句 | WP14 |
| 41 | shared/ontology/constraint-claims.ts:claimsExclusion | B 中 | D-onto | `excludeFromStats` 要求有对应的 filter | WP17 |
| 42 | shared/ontology/metric-consistency.ts:matchMetrics | B 中 | D-num | 正文引用；卡片已经用 `$ref` | WP7 |
| 43 | server/engine/cards/show-card.ts:confirmsWrite | B 中 | S | 卡片按钮不能执行写操作，写操作走 effect=write 的确认卡；删掉文字判断 | WP14 |
| 44 | automation-intent.ts:automationIntent | B 中 | J | intent 加 schedule / condition 两类 | WP13 |
| 45 | server/engine/build-modes.ts:explicitBuildKind | B 中 | J | intent 加 build kind；权限判断留在服务端 | WP13 |
| 46 | server/engine/intent-hints.ts:missingPlatforms | B 中 | M | 常驻结构化的「已接 / 未接平台」 | WP13 |
| 47 | intent-hints.ts:memoryDefinitions | B 中 | D-mem | 写入时抽成 `{term,aliases,rule}`，按词条匹配 | WP4 |
| 48 | server/engine/loop-guard.ts:saysWillAsk | B 中 | S | 骨架、「需要你定」与卡片是否对应 | WP14 |
| 49 | loop-guard.ts:saysWillUseTool | B 中 | S | 骨架完整性 | WP14 |
| 50 | loop-guard.ts CONFIRM_ASK | B 中 | S + K | 「需要你定」只能是按钮；规则作快路 | WP14 |
| 51 | loop-guard.ts ABSOLUTE_WORDS | B 中 | J + K | 中文规则快路，加 `copy_absolute` | WP15 |
| 52 | loop-guard.ts:offeredInsteadOfFetching | B 中 | S + J | intent=问数，且本轮只调过 LOOK_ONLY 工具 | WP14 |
| 53 | server/engine/workspace-assets.ts:assetHints | B 中 | D-onto + J | 资产打 `brand_voice` 标签；intent=copywriting 时附提示；没判断出来时由工具说明要求写文案前先查 | WP13 |
| 54 | shared/eval-gate.ts:detectLanguage | B 中 | G | 文字系统一致，或用离线评委 | WP2 |
| 55 | scenario-choice.ts:existingScenarioMentioned | B 中 | D-form | 选项带 `x-kumi-scenario` id | WP10 |
| 56 | server/ontology/basis.ts:metricMentioned | B 中 | S + J | 同 52 | WP14 |
| 57 | grounding.ts:currencyMismatch | B / C 中 | D-num | 金额按引用带币种渲染；符号表作兜底 | WP7 |
| 58 | server/ontology/notes.ts:withNoteAliases | B 中 | D-onto + Q | 取数声明场景 / `occasion`，按结构挂提醒 | WP17 |
| 59 | tools.ts weekFixed（weekWordOf） | B 中 | D-time | `periodKind` 声明；服务端不再改期间 | WP8 |
| 60 | retrieve.ts:featuredTypes | B 中 | D-onto | 背景类型声明 `role:"featured"` | WP17 |
| 61 | tools.ts:unscopedOptionNote | B 中 | K + D-onto | 维度选项带多语言 `labels`；规则命中仍提醒（快路） | WP17 |
| 62 | retrieve.ts:findContext | B 中 | Q | about 只作加分，不作过滤；模型传 ids 或英文关键词 | WP18 |
| 63 | build/session-build.ts:isExcludeChoice | B 中 | D-form | `x-kumi-option-role:exclude` | WP10 |
| 64 | build/segment-period.ts:segmentPeriodRefusal | B 中 | D-form | 分群声明 `window` | WP10 |
| 65 | values.ts:formatOf（电话） | B 中 | L | 用 libphonenumber | WP3 |
| 66 | grow-type.ts:PERIOD | B 中 | D-col | 列声明 `periodGrain` | WP11 |
| 67 | choice-check.ts:periodRenameText | B 中 | D-col | 声明了 periodGrain 的列，改名后标题或说明仍要保留周期 | WP11 |
| 68 | shared/ontology/decisions.ts:decisionKindOf | B 中 | D-form | `x-kumi-kind` 改为必填 | WP10 |
| 69 | decisions.ts:UNCOMPUTABLE | B 中 | D-form | `x-kumi-computable`，或引用 preview | WP10 |
| 70 | intent-hints 译名对照 + ASK_TITLE | C 中 | G | 中性写法；没有对应文案时用 `unknown` 版 | WP19 |
| 71 | loop-guard.ts:silentSampleOfRun | C 中 | R | 排除说明由服务端渲染；删掉 said 正则 | WP6 |
| 72 | loop-guard.ts 提醒语言 | C 中 | G | 提醒加一句「用用户原来的语言重写」；用 `unknown` 版 | WP19 |
| 73 | server/engine/session-title.ts TITLE_PROMPT | C 中 | G | 标题提示词统一写「用用户的语言」 | WP19 |
| 74 | personal-memory.ts:queryTokens | C 中 | Q + L | 用 Segmenter 分词、按整词匹配；注入改为模型按需检索 | WP18 |
| 75 | agent-draft.ts:residueTerms | C 中 | D-quote | 只和能力目录 / 本体比对，或要求模型给出引用 | WP12 |
| 76 | shared/agent-draft.ts:draftLanguage | C 中 | G | 起草语言交给模型（跟随请求） | WP19 |
| 77 | scene-ask.ts:writeIntent | C 中 | S | 看实际调用的动作是不是 effect=write | WP9 |
| 78 | scene-ask.ts:docIntent | C 中 | D-scope | `basisSource:"asset"`，并核对本轮读过这份资产 | WP9 |
| 79 | scene-ask.ts:GENERIC_PROMO | C 中 | J + D-onto | ontology_pick 的 ask 分摊；场景声明 `kind:"promo"` | WP9 |
| 80 | basis.ts:basisFromText | C 中 | D-scope | `basis` 枚举 | WP8 |
| 81 | basis.ts:measuresAsMetricParts | C 中 | D-scope | `part` | WP8 |
| 82 | grounding.ts:maskThresholds | C 中 | D-num | 阈值来自 `threshold` 参数，不参与核对 | WP7 |
| 83 | signals/tools.ts:checkRegionScope | C 中 | D-quote | region 带 `userQuote` | WP12 |
| 84 | values.ts:parseDateLike | C 中 | L + D-col | 按整列推断；歧义时按工作空间区域，再有歧义由模型声明 | WP11 |
| 85 | profile.ts:DATE_NAME | C 中 | L | 看 xlsx 的 numFmt，不看列名 | WP11 |
| 86 | grow-type.ts:EVENT_DATE | C 中 | D-col | 声明 `kind`、`timeProperty`，服务端核对是日期类型 | WP11 |
| 87 | decisions.ts:isComboOption | C 中 | D-form | `x-kumi-option-role` 为 combo / none / other | WP10 |
| 88 | shared/ontology/normalize-text.ts | C 中 | L | 拉丁字母重音折叠（`fold()`） | WP0 |
| 89 | shared/today.ts:todayIntent | A 中 | M + K | today_brief 一直提供；prefill 规则留作快路 | WP13 |
| 90 | summary.ts:catalogScore / relevantScenarios | A 中 | J + K | ontology_pick；拿不准时把候选交给主模型（不退回关键词）；名称命中作快路 | WP16 |
| 91 | context/attach.ts:WHY | A 中 | M | 有背景就附条数，去掉意图判断 | WP18 |
| 92 | shared/cards/comparison-claim.ts:claimsComparison | B 低 | R + D-card | 声明 `compare`，副标题由服务端生成 | WP5 |
| 93 | claim-text:metaNarration | B 低中 | K | 规则快路，加重写指令约束 | WP14 |
| 94 | show-card.ts:looksLikeChangeList | B 低 | K | 只留按钮规则，删掉标题判断 | WP14 |
| 95 | implementation-leak CORE_CJK 等 | B 低 | L + J | 字符范围按 script 补谚文；其余交给 d2 | WP15 |
| 96 | intent-hints.ts:memoryFormatRules | B 低中 | D-mem | 记忆声明 `format_rule` | WP4 |
| 97 | session-title.ts:driftsFrom | B 低 | K | 保留（快路），提示词约束 | WP19 |
| 98 | src/…/cjkEmphasis.ts | B 低 | L | 加泰文等不用空格分词的 script | WP20 |
| 99 | scene-ask.ts 大促正则 | B 低 | D-onto | 场景声明 `kind:"promo"` | WP17 |
| 100 | signals/background.ts:searchBackground | B 低中 | Q | 子串匹配只作排序；模型传英文或 id | WP18 |
| 101 | background.ts:promoPeriods DATE_RE | B 低 | D-onto | guidance 带 `from/to`（ISO） | WP17 |
| 102 | decisions.ts:jargonIn | B 低 | K | 保留 snake_case 规则；术语词表作快路；其余由质量把关记录 | WP10 |
| 103 | shared/ontology/time.ts:relativePhrasesOf | B 低 | D-time | `periodQuote` | WP8 |
| 104 | shared/ontology/classify.ts:nameLooksPersonal | B 低中 | D-col + J | 同 6，只升不降 | WP3 |
| 105 | comparison-claim:hasComparisonData | C 低 | D-card | `compare` | WP5 |
| 106 | shared/auto-task-title.ts:autoTaskTitle | C 低 | L | 「很短」按字素数算 | WP20 |
| 107 | session-title sanitizeTitle | C 低 | K | 标题改为结构化输出，不再需要去前缀 | WP19 |
| 108 | connect-first offerConnect | C 低中 | D + J | 连接按钮来自结构化的「未接平台」声明，或 intent | WP13 |
| 109 | shared/channel-rules.ts:hasUnsubscribe | C 低中 | D-card | 看结构（href、占位符、`unsubscribeUrl`） | WP5 |
| 110 | shared/schema-form.ts:hasOptionalMark | C 低 | R | 只看 `required` | WP20 |
| 111 | SchemaForm.tsx:stripRecommendPrefix | C 低 | D-form | 推荐理由放独立字段 | WP10 |
| 112 | basis.ts BOTH | C 低 | D-scope | `basis` 数组 | WP8 |
| 113 | notes.ts:saidTime | C 低中 | D-time | `periodSource` | WP8 |
| 114 | tools.ts:scenarioNamed | C 低 | K + D-onto | 场景带多语言 `labels` | WP17 |
| 115 | context/tools.ts 编辑核对 | C 低 | D | 只校验 id | WP12 |
| 116 | server/ontology/builder-tools.ts:840 | C 低 | K | 只认 `up_*` id 或枚举 | WP12 |
| 117 | server/ontology/benchmark.ts:localeOfDef | C 低 | G | 用工作空间 locale | WP19 |
| 118 | profile.ts:MONEY_NAME | C 低中 | D-col | 列声明 `currency`，规则作兜底 | WP11 |
| 119 | profile.ts:unitOf | C 低 | L | 补全货币符号表 | WP11 |
| 120 | values.ts:BLANK_WORDS | C 低 | D-col | 列声明 `blankTokens`；服务端核对这些词在该列出现过 | WP11 |
| 121 | values.ts:parseBooleanLike | C 低 | D-col | 只有两种取值的列由模型声明 `boolMap` | WP11 |
| 122 | decisions.ts:isNameField | C 低中 | D-form | `x-kumi-kind:"name"` | WP10 |
| 123 | decisions.ts:TZ_CURRENCY | C 低 | D-form + K | `x-kumi-setting`；保留 IANA / ISO 代码规则 | WP10 |
| 124 | shared/ontology/lint.ts:BACKFILL_WORDS | C 低 | D-onto | `restatementDays` | WP17 |
| 125 | shared/ontology/readable.ts:linkVerb | C 低 | L | 判断是否非拉丁字母，按 script 判断 | WP20 |
| 126 | column-map.ts:OPTION_ALIASES | C 低 | D-col | 模型给映射，服务端按选项核对 | WP11 |
| 127 | summary.ts:estimateTokens | C 低中 | L | 计数范围补谚文、泰文 | WP20 |
| 128 | count-claims:questionThresholds | A 低中 | D-scope | `threshold` 参数 | WP8 |
| 129 | build-modes.ts:wishQuestion | A 低 | J | intent 加 wish 类 | WP13 |
| 130 | shared/subtasks.ts:subtaskIntent | A 低 | J / M | intent 加 parallel 类；拿不准就交给工具说明 | WP13 |
| 131 | shared/run-guard.ts:isProcessNarration | A 低 | K | 保留 | WP14 |
| 132 | run-guard.ts:repeatsAnswer | A 低 | L | 用 Segmenter 断句 | WP14 |
| 133 | auto-task-title.ts:requestPhrase | A 低 | L + K | 按字素截断；客套词表照旧 | WP20 |
| 134 | shared/session-title.ts:appNameIn | A 低 | D | `start_build.name` | WP12 |
| 135 | shared/tool-error.ts（hasCjk） | A 低 | L + K | 按 script 判断；优先用错误码 | WP20 |
| 136 | shared/run-error.ts | A 低 | K | 保留 | 不改 |
| 137 | shared/fast-answer.ts:recognizeFastQuestion | A 低 | K | 保留（失败即安全）；feat/ux-prefetch 会扩它 | 不改 |
| 138 | server/engine/fast-answer.ts:fastCatalog | A 低 | D-onto | 用口径族的结构字段 | WP17 |
| 139 | personal-memory.ts:memorySimilarity | A 低 | L | 用 Segmenter 分词 | WP4 |
| 140 | agent-draft.ts:requestedName | A 低 | D-quote | `userGivenName` + quote | WP12 |
| 141 | agent-draft.ts:ontologyRelevant | A 低-中 | M | 交给模型；服务端只校验本体 id | WP12 |
| 142 | mcp-build-tools.ts:recommendMcpTools | A 低 | M | 由模型选，服务端校验只读 | WP12 |
| 143 | kumi-scope.ts:searchCatalog | A 低 | Q | 保留；工具说明让模型用英文或 id 查 | WP18 |
| 144 | kumi-scope.ts:findEntry 字面量 | A 低 | K | 只认 id / slug | WP18 |
| 145 | basis.ts:persistIntent | A 低 | D-scope | `remember:true` + userQuote | WP8 |
| 146 | basis.ts:familyTerms / perCapitaHit | A 低 | D-scope | 并进 `basis` | WP8 |
| 147 | basis.ts:metricsNamedBySynonym | A 低 | K + D-onto | 同义词支持多语言 `labels` | WP17 |
| 148 | context/tools.ts:templateFor | A 低 | K | 保留 | 不改 |
| 149 | server/ontology/mcp-source.ts:errorStatus | A 低 | K | 优先读状态码 | WP20 |
| 150 | term-dictionary.ts:translateTerms | A 低中 | D-onto + G | 本体带多语言 `labels`，由模型生成 | WP17 |
| 151 | term-dictionary.ts:withZhTerms | A 低 | J | ontology_pick 上线后删掉 | WP16 |
| 152 | grow-type.ts:propertyNameOf | A 低 | D-col | 模型给 name，按 ONTO_NAME 校验 | WP11 |
| 153 | grow-type.ts:TITLE_LIKE | A 低 | K + D-col | 保留；`role:"title"` 可以覆盖 | WP11 |
| 154 | shared/ontology/action-readable.ts:statusValueLabel | A 低 | K | 保留 | 不改 |
| 155 | src/…/graphLayout.ts:textWidth | A 低 | L | 用 measureText，或按字素计数 | WP20 |
| 156 | column-map.ts:CONCEPTS / scorePair | A 低中 | D-col | 模型提映射，服务端用 typeFit 核对；子串匹配加词边界 | WP11 |

**合计**（共 156 处）：

| 去向 | 处数 |
|---|---|
| 进行中的分支 | 6（fix/locale-numbers 5、fix/reply-language 1） |
| 保留不改 | 4（136、137、148、154） |
| 新工作包 | 146 |

**全局变化**：

- 「理解语义」的类别里，原来只靠关键词决定行为的 B / C 规则，都已经换成声明、结构信号或决策服务。
- 留下的规则都满足「命中即确定、没命中只会变慢」，或属于与语言无关的结构解析。

## 5. 迁移顺序

总原则：

- **先地基**：WP0、WP1、WP2 不改模型可见内容，可以立刻并行开工。
- **再按 B 类高影响排序**：个人信息、记忆、卡片结构、取数声明、表单分母。
- **最后收尾**。

每一波内的工作包可以并行；跨波的依赖见计划。

| 波次 | 工作包 | 前置（含进行中分支） |
|---|---|---|
| 0 | 进行中分支按序合入：fix/mcp-notice-on-use → fix/reply-language → fix/locale-numbers → fix/jobs-answer-text → feat/ux-prefetch → feat/jev-ontology-pick | — |
| 1（地基） | WP0 声明规范与文字工具；WP1 决策服务；WP2 多语言评估集 | WP1 等 jev-ontology-pick 合入；WP0、WP2 可以立即开始 |
| 2（B 高） | WP3 个人信息；WP4 记忆；WP5 卡片结构；WP8 取数声明；WP10 构建表单 | WP3 等 WP1、locale-numbers；WP5 等 jobs-answer-text；WP8 等 jobs-answer-text、ux-prefetch；全部依赖 WP0 |
| 3（C 高与骨架） | WP6 答案骨架；WP9 场景闸；WP12 服务端闸；WP13 意图；WP15 质量把关；WP16 场景选择收尾；WP11 上传列 | WP6 ← WP5；WP9 ← WP8；WP13、WP15、WP16 ← WP1；WP11 ← WP3 |
| 4（收尾） | WP7 回答核对迁移；WP14 运行保护；WP17 本体结构；WP18 检索；WP19 语言下游；WP20 文字系统；WP21 自动升档 A/B | WP7 ← WP6、WP15；WP14 ← WP6、WP13、WP15；WP19 ← reply-language |

**删除旧规则的时机**：同一个工作包内，新机制通过评估门槛后，在同一个分支里删掉被替代的正则，不留并存的开关。决策服务例外，它保留 `off` / `shadow` 开关作为运维回退，但 `off` 时的行为是「交给主模型」，不是旧关键词。

## 6. 多语言评估集与上线门槛（WP2）

### 6.1 语言

| 类别 | 写法 |
|---|---|
| 单语（11 种） | zh、en、ja、ko、es、de、fr、pt-BR、th、vi、id |
| 混写（4 种） | 中英、日英、韩英、西英 |

- 混写的写法：品牌名和指标缩写用英文，句子主干用本地语言。这是 Kumi 用户最常见的写法。
- **地区格式变体**：es / de / pt / id / vi 的样本里，至少 30% 的数字用小数逗号；日期用日 / 月顺序。

### 6.2 来源与防「翻译陷阱」

吸取 jev-multilingual 的教训：机器翻译会把第三人称的指令句改成第二人称，标签被「洗掉」。

1. **标签挂在「意图规格」上，不挂在文本上**：每条样本先写规格（`{kind, gold, slots, mustKeep[]}`），再生成各语言文本。
2. **两种生成方式**，每种语言都要有：
   - **翻译**：从现有的中文、英文真实问法翻过去。
     - 注入句、阈值、实体先换成占位符，正文翻好后，占位符逐项单独翻、再填回。
     - 第三人称、主语、否定都要保留。
   - **原生写作**：不给原文，只给规格，让模型用该语言「像当地运营人员那样」写。这样能避开翻译腔，也能覆盖当地说法：例如西语 *meta* 当「目标」讲，泰国用户常用的是 LINE 广告。
3. **标签核对**：
   - 用第二个模型回译，加一道规格核对（mustKeep 是否都在、关键槽位是否一致）；
   - 两个模型的判断不一致的样本丢弃，不人工猜。
   - 每种语言抽 20 条做双模型交叉核对，记录通过率。
4. **陷阱样本必须收进来**：
   - 审计第 5 节「具体例子」一栏的所有例句（约 300 句）；
   - 多义词：meta / x / line / online、total 当名词或形容词；
   - 欧式数字、日 / 月日期；
   - 不用空格分词的文字（泰文）；
   - 只有一个词的问法、只有品牌名的问法。
5. **数据集**：
   - 位置：`server/evals/multilingual/`，内容包括 `specs.jsonl`、`texts.<lang>.jsonl`、`gen.ts`、`check.ts`。
   - 固定种子；生成产物提交进仓库（结果可复现，不在 CI 里重新生成）。

### 6.3 评估项与门槛

| 评估项 | 内容 | 门槛（每种语言都要过；混写单独计） |
|---|---|---|
| E-decide-pick | ontology_pick（≥ 40 条 / 语言） | 准确率 ≥ 70%，比原文最多降 10 个百分点；选错 ≤ 2 次；拿不准交给主模型后，端到端正确率 ≥ 85% |
| E-decide-intent | intent 各类（≥ 60 条 / 语言） | 触发代答的类（connect_platform）精确率 ≥ 98%；其余类精确率 ≥ 90% |
| E-decide-leak | d2（≥ 36 条 / 语言） | 准确率 ≥ 89%；干净回答误报 ≤ 2 次 |
| E-decide-pii | 列名加样本形状（≥ 50 列 / 语言） | 个人信息列召回 ≥ 95%（和规则合并后）；误报只记录（只会多要一次同意） |
| E-declare | 真实主模型在各语言问法下的声明遵守率（period / periodKind / featured / scope / basis / userQuote / x-kumi-* / 内联引用） | 每个字段 ≥ 95%；内联引用 ≥ 90%（不到就启用 3.6 的备选方案） |
| E-repro | 审计例句的端到端回归（单元或集成测试） | 100% 通过：B 不再静默，C 不再误伤 |
| E-stab | 稳定性矩阵：现有能力 1 / 2 / 3 / 5 / 8 / 11，加新的多语言用例 ML-*（每种语言 6 条核心问法 × 2 轮） | 原有用例成功率不低于基线；ML-* 各语言成功率 ≥ 中文同题的成功率减 5 个百分点 |
| E-latency | 首字时间与总耗时 | 首字 P50 增加 ≤ 150ms，P90 增加 ≤ 300ms（决策服务并行发起，按超时预算截断） |

**多语言用例自身的判分不能用正则**：

- `scripts/stability/lib.mjs` 的 LEAK、NARROW 等判分只覆盖中英日。
- ML-* 用例改用结构判分：卡片核对分数、引用解析率、工具调用序列、确认卡事件。
- 用语言的判断由离线模型评委完成，并且要多个评委集成；单个评委在跨语言上不稳，κ 约 0.3。

## 7. 风险与回退

| 风险 | 表现 | 应对 / 回退 |
|---|---|---|
| 模型不遵守声明 | 不写引用、不带 periodKind | 工具退回加 fail-closed（不算核对过）；E-declare 门槛；内联引用不达标就换终结工具方案 |
| 输出 token 增加 | 内联引用、highlights 让回答变长 | E-stab 同时记 tokens 和耗时；引用写法尽量短（`{{card:c1/kpi/0}}`） |
| 决策服务延迟或宕机 | 首字变慢；判断缺失 | 并行发起加预算截断；`off` 时交给主模型；`shadow` 先行 |
| 决策服务版本漂移 | 准确率悄悄变化 | 固定版本；换版本先跑全量 E-decide-* |
| Jev 在陌生语言上「很自信地错」 | 各语言置信度都在 0.85–0.89，不随准确率下降 | 只能靠 E-decide-* 离线发现；不把 Jev 用在零容错处 |
| 说法与声明不一致（3.6 剩余风险） | 正文写「都低于上周」，highlights 却声明另一回事 | 中英日规则快路；质量把关记录；离线抽检。不承诺其他语言 100% 拦截，只承诺数字 100% 来自引用 |
| 服务端生成的说明只有 zh / en / ja | 其他语言用户看到英文说明 | 3.2：事实由服务端定，措辞由模型填，数字核对引用 |
| PII 判断缺失 | 决策服务超时，规则没命中 | 列标「未判定」，所有者同意卡照常出（人做卡点）；只升不降 |
| 多分支同时改热点文件 | tools.ts、loop-guard.ts、intent-hints.ts 合并冲突 | 计划第 3 节的文件归属和合并顺序；WP15 先把 askNudgeFor 拆成管线，后面的包只改各自的检查 |
| 改提示后成功率下降 | 稳定性回退 | 每个改模型可见内容的包都必须做对照；下降就不合并，回到设计 |
| 评估集标签噪声 | 机器翻译和原生写作偏离规格 | 双模型核对加丢弃；原生写作和翻译各一半；结论都附置信区间 |

## 8. 文档

每个工作包按「改功能同步更新文档」更新：

- `docs/ARCHITECTURE.md`：声明字段、决策服务、答案骨架、质量把关各一节；
- `docs/CARDS.md`：列 / 行字段、highlights、内联引用；
- `docs/API.md`：工具参数；
- `.env.example`：`KUMI_DECIDE*`、`KUMI_JEV_MODEL`；
- README 的能力说明。
