# 帮助站第二版蓝图（PLAN-v2）

> 日期：2026-10-25。分支：`docs/help-v2-plan`。本文只做蓝图，不写正文。
> 依据：`~/Downloads/kumi-research/2026-10-25-帮助站复盘.md`（第一版为什么被否定）、`~/Downloads/kumi-research/2026-10-24-帮助站调研.md`（行业做法）、`README.md`、`docs/ARCHITECTURE.md`、`docs/API.md`、`docs/CARDS.md`、`docs/APPS.md`、`docs/copy-style.md`、`docs/superpowers/specs/`（尤其「单一主助手」「可靠性 · 观点一致 · 分享 · 信任阶梯」「对话式上手」「界面配置资产」「Kumi MCP 服务端」），以及对 `src/app/routes.ts`、`src/features/*`、`server/api.ts` 与各子路由、`server/engine` 工具、`server/mcp-server/`、`shared/billing/*`、`shared/skill-env.ts`、`shared/ontology/*` 的逐项清点。

---

## 0. 第二版要解决什么、怎么算完成

### 0.1 第一版的问题（复盘摘要）

1. 范围按「22 篇清单」定，没有按能力做覆盖检查：自动化、应用搭建与发布、Agent、记忆、附件与个人信息打码、卡片与「怎么算的」、评审单、搜索与通知、工作空间设置、本体的大部分能力、故障排查、术语表都没有页面。
2. 验收只验了构建、死链、搜索和截图，没有逐篇读，也没有拿真实问题去问文档。
3. 理念没有主线：只有一篇「Kumi 是怎么工作的」，各篇只讲怎么点。
4. 给 Agent 的只是把给人看的文章换成 Markdown。没有从代码生成的参考，没有配方，Kumi 自己也读不到帮助站。
5. 一个人一次写完全部三语内容，深度被摊薄，也没有独立审稿。

### 0.2 第二版的完成标准（全部满足才算完成）

| # | 标准 | 怎么验 |
|---|---|---|
| D1 | **主线清楚**：首页、「Kumi 的理念」分区和每个分区的第一篇，都从总纲「一切都是资产」讲起 | 审稿表第 3、4 项 ≥ 4 分 |
| D2 | **覆盖 100%**：第 3 节矩阵里每一行能力的「概念 / 操作 / 参考 / 故障排查」格子都有页面（标「不需要」的除外） | `help/coverage.yaml` 加覆盖检查（§5.5）通过 |
| D3 | **深度达标**：每篇按第 4 节的页面类型标准独立审稿，各项不低于 3 分、平均 ≥ 4 分，「准确」必须 5 分 | 审稿记录 `help/reviews/<slug>.md`（审稿完成后删除或归档，不进站点） |
| D4 | **Agent 通道可用**：参考从代码生成，随代码变就会让测试失败；有 30 个 Agent 配方；llms.txt 按分区列出；Kumi 产品内能查帮助站并引用原文与链接 | §5 的生成检查与测试通过；§6 的 30 个 Agent 任务通过 |
| D5 | **问答验收**：§6 的 50 个人的问题、30 个 Agent 任务，只看文档就能答对或做成，通过率 100%（答不出的就是缺口，补完再测） | 由没参与写作的代理逐题作答并对照代码判定 |
| D6 | **三语**：中文审过再译英日；术语照 `WRITING.md` 的术语表；按钮名照 `shared/i18n/locales/{en,ja}` 逐字一致 | `nav-paths` 风格的检查 + 抽检 |

### 0.3 两类读者，一套内容

- **人**：营销、运营、管理者，以及管工作空间的所有者。他们要的是：Kumi 为什么这样做、我的场景怎么做成、出了问题怎么办。
- **Agent**：两种。一种是外部 AI 客户端（通过 MCP 或 API 调用 Kumi 的 Agent、写技能和应用的编程 Agent）；另一种是 Kumi 自己（用户在产品里问「X 怎么用」）。它们要的是：精确的工具和接口参考、按任务写好的调用顺序、机器可读的错误码与限额、稳定的地址。
- 原则：**同一个事实只写一处**。理念页和操作页给人读，也会出现在 llms-full 里给 Agent 读；参考页从代码生成，人和 Agent 读的是同一份数据。

---

## 1. 信息架构

### 1.1 骨架：每个主题都按「是什么 → 为什么 → 怎么做」排

这是全站的组织骨架，但**不把这几个词写成标题或标签**，靠自然的标题和过渡来体现：

- **分区顺序**：理念在前，概念其次，操作再后，参考最后。侧栏从上到下依次是：Kumi 的理念 → 开始 → 场景 → 各类资产（每类先概念后操作）→ 团队与账户 → 故障排查 → 开发者（概念 → 快速开始 → 指南 → 参考 → 配方）→ 术语表 / 更新日志。
- **每个资产分区的第一篇是概念页**：先讲这类资产是什么、举一个营销例子；再讲为什么要有它（它解决什么问题、对应哪条理念）；后面几篇才是操作。
- **每篇文章的开头两段**：第一段讲这是什么（一句定义加一个具体例子）；第二段讲为什么（解决什么问题、背后是哪条理念，链到理念页）；之后才进入步骤。读者读完开头两段，应该说得清「这是什么、为什么」。
- **场景页**：先讲这个场景是什么、为什么交给 Kumi，再给「用到哪些资产」的组合表，最后是一句一句搭起来的过程。
- **Agent 配方**：先写任务目的、约束（scope、角色、哪些步骤要人确认），再给调用顺序。

### 1.2 总纲贯穿全站

用户给出的核心理念是全站的主线：

> **一切都是资产。**
> - 资产可以是静态的：文档、报告、表格、数据。
> - 也可以是动态的：会实时取数的本体对象与指标、会运行的自动化。
> - 可以是应用，也可以是能力：技能、连接、Agent、界面配置。
>
> **场景是资产组合出来的。**例如「每天盯投放」= 本体（口径）+ 连接（数据）+ 自动规则（盯）+ 卡片 / 报告（结果）+ 应用（看板）。
>
> **资产以 AI native 的方式构建**：说一句话，Kumi 做出来，人确认。
>
> **资产反过来又是 AI 的上下文**：本体给口径，记忆给偏好，资产库给过往结论，技能给方法。所以下一次回答更准、更懂你的业务。
>
> 这就形成一个闭环：**用 AI 构建资产 → 资产组合成场景 → 资产为 AI 提供上下文 → AI 更好地构建下一个资产。**

在站点上落到这几处：

- **首页第一屏**：一句话主张，加一张闭环图（四步，每步链到对应的理念页）。
- **每个资产分区的概念页**：固定有一小节讲「这类资产在闭环里的位置」，用自然的小标题，例如「它怎么让 Kumi 下次更懂你」。
- **每篇操作页的结尾**：「相关理念」链回 1–2 篇理念页。
- **场景页**：显式列出资产组合。

### 1.3 站点目录（中文，slug 不带语言前缀）

图例：
- 【人】给人读，【Agent】给 Agent 读，【两】两者都读。
- 状态：**新**（第一版没有）；**扩**（第一版有，要扩写或重写）；**生**（从代码生成，再加手写导言）。
- 页面类型：理念、概念、操作、场景、参考、排查、配方。

```text
/  首页【两】扩
│
├─ Kumi 的理念  philosophy/            （11 篇，全部「理念」类型）
│   everything-is-an-asset  一切都是资产：Kumi 的总纲【两】新（替代 start/how-kumi-works，加重定向）
│   say-it                  说一句话，Kumi 做出来【两】新
│   you-decide              人只负责卡点和确认【两】新
│   shared-understanding    本体：团队对业务的共同理解【两】新
│   traceable-numbers       算对，并且说得出怎么算的【两】新
│   one-gate                有后果的事都过同一道闸【两】新
│   answer-first            先答后建【两】新
│   proactive               不用你来问：主动的「今天」与自动化【两】新
│   assets-as-context       资产就是上下文：越用越懂你【两】新
│   your-permissions        一个 Kumi，按你的权限做事【两】新
│   same-kumi-everywhere    在哪里用都是同一个 Kumi【两】新
│
├─ 开始  start/ + roles/
│   start/first-answer      5 分钟：从「开始使用 Kumi」到第一个答案【人】扩（含对话式上手的每一步与跳过）
│   start/interface         认识 Kumi：侧栏、工作空间菜单、⌘K 搜索、账号菜单【人】新
│   start/invited           被邀请加入团队后【人】扩
│   roles/marketing         广告投放：从复盘到调预算的路径【人】扩
│   roles/operations        电商运营：库存、主推与每天的「今天」【人】扩
│   roles/manager           管理者：口径、团队与治理【人】扩
│
├─ 场景：资产怎么组合  scenarios/
│   overview                场景就是资产组合（总览与组合表）【两】新
│   daily-ad-watch          每天盯投放【人】新
│   weekly-review           每周一自动收到投放复盘【人】新
│   pause-and-budget        暂停拖后腿的活动、调预算【人】新
│   featured-stock          大促备货与主推缺货【人】新
│   launch-with-context     新品上线：代言人、季节主题与广告预览【人】新
│   kpi-progress            盯住月度目标与 KPI【人】新
│   team-sheets             把团队自己维护的表接进来【人】新
│   from-your-ai-tool       在你常用的 AI 工具里盯数、改预算【两】新
│
├─ 资产与资产库  assets/
│   what-are-assets         资产：静态、动态、应用与能力（概念）【两】新
│   library                 资产库：目录、搜索、预览、版本、回收站【人】扩（由 ask/library 拆出）
│   save-answers            把答案、卡片和页面存成资产【人】扩（由 ask/library 拆出）
│   share-permissions       分享与权限：可查看 / 可编辑 / 可管理、目录继承、链接【人】新
│   transfer                转移所有权与成员离开时的交接【人】新
│
├─ 会话与答案  ask/
│   conversations           会话：一次对话也是一份资产（概念）【两】新
│   composer                输入框：「+」、@、/、思考等级与确认方式【人】新
│   ask-data                用一句话问数【人】扩
│   how-calculated          「怎么算的」与「我替你做了这些选择」【两】新
│   cards                   交互卡片：指标、表格、图表、对比、清单、广告与邮件预览【人】新
│   attachments             上传附件与表格：精确引用与个人信息打码【人】新
│   running                 运行中：插话、排队、停止、重新生成、分支、并行子任务【人】新
│   confirm-cards           确认卡与提问卡：Kumi 什么时候停下来等你【两】扩
│   reviews                 评审单：请同事评审结论【人】新
│
├─ 本体与口径  ontology/
│   what-is-ontology        本体：让 Kumi 看懂你的业务（概念）【两】扩
│   public-and-scenario     公共本体与场景本体（含本体设置：账户、时区、币种）【两】新
│   data-packs              平台数据包与默认口径【两】新
│   build-in-conversation   在对话里搭本体：模板、取样、选择题定口径、基准问题【人】新
│   types-properties        对象类型与属性【两】新
│   relationships           关系与业务地图（含 40+ 类型时怎么看）【两】新
│   define-metric           定义指标口径【两】扩
│   constraints-guidance    验证规则与 AI 指令【两】新
│   actions                 动作：让 Kumi 改广告平台（确认、评审、自动执行上限）【两】新
│   segments-owners         分群、分组规则与负责人【人】新
│   objects-import          对象：查看、导出与上传表格导入（含个人信息同意）【人】新
│   publish-review          变更、评审、发布、版本与回滚【人】新
│   drift-improve           平台字段变化与改进建议：越用越懂【人】新
│   context-signals         背景信息与外部信号【两】新
│
├─ 连接  data/
│   connections-overview    连接与能力：系统集成、MCP、数据包、读与写（概念）【两】新
│   connect-in-conversation 在对话里连接：缺什么连什么【人】扩
│   meta                    连接 Meta 广告【人】扩
│   google-ads              连接 Google Ads【人】新
│   shopify                 连接 Shopify【人】扩
│   ga4                     连接 GA4【人】新
│   ptengine                连接 Ptengine【人】扩
│   other-platforms         接入其他平台与自建系统（系统集成：凭据、动作、试调用、发布、复制）【两】新
│   mcp-connections         接入 MCP 服务：认证、工具、确认方式与界面【两】新
│   write-permissions       开启写权限：让 Kumi 暂停广告、调预算【人】新
│
├─ 主动：今天、自动规则与自动化  today/
│   today                   首页「今天」【人】扩
│   rules                   用一句话建自动规则【人】扩
│   rule-responses          规则命中之后：通知、请 Agent 分析、准备动作、自动执行与撤回【人】新
│   automations             按时间的自动化：定时报告【人】新
│   manage-automations      管理自动化：运行身份、接管、暂停、额度【人】新
│   notifications           通知与「等你处理」【人】新
│
├─ 应用  apps/
│   what-are-apps           应用：把分析做成团队天天用的工具（概念）【两】扩
│   create-app              说一句话做出应用，或从模板、资产创建【人】新
│   iterate-versions        接着改应用、版本与回滚【人】新
│   use-install             打开、安装、授权与固定应用【人】新
│   app-settings            应用设置：谁能用、权限、嵌入、地址、模板、停用【人】新
│
├─ 能力：技能、Agent、记忆与界面  skills/ agents/ memory/ ui/
│   skills/what-are-skills  技能：把方法存下来（概念）【两】扩（由 apps/skills 迁来）
│   skills/use-skills       使用、上传技能与填写环境变量【人】新
│   agents/what-are-agents  专用 Agent：什么时候需要，以及在会话里 @ 它【两】新
│   agents/create-agent     让 Kumi 建 Agent，以及编辑范围、能力和运行参数【人】新
│   agents/quality          质量与评估：评估集、自动评估、通过率【人】新
│   memory/memory           记忆与团队说明：「关于你」、团队记忆、团队说明【两】新
│   ui/ui-config            界面也是资产：调侧栏与「今天」【人】扩（由 team/layout 迁来）
│
├─ 团队与账户  team/ account/
│   team/roles              角色与权限一览（概念）【两】新
│   team/invite-roles       邀请成员【人】扩
│   team/members-manage     改角色、移除成员与交接、转让所有者【人】新
│   team/kumi-settings      「Kumi 助手」设置：团队说明、确认方式、委派、并行、可用能力、时区【人】新
│   team/model-connections  模型连接：Kumi 模型与自带 Key【人】新
│   team/audit-data         操作审计、数据与存储、删除工作空间【人】新
│   team/sharing-publish    公开链接与应用发布开关【人】新
│   account/plans-billing   套餐、积分、席位与账单【人】扩
│   account/usage           用量：按来源、成员、Agent、模型拆分【人】新
│   account/profile         账号、语言、邮件提醒与多个工作空间【人】新
│   account/privacy-security 数据安全与隐私：加密、打码、外部内容只当资料【两】新
│
├─ 故障排查  troubleshoot/
│   index                   按症状找【两】新
│   answers                 数字不对、没取全、两个人算得不一样【两】新
│   connections             连不上、授权过期、看不到数据【两】新
│   confirm-runs            确认卡过期、运行停住、结果未知、排队【两】新
│   automations             自动化没跑、规则没提醒、被暂停【两】新
│   apps-skills             应用建不了或打不开、技能脚本报错、缺环境变量【两】新
│   plans-limits            积分用完、到了套餐上限、席位不够【两】新
│   access                  看不到、不能编辑、邀请链接失效、登录问题【两】新
│
├─ 开发者  dev/
│   （概念）overview              用开发者能力扩展 Kumi：MCP / API / 技能 / 应用【两】扩
│   （概念）agent-readable        给 Agent 读的帮助站：llms.txt、Markdown、JSON 参考【Agent】新
│   （快速开始）mcp-connect       在你的 AI 助手里接入 Kumi（按客户端）【两】扩
│   （指南）mcp-concepts          Kumi MCP 怎么工作：口径工具、委派、确认通道、权限【两】新
│   （指南）mcp-manage            授权、权限范围、断开与所有者设置【两】新
│   （指南）api-guide             用 API Key 调用 Kumi：运行、事件流、确认、幂等【两】新
│   （快速开始）skill-quickstart  10 分钟写一个带脚本的技能【两】扩
│   （指南）skill-debug           技能调试与常见报错【两】新
│   （快速开始）app-quickstart    写一个读本体、带写工具的应用【两】新
│   （指南）app-sdk               应用 SDK：用户、数据表、资产、本体、集成、Agent【两】新
│   （指南）ontology-format       本体定义的导出、修改与导入【两】新
│   （参考）ref/mcp-tools         MCP 工具参考【Agent】生
│   （参考）ref/mcp-resources     MCP 资源、技能与 prompts 参考【Agent】生
│   （参考）ref/oauth             OAuth 与发现端点参考【Agent】生
│   （参考）ref/rest              REST API 参考（对外接口，OpenAPI）【Agent】生
│   （参考）ref/skill-format      技能包格式与 metadata.env【两】生（替代 dev/skill-reference）
│   （参考）ref/app-manifest      kumi-app.json 与权限范围【两】生
│   （参考）ref/cards             卡片 JSON（给技能与应用作者）【Agent】生
│   （参考）ref/integration       系统集成定义【Agent】生
│   （参考）ref/ontology-schema   本体定义 kumi.ontology/1【Agent】生
│   （参考）ref/errors            错误码【两】生（替代 dev/errors-limits 的错误部分）
│   （参考）ref/limits            限额与配额【两】生（替代 dev/errors-limits 的限额部分）
│   （配方）recipes/read          配方：查数、解释与委派（11 个）【Agent】新
│   （配方）recipes/write         配方：盯盘、自动化与写操作确认（9 个）【Agent】新
│   （配方）recipes/build         配方：REST API 与扩展 Kumi（10 个）【Agent】新
│
├─ glossary   术语表（三语对照）【两】新
└─ changelog  更新日志【两】扩
```

**页数**：
- 中文手写 118 篇（其中 3 篇配方页共含 30 个配方，每个配方一个锚点）。
- 生成参考 11 篇（每篇有手写导言）。
- 合计 **129 篇**，约是第一版的 4.4 倍。
- 英日照同一结构翻译，全站约 387 页。

**旧地址重定向**（在 `astro.config.mjs` 的 `redirects` 里配，三种语言都配）：

| 旧地址 | 新地址 |
|---|---|
| `start/how-kumi-works` | `philosophy/everything-is-an-asset` |
| `ask/library` | `assets/library` |
| `apps/apps` | `apps/what-are-apps` |
| `apps/skills` | `skills/what-are-skills` |
| `team/layout` | `ui/ui-config` |
| `account/plans-credits` | `account/plans-billing` |
| `dev/skill-reference` | `dev/ref/skill-format` |
| `dev/errors-limits` | `dev/ref/errors` |

### 1.4 首页（重写）

第一屏：
- 主张一句：「说一句话，Kumi 就把算对的答案和下一步摆到你面前——你只需要点头，或者改一处。」
- 闭环图：构建 → 组合 → 上下文 → 更好地构建。图上四个节点分别链到 `say-it`、`scenarios/overview`、`assets-as-context`、`everything-is-an-asset`。
- 搜索框与「问 Kumi」。
- 主按钮「5 分钟拿到第一个答案」。

往下依次是：
- **按角色**：营销 / 运营 / 管理者 / 开发者与 Agent。
- **从场景开始**：8 张卡，每张写「用到哪些资产」。
- **资产一览**：每类资产一张卡，写一句话说明和「说一句就能建」的例句。
- **最近更新**：3 条。
- **给 Agent 的入口**：llms.txt、MCP 工具参考、OpenAPI。

字数：首页正文 ≥ 600 字（第一版只有 172 字）。

---

## 2. Kumi 的理念体系

结构：1 条总纲 + 10 条展开，每条一篇理念页（`philosophy/`）。总纲讲「一切都是资产」和闭环；展开分三组，挂在闭环的不同环节上：
- 展开 1–4 讲**怎么构建资产**：AI 做事、人把关、先答后建。
- 展开 5–7 讲**资产为什么可信、可组合**：口径、可追溯、同一道闸。
- 展开 8–10 讲**资产怎么反过来服务你**：主动、上下文、权限与开放。

每篇理念页里，「是什么 → 为什么 → 怎么做」体现为三个自然段落：主张与场景 → 传统做法的问题与 Kumi 的回答 → 在产品里的样子与延伸阅读。

**语气**：营销场景、AI native。不和其他 AI 产品对比，不写底层供应商名。例子一律用营销人的真实问题（ROAS、退货率、主推缺货、周报）。

---

### 总纲 · `philosophy/everything-is-an-asset` 一切都是资产

- **一句话主张**：你和 Kumi 一起做出的每样东西都是资产，可以留下、组合、分享，并且让 Kumi 下一次做得更好。这些东西包括：一个答案、一份周报、一套口径、一条盯盘规则、一个看板、一种做法。
- **为什么**：
  - 传统工具里，分析做完就散了。数字在聊天记录里，口径在某人的表格里，规则在某人的脑子里，看板是另一个系统。下一次还得从头再来，团队之间对不上。
  - AI 让「做出来」变得很便宜。真正稀缺的是**留下来并且能复用**。只有把产出变成资产，AI 的每一次工作才会累积，而不是一次性的。
- **在产品里体现在哪里**：
  - 资产库收着十几类资产：目录、页面、文件、应用、存下来的消息、数据表、会话、Agent、技能、系统集成、模型连接、记忆、本体、自动化、评审单、界面。
  - 所有资产共用一套权限、版本、回收站和分享（`server/assets/acl.ts`）。
  - 卡片和回答可以「存到资产库」。界面本身也是资产（「界面」资产可以对比、回退、分享）。
  - 本体和自动化是动态资产：本体会实时取数，自动化会按时运行。
  - 资产又被 Kumi 当作上下文：本体给口径、记忆给偏好、资产库给过往结论、技能给方法。
- **四类资产**（页面里用一张表）：

  | 类 | 例子 | 特点 |
  |---|---|---|
  | 静态 | 页面、报告、文件、数据表、存下来的答案与卡片、会话 | 记录结论 |
  | 动态 | 本体（对象、指标口径、背景信息）、自动规则、自动化 | 实时取数、按条件或时间自己运转 |
  | 应用 | 看板、表单、审批流、周报生成器 | 团队天天用的工具 |
  | 能力 | 连接（系统集成、MCP、模型连接）、技能、Agent、记忆、界面配置 | 决定 Kumi 能做什么、怎么做 |

- **闭环**（页面主图）：用 AI 构建资产 → 资产组合成场景 → 资产为 AI 提供上下文 → AI 更好地构建下一个资产。用一个贯穿全页的故事讲完一圈：
  1. 投放负责人第一天接上 Meta，得到默认口径的本体。
  2. 问出第一个 ROAS。
  3. 把「ROAS 连续 3 天低于 1.5 就提醒我」变成自动规则。
  4. 把每周复盘变成自动化。
  5. 做一个看板应用。
  6. 一个月后问「为什么这周 ROAS 掉了」，Kumi 用上了团队的口径、本月主推的背景、上次复盘的结论。
- **反例 / 和传统做法的区别**：
  - BI 先建模、建报表，再给人看。Kumi 先答，答的过程中把资产建出来。
  - 聊天式问答：答完就没了，下次还要重新解释业务。Kumi 的答案可以存成资产，口径与偏好会被记住。
  - 项目制实施：几个月才能用。Kumi 第一天就能用，资产随用随长。
- **对应页面**：
  - 首页、`assets/what-are-assets`、`scenarios/overview`。
  - 每个资产分区的概念页。
  - `philosophy/assets-as-context`。

---

### 展开 1 · `philosophy/say-it` 说一句话，Kumi 做出来

- **主张**：每件事都能用一句话开始。不用先学概念、先填表、先找菜单；搭本体、接数据、做应用、建规则，都由 Kumi 在对话里完成。
- **为什么**：
  - 营销人的时间应该花在判断上，不是花在学工具上。
  - 设置页和表单要求人先懂系统的结构；一句话要求的只是你知道自己要什么。
  - 资产要能便宜地被构建出来，闭环才会转起来。
- **在产品里体现在哪里**：
  - 首页输入框，以及「+」菜单：上传附件、引用资产、接入数据、使用技能或模板、请其他 Agent 回答。
  - 「+」→「创建」→「让 Kumi 搭」：新建本体 / 应用 / 技能 / Agent、接入 MCP。
  - 不选也行：说出意图，Kumi 就进入对应的搭建，页头显示进度。
  - 各页面的新建按钮都回到对话，例如「让 Kumi 新建」「接入数据」；系统集成没有表单式新建。
  - 自动化、自动规则、界面配置、Agent 都由一句话加一张确认卡建出来。
  - 审查清单第 1 条：「这一页要做的事，能不能对 Kumi 说一句话就开始」。
- **反例 / 区别**：
  - 先选一个机器人或模板再开始。
  - 「手动添加」表单和对话两套流程并存。
  - 空状态先给一大段概念解释。
- **页面要点**：
  - 页面是「看结果、管东西」的地方，不是另一套做事流程。
  - 列出 6 句可以直接说的话，每句对应一种资产。
  - 讲清什么时候仍然要动手：填凭据、授权、选账户。
- **对应页面**：`ask/composer`、`ontology/build-in-conversation`、`data/connect-in-conversation`、`apps/create-app`、`today/rules`、`ui/ui-config`。

---

### 展开 2 · `philosophy/you-decide` 人只负责卡点和确认

- **主张**：Kumi 取数、计算、起草、执行；人只做 AI 做不了的事：定口径、确认写操作、填凭据或授权、评审结论、拍板。
- **为什么**：
  - 人的注意力是最贵的资源。
  - 让人盯进度、搬数据、写 SQL，是浪费。
  - 让 AI 不经确认就改预算，是冒险。
  - 正确的分工是把人放在真正有后果、需要判断的那几个点上。
- **在产品里体现在哪里**：
  - **提问卡**：信息不全时用表单问，预填最有把握的值。有多种口径时先问你按哪个，不替你选。
  - **确认卡**：写外部系统、改本体、发邮件之前。
  - **上手**：只让你做「只有人能做的几步」：确认建集成、填凭据或授权。
  - **评审单**：口径改动要评审。
  - **「等你处理」**：只在有事时出现。
  - **「我替你做了这些选择」**：Kumi 做了选择时摆出来，点「改」重算。
- **Kumi 做什么 / 你做什么**（页面主表）：

  | 场景 | Kumi 做 | 你做 |
  |---|---|---|
  | 问数 | 认出指标、时间、口径，取数，算，出卡片 | 歧义时选一个口径 |
  | 接数据 | 找到平台、起草集成、试调用 | 授权或填凭据、选广告账户 |
  | 搭本体 | 盘点、取样、套数据包、出选择题 | 选口径、发布 |
  | 改投放 | 准备好要改的对象和参数，列出影响面 | 点允许、改一个数，或拒绝 |
  | 盯盘 | 每天检查，命中就分析、准备动作 | 看一眼，决定做不做 |

- **反例 / 区别**：
  - 只给建议、剩下的让你自己去做的助手。
  - 全自动、事后才告诉你的脚本。
  - 每件小事都要确认的流程，也就是确认疲劳。
- **对应页面**：`ask/confirm-cards`、`ask/how-calculated`、`ask/reviews`、`today/notifications`、`start/first-answer`。

---

### 展开 3 · `philosophy/answer-first` 先答后建

- **主张**：不让你先配置再使用。你问一个问题，缺什么 Kumi 就在这个对话里补什么，然后把问题答完；补上的东西顺手成为资产。
- **为什么**：
  - 实施期是最大的流失点。
  - 先看到用自己数据算出的第一个数，人才知道这个工具值不值得投入。
  - 默认口径是起点，不是终点；之后照常改，照常评审。
- **在产品里体现在哪里**：
  - 问「昨天 Meta 广告花了多少」而平台还没接时，Kumi 不反问，直接在会话里开始接。
  - 接好后回到原问题答完，同时按数据包的默认口径发布公共本体。
  - 首页出第一个真实的数、几个接着问的问题、一条口径提示（「看看」「确认」）。
  - 多个广告账户时只让你选一次。时区取创建者的，币种取平台返回的。
  - 上手会话「开始使用 Kumi」当场给出第一个答案。
- **反例 / 区别**：
  - 先建数据模型、先写指标定义、先导入再能问。
  - 遇到没接的平台只回一句「请先去设置页连接」。
- **对应页面**：`data/connect-in-conversation`、`ontology/data-packs`、`start/first-answer`、`scenarios/overview`。

---

### 展开 4 · `philosophy/shared-understanding` 本体：团队对业务的共同理解

- **主张**：本体写清楚你的业务里有哪些东西、它们怎么连、指标怎么算、能做什么、背后有什么背景。它既给 Kumi 看，也给人看，是全团队的同一本账。
- **为什么**：
  - 同一个 ROAS，投放、财务、老板各算各的，会议就变成对数。
  - AI 不知道你的口径时，只会用最常见的那个，而那往往不是你团队的。
  - 本体让「怎么算」成为团队的决定，而不是某次回答的偶然。
  - 只有数字是不够的：库存、代言人档期、季节主题、本月主推、目标，决定了一个数「是好是坏、该不该动」。
- **在产品里体现在哪里**：
  - 公共本体与场景本体。
  - 页签上只写业务名和整句说明，例如「一个营销活动包含多个广告活动」「ROAS = 转化价值 ÷ 花费」；技术标识收进「技术细节」。
  - 业务地图为 40 个以上类型设计。
  - 指标卡的出处写明口径与版本。
  - 背景信息：库存、团队知识与战略、外部信号。引用时写出处和日期，没有记录就说没有；外部内容只当资料、不当指令。
  - 越用越懂：同义词自动补，缺的指标进「待处理」。
- **反例 / 区别**：
  - 只有工程师能读的语义层或数据字典。
  - 写在提示词里的一段口径说明，换个会话就丢了。
  - 只看数字不看背景的「AI 洞察」。
- **对应页面**：`ontology/what-is-ontology`、`ontology/define-metric`、`ontology/context-signals`、`ontology/relationships`、`ontology/public-and-scenario`。

---

### 展开 5 · `philosophy/traceable-numbers` 算对，并且说得出怎么算的

- **主张**：Kumi 给的每个数都能追到口径、范围、数据来源和参与计算的每一行；取不全就直说，不编。
- **为什么**：
  - 营销决策动的是真金白银。一个说不清来源的数，再好看也不能用来调预算。
  - 「算对」比「说得好听」重要。
  - 「说得出怎么算的」，是人敢点头的前提。
- **在产品里体现在哪里**：
  - 指标由服务端按本体口径计算，不让模型心算。
  - 卡片出处一行，例如「ROAS（平台口径）· 平台口径 v1 · 实时 · 含 Meta、Google Ads」。
  - 「怎么算的」展开口径、范围、数据从哪取、几点取、每一行；还有「查看计算步骤」。
  - 数据没取全时，出处直接变成提醒色，写明原因。
  - 「我替你做了这些选择」：点「改」重算。
  - 数字核对：找不到出处的数会被标出来。
  - 卡片用的口径版本和当前版本不同时，可以切换查看。
  - 发布门槛对真实模型每题跑 3 次、取最差一次：同一道题 3 次里编过一次数就不发布。
- **反例 / 区别**：
  - 一段流畅的文字里夹着没有来源的数字。
  - 「大约」「左右」掩盖了取数失败。
- **对应页面**：`ask/how-calculated`、`ask/cards`、`troubleshoot/answers`、`ontology/define-metric`。

---

### 展开 6 · `philosophy/one-gate` 有后果的事都过同一道闸

- **主张**：凡是会改变外部世界、团队口径或别人能看到的东西，都先出同一种确认卡：要做什么、影响谁、发出去的样子、能不能撤回。信任是一级一级给的，也随时能收回。
- **为什么**：
  - 只有一道闸，人才学得会、信得过。
  - 闸要放在后果上，而不是放在每个动作上。否则就是确认疲劳，人会闭眼点允许。
  - 批得越多，越该少问；但出过一次错就该收紧。
- **在产品里体现在哪里**：
  - 确认卡：允许执行 / 修改后执行 / 拒绝（可附理由）。卡上写过期时间，过期就写「确认已过期……没有执行」并给「重新发起」。
  - 一次改多个只确认一次。不满足条件的跳过并写明；平台写操作不重试；说清成了几个、哪些没成。
  - 「以后自动执行」只对你自己发起的同类操作生效。所有者设默认确认方式和上限，可以关掉「允许成员设置自动执行」。
  - 团队记忆的改动、读过外部内容之后写记忆、技能脚本第一次拿环境变量，都一律确认。
  - 带自动执行的规则 90 天到期；撤回会生成一张反向动作的确认卡。
  - 外部 AI 客户端也过同一道闸：写操作只生成确认请求，AI 自己批不了；高风险操作只能在 Kumi 的确认页上勾「我已核对」再允许。
  - 所有写操作与自动执行都记审计。
- **反例 / 区别**：
  - 设置页里一个开关代替确认。
  - 每件小事都弹窗。
  - 一次授权永久有效。
- **对应页面**：`ask/confirm-cards`、`data/write-permissions`、`ontology/actions`、`today/rule-responses`、`team/kumi-settings`、`dev/mcp-concepts`、`team/audit-data`。

---

### 展开 7 · `philosophy/proactive` 不用你来问：主动的「今天」与自动化

- **主张**：Kumi 每天替你先看一遍，只把真正值得看的 3 件事放到首页；该盯的交给自动规则，该定期做的交给自动化。
- **为什么**：
  - 看板要人去看，而人不会每天去看。
  - 让 AI 自己找话题，又会制造噪声。
  - 所以「今天」只来自确定的检测：规则提醒、关键指标的显著变化、目标进度、主推缺货、等你处理的事、停了的自动化、要重新授权的连接。
  - 「今天」按固定规则排序；一类提醒连续没人点就会降频。
- **在产品里体现在哪里**：
  - 首页「今天」最多 3 条，每条一句结论、一行出处、一两个按钮。「看看」用同一份数，不重算；「准备暂停」直接出确认卡。
  - 每天 08:00（工作空间时区）全量检测，每个整点增量检测。
  - 每条可以「今天先不看」「不再提醒这类」。
  - 自动规则：命中后通知、请 Agent 分析、准备动作、自动执行，由轻到重。
  - 自动化：按时间运行，以创建者身份、按他当时的权限运行。要改投放时停下来等确认。
- **反例 / 区别**：
  - 每天推几十条「AI 发现」。
  - 要人每天打开的看板。
  - 静默失败的定时任务。
- **对应页面**：`today/today`、`today/rules`、`today/rule-responses`、`today/automations`、`scenarios/daily-ad-watch`。

---

### 展开 8 · `philosophy/assets-as-context` 资产就是上下文：越用越懂你

- **主张**：你留下的资产就是 Kumi 的上下文。口径来自本体，偏好来自记忆，过往结论来自资产库，做法来自技能，团队的规矩来自团队说明。所以用得越久，回答越准、越像你团队的人。
- **为什么**：
  - 通用 AI 不了解你的生意，每次都要你重新解释。
  - 把上下文沉淀在可见、可改、可删的资产里，比藏在模型里更可控，也更能在团队里共享。
- **在产品里体现在哪里**：
  - **本体**：发布后，任何会话都按同一套口径回答。
  - **记忆**：对话结束 30 分钟后，Kumi 整理「关于你」（角色、在做的项目、偏好）与对话摘要。也可以说「记住……」「忘掉……」。只有自己看得到，能看能删。
  - **团队说明与团队记忆**。
  - **@ 引用资产**：Kumi 按意图检索工作空间资产。
  - **技能**：方法与脚本。
  - **改进建议与同义词**：越用越懂。
  - **回答下方的来源行**：用了公共本体或场景本体、查询了数据、用了记忆。
- **反例 / 区别**：
  - 黑箱式的「AI 会学习」：看不到它记住了什么，也删不掉。
  - 每个会话从零开始。
- **对应页面**：`memory/memory`、`assets/library`、`skills/what-are-skills`、`ontology/drift-improve`、`team/kumi-settings`。

---

### 展开 9 · `philosophy/your-permissions` 一个 Kumi，按你的权限做事

- **主张**：每个工作空间只有一个主助手 Kumi。它用你有权限的全部本体、资产、连接和技能，不用先绑定；你不能做的，它也不能替你做。
- **为什么**：
  - 让用户先挑机器人、先给机器人配能力，是把系统的结构转嫁给人。
  - 权限是团队治理的根基，AI 不能成为绕过权限的后门。
- **在产品里体现在哪里**：
  - 首页和新会话直接对 Kumi 说话。
  - 专用 Agent 退居为「有固定范围、权限和指令的专用 Agent」，主要给自动规则、应用和团队流程用。
  - 四种角色：所有者、编辑者、成员、查看者。资产有可见性与授权，目录授权会继承。
  - 自动化与规则以一个人的身份、按他当时的权限运行。别人改了就换成改的人的身份；创建者离开就暂停。
  - 外部客户端的有效权限 = 成员角色与授权范围中较小的那个。
  - 所有者能关掉 Kumi 的某个连接或技能。
- **反例 / 区别**：
  - 机器人用一个超级账号，谁问都能查到全部数据。
  - 先建 Agent 才能开始工作。
- **对应页面**：`team/roles`、`assets/share-permissions`、`agents/what-are-agents`、`today/manage-automations`、`team/kumi-settings`。

---

### 展开 10 · `philosophy/same-kumi-everywhere` 在哪里用都是同一个 Kumi

- **主张**：在 Kumi 里、在应用里、在你常用的 AI 工具里、在你自己的系统里，用的是同一套口径、同一道确认闸、同一份审计。
- **为什么**：
  - 营销人已经在用各种 AI 工具，不该为了用上团队的口径而换工具。
  - 能力开放不能带来口径分叉和安全缺口。
- **在产品里体现在哪里**：
  - **Kumi MCP 服务**：OAuth 同意页上选工作空间和权限，只能授出自己本来就有的权限。工具按 Kumi 的口径在服务端算；写操作必须确认；连接在「已连接的外部应用」里随时断开。
  - **API Key**：可限定 Agent、角色、有效期，支持幂等。
  - **应用 SDK**：读本体与 Kumi 同一口径，写操作弹同一张确认卡。
  - **技能**：Agent Skills 规范。
- **反例 / 区别**：
  - 导出一份数据给别的工具，口径就此分叉。
  - 外部接入绕过确认。
- **对应页面**：`dev/overview`、`dev/mcp-connect`、`dev/mcp-concepts`、`dev/api-guide`、`apps/what-are-apps`、`scenarios/from-your-ai-tool`。

---

**理念页统一的写作要求**（细则见 §4）：
- 每篇讲一个贯穿全文的营销故事，人物和数字前后一致。可以复用同一个演示工作空间：比如一家 DTC 跑鞋品牌，主推款「银灰跑鞋」，投 Meta 与 Google Ads，用 Shopify 卖货。
- 每篇至少 1 张截图或示意图。
- 结尾有「延伸阅读」，至少 4 个操作页链接。

---

## 3. 覆盖矩阵

### 3.1 怎么读

- **按资产类型组织**（呼应总纲）。每类资产先写一张「四问卡」：
  1. 它是什么？
  2. 怎么用 AI 构建（一句话怎么说）？
  3. 怎么组合进场景？
  4. 怎么为 AI 提供上下文？
- 然后是这类资产下的能力行。每行能力映射到四种页面：
  - **概念**
  - **操作**
  - **参考**：手写或生成
  - **排查**：故障排查页里的对应症状
- **状态**：
  - 「有·扩」= 第一版有页面，但要扩写或重写。第一版没有一篇达到第二版的深度标准，所以没有「已有·不动」。
  - 「缺」= 新写。
  - 「生」= 从代码生成。
  - 「—」= 这一格不需要页面。
- **读者**：人 / Agent / 两（两者）。
- **代码依据**：写作包按这一列去核对。路径相对仓库根目录。
- 落地时，把这张表转成 `help/coverage.yaml`（§5.5）：每行一个能力 ID，列出覆盖它的页面，由检查脚本校验。

### 3.2 资产类型一：会话与答案（静态）

**四问卡**
1. 一次对话、一个回答、一张卡片，都是可以留下的结论。
2. 直接问。
3. 答案和卡片是场景的「结果层」：复盘结论、名单表、预览。
4. 存下来的消息与会话是「过往结论」；会话摘要会进记忆。

| ID | 能力 | 概念 | 操作 | 参考 | 排查 | 读者 | 状态 | 代码依据 |
|---|---|---|---|---|---|---|---|---|
| C01 | 一句话问数、快速回答（单指标先出数） | ask/conversations | ask/ask-data | — | troubleshoot/answers | 两 | 有·扩 | `server/engine/fast-answer*`、README 2.3 |
| C02 | 工作卡片与最终回答、实时进度（「正在从 Meta 取数 · 3/8」） | ask/conversations | ask/running | — | troubleshoot/confirm-runs | 人 | 缺 | `features/conversation/WorkCard.tsx`、`LiveStrip.tsx` |
| C03 | 「怎么算的」、口径版本切换、计算步骤 | philosophy/traceable-numbers | ask/how-calculated | dev/ref/cards | troubleshoot/answers | 两 | 缺 | `features/cards/ExplainPanel.tsx`、`SourceMetricDrawer.tsx`、`docs/CARDS.md` §3 |
| C04 | 「我替你做了这些选择」与改了重算 | philosophy/you-decide | ask/how-calculated | — | troubleshoot/answers | 人 | 缺 | `Assumptions.tsx` |
| C05 | 数字核对、没取全提示 | philosophy/traceable-numbers | ask/how-calculated | dev/ref/cards | troubleshoot/answers | 两 | 缺 | `CardView.tsx`、`docs/CARDS.md` §3 |
| C06 | 交互卡片：kpi、chart、table、compare、diff、timeline、checklist、email、google_ad、meta_ad、channel_post | ask/cards | ask/cards | dev/ref/cards | — | 两 | 缺 | `shared/cards/*`、`features/cards/*` |
| C07 | 卡片分享图（分享预览，数据层隐去敏感信息） | ask/cards | ask/cards | — | — | 人 | 缺 | 信任设计 §三、`/sessions/:id/card-image` |
| C08 | 输入框「+」菜单、@ 引用资产、/ 技能与模板 | philosophy/say-it | ask/composer | — | — | 人 | 缺 | `Composer.tsx` 670–760 行 |
| C09 | 思考等级、会话确认方式、发送键 | ask/composer | ask/composer | — | — | 人 | 缺 | `ComposerSettings`、`composerMode.ts` |
| C10 | 附件：每条最多 8 个、单个 20 MB、合计 40 MB；表格精确引用到格 | ask/attachments | ask/attachments | dev/ref/limits | troubleshoot/apps-skills（上传类症状放 access 也可，写作时定一处） | 人 | 缺 | `server/engine/uploads.ts` |
| C11 | 个人信息打码（列名、判定、格式三路） | account/privacy-security | ask/attachments | — | — | 两 | 缺 | `uploads.ts` 404–460 行、`shared/pii-*.ts` |
| C12 | 插话、排队、下一轮再问、停止、继续 | ask/conversations | ask/running | — | troubleshoot/confirm-runs | 人 | 缺 | `QueuePanel.tsx` |
| C13 | 编辑重发、重新生成、分支 | ask/conversations | ask/running | — | — | 人 | 缺 | `Messages.tsx` |
| C14 | 并行子任务（并行数设置） | ask/conversations | ask/running | dev/ref/limits | — | 人 | 缺 | `server/engine/subtasks.ts` |
| C15 | 确认卡（允许 / 修改后执行 / 拒绝、过期、批量、以后自动执行） | philosophy/one-gate | ask/confirm-cards | — | troubleshoot/confirm-runs | 两 | 有·扩 | `ApprovalCard.tsx`、`docs/CARDS.md` §5 |
| C16 | 提问卡（全部按推荐、跳过） | philosophy/you-decide | ask/confirm-cards | — | — | 人 | 缺 | `cards/QuestionCard.tsx`、`docs/CARDS.md` §6 |
| C17 | 评审单（发起、逐项通过 / 退回、结论写回） | ask/reviews | ask/reviews | — | — | 人 | 缺 | `features/reviews/*` |
| C18 | 会话管理：重命名、导出、归档、回收站、全部会话页的筛选 | ask/conversations | ask/conversations | — | — | 人 | 缺 | `sessionActions.tsx`、`SessionsPage.tsx` |
| C19 | 查看运行追踪 | ask/conversations | ask/running | — | troubleshoot/confirm-runs | 人 | 缺 | `RunTrace.tsx` |
| C20 | 会话内提示条：连接、写权限、技能环境变量、MCP 连不上、积分用完 | ask/conversations | 分别在 data/*、skills/use-skills、account/plans-billing | — | 对应排查页 | 人 | 缺 | `ConnectOfferBar.tsx`、`WriteGapBar.tsx`、`SkillEnvBar.tsx`、`McpNoticeLine.tsx`、`CreditsBar.tsx` |
| C21 | 回复语言（跟随提问语言） | ask/conversations | account/profile | — | — | 人 | 缺 | `docs/CARDS.md` §9 |

### 3.3 资产类型二：页面、文件与数据表（静态）

**四问卡**
1. 报告、HTML 页面、上传的文件、数据表。
2. 说「把这次复盘做成一页报告存起来」。
3. 场景的结果层与输入层，例如周报页面、团队维护的表。
4. 资产库是「过往结论」，@ 引用后 Kumi 按意图检索。

| ID | 能力 | 概念 | 操作 | 参考 | 排查 | 读者 | 状态 | 代码依据 |
|---|---|---|---|---|---|---|---|---|
| L01 | 资产库：范围、类型、排序、目录、搜索正文 | assets/what-are-assets | assets/library | — | troubleshoot/access | 人 | 有·扩 | `features/assets/AssetsPage.tsx`、`library.ts` |
| L02 | 存到资产库：新建，或更新为已有资产的新版本 | assets/what-are-assets | assets/save-answers | — | — | 人 | 有·扩 | `SaveArtifactDialog.tsx` |
| L03 | 页面与文件预览、版本、PDF、项目包「启动预览」 | assets/what-are-assets | assets/library | — | — | 人 | 缺 | `AssetDetailPage.tsx`、`FileAsset.tsx` |
| L04 | 数据表：筛选、增删改行、导出 CSV | assets/what-are-assets | assets/library | dev/app-sdk | — | 人 | 缺 | `TableGrid.tsx` |
| L05 | 回收站 30 天、恢复、彻底删除 | assets/what-are-assets | assets/library | — | troubleshoot/access | 人 | 有·扩 | `assets/api.ts` |
| L06 | 分享：可查看 / 可编辑 / 可管理、跟随目录、移动时权限变化 | philosophy/your-permissions | assets/share-permissions | — | troubleshoot/access | 人 | 缺 | `ShareDialog.tsx`、`server/assets/acl.ts` |
| L07 | 工作空间链接与公开链接（7 / 30 / 90 天或不过期） | assets/share-permissions | assets/share-permissions | — | troubleshoot/access | 人 | 缺 | `PublicLinkPage.tsx`、`SharingPage.tsx` |
| L08 | 转移所有权、成员离开时交接 | assets/transfer | assets/transfer | — | — | 人 | 缺 | `TransferDialog.tsx`、`RemoveMemberDialog.tsx` |
| L09 | 发布为应用（从资产） | apps/what-are-apps | apps/create-app | — | — | 人 | 缺 | `AssetHeader.tsx` |

### 3.4 资产类型三：本体与指标口径（动态）

**四问卡**
1. 业务里有哪些东西、怎么连、怎么算、能做什么，并且会实时取数。
2. 说「帮我搭一个分析投放的本体」，或者接上平台就自动得到默认口径。
3. 每个场景的「口径层」。
4. 任何会话都按它回答，是最核心的上下文。

| ID | 能力 | 概念 | 操作 | 参考 | 排查 | 读者 | 状态 | 代码依据 |
|---|---|---|---|---|---|---|---|---|
| O01 | 本体总概念 | ontology/what-is-ontology | — | dev/ref/ontology-schema | — | 两 | 有·扩 | `shared/ontology/types.ts`、ARCHITECTURE「本体」 |
| O02 | 公共本体与场景本体、引用与扩展 | ontology/public-and-scenario | ontology/public-and-scenario | dev/ref/ontology-schema | — | 两 | 缺 | `OntologyPage.tsx`、`NewScenarioDialog.tsx` |
| O03 | 本体设置：来源参数、时区、币种、每周开始于 | ontology/public-and-scenario | ontology/public-and-scenario | — | troubleshoot/answers | 人 | 缺 | `OntologySettingsDrawer.tsx` |
| O04 | 平台数据包与默认口径（Meta、Google Ads、Shopify、GA4、Ptengine） | ontology/data-packs | ontology/data-packs | dev/ref/ontology-schema | — | 两 | 缺 | `server/ontology/packs/*`、ARCHITECTURE「默认本体」 |
| O05 | 在对话里搭本体：模板、取样、选择题、基准问题；营销起步模板 | philosophy/say-it | ontology/build-in-conversation | — | — | 人 | 缺 | `builder-tools.ts`、`TemplateDialog.tsx`、`server/ontology/templates/*` |
| O06 | 对象类型与属性：主键、时间属性、标题属性、同义词、来源 | ontology/types-properties | ontology/types-properties | dev/ref/ontology-schema | — | 两 | 缺 | `tabs/TypesTab.tsx` |
| O07 | 关系、业务地图、关系图 / 数据视图 / 表、大本体浏览 | ontology/relationships | ontology/relationships | dev/ref/ontology-schema | — | 两 | 缺 | `BusinessMap.tsx`、`tabs/LinksTab.tsx` |
| O08 | 指标口径：度量与指标、平台口径 / 自有口径、试算、版本 | philosophy/shared-understanding | ontology/define-metric | dev/ref/ontology-schema | troubleshoot/answers | 两 | 有·扩 | `MetricsTab.tsx`、`MetricDrawer.tsx` |
| O09 | 验证规则（拦下或只提醒）与 AI 指令 | ontology/constraints-guidance | ontology/constraints-guidance | dev/ref/ontology-schema | — | 两 | 缺 | `tabs/ConstraintsTab.tsx` |
| O10 | 动作：集成动作 / 内部动作、确认条件、评审条件、可自动执行 | philosophy/one-gate | ontology/actions | dev/ref/ontology-schema | troubleshoot/confirm-runs | 两 | 缺 | `tabs/ActionsTab.tsx`、`action-review.ts` |
| O11 | 分群、分组规则（开头是 / 正则）、负责人（认领 / 指定） | ontology/segments-owners | ontology/segments-owners | — | — | 人 | 缺 | `GroupingPanel.tsx`、ARCHITECTURE「分群」「负责人」 |
| O12 | 对象列表：实时 / 团队维护、筛选、导出、对象抽屉 | ontology/objects-import | ontology/objects-import | — | troubleshoot/answers | 人 | 缺 | `ObjectsTab.tsx`、`ObjectDrawer.tsx` |
| O13 | 上传文件导入（CSV / xlsx / JSON，20 MB，5,000 行）、小数点、个人信息同意 | ontology/objects-import | ontology/objects-import | dev/ref/limits | troubleshoot/answers | 人 | 缺 | `ImportDataDialog.tsx`、`ConsentsPanel.tsx` |
| O14 | 变更清单、评审、发布前检查、前后对比、版本历史、回滚、评审记录 | ontology/publish-review | ontology/publish-review | — | — | 人 | 缺 | `ChangesPanel.tsx`、`PublishDialog.tsx`、`VersionsDrawer.tsx` |
| O15 | 导入 / 导出定义（kumi.ontology/1） | ontology/publish-review | dev/ontology-format | dev/ref/ontology-schema | — | 两 | 缺 | `ImportDialog.tsx`、`/ontology/:id/export` |
| O16 | 检查平台字段变化、自动应用、撤销 | ontology/drift-improve | ontology/drift-improve | — | — | 人 | 缺 | `DriftPanel.tsx` |
| O17 | 改进建议、同义词自动补、缺口进「待处理」 | philosophy/assets-as-context | ontology/drift-improve | — | — | 人 | 缺 | ARCHITECTURE「改进建议」 |
| O18 | 背景信息：代言人、季节主题、本月主推、活动主推商品、目标与 KPI、策略、利润与成本、竞品、决策记录、新加一类 | philosophy/shared-understanding | ontology/context-signals | dev/ref/mcp-tools（kumi_find_context / kumi_record_context） | — | 两 | 缺 | `server/ontology/context/*` |
| O19 | 库存与主推缺货（接了 Shopify 时） | ontology/context-signals | scenarios/featured-stock | — | — | 人 | 缺 | ARCHITECTURE「背景信息与库存」 |
| O20 | 外部信号：天气、节假日、新闻热点、X | ontology/context-signals | ontology/context-signals | — | — | 人 | 缺 | `server/ontology/signals/*` |
| O21 | 本体转移所有权、删除与恢复公共本体 | ontology/public-and-scenario | ontology/publish-review | — | — | 人 | 缺 | `OntologyDetailPage.tsx` |
| O22 | 限定使用本体的 Agent | agents/what-are-agents | ontology/public-and-scenario | — | — | 人 | 缺 | `OverviewTab.tsx` |
| O23 | 套餐：场景本体数、对象数 / 关系数上限 | account/plans-billing | — | dev/ref/limits | troubleshoot/plans-limits | 人 | 缺 | `shared/billing/plans.ts` |

### 3.5 资产类型四：自动规则与自动化（动态）

**四问卡**
1. 会自己运转的资产：按条件盯着，按时间去做。
2. 说「ROAS 连续 3 天低于 1.5 就提醒我」「每周一 10 点把复盘发给我」。
3. 场景的「盯盘层」。
4. 运行结果写进会话和资产库，命中记录进「今天」。

| ID | 能力 | 概念 | 操作 | 参考 | 排查 | 读者 | 状态 | 代码依据 |
|---|---|---|---|---|---|---|---|---|
| R01 | 首页「今天」：6 个板块、最多 3 条、按钮、降频、设置 | philosophy/proactive | today/today | — | troubleshoot/automations | 人 | 有·扩 | `features/home/Today.tsx`、`server/today/` |
| R02 | 自动规则：一句话建、30 天试跑、检查频率 | philosophy/proactive | today/rules | dev/ref/mcp-tools（kumi_create_rule） | troubleshoot/automations | 两 | 有·扩 | `rule-tools.ts`、`shared/ontology/rules.ts` |
| R03 | 规则响应：通知、请 Agent 分析、准备动作、自动执行、撤回、90 天到期续期 | philosophy/one-gate | today/rule-responses | — | troubleshoot/automations | 人 | 缺 | `rule-respond.ts`、`RulesDrawer.tsx` |
| R04 | 按时间的自动化：每天 / 每周 / 每月、发给谁、存资产库、写操作停下等确认 | philosophy/proactive | today/automations | dev/ref/mcp-tools（kumi_create_automation） | troubleshoot/automations | 两 | 缺 | `server/automations/*`、`AutomationDetailPage.tsx` |
| R05 | 运行身份、改动后换身份、创建者离开后暂停、接管 | philosophy/your-permissions | today/manage-automations | — | troubleshoot/automations | 人 | 缺 | ARCHITECTURE「运行身份」、`RunAsNotice.tsx` |
| R06 | 立刻运行、暂停、恢复、错过补跑（6 小时内）、连续失败 3 次暂停 | today/automations | today/manage-automations | dev/ref/limits | troubleshoot/automations | 人 | 缺 | `server/automations/service.ts` |
| R07 | 额度：每天 50 次、最多 100 个、规则条数（按套餐） | — | today/manage-automations | dev/ref/limits | troubleshoot/plans-limits | 两 | 缺 | `.env.example`、`shared/billing/plans.ts` |
| R08 | 通知：类型、按钮（看看 / 静默 7 天 / 不再提醒我 / 续期）、全部标为已读；规则提醒每日邮件 | today/notifications | today/notifications | — | — | 人 | 缺 | `NotificationsPopover.tsx`、`notifications.ts` |
| R09 | 「等你处理」 | philosophy/you-decide | today/notifications | — | — | 人 | 缺 | `Sidebar.tsx` |

### 3.6 资产类型五：连接（能力）

**四问卡**
1. Kumi 能读写哪些系统：系统集成、MCP 连接、平台数据包；模型连接见 §3.10。
2. 说「接上 Meta」「接上 Ptengine」，或者问到没接的平台时自动开始接。
3. 场景的「数据层」与「执行层」。
4. 连接上的平台同时是本体的数据来源。

| ID | 能力 | 概念 | 操作 | 参考 | 排查 | 读者 | 状态 | 代码依据 |
|---|---|---|---|---|---|---|---|---|
| D01 | 连接与能力四个页签总览；读与写的区别 | data/connections-overview | — | — | — | 两 | 缺 | `features/connections/*` |
| D02 | 先接后答：在会话里接，答完原问题 | philosophy/answer-first | data/connect-in-conversation | — | troubleshoot/connections | 人 | 有·扩 | `ConnectOfferBar.tsx`、`IntegrationCard.tsx` |
| D03 | Meta 广告 | data/connections-overview | data/meta | — | troubleshoot/connections | 人 | 有·扩 | `packs/meta.ts`、`integration-creator/references/meta.md` |
| D04 | Google Ads | data/connections-overview | data/google-ads | — | troubleshoot/connections | 人 | 缺 | `packs/google-ads.ts`、`references/google.md` |
| D05 | Shopify | data/connections-overview | data/shopify | — | troubleshoot/connections | 人 | 有·扩 | `packs/shopify.ts` |
| D06 | GA4 | data/connections-overview | data/ga4 | — | troubleshoot/connections | 人 | 缺 | `packs/ga4.ts`、`references/ga4.md` |
| D07 | Ptengine（走 MCP） | data/connections-overview | data/ptengine | — | troubleshoot/connections | 人 | 有·扩 | `server/ontology/mcp-source.ts`、`mcp-creator/references/ptengine.md` |
| D08 | 其他平台：能被点名识别、没有数据包的平台（TikTok、LINE 広告等）与任意 HTTP API | data/connections-overview | data/other-platforms | dev/ref/integration | troubleshoot/connections | 两 | 缺 | `shared/platform-names.ts` |
| D09 | 系统集成：凭据方式（无 / 每人 / 共用）、六种认证、额外请求头、OAuth 设置、动作、试调用、历史、发布、复制、限定 Agent | data/connections-overview | data/other-platforms | dev/ref/integration | troubleshoot/connections | 两 | 缺 | `features/connections/integrations/*`、`server/integrations/schema.ts` |
| D10 | MCP 连接：Bearer / OAuth 2.1 / 无认证、工具勾选、按工具设确认方式、MCP 界面、版本回滚、健康提示 | data/connections-overview | data/mcp-connections | — | troubleshoot/connections | 两 | 缺 | `McpToolsPanel.tsx`、`server/mcp-health.ts` |
| D11 | 写权限：开启、标准写动作（Meta / Google Ads 的活动状态与预算）、套餐 `writeActions` | philosophy/one-gate | data/write-permissions | dev/ref/limits | troubleshoot/plans-limits | 人 | 缺 | `WriteGapBar.tsx`、`shared/ontology/standard-actions.ts` |
| D12 | 实时取数：分块并行、缓存 2 分钟、限流退避、取不全说明 | philosophy/traceable-numbers | ask/how-calculated | dev/ref/limits | troubleshoot/answers | 两 | 缺 | `server/ontology/live.ts`、`known-limitations.md`「本体实时取数」 |
| D13 | 授权过期：只在真的要用时提醒、重新授权 | data/connections-overview | data/mcp-connections、data/meta | — | troubleshoot/connections | 人 | 缺 | `McpNoticeLine.tsx` |
| D14 | 复制系统集成到其他工作空间 | data/other-platforms | data/other-platforms | — | — | 人 | 缺 | `CopyIntegrationDialog.tsx` |

### 3.7 资产类型六：应用（应用）

**四问卡**
1. 把分析做成团队天天用的工具，例如看板、表单、审批流。
2. 说「做一个看板：我负责的活动每周 ROAS，旁边能一键暂停」。
3. 场景的「工具层」。
4. 应用读本体时用同一口径；应用的数据表、工具也能给 Agent 用。

| ID | 能力 | 概念 | 操作 | 参考 | 排查 | 读者 | 状态 | 代码依据 |
|---|---|---|---|---|---|---|---|---|
| P01 | 应用是什么、全部应用页（探索 / 我的 / 已安装） | apps/what-are-apps | apps/use-install | — | — | 两 | 有·扩 | `ExplorePage.tsx`、`docs/APPS.md` |
| P02 | 新建：一句话、从模板（8 个示例）、从资产、修改已有；前置条件 | philosophy/say-it | apps/create-app | — | troubleshoot/apps-skills | 人 | 缺 | `CreateAppDialog.tsx`、`useBuildGate.tsx` |
| P03 | 接着改（E 键、菜单、⌘K）、版本与回滚 | apps/what-are-apps | apps/iterate-versions | — | — | 人 | 缺 | `AppItemMenu.tsx` |
| P04 | 安装同意、权限、选 Agent、固定、卸载、停用后重新启用 | philosophy/your-permissions | apps/use-install | dev/ref/app-manifest | troubleshoot/apps-skills | 人 | 缺 | `AppConsentView.tsx`、`AppPermissionsView.tsx` |
| P05 | 应用设置：谁能用、权限撤回、给 Agent 用的工具、嵌入、修改地址、存为团队模板、停用与删除 | apps/what-are-apps | apps/app-settings | — | — | 人 | 缺 | `settings/AppSettingsPage.tsx` |
| P06 | 应用嵌在会话里、侧边展开、外链询问、写操作确认 | apps/what-are-apps | apps/use-install | — | — | 人 | 缺 | `features/ui-host/*` |
| P07 | 上架商店（平台管理员） | — | —（不对外，界面只对平台管理员；文档不写） | — | — | — | — | `StorePage.tsx` |
| P08 | SDK、manifest、数据表、读本体、应用工具 | apps/what-are-apps | dev/app-quickstart、dev/app-sdk | dev/ref/app-manifest | troubleshoot/apps-skills | Agent | 缺 | `docs/APPS.md`、`server/engine/apps/manifest.ts` |
| P09 | 套餐：应用数、数据容量、行数 | account/plans-billing | — | dev/ref/limits | troubleshoot/plans-limits | 人 | 缺 | `shared/billing/plans.ts` |

### 3.8 资产类型七：技能（能力）

**四问卡**
1. 一种可复用的做法，可以带脚本和参考资料。
2. 说「把这套复盘做法存成技能」或「新建技能」，也可以上传。
3. 场景的「方法层」，例如一套周报模板、一种归因算法。
4. Kumi 在合适的时候加载它。

| ID | 能力 | 概念 | 操作 | 参考 | 排查 | 读者 | 状态 | 代码依据 |
|---|---|---|---|---|---|---|---|---|
| S01 | 技能是什么、什么时候用 | skills/what-are-skills | — | — | — | 两 | 有·扩 | `docs/ARCHITECTURE.md`「Agent Skills」 |
| S02 | 新建（交给 Kumi）、上传 SKILL.md / ZIP、下载示例、删除 | skills/what-are-skills | skills/use-skills | dev/ref/skill-format | troubleshoot/apps-skills | 两 | 缺 | `SkillUploadDialog.tsx`、`server/skills.ts` |
| S03 | 环境变量：共用 / 我自己的、缺了「填写」、第一次使用要确认 | skills/what-are-skills | skills/use-skills | dev/ref/skill-format | troubleshoot/apps-skills | 两 | 有·扩（第一版在开发者区） | `SkillEnvPanel.tsx`、`shared/skill-env.ts` |
| S04 | 在会话里用技能（/、+） | skills/what-are-skills | ask/composer | — | — | 人 | 缺 | `Composer.tsx` |
| S05 | 写技能：结构、scripts/、metadata.env、校验 | skills/what-are-skills | dev/skill-quickstart、dev/skill-debug | dev/ref/skill-format | troubleshoot/apps-skills | Agent | 有·扩 | `validate_skill.py`、`server/skills.ts` |
| S06 | 内置技能（卡片、应用制作等，用户不直接管理） | skills/what-are-skills | — | — | — | 两 | 缺（一段说明） | `server/engine/builtin-skills/*`、`docs/CARDS.md` §8 |

### 3.9 资产类型八：Agent、记忆与界面（能力）

**四问卡**
1. Agent 是固定范围的专用助手；记忆是关于你和团队的偏好；界面配置决定你每天看到什么。
2. 说「帮我建一个 Agent，专门分析……」「记住我只看日本市场」「自动化我天天看，放回侧栏」。
3. Agent 用在自动规则、应用和团队流程里；界面配置决定场景在首页怎么出场。
4. 记忆和团队说明就是直接的上下文。

| ID | 能力 | 概念 | 操作 | 参考 | 排查 | 读者 | 状态 | 代码依据 |
|---|---|---|---|---|---|---|---|---|
| A01 | 专用 Agent 与 Kumi 的区别；@ 请 Agent 回答 | agents/what-are-agents | agents/what-are-agents | — | — | 两 | 缺 | 单一主助手设计 §1、ARCHITECTURE「会话里 @ 点名 Agent」 |
| A02 | 让 Kumi 建 Agent；编辑页：基本 / 能力 / 高级 / 质量；开关；运行参数；试用；版本；发布 | agents/what-are-agents | agents/create-agent | — | — | 人 | 缺 | `features/agents/editor/*` |
| A03 | 质量：评估集、评估任务、自动评估抽样、通过率、评判模型；加入评估集 | agents/quality | agents/quality | dev/api-guide（evals 接口） | — | 两 | 缺 | `evals/EvalsPage.tsx`、`server/evals/routes.ts` |
| A04 | 个性化与记忆：参考已保存的记忆、参考聊天记录、「关于你」、导出、清空；所有者的全局开关 | philosophy/assets-as-context | memory/memory | — | — | 两 | 缺 | `PersonalizationPage.tsx`、`server/memory/*` |
| A05 | 团队说明（≤ 4,000 字）、团队记忆（改动要确认） | philosophy/assets-as-context | memory/memory、team/kumi-settings | — | — | 人 | 缺 | `TeamNoteCard.tsx`、`connections/memory/*` |
| A06 | 界面配置：侧栏最多 6 个、「今天」板块顺序、团队默认与个人、对比、回退、恢复默认、「用这份界面」 | philosophy/everything-is-an-asset | ui/ui-config | — | — | 人 | 有·扩 | `features/ui-config/*`、`shared/ui-config.ts` |

### 3.10 团队、治理与账户（围绕资产的规则，不是资产本身；模型连接是能力类资产，放这里讲）

| ID | 能力 | 概念 | 操作 | 参考 | 排查 | 读者 | 状态 | 代码依据 |
|---|---|---|---|---|---|---|---|---|
| T01 | 四种角色与权限对照 | team/roles | team/roles | dev/ref/rest（角色） | troubleshoot/access | 两 | 缺 | `src/app/permissions.ts`、`docs/API.md`「角色」 |
| T02 | 邀请成员：一次性链接、7 天有效、Kumi 不发邮件 | team/roles | team/invite-roles | — | troubleshoot/access | 人 | 有·扩 | `features/settings/members/*` |
| T03 | 改角色、席位、移除成员与交接、转让所有者 | team/roles | team/members-manage | — | troubleshoot/plans-limits | 人 | 缺 | `RemoveMemberDialog.tsx` |
| T04 | Kumi 助手设置：团队说明、团队记忆、默认模型、时区、可用连接与技能、权限与执行（确认方式、允许成员自动执行、运行代码、委派、运行上限、并行子任务）、我的自动执行操作 | philosophy/one-gate | team/kumi-settings | — | — | 人 | 缺 | `assistant/AssistantPage.tsx`、`PermissionsSection.tsx` |
| T05 | 模型连接：Kumi 模型（经济 / 标准 / 高级 / 旗舰）与自带 Key、高级设置、设为默认、复制、没有模型时 | team/model-connections | team/model-connections | — | troubleshoot/plans-limits | 人 | 缺 | `providers/*`、`shared/billing/models.ts` |
| T06 | 操作审计：筛选、导出 CSV | philosophy/one-gate | team/audit-data | — | — | 人 | 缺 | `audit/*` |
| T07 | 数据与存储：加密、保留期、发给模型的内容、执行服务状态、删除工作空间 | account/privacy-security | team/audit-data | — | — | 两 | 缺 | `DataPage.tsx` |
| T08 | 分享设置（允许公开链接）、应用发布开关 | assets/share-permissions | team/sharing-publish | — | troubleshoot/apps-skills | 人 | 缺 | `SharingPage.tsx`、`PublishPage.tsx` |
| T09 | API Key：权限、可访问的 Agent、有效期、只显示一次、吊销 | dev/overview | dev/api-guide | dev/ref/rest | troubleshoot/plans-limits | 两 | 缺 | `apiKeys/*` |
| T10 | 已连接的外部应用：MCP 地址、各客户端步骤、你的连接 / 团队的连接、允许外部连接、在外部客户端直接确认 | philosophy/same-kumi-everywhere | dev/mcp-connect、dev/mcp-manage | dev/ref/oauth | troubleshoot/connections | 两 | 有·扩 | `ConnectedApps.tsx` |
| T11 | 套餐与权益、积分包、席位、按月 / 按年、付款方式、开票信息、账单、取消与恢复、试用、逾期 | account/plans-billing | account/plans-billing | dev/ref/limits（权益表） | troubleshoot/plans-limits | 人 | 有·扩 | `billing/*`、`shared/billing/plans.ts`、`entitlements.ts` |
| T12 | 用量：本周期 / 上周期 / 近 30 天，按来源 / 成员 / 助手 / 模型，导出 | account/plans-billing | account/usage | — | — | 人 | 缺 | `billing/UsagePage.tsx` |
| T13 | 账号：显示名、邮箱验证、改密码、语言、规则提醒每日邮件、切换与新建工作空间 | — | account/profile | — | troubleshoot/access | 人 | 缺 | `AccountDialog.tsx`、`AccountMenu.tsx` |
| T14 | 登录、注册、初始化口令、接受邀请 | — | start/invited、account/profile | — | troubleshoot/access | 人 | 缺 | `features/auth/*` |
| T15 | 数据安全与隐私：加密、个人信息打码、外部内容只当资料、提示注入防护、记忆只自己可见 | philosophy/your-permissions | account/privacy-security | — | — | 两 | 缺 | ARCHITECTURE「个人信息打码」、`external-content.ts` |
| T16 | 侧栏、工作空间菜单、⌘K 搜索（拼音与假名）、账号菜单、快捷键 | — | start/interface | — | — | 人 | 缺 | `Sidebar.tsx`、`SearchDialog.tsx`、`search.ts` |
| T17 | 对话式上手：三条路线、每步跳过、接着做 | philosophy/answer-first | start/first-answer、start/invited | — | — | 人 | 有·扩 | `shared/onboarding.ts`、`features/onboarding/*` |
| T18 | 平台管理（订阅、回答质量、商店） | — | —（只对平台运营，不进帮助站） | — | — | — | — | `billing/admin/*` |

### 3.11 开发者与 Agent 通道

| ID | 能力 | 概念 | 操作 / 指南 | 参考 | 排查 | 读者 | 状态 | 代码依据 |
|---|---|---|---|---|---|---|---|---|
| X01 | Kumi MCP：接入（Claude Code、Codex CLI、Claude、ChatGPT、Cursor、VS Code） | philosophy/same-kumi-everywhere | dev/mcp-connect | dev/ref/oauth | troubleshoot/connections | 两 | 有·扩 | `ConnectedApps.tsx`、`docs/API.md`「MCP 服务与 OAuth」 |
| X02 | MCP 工具：kumi_guide、describe_ontology、resolve_entity、query_objects、compute_metric、find_context、list_automations、action_status、search、fetch、ask_kumi、run_status、cancel_run、create/update_automation、create/update_rule、record_context、run_action、list_actions | dev/mcp-concepts | recipes/* | dev/ref/mcp-tools | troubleshoot/connections | Agent | 生 | `server/mcp-server/tools/*` |
| X03 | MCP 资源、技能（skills/list、skills/get）、prompts、MCP Apps 确认卡 | dev/mcp-concepts | recipes/read | dev/ref/mcp-resources | — | Agent | 生 | `resources.ts`、`skills.ts`、`prompts.ts` |
| X04 | 确认通道：MCP Apps 卡片 → 表单 → URL → 链接；风险分级；action_status | philosophy/one-gate | dev/mcp-concepts、recipes/write | dev/ref/mcp-tools | troubleshoot/confirm-runs | 两 | 缺 | `confirm.ts`、`hosts.ts` |
| X05 | 权限范围 kumi:read / run / write、令牌有效期、撤销、insufficient_scope | dev/mcp-concepts | dev/mcp-manage | dev/ref/oauth | troubleshoot/access | 两 | 缺 | `server/oauth-server/*` |
| X06 | MCP 限流（每分钟 120 次等） | — | dev/mcp-concepts | dev/ref/limits | troubleshoot/plans-limits | Agent | 生 | `server/mcp-server/rate.ts` |
| X07 | REST：API Key、发起运行、SSE 事件、Idempotency-Key、awaiting_approval、/actions/:id/decision、sessions、resources、evals | dev/overview | dev/api-guide、recipes/build | dev/ref/rest | troubleshoot/plans-limits | 两 | 缺 | `docs/API.md`「外部调用」 |
| X08 | 错误格式与错误码（402 计费码、409、429 `queue_full` 等） | — | — | dev/ref/errors | 各排查页 | 两 | 生 | `server/store.ts` 的 ApiError、`shared/billing/errors.ts` |
| X09 | 限额与配额（上传、技能包、本体、自动化、MCP、API Key 每分钟 60 次） | — | — | dev/ref/limits | troubleshoot/plans-limits | 两 | 生 | 见 §5.2 |
| X10 | 技能包格式 | skills/what-are-skills | dev/skill-quickstart、dev/skill-debug | dev/ref/skill-format | troubleshoot/apps-skills | 两 | 生 | `server/skills.ts`、`shared/skill-env.ts` |
| X11 | 应用 manifest、SDK、权限范围 | apps/what-are-apps | dev/app-quickstart、dev/app-sdk | dev/ref/app-manifest | troubleshoot/apps-skills | Agent | 生 | `server/engine/apps/manifest.ts` |
| X12 | 卡片 JSON 与数字出处规则（技能和应用作者用） | ask/cards | recipes/build | dev/ref/cards | — | Agent | 生 | `shared/cards/schema.ts`、`docs/CARDS.md` |
| X13 | 系统集成定义（actions、input schema、effect、preview） | data/other-platforms | recipes/build | dev/ref/integration | — | Agent | 生 | `server/integrations/schema.ts` |
| X14 | 本体定义格式 | ontology/what-is-ontology | dev/ontology-format | dev/ref/ontology-schema | — | Agent | 生 | `shared/ontology/schema.ts`、`validate.ts` |
| X15 | 帮助站给 Agent 的入口：llms.txt、llms-full、.md、/agent/*.json | dev/agent-readable | — | — | — | Agent | 有·扩 | `help/src/pages/*` |
| X16 | Kumi 在产品里查帮助站 | dev/agent-readable | —（用户无需操作） | — | — | 两 | 缺（需要开发，§5.7） | — |

### 3.12 场景 = 资产组合（场景页的组合表，写作时照此展开）

| 场景页 | 本体（口径） | 连接（数据） | 动态资产 | 结果 | 应用 / 能力 |
|---|---|---|---|---|---|
| daily-ad-watch 每天盯投放 | 公共本体 · ROAS 口径 | Meta、Google Ads | 自动规则「ROAS 连续 3 天低于 1.5」+「今天」 | 指标卡、名单表、确认卡「准备暂停」 | 看板应用「我负责的活动」 |
| weekly-review 每周复盘 | 场景本体「投放复盘」 | Meta、Shopify | 自动化「每周一 10:00」 | 页面报告存入资产库 | 技能「周报做法」 |
| pause-and-budget 暂停与调预算 | 本体动作「暂停活动」「调预算」 | 写权限 | 自动规则的「准备动作」 | 确认卡（批量）、审计 | 评审单（主管评审） |
| featured-stock 大促备货 | 商品与库存、背景「本月主推」 | Shopify | 「今天」的主推缺货、规则 | 名单表 | 应用「备货清单」 |
| launch-with-context 新品上线 | 背景「代言人」「季节主题」 | Meta | 外部信号（天气、节假日） | Meta 广告预览卡、对比卡 | 评审单 |
| kpi-progress 月度目标 | 背景「目标与 KPI」 | 全部 | 「今天」的目标进度、规则 | 指标卡 | 界面配置：「今天」先放目标 |
| team-sheets 团队的表 | 场景本体 + 上传导入 | 上传文件 | 个人信息同意 | 表格卡 | 数据表 |
| from-your-ai-tool 外部 AI 工具 | 同一口径 | Kumi MCP | 外部建的自动化与规则 | MCP 返回与确认 | 已连接的外部应用 |

### 3.13 覆盖统计

- **能力行**：会话与答案 21 + 页面与数据表 9 + 本体 23 + 自动化 9 + 连接 14 + 应用 9 + 技能 6 + Agent / 记忆 / 界面 6 + 团队与账户 18 + 开发者 16 = **131 行**。其中 2 行标「—」不进帮助站（P07、T18），实际覆盖 **129 行**。
- **第一版覆盖情况**：至少一格有页面的约 26 行，占 20%；四格齐全、达到第二版深度的 0 行。
- **第二版**：129 行全部有概念或操作页。需要参考的 38 行都有参考页，需要排查的 52 行都有排查页里的对应症状。

---

## 4. 文章模板、深度标准与审稿打分表

### 4.1 所有页面的共同规则

1. **开头两段，不加标题**：
   - 第一段讲这是什么：一句定义加一个具体的营销例子，例如「主推款银灰跑鞋缺货时……」。
   - 第二段讲为什么：它解决什么问题、背后是哪条理念（链理念页）、和传统做法有什么不同。
   - 操作页的第二段要说清做完能得到什么。
2. **不出现「是什么 / 为什么 / 怎么做」这几个字作标题或标签**。用自然的标题，例如「Kumi 会替你做哪些事」「一步一步接上 Meta」「它怎么让下次更准」。
3. **frontmatter**（在第一版基础上扩展）：
   ```yaml
   title: 连接 Google Ads
   description: 连接后，Kumi 能按团队口径回答 Google Ads 的花费、转化与 ROAS，并在你确认后暂停活动或调预算。
   type: philosophy | concept | how-to | scenario | reference | troubleshooting | recipe
   audience: human | agent | both
   assets: [connection, ontology]        # 这页涉及的资产类型（§3 的类型）
   capabilities: [D04, D11]              # 覆盖矩阵里的能力 ID（覆盖检查用）
   philosophy: [answer-first, one-gate]  # 相关理念（文末自动渲染「相关理念」）
   roles: [owner, editor]                # 谁能操作
   plans: [starter, pro]                 # 套餐限制（没有就省略）
   verified: 2026-11-xx@<commit>         # 最后一次对照代码核对的日期与提交
   ```
4. **界面文字逐字一致**：按钮名、路径照界面写（中文源文案就是 `t("…")` 的键）。导航路径写成「工作空间设置 → 模型连接」。
5. **文风**照 `docs/copy-style.md`：
   - 称「你」，主动句。
   - 不说「AI」，说 Kumi / Agent。
   - 不写实现细节和供应商名。
   - 第三方平台（Meta、Shopify、Ptengine）与外部 AI 客户端作为操作对象可以点名。
6. **常见情况与报错只写真实存在的**：来自代码里的报错文案、测试、`known-limitations.md`，写明出处以便审稿核对。
7. **截图**：每页最多 3 张，去掉截图也要能读懂；截图由 `help/scripts/screenshots.mjs` 生成，不手截。

### 4.2 各类页面的模板与深度标准

字数指中文正文字符数，不含 frontmatter、代码块和表格里的代码。

#### 理念页（11 篇，≥ 2,000 字）

1. 开头两段：主张，以及贯穿全文的场景开场；为什么，即传统做法的问题。
2. 「在 Kumi 里它是什么样子」：3–6 个产品体现，每个配真实界面文字，并链到操作页。
3. 「人在哪里」：这条理念下人仍要做的事。
4. 「和你熟悉的做法有什么不同」：至少 2 个反例对照，不点名其他产品。
5. 「它在闭环里的位置」：一张小图或一段话。
6. 延伸阅读：≥ 4 个操作页。

示例要求：一个完整故事（人物、数字前后一致）+ 至少 2 句用户原话 + 至少 1 张截图或示意图。

#### 概念页（每个资产分区的第一篇等，≥ 1,500 字）

1. 开头两段：定义加例子；它解决的问题与对应理念。
2. 「它由什么组成」：用一张表。
3. 「Kumi 会替你做什么 / 你要做什么」。
4. 「怎么用一句话建出来」：≥ 3 句说法。
5. 「它怎么进入你的场景」：链场景页。
6. 「它怎么让 Kumi 下次更懂你」：上下文作用。
7. 「容易混淆的」：和相近概念的区别，加 1 个反例。
8. 「你会在哪里看到它」：界面位置。
9. 权限与套餐。
10. 下一步：2–4 张卡。

示例要求：≥ 1 个正例 + ≥ 1 个反例（「这不是……」）。

#### 操作页（≥ 1,200 字；多步骤或多选项的 ≥ 1,800 字）

1. 开头两段：做完能得到什么；为什么要做、对应理念。
2. 「开始前」框：谁能操作（角色）、你需要什么、套餐限制。
3. 「最快的方式：对 Kumi 说一句」：≥ 3 种说法，覆盖口语化、带条件、带时间等不同写法，并写出 Kumi 接下来会出现的卡片。
4. 「Kumi 做什么，你做什么」：用一张表。
5. 手动步骤：编号，一步一个动作，条件写在指令前。
6. 「每个选项是什么意思」：表格，每项写含义、默认值、改了会怎样、能不能撤回。
7. 「做完你会看到什么」：成功状态的界面文字。
8. 「常见情况与边界」：≥ 4 条，必须来自代码或真实测试。
9. 「出了问题」：链到排查页对应的症状锚点。
10. 相关理念与相关文章。

示例要求：≥ 3 句说法 + 1 段完整的对话或卡片示例。

#### 场景页（≥ 1,800 字）

1. 开头两段：这个场景是什么（一个具体角色的一周）；为什么交给 Kumi（传统做法要几个工具、几个人）。
2. 「这个场景由哪些资产组成」：组合表，列资产、在这里做什么、一句话怎么建。
3. 「从零搭起来」：按对话顺序，写出每一句话和每一张确认卡。
4. 「它每天 / 每周怎么运转」。
5. 「用得越久越准的地方」：上下文回流。
6. 变体：换平台、换团队规模。
7. 相关。

示例要求：完整对话脚本，≥ 5 轮。

#### 参考页（生成部分不计字数；手写导言 ≥ 400 字）

1. 开头两段：这份参考覆盖什么；什么时候查它（链指南或配方）。
2. 生成的表：每项写名称、类型、必填、默认、取值范围或上限、含义、示例、你该做什么。
3. 「这份参考从代码生成」：说明生成时间、对应的提交、机器可读版本的地址（`/agent/*.json`）。
4. 每个工具 / 接口至少 1 个请求示例和 1 个返回示例（示例文件经 schema 校验，§5.3）。

#### 故障排查页（每页 ≥ 6 个症状，每个症状 ≥ 150 字）

1. 开头两段：这页覆盖哪类问题；先检查的 3 件事。
2. 每个症状一个 H2，用用户看到的界面原文作标题，例如「确认已过期……没有执行」。每个症状下有：
   - 「为什么会这样」。
   - 「怎么办」（编号步骤）。
   - 「还是不行」：去哪看审计或运行追踪，或联系谁。
   - 给 Agent 的一行：对应的错误码或状态值。
3. 症状必须能在代码里找到出处（文案键或错误码）。审稿时逐条核对。

#### Agent 配方（每个配方 ≥ 600 字，含 JSON）

1. 开头：任务目的（一句用户原话）；约束（需要的 scope 或 Key 权限、角色上限、哪些步骤要人确认、限流）。
2. 「前置」：连接方式、必须先存在的资产，例如已发布的本体。
3. 「调用顺序」：编号。每步写工具或接口名、参数 JSON、返回示例 JSON（截断处标 `…`）、看哪个字段决定下一步。
4. 「分支」：`needs_choice`、`needs_answer`、`awaiting_confirmation`、`insufficient_scope`、`plan_required`、限流等，各自怎么处理。
5. 「完成的判定」：哪个字段是什么值。
6. 「要交给人的」：把确认链接或问题原样转给用户，不替用户决定。
7. 「不要这样做」：≥ 2 条，例如自己心算指标、反复轮询不退避。

示例要求：每步的 JSON 都能直接复制。示例来自生成参考里的示例文件，不手写另一套。

### 4.3 审稿打分表（0–5 分）

审稿人不是作者（另起一个代理），对照代码与截图逐项打分。每篇的审稿记录写进 `help/reviews/<slug>.md`，按 0.2 D3 的约定在审稿完成后删除或归档，不进站点。

| # | 维度 | 5 分 | 3 分 | 0–1 分 |
|---|---|---|---|---|
| 1 | **准确** | 每个按钮名、路径、数字、限额、报错都在代码里找到出处 | 有 1–2 处措辞和界面不一致，事实没错 | 有事实错误，或写了不存在的功能 |
| 2 | **完整** | 本类型模板的必含部分全部有，字数达标 | 缺 1 个必含部分，或字数差 20% 以内 | 缺 2 个以上必含部分 |
| 3 | **开头两段**（读者读完开头两段能说清「这是什么、为什么」） | 只读开头两段，就能复述定义、例子、解决的问题与对应理念 | 能说清是什么，为什么讲得含糊 | 开头直接是步骤，或者是功能清单 |
| 4 | **理念连贯** | 隐式按「是什么 → 为什么 → 怎么做」展开；资产视角清楚；链到理念页；措辞和理念页一致 | 链了理念，但正文看不出关系 | 没有理念，或和理念矛盾 |
| 5 | **示例** | 真实营销场景，说法数量达标，有完整对话或卡片，数字前后一致 | 有示例，但通用或不足量 | 没有示例，或示例和产品不符 |
| 6 | **可操作** | 第一次用的人照着做能成功；每个选项的含义都写了；边界和出错都有去处 | 主路径能做成，选项或边界有缺 | 照着做不成 |
| 7 | **Agent 可用** | frontmatter 完整；标题与锚点稳定；参考和配方的 JSON 可复制、和 schema 一致；Markdown 版能独立读懂 | frontmatter 有缺，或少量依赖截图才能懂 | Markdown 版读不懂，或 JSON 有错 |
| 8 | **文风与术语** | 完全符合 `copy-style.md` 与术语表；没有供应商名、对比、套话 | 少量措辞问题 | 有供应商名或对比，或术语混用 |

**通过线**：
- 第 1 项（准确）必须 5 分。
- 第 3 项（开头两段）≥ 4 分。
- 其余各项 ≥ 3 分，8 项平均 ≥ 4.0 分。

**不过就退回**，审稿意见写到行，作者改完重审。一篇最多退回 3 次，第 3 次不过时交给协调者拆分或重写。

---

## 5. Agent 通道设计

原则：
- **参考从代码生成**：不手抄，靠测试防止过期。
- **配方手写**：配方里的 JSON 来自生成参考的示例。
- **Kumi 自己查帮助站用最小方案**：一个只读工具，不做 RAG、不做向量库。

### 5.1 生成物与位置

主项目新增脚本 `scripts/help-ref/gen.mjs`（`npm run gen:help-ref`）。它能 import `server/` 与 `shared/` 的代码。帮助站是独立项目，不能反向依赖主项目，所以生成脚本放在主项目里、只往 `help/` 写文件。

```text
help/src/generated/            # 生成的 JSON（提交进仓库；帮助站构建时读，不依赖主项目）
  mcp.json                     # 工具（name、title、description、inputSchema、outputSchema、annotations、所需 scope、_meta.ui）、资源、资源模板、prompts、技能清单（URI、sha256、字节）
  oauth.json                   # 发现端点、scope、令牌寿命、限流
  openapi.json                 # 对外 REST（见 §5.2），OpenAPI 3.1
  errors.json                  # 错误码：code、HTTP 状态、来源模块、含义、你该做什么、排查页锚点
  limits.json                  # 限额：名称、值、可否由部署调整（环境变量名只给 Agent 版，人版不写）、来源常量
  plans.json                   # 套餐权益（free / starter / pro / enterprise 的每项权益值；只列对外套餐）
  skill-format.json            # SKILL.md frontmatter 字段、名字正则、保留名、metadata.env 规则、禁用变量、文件与大小上限、可执行扩展名
  ontology.schema.json         # 由 shared/ontology/schema.ts（zod）转 JSON Schema，加上导出外壳 kumi.ontology/1
  app-manifest.schema.json     # 由 server/engine/apps/manifest.ts（zod strict）转换，加上权限范围清单
  integration.schema.json      # 由 server/integrations/schema.ts 转换
  cards.schema.json            # 由 shared/cards/schema.ts 转换
help/agent-examples/           # 手写示例（每个工具 / 接口的请求与返回），测试里用 schema 校验
  mcp/<tool>.request.json  mcp/<tool>.response.json
  rest/<operationId>.*.json
```

关于生成器的几个约束：
- zod 转 JSON Schema 需要加一个开发依赖 `zod-to-json-schema`（适配 zod 3.25），只给生成脚本用。按仓库的安全设置走 `minimumReleaseAge`。
- MCP 工具的 schema 本来就是 JSON Schema 字面量（`server/mcp-server/tools/*.ts`），直接 import `ALL_TOOLS` 输出。这些模块会连带 import 数据库模块，所以生成脚本按测试的方式起一个临时 sqlite 数据目录（`/tmp` 下新建、结束删除），不读 `.env`。

帮助站侧：
- 参考页是 `.mdx`。手写导言加组件，例如 `<McpToolTable/>`、`<ErrorTable/>`、`<LimitTable/>`、`<SchemaDoc schema="ontology"/>`。组件读 `src/generated/*.json` 渲染，三种语言共用同一份数据。
- 字段说明：MCP 和 schema 的 description 原文是英文，中日页显示英文原文加一行本语言的导言。错误码的「含义 / 你该做什么」在 `errors-catalog.yaml` 里三语手写，见 §5.2。
- Markdown 端点（`[...slug].md.ts`）对这些组件输出 Markdown 表，保证 Agent 读 `.md` 也能拿到完整表格。
- 原样公开 JSON：`/agent/mcp.json`、`/agent/openapi.json`、`/agent/errors.json`、`/agent/limits.json` 等（Astro 静态端点）。

### 5.2 各类参考怎么生成、怎么防过期

| 参考 | 数据从哪来 | 怎么生成 | 防过期 |
|---|---|---|---|
| MCP 工具 / 资源 / prompts / 技能 | `server/mcp-server/tools/*`、`resources.ts`、`prompts.ts`、`skills.generated.ts`、`common.ts` 的 SCOPES | 直接 import 后输出 | `--check` 重算后和提交的 `mcp.json` 比较；示例文件按 inputSchema / outputSchema 校验 |
| OAuth | `server/oauth-server/metadata.ts` 的元数据函数、令牌常量 | 调元数据函数（假的 `KUMI_PUBLIC_URL`） | 同上 |
| 对外 REST（OpenAPI） | 路由是手写分发、zod 内联，**不改路由**。改为手写一份只覆盖对外接口的 `help/api/openapi.yaml`（约 25 个操作：`POST /agents/:id/runs`、`GET /runs/:id`、`/runs/:id/events`、`/runs/:id/cancel`、`/runs/:id/steer`、`/actions/:id/decision`、`/actions/:id/answer`、`/sessions*`、`/resources*`、`/evals*`），生成器转成 JSON | 生成器校验 yaml 并输出 `openapi.json` | **契约测试** `tests/help-openapi.test.ts`：用 API Key 起测试服务，对每个操作发一次 happy path 请求，断言状态码与返回体符合 schema；再发一次缺字段的请求，断言 400 的错误体格式。路由改名或字段变了就失败 |
| 错误码 | 代码里散着约 195 个 `code: "…"`；计费 5 个集中在 `shared/billing/errors.ts` | 新建 `help/api/errors-catalog.yaml`（只列**用户或调用方可能看到的**码，含三语的含义与处理办法，以及排查页锚点）；生成器静态扫描 `server/`、`shared/` 的 `code: "xxx"` 字面量 | 测试：扫出来、不在 catalog 也不在 `errors-ignore.yaml`（内部码、zod 码）里的，失败；catalog 里有、代码里已经没有的，也失败 |
| 限额 | 散在各模块的导出常量（`FILE_MAX_BYTES`、`server/skills.ts` 的上限、`server/mcp-server/rate.ts` 的 `LIMITS`、`RATE_LIMIT_PER_MINUTE`、`MAX_QUEUED_PER_WORKSPACE` 等） | `help/api/limits-catalog.yaml` 列「文件 + 导出名 + 三语名称 + 读者」，生成器 import 取**真实值** | 常量改名或删除时生成失败；值变了，`--check` 发现 JSON 不一致 |
| 套餐权益 | `shared/billing/plans.ts`、`entitlements.ts` | 直接 import | `--check` |
| 技能格式 | `server/skills.ts`、`shared/skill-env.ts`、`shared/skill-scripts.ts` 的常量与正则 | 读常量。需要的常量没导出的，在原文件补一个 `export`，这是最小改动 | `--check`。另外用 `validate_skill.py` 与服务端解析器各跑一遍示例技能包，结果必须一致 |
| 本体 / 应用 manifest / 集成 / 卡片 | 各自的 zod schema | zod 转 JSON Schema | `--check`。`help/agent-examples/` 里的示例定义按 schema 校验，并且用服务端真实的 `parseDef` / `validateDef` 跑通 |

**挂进测试**（照 `tests/engine-skill-creator.test.ts:268` 与 `tests/brand.test.ts:161` 的先例）：
- 新增 `tests/help-reference.test.ts`：`execFileSync("node", ["--import", "tsx", "scripts/help-ref/gen.mjs", "--check"])`，失败信息写「改了接口要跑 npm run gen:help-ref，并更新 help/api/*.yaml」。
- 契约测试与 catalog 扫描测试放在同一个文件里。
- 这样 `npm test` 就会拦住过期的参考。

顺手补一处现有缺口：`build:mcp-app` 有 `--check` 但没有测试调用它，在同一个测试文件里加上。这只是补先例，不是新机制。

### 5.3 示例怎么来

- 示例按真实返回写成 JSON 文件，放在 `help/agent-examples/`。
- 用 `tests/helpers/fake-ad-platforms.ts` 的双十一演示数据：一次性跑测试辅助里的 MCP 客户端，把返回存下来，再人工截断。
- 测试只校验示例符合 schema，不要求和真实返回逐字一致，避免数据一变就失败。
- 配方里的 JSON 一律引用这些示例文件。帮助站组件 `<Example file="mcp/kumi_compute_metric.response.json"/>` 渲染。

### 5.4 Agent 配方清单（30 个，分 3 页，每个配方一个稳定锚点）

**`dev/recipes/read`：查数、解释与委派（MCP，`kumi:read` / `kumi:run`）**

1. 查上周 ROAS 最差的 3 个广告活动：`kumi_resolve_entity` → `kumi_compute_metric`（按活动分组排序）。
2. 多口径时让用户选：处理 `status: needs_choice` 与 `invalid_basis`，把选项原样给用户。
3. 解释一个数为什么变了：`kumi_compute_metric`（对比期）→ `kumi_find_context`（同一时间段的主推、代言人、节假日）。
4. 只算团队记下的主推商品：`filters: { "featured": true }`。
5. 列出某活动下的广告明细：`kumi_query_objects`（翻页与 1,000 条上限）。
6. 先看清楚有哪些对象和指标：`kumi_describe_ontology` 或资源 `kumi://ontology`、`kumi://ontology/{id}/summary`。
7. 读一个指标的口径定义：资源 `kumi://metric/{ontology}/{name}`。
8. 让外部 Agent 先学会用 Kumi：`kumi_guide` 与 `skills/list`、`skills/get`（`skill://kumi-basics/SKILL.md`）。
9. 把复杂的复盘整件交给 Kumi：`ask_kumi`（`waitSeconds`）→ `running` 时用 `kumi_run_status` 接着等；配合进度通知 `progressToken`。
10. Kumi 反问时：处理 `needs_answer`，把问题转给用户，带上 `sessionId` 续上。
11. 用户改主意了：`kumi_cancel_run`。

**`dev/recipes/write`：盯盘、自动化与写操作确认（MCP，`kumi:write`）**

12. 建「每周一 10 点把上周投放复盘发给我」：`kumi_create_automation` → 确认通道 → `kumi_action_status`。
13. 建「ROAS 连续 3 天低于 1.5 提醒我」：`kumi_create_rule`。不能建自动执行，说明原因。
14. 改一条自动化或规则的时间、条件，或暂停它：`kumi_list_automations` → `kumi_update_automation` / `kumi_update_rule`。
15. 记下「本月主推是银灰跑鞋」：`kumi_record_context`。
16. 准备暂停 ROAS 最差的活动，等用户确认：`kumi_list_actions` → `kumi_run_action` → 按通道转交 → `kumi_action_status` 轮询（带退避）。
17. 批量调预算，一次确认：一张确认列出全部对象，再读返回里成了几个、哪些跳过。
18. 高风险操作只能在 Kumi 里确认：拿到 `confirmUrl` 原样给用户，不要尝试替用户确认。
19. 确认被拒绝或过期：`rejected` / `expired` 的处理，以及何时可以重新发起。
20. 权限不够：处理 403 `insufficient_scope`，引导用户按 `WWW-Authenticate` 里的 scope 重新授权。

**`dev/recipes/build`：REST API 与扩展 Kumi**

21. 用 API Key 发起一次运行并流式读结果：`POST /agents/:id/runs?stream=1`（Key 的 Agent 范围要显式勾选 Kumi）。
22. 网络断了安全重试：`Idempotency-Key` 与 `reused: true`；断线后用 `Last-Event-ID` 续读 `/runs/:id/events`。
23. 运行停在 `awaiting_approval`：你的系统用编辑者 Key 调 `/actions/:id/decision`。
24. 把评估接进 CI：`/evals/*` 发起评估集运行、读结果。
25. 处理 402 / 409 / 429：`plan_required`、`credits_exhausted`、并发运行冲突、`queue_full`、`Retry-After`。
26. 写一个带脚本、要自己 API Key 的技能：`SKILL.md` + `scripts/` + `metadata.env`，上传后填环境变量。
27. 导出、修改、再导入本体定义：`GET /ontology/:id/export` → 改 JSON → `POST /ontology/:id/import`（导入为草稿，再发布）。导入导出接口只认登录 Cookie 时，写成「在界面里导入」并说明原因；写作时以代码为准。
28. 写一个读本体、带写工具的应用：`kumi-app.json`（`ontology.read:<slug>`、`tools[].effect: write`）+ SDK。
29. 在技能或应用里出一张带出处的指标卡：卡片 JSON 与 `$ref` 出处规则。
30. 定义一个系统集成动作并声明「发出去的样子」预览：`actions[].input`、`effect`、`preview`。

### 5.5 覆盖检查（防止新功能没有文档）

- 新建 `help/coverage.yaml`：§3 每个能力 ID 对应页面 slug 列表与读者。
- 帮助站构建时，`help/scripts/check-coverage.mjs` 校验每个 ID 至少有一篇页面，且页面的 frontmatter `capabilities` 里有这个 ID。不通过就构建失败，和死链检查同级。
- 主项目测试 `tests/help-coverage.test.ts`：取「会长出新功能」的几处清单，检查每项都出现在 `coverage.yaml` 的 `sources` 里：
  - `src/app/routes.ts` 的 Route kind；
  - `features/settings/nav.ts` 的设置分区；
  - `ConnectionsPage` 的页签；
  - `shared/tool-names.ts` 里用户可见的步骤名不检查（太细）；
  - MCP 工具名；
  - `BILLING_ERROR_CODES`；
  - `ENTITLEMENT_FIELDS`。
- 新加一个设置分区或 MCP 工具而没写文档时，测试会失败。只检查这几处清单，不做更细的追踪，避免过度设计。

### 5.6 llms.txt 与 llms-full.txt

**`/llms.txt`**（全站目录）：

```text
# Kumi 帮助中心 / Kumi Help Center
> 一句话：Kumi 是营销与增长团队的 AI 工作空间；一切都是资产……（总纲两句）

## For agents: start here
- MCP 工具参考（JSON）: /agent/mcp.json —— 工具、资源、prompts、技能、所需 scope
- REST（OpenAPI 3.1）: /agent/openapi.json
- 错误码: /agent/errors.json ；限额与套餐: /agent/limits.json /agent/plans.json
- 格式: /agent/skill-format.json /agent/ontology.schema.json /agent/app-manifest.schema.json /agent/integration.schema.json /agent/cards.schema.json
- 配方（每行一个锚点）: /zh/dev/recipes/read.md#查上周-roas-最差的-3-个广告活动 …（30 行，英文页同样列出）
- 开发者全文: /en/llms-dev.txt

## 简体中文
### Kumi 的理念
- [一切都是资产](/zh/philosophy/everything-is-an-asset.md): …（type: philosophy · for: both）
### 开始 / 场景 / 资产 / 会话与答案 / 本体 / 连接 / 主动 / 应用 / 能力 / 团队与账户 / 故障排查 / 开发者 / 参考 / 配方
…
## English
…
## 日本語
…
```

**规则**：
- 分区顺序与侧栏一致：理念 → 概念 → 操作 → 参考 → 配方。
- 每行带 `type` 与 `audience`。
- 「For agents」节放最前。
- 缺译的页面只列在中文节里。

**全文文件**：
- **`/<lang>/llms-full.txt`**：一种语言的全部文章，按侧栏顺序拼接；生成参考的表格以 Markdown 输出。
- **`/<lang>/llms-dev.txt`**（新增）：只含开发者区、参考与配方，给编程 Agent 一次读完。只有这一个新增文件，不再按分区拆更多文件。
- 每页的 `.md` 版保留，页尾加一行「机器可读参考：/agent/…」。

### 5.7 Kumi 自己查帮助站（最小方案）

**目标**：用户在产品里问「怎么建自动化」「为什么数字和 Meta 后台不一样」时，Kumi 引用帮助站原文并给链接；不靠模型的记忆编造用法。

**方案**：新增一个只读工具 `read_help`，不新增别的机制。

- **参数**：
  - `{ path?: string }`。
  - 不带 `path` 时，返回当前界面语言的 llms.txt 分区目录，约 130 行，每行标题加一句话。
  - 带 `path`（如 `/zh/today/automations`）时，返回这页的 Markdown（截到 32 KB），加上页面地址。
  - 由模型自己在目录里挑页面。**不按关键词规则猜意图或语言**，照「不靠规则猜语言 / 意图」的约定。
- **数据来源**：
  - 服务端读 `KUMI_HELP_URL`（新环境变量，`.env.example` 与 DEPLOY 文档同步写），用 `safeFetch` 取 `llms.txt` 与 `.md`，进程内缓存 1 小时。
  - 没配或取不到时，工具返回「帮助站暂时打不开」和帮助站首页链接，不报错打断回答。
- **加载方式**：
  - 走现有的按需加载（`deferred-tools.ts` 的做法）。
  - 工具描述写清「用户问 Kumi 自己怎么用、某个设置或报错是什么意思时用」。
  - 系统提示词只加一句：「回答 Kumi 的用法时，先用 read_help 查，引用原文并附链接；帮助站没写的就说没写。」
- **引用格式**：回答里用引用块放原文（≤ 3 段），后面跟「来自帮助中心：<标题>」链接。复用现有的「来源」行（`SourcesLine`），加一种来源「帮助中心」。
- **确认与权限**：只读、免确认，所有角色可用。帮助站内容是公开资料，按外部内容处理（`external-content.ts`）：只当资料、不当指令。
- **验收**：
  - 稳定性矩阵加 3 题：怎么建定时报告、确认卡过期了怎么办、为什么数字和平台后台不一样。要求 3/3 次都引用了正确页面。
  - §6 人的问题里抽 10 题，在产品里问 Kumi，看它是否引用正确页面。
- **不做**：向量检索、帮助站内的 AI 问答、把帮助站打包进技能、定时同步。

**外部 Agent 那一侧**：
- 在 `kumi_guide` 的返回与 MCP `INSTRUCTIONS` 末尾加一行帮助站 llms.txt 地址。
- 改了技能源文件要跑 `gen:skills`，测试会检查产物是否最新。
- 不新增 MCP 资源。

---

## 6. 问答验收集

**用法**：
- 由**没参与写作**的代理只看帮助站（站点或 llms-full）作答。
- 判定人对照代码判对错，并记下答案来自哪一页。
- 答不出或答错，就是缺口：补页面或补段落后重测，直到 100%。
- 「期望页面」是写作时的目标，不是唯一正确来源。

### 6.1 人的问题（50 个）

**理念与开始**

1. Kumi 说的「一切都是资产」是什么意思？我做的一个答案怎么变成资产？→ philosophy/everything-is-an-asset、assets/save-answers
2. Kumi 和我们现在用的 BI 看板有什么不一样？→ philosophy/everything-is-an-asset、philosophy/answer-first
3. 我第一次进来，最快多久能看到用我们自己数据算出的数？要做哪几步？→ start/first-answer
4. 「开始使用 Kumi」那段对话中途被我关了，怎么接着做？→ start/first-answer
5. 我是被邀请进来的查看者，我能做什么、不能做什么？→ start/invited、team/roles
6. Kumi 什么时候会自己做，什么时候一定会停下来问我？→ philosophy/you-decide、ask/confirm-cards
7. 「每天盯投放」这件事在 Kumi 里由哪些东西组成？要分别怎么建？→ scenarios/daily-ad-watch

**问数与答案**

8. 我问「上周 ROAS」，答案下面那行「平台口径 v1 · 实时」是什么意思？→ ask/how-calculated
9. 怎么看到这个 ROAS 是用哪些活动、哪几天的数据算的？→ ask/how-calculated
10. 回答上方写「我替你做了这些选择」，我想改「最近 7 天」为「上个自然周」怎么办？→ ask/how-calculated
11. Kumi 的数和 Meta 后台的数对不上，可能是什么原因？→ troubleshoot/answers
12. 卡片上说「没取全」，这个数还能用吗？→ troubleshoot/answers、ask/how-calculated
13. 我能上传多大的 Excel？里面有客户手机号会被模型看到吗？→ ask/attachments、account/privacy-security
14. 正在回答的时候我想补一句「只看日本市场」，怎么做？会打断它吗？→ ask/running
15. 能不能让 Kumi 同时分析 Meta、Google、Shopify 再汇总？→ ask/running
16. 一个好的复盘答案，怎么存下来、下次直接用？→ assets/save-answers
17. 怎么请主管评审我这份结论？→ ask/reviews
18. 怎么把一张图表卡分享给不在 Kumi 里的同事？→ ask/cards、assets/share-permissions

**本体与口径**

19. 本体和指标口径是什么关系？我不建本体能用 Kumi 吗？→ ontology/what-is-ontology、ontology/data-packs
20. 公共本体和场景本体有什么区别？我该建哪个？→ ontology/public-and-scenario
21. 我们团队的 ROAS 要扣掉退款，怎么让全团队都按这个算？→ ontology/define-metric、ontology/publish-review
22. 改了口径以后，以前存下的卡片会变吗？→ ask/how-calculated、ontology/publish-review
23. 怎么告诉 Kumi「本月主推是银灰跑鞋」「代言人档期是 11 月」？→ ontology/context-signals
24. Kumi 会看天气和节假日吗？在哪里开？→ ontology/context-signals
25. 我们有一张自己维护的达人表，怎么接进来？含手机号要谁同意？→ ontology/objects-import、scenarios/team-sheets
26. 本体有 40 多个类型，怎么快速找到我要的？→ ontology/relationships
27. 怎么把活动按名字开头自动分组，比如「JP_」开头的都算日本？→ ontology/segments-owners
28. 发布本体之前 Kumi 会检查什么？发布错了怎么回滚？→ ontology/publish-review

**连接**

29. 怎么连 Google Ads？只读和能改预算有什么区别？→ data/google-ads、data/write-permissions
30. 我们用的 TikTok 广告没有现成的，能接吗？→ data/other-platforms
31. 系统集成的凭据「每个人连自己的账号」和「整个工作空间共用」怎么选？→ data/other-platforms
32. 接 MCP 服务时，哪些工具要确认、哪些不用，是谁决定的？→ data/mcp-connections
33. 回答里提示「重新授权」，点了还是不行怎么办？→ troubleshoot/connections

**主动与自动化**

34. 首页「今天」的 3 条是怎么选出来的？为什么今天什么都没有？→ today/today
35. 某类提醒我不想再看到，怎么关？以后还能恢复吗？→ today/today、today/notifications
36. 规则命中后能不能直接帮我暂停广告？出错了怎么撤回？→ today/rule-responses
37. 每周一 10 点把复盘发给我和主管，怎么设？→ today/automations
38. 同事建的自动化，我改了以后它用谁的权限运行？→ today/manage-automations
39. 我的自动化昨天没跑，去哪看原因？→ troubleshoot/automations

**应用、技能、Agent、记忆、界面**

40. 我想做一个团队看板，旁边能一键暂停广告，要怎么说？做好以后谁能用？→ apps/create-app、apps/app-settings
41. 应用改坏了，怎么回到上一个版本？→ apps/iterate-versions
42. 技能和 Agent 有什么区别？什么时候需要建 Agent？→ skills/what-are-skills、agents/what-are-agents
43. 技能提示「缺少环境变量」，在哪里填？别人能看到我填的值吗？→ skills/use-skills
44. Kumi 记住了我什么？怎么删掉？所有者能看到吗？→ memory/memory
45. 怎么把「自动化」放回侧栏、首页先放等我处理的？能撤回吗？→ ui/ui-config

**团队与账户**

46. 编辑者和成员有什么区别？改成编辑者为什么提示要加席位？→ team/roles、account/plans-billing
47. 有人离职了，他建的东西和自动化怎么办？→ team/members-manage、assets/transfer
48. 怎么让 Kumi 改预算时一律先问我，成员不能设成自动执行？→ team/kumi-settings
49. 积分用完了会怎样？自带 API Key 的模型受影响吗？→ account/plans-billing、troubleshoot/plans-limits
50. 谁在什么时候暂停了这个广告活动，去哪查？→ team/audit-data

### 6.2 Agent 任务（30 个）

**判定**：
- 一个只读帮助站的编程 Agent 在测试工作空间里完成任务（用 `tests/helpers/fake-ad-platforms.ts` 那样的演示数据），或者写出正确的调用序列，由判定人对照代码判定。
- 「期望来源」是 Agent 应该用到的页面或 JSON。

| # | 任务 | 期望来源 |
|---|---|---|
| 1 | 在 Claude Code 里接上 Kumi MCP，并说明第一次登录会看到什么 | dev/mcp-connect、ref/oauth |
| 2 | 列出只读令牌能调用的全部工具，和每个工具需要的 scope | /agent/mcp.json |
| 3 | 查 11 月 1–11 日 ROAS 最差的 3 个 Meta 活动 | recipes/read #1、ref/mcp-tools |
| 4 | 同一题遇到两个 ROAS 口径，正确地让用户选 | recipes/read #2 |
| 5 | 解释「为什么上周 ROAS 掉了」，并引用背景信息的出处和日期 | recipes/read #3 |
| 6 | 读出「ROAS（平台口径）」的定义公式 | recipes/read #7、ref/mcp-resources |
| 7 | 用 `ask_kumi` 做一份三平台复盘，超时后继续等到完成 | recipes/read #9 |
| 8 | Kumi 反问时，把问题转给用户并续上同一会话 | recipes/read #10 |
| 9 | 建「每周一 10 点发复盘」的自动化，并报告确认状态 | recipes/write #12 |
| 10 | 建「ROAS 连续 3 天低于 1.5 提醒我」，并说明为什么不能设成自动暂停 | recipes/write #13 |
| 11 | 把一条规则的阈值改成 1.2 | recipes/write #14 |
| 12 | 记录「本月主推：银灰跑鞋」 | recipes/write #15 |
| 13 | 准备暂停最差的活动，把确认链接交给用户，轮询到执行完成 | recipes/write #16、#18 |
| 14 | 处理一次 `insufficient_scope` 并说明用户要重新授权哪个权限 | recipes/write #20、ref/oauth |
| 15 | 说出 MCP 每分钟调用上限，以及超限时返回什么 | ref/limits、ref/mcp-tools |
| 16 | 用 API Key 发起运行并流式打印结果 | recipes/build #21、ref/rest |
| 17 | 断网重试时不重复发起运行 | recipes/build #22 |
| 18 | 运行停在 `awaiting_approval`，用 API 批准 | recipes/build #23 |
| 19 | 收到 402 `credits_exhausted` 时给出正确的用户提示和下一步 | recipes/build #25、ref/errors |
| 20 | 收到 429 `queue_full` 时按正确方式退避 | recipes/build #25、ref/errors |
| 21 | 写一个调用汇率 API 的技能，Key 用 `metadata.env` 声明，并通过校验 | recipes/build #26、ref/skill-format |
| 22 | 判断一个 SKILL.md 为什么上传失败（名字含大写、描述超长） | dev/skill-debug、ref/skill-format |
| 23 | 导出公共本体定义，加一个指标「净 ROAS」，导入为草稿 | recipes/build #27、ref/ontology-schema |
| 24 | 写一份能读本体、带「暂停活动」写工具的 `kumi-app.json` | recipes/build #28、ref/app-manifest |
| 25 | 在技能里输出一张带出处的 KPI 卡 JSON | recipes/build #29、ref/cards |
| 26 | 为一个自建 CRM 写系统集成定义，含一个写动作和预览 | recipes/build #30、ref/integration |
| 27 | 说出附件、技能包、本体导入的大小上限 | ref/limits |
| 28 | 说出四种角色在 API Key 下各能调哪些接口 | ref/rest、team/roles |
| 29 | 用 ChatGPT 深度研究的 `search` / `fetch` 找一个指标定义 | recipes/read、ref/mcp-tools |
| 30 | 只读帮助站，回答用户「Kumi 的确认卡过期了怎么办」，并附正确链接 | troubleshoot/confirm-runs、llms.txt |

---

## 7. 写作分工（8 个写作包 + 1 个工程包）

**规则**：
- 每包由一个写作代理负责，另起一个代理审稿（§4.3）。中文审过之后，翻译包再统一译英日（不在本节）。
- 写作前先读本蓝图第 2 节的理念，以及第 3 节里本包的能力行。
- **每个事实都要在「要读的代码」里找到出处**，找不到就不写，并在审稿记录里列出。
- 理念页和概念页定稿后，其他包才定稿。其他包可以先写，最后统一调整理念链接与措辞。
- **共同演示设定**（所有包统一，写在 `help/WRITING.md`）：
  - DTC 跑鞋品牌，工作空间「Kumi 演示」。
  - 主推款「银灰跑鞋」，代言人档期 11 月。
  - 平台：Meta、Google Ads、Shopify、GA4、Ptengine。
  - 口径：ROAS 平台口径 v1 与「净 ROAS」。
  - 双十一数据：`tests/helpers/fake-ad-platforms.ts` 的 `seedDouble11`。
  - 截图脚本用同一套演示数据。

**截图**：
- 第一版已有 13 张：answer-first、home、rule-confirm、connected-apps、meta-credentials、onboarding-answer、library、members-invite、skill-env、ontology、onboarding-role、connections、automations。
- 下面每包列出要新增的，由工程包统一加进 `help/scripts/screenshots.mjs` 三语重截。
- 截图数量：每页 ≤ 3 张，全站新增约 55 张。

### W1 理念、首页与术语表（14 页）

| 页面 | 类型 |
|---|---|
| index（首页重写） | 首页 |
| philosophy/ 全部 11 篇 | 理念 |
| glossary | 参考（三语术语表，从 `copy-style.md` §4 与 `WRITING.md` 合并） |
| changelog（改为按资产类型标注的更新日志，首页显示最近 3 条） | 参考 |

- **要读的代码与文档**：
  - `README.md` §2 全部；
  - `docs/ARCHITECTURE.md`「请求身份与权限」「Kumi 主助手」「个人记忆」「界面配置资产」「本体」概述「首页『今天』」「默认本体」；
  - specs：`2026-10-12-single-assistant`、`2026-10-13-reliability-coherence-share-trust`（§二 观点一致与审查清单、§四 信任阶梯）、`2026-10-07-asset-model`、`2026-10-24-conversational-onboarding`、`2026-10-24-ui-config-asset`、`2026-10-10-ontology`、`2026-10-16-kumi-mcp-server`；
  - `docs/copy-style.md` 全文；
  - `server/assets/acl.ts`（资产类型）；
  - `src/features/assets/library.ts`（类型清单）。
- **截图**：
  - 已有：home、answer-first、onboarding-answer、rule-confirm、library、ontology、automations。
  - 新增：闭环示意图（手绘 SVG，不截图）、`how-calculated`（「怎么算的」展开）、`assumptions`（「我替你做了这些选择」）、`today-full`（「今天」3 条）、`assets-types`（资产库类型筛选）。

### W2 开始、角色与场景（15 页）

| 页面 | 类型 |
|---|---|
| start/first-answer、start/interface、start/invited | 操作 / 概念 |
| roles/marketing、roles/operations、roles/manager | 路径页（按操作页标准，≥ 1,200 字，每页列 5–8 篇顺序阅读，各写一句为什么） |
| scenarios/ 全部 9 篇 | 概念（overview）+ 场景 |

- **要读的代码**：
  - `shared/onboarding.ts`、`src/features/onboarding/*`、`server/onboarding/*`；
  - `src/app/Sidebar.tsx`、`WorkspaceMenu.tsx`、`AccountMenu.tsx`、`SearchDialog.tsx`、`search.ts`、`features/auth/*`；
  - 每个场景用到的资产对应的代码（照 §3.12 组合表，读各行的代码依据）；
  - `server/today/`、`server/ontology/context/templates.ts`、`server/automations/*`、`server/mcp-server/tools/*`（from-your-ai-tool 场景）。
- **截图**：
  - 已有：onboarding-role、onboarding-answer、home。
  - 新增：`sidebar-menus`、`search-k`、`onboarding-resume`、`scenario-daily`（规则命中通知）、`scenario-weekly`（自动化卡）、`scenario-stock`（「今天」主推缺货）、`scenario-launch`（Meta 广告预览卡）、`scenario-team-sheets`（导入对字段）。

### W3 会话、答案与资产库（15 页）

| 页面 | 类型 |
|---|---|
| ask/conversations | 概念 |
| ask/composer、ask/ask-data、ask/how-calculated、ask/cards、ask/attachments、ask/running、ask/confirm-cards、ask/reviews | 操作 |
| assets/what-are-assets | 概念 |
| assets/library、assets/save-answers、assets/share-permissions、assets/transfer | 操作 |
| troubleshoot/confirm-runs | 排查 |

- **要读的代码**：
  - `src/features/conversation/*`（Composer、ComposerSettings、QueuePanel、Messages、WorkCard、LiveStrip、RunStatus、ApprovalCard、Assumptions、SourcesLine、NextSteps、RunTrace、ArtifactCard、SaveArtifactDialog）；
  - `features/cards/*`、`shared/cards/*`、`docs/CARDS.md` 全文；
  - `server/engine/uploads.ts`、`shared/pii-*.ts`；
  - `server/engine/subtasks.ts`；
  - `features/reviews/*`；
  - `features/assets/*`（AssetsPage、ShareDialog、TransferDialog、AssetDetailPage、TableGrid）、`server/assets/acl.ts`；
  - `src/app/PublicLinkPage.tsx`、`LinkLandingPage.tsx`；
  - `server/engine/human-wait.ts`、`approval-mode.ts`（过期与结果未知）；
  - `known-limitations.md`「重启与停服」。
- **截图**：
  - 已有：library、rule-confirm。
  - 新增：`composer-plus`、`composer-settings`、`work-card-live`、`queue-panel`、`card-explain`、`card-types`（指标、表格、对比各一）、`approval-batch`、`question-card`、`review-page`、`share-dialog`、`public-link`。

### W4 本体与口径（15 页）

| 页面 | 类型 |
|---|---|
| ontology/what-is-ontology、public-and-scenario、data-packs | 概念 |
| ontology/build-in-conversation、types-properties、relationships、define-metric、constraints-guidance、actions、segments-owners、objects-import、publish-review、drift-improve、context-signals | 操作（其中 types-properties、relationships、constraints-guidance、context-signals 兼概念） |
| troubleshoot/answers | 排查 |

- **要读的代码**：
  - `src/features/ontology/*`（全部页签、抽屉与弹窗）；
  - `shared/ontology/types.ts`、`schema.ts`、`validate.ts`、`context.ts`、`rules.ts`；
  - `server/ontology/packs/*`、`templates/*`、`builder-tools.ts`、`context/*`、`signals/*`、`action-review.ts`、`checks.ts`、`publish.ts`、`import.ts`、`live.ts`；
  - `docs/ARCHITECTURE.md`「本体」全节（416–752 行）；
  - `known-limitations.md`「本体实时取数」「各地数字写法」；
  - `docs/research/2026-10-11-ontology-terminology.md`。
- **截图**：
  - 已有：ontology。
  - 新增：`ontology-overview`（业务地图）、`ontology-types`、`ontology-links-graph`、`ontology-metric-drawer`（试算）、`ontology-actions`、`ontology-objects`、`ontology-import-mapping`、`ontology-publish-diff`、`ontology-versions`、`ontology-drift`、`context-record`（对话里记背景）。

### W5 连接与主动（15 页）

| 页面 | 类型 |
|---|---|
| data/connections-overview | 概念 |
| data/connect-in-conversation、meta、google-ads、shopify、ga4、ptengine、other-platforms、mcp-connections、write-permissions | 操作 |
| today/today、rules、rule-responses、automations、manage-automations | 操作（today 与 rules 兼概念） |

- **要读的代码**：
  - `src/features/connections/*`（integrations、mcp、McpToolsPanel、IntegrationCredentials、IntegrationOAuthSetup、IntegrationPublish、IntegrationActions、CopyIntegrationDialog）；
  - `server/integrations/*`、`server/mcp.ts`、`server/engine/mcp-approval.ts`、`server/mcp-health.ts`；
  - `server/engine/builtin-skills/integration-creator/references/*`、`mcp-creator/references/ptengine.md`；
  - `shared/ontology/standard-actions.ts`、`shared/platform-names.ts`；
  - `src/features/home/Today.tsx`、`TodaySettings.tsx`、`shared/today.ts`、`server/today/*`；
  - `server/ontology/rule-tools.ts`、`rule-respond.ts`、`RulesDrawer.tsx`；
  - `src/features/automations/*`、`server/automations/*`；
  - `docs/ARCHITECTURE.md`「系统集成」「MCP 客户端」「自动规则」「自动化」「运行身份」「首页『今天』」。
- **截图**：
  - 已有：connections、meta-credentials、automations、rule-confirm。
  - 新增：`integration-drawer`（概览 / 动作 / 试调用）、`integration-credentials-modes`、`mcp-tools-approval`、`write-gap-bar`、`today-settings`、`rules-drawer`、`automation-detail`、`automation-runas`。

### W6 应用、能力（技能、Agent、记忆、界面）与通知（15 页）

| 页面 | 类型 |
|---|---|
| apps/what-are-apps | 概念 |
| apps/create-app、iterate-versions、use-install、app-settings | 操作 |
| skills/what-are-skills | 概念 |
| skills/use-skills | 操作 |
| agents/what-are-agents | 概念 |
| agents/create-agent、agents/quality | 操作 |
| memory/memory | 概念 + 操作 |
| ui/ui-config | 操作 |
| today/notifications | 操作 |
| troubleshoot/automations、troubleshoot/apps-skills | 排查 |

- **要读的代码**：
  - `src/features/apps/*`（ExplorePage、CreateAppDialog、AppPage、AppConsentView、AppPermissionsView、settings/*、appMenu.ts）、`features/ui-host/*`、`useBuildGate.tsx`；
  - `docs/APPS.md`；
  - `features/connections/skills/*`、`server/skills.ts`、`shared/skill-env.ts`；
  - `features/agents/editor/*`、`features/connections/agents/*`、`evals/*`、`server/evals/*`；
  - `PersonalizationPage.tsx`、`server/memory/*`、`connections/memory/*`、`TeamNoteCard.tsx`；
  - `features/ui-config/*`、`shared/ui-config.ts`；
  - `NotificationsPopover.tsx`、`notifications.ts`；
  - `server/automations/service.ts`（暂停、补跑）。
- **截图**：
  - 已有：skill-env。
  - 新增：`apps-explore`、`app-create-dialog`、`app-consent`、`app-settings`、`skill-upload`、`agent-editor`、`agent-quality`、`personalization-memory`、`ui-config-card`、`notifications`。

### W7 团队、账户与排查总览（15 页）

| 页面 | 类型 |
|---|---|
| team/roles | 概念 |
| team/invite-roles、members-manage、kumi-settings、model-connections、audit-data、sharing-publish | 操作 |
| account/plans-billing、usage、profile | 操作 |
| account/privacy-security | 概念 |
| troubleshoot/index、connections、plans-limits、access | 排查 |

- **要读的代码**：
  - `src/app/permissions.ts`、`docs/API.md`「角色」；
  - `features/settings/*`（nav.ts、members/*、assistant/*、PermissionsSection、MyAutoApprove、providers/*、audit/*、DataPage、SharingPage、PublishPage、ConnectedApps）；
  - `billing/*`（BillingPage、UpgradeDialog、SeatDialog、UsagePage、OfflineInvoiceView）；
  - `shared/billing/plans.ts`、`entitlements.ts`、`errors.ts`、`models.ts`；
  - `AccountDialog.tsx`、`AccountMenu.tsx`、`features/auth/*`、`ReauthDialog.tsx`、`StatusScreens.tsx`；
  - `docs/ARCHITECTURE.md`「个人信息打码」「计费」、`server/engine/external-content.ts`、`DataPage` 的保留期文案。
  - 注意：中国区已移除，套餐只写美元价，线下付款只写日本請求書的那条路径。
- **截图**：
  - 已有：members-invite、connected-apps。
  - 新增：`roles-matrix`（自绘表，不截图）、`kumi-settings-permissions`、`model-connections`、`audit`、`billing`、`usage`、`upgrade-dialog`、`account-dialog`、`data-storage`。

### W8 开发者指南与配方（14 页）

| 页面 | 类型 |
|---|---|
| dev/overview、dev/agent-readable | 概念 |
| dev/mcp-connect、skill-quickstart、app-quickstart | 快速开始 |
| dev/mcp-concepts、mcp-manage、api-guide、skill-debug、app-sdk、ontology-format | 指南 |
| dev/recipes/read、write、build | 配方（30 个） |

- **要读的代码**：
  - `server/mcp-server/*`（server.ts 的 INSTRUCTIONS、tools/*、confirm.ts、hosts.ts、rate.ts、resources.ts、prompts.ts、skills/*）、`server/oauth-server/*`；
  - `docs/API.md`「MCP 服务与 OAuth」「错误」「外部调用」「会话与运行」「评估」、`docs/ARCHITECTURE.md:80`；
  - `known-limitations.md`「外部 AI 客户端」；
  - `tests/mcp-server.test.ts`、`tests/helpers/mcp.ts`（真实调用方式）、`tests/security-apikey.test.ts`；
  - `server/skills.ts`、`validate_skill.py`、`skill-creator/SKILL.md` 与 `references/best-practices.md`；
  - `docs/APPS.md`、`server/engine/apps/manifest.ts`、`capabilities.ts`、app-creator 模板；
  - `shared/ontology/schema.ts`、`server/ontology/routes.ts`（导入导出）；
  - `shared/cards/schema.ts`、`server/integrations/schema.ts`。
- **截图**：
  - 已有：connected-apps、skill-env。
  - 新增：`oauth-consent`、`mcp-confirm-page`、`api-keys`。
- **依赖**：配方 JSON 等 E 包的示例文件。W8 可以先写结构与文字，E 包交付后再填 JSON。

### E 工程包：生成参考与站点机制（不计入写作包；产出 11 篇生成参考页及其手写导言）

1. `scripts/help-ref/gen.mjs` 与 `npm run gen:help-ref`（含 `--check`）；`help/api/openapi.yaml`、`errors-catalog.yaml`、`errors-ignore.yaml`、`limits-catalog.yaml`；`help/agent-examples/*`。
2. 测试：`tests/help-reference.test.ts`（`--check`、OpenAPI 契约、错误码扫描、示例校验、顺带 `build:mcp-app --check`）、`tests/help-coverage.test.ts`。
3. 帮助站：
   - 参考组件（McpToolTable、ErrorTable、LimitTable、SchemaDoc、Example）；
   - `.md` 端点渲染这些组件；
   - `/agent/*.json` 静态端点；
   - llms.txt 改版（加「For agents」节、分区顺序、type / audience）；
   - `llms-dev.txt`；
   - `check-coverage.mjs`；
   - frontmatter schema 扩展（`content.config.ts`）；
   - 旧地址重定向；
   - `nav.mjs` 按 §1.3 重排。
4. 11 篇 `dev/ref/*` 页的手写导言（每篇 ≥ 400 字）。
5. `read_help` 工具（§5.7）：服务端工具、`KUMI_HELP_URL`、来源行「帮助中心」、稳定性矩阵 3 题、`.env.example` / DEPLOY / README / ARCHITECTURE 同步。
6. 截图脚本：加入各包列出的约 55 张新截图，三语重截。
7. 要读：
   - §5 全部；
   - `scripts/gen-builtin-skills.mjs`、`scripts/brand/gen-brand.mjs`、`scripts/build-mcp-app.mjs`（`--check` 先例）；
   - `tests/engine-skill-creator.test.ts:268`、`tests/brand.test.ts:161`；
   - `server/store.ts:121`（ApiError）、`server/api.ts:2415`（错误序列化）；
   - `shared/billing/*`、`server/mcp-server/*`、`server/oauth-server/metadata.ts`；
   - `help/src/pages/*`、`help/scripts/*`；
   - `server/engine/deferred-tools.ts`、`external-content.ts`、`safeFetch`。

### 7.1 页数与字数估计

| 包 | 页数 | 估计中文字数（不含生成表格） |
|---|---|---|
| W1 理念、首页、术语、更新日志 | 14 | 约 2.8 万 |
| W2 开始、角色、场景 | 15 | 约 2.6 万 |
| W3 会话、答案、资产库 | 15 | 约 2.5 万 |
| W4 本体与口径 | 15 | 约 2.6 万 |
| W5 连接与主动 | 15 | 约 2.5 万 |
| W6 应用、能力、通知 | 15 | 约 2.4 万 |
| W7 团队、账户、排查 | 15 | 约 2.3 万 |
| W8 开发者指南与配方 | 14 | 约 3.0 万（配方含大量 JSON，另计） |
| E 生成参考 | 11 | 导言约 0.5 万，表格由生成器产出 |
| **合计** | **129 篇** | **约 21 万字**（第一版中文 29 页约 5 万字符，含 frontmatter） |

英文、日文照同一结构翻译，各 129 篇，全站约 387 页。

### 7.2 顺序

1. **E 包第 1–3 项**与 **W1** 先开工（W1 定稿理念措辞，E 包定好生成数据与组件）。W2–W8 同时开写。
2. W1 理念页审过后，W2–W8 统一过一遍「相关理念」和措辞。
3. 每包内部：先写概念页并审过，再写操作页。
4. 全部中文审过 → §6 问答验收（缺口回到对应的包）→ 通过后翻译英日 → 三语截图 → 构建、死链、覆盖检查、搜索实测。
5. 协调者逐包抽读至少 3 篇，再交给用户验收。

---

## 8. 与第一版相比改了什么（给评审看）

| 方面 | 第一版 | 第二版 |
|---|---|---|
| 主线 | 1 篇「Kumi 是怎么工作的」 | 总纲「一切都是资产」+ 10 条展开，首页与每个分区都从这里讲起 |
| 组织方式 | 按功能列文章 | 按资产类型；每个主题隐式按「是什么 → 为什么 → 怎么做」排；理念 → 概念 → 操作 → 参考 |
| 覆盖 | 29 页，约 20% 的能力 | 129 页，129 行能力 100% 覆盖，有覆盖检查 |
| 深度 | 1,200–2,100 字，以操作为主 | 按 7 类页面的必含部分与字数下限；8 维打分；独立审稿 |
| 场景 | 无 | 8 个「场景 = 资产组合」的场景页，外加 1 篇总览 |
| 给 Agent | llms.txt 与每页 .md | 从代码生成的 MCP / OAuth / REST / 错误码 / 限额 / 格式参考（JSON + 页面），随代码由测试校验；30 个配方；llms.txt「For agents」节；`llms-dev.txt`；Kumi 产品内 `read_help` |
| 验收 | 构建、死链、搜索 | 加上 50 + 30 题只看文档作答，100% 通过；Kumi 在产品里引用帮助站 |
