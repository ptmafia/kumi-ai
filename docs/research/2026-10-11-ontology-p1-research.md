# 本体 P1 调研：事件订阅、自动规则、可复用判定与负责人怎样做到「交互成本最低」

日期：2026-10-11 · 服务于 [本体 P1 设计](../superpowers/specs/2026-10-11-ontology-p1-design.md)

问题：同类产品怎样以最少的交互提供下面四种能力——**告警 / 事件订阅**、**带写操作的自动规则**、**可复用的判定（分群）**、**负责人与「我的」视图**；它们怎样防骚扰、怎样保护写操作。

说明：Triple Whale 知识库正文返回 403，只用了搜索摘要；Meta 自动规则的官方帮助页没有检索到，用的是第三方教程。凡是没有查到确证的都写明了「未查到确证」。

---

## 1. 逐个产品

### 1.1 Palantir Foundry：Actions 与 Automate

- **建法**：在 Automate 里新建，按「条件 → 效果 → 摘要」三步向导完成。条件分两类：按时间（例如每周一 9 点）、按对象数据（例如新出现一个高优先级告警）；两类可以组合。
- **条件**：先选一个**对象集**（用过滤、已保存的探索或函数定义），再选触发方式：对象**新增 / 移除 / 修改**（可以只盯某几个属性）、对全部对象跑一遍、**越过阈值**（越线时上下两个方向都会触发）。评估分实时和定时两种。
- **效果**：提交 Action、调用 AIP Logic、调用函数、平台通知或邮件（可带附件），可以配置兜底效果。
- **防护**：
  - **静音**：照样评估、照样记活动，只是不执行效果；可以开自动静音（最近 30 次里 80% 以上失败就静音）。
  - **暂停**：不再评估。
  - **过期**：最长 6 个月，也可以不过期。
  - 重大变更可以先暂存，人审后再执行。
- **Action 本身的保护**：submission criteria 用「用户条件 / 参数条件 + 与或嵌套」决定能不能提交，不满足时显示自定义的失败文案。Action log 把每次提交记成一个对象，记录谁、何时、改了哪些对象、参数、前后值，以及 webhook、通知和是否被撤销。Webhook 分两种：writeback 在写入前执行，失败时用户看得见；side effect 在写入后执行，失败可能不会提示用户。
- **借鉴**：自动化不另开写入通道，只调用「带前置条件和日志的动作」；静音时照样记录；用过期和自动静音兜底。
- 来源：[Automate overview](https://palantir.com/docs/foundry/automate/overview/)、[Object conditions](https://palantir.com/docs/foundry/automate/condition-objects/)、[Muting, pausing, expiration](https://palantir.com/docs/foundry/automate/muting-pausing-expiration/)、[Submission criteria](https://palantir.com/docs/foundry/action-types/submission-criteria/)、[Action log](https://palantir.com/docs/foundry/action-types/action-log/)、[Webhooks](https://www.palantir.com/docs/foundry/action-types/webhooks)

### 1.2 Looker / Tableau 告警

- **Looker**：在仪表盘图块上点铃铛，再点「New」，3 步建好。
  - 条件：大于、小于、等于；时间序列可以选「增加 / 减少 / 变化多少」，而且只看新出现的行，相当于按新数据去重。
  - 频率：15 分钟到每月；发到邮件或 Slack。
  - 告警可以公开，别人能「关注」或复制；「Manage Alerts」分「我创建的 / 我关注的 / 我是收件人」三组。
  - 「只在数据变化后才发送」这个开关未查到确证。
- **Tableau**：在图上选中数值轴，从 Alerts 面板建。
  - 表单：条件、阈值、主题、频率、收件人；图上用红线画出阈值。
  - 频率写成「至多」：尽可能频繁 / 每小时至多 / 每天至多 / 每周至多。
  - 能看这张视图的人都能看到别人的告警，点「Add Me」就能加入。
  - 连续失败后自动挂起，可以从邮件里一键恢复。
- **借鉴**：从正在看的数字上直接建；阈值画在图上；频率说「至多一次」；别人建好的告警「加我」就能订阅，不用重建。
- 来源：[Looker creating alerts](https://docs.cloud.google.com/looker/docs/creating-alerts)、[Alerts overview](https://docs.cloud.google.com/looker/docs/2610/alerts-overview)、[Time-series alerts](https://docs.cloud.google.com/looker/docs/best-practices/how-to-set-alerts-based-on-time-series-data)、[Tableau data alerts](https://help.tableau.com/current/pro/desktop/en-us/data_alerts.htm)

### 1.3 Amplitude / Mixpanel：告警与 cohort

- **Amplitude**：
  - 三类告警：自动告警（事件量达标的事件零配置监控）、自定义阈值（高于 / 低于，或比上一期变化多少）、智能告警（超出 99% 置信区间）。
  - 保存图表后点铃铛「Set Alert」，只有图表所有者能建；按天的告警在当天 8 点前统一发一次。
  - 额度很小：免费版 1 条，Plus 版 2 条。
  - cohort 可以一次性、按小时 / 按天或实时同步到外部工具。
- **Mixpanel**：
  - 在报告上点铃铛：命名 → 选事件或分群 → 选阈值或异常检测 → 频率（「至多」每小时到每月）→ 生效时段（只在指定时段触发）→ 邮件 / Slack / webhook → 「测试」。
  - 告警失效时通知创建者；设置页能看每条告警的触发历史和根因。
  - cohort：在报告上点任意一根柱子或一个点，「View Users」就能存成 cohort；之后在任何报告里都能当过滤或拆分条件用。动态同步只推增删的差量，每个项目最多 60 个。
- **借鉴**：「点一个数据点就存成分群」，同一个分群在过滤、告警和外部同步里通用；生效时段加「至多」频率；告警失效要主动告诉创建者。
- 来源：[Amplitude insights](https://amplitude.com/docs/analytics/insights)、[Sync cohorts](https://amplitude.com/docs/data/sync-cohorts-with-destinations)、[Mixpanel alerts](https://docs.mixpanel.com/docs/features/alerts)、[Mixpanel cohorts](https://docs.mixpanel.com/docs/users/cohorts)、[Cohort sync](https://docs.mixpanel.com/docs/cohort-sync)

### 1.4 营销工具：Triple Whale、Northbeam、Madgicx

- **Triple Whale（Moby）**：
  - 直接在对话里用自然语言建自动化，例如「7 天 ROAS 高于 4 就把预算加 20%」。
  - 异常检测每天 6、12、18 点跑三次，触发后自动做根因分析，并在 Summary 页高亮对应的指标。
  - 写操作遵循账户级的审批设置。需要审批时弹出「Moby needs your approval」卡片，可以批准、拒绝，或者拒绝并告诉 Moby 怎么改；另有「Ask every time」选项。
  - 原来的 Agents 正在下线，由 Automations 取代。
  - 上限、日志细节未查到确证。
- **Northbeam**：在 Settings → Alerts 里配置指标、窗口、参照值和异常条件（可以多条），通过邮件发送。频率、冷却期未查到确证。
- **Madgicx**：
  - 24 种动作：启停、只停今天、设 / 加 / 减预算、调出价、复制、删除。
  - 300 多个指标，可以 AND / OR 组合，也可以用动态指标。
  - 时间：每天最多 9 个时段，可以设起止日期。
  - 有一个 Automation Overview 面板，显示自动化带来的购买和省下的预算。
  - 预览、只通知模式、执行日志未查到确证。
- **借鉴**：营销团队已经接受**用一句话建规则**；写操作默认是「准备好 + 写理由 + 等批准」，批准卡上可以「拒绝并说明」；自动化省了多少、带来多少，要量化给人看。
- 来源：[Review and approve Moby actions](https://kb.triplewhale.com/en/articles/15458816-review-and-approve-moby-actions)、[Moby automations](https://kb.triplewhale.com/en/articles/14717974-moby-automations)、[Moby observability](https://kb.triplewhale.com/en/articles/12986027-moby-observability)、[Northbeam custom alerts](https://info.northbeam.io/knowledge/how-to-set-up-custom-alerts)（页面 404，内容取自搜索摘要）、[Madgicx custom automation](https://academy.madgicx.com/lessons/how-madgicx-custom-automation-works)、[Madgicx changelog](https://roadmap.madgicx.com/changelog/13047)

### 1.5 Meta Ads / Google Ads 自动规则

- **Meta（第三方教程）**：
  - 在 Ads Manager 里选中对象后「创建规则」，或者从规则页新建。
  - 作用范围：选中的对象，或全部活跃的广告系列 / 广告组 / 广告。
  - 动作：关闭、调预算、调出价，以及**「只发通知」**。
  - 调度：连续（约 30–60 分钟检查一次）、每天、自定义。
  - 调预算有两道限制：「最大预算上限」和「动作频率」（例如每 12 小时最多一次）。
  - 每个账户最多 250 条规则。
- **Google Ads**：
  - 规则可以只跑一次，也可以每小时到每月跑一次；可选邮件通知结果。
  - **Preview** 只预览、不真改。
  - 规则日志列出全部改动，版本历史里可以一键 **Undo**（撤销前先预览影响）；发邮件类规则不能撤销。
  - Scripts 有预览模式，Changes 日志记录前后值和错误；单次最多运行 30 分钟。
- **借鉴**：「只通知」放在第一个动作；写操作必须带**上限**和**动作频率**；「预览 → 执行 → 日志 → 撤销」，撤销前也给预览。
- 来源：[Jon Loomer: Facebook automated rules](https://www.jonloomer.com/facebook-automated-rules/)、[Cropink: Meta automated rules](https://cropink.com/meta-automated-rules)、[Google Ads automated rules](https://support.google.com/adwords/answer/2472779?hl=en)、[Rule history](https://support.google.com/adwords/answer/2472728?hl=en-GB)、[Scripts execution logs](https://developers.google.com/google-ads/scripts/docs/troubleshooting/execution-logs)、[Scripts preview](https://developers.google.cn/google-ads/scripts/docs/preview?hl=en)

### 1.6 Notion / Airtable automations

- **Notion**：
  - 数据库顶部 ⚡ →「New automation」。
  - 触发：新增页面、属性被编辑、按周期；多个触发可以选「任一 / 全部」。
  - 动作：改属性、在别的库新增或编辑页面、站内通知、邮件、webhook、Slack。
  - 约 3 秒内的多次编辑合在一起判定；自动化不能互相触发，避免连锁。
  - 可以暂停；付费版才有，免费版只能发 Slack 通知。
  - 数据库按钮是一种属性：点一下执行一组动作，可以带确认弹窗，也能触发自动化。
- **Airtable**：
  - 流程：选触发 → **用一条样例记录测试** → 加动作 → 测试动作 → 打开开关。必须测通才能启用。
  - 新建的自动化**不会对已有记录触发**。
  - 每月运行额度：免费版 100 次，Team 2.5 万次，Business 10 万次，Enterprise Scale 50 万次；失败的运行也计入。
  - 运行历史保留 2 周到 3 年，按套餐不同；每个库最多 75–200 个自动化。
- **借鉴**：用样例数据试跑之后才允许打开；新规则不回溯已有数据；禁止连锁触发；手动按钮和自动化共用同一套动作；运行次数要有额度。
- 来源：[Notion database automations](https://www.notion.com/help/database-automations)、[Notion buttons](https://www.notion.com/help/guides/automatically-generate-blocks-pages-with-buttons)、[Airtable automations](https://support.airtable.com/docs/automations-overview)、[Airtable automation limits](https://noloco.io/blog/airtable-automation-limit)

### 1.7 HubSpot：负责人与视图

- 每条记录默认有一个「[对象] owner」属性；需要更多负责人时，加「HubSpot 用户」类型的自定义属性。
- 列表视图可以按「负责人 = 我」这类**动态值**过滤后保存，同一个视图每个销售打开看到的都是自己的数据；视图可以设为仅自己、团队或所有人可见。
- 权限按对象分别设查看、编辑、删除，范围有「全部 / 本团队 / 只看自己的」三档；「本团队」要 Professional 及以上版本。已知的坑：一个人同时在多个团队时，团队可见范围会被放大。
- **借鉴**：负责人用「当前用户」这个动态值，一个视图人人能用；「我的视图」和「只看自己的权限」共用同一个负责人字段，所以先把字段做对，权限以后接上。
- 来源：[Set a record owner](https://knowledge.hubspot.com/records/how-to-set-a-record-owner)、[Assign access to records](https://knowledge.hubspot.com/records/assign-access-to-records)、[Default views best practices](https://community.hubspot.com/t5/CRM/Employee-default-views-amp-best-practices-for-view-setup/m-p/510509)

---

## 2. 共性结论（Kumi 照此取舍）

| # | 共性 | 出处 | Kumi P1 的做法 |
|---|---|---|---|
| 1 | **从正在看的地方建**，对象和指标预先填好，3–7 步 | Looker、Tableau、Amplitude、Mixpanel、Meta、Google | 在会话里对 Agent 说一句话就能建：Agent 正在看的指标、活动就是上下文，一张确认卡完成；不另做建规则的表单 |
| 2 | 条件是**一句话式的表单**：「指标 + 比较 + 阈值或变化 + 时间窗」，复杂时再展开 AND / OR；自然语言建规则已经出现在营销工具里 | Tableau、Mixpanel、Triple Whale | 确认卡和列表都只显示一句话；数字（阈值、天数）可以在确认卡上直接改；表达式收进「技术细节」 |
| 3 | 频率写成「**至多**」，支持生效时段；只对新数据判定、合并短时间内的多次变化 | Tableau、Mixpanel、Looker、Notion | 按「进入 / 离开」判定（边沿触发）；同一对象 24 小时内最多提醒一次；一次检查的多条命中合成一条通知 |
| 4 | **默认只通知**，写操作要显式打开 | Meta、Triple Whale | 自动规则的默认响应是「通知」；动作默认「准备好，等你确认」；自动执行要在规则上单独打开，而且动作本身必须标了「可自动执行」 |
| 5 | 写操作必须带**上限**和**频率**，提交前有前置条件和失败文案 | Meta、Madgicx、Foundry | 复用本体动作的前置条件与强制确认；自动执行另加每次对象数、每天次数、调幅三道上限 |
| 6 | **先试跑再打开**；新规则不回溯已有数据 | Google Ads、Airtable、Mixpanel | 确认卡上用最近 30 天的数据试跑：「按过去 30 天，这条规则会提醒 2 次」，并列出现在已经符合的对象；已经符合的不再补发通知 |
| 7 | **运行历史可查、可撤销**，撤销前也给预览 | Google Ads、Foundry action log | 每条规则的运行记录写明触发了什么、做了什么；自动执行的写操作在通知里给「撤回」（走同一个动作的反向操作和确认卡） |
| 8 | 规则**自我保护**：过期、失败多了自动静音或挂起、失效时通知创建者、一键恢复 | Foundry、Tableau、Mixpanel | 连续 3 次检查失败就暂停，并通知创建者给出下一步（去连接 / 去填写）；创建者离开工作空间或失去权限也暂停；会自动执行的规则 90 天后到期，可以续期 |
| 9 | **订阅和创建分开**：「加我」订阅别人建好的告警；管理页按「我创建的 / 我关注的」分组 | Tableau、Looker | 规则抽屉里别人的「通知」类规则有「也提醒我」，不用重建 |
| 10 | **分群一次定义、到处用**；负责人用「是我」这个动态值，同时支撑「我的视图」和以后的权限 | Mixpanel、Amplitude、HubSpot | 分群进本体定义，Agent、筛选、自动规则、应用共用；负责人字段加 `me()`，「只看我负责的」；按负责人限定可见范围先留好位置 |
| 11 | 额度：运行次数有上限，失败也计入；收益要量化给人看 | Airtable、Amplitude、Madgicx | 唤起 Agent 每条规则每天最多 3 次、每个工作空间每天最多 20 次；规则行写「本月提醒 N 次 · 自动分析 M 次」 |

**不照搬的**：
- 不做 Amplitude 式的「零配置自动告警」：营销团队的指标太多，没人订阅的告警等于噪音，营销起步模板里只给 3 条推荐规则，由人一句话打开。
- 不做 Madgicx 式的 24 种动作 × 300 个指标的大表单：Kumi 的动作来自本体定义，指标来自本体口径，表单留给 Agent 去填。
- 不做 Meta 那种「连续每 30 分钟检查」：实时查询会调平台接口、受限额约束，默认每天检查一次，只有预算消耗类可以每小时检查。

## 3. 核实记录（2026-10-11，N3 标准写动作）

本体集成动作用到的四个标准写动作按官方文档核对，结论写进 integration-creator 的 references（`server/engine/builtin-skills/integration-creator/references/meta.md`、`google.md`「本体标准写动作」一节）与 `shared/ontology/standard-actions.ts` 的 `STANDARD_WRITE_ACTIONS`：

| 项 | 结论 | 出处 |
|---|---|---|
| Meta 改广告系列 | `POST /{campaign_id}`；`status` 取值 `ACTIVE` / `PAUSED` / `DELETED` / `ARCHIVED`（标准动作只用前两个）；`daily_budget` 是 int64、账户币种的最小单位，系列下的广告组共用；返回 `{ success: bool }`；改广告要 `ads_management` | https://developers.facebook.com/docs/marketing-api/reference/ad-campaign-group/ ；https://developers.facebook.com/docs/permissions |
| Meta 最小货币单位 | 多数币种 ×100，日元、韩元等无小数币种 ×1（与 P0 映射包同一张表，代码里是 `ZERO_DECIMAL_CURRENCIES`） | https://developers.facebook.com/docs/marketing-api/currencies |
| Google Ads mutate | 改一个资源：`POST /v{N}/customers/{customer_id}/<资源复数>:mutate`，请求体 `operations[]`，每项 `update`（带 `resourceName`）+ `updateMask`（逗号分隔的字段名）；可选 `partialFailure`、`validateOnly`、`responseContentType` | https://developers.google.com/google-ads/api/rest/common/mutate |
| Google Ads 预算 | 预算是独立资源 `customers/{id}/campaignBudgets/{budget_id}`，金额字段 `amountMicros`（int64，JSON 里是字符串）；改金额走 `campaignBudgets:mutate`；平均日预算默认可共享（`explicitly_shared`），改共享预算会影响用它的所有系列 | https://developers.google.com/google-ads/api/docs/campaigns/budgets/create-budgets ；https://developers.google.com/google-ads/api/reference/rpc/v21/MutateCampaignBudgetsRequest |
| Google Ads 授权 | 读写同一个 scope `https://www.googleapis.com/auth/adwords` | 同上一节 M2-1 核实记录 |

**未逐字核对**：Google Ads 的 `updateMask` 用驼峰（`amountMicros`）还是蛇形（`amount_micros`）——REST 参考页本次抓取只拿到导航；按 Google API 的 JSON 约定（FieldMask 在 JSON 里写驼峰）用 `amountMicros`，官方示例 `name,status` 两种写法相同。Meta 预算修改的频率上限（同一对象每小时可改的次数）只在第三方文章里见到，未写进约定；本体从不自动重试，命中限制时按平台错误如实告诉用户。
