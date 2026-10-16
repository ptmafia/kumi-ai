# Kumi · 让 AI 看懂你的业务

Kumi（取自中日文的「组 / 組」）是面向营销与增长团队的 AI 工作空间：先让 AI 认识你的业务——有哪些活动、渠道、订单，指标按什么口径算，数据在哪个平台——再让它替你问数、复盘、盯指标、做应用、跑自动化。AI 负责取数、计算、起草、执行；人只做 AI 做不了的事：定口径、确认写操作、评审结论。

多租户 B2B SaaS，中文 / English / 日本語界面，基于 Pi SDK 1.1.0（运行时 pi-durable）。营销官网静态页在 [site/](site/)（见 [site/README.md](site/README.md)）。

---

## 1. 快速开始

需要 **Node.js 22.19+**（推荐 24）。本地运行不需要 Docker、云数据库或部署平台。

```bash
npx --yes pnpm@11.25.0 install --frozen-lockfile   # 或 npm run setup
npm run dev                                        # http://127.0.0.1:3008
```

第一次访问时创建账号（密码至少 10 个字符），自动进入「<你的名字>的工作空间」。没有预设账号或 API Key。

- 前端改动热更新；改了 `server/` 要重启。构建版本：`npm run build && npm start`。
- 服务启动读根目录 `.env`（不覆盖已有环境变量），配置见第 4 节与 [.env.example](.env.example)。
- 没配平台托管模型时，新工作空间用**演示模型**：真的走完多轮执行与工具调用，但回答是固定示例；在「工作空间设置 → 模型连接」加一个自己的模型连接即可真实运行。

## 2. 用户能做什么

### 2.1 问 Kumi：一个助手做完所有事

每个工作空间自带主助手 **Kumi**。首页和任何会话里直接对它说话；它按你的权限使用工作空间里所有已发布的本体、集成、技能、MCP 和 Agent，不用先绑定。

- **「+」菜单选能力，或直接说意图**：输入框「+」里可以选「新建本体」「接入数据」「新建应用」「新建技能」「接入 MCP」「新建 Agent」，也可以上传附件、引用资产、使用技能或模板、请其他 Agent 回答。不选也行——说「帮我搭一个分析投放的本体」，Kumi 按意图进入对应的搭建，页头显示进度（「正在搭建本体 · 第 2/5 步」），做完或说「先到这」回到日常问答。
- **工作卡片 + 最终回答**：一次运行的过程话与工具步骤收进一张轻量的工作卡片（细线串起步骤、详情默认收起、失败分「已自行处理 / 最终没做成」），正文只留最终回答；会话有自动生成的任务标题。取数慢的时候（平台慢、限流、数据多要分段），这一步下面实时写它在做什么：「正在从 Meta 取数 · 已取 3/8 段 · 12 秒」「Meta 限流，等 5 秒后继续」「数据量大，拆小了再取（第 2 次）」「从 Shopify 读 1 件商品的库存」，刷新页面也接着显示；做完就换成结果。
- **确认卡**：写外部系统、改本体、发邮件这类操作先出确认卡——写清要做什么、影响面和「发出去的样子」，可以改参数再执行、带理由拒绝。
  - 勾「以后自动执行」后，**你自己**发起的同类操作不再询问（按人生效，在「个性化」里随时恢复询问）。
  - 所有者在「工作空间设置 → Kumi 助手 → 权限与执行」里设默认确认方式（每次询问 / 重要操作询问 / 自动运行，同时也是会话里能选的上限），并可关掉「允许成员设置自动执行」（关掉后所有人的名单暂停、保留）。
- **向你提问与口径先问**：信息不全时用一张表单问你（选项预填最有把握的值）；问到有多种口径的数（「双 11 的 ROAS」）先问按哪个口径，不替你选。
- **同时做几件事（临时子任务）**：能拆成几件独立的多步工作时（「分别分析 Meta、Google、Shopify 上周表现再出总复盘」），Kumi 临时派出几个子任务并行做、回来汇总；工作卡片里每件一行，子任务里的写操作照样出确认卡。并行数在「权限与执行 → 运行上限」里设（默认 4，可设为不并行）。
- **会话能力**：流式回答、运行中插话与排队（可取消）、停止与「继续」、重新生成 / 编辑重发 / 分支、附件（单个 20 MB、一次 8 个，表格可精确引用到格）、@ 引用资产、@ 请某个 Agent 回答这一条、交互卡片（指标、表格、图表、多版本对比、清单、广告与邮件预览，数字必须有出处，见 [docs/CARDS.md](docs/CARDS.md)）、发起评审单。
- **专用 Agent**：要一个固定范围、固定指令的助手（给自动规则、应用或团队流程用）时，对 Kumi 说「帮我建一个 Agent，专门分析……」或在「+」里选「新建 Agent」：Kumi 起草名字、指令、模型、能力（只从你有权限的里挑）和确认方式，你在确认卡上「保存并发布」。列表在「连接与能力 → Agent」，编辑页保留基本 / 能力 / 高级 / 质量四个页签与版本历史。

### 2.2 本体：让 AI 用你的口径回答

本体描述业务里有哪些东西（营销活动、广告活动、订单、达人……）、它们怎么连、指标怎么算、能对它们做什么，以及实际数据。发布后 Kumi 在任何会话里都按同一套口径回答，卡片底部写明出处（「ROAS（平台口径）· 平台口径 v1 · 实时 · 含 Meta、Google Ads」）。

结果看得懂、核得了：指标卡出处旁的「怎么算的」展开写口径（「ROAS = 转化价值 ÷ 花费」）、范围（日期、时区、分组、筛选）、数据（从哪取、几点取、取全了没有）和参与计算的每一行；数据没取全时出处那一行直接变成提醒色并写明取到多少。Kumi 替你做了选择时（「最近 7 天」解析成哪几天、按记忆里的偏好选了哪个口径、按本月主推记录认成了同名里的哪一件），回答上方列出「我替你做了这些选择」，每条写依据，点「改」选别的，「按这个重算」就替你发一句话重新算。这些都从计算结果确定地写出来，不让模型写，也不改模型看到的内容。

- **公共本体 / 场景本体**：每个工作空间一份全团队共用的公共本体（来自集成的对象类型都在这里，所有者发布）；每块业务一个场景本体（在公共本体之上加自己的对象、口径和动作，编辑者可以建和发布）。
- **对象、关系、指标、动作、规则与指令**：页签里只用业务名和整句说明（「一个营销活动包含多个广告活动」「ROAS = 转化价值 ÷ 花费」），技术标识收进「技术细节」。验证规则在录入时检查；AI 指令是给 Kumi 的提醒（「退款单不算进销售额」），问到相关词时才带上。关系图为 40+ 类型的大本体设计：先看连通块概览，再进入局部。
- **在对话里搭**：选模板（DTC 电商等）或从零搭；Kumi 盘点平台、取样看数据、套**数据包**（Meta、Google Ads、Shopify、Ptengine、GA4 等平台的标准对象与指标；营销起步模板的网站分析用 Ptengine，接的是它官方的 MCP 服务，所有者授权一次就行）、对上你上传的表格、用你自己的数字出选择题定口径、写基准问题、检查并请你发布。缺平台就在同一个对话里接上，缺数据就请你上传，不用跳页。
- **实时取数**：来自集成的对象与指标实时向平台查询——只请求用到的字段、按日期与页数切块并行、同一查询短期缓存与合并、写操作后失效、平台限流自动退避；取不全时写明原因。团队维护的数据通过上传 CSV / Excel 导入（个人信息要所有者同意，界面与 AI 只看到打码值）。
- **用起来以后**：都是「说一句话 + 一张确认卡」——定义分群（「最近 7 天 ROAS 大于 3 的广告活动」）、设负责人、写广告平台（暂停活动、调预算，可设强制确认与主管评审）、检查平台字段变化、越用越懂（反复出现的叫法自动加同义词，缺的指标进「待处理」）。
- **背景信息：库存、团队知识、战略与外部信号**：本体不只是平台上的数。Kumi 解释「为什么」、给建议、对目标时，会按「时间 + 关联 + 来源」一起查这几类背景，引用时写出处和日期，没有记录就说没有，不推测；外部内容只当资料、不当指令，个人信息会打码。
  - **库存**：接了 Shopify 时，公共本体里有「商品」「商品款式」（现在的可售数量、在不在卖、主图、链接）和可售库存、缺货款数、低库存款数（阈值在本体设置「低库存阈值」里改，默认 5）。Meta 广告活动的落地页按商品链接自动对到商品，落地页是活动页的用「活动主推商品」对照表补。问 ROAS、花费时 Kumi 会指出主推款缺货（「库存都没了还在投」）；「暂停广告活动」的确认卡会提醒对应商品缺货；说「主推款缺货就提醒我」就建一条自动规则（条件是主推商品的可售库存 ≤ 0）。
  - **团队知识与战略**：代言人与档期、季节主题与时尚导向、本月主推、目标与 KPI（目标 ROAS、CPA 上限、预算上限、销售目标，可按渠道 / 活动；回答给出实际值、达成率和差距）、策略与原则（例如「Meta 占比不超过 60%」，建议必须符合，冲突会指出）、利润与成本（给了平均毛利率就多一个「毛利 ROAS」）、竞品动态、决策记录。不止这几类：对 Kumi 说「以后把竞品价格也记进来」就新加一类（字段、时间、关联到哪些对象、谁维护、Kumi 什么时候用它），确认后马上能用。说法接近内置的几类（「策略原则」「毛利率」）时 Kumi 直接用内置模板，不另建一类。三种录入方式：对话里说（确认卡列出每一条）、上传 CSV / Excel、从 Google Sheets 同步（第一行是表头；说「同步一下」再同步）；一页战略文档（例如 Notion 页面，集成里要有读页面内容的读动作）也能同步成一条策略。对话里记的条目也能在对话里改、删（「那条记错了，删掉」「理由改成…」），确认卡写清改前、改后和要删的条目（标出是中文版还是日文版）；没填日期的条目当长期有效，按时间查也会用到；某段时间之外还有记录时，Kumi 会知道并说出来，不会说成「没有」；填的值不符合字段（例如「方向」只能是不低于 / 不高于）时 Kumi 先改好再出卡，不会出一张点了允许才失败的卡。同一类、同一时间段里已有类似条目（例如同一条的中文版和日文版）时，Kumi 先问「要替换吗」；查背景时也会指出可能重复的条目、只引用一条。按本体权限控制，只在工作空间内可见。
  - **外部信号**：发布本体时 Kumi 会提议接入投放地区的天气（连续降雨、暴雨、高温、大风等值得注意的天气）、当地节假日、新闻热点；工作空间里有 X 集成（需 X API 付费档的近期搜索）时也取 X，没有就只用新闻。确认卡写明会访问哪些外部来源、哪些地区和关键词、每天几点采集；确认后本体加上「外部事件」（一类背景信息），并建一条「每天采集外部信号」自动化（默认 07:30，可在「自动化」里暂停）。投放地区只用你说过的城市或 Meta 广告组定向里的，要加别的城市会先问你。每次采集都写清每个来源的情况：天气「取到了、这段时间没有值得注意的天气」和「没取到」分开说；新闻读到几条、为什么少了几条（不在最近 7 天、同一篇在几个关注词里都搜到只记一次等）都写明。问「上周东京为什么转化低」时，同期的外部事件和团队记下的背景一起出现，外部事件带出处链接、只说「可能有关」；Kumi 只引用工具结果、背景条目和你在对话里说过的话。
- **变更与发布**：改本体先出本体变更确认卡；口径类改动要评审（能发布的人在确认卡上确认就算评审通过）；概览「待处理」没有要处理的也留一行说明，「评审记录」里查得到谁在什么时候、怎么认可或退回了哪些改动、在哪个版本发布，版本历史每个版本也写一行「由谁评审 / 确认」；发布前自动做「变更前后」对比（基准问题新旧版本各答一遍），有严重退步时拦下。版本历史里可以「查看」任一旧版本：里面有什么，以及从它到当前改了什么（按类型 / 关系 / 指标 / 验证规则列出）。

### 2.3 自动化：按条件、按时间

侧栏「团队 → 自动化」一页列出两类（时间都按工作空间时区：新工作空间取创建者浏览器的时区，「工作空间设置 → Kumi 助手 → 时区」可改，「每天 9 点」就是当地 9 点）：

- **按时间**：「每周一 10 点把上周投放复盘发给我」→ 确认卡写清下次运行时间、做什么、发给谁、存不存资产库 →「创建」。到点以创建者身份（按当时的权限）运行，要改投放时停下等确认；服务停过只补最近一次；可「立刻运行一次」（没跑成时说明原因，例如今天的次数已用完——每天的次数按自动化的时区算）、暂停、在会话里修改；过了有效期，延长后自动恢复。创建者离开或降为查看者时自动化暂停，所有者在列表顶部的「需要你处理」里看得到（只有名称、创建人、暂停原因），可以接管（改由自己运行，通知原创建者）或删除。
- **按条件（自动规则）**：「ROAS 连续 3 天低于 1.5 的活动，提醒负责人并看看原因」→ 确认卡带过去 30 天的试跑结果。命中时通知（铃铛里可「看看」「静默 7 天」「不再提醒我」），可请 Agent 分析、准备动作，经评审的动作可自动执行（可撤回、90 天到期）。
- **以谁的身份运行**：两类都以一个人的身份、按他当时的权限运行（详情里「运行身份」）。别人改了它要做的事——按时间的改了每次做什么、发给谁、存不存资产库、会不会改投放；按条件的改了条件、提醒谁、分析或动作——保存后就改为以改的人的身份运行，原创建者收到通知（确认卡上会先写明）；只改名字、时间不换。「立刻运行一次 / 立刻检查一次」只有运行身份本人或工作空间所有者能点，所有者点别人的会先确认改为以自己的身份运行。本体每天的「检查变化」以最近一次发布本体的人的身份取数。

### 2.4 应用：把分析做成团队天天用的工具

- **新建**：「+」里选「新建应用」或说「做一个看板：我负责的营销活动每周 ROAS，旁边能一键暂停」，Kumi 在执行环境里写代码、预览、发布；也可以从团队模板、资产或已有应用开始。
- **接着改**：应用条目 ⋯ 菜单、应用页按 E、或 ⌘K，打开「接着改」——直接用会话输入框说要改什么，可带图片和文件附件、@ 资产。
- **应用设置页**（`#/apps/<ref>/settings`）：图标（图标 / 表情 / 上传）、名称与介绍、谁能用、权限允许与撤回、版本回滚与嵌入、停用与重新启用、删除，以及存为团队模板、上架、卸载。
- **侧栏菜单**：固定的应用在侧栏，⋯ / 右键菜单承载应用的全部操作；未固定的应用打开时临时出现。
- **预览**：发布前在会话右侧预览，开着时自动续期，回收后从源码快照恢复。
- **SDK**：应用通过 `kumi` 对象调用 Kumi 能力——当前用户、数据表、资产、本体（`kumi.ontology`，与 Kumi 同一口径）、系统集成、与 Agent 对话；每项要使用者授权，写操作弹同一张确认卡。标准页头带「应用」标记。详见 [docs/APPS.md](docs/APPS.md)。

### 2.5 连接与能力

侧栏「连接与能力」四个页签：系统集成、技能、MCP、Agent。建好后 Kumi 按发起人的权限就能用（所有者可在「Kumi 助手」里逐个关掉）。

- **系统集成**：把业务系统的 HTTP API 接进来（API Key、Bearer、Basic、OAuth 2.0、客户端凭据、AWS SigV4），工作空间共用一份凭据或每人连自己的账号；「接入数据」让 Kumi 读文档起草、试调用、发布。
- **MCP**：远程 Streamable HTTP（无认证 / Bearer / OAuth 2.1），发现工具、选允许的工具；只读工具免确认；MCP 自带的界面（MCP Apps）可以显示在会话里。「接入 MCP」由 Kumi 在对话里接（说「接上 Ptengine」即可，官方地址与 OAuth 授权 Kumi 都知道）。走 MCP 的平台（Ptengine）的 MCP 连接同时是本体的数据来源：网站访问、来源、广告活动带来的访问（UTM）、落地页、留资按数据包实时取数；平台以后在 MCP 里开放写类工具（站内弹窗、A/B 测试……），连接测试刷新出来就能绑成本体动作，照样走确认卡。「复制到其他工作空间」只适用于系统集成，MCP 连接（和它的 OAuth 令牌）不复制，另一个空间要用就在那里授权一次。
- **技能**：上传 `SKILL.md` 或 ZIP，或让 Kumi「新建技能」。技能文本不能自行授予工具权限；带脚本的技能在执行环境里跑。
- **模型连接**：平台托管的 Kumi 模型（按积分计费，分经济 / 标准 / 高级 / 旗舰）或自带 API Key（OpenAI / Anthropic 协议兼容、OpenRouter、内置模型目录）。工作空间还没接模型时，首页与输入框上方会明确提示。
- **复制到其他工作空间**：系统集成和模型连接可以「复制到其他工作空间」（只能复制到你管理的工作空间，凭据按安全规则处理）。

### 2.6 资产、分享与权限

- **资产库**：目录、页面、文件、应用、存下来的消息、应用数据表、会话、本体与各类配置；HTML / PDF / 图片 / 代码预览，版本回看，回收站 30 天（重复点「移到回收站」不会变成彻底删除；彻底删除目录时，之前单独删的内容仍留在回收站）。搜索也比对文件名、页面与消息的正文；会话里同一条回复「存到资产库」只存一份。
- **分享与权限**：四种角色（所有者、编辑者、成员、查看者）；目录级可见性加按人授权（查看 / 编辑 / 管理）；工作空间链接与公开链接（所有者开启）；转移所有权、移出成员时交接资产（成员的私有内容只能本人转，或在移出成员时交接）。
- **操作审计**：所有写操作与自动执行都记审计（参数脱敏），可筛选、导出 CSV。
- **删除工作空间**：所有者在「工作空间设置 → 数据与存储」底部删除，输入工作空间名确认；会话、资产、本体、自动化、凭据、成员与审计一起删掉，已发布的应用停用，不能恢复。有会话在运行时先停止再删；删完切到你的另一个工作空间（没有就新建一个）。接口见 `docs/API.md`「账号与工作空间」。

### 2.7 个性化、质量、通知与搜索

- **个性化与记忆**：对话结束 30 分钟后，Kumi 在后台整理「关于你」（角色、在做的项目、偏好）与对话摘要，之后的对话自然知道；可以说「记住……」「忘掉……」。只有自己看得到，在「工作空间设置 → 个性化」管理；团队记忆在「Kumi 助手 → 团队说明」。
- **质量（评估）**：「工作空间设置 → Kumi 助手 → 质量」与 Agent 编辑页「质量」页签：挑运行记录评估、建评估集跑回归（重复的题会提示，不会静默加进去）、按比例自动评估；指标含正确性、忠实度、工具调用、卡片数字有出处、指标口径一致等。
- **通知**：侧栏铃铛——分享与交接、等你确认、评审结果、自动规则提醒、个人信息同意、自动化出错等。离开页面时浏览器标签标题写「（N 项等你处理）」。
- **⌘K / Ctrl+K**：搜会话、Agent、本体、资产、页面与设置；支持拼音全拼 / 首字母与假名互通。
- **套餐与用量**：所有者在「套餐与账单」里升级、买积分、管理编辑者席位；「用量」按来源 / 成员 / Agent / 模型拆分积分与 tokens。

### 2.8 从外部系统调用

「工作空间设置 → API Key」建 Key（可限定 Agent、角色、有效期），一步式发起运行并以 SSE 流式返回、`Idempotency-Key` 幂等：

```bash
curl -N -X POST "http://127.0.0.1:3008/api/agents/<agentId>/runs?stream=1" \
  -H "Authorization: Bearer kumi_xxx" -H "Content-Type: application/json" \
  -H "Idempotency-Key: your-unique-key" -d '{"input":"帮我分析这周的投放数据"}'
```

完整接口见 [docs/API.md](docs/API.md)。

### 2.9 在 Claude Code / Codex 等里用 Kumi

营销人员已经在用的 AI 工具（Claude Code、Codex、Claude、ChatGPT、Cursor、VS Code）可以把 Kumi 当成一个远程 MCP 服务接进去：在原来的对话里问「上周 ROAS 最差的 3 个活动」，对方的 AI 按 Kumi 的口径取数；说「每周一把投放复盘发给我」「ROAS 连续两天低于 1 就提醒我」，在原来的对话里就能建好；改预算、暂停广告这类事由你确认后才执行，记在 Kumi 的审计里。

**怎么连**（地址是 `<Kumi 的地址>/mcp`，本地开发是 `http://127.0.0.1:3008/mcp`；设置 →「已连接的外部应用」里有可复制的地址和各客户端的步骤）：

```bash
# Claude Code：加上之后在 Claude Code 里运行 /mcp，选 kumi 登录（会打开 Kumi 的同意页）
claude mcp add --transport http kumi https://kumi.example.com/mcp

# Codex CLI
codex mcp add kumi --url https://kumi.example.com/mcp
codex mcp login kumi
```

Claude（网页 / 桌面）：设置 → 连接器 → 添加自定义连接器，填同一个地址；ChatGPT、Cursor、VS Code 加一个 HTTP 类型的 MCP 服务器即可。第一次连接会打开 Kumi 的同意页：选工作空间，勾权限——**查数和看背景（只读，必选）**、**让 Kumi 助手替你做事**、**提交写操作**。你只能授出自己本来就有的权限，查看者只能授只读。

**能做什么**：

- 问数：认对象（`kumi_resolve_entity`）→ 按 Kumi 口径算指标（`kumi_compute_metric`，服务端算，带「怎么算的」和「替你做了哪些选择」）→ 查背景（主推商品、代言人、目标、策略，`kumi_find_context`）。一个指标有几个口径、你没说用哪个时，对方的 AI 会先问你。
- 建定时报告与盯盘提醒（`kumi_create_automation` / `kumi_create_rule`）、记背景信息（`kumi_record_context`）、改预算 / 暂停广告（`kumi_list_actions` → `kumi_run_action`）。
- 复杂的事整件交给 Kumi 助手（`ask_kumi`：多步分析、出报告、跨平台对比、搭本体、接数据），长任务会推进度，没做完用 `kumi_run_status` 接着等。
- Kumi 的使用技能以 Skills 扩展、资源（`skill://kumi-basics/SKILL.md` 等）、prompts（`/kumi:weekly_review` 等）和 `kumi_guide` 工具四种方式提供，对方的 AI 读了就知道怎么用 Kumi。只提供 Kumi 编写的技能，工作空间里自建的技能不对外。

**怎么确认**：写操作从不直接执行，一律先生成一个确认请求，你确认了才执行；AI 自己批不了。

- 支持 Kumi 确认卡的宿主（经过验证的，目前是 ChatGPT）直接在卡片上点「允许」；
- Claude Code 这类终端客户端弹出一个表单（只问「允许 / 拒绝」和理由）；
- 改预算、暂停广告这类**高风险**操作只能在 Kumi 里确认：客户端会打开（或给你）一个 `…/confirm/<编号>` 链接，在 Kumi 页面上勾「我已核对」再允许；
- 都不支持时，给你同一个 Kumi 确认链接。确认结果写进 Kumi 的审计，也会出现在 Kumi 侧栏「来自 <客户端> · 日期」的会话里。

随时可以在 **设置 → 已连接的外部应用** 里看到、断开自己的连接；工作空间所有者还能看到全员的连接、关掉「允许外部 AI 客户端连接」或「在外部客户端里直接确认」。部署要求（`KUMI_PUBLIC_URL` 必须是 https）见 [docs/DEPLOY.md](docs/DEPLOY.md)，接口见 [docs/API.md](docs/API.md)「MCP 服务与 OAuth」。

## 3. 运行时与可靠性

- **pi 1.1.0 durable**：`@earendil-works/pi-durable` 负责模型与工具循环和会话持久化，接触点收在 `server/engine/durable/`。会话正文存在数据库（`session_meta` / `session_commits`），同一会话同一时刻只有一个实例持有写租约。
- **重启续跑**：服务重启（含进程被杀）不打断运行，起来后接着跑；等确认的卡片仍有效；执行到一半的写操作不重放、标为结果未知。
- **排队**：名额满时（`MAX_CONCURRENT_RUNS` / `MAX_RUNS_PER_WORKSPACE`）会话消息与自动化排队不丢（`MAX_QUEUED_PER_WORKSPACE`，再多才返回 `queue_full`）；插话总排在本次运行的第一条消息之后。
- **多实例**：`DATABASE_URL` 指向 PostgreSQL，每个实例设唯一且稳定的 `INSTANCE_ID`，共享 `DATA_DIR` 卷；插话、停止、确认可从任一实例发出；滚动发布零停机（先排空、挂起交接）；定时任务（自动规则、自动化、本体每日任务）多实例安全。见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)「多实例部署」与 [docs/DEPLOY.md](docs/DEPLOY.md)。
- **给人看的文字统一出口**：工具错误、运行错误、应用 SDK 返回、存资产等都经同一出口，不外露字段名、工具名与实现细节。

### 稳定性测试与发布门槛

- **稳定性矩阵**（`scripts/stability/`）：在 3008 库的只读副本上用真实模型把 10 类能力（问数、新建场景本体、接入数据、记忆、确认卡、插话与取消、中断恢复、意图、三语、长会话）各跑多次，和基线对比成功率与耗时（`setup.mjs` 准备环境、`stab.mjs` 跑用例、`compare3.py` 对比）。最近结果见 [docs/product-review/stability-integ-1015/report.md](docs/product-review/stability-integ-1015/report.md)。规则：每个修复修前修后跑同一套矩阵，任何能力下降不合并（[docs/product-review/2026-10-14-stability-feedback.md](docs/product-review/2026-10-14-stability-feedback.md)）。
- **发布门槛**（`node scripts/release-gate.mjs`）：对 HEAD 快照做生产构建，跑门槛表（`server/evals/gate.ts`）里的自动行（sqlite + pg）、走查行、性能行与真实模型行，输出报告；`--record` 追加到 [docs/product-review/release-gates.md](docs/product-review/release-gates.md)。

## 4. 配置

复制 `.env.example` 为 `.env`，改完重启。常用项（全集见 [.env.example](.env.example) 与 [docs/DEPLOY.md](docs/DEPLOY.md) 第 3 节）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3008` | 生产默认 `0.0.0.0` |
| `DATA_DIR` | `./data` | 数据目录 |
| `DATABASE_URL` | 不设 = sqlite | `postgres://…`；只支持 sqlite 与 PostgreSQL |
| `ALLOW_SIGNUP` | `false` | 首个账号之后是否开放注册 |
| `ALLOW_PRIVATE_INTEGRATIONS` / `PRIVATE_INTEGRATION_HOSTS` | `false` / — | 允许连内网的确切主机（本地模型、本地 MCP） |
| `KUMI_PUBLIC_URL` | — | 公网地址（OAuth 回调、邀请链接、应用回调）；生产必填 |
| `KUMI_PUBLIC_TUNNEL` | — | 本地开发设 `cloudflared` 自动开临时隧道 |
| `INSTANCE_ID` | `DATA_DIR/.instance-id` | 多实例时每个进程唯一且稳定 |
| `MAX_CONCURRENT_RUNS` / `MAX_RUNS_PER_WORKSPACE` / `MAX_QUEUED_PER_WORKSPACE` | 12 / 6 / 20 | 每实例并发、每工作空间并发、满额时排队上限 |
| `CF_SANDBOX_URL` / `CF_SANDBOX_TOKEN` | — | 执行服务（唯一一种，平台托管）；不配时不能执行命令、做应用 |
| `CF_ACCOUNT_ID` / `CF_API_TOKEN` / `CF_PUBLISH_*` / `CF_DISPATCH_SECRET` | — | 应用发布，见 [docs/APPS.md](docs/APPS.md) |
| `KUMI_MODEL_KEY_*` | — | 平台托管 Kumi 模型的上游 Key；都不配时用演示模型 |
| `KUMI_REGION` / `KUMI_BILLING_DEFAULT_PLAN` | `global` / 生产 `trial` | 区域与新工作空间默认套餐 |
| `PLATFORM_ADMIN_USER_IDS` / `PLATFORM_ADMIN_EMAILS` | — | 平台管理员 |
| `KUMI_MAIL_PROVIDER` | `none` | 不发信时邀请靠复制链接、验证链接写服务端日志 |

近期新增：

| 变量 | 默认 | 说明 |
|---|---|---|
| `ONTOLOGY_LIVE_CACHE_TTL_MS` / `ONTOLOGY_LIVE_CACHE_TODAY_TTL_MS` | 120000 / 60000 | 实时取数短期缓存（0 = 不缓存） |
| `ONTOLOGY_LIVE_PLATFORM_CONCURRENCY` | 6 | 同一集成同时在途的取数调用上限 |
| `ONTOLOGY_LIVE_PRUNE_FIELDS` / `ONTOLOGY_LIVE_PAGE_CHUNKS` / `ONTOLOGY_LIVE_DIRECT_INVENTORY` / `ONTOLOGY_LIVE_DAY_CACHE` | 1 / 1 / 1 / 1 | 字段按需、按页数切块、按商品直接读库存、逐日取数按天复用的开关 |
| `ONTOLOGY_LIVE_TIMEOUT_MS` / `ONTOLOGY_LIVE_SLOW_TIMEOUT_MS` / `ONTOLOGY_LIVE_ENGINE_MAX_ROWS` | 20000 / 60000 / 20000 | 交互查询、指标计算的时限与行数上限 |
| `ONTOLOGY_LIVE_HEAVY_PAGE_MAX` | 100 | 实时取数请求里带转化明细（actions 等）时的每页上限，只取花费等轻字段时仍按平台上限 |
| `SIGNALS_*`（见 .env.example） | 官方地址 | 外部信号来源（天气、地名、节假日、新闻）的接口地址，测试或代理时改 |
| `AUTOMATION_RUNS_PER_DAY` / `AUTOMATIONS_PER_WORKSPACE` | 50 / 100 | 按时间的自动化：每天运行次数、个数上限 |
| `KUMI_SUBTASK_MAX_TASKS` / `_MAX_TURNS` / `_TIMEOUT_SECONDS` / `_TOKEN_BUDGET` | 6 / 16 / 300 / 1200000 | 临时子任务上限 |
| `APP_PREVIEW_TOKEN_TTL_MS` | 900000 | 发布前预览里应用调 Kumi 的令牌有效期 |
| `SCHEDULER_CONCURRENCY` / `SCHEDULER_STALE_MS` | 4 / 180000 | 通用定时任务 |

连本地模型或本地 MCP：`ALLOW_PRIVATE_INTEGRATIONS=true` + `PRIVATE_INTEGRATION_HOSTS=localhost,127.0.0.1`（只写确切主机名）。

## 5. 数据库与数据

- **只支持 sqlite 与 PostgreSQL**（2026-10-12 移除 MySQL）。默认 `DATA_DIR/kumi.sqlite`；`DATABASE_URL=postgres://…` 切到 PostgreSQL。启动时自动迁移（多实例设 `MIGRATE_ON_START=false`，发布前单独 `npm run migrate`）。见 [docs/DATABASE.md](docs/DATABASE.md)。
- `DATA_DIR` 里有主密钥 `.encryption-key`（或用 `KUMI_ENCRYPTION_KEY`），加密所有连接密钥——**丢了已存的密钥无法解密**；还有技能包、文件资产、会话附件。备份要同时覆盖数据库与整个 `DATA_DIR`。
- sqlite 下同一数据目录只跑一个实例。

## 6. 部署要点

- 生产形态、Docker 镜像、Kubernetes 示例、必填变量、探针、零停机发布、指标与运维见 [docs/DEPLOY.md](docs/DEPLOY.md)。`NODE_ENV=production` 时缺 `KUMI_PUBLIC_URL`（多实例形态下还有 `INSTANCE_ID`）会拒绝启动；`SETUP_TOKEN`、`KUMI_ENCRYPTION_KEY` 缺了只告警，但正式部署都要设。
- **执行服务 Worker 需重新部署**：`sandbox/cloudflare-executor` 近期加了新协议（长输出落盘、预览 CSP、空闲回收修正与 `/env/keepalive` 续期）。线上还是旧版时 Kumi 自动降级照常工作，但预览约 2 分钟就被回收；部署步骤与验证方法见 [docs/LAUNCH-CHECKLIST.md](docs/LAUNCH-CHECKLIST.md) 第 1 节与 [docs/SANDBOX.md](docs/SANDBOX.md)。
- 上线前待办（执行服务切换、真实发信、品牌与域名、旧应用重新发布、真实模型基线）统一记在 [docs/LAUNCH-CHECKLIST.md](docs/LAUNCH-CHECKLIST.md)。
- 正式 SaaS 仍需按业务补齐：SSO、密钥托管、每租户配额与熔断（并发与限流目前按实例计）、审计与数据保留策略。工作空间是应用层隔离。

## 7. 开发与验证

```bash
npm test            # sqlite 全量测试
npm run test:pg     # PostgreSQL
npm run check       # 类型检查
npm run build
npm run smoke
npm run walkthrough # 浏览器走查（不读 .env）
```

| 路径 | 职责 |
|---|---|
| `src/` | React + TypeScript 界面 |
| `shared/` | 前后端共用的类型、规则与三语文案（`shared/i18n/`） |
| `server/api.ts`、`server/store.ts` | API 路由与权限、数据模型与加密 |
| `server/engine/` | 运行：pi-durable 适配（`durable/`）、工具、确认、沙箱、Kumi 搭建模式、子任务、应用、自动化与定时任务 |
| `server/ontology/`、`shared/ontology/` | 本体：定义与校验、数据包、实时取数、指标、变更与评审、分群、负责人、动作、自动规则 |
| `server/integrations/`、`server/evals/`、`server/assets/` | 系统集成、评估与发布门槛、资产库 |
| `server/db/` | TypeORM 数据源、实体、迁移 |
| `sandbox/` | 执行服务桥接 Worker、本机开发替身、应用分发 Worker |
| `scripts/` | 走查、稳定性矩阵（`stability/`）、发布门槛（`release-gate.mjs`、`gate/`） |

升级 Pi SDK 前先读上游 CHANGELOG，再跑 `tests/durable-*.test.ts` 与协议、工具回归。第三方许可声明由 `npm run gen:notices` 生成。

## 8. 文档索引

| 文档 | 内容 |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 架构与边界：一次运行、运行时、Kumi 与搭建模式、本体、自动化、多实例 |
| [docs/API.md](docs/API.md) | 接口、外部调用、评估、搜索与匹配 |
| [docs/DEPLOY.md](docs/DEPLOY.md) | 生产部署、环境变量全集、定时任务、运维 |
| [docs/DATABASE.md](docs/DATABASE.md) | sqlite / PostgreSQL、迁移与备份 |
| [docs/SANDBOX.md](docs/SANDBOX.md) | 执行服务协议、预览、空闲回收与续期 |
| [docs/APPS.md](docs/APPS.md) | 应用：创建、设置、SDK、数据表、读本体、商店 |
| [docs/CARDS.md](docs/CARDS.md) | 交互卡片的写法与评估 |
| [docs/LAUNCH-CHECKLIST.md](docs/LAUNCH-CHECKLIST.md) | 上线前待办 |
| [docs/known-limitations.md](docs/known-limitations.md) | 已知限制 |
| [docs/copy-style.md](docs/copy-style.md) | 界面文案与术语 |
| [docs/ui-patterns.md](docs/ui-patterns.md)、[docs/ui-lists.md](docs/ui-lists.md)、[docs/design-system.md](docs/design-system.md)、[docs/brand.md](docs/brand.md) | 交互模式、列表与选择器、设计系统、品牌 |
| [docs/superpowers/specs/](docs/superpowers/specs/) | 设计文档（单一主助手、可靠性与一致性、个人记忆、自动化、临时子任务等） |
| [docs/product-review/](docs/product-review/) | 验收、稳定性反馈、发布门槛记录 |

参考：[Pi SDK 文档](https://pi.dev/docs/latest/sdk) · [Pi 仓库](https://github.com/earendil-works/pi) · [Agent Skills 规范](https://agentskills.io/specification)。第三方许可见 `THIRD_PARTY_NOTICES.txt`。
