# Ptengine 的「Experience（体験）」与「实验（A/B テスト）」：分清两种能力，修订 Kumi 第 3 期（2026-11-22）

> 起因：之前的调研 `2026-11-21-ptengine-experience.md`（下称「旧实验调研」）把 Experience 写成「站内体验与实验」一个产品，`2026-11-22-ptengine-native-design.md`（下称「原生设计」）第 3 期据此写成「A/B 实验接 5.0」。用户指出这两者是不同的产品能力。本文重新读实现，逐条分清，并修订第 3 期。
>
> **依据**：全部来自只读源码，不靠猜。本地没有源码的服务在 §6 列出。
>
> **出处简写**（行号以本地 checkout 为准）：
>
> | 简写 | 路径 | 版本 |
> |---|---|---|
> | `BASE/` | `~/Documents/Ptmind/Ptengine/ptengine-frontend/apps/base/src/`（线上 4.0，Vue） | develop-latest |
> | `BASE-I18N` | `BASE/pages/experience/static/i18n/i18n-ja.json`（同目录有 `-zh` / `-en`） | 同上 |
> | `EXP@dev/` | `~/Documents/Ptmind/Ptengine/experience/` 的 **`origin/develop`**（5.0 子应用，比本地 develop 新 9 天） | `35292a5`，11-19 |
> | `EXP-JA` / `EXP-ZH` / `EXP-EN` | `EXP@dev/src/i18n/experience-{ja,zh,en}.ts` | 同上 |
> | `X/` | `~/Documents/Ptmind/Ptengine/frontend-base/apps/x/src/`（新版 Ptengine AI 主站） | `b540046b`，11-22 |
> | `XSPEC/` | `frontend-base/apps/x/docs/superpowers/specs/` | 同上 |
> | `BE/` | `~/Documents/Ptmind/Ptengine/backend/src/` | `1c3238a54`，11-21 |
> | `IAM/` | `~/Documents/Ptmind/Ptengine/iam-service/src/` | `9a1db283`，11-20 |
> | `SDK/` | `~/Documents/Ptmind/Ptengine/ptengine-sdk/src/` | `da252754`，09-24 |
> | `MV2/` | `~/Documents/Ptmind/Ptengine/mastra-v2-agent/` | — |

---

## 0. 结论

- **Experience（体験 / 体验 / Experience；4.0 代码里也叫 campaign、施策）**：把内容**送到**访客面前的能力——不改客户站源码，由追踪代码在页面上弹窗（Web接客）、改页面（ページ編集）、组合（アドバンス）、跳转，按**对象页面 × 受众 × 触发 × 频次 × 排期**投放给指定人群，还能带表单、把表单数据自动推送到外部系统。它本身是持续运行的「施策」，不需要对照组，也没有「结束」。4.0 的原话：「どのような体験を届けますか？」（`BASE-I18N:12`）、「Webサイトに訪問している一人ひとりの状況に合わせて最適なコンテンツを提供し…」（`BASE-I18N:1054`）。
- **实验（A/B テスト / A/B 测试 / A/B Testing）**：**验证**哪个版本更好的能力——多个版本（含对照组）按流量分配，绑定目标，用贝叶斯胜率判胜，最后推全或停测。它在 Ptengine 里**是挂在一条 Experience 上的一层**（`enable_ab_test` 开关），可以新建时就开，也可以「给已有体验加测试版本」；停测时选一个版本保留，**体验本身继续投放**。套餐里单独计费（`useCampaignAbTest`）。重定向测试（リダイレクトテスト / URL 振り分け）只有测试形态。
- **两者共用一条记录**（`ptx_engage` / EngageV4 / V2 的 `pacl_experience`）和同一份 SDK，所以代码里经常混叫；但**产品上是两种能力**：界面入口、套餐权限、报告页签、生命周期、数据查询场景都分开（§1）。
- **5.0（Harness）把两者压成了一种**：AI 建的每条都强制带对照组、恒为 A/B（`hasControl: true`、`isABTest` 恒 true），列表一律标「ABテスト」。11-17 Ptengine 自己已经把对象名改回「体験」，「実験」只留给描述 A/B 过程的地方（`EXP@dev` 提交 `d176a25`）。旧实验调研正好是在这个「压成一种」的 5.0 视角下写的，所以把两者混了。
- **对 Kumi**：
  - 第 3 期「落地页 A/B（推全写回源码）」对接的是 **「实验」那一层**——INLINE 型体验 + 对照组 + 流量 + 目标 + 胜率 + `experience_abtest_report`；**不用** Experience 的受众、触发、频次、弹窗创意、表单、自动推送。接口仍走 5.0，但要先解决两件旧调研没写的事：**5.0 在生产只对一个档案开放发布**（前端门控 `566d12f9`）、**5.0 建的记录在线上 4.0 界面里看不到**（§5.1）。Kumi 界面一律叫「A/B 测试」，不叫 Experience。
  - Experience 本身对 Kumi 有独立价值：在 Kumi 页和客户站上**按 Ptengine 人群投放弹窗 / 横幅 / 个性化内容**，人群来自本体、文案来自企划画像和本体的定性背景；Ptengine 新弹窗编辑器的内核就是 Kumi 也在用的 `@ptengine/lp-editor`，Kumi 可以原生做创意。**建议单独成期**（暂编第 5 期，排在第 3 期之后），但要等 Ptengine 放开 5.0 弹窗发布与非 A/B 投放（§5.3）。

---

## 1. 证据：Ptengine 自己怎么把两者分开

| 维度 | Experience（体験） | 实验（A/B テスト） | 出处 |
|---|---|---|---|
| **新建入口（4.0）** | 「どのような体験を届けますか？」五选一里的 ページ編集 / Web接客 / アドバンス | 同一弹窗里单独的「A/Bテスト（複数パターンでテスト）」和「リダイレクトテスト」；A/B 再分「ページ内要素のテスト / Web接客のテスト / 高度なテスト」，并可「作成済みの体験から作成（既存の体験にテストパターンを追加します）」 | `BASE-I18N:12,17,32-33,39-40,47,54,57,63`；`BASE-I18N` 第 34-35、41-42、48-49 行的 `ab_inline` / `ab_popup` / `ab_advance` |
| **开 / 关** | 体验发布后一直投放，状态只有 下書き / 配信中 / 予約中 / 停止中 | 可以在运行中的体验上「A/Bテストを始める」，也可以「A/Bテストを停止する」：选一个保留，其余删掉，体验继续投放（代码写的是 `enableABTest:false` + 只留一个版本、`rate=1`） | `BASE-I18N:512-515,743-744`；`BASE/pages/experience/components/dialog/ExperienceCancelABTestDialog.vue:98-107` |
| **套餐** | `campaigns`（体验数量）、`monthlyCampaignViewUsers`、`usePopupForm`、`useCampaignUserGroupAndSession`、`useCampaignJSTrigger` | **`useCampaignAbTest` 单列**；试用说明把「無制限のキャンペーン…」和「A/Bテスト」列成两条；体验页提示「アップグレードしてA/Bテストを始める」 | `BASE/models/package/package.ts:90-100`；`BASE/assets/i18n/locales/i18n-ja.json:214-217`；`BASE-I18N:515` |
| **注册问卷里的功能** | `popup`、`personalization` | `AB_testing` | `BASE/models/profile/profile.ts:209` |
| **报告页签（4.0）** | 概要 / レポート / フォーム送信 | 「A/Bテスト分析」（重定向测试叫「リダイレクトテスト分析」），只有开了 A/B 才有意义：「この体験では現在A/Bテストをしていません」 | `BASE/pages/experience/views/report/ExperienceReport.vue:339-364`；`BASE-I18N:423-427,492,512` |
| **发布校验** | 有没有对象页面、创意 | 「2パターン以上にするか、A/Bテストを解除してください」「A/Bテストの優劣を判定するためにゴールを設定してください」——**只在开了 A/B 时**检查 | `ExperienceReport.vue:525-539`；`BASE-I18N:704-705` |
| **数据查询场景** | `experience_report`（施策レポート）：整条体验合计，曝光 / 点击 / 关闭 / 表单提交 / 会话 / 目标，「不分版本、无 uplift / 胜率」 | `experience_abtest_report`（A/B テストレポート）：版本 × 目标、uplift、胜率 | `BE/components/ai-platform/data-query/scenario-registry/scenarios/experience-report.scenario.ts:7-50`；`…/experience-abtest-report.scenario.ts:16-40`；`X/i18n/locales/ja-JP.ts:1572-1573`；MCP 说明 `BE/components/open-api-mcp/server-instructions.ts:78-82` |
| **数据字段** | `engage_type`、`conditions`、`target_user_conditions`、`trigger`、`schedule`、`has_form`、自动推送（`pacl_experience_automation`） | `enable_ab_test`、`first_run_ab_test_time`、`traffic_mode`（AVERAGE / CUSTOM / BANDIT）、`bandit_goal`、`calculate_confidence` / `calculate_days`、版本的 `control_group` / `rate` | `BE/components/engagev4/engagev4.entity.ts:200-214,237,244,252,267,300,308,316` |
| **新主站的模块说明** | 模块名「体験」：「A/B テスト・サイト内リーチ・メール施策で UX を継続改善」——**A/B 只是体験模块里三种能力之一** | 同左 | `X/i18n/locales/shell-ja.ts:49-52`；`shell-zh.ts:52-55`「A/B 实验、站内触达与邮件营销」；`shell-en.ts:50-53` |

**一句话**：Experience 是「投放什么、给谁、什么时候」；实验是「几个版本比一比、谁赢」。后者寄生在前者的记录上，但能单独开关、单独计费、单独出报告。

---

## 2. Experience（体験）是什么

### 2.1 定位与叫法

| 概念 | 日 | 中 | 英 / 代码 | 出处 |
|---|---|---|---|---|
| 模块 / 对象 | 体験 | 体验 | Experience；4.0 代码 campaign / engage | `X/i18n/locales/shell-ja.ts:50`；`EXP-JA:61-62,97`「体験」「新規体験」「{{count}} 件の体験」；`EXP-ZH:61-62,97`；`EXP-EN:61-62,97` |
| 产品定义 | 一人ひとりの状況に合わせて最適なコンテンツを提供し、効果検証する | 按每位访客的情况提供最合适的内容 | personalization | `BASE-I18N:1054` |
| 弹窗 / 吸顶吸底条 | **Web接客**（日本对站内接待营销的通称） | 弹窗 | Engagement；POPUP / STICKY_BAR | `BASE-I18N:39-40`；zh/en 同 key |
| 页面编辑 | ページ編集（ノーコードでページを編集） | 页面编辑 | Page editing；INLINE | `BASE-I18N:32-33` |
| 组合 | アドバンス（ページ編集、Web接客を組み合わせ） | 高级 | Advanced；ADVANCED | `BASE-I18N:47` |
| 自动化 | 自動化（表单字段同步到外部） | 自动化 | automations | `BASE-I18N:595,852-866`；`IAM/v2/handlers/experience/experience-automations.ts:14-25` |
| 报告 | 施策レポート / レポート | 施策报告 | experience_report | `X/i18n/locales/ja-JP.ts:1573` |

5.0 子应用 11-17 的改名提交写得很清楚：「指对象本身的『实验 / Experience』统一为『体验 / 体験 / experience』……描述 A/B 测试过程的（开始实验、实验已开始、实验结论、建议继续实验、仍在评估中、生命周期）保留」（`EXP@dev` 提交 `d176a25`，已进 develop / staging / master）。另一个未合入的提交 `ab8bc1a`（分支 `fix/dp/experience-naming-copy`）把 5.0 的类型名对齐 4.0：inline = ページ編集、popup = **Web接客 / Engagement**、redirect = リダイレクトテスト、「A/B：A/B 测试 / A/Bテスト」作为另一个维度。

### 2.2 类型（`engage_type`）

`POPUP | STICKY_BAR | INLINE | ADVANCED | DEFAULT | REDIRECT`（`BE/common/common.enum.ts:275-282`；V2 同枚举，`IAM/v2/handlers/experience/experience.schema.ts:134-139`）。其中：
- **属于 Experience 的投放形态**：POPUP（弹窗）、STICKY_BAR（吸顶 / 吸底条）、INLINE（页面编辑）、ADVANCED（弹窗 + 页面编辑 + 自定义代码组合）、DEFAULT（只放代码，V2 描述为 "custom code … or nothing"）。
- **REDIRECT 是测试形态**：本身只有「换 URL」，没有要投放的内容，只在测试里有意义（4.0 文案「URL変更により転送テスト」`BASE-I18N:57`；5.0 列表把它的分割方式标为「URL振り分け」`EXP-JA:127`）。
- **投放平台**（新增，11-16，未合入 develop）：弹窗类体验可选「Web サイト / アプリ」，App 页面写成 `app://<バンドル ID>/<画面名>`（`EXP` 分支 `feat/ao/experience-platform` 提交 `dbaea06`）。这是 Experience 往 App 内触达扩展，与 A/B 无关。

### 2.3 用户旅程（Experience 本身，不含 A/B）

1. 选类型（Web接客 / ページ編集 / アドバンス）→ 填体验名 →（ページ編集要基础 URL）→ 进编辑器做创意（4.0 弹窗用模板或空白，`BASE-I18N` 的 `popup_template_title` / `popup_blank_text`）。
2. 配投放：对象页面（URL 规则）、受众（分群或会话条件，`BASE-I18N:1060-1061`）、表示タイミング / 表示停止 / 表示頻度（`BASE-I18N` 的 `frequency_*`）、期间 / 星期 / 时段 / 时区（`BASE-I18N:1059,1062`）、效果指标（目标，`BASE-I18N:1056`——**没开 A/B 也可以绑目标**，看体验整体达成率）。
3. 发布（配信）→ 一直投放，直到停止。弹窗可带表单，表单回答可经「自動化」推送到外部连接。
4. 看「レポート」：曝光、点击、关闭、表单提交、会话指标、目标达成（`experience-report.scenario.ts:8-37`）；看「フォーム送信」明细。
5. 想验证时，**在这条体验上开 A/B**（转到 §3）。

**个性化**（按人群给不同内容）在 4.0 的做法是**一条体验一个人群**（`target_user_conditions`）。5.0 / V2 给版本加了 `personalization_user`（「该版本只给满足条件的人看」），但「序列化器暂不下发（现有 SDK 不认识版本级人群）」（`BE/components/engagev4/engagev4.entity.ts:386-398`；`IAM/v2/handlers/experience/experience.schema.ts:108-112`）——**版本级个性化目前只存不投**。

### 2.4 Experience 独有的数据与执行

- 投放规则：`conditions`（URL）、`target_user_conditions`（`USER_GROUP` 引用分群 / `CONDITION` 内联）、`trigger`、`schedule`、`has_form`、自动推送（`engagev4.entity.ts:244,252`；`experience-automations.ts:14-25`）。
- 页面端：触发器（停留 / 滚动 / 无操作 / 离开意图）、频次、Shadow DOM 弹窗渲染、表单、离开挽留，以及**页面 JS 主动触发弹窗**：`ptengine.showPopup(popupId)` / `clearPopup` / `clearExperience`（`SDK/modules/ptengine.ts:272-304`）。
- 人群、时段、设备的判定在 collector（服务端），端上只判 URL（旧实验调研 §2.4，本地没有 collector 源码）。
- 发布、Redis、PT-FENCE 合成 SDK、生效延迟：旧实验调研 §2.3 的事实不变，它们**同时服务 Experience 和 A/B**。

### 2.5 AI 能力（Experience 侧）

- 5.0 弹窗编辑器 = `@ptengine/lp-editor` + `lp-editor-core`（v4 编辑器内核，`EXP@dev/docs/popup-editor.md:7-13`）；AI 编辑弹窗的技能 `lpx-popup` 明说「everything else — the utility-class styling contract … the `apply-ops` protocol, the ids — is the v4 contract you already have」（`MV2/workspace/skills/lpx-popup/SKILL.md:1-24`）。**这和 Kumi 的 v4 编辑器是同一套契约**。
- `generate_audience / generate_page / generate_trigger` 生成投放配置（旧实验调研 §2.8）。
- 报告助手 `ptx-assistant` 的定位是「ONE specific experience (A/B test / personalization)」，A/B 结论里的 P0 下一步之一就是「personalize the diverging segment」——**A/B 发现人群差异 → 转成个性化体验**（`mastra-ai-lp-service/src/mastra/agents/ptx-assistant/system-prompt.ts:28,209-212`）。

### 2.6 各代

| 代 | Experience 是什么样 | 出处 |
|---|---|---|
| 3.0 / 4.0（线上主力，所有客户在用） | 完整：五种类型、受众、触发、频次、自动化、表单、模板；A/B 是可选层 | `BASE/pages/experience/` |
| 5.0 Harness（@ptmind.com 灰度） | **只做「实验」形态**：AI / 空白新建都强制对照组；`assemble_experience` 只收 popup 或 inline；受众、触发都有，但没有「不带对照组的纯投放」 | `BE/components/engagev5/contracts.ts:310`（`hasControl: true` 字面量）；`BE/components/engagev5/assemble-tool.service.ts:703`（`isABTest: versions.length > 1 // … 恒 true`） |
| V2 资产化（`pacl_experience`） | 回到「体验是对象、A/B 是开关」：`enableAbTest: 'Run the variants as an A/B test.'`、版本级 `personalizationUser`、`automations` 子资源、体验模板 | `IAM/v2/handlers/experience/experience.schema.ts:131-191,95-113` |
| 新主站「体験」模块 | 伞名：A/B テスト + サイト内リーチ + メール施策（`email-campaign` 路由归它管） | `X/config/app-registry.tsx:114-125`；`X/i18n/locales/shell-ja.ts:49-52` |

---

## 3. 实验（A/B テスト）是什么

### 3.1 定位与叫法

| 概念 | 日 | 中 | 英 / 代码 | 出处 |
|---|---|---|---|---|
| 能力 | A/Bテスト（複数パターンでテスト）；「そのアイディアの効果を実証！」 | A/B 测试 / AB 测试 | A/B Testing；`enable_ab_test` | `BASE-I18N:26,54`；zh/en 同 key |
| 过程 | 実験（5.0 只在描述 A/B 过程时保留） | 实验 | experiment | 提交 `d176a25` 说明 |
| 分割方式 | バージョン分割方式：ABテスト / Bandit；4.0 配信割合：均等に配信 / カスタム / **おまかせ**（最もゴールに到達する可能性が高いパターンを配信） | 均分 / 自定义 / 智能 | AVERAGE / CUSTOM / BANDIT | `EXP-JA:356-358`；`BASE-I18N:729-734`；`BE/graphql.schema.ts:441-447` |
| 重定向测试 | リダイレクトテスト / URL振り分け | 重定向测试 / URL 分流 | REDIRECT | `BASE-I18N:57`；`EXP-JA:127` |
| 报告 | A/Bテスト分析 / A/B テストレポート；成績 / 勝率 | A/B 测试分析 | experience_abtest_report；uplift / probabilityToBeBest | `BASE-I18N:425`；`X/i18n/locales/ja-JP.ts:1572` |
| 停测 | A/Bテストを停止（保留一个版本） | 停止 A/B 测试 | `enableABTest:false` | `BASE-I18N:743-744` |

### 3.2 类型

- **页面内要素测试**（ページ内要素のテスト = INLINE + A/B）、**Web接客测试**（POPUP / STICKY_BAR + A/B）、**高级测试**（ADVANCED + A/B）、**重定向测试**（REDIRECT，天生是测试）。
- **分流模式**：均分、自定义、Bandit（Thompson Sampling，旧实验调研 §2.3；4.0 界面叫「おまかせ」，5.0 未接通 `EXP-JA:358`）。
- **没有**：多变量测试（MVT）、跨页漏斗实验——Harness 设计列为不做（`XSPEC/2026-06-29-experience-harness-architecture-design.md:29`）。
- **LPO 整页 A/B（只有设计，未实现）**：Harness 设计把「落地页整页 A/B」定成新的实验类型 `engageType=LPO`，在 **Nginx 边缘**按 cookie + 一致性哈希分桶、302 到版本 URL，「渲染前决定、无闪烁」，并且明确「LPO 与 Experience 的生效层根本不同」（同文件 :5,16-18,126,135,145-146）。`BE` 里**没有** `LPO` 枚举（`BE/common/common.enum.ts:275-282`），5.0 最后改用 `engage_version='5.0'` 做隔离（`BE/components/engagev4/list/engagev4-list.service.ts:96-118`）。

### 3.3 用户旅程

1. **起测**：新建时直接选 A/B，或在已有体验上「A/Bテストを始める」（`BASE-I18N:63,514`）。
2. **做版本**：2 个以上版本（含对照组 `control_group`，对照组 id 固定 `{engageId}_control_group`）；5.0 最多 4 个非对照版本（旧实验调研 §2.2）。
3. **定流量和目标**：流量合计 100%；**必须有目标**才能发布（`BASE-I18N:705`；5.0 `EXP-JA:315`）；判胜门槛 `calculate_confidence`（默认 95%）/ `calculate_days`（默认 7 天）。
4. **运行**：首次以 A/B 运行时记 `first_run_ab_test_time`（`BE/components/engagev4/engagev4.service.ts:1319`）。
5. **看「A/Bテスト分析」**：版本 × 目标的达成、uplift、胜率；样本门槛与判胜规则见旧实验调研 §2.6（那一节内容全部属于「实验」）。
6. **收尾**，有三种，语义不同：
   - **推全**：`stopOtherVersionTraffic`——赢家流量 100%，其他版本 0%，A/B 开关不动，重新合成 SDK（`BE/components/engagev4/engagev4.service.ts:2847-2885`）；
   - **停测**：「A/Bテストを停止」——只留一个版本、关 A/B，**体验继续投放这一个版本**（`ExperienceCancelABTestDialog.vue:98-107`）；
   - **停体验**：`pauseEngageV4`——整条体验停止投放（旧实验调研 §2.3）。
   这解释了为什么状态里没有「结束」：**被投放的是体验，A/B 只是它的一段生命周期**。

### 3.4 实验独有的数据与统计

- 字段：`enable_ab_test`、`first_run_ab_test_time`、`traffic_mode`、`bandit_goal`、`calculate_confidence`、`calculate_days`，版本的 `rate` / `control_group`（§1 表）。
- 分流：SDK 端 `Math.random` + localStorage 记版本（内嵌通道），或 collector 按 `renderedVersions` 选版本（运行时通道）；Bandit 状态在 Redis `bandit_state_{engageId}`（旧实验调研 §2.3-2.4）。
- 统计：贝叶斯，没有 p 值。`PTX_NEW_AB_TEST_URL/api/abtest/result`，入参是 `variantSamples: [{total, conversions}][]`（外层多组独立实验、内层一组的多个版本），返回 `probabilityToBeBest`（`BE/common/ab-test/ab-test-calculation.service.ts:5-36`）；失败时本地 Beta(成功+1, 失败+1) 蒙特卡洛兜底。4.0 走 Elasticsearch，5.0 走 Doris（`BE/components/engagev5/engage-version.constants.ts` 头注）。
- 报告：`experience_abtest_report`（版本名、流量、viewUU、每个目标的 goalUU / goalRate、uplift、胜率；`experience-abtest-report.scenario.ts:16-40`）；热图 / 区块按版本切（`page_block_metrics` 带 `experienceId + versionIds`，`server-instructions.ts:94-97`）。

### 3.5 与落地页（Ptengine LP / lpx）的关系

- **Ptengine 自家落地页没有原生 A/B**：`IAM/components/page/`、`IAM/v2/handlers/page/` 里搜不到 A/B / experiment 的投放逻辑；只有页面版本来源枚举里预留了 `'experiment'`（`IAM/v2/handlers/page/page-versions.ts:121`）。
- **落地页列表的「A/B テスト」菜单还没开**：点了只弹「A/Bテスト機能は準備中です」（`X/views/landing-pages/LandingPagesPage.tsx:871-872`；`X/i18n/locales/ja-JP.ts:7667-7668`）。
- **路由 `landing-pages/experience/:landingPageId` 是灰度原型**：注释「Experience Harness · 落地页 AI A/B 优化前门」；假设生成是真的，版本生成和装配是 mock；「启动」时把每个版本**物化成一张新落地页**（`createPage + saveVersion`），运行态全是 mock 数据（`X/router/index.tsx:727-731`；`X/views/landing-pages/ab-test/LandingPageABTestPage.tsx:1-8,301-330`；`…/RunningView.tsx:1-7`）。
- **Ptengine 落地页发布时注入同一份追踪代码** `<script src="https://js.ptengine.{jp|com}/{sid}.js">`，放在 `</head>` 前（`IAM/components/page/services/version.service.ts:1431-1450`）。所以 Ptengine 落地页上能跑 Experience（以及挂在它上面的 A/B），但那是「客户站上的通用机制」，不是落地页自己的 A/B。
- **结论**：「落地页 A/B」在 Ptengine 里目前只能借道 Experience 的 INLINE / REDIRECT 测试；专门的 LPO 实验（边缘分流、物化版本页）只停在设计和原型。

### 3.6 各代

| 代 | 实验是什么样 |
|---|---|
| 4.0 | 体验上的可选层；四种测试形态；均分 / 自定义 / おまかせ（Bandit）；报告走 ES + ptx-new-ab-test；能推全、能停测 |
| 5.0 | **一切皆实验**：强制对照组、恒为 A/B；Bandit 未接；没有推全按钮；报告走 Doris（`data-query`，要求档案开 ptengineV5）；判胜规则前端严、汇总接口松（旧实验调研 §2.6） |
| V2 | `enableAbTest` 回到开关；投放侧未建（旧实验调研 §1.1） |
| LPO（设计） | 独立实验类型、边缘分流，未实现 |

---

## 4. 边界与关系

### 4.1 共享的底层

| 底层 | 说明 |
|---|---|
| 记录 | 一条 `ptx_engage`（+ `_version` + `_creative_terminal`）同时承载「投放什么」和「怎么比」；V2 的 `pacl_experience` 同理 |
| 执行 | 同一份 SDK、同一个 collect 端点、同一套发布链路（release 表 → Redis → PT-FENCE 合成 SDK） |
| 目标 | `ptx_goal_engage` / `goal_message`；Experience 用它看整体达成，A/B 用它判胜 |
| 版本 | 体验即使不做 A/B 也至少有一个版本；A/B 只是多了对照组、流量比例和判胜 |

### 4.2 各自独有

| Experience 独有 | 实验独有 |
|---|---|
| 投放形态与创意（Web接客、ページ編集、アドバンス、代码）；弹窗编辑器、模板 | 对照组、流量分配、Bandit |
| 受众、会话条件、触发、频次、排期、时区；App 投放平台 | 判胜门槛（置信度、最少天数）、贝叶斯胜率、可信区间 |
| 表单、表单明细、自动推送到外部 | uplift、版本 × 目标报告、按版本切的热图 / 区块 |
| 施策レポート（曝光 / 点击 / 关闭 / 提交） | 推全、停测 |
| 页面 JS 触发（`showPopup`） | 重定向测试（只有测试形态） |
| 版本级个性化（只存不投） | 设计中的 LPO 边缘分流 |

### 4.3 界面入口与用户怎么区分

- **4.0**：一个「体験」菜单。新建弹窗里同时摆着「投放类」三种和「测试类」两种；详情页的「A/Bテスト分析」页签只在开了 A/B 时有内容；列表可按「是否 A/B」区分（后端有 `getEngageV4ListWithoutABTest`，`BE/components/engagev4/engagev4.service.ts:249-256`）。
- **5.0**：「体験」模块（烧瓶图标 `FlaskConical`，功能开关 `EXPERIENCE_HARNESS`，`X/config/app-registry.tsx:114-125`）；列表的「分割方式」列只有「ABテスト / URL振り分け」两种（`EXP-JA:126-127`）——**用户在 5.0 里分不出 Experience 和实验，因为 5.0 只提供实验**。
- 新主站「体験」模块说明把 A/B、站内触达、邮件营销并列（`shell-ja.ts:51`）——这是 Ptengine 当前产品叙事里对两者关系最直接的表述。

### 4.4 之前调研里的结论：归属与更正

| # | 原结论（出处） | 归属 | 更正 |
|---|---|---|---|
| 1 | 「Experience 是 Ptengine 的『站内体验与实验』产品……按流量比例把访客分进几个版本……算出胜率」（旧实验调研 §0） | **混淆** | Experience 是投放能力；分流、目标、胜率是挂在它上面的 A/B 层。不开 A/B 的体验（单版本、100% 投放）是 4.0 的常态。§0 描述的是 5.0「一切皆实验」的形态，不是 Experience 的定义 |
| 2 | 界面原词表「产品名 Experience / 实验」「单个实验 実験 / 体験」（旧实验调研 §1.2） | **混淆，已过时** | 对象叫「体験 / 体验 / experience」；「実験」只用于描述 A/B 过程（提交 `d176a25`）。列表计数现在是「{{count}} 件の体験」（`EXP-JA:97`） |
| 3 | 「弹窗（popup）ポップアップ；4.0 叫 Web接客」（旧实验调研 §1.2） | Experience | 正确；且 5.0 正在把类型名改回「Web接客 / Engagement」（提交 `ab8bc1a`，未合入）。「ポップアップ」只指弹窗元素本身 |
| 4 | 「分流方式 ABテスト / Bandit」「流量分配」「对照组」（§1.2） | 实验 | 归属正确；补充 4.0 叫「おまかせ」 |
| 5 | 「对象页面 / 受众 / 触发 / 防闪烁」（§1.2、§1.3⑤） | Experience | 这些是投放设置，不是实验设置。原文写成「配投放」是对的，但放在「实验」叙事里容易误以为是 A/B 的一部分 |
| 6 | 「目标 コンバージョンゴール」（§1.2） | 共享 | Experience 用来看整体达成，A/B 用来判胜；4.0 只在开 A/B 时强制要求 |
| 7 | 「状态里没有『结束』」（§1.2）、Q13 / PQ-13「有没有正式的『结束实验』状态」 | 解释有误 | 不是缺陷：被投放的是体验，A/B 的「结束」= 停测（保留一个版本继续投）或推全（`stopOtherVersionTraffic`）；体验的结束 = 停止。三种收尾见 §3.3-6 |
| 8 | 「三代产品并存：3.0/4.0 Experience、5.0『Harness』（AI 实验）、V2 资产化」（§1.1） | 部分混淆 | 三代都是同一张表上的 Experience；区别在于 **5.0 只做实验形态**、4.0 和 V2 是「体验 + 可选 A/B」。另外 5.0 **发布**只对生产档案 `566d12f9` 开放（`EXP@dev/.env.production:17`；`EXP@dev/src/lib/publishGate.ts:1-24`），旧调研只写了「邮箱白名单灰度」 |
| 9 | 「⑨ 结束 / 推全：4.0 有 `stopOtherVersionTraffic`」「5.0 界面没有推全」（§1.3） | 实验 | 正确；补「停测」（`enableABTest:false` 保留一版）这条 4.0 路径 |
| 10 | §2.0 总图、§2.3 发布、§2.4 页面端执行、§2.5 数据回收 | 共享（底层） | 事实不变；它们是 Experience 的执行机制，A/B 复用。只有「分流」小节和防闪烁里的版本判断属于实验 |
| 11 | §2.6 统计（uplift、贝叶斯、判胜门槛、两套口径） | 实验 | 全部属于实验 |
| 12 | §2.7 报告的「ブロック成績」 | 实验 | 按版本切的区块成绩是 A/B 的解释层 |
| 13 | §3 插件 / SDK | Experience | Kit 插件是 **ページ編集** 的编辑工具，与是否 A/B 无关 |
| 14 | §5.1「Kumi 落地页上的 A/B 与个性化」、第 9 条「个性化：同一机制，用单版本加受众条件，对照组流量设为 0 或不启用 AB」 | 混淆 | A/B 属于实验；个性化属于 Experience，两者应分期（§5）。另外 5.0 装配强制对照组，「不启用 AB」在 5.0 建不出来，只能对照组流量设 0（`assemble-tool.service.ts:281` 允许 0）或走 4.0 |
| 15 | §5.2「客户自有站点的 Experience」（弹窗 / 吸底条 / 页面编辑） | Experience | 归属正确，但原文把它们当成「实验」的第 2 期；应作为 Experience（站内触达）单独规划，A/B 是可选项 |
| 16 | §5.3「Experience 作为资产 / 本体对象：『实验』『实验版本』『实验日成绩』」 | 混淆 | Kumi 第 3 期的对象是「A/B 测试」；Experience 资产（站内触达）另立 |
| 17 | 热图调研 §4「热图按实验版本切」 | 实验 | 正确 |
| 18 | 热图调研 §4「分群是实验定向的人群」 | **Experience** | 分群是**体验的投放对象**（`target_user_conditions`），A/B 不定向人群；应改为「分群是体验定向的人群」 |
| 19 | 热图调研 §4「同一份 SDK：实验投放、热图采集、身份都靠同一份追踪代码」 | Experience | 改为「体验投放」；A/B 借它分流 |
| 20 | 热图调研 §4「inline 实验预览会中断采集」 | Experience | 是 ページ編集 体验的预览，不限于 A/B |
| 21 | 热图调研 §4「表单身份：Ptengine 弹窗表单会 identify」 | Experience | Web接客表单是 Experience 独有能力 |
| 22 | 原生设计 §1 第 4 步、§4 标题「A/B 实验接 5.0」 | 实验 | 归属正确（第 3 期就是 A/B）；但「实验资产 `ptengine_experience`」「本体『实验』对象」应改名为 A/B 测试，§4.5 里「实验进资产」的资产类型不该叫 experience |
| 23 | 原生设计 §15 第 3 条「Experience 直接接 5.0」 | 混淆 | 用户当时裁定的对象实为「A/B」；Experience（站内触达）的接口代际要另外定，见 §5.3（5.0 不能建纯投放体验，弹窗发布在生产是空名单） |

---

## 5. 对 Kumi 的含义

### 5.1 第 3 期该对接什么

**对接「实验」那一层，借 Experience 的 INLINE 记录承载**：
- 用：INLINE 型、`enableABTest=true`、对照组 + 版本 B、流量（`update_experience_rates`）、目标（`goalBindings`）、判胜门槛、`publishEngageV4` / `pauseEngageV4` / `stopOtherVersionTraffic`、`experience_abtest_report`（+ `page_block_metrics` 按版本）。
- 不用：受众（全员 A/B，`audience` 给「全部访客」）、触发 / 频次、弹窗创意、表单、自动推送、`experience_report`。
- 为什么不是 REDIRECT 或 LPO：REDIRECT 要两张页、SDK 客户端跳转有闪烁，5.0 装配不支持（旧实验调研 §1.3④）；LPO（边缘分流）是 Ptengine 只有设计没有实现的接口，按「只绑真实存在的接口」不能接。Kumi 的「版本 B = 同页修订 + 块级改动清单」与 INLINE 测试天然对得上。

**接口用哪一代：仍用 5.0，但两件事要先和 Ptengine 定（旧调研漏了）**：

| 事实 | 影响 | 处理 |
|---|---|---|
| 5.0 的「发布」在生产只对档案 `566d12f9` 开放；这是前端门控，后端 `publishEngageV4` 不校验 sid（`EXP@dev/.env.production:17`；`EXP@dev/src/lib/publishGate.ts:1-24`） | Kumi 直调后端能发布，等于**绕过 Ptengine 的灰度** | 不绕过。PQ-19：请 Ptengine 把 Kumi 试点档案加进发布名单，或确认 Kumi 发起的 5.0 发布被允许 |
| 5.0 记录 `engage_version='5.0'`，线上 4.0 界面按白名单只看 3.0 / 4.0（`BE/components/engagev4/list/engagev4-list.service.ts:96-118`） | 客户在老 Ptengine 里看不到 Kumi 建的 A/B；报告只能走 Doris（需 ptengineV5） | 可接受：Kumi 自己就是这条 A/B 的界面；「在 Ptengine 打开报告」按钮只对开了 5.0 模块的账号显示。PQ-20 确认 |

**降级方案**（PQ-19 被拒时）：4.0 `createEngageV4`（INLINE、`isABTest:true`、`engage_version='4.0'`）+ 4.0 报告接口（ES + ptx-new-ab-test）。所有客户都能用、老界面可见；代价是入参 gzip+base64、判胜口径按 4.0。接口集中在一个适配器里，切换只换适配器。

### 5.2 修订后的第 3 期设计要点（替换原生设计 §4 的对应条目）

1. **名称**：Kumi 界面一律「A/B 测试 / A/Bテスト / A/B test」；过程描述可用「测试中」「测试结论」。**不出现「Experience / 体验」**。资产类型改为 `ab_test`（类型名「A/B 测试」），记 `sid`、Ptengine 体验 id、来源页面、来源企划；系统未上线，不做兼容。本体对象「A/B 测试」「测试版本」「测试日成绩」。
2. **范围不变**：Kumi 落地页、INLINE、块级整体替换（53–56 四类改动）、版本 B = 同页修订、并集编译、追踪代码放 head 最前（Ptengine 自家落地页是放在 `</head>` 前，`version.service.ts:1442`，防闪烁对 Kumi 更有利）。
3. **设置面板删掉「受众」**：A/B 是全员测试；按人群投放属于 Experience，放到第 5 期。目标默认用页面转化（`ptengine.track`），PQ-12 不变。
4. **收尾语义分清**（原设计 §4.4 只写了「实验结束」）：
   - 「推全版本 B」= 写回页面修订并重新部署 → **`pauseEngageV4` 停掉这条体验**（不用「停测」：停测会让 SDK 继续把版本 B 的改动叠在已经是 B 的页面上）。重新部署和停体验之间可选 `stopOtherVersionTraffic` 过渡，避免两步之间有访客看到原版。
   - 「保留原版并结束」= `pauseEngageV4`。
   - 两者都写结论进本体。
5. **报告只读 `experience_abtest_report`**（+ 按版本的 `page_block_metrics`），判胜用前端严格口径（PQ-16 不变）。
6. **前提检查加一条**：档案在 5.0 发布名单里（PQ-19 答复前，入口显示「这个档案还不能发布 A/B 测试」并给原因，不出现建得出、发不出的测试）。
7. 确认卡分级、验收标准沿用原生设计 §4.6-4.7，只把「实验」改称「A/B 测试」，验收第 6 条改为「推全后 Ptengine 里这条体验状态为停止、SDK 不再下发它」。

### 5.3 Experience 对 Kumi 的价值：值得单独成期

**价值**（都基于真实存在的接口与能力）：
1. **人群在 Ptengine 判定，Kumi 做不到**：受众按分群 / 会话条件（来源、行为、历史访问、地域、设备）在 collector 判定（`BASE-I18N:1060-1061`）。Kumi 边缘只能按请求做（地域、UTM、设备），按「来过几次、看过什么、买过没有」区分只能靠 Ptengine。
2. **本体直连**：分群已经进本体成为人群对象（原生设计依据 §15.1）；本体的库存、季节导向、实时热点、代言人等定性背景可以直接变成弹窗文案和出现时机（例：库存紧张的商品页离开意图弹窗、季节专题的吸顶条）。
3. **企划画像 → 人群 → 内容**：企划里的画像（JTBD）对应到 Ptengine 分群，同一张 Kumi 页给不同画像不同的首屏提示或弹窗。版本级个性化 SDK 还不下发，先用「一个画像一条体验（各自 `target_user_conditions`）」实现。
4. **创意原生**：Ptengine 新弹窗编辑器内核与 Kumi 同为 `@ptengine/lp-editor`（`EXP@dev/docs/popup-editor.md:7-13`），AI 编辑弹窗也是 v4 契约（`MV2/workspace/skills/lpx-popup/SKILL.md`）。Kumi 的编辑器、组件、设计规范、Agent 可以直接产出弹窗创意（`creatives[].variant` 的 html / css / commonStyle，可带 `widgetLayout` 源文档，`BE/components/engagev5/creative-popup.adapter.ts:23-37`）。
5. **线索闭环**：Web接客表单 + 自动推送是 Experience 独有；Kumi 已有表单与线索，接上后弹窗表单的线索也回到 Kumi。
6. **Kumi 页面也能用**：Kumi 页的事件可以用 `ptengine.showPopup(popupId)` 主动触发弹窗（`SDK/modules/ptengine.ts:286-290`），例如表单区看完未提交时。

**为什么单独成期而不是并进第 3 期**：对象（体验 vs A/B 测试）、设置（受众 / 触发 / 频次 vs 流量 / 判胜）、报告（施策レポート vs A/B）、风险（持续投放给真实访客 vs 有终点的测试）都不同；而且被 Ptengine 侧卡住的点不同（见下）。

**暂编第 5 期「站内触达与个性化（Experience）」设计要点**：
- **对象**：资产类型「站内触达」（Web接客 / 横幅 / 页面个性化），属于一个档案；本体对象「站内触达」，关系 → 人群（分群）/ 页面 / 企划画像 / 目标。
- **形态 v1**：弹窗与吸顶吸底条（不需要 Kit 插件），投到 Kumi 页和客户站；客户站的 ページ編集 仍深链 Ptengine（与旧调研 §5.2 一致）。
- **创作**：Agent 从本体 / 企划出方案 → 用 Kumi v4 编辑器出弹窗 → 预览链接（`preview_ptx_token`）在真实页面上看。
- **投放设置**：对象页面、人群（从本体选分群）、触发、频次、排期；A/B 作为可选开关，复用第 3 期的报告与判胜。
- **报告**：`experience_report`（曝光 / 点击 / 关闭 / 提交 / 目标），进本体日成绩；表单线索回 Kumi。
- **确认卡**：发布、改投放对象、停止都必须确认（持续影响真实访客，对齐 V2 的 `publicFacing`）。
- **被卡住的外部事项**：5.0 不能建「不带对照组的纯投放」（`contracts.ts:310`）；5.0 弹窗发布在生产是空名单（`EXP@dev/.env.production:20`）、空白弹窗另有灰度 `features.POPUP`（提交 `3d37373`）；版本级个性化不下发。答复前不排期，**第 5 期排在第 3 期之后，与暂缓的第 4 期无依赖**。

### 5.4 要问 Ptengine 团队的问题（更新）

原生设计 §6 的 PQ-1 至 PQ-18 保留；PQ-13 的问法改为「5.0 体验上能否用 `stopOtherVersionTraffic` 推全、能否像 4.0 一样『停测』（关 A/B 保留一版）」。新增：

**卡住第 3 期**
- **PQ-19**：5.0 发布在生产只对 `566d12f9` 开放（前端门控）。Kumi 试点档案能否加进 `VITE_EXPERIENCE_PUBLISH_SIDS`？或者 Ptengine 是否允许 Kumi 经后端直接发布 5.0 A/B？不允许的话，Kumi 用 4.0 `createEngageV4` 建 INLINE A/B 可以吗？
- **PQ-20**：Kumi 建的 5.0 记录在客户的老 Ptengine 界面里看不到，这样可以吗？客户何时能在 Ptengine 里看到 5.0 体验？
- **PQ-21**：落地页 A/B 的 LPO 设计（边缘分流、`engageType=LPO`）还做不做？如果做，Kumi 自己的边缘能否作为 LPO 的分流端、只把测试记录与统计交给 Ptengine？（只问，不在第 3 期做）

**卡住第 5 期（站内触达）**
- **PQ-22**：5.0 何时支持不带对照组的纯投放体验（`hasControl` 可为 false、`enableABTest=false`）？在此之前用「对照组流量 0%」代替是否会影响报告与计费（`monthlyCampaignViewUsers`）？
- **PQ-23**：5.0 弹窗发布（`VITE_EXPERIENCE_PUBLISH_POPUP_SIDS`）与 `features.POPUP` 何时对外开放？
- **PQ-24**：版本级 `personalization_user` 何时下发到 SDK / collector？
- **PQ-25**：Kumi 产出的弹窗创意（v4 文档）直接走 `assemble_experience.creatives`（带 `widgetLayout`），对 `@ptengine/lp-editor` 版本有什么要求（5.0 锁的是 `1.0.0-alpha.30` / core `alpha.26`）？
- **PQ-26**：Web接客表单的回答与自动推送，Kumi 能否读取（用于把线索并进 Kumi）？

---

## 6. 本地没有源码、未读到的部分

- **ptx-new-ab-test**（贝叶斯服务本体）：在 `~/Documents`、`~/Downloads` 及全盘 `find` 都没有；本文只读了 backend 的调用端（`BE/common/ab-test/ab-test-calculation.service.ts`）。
- **collector**（`engage.go`）、**PT-FENCE**：人群 / 时段判定顺序、按平台过滤（提交 `dbaea06` 提到 `new-ptengine-collector !990`）。
- 5.0 子应用里「体験スタジオ」（メール / SMS / プッシュ / A/B Testing 四个渠道）的文案还在 `EXP-JA` 里，但 `git grep` 找不到引用它的组件，本文不把它当作现行产品结构。
