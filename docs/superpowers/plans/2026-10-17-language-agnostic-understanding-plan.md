# 与语言无关的理解与校验：工作包计划（2026-10-17）

> 设计：`docs/superpowers/specs/2026-10-17-language-agnostic-understanding-design.md`（下文简称「设计」）。下文「#n」都指审计全量清单的行号。
> 基线：main fc3fffba。每个工作包（WP）由一个子代理在独立 worktree 完成。

## 0. 每个工作包的通用要求（子代理照此执行）

1. **分支**：从「当时的 main」开分支，命名 `lang/wpN-<slug>`。开工前确认第 2 节的依赖已经合入 main。
2. **提交**：只用 `git commit -m "…" -- <精确路径>`（多会话共用 index）。提交信息结尾带 `Co-Authored-By`。不 push、不 merge，由协调方合入。
3. **测试**：
   - 新机制先写测试（TDD）；
   - 审计里本包负责的例句全部写成单元测试，单测文件统一叫 `tests/lang-wpN-*.test.ts`；
   - `npm test` 只跑 sqlite 与 pg。
4. **改了模型可见内容的包**，范围包括工具说明、参数 schema、工具结果文字、隐藏提示、重写提醒，必须做稳定性对照：
   - **方法**同 `scripts/stability/`：3008 库的**只读备份**加门槛种子做副本，基线和修后各自独立做生产构建，用随机端口，同时跑，共用假平台；**不碰 3008，不读 .env**；
   - **用例**用本文各包列出的；从 WP2 合入起，再加多语言用例 ML-*；
   - **合并条件**：成功率不降（同一用例集合计），首字 P50 / P90 不超过设计 6.3 的上限；
   - **首字测法**（WP18 查因后补充）：上游缓存热度会让改了提示词 / 工具说明的一侧天然吃亏（只差一个空格的 A/A 对照首字 P50 就 +767 ms）。比首字时同时跑一个 A/A 对照（基线加一个无意义空格），以「修后 − A/A」判断；或用同一首个请求在两侧交替重放、同缓存状态比较；
   - **报告**写在 `docs/product-review/stability-lang-wpN/report.md`，附原始 jsonl。
5. **删旧规则**：新机制通过本包的门槛后，在同一个分支里删掉被替代的正则或关键词，并去掉对应的 `// i18n-ignore`。不留并存开关（决策服务的 `off` / `shadow` 除外）。
6. **文档**：
   - 更新 `docs/ARCHITECTURE.md` 的相关节；有改动时同步 `docs/CARDS.md`、`docs/API.md`、`.env.example`、README；
   - 界面文案补齐 zh / en / ja；
   - 用户可见处不出现 Jev、TypeSafe、OpenRouter 等供应商名，也不出现技术术语。
7. **完成标准**：
   - 本包的 E-repro 例句全部通过；
   - 有决策服务或声明的包，相应的 E-decide-\* / E-declare 达到门槛；
   - 稳定性报告不降；
   - 文档已更新。

## 2026-10-19 收缩范围（用户：「注意不要过度设计」）

剩余工作只修有真实失败例、用户能感到的具体问题，最小改动：

- **WP6**：只做「系统搭行」（整行引用 + map）、正文下一步必须有按钮 / 互斥选项单选、卡片流式测试去时序依赖；不做终结工具备选与全量内联引用改造。
- **WP7 取消**：数字核对已由 WP5 结构声明与服务端补全、locale-numbers 多写法匹配覆盖；不再迁移剩余核对器。
- **WP14 取消**：运行保护的结构信号改造没有真实失败例支撑；若真实复测发现具体问题再单独修。
- **WP19 只留两件已观察到的问题**：工具结果里的中文说明导致非中文用户偶尔收到中文回答（ML-pause / ML-rank）；后台记忆整理把西 / 韩语对话的记忆写成中文。其余不做。
- **WP13**：按现状收尾，build:* 意图保持 shadow，不再加机制。

## 1. 工作包列表

优先级：P0 = 地基与 B 类高影响；P1 = C 类高影响与骨架；P2 = 收尾。

| WP | 名称 | 优先级 | 审计行（#） | 改模型可见内容 | 依赖（含进行中分支） | 并行组 |
|---|---|---|---|---|---|---|
| WP0 | 声明字段规范与文字工具 | P0 | 88（并为 40 74 106 132 139 提供工具） | 否 | — | G1 |
| WP1 | 决策服务（Jev 封装） | P0 | 为 90 18 44 45 51 52 129 130 32 6 11 提供基础 | 否（默认 shadow） | feat/jev-ontology-pick | G1 |
| WP2 | 多语言评估集与判分 | P0 | 54 | 否 | — | G1 |
| WP3 | 个人信息列 | P0 | 6 11 65 104 | 是 | WP0 WP1 WP2 fix/locale-numbers | G2 |
| WP4 | 记忆写入与定义 | P0 | 7 47 96 139 | 是 | WP0 WP2 | G2 |
| WP5 | 卡片结构字段 | P0 | 2 3 27 31 35 92 105 109 | 是 | WP0 WP2 fix/jobs-answer-text | G2 |
| WP8 | 取数参数声明 | P0 | 10 29 59 80 81 103 112 113 128 145 146 | 是 | WP0 WP2 fix/jobs-answer-text feat/ux-prefetch | G2 |
| WP10 | 构建表单与本体构建语义 | P0 | 12 15 16 20 28 55 63 64 68 69 87 102 111 122 123 | 是 | WP0 WP2 | G2 |
| WP6 | 答案骨架（系统搭、模型填空） | P1 | 14 71 | 是 | WP5 fix/jobs-answer-text fix/reply-language | G3 |
| WP9 | 场景闸改看结构 | P1 | 19 77 78 79 | 是 | WP8 feat/jev-ontology-pick | G3 |
| WP12 | 服务端闸改原话引证 | P1 | 17 33 75 83 115 116 134 140 141 142 | 是 | WP0 WP2 | G3 |
| WP13 | 意图判断与常驻信息 | P1 | 18 44 45 46 53 89 108 129 130 | 是 | WP1 WP2 WP9（intent-hints.ts 顺序） | G3 |
| WP15 | 线上质量把关（含 d2） | P1 | 32 51 95 | 是 | WP1 WP2 fix/jobs-answer-text | G3 |
| WP16 | 场景选择收尾 | P1 | 90 151 | 是 | WP1 WP2 feat/jev-ontology-pick | G3 |
| WP11 | 上传列画像声明 | P1 | 34 66 67 84 85 86 118 119 120 121 126 152 153 156 | 是 | WP3 fix/locale-numbers | G3 |
| WP7 | 回答核对迁移到引用 | P1 | 1 4 5 8 9 13 30 36 37 42 57 82 | 是 | WP6 WP15 | G4 |
| WP14 | 运行保护改看结构信号 | P2 | 38 39 40 43 48 49 50 52 56 93 94 131 132 | 是 | WP6 WP13 WP15 | G4 |
| WP17 | 本体结构标记与多语言叫法 | P2 | 41 58 60 61 99 101 114 124 138 147 150 | 是 | WP8 WP10 | G4 |
| WP18 | 检索只作排序 | P2 | 62 74 91 100 143 144 | 是 | WP0 WP4 | G4 |
| WP19 | 回复语言下游中性化 | P2 | 70 72 73 76 97 107 117 | 是 | fix/reply-language WP14（loop-guard 顺序） | G4 |
| WP20 | 文字系统与显示杂项 | P2 | 98 106 110 125 127 133 135 149 155 | 少量（tool-error 文字） | WP0 | G4（随时可做） |
| WP21 | 自动升档 A/B | P2（条件） | —（评估 b） | 是（effort） | WP1 WP2 | G4 |

**同一并行组内，哪些可以同时开工**：

| 组 | 可以同时开工 | 例外 |
|---|---|---|
| G1 | WP0、WP1、WP2 | — |
| G2 | WP3、WP4、WP5、WP8、WP10（文件不相交） | — |
| G3 | WP6、WP9、WP12、WP15、WP16、WP11 | WP13 要等 WP9 合入，因为两者都改 intent-hints.ts 的同一段 |
| G4 | WP17、WP18、WP20、WP21 | WP7 → WP14 → WP19 按顺序合入（都改 loop-guard.ts，在 WP15 拆出的管线上逐项改） |

**不改**：#136、#137、#148、#154。
**进行中分支负责**：#21–#23、#25、#26 由 fix/locale-numbers 负责；#24 由 fix/reply-language 负责。

## 2. 进行中分支：依赖、冲突点与合并顺序

| 分支 | 状态（本文写作时） | 和本计划重叠的文件 | 影响 |
|---|---|---|---|
| fix/mcp-notice-on-use | 2 个提交 | server/engine/tools.ts、wiring.ts | 只在 tools.ts 的执行环境段有重叠，先合 |
| fix/reply-language | worktree 已建、还没提交 | language-reminder.ts、loop-guard（提醒语言）、intent-hints（ASK_TITLE、basisLang）、session-title、eval-gate、agent-draft draftLanguage（可能） | WP19 只做它没覆盖的下游；开工前先 diff 它的最终范围。WP6 依赖它：骨架里「用户的语言」由模型决定 |
| fix/locale-numbers | worktree 已建、还没提交 | shared/ontology/build/values.ts、import.ts、tabular.ts、read-table.ts、text-grounding / number-provenance 的数字解析 | WP3（values.ts formatOf）、WP11（values.ts、profile.ts）要等它合入；WP7 删除的正文数字核对，它可能刚改过。WP7 以它合入后的版本为准，删除即可 |
| fix/jobs-answer-text | 8 个提交，未合入 | server/ontology/tools.ts（提示）、answer-text.ts（新增）、loop-guard.ts、intent-hints.ts、show-card.ts、implementation-leak.ts、metric-consistency.ts、shared/ontology/time.ts、basis.ts | **热点**。WP5、WP6、WP8、WP15 都要等它合入。WP6 以 answer-text.ts 为起点 |
| feat/ux-prefetch | 6 个提交 | server/ontology/tools.ts、live.ts、shared/fast-answer.ts、server/engine/fast-answer.ts | WP8 要等它合入：推测取数会复用 compute_metric 的参数，新增的 periodKind / basis 等字段要进推测的取数键 |
| feat/jev-ontology-pick | 8 个提交 | server/engine/intent-classifier.ts（新增）、server/ontology/ontology-pick.ts（新增）、scene-ask.ts、summary.ts、intent-hints.ts、kumi-scope.ts、billing | WP1 把 intent-classifier 泛化成 decide/；WP16 改它的失败策略，从「退回关键词」改成「交给主模型」；WP9 改 scene-ask.ts |

**建议的合并顺序**：

```
fix/mcp-notice-on-use → fix/reply-language → fix/locale-numbers → fix/jobs-answer-text → feat/ux-prefetch → feat/jev-ontology-pick
→ G1（WP0、WP2 可以在上面这串合并期间先做、先合；WP1 等 jev-ontology-pick）
→ G2：WP10、WP4、WP3、WP5、WP8（文件不相交，谁先过稳定性谁先合）
→ G3：WP15（先合，拆出质量管线）→ WP6 → WP9 → WP13；WP12、WP16、WP11 不受顺序限制
→ G4：WP7 → WP14 → WP19；WP17、WP18、WP20、WP21 不受顺序限制
```

**热点文件归属**（每个文件同时只允许一个包在改；后合的包 rebase 后重跑测试）：

| 文件 | 依次由谁改 |
|---|---|
| server/ontology/tools.ts | jobs-answer-text → ux-prefetch → WP8 → WP9 → WP17 |
| server/engine/loop-guard.ts | jobs-answer-text → WP15（拆管线）→ WP6 → WP7 → WP14 → WP19 |
| server/engine/intent-hints.ts | jobs-answer-text → jev-ontology-pick → WP8 → WP9 → WP13 → WP16 → WP19 |
| server/engine/cards/show-card.ts、shared/cards/* | jobs-answer-text → WP5 → WP6 → WP7 |
| shared/ontology/build/profile.ts、values.ts | locale-numbers → WP3 → WP11 |
| shared/ontology/decisions.ts、choice-check.ts | WP10 → WP11（只改 periodRenameText） |
| server/ontology/basis.ts | jobs-answer-text → WP8 → WP14（只改 metricMentioned） |

## 3. 各工作包

### WP0 声明字段规范与文字工具（P0，G1）

- **范围**：
  - 设计 3.1 的类型、校验、原因码；
  - userQuote 匹配；ISO 区间核对；
  - `Intl.Segmenter` 工具（断句、分词、字素计数）；
  - `fold()`，完成 #88。
- **文件**：
  - 新增 `shared/declared/{types,validate,quote,period,index}.ts`、`shared/text/{segment,fold}.ts`；
  - 改 `shared/ontology/normalize-text.ts`，改用 `fold()`；
  - 新增 lint 脚本 `scripts/lint-i18n-ignore.mjs`：要求每处 `i18n-ignore` 注明「快路 / 结构」及没命中的后果，挂进 `npm run lint`。
- **接口**：
  ```ts
  export type DeclaredError = { code: "missing" | "enum" | "iso" | "range" | "quote_not_found" | "ref_unresolved" | "mismatch"; field: string; hint: string };
  export function verifyQuote(quote: string, userTexts: string[]): boolean;            // fold 后子串，≥2 字素
  export function verifyIsoRange(r: { from: string; to: string }, o?: { maxDays?: number }): DeclaredError | null;
  export function sentences(text: string, locale?: string): string[]; export function words(text: string, locale?: string): string[];
  export function graphemeLength(s: string): number; export function fold(s: string): string;
  ```
- **测试**：
  - quote 匹配覆盖 11 种语言加混写：大小写、重音、全角半角、泰文组合符号不被去掉；
  - Segmenter 能切英文句点和泰文；
  - #88 的 Promoción、Hà Nội、München 能对上。
- **模型可见**：否（normalize-text 会影响 resolve_entity 的匹配结果，跑一遍 `tests/ontology-*` 即可）。
- **稳定性**：不需要。
- **可并行**：是。
- **交付时的补充与裁定**（lang/wp0-declared，细节见 `docs/ARCHITECTURE.md`「与语言无关的理解」）：
  - 接口在上面的签名之外多了：`verifyIsoRange` 的 `o.field`（字段路径，默认 `period`）；`checkQuote(field, quote, userTexts)`、`verifyPeriodKind(period, kind, field?)`、`checkRequired` / `checkEnum` / `isOneOf` / `checkThreshold` / `checkRef` / `firstError` / `declaredError`；退回 `declaredRefusalText` / `DeclaredRefusal` / `refuseDeclared`；设计 3.1 字段目录的取值常量与类型（`PERIOD_KINDS`、`SCOPES`、`THRESHOLD_CMPS`、`OPTION_ROLES`、`COLUMN_ROLES`、`DECLARED_PII_LEVELS`、`MEMORY_KINDS` 等）。后续包从 `shared/declared/index.ts` 引用，不各自再定义。
  - `hint` 一律英文（设计 3.1 原则 5）；取值类型不对（数写成字符串）按 `missing` 退回。
  - `fold()` 不做按语言的转写：「Munchen」=「München」，「Muenchen」≠「München」（德语 ue ↔ ü 是语言规则，设计 0 非目标）。
  - lint 由 WP0 做（设计 1.2 原写 WP2）；没有现成的 `npm run lint`，新增了这个脚本。只查「按自然语言匹配的正则」（不是所有 i18n-ignore——大多数 i18n-ignore 标的是给模型看的中文提示，不是规则）；已有 698 处按文件计数进 `scripts/lint-i18n-ignore.baseline.json`，只许减少。

### WP1 决策服务（P0，G1）

- **范围**：把 feat/jev-ontology-pick 的 `intent-classifier.ts` 和 `durable/classifier.ts` 泛化成 `server/engine/decide/`（设计 3.4）。
  - 题的注册表；
  - 合并请求：ontology_pick、intent、route 合成一次；
  - 预算、并行发起、计量（来源 intent）、span `kumi.decide.<kind>`；
  - 开关 `KUMI_DECIDE`、`KUMI_DECIDE_<KIND>=on|shadow|off`；
  - **失败交给主模型**：通过返回值 status 交给调用方处理，本包不改调用方行为。
  - ontology_pick 迁过来时保持现有行为不变，失败策略由 WP16 再改。
- **文件**：
  - 新增 `server/engine/decide/{index,request,kinds/ontology-pick,kinds/intent,kinds/route,kinds/leak,kinds/pii-columns,kinds/copy-absolute}.ts`；
  - 改 `server/ontology/ontology-pick.ts`（改用 decide）、`server/engine/intent-classifier.ts`（只保留 Key 解析和连接池）、`server/engine/wiring.ts`；
  - 改 `.env.example`、`docs/ARCHITECTURE.md`。
- **接口**：见设计 3.4。每个 kind 导出：
  ```ts
  { id, prompt(input): ClassifierContext, read(result): Decision<V>, budgetMs, thresholds, evalSet: "server/evals/multilingual/<kind>" }
  ```
- **测试**：
  - 假分类器：超时、出错、拿不准、off、shadow（shadow 不改行为，只记录）；
  - 合并请求能按题拆回结果；
  - 计量一行、span 字段齐全、Key 不进日志；
  - 跑 WP2 的 E-decide-pick：合并问和分开问各跑一次，**合并后不低于分开**；不满足就改成并行的几次请求。
- **模型可见**：否。intent、route、leak、pii、copy 默认 `shadow`；ontology_pick 维持 jev-ontology-pick 已上线的行为。
- **稳定性**：做时延对照，能力 1 加 11，确认首字时间不变（shadow 的请求是并行的）。
- **依赖**：feat/jev-ontology-pick 已合入。
- **交付时的补充与裁定**（lang/wp1-decide，细节见 `docs/ARCHITECTURE.md`「决策服务（WP1）」，评估与对照见 `docs/product-review/stability-lang-wp1/report.md`）：
  - **合问**：评估（`server/evals/multilingual/run-merge.ts`，15 种写法两轮）三道题合问时 ontology_pick 71.3% → 71.7%、intent 持平、route 77.4% → 77.1%（净少 3 / 1054，在同一写法跑两次的波动内，但没做到「不低于」）。按本节规则：**ontology_pick + intent 合成一次请求，route 单独一个请求、同时发出**（`MERGE_AT_SUBMIT`）。Jev 的耗时不随 tokens 涨，并行与合问时延相同；pii_columns 一张表合问 99.2% → 100%。
  - **接口与设计 3.4 的出入**：`decideAtSubmit(scope, input)`、`decideOnce(scope, kind, input, o)` 的第一个参数是 `DecideScope`（`{ ctx, runId, agentId, providerId, signal }`），不是 `(ctx, rec)`——决策服务不依赖运行记录；`SubmitDecisions` 多 `kinds` 与 `handle(k)`（ontology-pick.ts 要把手挂到目录上）。`Decision` 多 `mode`（shadow 时调用方不得改行为，`actionable(d)` 一并判断）、`request`（合问的题）、耗时拆分与 `credits`；`DecideStatus` 多 `aborted`（运行取消）。注册项多 `show`（span 里的短写法）。
  - **提交时什么时候发**：Kumi 自己回答的新消息，在 `compileTools` 里目录算好后（`startSubmitDecisions`，原来 `prepareKumiCatalog` 里只发 ontology_pick）；没有目录（一套场景）时也发 intent / route。快速通道、「今天」、先接后答的运行照样问（并行不等；设计写「不走快速通道」，但走不走快速通道在发起之后才定），接进行为的包（WP13 / WP21）自己决定这些运行用不用结论。intent 在搭建里不问；ontology_pick 的「明确要搭建」跳过只对它自己。
  - **intent 的类别与阈值**：19 类沿用 WP2 评估集（`connect_platform:<6 个平台>`）；阈值先定 connect_platform 0.85、其余 0.6，WP13 按 E-decide-intent 逐类调。route：deep ≥ 0.6、fast ≥ 0.6，其余 normal。
  - **pii_columns**：一张表一次请求、每列一道 choice（`c<i>`），只给表头与形状；读成「表头 → 档位 | null（未判定）」。缓存（表头 + 形状哈希）、只升不降、未判定的处理由 WP3 做。
  - **copy_absolute**：WP2 没有它的评估集，题目写好、默认 shadow，切 on 之前要补评估。
  - **durable/classifier.ts** 保留为 R9 实验模块（`classifyWithBudget`、`readOntologyPick` 等仍从这里引用），没有整体搬进 decide/。
  - **计量**：一次请求一行，`sourceRef` = 合问的题（`ontology_pick+intent`、`route`、`leak`……）；同一运行里同一组题再问一次，幂等键加 `:2`、`:3`，不被去重吞掉。
  - **评估与线上同一写法**：`run-decide.ts` 的 intent / route / leak 问题改为引用注册项（逐字节相同，1,014 条核对）。Jev 多语言基线（WP2 当时没跑）：`results/decide-summary.jev.json`。

### WP2 多语言评估集与判分（P0，G1）

- **范围**：设计第 6 节。
  - 规格加两种生成方式（翻译、原生写作）、双模型核对、陷阱样本；
  - 判分脚本 E-decide-\*、E-declare、E-repro；
  - 稳定性多语言用例 ML-\*，用结构判分；
  - eval-gate 的语言检查改掉（#54）。
- **文件**：
  - 新增 `server/evals/multilingual/{specs.jsonl,texts.*.jsonl,gen.ts,check.ts,run-decide.ts,run-declare.ts}`；
  - 新增 `tests/fixtures/lang-repro/*.json`：审计例句，每条带期望行为与负责的 WP；
  - 改 `scripts/stability/cases.mjs`（加 ML-\*，以 6 条核心问法 × 11 种语言起步）、`scripts/stability/lib.mjs`（结构判分）、`shared/eval-gate.ts`。
- **E-repro 的组织方式**：每条例句标明负责的 WP，各 WP 完成时把自己那部分从 `todo` 改成 `must_pass`。CI 只跑 `must_pass` 的部分，未完成的部分不影响构建。
- **成本**：翻译和生成预计约 $3–5，用评估专用的 OpenRouter 连接；Key 的获取方式同 eval/jev-decisions（只读备份、进程内解密），**不读 .env**。
- **模型可见**：否。
- **稳定性**：ML-\* 用例在 main 上先跑一次基线，作为后续各包的对照。
- **可并行**：是。

### WP3 个人信息列（P0，G2）

- **范围**：#6、#11、#65、#104。
- **改法**：
  - 列的 `pii: none | contact | identity | sensitive` 取三方并集，只升不降：
    1. 规则（列名词表保留作快路）；
    2. 决策服务 `pii_columns`：每张表一次，输入是表头加样本形状（只给形状，例如 `###-####-####`、`Aaaa Aaaa`，不给原值），按「表头 + 形状」的哈希缓存；
    3. 模型在 propose_type_from_data 里声明。
  - 值的格式检测换成 libphonenumber-js（按工作空间区域选默认国家），并补常见证件号的校验位规则：CPF、NIK、주민등록번호。
  - 决策服务超时或出错时，列标 `pii:"unverified"`：导入前照常出所有者同意卡，并列出这些列；read_attachment 对这些列按格式规则打码。
  - **决策服务不能把规则判为 PII 的列降级。**
- **文件**：shared/pii-text.ts、shared/ontology/build/profile.ts、shared/ontology/classify.ts、shared/ontology/build/values.ts（formatOf）、server/ontology/change-tools.ts（propose_type_from_data 的参数）、server/engine/tools.ts（read_attachment 的打码）、`package.json`（加 libphonenumber-js）。
- **接口**：
  ```ts
  type PiiLevel = "none" | "contact" | "identity" | "sensitive" | "unverified";
  piiOfColumns(table, { declared?, decide? }): Promise<Record<string, PiiLevel>>;
  maxPii(a, b): PiiLevel;   // 只升
  ```
- **测试**：
  - 审计里 #6、#11 的全部列名（ko / de / pt / id / vi / th / es），加上 010-1234-5678、(11) 98765-4321；
  - 决策服务关掉、超时时的行为；
  - E-decide-pii 达到门槛。
- **模型可见**：是（propose_type_from_data 的参数、read_attachment 的打码结果）。
- **稳定性**：能力 3（上传建模）、能力 8；ML-upload（ko、de、pt 的上传表）。
- **依赖**：fix/locale-numbers（values.ts）、WP1、WP2。
- **冲突**：values.ts 先由 locale-numbers 改。
- **交付时的补充与裁定**（lang/wp3-pii，细节见 `docs/ARCHITECTURE.md`「列的个人信息（WP3）」，对照见 `docs/product-review/stability-lang-wp3/`）：
  - **列名词表保留作快路，不删**：本节「规则（列名词表保留作快路）」与隐私关口「原本会拦下的不能变成不拦」一致——删掉后决策服务答「不是」或没有决策服务时，中英日原来认得出的列会漏。删掉的是它「没命中 = 不是个人信息」的角色：没命中时交给决策服务与声明，决策服务没答标未判定。三处词表（profile / pii-text / classify）都改写成快路注释，lint 基线收紧 11 处。
  - **pii_columns 默认 on**（E-decide-pii 15 种写法召回 ≥ 95%；另跑 `run-pii-tables.ts`：11 种语言各一张真实写法的上传表、两轮，个人信息列 92 / 92、误报 0 / 60）。
  - **未判定的边界**：只在开关 on、决策服务 timeout / error / aborted / 某列没答时出现；没有分类器（unavailable）、shadow、off 不出现（和原来一样只看规则）——不然没配决策服务的部署每次导入都要同意。模型声明过（含 none）的列不算未判定。执行导入（runImport）时不因未判定挡住。
  - **读表格时名字不打**：决策服务的 identity 分不出名字和证件号，按样本形状分——数字形状（证件号、生日）全打，名字形状不打，与原来「姓名不打」一致；本体里 identity 一律存成 personal（打码）。
  - **范围比本节多两处**：内联进用户消息的小 CSV / TSV（原来只按整段文字打码，列名规则也没用上）按列打码后重新写成 CSV；上传表格附件时先问一次决策服务（命中缓存，不占首字）。自动应用新属性（#104）在 `autoApply` 里问决策服务（`ClassifyOptions.piiLooks`），classify 本身仍是同步的纯函数。
  - **电话**：libphonenumber 多地区试会把金额 / 日期认成电话，加了约束（见架构文档）；原来的三种结构写法照旧算（只升）。工作空间地区由本体时区推出。
  - **没做**：沙箱 `bash` / `read`、MCP 结果里的本地写法电话（整段文字里认电话误报太多）；集成样本字段仍只按列名与格式。

### WP4 记忆写入与定义（P0，G2）

- **范围**：#7、#47、#96、#139。
- **改法**：
  - remember 工具和后台 consolidate 输出结构化记忆：
    ```ts
    { kind: "preference" | "definition" | "format_rule" | "fact",
      term?, aliases?: string[], rule?,
      flags: { secret, others_pii, business_number, one_off } }
    ```
  - 服务端：flags 任一为真就拒绝写入；格式规则（sk-、JWT、Bearer、邮箱、+ 号电话）保留；
  - memoryDefinitions、memoryFormatRules 改为按 `term` / `aliases` 做确定性匹配（aliases 由模型写，可以是多种语言）。顺带补上评估 c2 里「X 只算 / 按…」这类漏掉的真定义；
  - 去重相似度改用 Segmenter 分词。
- **文件**：shared/personal-memory.ts、server/engine/tools.ts（remember）、server/memory/consolidate.ts、server/memory/store.ts（结构字段，加迁移）、server/engine/intent-hints.ts（只改 memoryDefinitions、memoryFormatRules 两段）、server/db/migrations/\*。
- **测试**：
  - 审计 #7 的西语、德语例句全部被拒；
  - 演示空间 14 条真定义能被认出；
  - 「花费指标只有一个口径」不能被误认成在定义「花费」（r13 的回归）；
  - 泰语去重。
- **模型可见**：是（remember 的 schema、consolidate 的提示、记忆注入的提示）。
- **稳定性**：M1-newcust、M2-conv、M3-unit（能力 4）、T-color、能力 1；ML-memory（es、ko）。
- **冲突**：intent-hints.ts 的这两段在 jobs-answer-text 之后才能改；不碰别的段。
- **交付时的补充与裁定**（lang/wp4-memory，细节见 `docs/ARCHITECTURE.md`「个人记忆」的「结构声明」，对照见 `docs/product-review/stability-lang-wp4/`）：
  - 声明也接进了 Agent 记忆的 `remember`（结构存在资源 `data.structure`），不只个人记忆；
  - 写数要求不按 term 匹配：声明为 `format_rule` 的都给，与这句话怎么问无关（「¿Cuánto vendimos?」认不出「在问数」，按动词形态配别名不可靠）；
  - 没有结构的旧记忆（设置页手写的、改过内容的、上线前的）由后台整理另用一次短调用补声明（`DECLARE_PROMPT`，每次最多 20 条）——和整理放在一起时模型判得粗；
  - 演示空间 c2 的 14 条认出 13 条（「哪些活动该停了」话里没有被定义的说法，按说法匹配接不住），误认 0/26；
  - 用户在设置页自己写的记忆没有模型声明，只查格式规则。

### WP5 卡片结构字段（P0，G2）

- **范围**：#2、#3、#27、#31、#35、#92、#105、#109。
- **show_card 的 schema 新增字段**：
  - 列：`period{from,to}`、`field`；
  - 行：`date`（ISO）、`role:"total"`；
  - 卡片：`compare`、`limit`、`limitQuote`、`highlights[]`（只定义 schema，核对放在 WP7）；
  - 邮件 / 渠道卡：`unsubscribeUrl`。
- **服务端只核对字段**：
  - 列期间和引用那次计算的期间一致；
  - 行日期和引用行一致；
  - 合计行只有 `role:"total"`；
  - 字段语义按 `field` 判断；
  - 行数等于 `limit`；
  - 副标题由 `compare` 生成；
  - 退订按结构判断。
- 删掉 labelTime、rowWhen / WEEKDAYS、TOTAL_LABEL（卡片侧）、labelSemantic 的列名正则、topNMismatch、claimsComparison、hasComparisonData、hasUnsubscribe 的文字判断。ref-align 改为按字段对正。
- **文件**：shared/cards/{types,schema,card-text,field-semantics,comparison-claim,ref-align,resolve}.ts、shared/channel-rules.ts、server/engine/cards/show-card.ts、src/features/cards/\*（副标题渲染）、docs/CARDS.md。
- **测试**：#2、#3 的 es 日 / 月日期与韩文期间；#31 的 합계 / Gesamt；#27 的 Visitantes únicos；#35 的韩文 Top N；#109 的 7 种退订写法。
- **模型可见**：是（show_card 的 schema 和说明）。
- **稳定性**：T-daypair、T-daypair-spend、T-weekpair、T-weekdiff、T-weektotal、T-sum、Q3-rank、Q4-group、T-site-kpi；ML-card（es、de、ko）。
- **依赖**：fix/jobs-answer-text（show-card.ts、metric-consistency）。
- **交付时的补充与裁定**（lang/wp5-card-fields，细节见 `docs/CARDS.md` §3「结构声明」）：
  - 行的声明写成行对象里的保留键 `_date` / `_role`（不叫 `date` / `role`：常见的列 key 就叫 `date`，会撞）；列 key 不能用这两个名字。日期列（`type: "date"`）里写的 YYYY-MM-DD 也算这一行的日期。
  - 接口：核对都在新文件 `shared/cards/declared.ts`（`periodProblems` / `rowDateProblems` / `totalRowProblems` / `limitProblems` / `compareProblems` / `cardDeclaredRefusal`，以及 WP6 / WP7 可复用的 `cardGroups`、`stepPeriod`），字段对齐在 `field-semantics.ts` 的 `fieldProblems`；问题统一是 WP0 的 `DeclaredError`（加 `detail`），show_card 一次退回全部（英文，`declaredRefusalText` 同一格式）。取值常量 `CARD_ROW_ROLES`、`HIGHLIGHT_RELATIONS` 加在 `shared/declared/types.ts`。`highlights[]` 的结构：`{ rows, column?, relation, against?: { rows?, column?, value? } }`，随 `ResolvedCard.highlights` 保存，WP7 核对。
  - 合并前（协调方要求，北极星「快」）：能从引用确定性推出的声明不要模型写——period / field / `_date` 没写时由服务端按引用补，不再有「必须声明」的退回（原先两处：两段时间时每个数字列要 `period`、按下标引用要 `field`）。代价：两列挂反、下标数错只在模型自己声明时才查得出（推出来的值和引用一致，查不出错）；结构性的核对（同一行各格子同一天、`$calc` 与本行格子同一天、对象行引用合计、行数 = limit、对比值比主值晚）照旧。早先的版本：`_date` 起初也设成必填（几次计算的按天结果同表时），第一轮稳定性对照里它占了退回的大头（22 次退回里 42 项），改为可选：没声明时按结构核对同一行各格子是不是同一天（两列都声明了期间时比位置、`$calc` 与这一行自己的格子比），对不上才退回要 `_date`；剩下「各格子一起错开、行名写错」只有声明了 `_date` 才查得出。`limitQuote` 只核对、不退回（模型常写成译文或改写）。其余声明是可选的，没写就不核对、不当成任何取值。
  - `_date` 对位：列声明了期间、这一天不在里面时按在期间里的位置对位（月对月也对），列没声明期间时按星期几对位（和原来行名是日期时的做法一致）。
  - `compare` 是对比期间 `{from,to}`；副标题的「对比 …」由界面按它写（zh / en / ja），副标题文字不再删改。`unsubscribeUrl` 只加在邮件卡片上（社媒帖子没有退订）。
  - 运行保护里的 Top N 重写（`topNMismatch`）删掉，不在 WP5 的热点文件里，但只是去掉一个条件，和 WP15 拆管线不冲突。
  - 字段形态（`fieldSemantic`）保留：它看的是接口字段名（`bounce_rate`），属于结构；列名那一套（`labelSemantic` 与中英日词表）删掉。

### WP8 取数参数声明（P0，G2）

- **范围**：#10、#29、#59、#80、#81、#103、#112、#113、#128、#145、#146。
- **compute_metric / query_objects / resolve_entity 新增参数**：
  - `periodKind`、`periodSource`、`periodQuote`；
  - `filters.featured`、`scope`；
  - `basis`（枚举或数组）、`part`、`threshold`、`remember`（带 userQuote）。
- **服务端**：
  - 删掉按原话的自动改写：weekFixed、featuredAuto、wantsAllVariants、basisFromText、BOTH、familyTerms、persistIntent、saidTime、questionThresholds；
  - 改成**按声明执行，并确定性核对**；
  - 口径闸改为：没有 `basis` 且族内有多个口径 → needs_choice（与语言无关）；
  - MCP 的 basisChoice 一并改。
- 推测取数（ux-prefetch）的取数键要包含新字段。
- **文件**：server/ontology/tools.ts、basis.ts、notes.ts、context/retrieve.ts（saysFeatured）、metrics.ts、shared/ontology/time.ts、server/engine/prefetch.ts、server/engine/fast-answer.ts（快速通道代答时写出声明字段）、server/mcp-server/\*（basis 参数）、docs/API.md。
- **测试**：审计例句（ko、es、de 的「上周」「主推」「所有颜色」「两个口径都要」「平台口径」）在声明正确时得到正确结果；缺声明时的退回码；E-declare 中的 period / featured / scope / basis 各项 ≥ 95%。
- **模型可见**：是（参数 schema、工具说明、工具结果的提醒）。
- **稳定性**：能力 1 全集，重点是 T-week、T-stock、T-color、T-colors-kpi、T-claims-roas、Q2、Q5-ambiguous、S-\*；能力 2（口径）；ML-query（11 种语言 × 「上周 / 主推 / 两个口径」）。
- **依赖**：fix/jobs-answer-text、feat/ux-prefetch（tools.ts、prefetch.ts）。
- **冲突**：tools.ts 热点；intent-hints.ts 中 basis 那几段。
- **交付时的补充与裁定**（lang/wp8-fetch-params，细节见 `docs/ARCHITECTURE.md`「与语言无关的理解」的 WP8 一条，对照见 `docs/product-review/stability-lang-wp8/`）：
  - 能由服务端从参数确定推出的不让模型写（协调方 2026-10-18 裁定，速度优先）：`periodKind` 不在 schema 里（预设就是性质，内部调用写了照样核对）；`periodQuote` 只在传具体日期时写；`periodSource` 换成 `defaultPeriod: true`，只在模型自己补默认期间时写——没写按用户说了时间处理，不拿「没声明」去提醒「时段不对」。快速通道代答只写 basis / basisQuote。`remember` 并进 `rememberQuote`（写了就是要记住）。新参数说明压到一句。
  - `basis` 之外加了 `basisQuote`：声明的口径和本会话提问卡的选择 / 跳过、记忆偏好、没人能回答时的默认不一致时必须有用户原话——不然模型能绕过口径闸替用户挑口径。
  - `familyTerms`（本体里的叫法在话里出现）保留作隐藏提示与快速通道的快路：没命中只是少一个提示，口径闸照样按指标名先问；`perCapitaHit`（中文拆字）删掉。`measuresAsMetricParts` 同样保留作快路，加了词典译名，提示改成让模型写 `part`。
  - `scope: all_variants` 在 compute_metric 上只和 `filters.featured` 一起用（别的情况由 resolve_entity 声明 scope 给全同名几件）；query_objects 不接 featured（先 resolve_entity 再按 _oid 查）。
  - resolve_entity 声明 featured、而 text 就是那件商品的名字时，照常按名称找、同名几件里按主推记录选（结果带其余同名几件，可换）。
  - `unscopedOptionNote`（#61）、`featuredTypes` 的「主推」类型词（#60）不在本包，留给 WP17；`docIntent`（#78 basisSource）留给 WP9。
  - E-declare：run-declare.ts 的 featured 只数顶层键，`filters.featured` 计不进去；可选字段（scope、featured）的「声明率」按全部调用算没有意义，报告里只列 basis。periodKind 不再由模型写，E-declare 不计。

### WP10 构建表单与本体构建语义（P0，G2）

- **范围**：#12、#15、#16、#20、#28、#55、#63、#64、#68、#69、#87、#102、#111、#122、#123。
- **改法**：
  - ask_user 的 `x-kumi-kind` 改为必填，repair 补不上就退回；
  - 新增 `x-kumi-option-role`、`x-kumi-binds`、`x-kumi-computable`、`x-kumi-threshold`、`x-kumi-scenario`；
  - 推荐理由放独立字段；
  - 分群新增 `window`。
- **服务端**：
  - choiceMismatches 改用 metricFormula 精确比对，backedFormulas 升为主路径；
  - number-provenance 只核对引用（previewRef、totalRows）；
  - hasNewScenarioOption、existingScenarioMentioned、isExcludeChoice、isComboOption、isNameField 改为按角色判断；
  - segmentPeriodRefusal 改为按 window 判断；
  - UNCOMPUTABLE 改为按 computable 判断。
  - 删掉对应的正则；jargonIn 只保留 snake_case 规则和中英日词表作快路。
- **文件**：shared/ontology/decisions.ts、shared/ontology/build/{choice-check,number-provenance}.ts、server/ontology/{scenario-choice}.ts、server/ontology/build/{session-build,segment-period}.ts、shared/schema-form.ts、src/components/SchemaForm.tsx、server/engine/interactive.ts（ask_user 的 schema 说明）。
- **测试**：#12 的西语分母反选；#20 的「새 시나리오 만들기」；#16 的韩文阈值；#69 的三种语言；#87 的 Ninguno / 둘 다 / Beide；#122 的 nombre_escenario。
- **模型可见**：是（ask_user 和构建工具的 schema、退回提示）。
- **稳定性**：能力 3（搭建本体、新建场景）、能力 11（多场景选择）、能力 8；ML-build（es、ko 搭场景）。
- **冲突**：decisions.ts 由本包先改；periodRenameText 留给 WP11。

### WP6 答案骨架：系统搭、模型填空（P1，G3）

- **范围**：设计 3.6，#14、#71。
- **第一步：对照实验**（结论写进报告，再定方案）：
  - 方案 A：内联引用 `{{ref|calc|card}}`，保留流式；
  - 方案 B：终结工具 `answer({...})`；
  - 两种方案各跑一遍稳定性矩阵加首字时间；默认用 A，A 的引用遵守率低于 90% 才用 B。
- **第二步：实现**（以 answer-text.ts 为起点）：
  - 骨架组装：结论句、卡片、替你做的选择、需要你定、下一步、补充说明 ≤ 2 句；
  - 内联引用的流式解析和渲染：和卡片同一个格式化函数，金额带币种；
  - ungroundedNumbers 改为「未绑定」检查（按结构排除日期、序号、用户原话里的数）；
  - 排除说明（`excluded`）由服务端渲染，删掉 silentSampleOfRun 的 said 正则；
  - 系统提示词和工具说明改为骨架写法（**只用英文写规则**，回答语言由模型决定）。
- **文件**：
  - 新增 `server/engine/answer/{assemble,inline-refs,render}.ts`；
  - 改 server/ontology/answer-text.ts、shared/cards/text-grounding.ts、server/engine/loop-guard.ts（把这几项检查接进 WP15 的管线）、server/engine/kumi.ts（提示词）、src/features/conversation/\*（渲染引用、「未核对」的占位）。
- **测试**：引用跨流式分块时的缓存；解析失败显示占位；西语「unos 560」写成 approx；#71 的西语排除说明不再触发重写。
- **模型可见**：**是（系统提示词、回答格式）——影响最大的一包**。
- **稳定性**：能力 1、2、3、5、8、11 全集，加 ML-\* 全集，每侧 3 轮；另外记录 tokens 和首字时间。
- **依赖**：WP5、fix/jobs-answer-text、fix/reply-language。
- **冲突**：loop-guard.ts（在 WP15 之后）、show-card.ts（在 WP5 之后）。
- **交付时的补充与裁定**（lang/wp6-min，细节见 `docs/ARCHITECTURE.md`「下一步按钮与系统搭行（WP6，收缩后的范围）」，对照见 `docs/product-review/stability-lang-wp6/`）：
  - **范围按用户「不要过度设计」收缩**：只做系统搭行（整行引用 + map）、正文提到的下一步要有按钮（`{{next:…}}`）与互斥选项单选、卡片流式测试去时序依赖。正文全量内联引用、终结工具备选、`server/engine/answer/` 等新抽象层不做；审计 #14、#71 的 E-repro 留在 todo。
  - 完整版（内联引用 + 未绑定检查 + 排除说明改由界面渲染）做完并跑过对照，留在分支 lang/wp6-answer-skeleton（e2f90b87）供以后参考，不合入。

### WP9 场景闸改看结构（P1，G3）

- **范围**：#19、#77、#78、#79。
- **改法**：
  - nowIntent 改为看 compute_metric / query_objects 的 period：相对预设就当「当下」；
  - writeIntent 改为看调用的动作是不是 effect=write；
  - docIntent 改为看 `basisSource:"asset"` 加本轮读过这份资产；
  - GENERIC_PROMO 改为 ontology_pick 的 ask 分摊，加场景的 `kind:"promo"`（字段由 WP17 补齐；本包先读模板里已有的标记）。
  - 提交时的 intent-hints 不再按原话预判场景闸。
- **文件**：server/ontology/scene-ask.ts、server/engine/intent-hints.ts（场景那几段）、server/engine/fast-answer.ts（消费 nowIntent 的地方）、server/ontology/tools.ts（sceneGate）。
- **测试**：「지난주 Meta ROAS」「ROAS letzte Woche」不再出场景卡；「pausa la campaña」不先问场景；「según el informe」先读资产。
- **模型可见**：是（闸的结果、隐藏提示）。
- **稳定性**：Q1–Q6、能力 11、TD-pause、W1–W3；ML-scene（ko、de、es）。S1 类问题不能复发。
- **依赖**：WP8、feat/jev-ontology-pick。
- **交付时的补充与裁定**（lang/wp9-scene-gate，细节见 `docs/ARCHITECTURE.md`「与语言无关的理解」的 WP9 一条，对照见 `docs/product-review/stability-lang-wp9/`）：
  - `basisSource: "asset"` + `assetId` 合成一个字段 `basisAsset`（资产 id；有它就是按资产算，模型少写一项，与 WP8「能推出的不让模型写」一致）。读过的资产由 durable `afterTool` 记进 `RunRecord.assetsRead`，没读过退回 `ref_unresolved`。
  - writeIntent 没有换成「开头看 effect=write」（提交时还没有调用）：开头不再预判，场景闸只在场景上取数时拦，动作工具上没有场景闸；原来只给中英日的「写操作」隐藏提示改写进集成动作工具的说明（`LIVE_WRITE_NOTE`）。推测取数不再按原话跳过写操作。
  - 一条消息开始时只有 Jev 判定 ask 才强制先问；只有关键词（Jev 关着 / 影子）也交给模型（与 Jev 拿不准同一段提示），不再强制先问。
  - GENERIC_PROMO 与 candidateScenes 的大促词表（#99 的同一条正则）一并删掉：点名 / 扩候选按目录内容认独有或共有的叫法；Jev ask 时按 `kind: "promo"`（目录条目字段，本体里声明了才有；WP17 补 schema，现在先认模板标识 `promo`）扩。
  - 多语言基线 ML-rank 的病因：德 / 法 / 西等语言 Jev 常超时（约 600ms 的预算线上）→ 交给模型的提示只有原话命中中英日「当下」才写「用公共本体」；同时口径卡按全部本体出，写着「ROAS（双 11 投放）」，把模型带进双 11 取上周的数。修法：提示里的规则不再看原话；场景没定时口径只看公共本体（`basisScopeIds`）；场景上按相对期间算出空结果时提醒换公共本体。Jev 的预算不在本包改。
  - 场景提问卡的「最近的实时数据」不再标推荐；几个场景都被点名（各自独有的触发词）时不再先问。

### WP12 服务端闸改原话引证（P1，G3）

- **范围**：#17、#33、#75、#83、#115、#116、#134、#140、#141、#142。
- **改法**：
  - create_automation / create_rule 在搭建模式里改为：要么用户在确认卡上确认就放行，要么带 `userQuote`（`verifyQuote`）就放行；不再看关键词；
  - region 带 userQuote；
  - 起草 Agent 时逐项声明 `needs[{need,userQuote}]`、`userGivenName`；
  - residueTerms 改为只和能力目录 / 本体比对；
  - 编辑背景条目只校验 id；
  - 上传集成只认 `up_*` 或枚举；
  - start_build 的 `name` 取代 appNameIn；
  - ontologyRelevant、recommendMcpTools 交给模型选，服务端校验 id 和只读。
- **文件**：shared/automation-intent.ts（automationRefusedInBuild）、server/automations/tools.ts、server/ontology/rule-tools.ts、server/ontology/signals/{tools,providers}.ts、server/engine/agent-draft.ts、server/engine/agent-build-tools.ts、server/ontology/context/tools.ts、server/ontology/builder-tools.ts、shared/session-title.ts、server/engine/mcp-build-tools.ts。
- **测试**：#17 的「Envíame cada lunes el informe」不再被拒；#83 的서울 / München；#33 的西语 Agent 描述；quote 不在原话里时退回 `quote_not_found`。
- **模型可见**：是（参数和退回提示）。
- **稳定性**：能力 5（W1–W3、TD-pause）、自动化相关用例、起草 Agent 用例；ML-gate（es、ko、de）。
- **冲突**：agent-draft.ts 的 draftLanguage 留给 WP19。

### WP13 意图判断与常驻信息（P1，G3）

- **范围**：#18、#44、#45、#46、#53、#89、#108、#129、#130。
- **决策服务 `intent` 的类别**：

  | 类别 | 说明 |
  |---|---|
  | `ask_data` | 问数 |
  | `ask_definition` | 问口径或定义 |
  | `build:{ontology\|app\|integration\|agent}` | 要搭建 |
  | `automation:{schedule\|condition}` | 要自动化 |
  | `connect_platform:<id>` | 要接平台 |
  | `copywriting` | 写文案 |
  | `today` | 问今天 |
  | `wish` | 模糊的愿望 |
  | `parallel` | 可以拆开并行做 |
  | `chat` | 闲聊 |

- **规则**：
  - 只有 p ≥ 每类阈值才给强提示；
  - 拿不准时不给强提示，但常驻信息（已接 / 未接平台、能力清单）一直给；
  - today_brief 一直提供；
  - 先接后答的代答只在 `connect_platform` 的 p ≥ 0.85 且平台没接时触发，删掉 DATA_CUE；
  - 连接按钮来自结构化的「未接平台」声明；
  - 资产打 `brand_voice` 标签（WP17 的字段，本包先读名称和模板标记）。
- **上线方式**：先 shadow 一周，看 E-decide-intent 和线上分布，再切 on。
- **文件**：server/engine/intent-hints.ts、server/engine/build-modes.ts、shared/automation-intent.ts（automationIntent / hint 部分）、shared/connect-first.ts、server/engine/connect-first.ts、shared/today.ts、server/engine/today-answer.ts、server/engine/workspace-assets.ts、shared/subtasks.ts、server/engine/decide/kinds/intent.ts。
- **测试**：#18 的「¿Vamos bien con la meta de ROAS?」不再代答；online 不再误命中 line；各类的多语言样本；决策服务 off 时没有强提示，但功能仍然可用。
- **模型可见**：是（隐藏提示、工具集：today_brief 常驻）。
- **稳定性**：Q6-missing、TD-overview、Q1-today、S-today、搭建用例（创建 Agent、看板）、能力 5；ML-intent（11 种语言 × 接平台 / 搭建 / 自动化 / 今天）。
- **依赖**：WP1、WP2、WP9（intent-hints.ts 的顺序）。
- **交付时的补充与裁定**（lang/wp13-intent，细节见 `docs/ARCHITECTURE.md`「与语言无关的理解」的 WP13 一条）：
  - **没有先 shadow 一周**：intent 默认直接 on，代替「看一周线上分布」的是离线门槛——阈值逐类按 E-decide-intent 的 Jev 逐条结果（改写提问后重跑的 `results/decide-jev-wp13.jsonl`，与线上同一份提问）调到每种写法都过门槛，`server/evals/multilingual/intent-gate.ts` 按线上读法与用法判、`tests/lang-wp13-intent.test.ts` 核对。阈值：connect_platform 0.85、ask_data / ask_definition 0.9、wish 0.8，chat 不判，其余 0.6。
  - **搭建几类改写提问后上线**：先按协调方裁定暂停 build:\*，改写提问（「场景」任何语言都是 build:ontology、应用要说了界面、定时自动化要助手自己去做）后用 with-backup-key 重跑 E-decide-intent（`results/decide-jev-wp13.jsonl`）：build:ontology 召回 9/120 → 98/120，搭建、自动化各类每种写法精确率 100%，于是 build:\* 按 0.6 打开；r45 三条转 must_pass。
  - **问到没接的标准平台照样先接后答（协调方裁定，取代计划里「只在 connect_platform 时触发」）**：问数（ask_data 过阈值）且按专名只点名了一个没接好的标准平台、或要接它（connect_platform ≥ 0.85）就直接发起接入；意图判断拿不准 / 超时 / 关着时主模型回答 + 「连接 X」按钮。西语「la meta de ROAS」不算点名。
  - **缺平台的那一行**：平台按专名认（`shared/platform-names.ts`，合并了原 `MISSING_PLATFORMS`、`PLATFORM_TERMS`、`OTHER_PLATFORMS`，补了韩泰日音译），同时是普通词的 meta / x / line 只认专名写法；是不是在要数看意图判断，拿不准照给。
  - **today_brief 常驻与首轮 40 个工具的上限冲突**：40 个本体、10 个集成的工作空间里加上它首轮是 41 个（单一主助手设计的验收 ≤ 40）。裁定：上限优先——已经满了、又不是「今天」的快路时这一次先撤它，其余情况一直提供。
  - **brand_voice**：本包只把「写文案」改成也认意图判断；按资产标记认语气指南等 WP17 的字段（r53-es-2 仍是 todo）。
  - **稳定性对照**：三侧（基线 main、A/A＝main 加一个无意义空格、修后），见 `docs/product-review/stability-lang-wp13/`。

### WP15 线上质量把关，含 d2（P1，G3）

- **范围**：设计 3.7，#32、#51、#95。
- **改法**：
  - 把 `askNudgeFor` 拆成 `server/engine/quality/` 的有序检查管线。这一步行为不变，用单测证明重构前后结论一致；
  - 加 d2：规则没命中时，问决策服务 `leak`，≥ 0.6 就重写；先 shadow 一周，再切 on；
  - IDENT 收窄为已知的工具名、本体标识、`$ref`、路径；
  - 字符范围按 script 补谚文；
  - 广告极限词：中文规则快路，加 `copy_absolute`；
  - 每项检查写 span，管理端按天看命中率（只读面板，放在现有的运行统计页里）。
- **文件**：
  - 新增 `server/engine/quality/{pipeline,checks/*,telemetry}.ts`；
  - 改 server/engine/loop-guard.ts、shared/implementation-leak.ts、管理端统计页（src/features/admin/\* 或现有运行统计）。
- **测试**：
  - 管线重构前后，现有 loop-guard 测试全部通过，结论一致；
  - d2 的多语言样本；
  - 决策服务超时时当作没问题；
  - 重写机会只用一次。
- **模型可见**：是（leak 的重写提醒会更常触发）。
- **稳定性**：能力 1 全集（看误重写），加 jobs-review 的外露用例；ML-leak（es、fr、pt、en：误报擦线的那几种）。
- **依赖**：WP1、WP2、fix/jobs-answer-text（implementation-leak.ts、loop-guard.ts）。
- **冲突**：loop-guard.ts 的拆分必须先合，WP6 / WP7 / WP14 / WP19 都在这之后。
- **交付时的补充与裁定**（lang/wp15-quality，细节见 `docs/ARCHITECTURE.md`「线上质量把关（WP15）」，对照见 `docs/product-review/stability-lang-wp15/report.md`）：
  - **管线**：`server/engine/quality/{types,pipeline,telemetry}.ts` + `checks/{delivery,follow-through,facts,leak,copy,judged}.ts`。确定性检查的顺序与拆分前逐项相同（`RULE_CHECKS`，未按设计 §3.7 的表重排——重排会改行为，留给接手的包按需调整）；补轮机会用过后只剩 `RETRY_CHECKS`（`ungrounded_retry`）。后续包改 loop-guard 的「回答写完以后」部分，一律改这里的注册项。
  - **接口**：`askNudgeFor` 保留（同步，只跑确定性检查）；durable 的 `onYield` 改调 `qualityNudgeFor`（async）。决策服务那一段只在确定性检查全部没命中、补轮机会还在时问；两题同时发出，`on` 的等、`shadow` 的不等。演示模型的运行不问。
  - **d2 裁定：默认留在 shadow**。真实 Jev 评估（`run-quality.ts`，两轮）线上组合在 15 种写法上准确率 90–100%，但 fr 干净回答误报 3 / 2 次（门槛 ≤ 2，p 在 0.60–0.68 之间）；阈值 0.65 时 15 种写法全过，作为候选，等「回答质量」页一周的分布再定。稳定性对照里 shadow 判断 195 条回答、「本来会命中」0 条，超时 14%。
  - **copy_absolute**：手写 11 种语言 88 条两轮全对，但不是 WP2 的正式评估集，留 shadow；只在提交时意图判断为 `copywriting` 时问（意图是 shadow 也用它决定「问不问」，不改行为）。
  - **#32 的副作用**：英文标识只认已知的名字后，工具层核对（show_card / ask_user / 任务标题 / 子任务标题 / 记忆）也一样——另外认卡片自己的列键、表单的字段键（原样写进标题就是外露）。没登记过的 snake_case（`summer_sale`、`list_notes`）不再拦，交给 d2。
  - **删掉的旧规则**：`sample` 检查（按中英日字眼认「回答说了排除几个」，非中英日回答必被重写；排除说明本来就在「我替你做了这些选择」常显）、`NOT_IDENT` / `DOMAIN`；稳定性用例 T-rank-zero 改看取数结果里的排除事实。
  - **「运行统计页」**：仓库里没有现成的运行统计页，面板放在「平台管理 → 回答质量」（`#/quality`，只给平台管理员）。
  - **#95**：谚文按 `\p{Script=Hangul}` 补进「不用空格分词的文字系统」；r95-ko-2「샌드박스」这类译成本地语言的系统用语交给 d2（E-repro 用给定判定验证接线）。

### WP16 场景选择收尾（P1，G3）

- **范围**：#90、#151。
- **改法**：
  - ontology_pick 拿不准、超时、出错时，**不再退回关键词**：在 `ontology_hint` 里列出候选（名称 + 英文说明），让主模型选，或出场景卡反问；
  - 关键词只保留「名称完全命中的唯一场景」这条快路；
  - 候选说明改成英文，名称保留原文：需要时由本体保存时的模型生成，存进条目，按本体版本缓存；
  - ontology_pick 上线后删掉 withZhTerms。
- **文件**：server/ontology/ontology-pick.ts、server/engine/decide/kinds/ontology-pick.ts、server/ontology/summary.ts、shared/ontology/term-dictionary.ts、server/engine/intent-hints.ts（ontology_hint）、server/ontology/kumi-scope.ts。
- **测试**：E-decide-pick 在 11 种语言加混写上都过门槛；拿不准时的提示格式；名称命中的快路。
- **模型可见**：是（ontology_hint）。
- **稳定性**：能力 11（门槛 J 金标 16 条）、Q4-group、Q3-rank；ML-pick（es、ko、th：候选英文说明的收益最大）。
- **依赖**：WP1、WP2、feat/jev-ontology-pick。
- **交付时的补充与裁定**（lang/wp16-scene-pick，细节见 `docs/ARCHITECTURE.md` 的「本体选择」，对照数据见 `docs/product-review/stability-lang-wp16/`）：
  - **候选英文**：
    - 不自存，改读 WP17 按版本存的叫法（`onto_versions.labels`）：名称用 `scenario` 的几种英文叫法，说明用 `describe:scenario`，叫法逐个换成英文。
    - `server/ontology/candidate-en.ts` 改为纯函数，没有进程内缓存。
    - 顺带修了 WP17 的两处：说明一句被 60 字截断（改为 300 字）；模型回的 JSON 末尾多一个右括号时整批读不出（`parseModelJson`）。
  - **题目写法**：
    - 泛指促销时把概率平摊到各促销场景，「都不相关」不收泛指促销（J04-26 在稳定性里 0/3 → 3/3）；持续数据的场景也回答最近一段的问题。
    - 阈值 margin 0.1 → 0.8：领先不到 0.8 就先问或交给主模型，选错比多问一次更糟。
    - E-decide-pick 15 种写法平均 76.1% → 91.0%，最低 70.3% → 86.5%；各语言选错 ≤ 2，端到端 ≥ 87.5%，全部过门槛；合问与分开问持平。
  - **预算 600 → 900ms**：服务里的超时约 12% → 2–3%。同机单测 P90 419ms，多出来的是启动时事件循环忙；启动到提交第一条消息 P90 只多约 30ms。没做「提前发起」：发起已在目录算好之后立即进行，连接池和预热都已有。
  - **快路**：没收窄到「名称完全命中的唯一场景」，保留 WP9 的「名称、标识或别的场景里没有的触发词说中」（命中即确定）。英日 → 中文词表 `withZhTerms` 已删，别的语言由意图判断按整句话选（E-repro #90 #151 改为 must_pass）。
  - **intent-hints.ts 没改**：`candidateEn(ws, e)` 的签名保留。
  - **稳定性**：第 2 + 3 轮合计 974 / 969 / 970（基线 / A/A / 修后，各 1026 次）；能力 11 两轮都高于基线。首字 P50 更快；P90 第 3 轮比 A/A 慢 0.7s，但启动段只多约 30ms，按 0.4 的测法判为缓存热度波动。

### WP11 上传列画像声明（P1，G3）

- **范围**：#34、#66、#67、#84、#85、#86、#118、#119、#120、#121、#126、#152、#153、#156（外加 #22 的 `totalRows` 声明，作为 locale-numbers 数值兜底之外的补充）。
- **改法**：
  - propose_type_from_data（overrides）声明列的 `role`（identifier / title / event_time / measure）、`timeProperty`、`periodGrain`、`currency`、`blankTokens`、`boolMap`、属性名、选项映射；
  - 服务端用值的特征核对：唯一、全整数、等长、日期可解析、映射值都在选项里；
  - parseDateLike 改为按整列推断，补年월일、点分、佛历、Intl 月份名；有歧义时按工作空间区域；
  - DATE_NAME 改为看 numFmt；
  - 货币符号表补全；
  - column-map 的子串匹配加词边界，并以模型映射为主；
  - periodRenameText 改为按 periodGrain 判断。
- **文件**：shared/ontology/build/{profile,grow-type,values,column-map,choice-check}.ts、server/ontology/build/read-table.ts（numFmt）、server/ontology/change-tools.ts。
- **测试**：#34 的 주문번호 / Bestellnummer 能当主键；#84 的 15/03/2567 和「2024년 3월 15일」；#86 的 Fecha de inicio；#120 / #121 的多语言空值和是 / 否；#156 的 Tienda 不再配到 end_date。
- **模型可见**：是（propose_type_from_data）。
- **稳定性**：能力 3（上传建模）；ML-upload（ko、de、pt、th、vi）。
- **依赖**：WP3（profile.ts）、fix/locale-numbers。
- **交付时的补充与裁定**（lang/wp11-column-profile，细节见 `docs/ARCHITECTURE.md`「上传列画像声明（WP11）」，对照见 `docs/product-review/stability-lang-wp11/`）：
  - **角色加 `dimension`**：`COLUMN_ROLES` = identifier / title / event_time / measure / dimension（数字写的类别不加总）；另加 `PERIOD_GRAINS`、`TYPE_KINDS`。本节的 `timeProperty` 由列的 `role: "event_time"` 表达，表级 `kind` 声明 entity / event。
  - **删掉的名字正则**：`DATE_NAME`、`ID_NAME`、`ID_LIKE`、`EVENT_DATE` / `NOT_EVENT_DATE`、`PERIOD`、`PERIOD_WORD` / `PERIOD_ANY`。**保留作快路**：`TITLE_LIKE`（#153）、`MONEY_NAME`（#118「规则作兜底」，声明优先）、空值与是 / 否词表、平台别名表（声明的 blankTokens / boolMap / optionMap 优先）。**结构规则（不是自然语言）**：机器写法的编号字段名（`campaign_id`、`orderId`）、平台样本的 `_at` 时间字段。
  - **不声明时**：编号按值的特征认；两列日期逐行「前 ≤ 后」是起止时间；没有单独一列能区分每一条（或声明 kind:event）时取剩下的第一个日期列当发生时间——单独一列能区分的表（例如按标题区分的内容表）不再按「发布日期」这类列名当事件，要模型声明；没声明 periodGrain 的列不提示周期。三行的 1/2/3 这类短编号看不出来，要声明。
  - **xlsx 日期按 numFmt**：设了日期格式的格子读表时就转成日期文字；没设格式的裸序号只在声明成 event_time 或导入到日期属性时按序号读（导入到日期属性时不算类型冲突）。
  - **改名丢周期**：只核对声明了 periodGrain 的属性；新标题只是从原标题里删了字、说明里也没有原来的叫法才退回（「发布当周新增关注」这类换说法不拦；原来接受的「说明里写了周」现在要写出原列名）。
  - **范围比本节多两处**：导入工具 `preview_import` / `import_objects` 加 `columnRules`（#120 #121 #126 的导入一侧），发布后待导入的参数带上声明；声明的合计行 `totalRows`（#22）。
  - **稳定性**：新增 ML-upbuild（韩 / 德 / 葡 / 泰 / 越订单表上传建模）0/30 → 23/30；同一用例集合计 552 / 555 → 577；ML-* 全部轮次 92.5% 对对照 93.6%（约 1 个标准差，失败类型与对照相同）；首字对同样改了导入工具说明的 A/A 对照 P50 −149 ms。

### WP7 回答核对迁移到引用（P1，G4）

- **范围**：#1、#4、#5、#8、#9、#13、#30、#36、#37、#42、#57、#82。
- **改法**：
  - CALC_OPS 加 `count_where`、`rank`；
  - 卡片 `highlights` 的核对逻辑：`{rows, relation, against}` 对照数据；
  - 正文数字一律走 WP6 的内联引用；
  - 原来的 count / total / measure / multiBasis / kpiText / textCard / labelPairing / currency / maskThresholds 正则核对器，改为只在骨架不覆盖的自由文本上运行，并且只有中英日规则命中时才算数（命中即确定）；
  - 和 locale-numbers 重复的数字解析代码删掉，统一用它的解析器。
- **文件**：shared/cards/{types,values,resolve,card-text,compare-facts,label-pairing}.ts、shared/table-claims.ts、shared/ontology/{count-claims,metric-consistency}.ts、server/ontology/grounding.ts、server/engine/quality/checks/\*。
- **测试**：#5 的「7 de las 10」、#4 的「매출 합계」、#9 的韩文口径写反、#13 的「12,5 %」、#57 的 COP「$」——在引用路径下全部正确，自由文本路径下不误伤。
- **模型可见**：是（calc 说明、重写提醒）。
- **稳定性**：T-claims-roas、T-claims-spend、T-sum、T-weektotal、T-rank-zero、T-daypair、T-colors-kpi、Q3-rank；ML-claims（es、ko、de）。
- **依赖**：WP6、WP15。

### WP14 运行保护改看结构信号（P2，G4）

- **范围**：#38、#39、#40、#43、#48、#49、#50、#52、#56、#93、#94、#131、#132。
- **改法**：设计 3.3 的结构判定。
  - saysWillAsk、saysWillUseTool 改为看骨架完整性；
  - offeredInsteadOfFetching、metricMentioned 改为 `intent=ask_data`，且本轮只调过 LOOK_ONLY 工具，结论句里没有引用；
  - 确认状态由服务端渲染；
  - stripCardClaims、repeatsAnswer 改用 Segmenter；
  - confirmsWrite 删掉文字判断；
  - looksLikeChangeList 只留按钮规则；
  - 其余（metaNarration、isProcessNarration、CONFIRM_ASK）保留作快路。
- **文件**：server/engine/loop-guard.ts、server/engine/quality/checks/\*、shared/claim-text.ts、shared/run-guard.ts、server/engine/cards/show-card.ts、server/ontology/basis.ts（metricMentioned）。
- **测试**：#48、#49 的西语、韩语例句能被结构信号兜住；#52 的西语「¿Quieres que lo calcule?」能被兜住；英文三句的回答不再整段被删。
- **模型可见**：是（提醒触发条件）。
- **稳定性**：能力 1、能力 5、Q5-ambiguous、T-hist；ML-guard（es、ko）。
- **依赖**：WP6、WP13、WP15。

### WP17 本体结构标记与多语言叫法（P2，G4）

- **范围**：#41、#58、#60、#61、#99、#101、#114、#124、#138、#147、#150。
- **本体新增字段**：
  - 约束 `excludeFromStats`；
  - 背景类型 `role`（featured / brand_voice …）；
  - 场景 `kind:"promo"`；
  - guidance `from/to`；
  - 指标 `restatementDays`；
  - 维度选项 / 指标 / 场景的多语言 `labels{lang}`：保存本体时由模型生成，至少 en，外加工作空间成员用到的语言。
- **取数时**声明 `occasion` / 场景，按结构挂提醒。
- **迁移**：模板与种子补齐这些字段，内置模板直接改。系统还没上线，不做向前兼容。
- **文件**：shared/ontology/{types,lint,constraint-claims,term-dictionary}.ts、server/ontology/{notes,summary,basis}.ts、server/ontology/context/retrieve.ts、server/ontology/signals/background.ts、server/ontology/templates/\*、server/engine/fast-answer.ts（fastCatalog）。
- **测试**：#41 的韩文排除不能保存；#58 的광군제能挂上提醒；#101 的「11.11.2026」改用结构字段；#150 的韩语、西语术语对照。
- **模型可见**：是（本体摘要、保存工具）。
- **稳定性**：能力 3、能力 2、Q4-group、T-stock；ML-onto（ko、es）。
- **依赖**：WP8、WP10。

### WP18 检索只作排序（P2，G4）

- **范围**：#62、#74、#91、#100、#143、#144。
- **改法**：
  - findContext 的 about 只作加分，不作过滤；
  - 聊天记录检索改为 Segmenter 分词、按整词匹配；自动注入的门槛提高，另加按需检索工具 `search_history`，由模型决定什么时候查；
  - 有背景条目时总是附上条数；
  - 背景检索、目录检索的工具说明改为「用英文或 id 查」；
  - findEntry 只认 id / slug。
- **文件**：server/ontology/context/{retrieve,attach}.ts、shared/personal-memory.ts（queryTokens / scoreText / topicShifted）、server/memory/inject.ts、server/ontology/signals/{background,tools}.ts、server/ontology/kumi-scope.ts、server/engine/tools.ts（search_history）。
- **测试**：#74 的西语停用词不再注入无关对话；#62 的韩文原话仍能拿到中文条目（通过模型传的 id）；#91 的「왜」也附上背景。
- **模型可见**：是。
- **稳定性**：能力 1、T-hist、记忆用例；ML-retr（es、ko）。
- **依赖**：WP0、WP4（personal-memory.ts 的顺序）。

### WP19 回复语言下游中性化（P2，G4）

- **范围**：#70、#72、#73、#76、#97、#107、#117。只做 fix/reply-language 没覆盖的部分，开工前先 diff 它的合入结果。
- **改法**：
  - ASK_TITLE、basisLang、loop-guard 提醒、会话标题提示词、draftLanguage、benchmark localeOfDef 都改为：有 zh / en / ja 对应文案就用，否则用 `unknown` 版（「用用户的语言」）；
  - 会话标题改为结构化输出，不再需要去前缀；
  - driftsFrom 保留。
- **文件**：server/engine/intent-hints.ts、server/ontology/basis.ts（basisLang）、server/engine/loop-guard.ts、server/engine/session-title.ts、shared/session-title.ts、shared/agent-draft.ts、server/ontology/benchmark.ts。
- **测试**：韩、泰、西语用户的提问卡、提醒、标题、起草的 Agent 都用用户的语言。
- **模型可见**：是。
- **稳定性**：能力 1、起草 Agent 用例；ML-\* 全集（用离线评委判回答语言）。
- **依赖**：fix/reply-language、WP14（loop-guard.ts 的顺序）。

### WP20 文字系统与显示杂项（P2，G4，随时可做）

- **范围**：#98、#106、#110、#125、#127、#133、#135、#149、#155。
- **改法**：
  - 按 Unicode script 判断，不按语言判断：cjkEmphasis 加泰文等、linkVerb、estimateTokens、tool-error hasCjk；
  - 按字素计数：autoTaskTitle、requestPhrase、textWidth（或用 measureText）；
  - hasOptionalMark 只看 `required`；
  - 错误归类优先读状态码。
- **文件**：src/features/conversation/cjkEmphasis.ts、shared/auto-task-title.ts、shared/schema-form.ts、shared/ontology/readable.ts、server/ontology/summary.ts（estimateTokens）、shared/tool-error.ts、server/ontology/mcp-source.ts、src/…/graphLayout.ts。
- **测试**：审计例句。
- **模型可见**：少量：estimateTokens 影响摘要的降级判断，tool-error 的文字会变。
- **稳定性**：能力 1，加大本体摘要用例；ML-ko（谚文本体）。
- **依赖**：WP0。
- **交付时的补充与裁定**（lang/wp20-text-misc，细节见 `docs/ARCHITECTURE.md`「文字系统与显示杂项」）：
  - 新增 `shared/text/script.ts`（按 `\p{Script=…}` 分类）与 `segment.ts` 的 `graphemes()`；后续包判断「是不是某类文字」从这里取，不再各写字符范围。
  - #110 按设计只看 `required`：删了 `hasOptionalMark`。模型若违反 ask_user 工具说明、仍在 title 里写「(opcional)」，会和界面的「（可选）」重复——不重复靠工具说明（M），不再靠词表。
  - #125 中文 / 日文界面也按文字系统换（谚文、泰文关系名不拼进中文模板）；拉丁字母写的非英文关系名（「thuộc về」「incluye」）在英文界面照旧拼进句子，分不清语言，不处理。
  - #135 拉丁字母写的原文（「Permiso denegado」）仍不直接给人看——分不清英文堆栈与西语人话；带结构化错误码时按错误码说（「没有权限（403）」）。非拉丁文字写的说明优先于错误码（更具体）。`INTERNAL` / `DEADLINE_EXCEEDED` 不映射成 5xx（Ptengine 用 INTERNAL 报「换个问法」，按 5xx 会白重试）。
  - `firstSentence`（tool-error）没改用 `Intl.Segmenter`：对照 3008 真实报错时它在「<!DOCTYPE」里断开、又把「。「…」」连成一句；改为按 `Sentence_Terminal` / `Ps` / `Pe` 扫描。
  - 顺带：`src/features/cards/bodies/Table.tsx` 列宽和关系图同一套（按字素、`WIDE`）。
  - 稳定性：模型可见的三处（摘要估算、工具失败人话、MCP 状态码）用 3008 只读副本逐条对照全部一致，没跑真实模型 A/B（输入逐字节相同），见 `docs/product-review/stability-lang-wp20/`。

### WP21 自动升档 A/B（P2，条件）

- **范围**：评估 b。
- **实验设计**：
  - 用 46 + 16 条 deep 问题，分别跑 effort none 和 medium，各跑 ≥ 2 轮；
  - 看 claims 正确率、grounding、耗时；
  - 达到「升档后成功率更高、耗时可接受」才接 `route`：deep ≥ 0.6 就升档，预算 500ms，超时按 normal。
- 「表格 + 一句点评」类可以用规则补召回（只会多想，不会错）。
- **文件**：server/engine/run-config.ts、server/engine/decide/kinds/route.ts。
- **模型可见**：是（effort）。
- **稳定性**：能力 1 全集、T-daypair、T-claims-\*；ML-route（11 种语言）。
- **依赖**：WP1、WP2。
- **结论不达标时**：不接，记进 docs/product-review。

## 4. 风险提示（给协调方）

1. **WP6 是影响最大的一包**，并且改动系统提示词。稳定性对照每侧至少 3 轮。若引用遵守率不达标，按设计 3.6 切到备选方案，WP7 和 WP14 的做法跟着调整。
2. **决策服务的四道新题（intent、leak、pii、copy）都先上 shadow**。shadow 期间行为不变，但计量照记（成本可以忽略，单次 < 0.02 积分）。
3. **WP2 的 ML-\* 基线**必须在 G2 开工前在 main 上跑出来，否则后面各包没有对照。
4. **fix/reply-language、fix/locale-numbers 在本文写作时还没有提交**。它们的最终范围可能覆盖或改变 WP19、WP3、WP11、WP7 的部分内容。这些包开工前先 diff 合入结果，从本包范围里划掉已经做掉的。
