# Kumi · 营销投放的数，一问就有

**投放和销售的数，问一句就有答案；哪里变了，Kumi 每天主动告诉你；要调整的，你确认后它才动手。**

Kumi（取自中日文的「组 / 組」）是给营销与增长团队用的：接上 Meta、Google Ads、Shopify、Ptengine、GA4（或上传一份表格），问「上周哪个活动 ROAS 最低」马上有带出处的答案；每天早上首页「今天」先替你看一遍昨天的关键数和值得注意的变化；要暂停广告、调预算，Kumi 准备好、出一张确认卡，你点了才执行。答案按团队认可的口径算，下次它还记得。Kumi 负责取数、计算、起草、执行；人只做 Kumi 做不了的事：定口径、确认写操作、评审结论。

多租户 B2B SaaS，中文 / English / 日本語界面，运行时是 pi 1.4.0（`@earendil-works/pi-durable`）。营销官网静态页在 [site/](site/)（见 [site/README.md](site/README.md)）。
用户帮助站在 [help/](help/)（Astro Starlight，中英日三语，独立构建与部署，和主项目互不依赖，见 [help/README.md](help/README.md)）。配了 `KUMI_HELP_URL` 时，用户问 Kumi 自己怎么用，Kumi 会查帮助站、引用原文并附链接。

---

## 1. 快速开始

需要 **Node.js 22.19+**（推荐 24）。本地运行不需要 Docker、云数据库或部署平台。

```bash
npx --yes pnpm@11.25.0 install --frozen-lockfile   # 或 npm run setup
npm run dev                                        # http://127.0.0.1:3008
npm run dev:local-cloud                            # 同上，并在本机带上执行服务与应用发布
```

- `npm run dev`：只起 Kumi。没有执行服务时不能执行命令、做应用，其余功能都能用。
- `npm run dev:local-cloud`：没有 Cloudflare 账号时的本机「云」。执行服务的每条命令经 Anthropic sandbox-runtime 隔离（只能写会话目录、读不到 `~/.ssh` 与 `.env`、出网只放包源白名单；macOS 直接可用，Linux 要装 `bubblewrap socat ripgrep`）；应用发布在 workerd 里跑真实的分发 Worker 与出网白名单，工具回调直接回本机。脚本会注入执行服务与发布相关的环境变量（`-- --no-dev` 只打印这些变量）。**上线必须使用 Cloudflare 账号**，生产环境指向本机会拒绝启动。见 [docs/SANDBOX.md](docs/SANDBOX.md)「本机开发」与 [docs/APPS.md](docs/APPS.md)「本地开发」。
- 第一次访问时创建账号（密码至少 10 个字符），自动进入「<你的名字>的工作空间」，Kumi 直接打开一段「开始使用 Kumi」的会话带你上手。没有预设账号或 API Key。
- 前端改动热更新；改了 `server/` 会自动重启。构建版本：`npm run build && npm start`。
- 服务启动读根目录 `.env`（不覆盖已有环境变量），配置见第 4 节与 [.env.example](.env.example)。
- 模型：没配平台托管模型时，新工作空间只读沿用你自己管着的另一个空间正在用的模型（不复制 Key）；一个可用的模型都没有时，Kumi 只说「Kumi 还没有可用的模型」并给一个下一步：在「工作空间设置 → 模型连接」接上一个。

## 2. 用 Kumi 做什么

每个工作空间自带主助手 **Kumi**。首页和任何会话里直接对它说话；它按你的权限使用工作空间里所有已发布的本体、集成、技能、MCP 和 Agent，不用先绑定。

### 2.1 第一天：聊几句就接上数据、拿到第一个答案

第一次进工作空间时，Kumi 直接打开会话「开始使用 Kumi」，不做导览、不弹浮层，每一步都能跳过、中途打字照常回答。

- **新建工作空间的人：孵化你的 Kumi。** 一开始什么都没有——侧栏只有新会话、等你处理、会话列表、工作空间和账号，顶部写着「孵化中 · 0 / 4」，首页是一块空白画布。Kumi 先讲清它做什么，再问你平时主要负责什么：点一个（广告投放 / 电商运营 / 内容·社媒 / 管团队），或者四个都不像时直接在输入框里用一句话说（「我负责一家护肤品牌的小红书和抖音投放」）——Kumi 读懂这句话，从固定的几样里选出侧栏放什么、「今天」先看什么、你的数据在哪，长出一个你自己的 Kumi；没来得及读懂时先按通用的样子长出来，确认后随时说一句就能改。点「直接开始」也会长出通用的样子。确认卡第一行给它起个名字（就是工作空间名），主按钮按你的数据来源：能一键接的「就用这个，接上 Meta」，其他平台「就用这个，在对话里接上 小红书」（Kumi 在这段对话里一步步带你接，也可以先上传表格），没说来源时「就用这个，选数据来源」；这一版界面成为团队默认 v1。也可以「换个平台」「先用示例数据看看」「以后再接」，或「改一改」说一句话调整。之后每长出一样真实资产——连接、本体、第一个答案（投放：上周花费、ROAS、最拖后腿的活动）、第一条自动规则（「今天」提醒，确认卡确认才生效）——真实侧栏的进度和首页的格子就亮一格，标「刚长出来」。四格亮齐变成「已孵化 · 日期」，7 天后不再显示。最后一张诞生记录：从 0 到 1 用了多久、按时间长出了哪些资产（每项能点开）、还能长出来的下一步；然后照旧可以叫上同事。
- **被邀请进来的人**：不孵化，直接用团队的界面——欢迎第一句说明是谁孵化的、谁已经接好了哪些数据 → 你的角色和团队默认不同时，一张界面对比卡建议在你自己的侧栏多放几个入口（只改你的）→ 团队的口径 → 点一个常问的问题直接得到答案 → 需要你的时候去哪里看；查看者只看欢迎、口径和最后一步，不孵化、不改界面。
- 「负责什么」存进「个性化 → 记忆」（能看能删），只用来挑推荐问题和「今天」先放什么。没走完的上手留在侧栏的会话里，输入框上方一行「接着做」。

**先答后建。** 之后任何时候问「昨天 Meta 广告花了多少？」而这个平台还没接时，Kumi 不反问，直接在这个会话里开始接（Meta、Google Ads、Shopify、GA4、Ptengine 这类有数据包的平台），你只做只有人能做的几步：确认建集成、填凭据或授权。接好后回到会话把问题答完，同时按数据包的**默认口径**生成并发布公共本体；首页出第一个真实的数、几个可以接着问的问题和一条口径提示（「看看」「确认」——确认后全团队都按这个算）。广告账户有多个时让你选一次；时区取创建者的，币种取平台返回的。要按自己的口径算、加团队的数据时，再「定制本体」。

### 2.2 每天早上：首页「今天」先替你看一遍

接上数据的第二天起，什么都不用配，「今天」最上面就是一行**昨天的数**：Kumi 回答用的口径里的关键指标（目标里的优先，再按 ROAS、花费、销售额、订单），每格写昨天的值和「比平时 +3%」（和前 7 天均值比），点一下就在对话里追问「拆开看看哪里变了」。下面最多 3 条今天值得看的事——「主推商品「银灰跑鞋」缺货了」「「2611_retarget」落地页跳出率升到 78%，广告还在花钱」「昨天 ROAS 2.10，比前 7 天均值低 16%」「ROAS 2.62，已达成目标 2.50」「14 个广告活动：Meta 活动 ROAS 连续走低」。每条一句结论、一行出处，一两个按钮：

- 「看看」开一个会话直接给答案（名单表、昨天与前 7 天的对照、目标进度），数字就是首页这一份、不重算；「准备暂停」直接出一张确认卡「暂停 13 个」，已经暂停的自动跳过并写明，你点一次允许；「去评审」「去确认」「重新授权」打开对应的页面。
- 只来自确定的检测，不让模型找话题：你收到的自动规则提醒、关键指标昨天与前 7 天均值比（变化 ≥ 15% 且偏离 ≥ 2 个标准差）、「目标与 KPI」的进度、「本月主推」缺货或库存低、等你处理的评审与动作、停了的自动化、需要重新授权的连接；按固定规则排出最重要的 3 条，没有就写「今天一切正常」。
- **广告落地页（Kumi 天生懂你的网站）**：接好广告平台（Meta / Google Ads）和 Ptengine 后，Kumi 每天按广告活动把两边对起来——广告还在照常花钱，这个活动带来的访问跳出率却比前 7 天高一截，或者广告点击了却没几次到了网站（落地页打不开、活动参数丢了）——就放进「今天」：跳出率飙升的主按钮是「准备暂停」，点了却没到网站的主按钮是「检查落地页」（可能只是活动参数丢了，先别急着停广告）。活动按落地页链接里实际带的活动参数（utm_campaign）或活动名称对上，对不上的不猜。接上 Ptengine 那一刻「今天」就重新看一遍，不用等到第二天。
- 后台每天 08:00（工作空间时区）起看一次全量、每个整点补一次增量，打开首页只读结果、不等。在会话里问「今天有什么要注意的」，Kumi 先用首页这一份再按需展开。
- 每条都写得清为什么：出处行末尾「为什么提醒」展开一句——异常写变化了多少、为什么超出平时的波动，规则写是哪条规则，库存写是哪条主推记录，广告落地页写钱怎么还在花、落地页哪里没接住。
- 还没接数据时，这里是一块起步卡：「接上数据后，Kumi 每天早上在这里告诉你哪里变了」，「接上数据」「上传一份表格」。
- 每天要看的看板也能放在这里：应用的 ⋯ 菜单「放到首页」，首页「今天」下面直接跑这个应用（最多 2 个，只改你自己的界面，能撤回）。
- 每条可以「今天先不看」「不再提醒这类」；一类连续几次没点会自动降为每 3 天、每 7 天出现。开关在「个性化 → 首页「今天」」。只按你自己的权限检测；查看者没有这一块。

### 2.3 问数与复盘：按团队口径回答，数字有出处

- **简单的数先出**：只问一个指标、一个时间（可带一个筛选）——「上周 Meta 花费」「How much did we spend yesterday?」「先週の広告費は？」——Kumi 直接按本体算、先放出数字卡片，说明随后补上；下面给 2–3 个顺手的下一步。口径有歧义、时间说不清、要分组排名时照常先想、该问就问。
- **看得懂、核得了**：指标卡出处写明口径与版本（「ROAS（平台口径）· 平台口径 v1 · 实时 · 含 Meta、Google Ads」），「怎么算的」展开口径、范围、数据从哪取几点取、参与计算的每一行；数据没取全时出处直接变成提醒色。Kumi 替你做了选择时（「最近 7 天」是哪几天、按记忆选了哪个口径），回答上方列出「我替你做了这些选择」，点「改」重算。
- **工作卡片 + 最终回答**：过程与工具步骤收进一张轻量的工作卡片，正文只留最终回答。取数慢时这一步下面实时写在做什么（「正在从 Meta 取数 · 已取 3/8 段 · 12 秒」「Meta 限流，等 5 秒后继续」），刷新页面也接着显示。
- **向你提问**：信息不全时用一张表单问你（预填最有把握的值）；有多种口径的数先问按哪个口径，不替你选。
- **同时做几件事**：能拆成几件独立的多步工作时（「分别分析 Meta、Google、Shopify 上周表现再出总复盘」），Kumi 临时派出几个子任务并行做、回来汇总；并行数在「工作空间设置 → Kumi 助手 → 权限与执行」里设（默认 4）。
- **会话**：流式回答、运行中插话与排队、停止与「继续」、重新生成 / 编辑重发 / 分支、附件（单个 20 MB、一次 8 个，表格可精确引用到格）、@ 引用资产、@ 请某个 Agent 回答、交互卡片（指标、表格、图表、多版本对比、清单、广告与邮件预览，见 [docs/CARDS.md](docs/CARDS.md)）、发起评审单。
- **「+」菜单或直接说意图**：输入框「+」里是上传附件、引用资产、接入数据、使用技能或模板、请其他 Agent 回答；「新建本体 / 应用 / 技能 / Agent」「接入 MCP」收在「创建」里。不选也行——说「帮我搭一个分析投放的本体」，Kumi 按意图进入对应的搭建，页头显示进度。

### 2.4 动预算、盯指标：说一句话 + 一张确认卡

- **确认卡**：写外部系统、改本体、发邮件这类操作先出确认卡——要做什么、影响面、「发出去的样子」，可以改参数再执行、带理由拒绝。卡上写明过期时间，过期就当场换成「确认已过期……没有执行」并给「重新发起」。勾「以后自动执行」后你自己发起的同类操作不再询问（在「个性化」里随时恢复）；所有者在「Kumi 助手 → 权限与执行」设默认确认方式，可关掉「允许成员设置自动执行」。
- **一次改多个，只确认一次**：「把这 13 个活动都暂停」——一张确认卡列出名字和编号尾号，不满足条件的跳过并写明；点一次允许，逐个执行（平台写操作不重试），回答里说清成了几个、哪些没成。
- **按条件（自动规则）**：「ROAS 连续 3 天低于 1.5 的活动，提醒负责人并看看原因」→ 确认卡带过去 30 天的试跑结果。命中时通知（「看看」「静默 7 天」「不再提醒我」），可请 Agent 分析、准备动作，经评审的动作可自动执行（可撤回）。
- **按时间（自动化）**：「每周一 10 点把上周投放复盘发给我」→ 确认卡写清下次运行时间、做什么、发给谁、存不存资产库。到点以创建者身份运行，要改投放时停下等确认；可「立刻运行一次」、暂停、在会话里修改。
- 两类都在「工作空间 → 自动化」一页，时间按工作空间时区（「Kumi 助手 → 时区」可改）。都以一个人的身份、按他当时的权限运行；别人改了它要做的事，就改为以改的人的身份运行并通知原创建者。创建者离开或降为查看者时自动化暂停，所有者可以接管或删除。

### 2.5 让 AI 认识你的业务：本体

本体描述业务里有哪些东西（营销活动、广告活动、订单、达人……）、它们怎么连、指标怎么算、能对它们做什么，以及实际数据。发布后 Kumi 在任何会话里都按同一套口径回答。

- **公共本体 / 场景本体**：每个工作空间一份全团队共用的公共本体（来自集成的对象类型都在这里，所有者发布）；每块业务一个场景本体（在公共本体之上加自己的对象、口径和动作）。页签里只用业务名和整句说明（「一个营销活动包含多个广告活动」「ROAS = 转化价值 ÷ 花费」），技术标识收进「技术细节」；关系图为 40+ 类型的大本体设计。
- **在会话里搭**：选模板或从零搭；Kumi 盘点平台、取样看数据、套**数据包**（Meta、Google Ads、Shopify、Ptengine、GA4 的标准对象与指标）、对上你上传的表格、用你自己的数字出选择题定口径、写基准问题、请你发布。缺平台就在同一个会话里接，缺数据就请你上传，不用跳页。
- **实时取数**：来自集成的对象与指标实时向平台查询——只请求用到的字段、按日期与页数切块并行、短期缓存与合并、写操作后失效、限流自动退避；取不全时写明原因。团队维护的数据上传 CSV / Excel 导入（个人信息要所有者同意，界面与 AI 只看到打码值）。
- **背景信息**：库存（接了 Shopify 时，主推款缺货会在问 ROAS、暂停活动时被指出）、团队知识与战略（代言人与档期、季节主题、本月主推、目标与 KPI、策略与原则、利润与成本、竞品、决策记录，也能说一句新加一类）、外部信号（投放地区的天气、节假日、新闻热点，每天采集）。Kumi 解释「为什么」、给建议时按时间 + 关联一起查，引用写出处和日期，没有记录就说没有；外部内容只当资料、不当指令。
- **用起来以后**：定义分群、设负责人、写广告平台（暂停活动、调预算，可设强制确认与主管评审）、检查平台字段变化、越用越懂（反复出现的叫法自动加同义词，缺的指标进「待处理」）。
- **变更与发布**：改本体先出变更确认卡；口径类改动要评审；发布前自动做「变更前后」对比（基准问题新旧版本各答一遍），有严重退步时拦下。版本历史可以查看任一旧版本及它到当前改了什么，「评审记录」查得到谁在什么时候认可或退回了哪些改动。默认口径只是起点，之后的改动照常走评审。

### 2.6 把分析做成团队天天用的工具：应用

- **新建**：「+ → 创建 → 新建应用」或说「做一个看板：我负责的营销活动每周 ROAS，旁边能一键暂停」，Kumi 在执行环境里写代码、预览、发布；也可以从团队模板、资产或已有应用开始。
- **接着改**：应用页按 E、应用菜单或 ⌘K，打开「接着改」，用会话输入框说要改什么。
- **打开**：侧栏底部「工作空间」菜单里是固定的应用（最多 3 个）与「全部应用」；⌘K 按名字打开；在会话里说「打开花费看板」，Kumi 回一个可点的链接。常用的应用也可以提到侧栏（见 2.8「界面也是一份资产」）。
- **放到首页**：每天都看的看板，在应用的 ⋯ 菜单里「放到首页」，它就在首页「今天」下面直接运行（最多 2 个；卡片头有「打开」和「从首页拿掉」）。
- **应用设置**（`#/apps/<ref>/settings`）：图标、名称与介绍、谁能用、权限允许与撤回、版本回滚与嵌入、停用与删除、存为团队模板、上架到商店。
- **SDK**：应用通过 `kumi` 对象调用当前用户、数据表、资产、本体（与 Kumi 同一口径）、系统集成、与 Agent 对话；每项要使用者授权，写操作弹同一张确认卡。详见 [docs/APPS.md](docs/APPS.md)。

### 2.7 接上平台与工具：连接与能力

「工作空间 → 连接与能力」四个页签：系统集成、技能、MCP、Agent。建好后 Kumi 按发起人的权限就能用（所有者可在「Kumi 助手」里逐个关掉）。

- **系统集成**：把业务系统的 HTTP API 接进来（API Key、Bearer、Basic、OAuth 2.0、客户端凭据、AWS SigV4），工作空间共用一份凭据或每人连自己的账号；「接入数据」让 Kumi 读文档起草、试调用、发布。
- **MCP**：远程 Streamable HTTP（无认证 / Bearer / OAuth 2.1），选允许的工具，只读工具免确认，MCP 自带的界面（MCP Apps）可以显示在会话里。说「接上 Ptengine」即可，官方地址与授权 Kumi 都知道；走 MCP 的平台同时是本体的数据来源。一个 Ptengine 账号能看几个站点时，和你广告落地页同一个域名的那个直接选好（不对随时在本体设置里换）。授权过期时只在真的要用它的回答里提醒，带「重新授权」。
- **技能**：上传 `SKILL.md` 或 ZIP，或让 Kumi「新建技能」。可执行脚本放在技能包的 `scripts/` 下（按 Agent Skills 规范，只执行这里的脚本），在执行环境里跑；技能文本不能自行授予工具权限。脚本要用自己的 Key 时，在 `SKILL.md` 的 `metadata.env` 声明变量名，值在技能详情「环境变量」里填（工作空间共用由所有者填，每个人也可以填自己的），只在执行这个技能的脚本时交给脚本；缺了的话回答下面直接给「填写」。见 [docs/SANDBOX.md](docs/SANDBOX.md)「沙箱里没有哪些凭据」。
- **Agent**：要一个固定范围、固定指令的助手（给自动规则、应用或团队流程用）时，对 Kumi 说「帮我建一个 Agent，专门分析……」：Kumi 起草名字、指令、模型、能力（只从你有权限的里挑）和确认方式，你在确认卡上「保存并发布」。
- **模型连接**：平台托管的 Kumi 模型（按积分计费，分经济 / 标准 / 高级 / 旗舰）或自带 API Key（OpenAI / Anthropic 协议兼容、OpenRouter、内置模型目录）。系统集成和模型连接可以「复制到其他工作空间」（只能复制到你管理的工作空间）。

### 2.8 团队协作与治理

- **资产库**：目录、页面、文件、应用、存下来的消息、应用数据表、会话、本体、界面与各类配置；预览、版本回看、回收站 30 天；搜索也比对正文。
- **分享与权限**：四种角色（所有者、编辑者、成员、查看者）；目录级可见性加按人授权；工作空间链接与公开链接；转移所有权、移出成员时交接资产。所有写操作与自动执行都记审计（参数脱敏），可筛选、导出 CSV。
- **个性化与记忆**：对话结束 30 分钟后，Kumi 在后台整理「关于你」（角色、在做的项目、偏好）与对话摘要；可以说「记住……」「忘掉……」。只有自己看得到，在「工作空间设置 → 个性化」管理；团队说明在「Kumi 助手 → 团队说明」。
- **界面也是一份资产**：对 Kumi 说一句「自动化我天天看，放回侧栏；首页先放等我处理的」，Kumi 给出改动前后对比的确认卡，点「应用」当场生效、随时撤回。能改：把「工作空间」菜单里的入口或应用提到侧栏（最多 6 个）、排顺序；首页「今天」显示哪些板块、按什么顺序；首页「今天」下面放哪几个看板（最多 2 个，在应用的 ⋯ 菜单或资产页里放）。新会话、等你处理、会话列表、「工作空间」入口、账号行、确认卡与权限提示改不掉。所有者维护团队默认，每人只存自己的改动；资产库里的「界面」资产可以对比、回退、恢复默认、分享给同事。
- **质量（评估）**：「Kumi 助手 → 质量」与 Agent 编辑页「质量」页签：挑运行记录评估、建评估集跑回归、按比例自动评估。
- **通知与搜索**：侧栏铃铛（分享与交接、等你确认、评审结果、规则提醒、自动化出错等）；⌘K / Ctrl+K 搜会话、Agent、本体、资产、页面与设置，支持拼音与假名。
- **套餐与用量**：所有者打开「套餐与账单」就能看清三件事——这个月付多少（套餐加额外编辑者席位的合计）、套餐包含什么；按现在的用法本周期大约用多少积分、会不会提前用完（按来源拆开）；积分用完后什么会暂停、什么照常、不会自动扣费。按月付、按年付都随时可以取消，用到期末、不再续费，已付的不退。预计一周内会在周期结束前用完时，所有者收到站内提醒和邮件，编辑者收到站内提醒。在这里升级、买积分、管理编辑者席位；「用量」按来源 / 成员 / Agent / 模型拆分。删除工作空间在「工作空间设置 → 数据与存储」底部（不能恢复）。

### 2.9 从外部调用

**API**：「工作空间设置 → API Key」建 Key（可限定 Agent、角色、有效期），一步式发起运行并以 SSE 流式返回、`Idempotency-Key` 幂等：

```bash
curl -N -X POST "http://127.0.0.1:3008/api/agents/<agentId>/runs?stream=1" \
  -H "Authorization: Bearer kumi_xxx" -H "Content-Type: application/json" \
  -H "Idempotency-Key: your-unique-key" -d '{"input":"帮我分析这周的投放数据"}'
```

完整接口见 [docs/API.md](docs/API.md)。

### 2.10 在 Claude Code / Codex 等里用 Kumi

营销人员已经在用的 AI 工具（Claude Code、Codex、Claude、ChatGPT、Cursor、VS Code）可以把 Kumi 当成远程 MCP 服务接进去：在原来的对话里问「上周 ROAS 最差的 3 个活动」，对方的 AI 按 Kumi 的口径取数；建定时报告、盯盘提醒；改预算、暂停广告由你确认后才执行，记在 Kumi 的审计里。

```bash
# Claude Code：加上之后在 Claude Code 里运行 /mcp，选 kumi 登录（会打开 Kumi 的同意页）
claude mcp add --transport http kumi https://kumi.example.com/mcp

# Codex CLI
codex mcp add kumi --url https://kumi.example.com/mcp
codex mcp login kumi
```

地址是 `<Kumi 的地址>/mcp`（本地开发 `http://127.0.0.1:3008/mcp`），「工作空间设置 → 已连接的外部应用」里有可复制的地址和各客户端的步骤。第一次连接打开 Kumi 的同意页：选工作空间，核对权限——查数和看背景（只读，必选）、让 Kumi 助手替你做事、提交写操作，默认都勾上，可以去掉；只能授出自己本来就有的权限，勾着写操作也不会自动改任何东西。

- **工具**：`kumi_resolve_entity` → `kumi_compute_metric`（服务端按 Kumi 口径算）→ `kumi_find_context`；`kumi_create_automation` / `kumi_create_rule`、`kumi_record_context`、`kumi_list_actions` → `kumi_run_action`；复杂的事整件交给 `ask_kumi`（长任务用 `kumi_run_status` 接着等）。Kumi 的使用技能以 Skills 扩展、资源（`skill://kumi-basics/SKILL.md` 等）、prompts（`/kumi:weekly_review` 等）和 `kumi_guide` 提供；工作空间里自建的技能不对外。
- **确认**：写操作一律先生成确认请求，AI 自己批不了。经过验证的宿主（目前是 ChatGPT）直接在卡片上点「允许」；Claude Code 这类终端客户端弹表单；改预算、暂停广告这类高风险操作只能在 Kumi 的 `…/confirm/<编号>` 页面上勾「我已核对」再允许。
- **上架 Claude / ChatGPT 目录**：服务端已按两个目录的要求就绪（注解、输出结构、权限声明、ChatGPT 的客户端身份与域名验证、隐私政策与条款入口）；审核账号用 `scripts/directory-review-seed.ts` 建（演示投放数据，不连外部平台），隐私政策与条款草稿在 `site/privacy*.html`、`site/terms*.html`。提交由人确认后在两边的开发者门户里做，见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)「Kumi 作为 MCP 服务端」。
- 「工作空间设置 → 已连接的外部应用」里随时看、断开自己的连接；所有者能看全员的连接、关掉外部客户端接入。部署要求（`KUMI_PUBLIC_URL` 必须是 https）见 [docs/DEPLOY.md](docs/DEPLOY.md)，接口见 [docs/API.md](docs/API.md)「MCP 服务与 OAuth」。

## 3. 运行时与可靠性

- **pi 1.4.0 durable**：`@earendil-works/pi-durable` 负责模型与工具循环和会话持久化，接触点收在 `server/engine/durable/`。会话正文存在数据库（`session_meta` / `session_commits`），同一会话同一时刻只有一个实例持有写租约。
- **重启续跑**：服务重启（含进程被杀）不打断运行，起来后接着跑；等确认的卡片仍有效；执行到一半的写操作不重放、标为结果未知。
- **排队**：名额满时（`MAX_CONCURRENT_RUNS` / `MAX_RUNS_PER_WORKSPACE`）会话消息与自动化排队不丢（`MAX_QUEUED_PER_WORKSPACE`，再多才返回 `queue_full`）。
- **多实例**：`DATABASE_URL` 指向 PostgreSQL，每个实例设唯一且稳定的 `INSTANCE_ID`，共享 `DATA_DIR` 卷；插话、停止、确认可从任一实例发出；滚动发布零停机；定时任务多实例安全。见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)「多实例部署」与 [docs/DEPLOY.md](docs/DEPLOY.md)。
- **给人看的文字统一出口**：工具错误、运行错误、应用 SDK 返回等都经同一出口，不外露字段名、工具名与实现细节。
- **稳定性矩阵**（`scripts/stability/`）：在 3008 库的只读副本上用真实模型把各类能力（问数、新建场景本体、接入数据、记忆、确认卡、插话与取消、中断恢复、意图、三语、长会话……）各跑多次，和基线对比成功率与耗时。每个修复修前修后跑同一套矩阵，任何能力下降不合并。
- **发布门槛**（`node scripts/release-gate.mjs`）：对 HEAD 快照做生产构建，跑门槛表（`server/evals/gate.ts`）里的自动行（sqlite + pg）、走查行、性能行与真实模型行；`--record` 追加到 [docs/product-review/release-gates.md](docs/product-review/release-gates.md)。

已知限制见 [docs/known-limitations.md](docs/known-limitations.md)。

## 4. 配置

复制 `.env.example` 为 `.env`，改完重启。常用项如下，全集与说明见 [.env.example](.env.example) 与 [docs/DEPLOY.md](docs/DEPLOY.md)「环境变量」。

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3008` | 生产默认 `0.0.0.0` |
| `DATA_DIR` | `./data` | 数据目录（主密钥、文件资产、技能包、附件） |
| `DATABASE_URL` | 不设 = sqlite | `postgres://…`；只支持 sqlite 与 PostgreSQL |
| `ALLOW_SIGNUP` | `false` | 首个账号之后是否开放注册 |
| `ALLOW_PRIVATE_INTEGRATIONS` / `PRIVATE_INTEGRATION_HOSTS` | `false` / — | 允许连内网的确切主机（本地模型、本地 MCP），如 `localhost,127.0.0.1` |
| `KUMI_PUBLIC_URL` | — | 公网地址（OAuth 回调、邀请链接、应用回调、MCP 服务）；生产必填 |
| `KUMI_HELP_URL` | — | 帮助站地址；配了后 Kumi 回答自身用法时用 `read_help` 查帮助站原文并附链接，MCP 说明也带上它的 llms.txt |
| `KUMI_PRIVACY_URL` / `KUMI_TERMS_URL` | — | 隐私政策 / 服务条款（https）：外部 AI 客户端授权页页脚的入口；上架 Claude / ChatGPT 目录必填 |
| `KUMI_OPENAI_APPS_CHALLENGE` | — | ChatGPT 目录的域名验证令牌，出现在 `/.well-known/openai-apps-challenge` |
| `KUMI_PUBLIC_TUNNEL` | — | 用真实 Cloudflare 账号调试本机 Kumi 时设 `cloudflared` 自动开临时隧道（本地云不需要） |
| `INSTANCE_ID` | `DATA_DIR/.instance-id` | 多实例时每个进程唯一且稳定 |
| `MAX_CONCURRENT_RUNS` / `MAX_RUNS_PER_WORKSPACE` / `MAX_QUEUED_PER_WORKSPACE` | 12 / 6 / 20 | 每实例并发、每工作空间并发、满额时排队上限 |
| `CF_SANDBOX_URL` / `CF_SANDBOX_TOKEN` | — | 执行服务（唯一一种，平台托管）；不配时不能执行命令、做应用。`npm run dev:local-cloud` 自动注入 |
| `CF_ACCOUNT_ID` / `CF_API_TOKEN` / `CF_PUBLISH_*` / `CF_DISPATCH_SECRET` | — | 应用发布，见 [docs/APPS.md](docs/APPS.md) |
| `KUMI_MODEL_KEY_*` | — | 平台托管 Kumi 模型的上游 Key；都不配时用演示模型 |
| `KUMI_BILLING_DEFAULT_PLAN` | 生产 `trial` | 新工作空间默认套餐 |
| `PLATFORM_ADMIN_USER_IDS` / `PLATFORM_ADMIN_EMAILS` | — | 平台管理员 |
| `KUMI_MAIL_PROVIDER` | `none` | 不发信时邀请靠复制链接、验证链接写服务端日志 |
| `ONTOLOGY_LIVE_*` | 见 .env.example | 实时取数的时限、行数、缓存、并发与各项优化开关 |
| `KUMI_DECIDE_*` / `KUMI_JEV_MODEL` | 见 .env.example | 意图判断（选本体、这句话要做什么、要想多深、个人信息列……）每道题 `on` / `shadow` / `off` |
| `KUMI_FAST_ANSWER` / `KUMI_TODAY_ANSWER` / `KUMI_PREFETCH` / `KUMI_CONNECT_FIRST` / `KUMI_ANSWER_FIRST` | 开 | 设 `off` 分别关掉快速回答、对话里复用「今天」、边想边取、先接后答、先答后建（排查与对照用） |
| `AUTOMATION_RUNS_PER_DAY` / `AUTOMATIONS_PER_WORKSPACE` / `HOME_TODAY_FULL_PER_DAY` | 50 / 100 / 100 | 按时间的自动化次数与个数、首页「今天」每天全量检测人次 |
| `KUMI_SUBTASK_*` | 6 / 16 / 300 / 1200000 | 临时子任务的件数、轮数、时长、tokens 上限 |

## 5. 数据库与数据

- **只支持 sqlite 与 PostgreSQL**。默认 `DATA_DIR/kumi.sqlite`；`DATABASE_URL=postgres://…` 切到 PostgreSQL。启动时自动迁移（多实例设 `MIGRATE_ON_START=false`，发布前单独 `npm run migrate`）。见 [docs/DATABASE.md](docs/DATABASE.md)。
- `DATA_DIR` 里有主密钥 `.encryption-key`（或用 `KUMI_ENCRYPTION_KEY`），加密所有连接密钥——**丢了已存的密钥无法解密**；还有技能包、文件资产、会话附件。备份要同时覆盖数据库与整个 `DATA_DIR`。
- sqlite 下同一数据目录只跑一个实例。

## 6. 部署要点

- 生产形态、Docker 镜像、Kubernetes 示例、必填变量、探针、零停机发布、指标与运维见 [docs/DEPLOY.md](docs/DEPLOY.md)。`NODE_ENV=production` 时缺 `KUMI_PUBLIC_URL`（多实例形态下还有 `INSTANCE_ID`）会拒绝启动；`SETUP_TOKEN`、`KUMI_ENCRYPTION_KEY` 缺了只告警，但正式部署都要设。
- 上线前待办（部署新的执行服务 Worker 与出网白名单、真实发信、品牌与域名、旧应用重新发布、真实模型与真实平台验证、个人信息加密存储、计费收款）统一记在 [docs/LAUNCH-CHECKLIST.md](docs/LAUNCH-CHECKLIST.md)。
- 正式 SaaS 仍需按业务补齐：SSO、密钥托管、每租户配额与熔断（并发与限流目前按实例计）、审计与数据保留策略。工作空间是应用层隔离。

## 7. 开发与验证

```bash
npm test            # sqlite 全量测试
npm run test:pg     # PostgreSQL（TEST_DB=pg）
npm run check       # 类型检查
npm run lint        # 按自然语言匹配的正则要写明「快路 / 结构」与没命中的后果（scripts/lint-i18n-ignore.mjs）
npm run build
npm run smoke
npm run walkthrough # 浏览器走查（不读 .env）
npm run gen:help-ref # 从代码重新生成帮助站参考（MCP / OAuth / REST / 错误码 / 限额 / 格式）；npm test 里 --check 防过期，见 help/README.md「生成参考」
```

| 路径 | 职责 |
|---|---|
| `src/` | React + TypeScript 界面（`app/` 外壳与侧栏，`features/` 各功能页：会话、本体、应用、自动化、上手、界面配置……） |
| `shared/` | 前后端共用的类型、规则与三语文案（`shared/i18n/`） |
| `server/api.ts`、`server/store.ts` | API 路由与权限、数据模型与加密 |
| `server/engine/` | 运行：pi-durable 适配（`durable/`）、工具、确认、沙箱、Kumi 搭建模式、子任务、快速回答、应用、定时任务 |
| `server/ontology/`、`shared/ontology/` | 本体：定义与校验、数据包、实时取数、指标、变更与评审、分群、负责人、动作、自动规则、背景信息与外部信号 |
| `server/today/`、`server/onboarding/`、`server/ui-config/`、`server/automations/`、`server/memory/` | 首页「今天」、对话式上手、界面配置资产、按时间的自动化、个人记忆 |
| `server/integrations/`、`server/mcp-server/`、`server/oauth-server/` | 系统集成；Kumi 作为 MCP 服务端与它的 OAuth |
| `server/evals/`、`server/billing/`、`server/assets/` | 评估与发布门槛、计费、资产库 |
| `server/db/` | TypeORM 数据源、实体、迁移 |
| `sandbox/` | 执行服务桥接 Worker（`cloudflare-executor/`）、应用分发 Worker（`cloudflare-dispatch/`）、本机执行服务（`local-executor/`，sandbox-runtime 隔离）、本地云（`local-cloud/`：模拟的发布 API 与 workerd 边缘） |
| `scripts/` | 本地云（`dev-local-cloud.mjs`）、走查、稳定性矩阵（`stability/`）、发布门槛（`release-gate.mjs`、`gate/`）、生成内置技能 / 品牌 / 第三方声明 |

升级 pi 前先读上游 CHANGELOG，再跑 `tests/durable-*.test.ts` 与协议、工具回归。第三方许可声明由 `npm run gen:notices` 生成。

## 8. 文档索引

| 文档 | 内容 |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 架构与边界：一次运行、运行时、Kumi 与搭建模式、本体、自动化、今天、上手、界面配置、多实例 |
| [docs/API.md](docs/API.md) | 接口、外部调用、MCP 服务与 OAuth、评估、搜索 |
| [docs/DEPLOY.md](docs/DEPLOY.md) | 生产部署、环境变量全集、定时任务、运维 |
| [docs/DATABASE.md](docs/DATABASE.md) | sqlite / PostgreSQL、迁移与备份 |
| [docs/SANDBOX.md](docs/SANDBOX.md) | 执行服务协议、本机开发、预览、空闲回收与续期、凭据边界 |
| [docs/APPS.md](docs/APPS.md) | 应用：创建、设置、SDK、数据表、读本体、商店、本地开发 |
| [docs/CARDS.md](docs/CARDS.md) | 交互卡片、确认卡与评审单、提问、内置技能 |
| [docs/LAUNCH-CHECKLIST.md](docs/LAUNCH-CHECKLIST.md) | 上线前待办 |
| [docs/known-limitations.md](docs/known-limitations.md) | 已知限制 |
| [docs/copy-style.md](docs/copy-style.md) | 界面文案与术语 |
| [docs/ui-patterns.md](docs/ui-patterns.md)、[docs/ui-lists.md](docs/ui-lists.md)、[docs/design-system.md](docs/design-system.md)、[docs/brand.md](docs/brand.md) | 交互模式、列表与选择器、设计系统、品牌 |
| [docs/superpowers/specs/](docs/superpowers/specs/) | 各功能的设计文档（当时的设计依据；现状以上面几份为准） |
| [docs/product-review/](docs/product-review/) | 验收、稳定性报告、发布门槛记录 |
| [docs/research/](docs/research/) | 调研（竞品、术语、技术选型） |
| [docs/archive/](docs/archive/) | 已完成的迁移期文档（旧运行时的限制清单、删除清单），只作历史记录 |

参考：[Pi SDK 文档](https://pi.dev/docs/latest/sdk) · [Pi 仓库](https://github.com/earendil-works/pi) · [Agent Skills 规范](https://agentskills.io/specification)。第三方许可见 `THIRD_PARTY_NOTICES.txt`。
