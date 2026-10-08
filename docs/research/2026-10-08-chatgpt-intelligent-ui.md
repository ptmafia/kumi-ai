# ChatGPT「Intelligent UI」与会话内交互界面调研：对 Kumi（营销场景）的启示

日期：2026-10-08　范围：OpenAI ChatGPT 的 Intelligent UI、Apps in ChatGPT / Apps SDK（2026-07 起改称 Plugins）、MCP Apps 与 OpenAI MCP Extensions、ChatKit Widgets、Canvas；竞品对照；落到 Kumi（多租户 B2B Agent Studio，主攻营销）的场景化建议。

> 标注约定：**【官方】** = OpenAI / Anthropic / Google / MCP 官方博客、开发者文档、帮助中心原文；**【媒体转述】** = 可信科技媒体引用官方公告的内容，官方原文本次抓取被拒（openai.com、help.openai.com 返回 403），以媒体原话为准；**【第三方观点】** = 评测、分析、推测。
> 关键事实都写了日期和链接；文末有来源清单。

---

## 0. 摘要（先给营销结论）

**营销结论**

1. **营销是这类能力最先跑通的行业之一。** 首批上线的应用里营销相关的占比很高：Canva（品牌化社媒图、演示文稿，ChatGPT 2025-10、Claude 2026-01）、Adobe Express / Photoshop（2025-12，对话里直接出滑杆调图）、Semrush（2025-12，竞品与关键词数据）、HubSpot（2026-02，可写 CRM、写前先确认）、Amplitude / Hex（Claude 里给可筛选的交互图表）、Slack（发送前先预览草稿）。这些案例做的是同一件事：**把「模型出文字 → 人复制到另一个工具」变成「在会话里看到、直接改、点确认、立刻看到结果」**。
2. **对营销人最有用的界面就那几种**：多版本对比与评审（文案 / 素材 A/B 选稿）、渠道发布预览加确认（「发出去长什么样」）、可筛选的数据表与图表（投放复盘）、结构化表单（brief、人群条件、预算分配）、日历 / 排期视图、KPI 卡。它们都是**有限的、可以预先定义的组件**，不需要模型每次从零写 HTML。
3. **对 Kumi 来说，价值最大的不是「把答案做得更好看」，而是闭环**：营销工作的瓶颈在**审批、多人评审、发布到渠道、回收数据**，不在生成。Kumi 已经有审批、系统集成（以运行者自己的凭据读写外部系统）、资产（版本、分享）、应用、评估这些底座。会话内的交互卡片正好把它们串起来：在卡片里选稿 → 发起评审 → 预览并审批发布 → 回收数据 → 生成复盘。ChatGPT 是面向消费者的通用助手，做不到「团队、权限、审计、可复用」，这是 Kumi 的差异化空间。

**事实结论**

4. **「Intelligent UI」是 OpenAI 2026-10-07 正式发布的真实功能名**，随 GPT-6 一起推出（Plus / Pro / Business / Enterprise 10-07，Free / Go 10-08）。模型自己决定一条回复用文字、图表、按钮、表单还是小工具来组织。据媒体转述，实现方式是「**原生、可流式渲染的组件库，加一个边生成边处理界面的编译器**」，不是让模型随意写网页。**目前没有开发者 API**，Enterprise 由管理员控制是否开启。
5. **面向开发者的是另一条线**：Apps in ChatGPT / Apps SDK（2025-10-06 发布）→ 2026-07-09 改名为 **Plugins**（skills + MCP server + 可选 UI 打包分发）。UI 部分已经并入 **MCP Apps 开放标准**（OpenAI 与 Anthropic 共同起草，2026-01-26 正式发布）：工具在 `_meta.ui.resourceUri` 里声明一个 `ui://` HTML 资源，宿主放进沙箱 iframe 渲染，双方用 JSON-RPC over postMessage 通信（接收工具输入 / 结果、从界面调工具、发后续消息、更新模型上下文）。OpenAI 在此之上加了 `window.openai` 扩展和 MCP Extensions（侧边栏应用、会话侧面板、文件查看器、富表单、@ 提及、MCP Events）。
6. **侧边面板式的 Canvas 正在退场**（第三方报道：2026-05-28 起新模型不再提供 Canvas，改成会话内可编辑的 writing / code block）。业界走向是「**会话内的内联卡片 + 需要时全屏 / 侧面板**」。

**最重要的 4 条建议（详见 §6）**

- **P0 会话内结构化交互卡片（声明式组件目录，由 Kumi 原生渲染）**：对比 / 评审、表单、选项、表格、图表、KPI、渠道预览。新增一个渲染工具（如 `show_card`）和一个阻塞式提问工具（如 `ask_user`，复用审批的「暂停等人」机制）。
- **P0 「先预览、后审批」的发布确认卡**：系统集成的写操作（发帖、发邮件、改预算）在确认卡里渲染成「发出去长什么样」，允许改了再批。现有审批基础设施不变。
- **P1 应用即会话组件**：Kumi 应用可以给工具声明 UI，在会话里内联渲染；协议对齐 MCP Apps。同时**作为 MCP Apps 宿主**，渲染外部 MCP（Canva、Amplitude、Hex、HubSpot 等）自带的界面。
- **P1 卡片可存为资产、可发起多人评审**：选稿、复盘卡片存进资产库（带版本），发给同事评审、批注、投票，结论回流到会话。

**需要你拍板的问题（详见 §8）**：卡片协议走「声明式组件目录」还是「HTML / iframe」（建议两者都要，分层）；`ask_user` 在 Solo 模式和 API Key 运行里怎么处理；是否支持外部 MCP Apps，由谁允许、默认关还是开；第一批营销集成做哪几个渠道；评审要不要做成独立的「评审单」资产。

---

## 1. 名称与时间线：Intelligent UI 到底是什么

| 日期 | 事件 | 性质 | 链接 |
|---|---|---|---|
| 2024-10 | ChatGPT Canvas 发布（写作 / 代码侧面板） | 官方 | （历史背景） |
| 2025-06-04 | HubSpot 发布 ChatGPT「深度研究连接器」：营销分群、培育序列 | 官方（HubSpot） | [hubspot.com](https://www.hubspot.com/company-news/hubspot-deep-research-connector-for-chatgpt) |
| 2025-10-06 | DevDay：**Apps in ChatGPT + Apps SDK（预览，基于 MCP）**；首批 Booking、Canva、Coursera、Figma、Expedia、Spotify、Zillow；可以点名调用，也可以由 ChatGPT 按语境推荐 | 官方，媒体报道 | [TechCrunch](https://techcrunch.com/2025/10/06/openai-launches-apps-inside-of-chatgpt/) |
| 2025-10 | AgentKit / ChatKit：**ChatKit Widgets**（声明式 JSON 组件，Widget Builder 可视化设计） | 官方文档 | [ChatKit widgets](https://developers.openai.com/api/docs/guides/chatkit-widgets) |
| 2025-11-18 | Google Research「Generative UI」，Gemini 应用里的 dynamic view / visual layout 实验 | 官方（Google） | [research.google](https://research.google/blog/generative-ui-a-rich-custom-visual-interactive-user-experience-for-any-prompt/) |
| 2025-11-21 | **MCP Apps 扩展提案（SEP-1865）**，Anthropic、OpenAI、MCP-UI 共同起草 | 官方（MCP 博客） | [blog.modelcontextprotocol.io](https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/) |
| 2025-12-10 | Adobe Photoshop / Express / Acrobat 上线 ChatGPT（可以用对话改，也可以切到滑杆等可视控件） | 官方（Adobe） | [news.adobe.com](https://news.adobe.com/news/2025/12/adobe-photoshop-express-acrobat-chatgpt) |
| 2025-12-17 | ChatGPT 应用目录上线、开放提交审核；可以 @ 提及或从工具菜单调用 | 媒体报道 | [YourStory](https://yourstory.com/ai-story/openai-chatgpt-app-submissions) |
| 2025-12-17 | Semrush 官方 ChatGPT 应用 | 官方（Semrush） | [semrush.com](https://www.semrush.com/news/439260-semrush-launches-official-app-in-chatgpt-offering-users-direct-access-to-semrush-data/) |
| 2026-01-26 | **MCP Apps 正式发布**（规范版本 2026-01-26）；Claude 上线「交互式连接器」：Amplitude、Asana、Box、Canva、Clay、Figma、Hex、monday.com、Slack | 官方（Anthropic） | [claude.com/blog](https://claude.com/blog/interactive-tools-in-claude) |
| 2026-02-26 | HubSpot 的 ChatGPT 连接器支持写 CRM（写前预览确认、按权限可见、单次最多 10 条） | 官方（HubSpot） | [HubSpot changelog](https://developers.hubspot.com/changelog/take-action-with-chatgpt-update-crm-records-access-more-objects-and-engagements) |
| 2026-03-12 | Claude 在回答里内联生成交互图表 / 示意图（HTML / SVG，随对话变化，不单独保存） | 媒体报道 | [The Register](https://www.theregister.com/2026/03/13/claude_charts_a_new_course/) |
| 2026-05-28 | 新模型不再提供 Canvas 侧面板，改为会话内可编辑的 writing / code block | **第三方报道，待核实** | [aiweekly](https://aiweekly.co/alerts/openai-silently-drops-canvas-from-gpt-55-update) |
| 2026-07-09 | **Apps 改名 Plugins**，Plugin Directory 取代 App Directory；plugin = skills + MCP server + 可选 UI | 第三方报道；开发者文档已全部改用 plugins 的说法（官方） | [developers.openai.com/plugins](https://developers.openai.com/plugins/build/chatgpt-ui) |
| **2026-10-07** | **GPT-6 与 Intelligent UI**：回复可以由文字、视觉元素和交互元素组合而成 | 媒体转述官方公告「GPT-6 and Intelligent UI for everyone」 | [9to5Mac](https://9to5mac.com/2026/10/07/openai-brings-gpt-6-to-chatgpt-and-debuts-intelligent-ui/)、[MacRumors](https://www.macrumors.com/2026/10/07/chatgpt-intelligent-ui/)、[PYMNTS](https://www.pymnts.com/news/artificial-intelligence/2026/openai-enables-chatgpt-to-answer-with-visuals-and-interactive-experiences/) |

**结论**：「Intelligent UI」是正式产品名（不是我们猜的说法），但它是**第一方、由模型原生生成**的回复呈现层，**没有开放给开发者**。开发者能接入的是 Plugins / Apps SDK / MCP Apps 这条线。两条线要分开看：前者回答的是「模型怎么把答案组织成界面」，后者回答的是「第三方系统怎么把自己的界面放进对话」。对 Kumi，两条都有借鉴价值。

---

## 2. 机制拆解

### 2.1 Intelligent UI（第一方、模型原生）

| 维度 | 已知信息 | 可信度 |
|---|---|---|
| 是什么 | 「让 ChatGPT 根据问题和答案内容，动态组合文字、视觉与交互元素」；回复里可以有图形、可点按钮、表单、图表和可以直接用的交互体验（计算器、分账器、小游戏） | 媒体转述官方 [9to5Mac](https://9to5mac.com/2026/10/07/openai-brings-gpt-6-to-chatgpt-and-debuts-intelligent-ui/) |
| 何时用 UI | 由模型判断：「对比可能最适合并排，解释可能用交互示意图更好懂，简单文字最有用时就给文字」。OpenAI 称「训练 GPT-6 用文字、视觉和交互元素组织回复」 | 媒体转述官方 |
| 如何描述 UI | 「一个原生、可流式渲染的组件库，加上在模型生成时处理界面的编译器」，界面随生成逐步出现 | 媒体转述 [MacRumors](https://www.macrumors.com/2026/10/07/chatgpt-intelligent-ui/)；Explainx 解读为「模型从固定的预制组件里组装，而不是写任意前端代码」（第三方） |
| 示例 | 按人数自动换算用量的菜谱、清单、内嵌地图、**多选式追问（用选项帮用户缩小范围）**、带滑杆的储蓄计算器 | 媒体转述官方对比示例 |
| 交互怎么回到模型 | 官方未说明。多选追问这一类显然会变成下一轮输入；计算器一类大概率是纯前端状态 | 未公开，推测 |
| 持久化 / 导出 | 未说明；有第三方明确指出「不确定生成的小工具能否保存或跨会话保留」 | 第三方 |
| 范围与控制 | 只在 Chat 标签页；从 Instant 到 Extra High 推理都支持，Pro 推理档（另一个模型）不支持；**Enterprise 取决于管理员设置**；没有单独配额 | 第三方转述发布说明（[beri.net](https://www.beri.net/article/chatgpt-gpt-6-intelligent-ui-october-sol-luna-vs-work-codex-september-enterprise-admin-desktop-app)），待帮助中心核实 |
| API | 「API 不变」，开发者目前不能直接用 | 第三方（[Ken Ashe](https://kenashe.ai/blog/2026-10-07-gpt-6-and-intelligent-ui-what-openai-actually-announced)） |

**解读（第三方观点 + 我们的判断）**：Intelligent UI 的关键设计是「**受约束的组件目录 + 模型选择和组合 + 流式渲染**」，而不是像 Claude Artifacts 那样让模型写任意 HTML。好处是品牌一致、能跨端（移动端）、安全、可流式；代价是表达力受目录限制。这与 ChatKit Widgets、Google A2UI、CopilotKit 的「声明式 GenUI」是同一路线。风险也有人点出来了：「编错一句话很容易看出来，但一个绑错变量的滑杆不会」（Ken Ashe）——在营销预算和 ROI 计算上尤其要注意。

### 2.2 Plugins / Apps SDK / MCP Apps（开发者、第三方）

以下全部来自 OpenAI 开发者文档 [Add UI to your MCP server](https://developers.openai.com/plugins/build/chatgpt-ui)、[UI guidelines](https://developers.openai.com/plugins/concepts/ui-guidelines)、[Plugin Extensions](https://developers.openai.com/plugins/build/extensions)、[Security & Privacy](https://developers.openai.com/plugins/guides/security-privacy)、[Optimize Metadata](https://developers.openai.com/plugins/guides/optimize-metadata)（2026-10 抓取，**官方**），以及 [MCP Apps 文档](https://modelcontextprotocol.io/docs/extensions/apps)（**官方**）。

**(1) 何时渲染 UI**
- UI 绑定在**工具**上：只有声明了 `_meta.ui.resourceUri` 的工具，结果才带界面。模型决定调哪个工具，等于间接决定渲不渲染。
- 官方推荐 **数据工具 / 渲染工具分离**：数据工具只返回 `structuredContent`；模型拿到数据后先推理、筛选，再调用渲染工具（如 `render_listings_widget`），界面「用模型校验过的最终数据只渲染一次」。原话：这样「模型能在决定渲染 UI 前对取回的数据运用自己的智能」。
- 官方原则：「只有当人需要**查看、比较、编辑、确认或浏览**结构化信息时才加 UI」；「工具不带界面也要能用」，以便在不渲染界面的客户端里继续工作。

**(2) UI 怎么描述**
- MCP 资源 `ui://…`，MIME `text/html;profile=mcp-app`，内容是打包好的 HTML + JS（通常是 React，用 esbuild 打成单个 ESM）。资源 URI 就是缓存键，有破坏性改动就换新 URI。
- 资源元数据：`_meta.ui.csp`（`connectDomains` / `resourceDomains` / `frameDomains`）、`domain`、`prefersBorder`。
- 可选组件库 `@openai/apps-sdk-ui`（Tailwind + CSS 变量 token），另有 Figma 组件库。
- 显示模式：**内联卡片**（单一决策，最多 2 个主操作，不嵌套滚动，不做深层导航）、**内联轮播**（3–8 项）、**全屏**（ChatGPT 输入框始终悬浮其上，可以继续「对应用说话」）、**画中画**（游戏、直播）。内联卡片总是出现在模型文字回复**之前**，之后跟一段简短的模型回复说明下一步。

**(3) 交互怎么回到模型**（MCP Apps 标准桥，JSON-RPC over postMessage）

| 目的 | MCP Apps 标准 | ChatGPT 兼容别名 |
|---|---|---|
| 接收工具输入 / 结果 | `ui/initialize` + `ui/notifications/tool-input` / `tool-result` | `window.openai.toolInput / toolOutput` |
| 界面里直接调工具（不重挂载界面） | `tools/call` | `window.openai.callTool` |
| 以用户身份发一条后续消息，推进对话 | `ui/message` | `window.openai.sendFollowUpMessage` |
| 把选中项、暂存的编辑告诉模型（不发消息） | `ui/update-model-context` | — |
| ChatGPT 独有 | — | `widgetState`（`modelContent` / `privateContent` / `imageIds`）、`requestModal`、`uploadFile`、`selectFiles`、`requestCheckout`（支付，内测） |

MCP Apps 文档还提出一个重要概念：应用可以把「结果」**委托给宿主**，由宿主调用用户已经连接的其他能力（「安排这个会议」→ 走用户自己的日历连接），**需要用户同意**。

**(4) 状态与持久化**（官方三分法）
- **业务数据**归服务端，是唯一的事实来源，界面里**不得只存业务数据**；用户操作 → 界面调工具 → 服务端校验并更新 → 返回权威快照 → 界面重绘。
- **临时 UI 状态**（选中行、排序）归界面实例；需要让模型知道时用 `ui/update-model-context`。
- **跨会话状态**（保存的筛选条件）归开发者自己的存储。
- 官方 UI 指南：内联卡片里「做出的编辑会被保留」。

**(5) 安全沙箱**
- 沙箱 iframe + 严格 CSP；不能用 `alert / confirm / prompt / clipboard`；默认禁止嵌套 iframe，`frameDomains` 需要在审核时说明理由；嵌入自家的编辑器、后台需要满足 iframe 政策。
- MCP Apps 规范的安全层：**模板预先声明**（宿主可以在工具调用前预取、审查）、**所有界面到宿主的通信都可记录**（JSON-RPC）、**界面发起的工具调用需要用户同意**。
- 第三方逆向（[Postman 工程师，2026-01](https://dev.to/infoxicator/i-reverse-engineered-chatgpt-apps-iframe-sandbox-2ok3)）：ChatGPT 用**双层 iframe**——外层是独立源上的静态「沙箱代理」页，由它创建内层 iframe 并写入 HTML 和 CSP、转发消息。
- 写操作：工具注解 `readOnlyHint / destructiveHint / openWorldHint` 决定宿主的确认行为，但「不能替代授权、校验和确认」；不可逆操作要人确认；要假设提示注入一定会进来。
- 认证：OAuth 2.1 + PKCE，推荐 CIMD，也支持 DCR；Enterprise 可以验证邮箱域，限制只有本组织账号能连接。

**(6) 开发者接入**
- 形态：「只有 skills」「只有 MCP server」「两者都有」「MCP server + UI」，从最小的形态开始。plugin 在 ChatGPT 和 Codex 之间共用同一个目录。
- **工作空间发布**：管理员可以把本地 plugin 发布到自己的 ChatGPT 工作空间，**按工作空间角色指定谁能用**，不进入公开目录；也可以关闭这个能力（`features.plugin_sharing = false`）。这和 Kumi 的「空间内分享 + 平台商店」高度同构。
- **MCP Extensions**（OpenAI 自有，规范开源在 [openai/mcp-extensions](https://github.com/openai/mcp-extensions)）：侧边栏应用（`entrypoints: [{type:"global"}]`）、**会话侧面板**（`thread`）、文件查看 / 编辑器（按扩展名）、插件设置、深链、Model-App Context（双向同步上下文）、**@ 提及插件内容**（仅桌面端）、**富表单**（在 MCP elicitation 表单上加图片选项等原生组件）、插件引导。官方列的案例：**Canva 侧边栏标签页**、**Figma 在输入框里 @ 提及文件**、**Adobe 用文件处理器在 ChatGPT 里编辑 PDF / PSD**。
- **MCP Events**：ChatGPT 订阅 MCP server 的事件（webhook 回调 + 签名），事件到达后按用户事先给的指示在会话里处理（如「盯着这个频道，有 bug 反馈就开 PR」）。需要 MCP 2026-07-28 协议版本。

**(7) 发现与调用**
- 用户：直接点名（「Figma，把这个草图……」）、@ 提及、工具菜单、目录。模型：按语境推荐（TechCrunch 2025-10-06）。
- 模型选不选这个工具，全看**元数据**。官方建议准备一套 **golden prompt 集**（直接点名 / 间接描述 / 反例），按精确率、召回率迭代描述，每周看「选错工具」的统计——**本质上就是工具选择的评估**。

### 2.3 与 Artifacts / Canvas 的区别

| | Intelligent UI | Apps / MCP Apps 组件 | Canvas（ChatGPT） / Artifacts（Claude） |
|---|---|---|---|
| 谁写界面 | 模型（从组件库组装） | 第三方开发者预先写好、审核过 | 模型（自由写代码或文档） |
| 数据来源 | 模型自己的回答 | 第三方服务端的权威数据 | 模型生成的内容 |
| 交互对象 | 用户 ↔ 前端（部分回到模型） | 用户 ↔ 第三方服务（经宿主代理）↔ 模型 | 用户编辑内容，模型改写 |
| 生命周期 | 随回复一次性生成 | 跟着工具调用；业务状态在服务端 | 作为可迭代的文档 / 代码保存 |
| 位置 | 内联 | 内联、轮播、全屏、画中画、侧面板 | 侧面板（Canvas 已在退场） |
| 核心价值 | 理解与探索 | **在对话里完成真实业务动作** | 共同创作一个产出物 |

---

## 3. 竞品对照（简表）

| 方案 | 形态 | UI 描述方式 | 交互回传 | 对 Kumi 的意义 |
|---|---|---|---|---|
| **Claude 内联可视化**（2026-03） | 模型在回答里直接生成图表 / 示意图 | HTML / SVG，随对话变化，不存档 | 主要是展示 | 说明「数据讲解配一张图」已经是标配体验 |
| **Claude Artifacts** | 侧面板生成文档、代码、小应用，可分享 | 任意 HTML / React | 弱（新版可在 artifact 里调模型） | Kumi 已有对应能力（HTML 资产 + 分栏预览 + `preview_app`） |
| **MCP Apps**（Claude / ChatGPT / VS Code / M365 Copilot / Goose / Postman 等） | 外部工具自带界面进对话 | `ui://` HTML + 沙箱 iframe | `tools/call`、`ui/message`、`ui/update-model-context` | **事实标准**；Kumi 的应用与外部 MCP 都应对齐它。Claude 首批 9 个伙伴里 Amplitude、Hex、Canva、Clay、Slack 与营销直接相关 |
| **OpenAI ChatKit Widgets** | 自建聊天产品里的声明式组件 | JSON：Card、ListView、Form、Button、Select、DatePicker…… | `onAction` 把动作发给自己的后端 | 声明式组件 + 动作回传的现成范式，适合 Kumi 原生卡片（注意：Agent Builder 计划 2026-11-30 下线，ChatKit 本身保留） |
| **Google Generative UI / A2UI** | Gemini dynamic view（模型现写界面）；A2UI 是声明式开放规范 | A2UI：JSON 描述界面、组件、数据绑定，由客户端原生渲染 | 带类型的 `userAction` 事件回到 Agent | 「组件目录由宿主定义，Agent 只引用」——最适合多租户、多端、可审计 |
| **Vercel AI SDK** | 工具调用的 part 映射到前端 React 组件（RSC `streamUI` 已暂停开发） | 应用自己的组件 | 应用自定 | 等于 Kumi 现在 `Transcript.tsx` 按工具名硬编码卡片的做法，需要升级成注册表 |
| **CopilotKit / AG-UI** | Agent ↔ 前端事件协议；把 GenUI 分成三类：**静态**（固定的 React 组件）/ **声明式**（A2UI）/ **开放式**（HTML、iframe） | 三类都支持 | 共享状态、事件 | 这个三分法正好可以当 Kumi 的分层设计（见 §5.2） |

---

## 4. 营销场景：这些能力覆盖了什么、改变了哪一步

### 4.1 场景 × 现有案例 × 适合的 UI 形态

| 营销场景 | 已有的真实案例（来源） | 从「文字 → 复制粘贴」变成「会话内看、改、确认、反馈」的那一步 | 适合的 UI 形态 |
|---|---|---|---|
| 活动策划与 brief | HubSpot：找出近期表现最好的分群并生成培育序列（[2025-06](https://www.hubspot.com/company-news/hubspot-deep-research-connector-for-chatgpt)）；Claude + Asana：把对话变成项目时间线（[2026-01](https://claude.com/blog/interactive-tools-in-claude)） | brief 字段（目标、预算、人群、渠道、时间）由模型预填，人在表单里改，不再来回追问 | **结构化表单**、时间线 / 甘特 |
| 内容生产与多版本创意评审 | Canva：按品牌套件生成社媒图和演示文稿，在对话里预览、整份改语气、翻译（[Canva](https://canva.com/newsroom/news/deep-research-integration-mcp-server/)、[Claude 2026-01](https://claude.com/blog/interactive-tools-in-claude)）；Adobe Express / Photoshop：对话 + 滑杆（[2025-12](https://news.adobe.com/news/2025/12/adobe-photoshop-express-acrobat-chatgpt)） | 多个版本并排看、打分 / 选中 / 批注、对选中的一版说「再短一点」 | **对比 / 评审网格**（轮播或表格）、内联编辑、图片选项（OpenAI「富表单」的图片选择） |
| 渠道 / 投放效果分析与看板 | Amplitude in Claude：图表可实时筛选；Hex：带引用的交互图表（[2026-01](https://claude.com/blog/interactive-tools-in-claude)）；Semrush：流量和排名监控（[2025-12](https://www.semrush.com/news/439260-semrush-launches-official-app-in-chatgpt-offering-users-direct-access-to-semrush-data/)） | 不再导出 CSV 到 Excel 画图；在卡片上切维度、筛渠道，选中的异常点直接问「为什么」 | **KPI 卡、可筛选的表格、折线 / 柱状图**；选中项更新模型上下文 |
| A/B 测试 | MCP Apps 示例 `scenario-modeler`（[ext-apps](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples)） | 设计时：变体与样本量用表单确认；结果出来：置信区间、胜出版本一张卡，「采用胜出版本」一个按钮 | 表单、对比卡、带结论的统计卡 |
| SEO / 落地页 | Semrush：关键词聚类、差距分析生成内容 brief；Kumi 示例 Agent「落地页诊断助手」 | 问题清单逐条「采纳 / 忽略」；改好的页面直接预览 | **清单（可勾选）**、页面预览（Kumi 已有分栏 / `preview_app`） |
| 用户分群与人群圈选 | HubSpot 可读写分群（[2026-02](https://developers.hubspot.com/changelog/take-action-with-chatgpt-update-crm-records-access-more-objects-and-engagements)）；MCP Apps 示例 `customer-segmentation`、`cohort-heatmap` | 条件（属性、行为、时间窗）在表单里调，实时显示人群规模，确认后写回 CRM | 条件构建表单、热力图、规模估算卡 + 写前确认 |
| 营销日历 | Asana 时间线（Claude）；monday.com 看板 | 在日历上拖动排期，让模型「把这三条挪到周末」 | **日历 / 排期视图**（适合全屏或侧面板） |
| 竞品监控 | Semrush 竞品流量与排名；OpenAI **MCP Events**（订阅事件，到了在会话里按指示处理） | 从「每周手工查」变成「有变化时推一张卡」 | 变化摘要卡、趋势图；需要定时 / 事件触发（Kumi 目前没有） |
| 社媒排期与发布 | Slack：草稿在格式化预览里改好再发（Claude 2026-01）；Canva 生成社媒图 | **发出去长什么样**——平台样式预览 + 编辑 + 审批 + 定时 | **渠道发布预览卡 + 审批** |
| 邮件 / 短信营销 | HubSpot 培育序列；Klaviyo 等未见官方应用（本次未查到） | 主题行、正文多版本对比；收件人数和退订风险提示；测试发送 | 邮件预览（桌面 / 移动）、确认卡（收件人数醒目） |
| 预算分配 | MCP Apps 示例 `budget-allocator`（[ext-apps](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples)） | 渠道预算滑杆，实时看预估效果；确认后生成调整单或调用广告平台接口 | 滑杆表单 + 预估图 + 审批（**数值必须由工具算，不能由模型在前端「编」**） |
| 报告与周报 | Semrush：自动报告推送到 Google Docs / Notion / Slack / 邮件；HubSpot：准备报告 | 周报卡片化：KPI、亮点、问题、下周计划，可以逐块改，然后「存为页面 / 发给团队」 | KPI 卡 + 图表 + 富文本；**存为资产、分享** |

### 4.2 三种价值

- **效率**：省掉在「对话 ↔ 业务工具」之间复制粘贴和来回追问的轮次。官方 MCP Apps 文档举的例子是：选项很多的配置用一张表单代替「哪个区域？」「多大？」这样的多轮问答。营销里的 brief、人群条件、预算分配都属于这一类。
- **协作**：营销是多人流程（策划 → 文案 / 设计 → 主管 / 法务 / 品牌评审 → 投放 → 分析）。ChatGPT 的卡片基本是**个人会话里**的东西，**多人评审是空白**。Kumi 有工作空间、成员角色、资产分享、通知、审批，可以把「卡片」变成「评审单」——**这是我们能比 ChatGPT 做得更好的地方**。
- **数据闭环**：发布前的预览和审批 → 通过集成真正发出 → 回收投放数据 → 复盘卡片 → 低分输出进评估集。生成内容不再是终点，而是每一步都有结构化的记录（审计、资产版本、评估），能反过来优化 Agent 和技能。

---

## 5. 映射到 Kumi

### 5.1 已有能力与差距

| 能力 | Kumi 现状（代码位置） | 差距 |
|---|---|---|
| 会话内卡片 | 有：审批卡 `ApprovalCard`、资产卡 `ArtifactCard`、预览卡、应用发布卡 `AppPublishedCard`、集成卡 `IntegrationCard`。**都是在 `src/features/conversation/Transcript.tsx` 里按工具名硬编码的** | 没有通用的「工具结果 → 卡片」注册机制；模型不能主动选择用卡片呈现；Markdown 只有 `react-markdown` + GFM 表格，**没有图表** |
| 结构化提问 / 表单 | 无。模型只能用文字追问；输入框模板参数表单在 composer 设计 §2 里（规划中） | 缺 `ask_user` / elicitation 类工具；模板参数表单和「模型发起的表单」可以共用同一个 JSON Schema 渲染器 |
| 人工确认 | 强：`actions` 表、跨实例轮询、30 分钟等待、通知、Solo 模式、拒绝理由、免确认名单（`server/engine/approval.ts`） | 确认卡展示的是参数 key-value / JSON，**没有「业务预览」**（发出去长什么样）；不能「改了再批」 |
| HTML 产出 | 有：HTML 资产在会话内渲染（沙箱 iframe + 严格 CSP，无 `allow-same-origin`），分栏预览，版本，分享；`preview_app` 在右侧分栏嵌入 E2B 沙箱运行的项目 | HTML 在分栏或卡片里是「看」，不能**和模型互动**（没有回传桥）；更接近 Artifacts，而不是 MCP Apps |
| 应用 | 强：manifest、权限、`kumi-sdk`（`agents.chat`、`data`、`assets`、`integrations.call`）、postMessage 桥（`src/features/apps/bridge.ts`）、Workers for Platforms、商店快照、**应用工具**（manifest `tools` + `tools.js`，写操作一律审批） | 应用**只能在应用页**打开；应用工具的结果是纯文本，**不能带界面进入会话**；桥协议是 Kumi 私有的（`kumi:hello/request/...`），与 MCP Apps 不兼容 |
| MCP | 有：按资源接入，工具级启用、审批（`server/engine/tools.ts`） | 调用结果被 `JSON.stringify` 后整体交给模型，`_meta.ui`、`structuredContent` 都被忽略；**不支持 MCP Apps、elicitation** |
| 系统集成 | 强：动作有 JSON Schema、读写区分、按人凭据、OAuth、审计；Ptengine / Meta ads / 飞书等在样例里出现过 | 动作没有「输出展示方式」（表格 / 图表）和「写操作预览模板」 |
| 资产 / 协作 | 强：资产库、版本、目录权限、分享链接、通知、「存下来的消息」 | 没有「评审」原语（指派评审人、逐项通过 / 驳回 / 批注、汇总回会话） |
| 评估 | 有：deepeval、评估集、自动评估 | 不评估「工具 / 卡片选择」是否恰当，也不评估卡片数据和来源是否一致 |
| 触发 | 无定时、无事件订阅 | 竞品监控、异常提醒这类「主动推卡片」做不了 |

### 5.2 分层设计建议（借鉴 AG-UI 的三分法）

1. **第一层：Kumi 原生声明式卡片（静态 + 声明式）**——对应 Intelligent UI、ChatKit Widgets、A2UI。由 Kumi 定义一个**营销向的组件目录**（KPI、表格、图表、对比 / 评审网格、表单、选项、清单、日历、渠道预览、时间线），模型只输出 JSON，前端用设计系统渲染。**安全、品牌一致、可审计、可评估、可以存为资产、可以多人评审、移动端可用。** 覆盖大约 80% 的营销交互。
2. **第二层：应用 / MCP Apps 组件（开放式，但受治理）**——对应 Apps SDK / MCP Apps。界面是开发者（或 Agent 通过 app-creator）写好、经过发布的 HTML，在沙箱 iframe 里内联渲染，通过标准桥调工具、发消息、更新上下文。覆盖第一层表达不了的东西：品牌编辑器、复杂可视化、客户自研的工具。
3. **第三层：模型即时写的 HTML（已有）**——就是现在的 HTML 资产和 `preview_app`。保持「展示 / 原型」定位，不赋予调用能力；需要调用能力时走「发布为应用」进入第二层。

### 5.3 适合 B2B 多租户的做法

- **权限**：卡片里的每个动作都以**当前点击的人**的身份执行（与应用 invoke、集成凭据现行规则一致）。会话分享给别人后，别人点的按钮按别人的权限走。查看者角色看到的卡片只读。
- **审计**：卡片渲染（组件类型、数据来源工具）、用户在卡片上的提交（表单值、选择、评审结论）都写进运行事件和审计；界面发起的工具调用照 MCP Apps 规范「可记录、需同意」。
- **沙箱**：第二、三层沿用现有 AppFrame / AssetFrame 规则；外部 MCP Apps 要加一层**独立源的沙箱代理页**（学 ChatGPT 的双层 iframe），CSP 由资源的 `_meta.ui.csp` 生成，`frameDomains` 默认拒绝。
- **复用**：卡片定义（组件目录 + 绑定的工具 / 集成动作）沉淀成技能或集成的一部分。例如「投放日报」技能自带一个 KPI + 图表的卡片布局，团队里所有 Agent 都能复用。
- **治理**：工作空间所有者可以开关「外部 MCP 的界面」「应用内联渲染」；和 ChatGPT Enterprise 的「管理员控制 Intelligent UI / 插件发布」对齐。
- **数据真实性**：图表和 KPI 的数字**只能来自工具结果**（卡片里带上 `sourceStepId`），不允许模型手写数字后渲染——这是营销报告类卡片的硬规则（对应「绑错变量的滑杆」风险）。

### 5.4 不应该做的（以及原因）

| 不做 | 原因 |
|---|---|
| 把「模型自由生成 HTML 小工具」当作默认回复形态（照搬 Intelligent UI 的开放式部分） | OpenAI 能这么做，靠的是专门训练的模型和自研组件编译器；Kumi 接的是客户自己选的各种模型，质量不可控。营销数字一旦出错就是事故；安全与品牌一致性也难保证。用声明式组件目录拿到 80% 的价值 |
| 公开的第三方开发者市场、付费、结账（Instant Checkout） | 系统还没上线；B2B 客户关心的是空间内自建和平台精选（已有商店快照模式），不是消费者分发 |
| 画中画、游戏、全屏沉浸式体验 | 与营销工作流关系弱；全屏需要时直接用现有应用页或分栏 |
| 照搬 `window.openai` 私有扩展 | 跟着**MCP Apps 标准**走，私有能力只在 Kumi 独有的价值点上加（资产、评审、审批） |
| 让卡片绕过审批 | 卡片按钮是「人点的」，但写操作仍然必须走同一套 `actions` 审批记录；避免出现「点一下就投放出去」的第二条路径 |
| 把业务数据存在卡片状态里 | 遵守官方三分法：业务数据在集成 / 应用数据表，卡片只存展示状态，提交结果写进运行事件 |
| 再做一个独立的 Canvas 式第四栏 | OpenAI 在退出 Canvas 侧面板（第三方报道）；Kumi 的 artifacts 设计也已经论证过不加第四栏。保持「内联卡片 + 现有右侧分栏」 |
| 逐张卡片切换模型 | 与 composer 设计「不做逐条切换模型」一致 |

---

## 6. 场景化的优先级建议

估算单位：人周（1 名熟悉代码的工程师，含测试与文档）。

### P0（营销团队价值最高，直接复用现有底座）

**P0-1 会话内声明式交互卡片（Kumi Cards）**
- **场景**：投放复盘、周报、A/B 结果、SEO 清单、多版本文案对比。
- **做法**：
  - 新增内置工具 `show_card({ type, title, data, sourceStepIds, actions })`。组件目录第一批：`kpi`、`table`（排序 / 筛选）、`chart`（折线 / 柱状 / 饼）、`compare`（多版本并排、可选中 / 打分 / 批注）、`checklist`（逐项采纳 / 忽略）、`timeline/calendar`（只读）。
  - 卡片上的动作分两类：①「发一条结构化消息」（如「采用 B 版」→ 变成下一轮输入，带 `card_action` 元数据）；②「调用某个已绑定的工具」（走现有审批）。
  - 前端在 `Transcript.tsx` 里把硬编码卡片改成**卡片注册表**。现有的 Artifact、App、Integration 卡迁进同一套机制。
  - 卡片数据存在运行事件里，刷新、分享后仍在；可以「存为页面资产」。
- **落在**：Agent 工具编译（`server/engine/tools.ts`）、运行事件、Transcript、资产（页面）、i18n、设计系统。
- **工作量**：3–4 人周（含图表库选型，建议轻量方案；含 `docs/` 更新）。
- **风险**：模型乱用卡片 → 在系统提示词里写「何时用卡片」的规则，加评估（见 P1-4）；数字造假 → 校验 `sourceStepIds` 并在卡片上标注来源。

**P0-2 结构化提问 `ask_user`（表单 / 选项），与模板参数表单共用渲染器**
- **场景**：活动 brief、人群条件、预算分配初稿、发布参数（渠道、时间）、多选式追问（「这次活动更看重拉新还是转化？」）。
- **做法**：工具参数是 JSON Schema（与 MCP elicitation 的 `requestedSchema` 对齐，选项支持缩略图，学 OpenAI 富表单）。运行**暂停等人**，复用审批的等待、通知、跨实例轮询和超时机制。提交的值作为工具结果回给模型，同时写进审计。composer 设计 §2 的「模板参数小表单」用同一个 `SchemaForm` 组件。外部 MCP 的 elicitation 请求也走这里（顺带补上 MCP 的这块能力）。
- **落在**：`approval.ts` 的等待机制、`actions` 表（新增 kind 或新表）、通知、Composer。
- **工作量**：2–3 人周。
- **风险**：Solo 模式与 API Key 运行时没有人能答 → 需要决定：返回「无人可答」让模型用默认值继续，还是失败（见 §8 Q2）。

**P0-3 「先预览、后审批」的发布确认卡**
- **场景**：社媒发帖、邮件 / 短信发送、广告预算或出价修改、CRM 批量写入（HubSpot 的做法：写前预览，单次最多 10 条）。
- **做法**：集成动作和应用工具可以声明 `preview`：①引用组件目录里的 `channel_post` / `email` / `diff` / `table` 组件，加上字段映射；或②（P1 起）引用应用的 UI。`ApprovalCard` 在参数表上方渲染预览，支持**修改后批准**（改过的参数重新做 Schema 校验，审计里记下原值与改后值），影响面醒目（收件人数、预算变化额）。
- **落在**：系统集成定义（`server/integrations/schema.ts`）、应用 manifest `tools`、`ApprovalCard`、审批 API。
- **工作量**：2 人周（先做 `channel_post`、`email`、`diff` 三种预览）。
- **风险**：预览与实际发出不一致 → 预览只由「将要提交的参数」渲染，不由模型另写文案。

### P1（打开生态，补足协作）

**P1-1 应用即会话组件 + 桥协议对齐 MCP Apps**
- **场景**：品牌化的素材编辑器、营销日历拖拽排期、预算分配器、客户自研的看板。用 app-creator 做出来以后，**在会话里内联出现**，而不是只能去应用页。
- **做法**：manifest 的 `tools[]` 增加 `ui: { entry }`；运行时应用工具结果带上 UI，Transcript 用 AppFrame 的「内联」变体渲染（限高、可展开到右侧分栏）。宿主把工具输入 / 结果推给 iframe；应用可以 `tools/call`（只限本应用的工具，写操作审批）、`ui/message`（以当前用户身份发后续消息）、`ui/update-model-context`。`kumi-sdk` 内部改成说 MCP Apps 方言，原有 `kumi.*` 能力作为扩展保留。
- **落在**：应用 manifest / 发布（`server/engine/apps/`）、`bridge.ts`、AppFrame、应用工具包装器。
- **工作量**：4–5 人周。
- **风险**：内联 iframe 太多会影响性能 → 视口外卸载、同一应用复用；`allow-same-origin` 与路径形式发布共用同源的问题（APPS.md 已知限制）→ 内联渲染要求子域名形式。

**P1-2 作为 MCP Apps 宿主，渲染外部 MCP 的界面**
- **场景**：直接用 Canva、Amplitude、Hex、Figma、HubSpot 等已经做好的 MCP App（营销人已经在用的工具）。
- **做法**：MCP 工具结果保留 `structuredContent` 给模型（不再整体 stringify），读取 `_meta.ui.resourceUri` 预取 `ui://` 资源；用**独立源的沙箱代理页**（双层 iframe）渲染；CSP 来自资源元数据；界面发起的 `tools/call` 走现有 MCP 工具审批；默认关闭，由工作空间所有者按 MCP 资源逐个打开。可以考虑直接用 `@modelcontextprotocol/ext-apps` 的 AppBridge，或 `@mcp-ui/client`。
- **落在**：`server/mcp.ts`、`server/engine/tools.ts` 的 MCP 部分、MCP 资源设置、新的沙箱代理静态页（部署到独立域名）。
- **工作量**：3–4 人周（不含额外域名和证书的运维）。
- **风险**：第三方 HTML 的供应链与提示注入；需要独立域名；`@modelcontextprotocol/sdk` 版本（当前 1.27.1）需要确认是否支持相关字段。

**P1-3 卡片评审流（多人协作）**
- **场景**：文案 / 素材多版本评审、活动 brief 审批、周报定稿。
- **做法**：`compare` / 表单卡片可以「发起评审」→ 选成员（复用 MemberPicker）→ 生成评审资产（卡片快照 + 每人的选择、打分、批注 + 截止时间）→ 通知 → 评审完成后汇总结果回写原会话，作为一条结构化消息，可以触发 Agent 下一步。
- **落在**：资产模型（新类型或「存下来的消息」的扩展）、通知、权限 ACL、会话。
- **工作量**：3–4 人周。
- **风险**：与正式的审批（工具确认）概念混淆 → 文案上区分「确认（执行前）」与「评审（内容）」。

**P1-4 卡片与工具选择的评估**
- **做法**：学 OpenAI 的「golden prompt 集」：在评估集里加「应当用卡片 / 不应当用」「应当调用某个集成动作」的期望；deepeval 指标里加「卡片数字与工具结果一致」。
- **落在**：评估（`server/evals/`）。**工作量**：1–2 人周。

### P2（扩展到主动和开放式）

- **P2-1 定时与事件触发，主动推送卡片**：竞品监控、投放异常、周报自动生成。对齐 MCP Events 的订阅模型；结果是一个新会话或一条通知，内容是卡片。依赖：新增调度器 / 触发器（Kumi 目前没有）。4+ 人周。风险：成本失控 → 需要配额和每个空间的上限。
- **P2-2 集成动作「输出视图」**：集成作者在定义里给读操作配默认展示（如「广告报表 → table + chart」），模型不调 `show_card` 也能自动出卡。依赖：P0-1。1–2 人周。
- **P2-3 HTML 资产「内联小工具」与「升级为应用」**：现有 HTML 产出可以在消息里直接内联显示（不必点开分栏），一键「做成应用」进入 P1-1 的体系。1–2 人周。
- **P2-4 输入框 @ 外部内容**（学 Figma 的 composer mentions）：@ 引用里加「集成里的对象」（如 HubSpot 列表、广告系列），与 composer §3「@ 点名 Agent」一起设计。

### 汇总

| 编号 | 名称 | 营销价值 | 工作量 | 依赖的 Kumi 模块 | 主要风险 |
|---|---|---|---|---|---|
| P0-1 | 声明式交互卡片 | 复盘、周报、A/B、SEO、选稿全覆盖 | 3–4 人周 | tools.ts、运行事件、Transcript、资产 | 滥用、数字造假 |
| P0-2 | `ask_user` 表单 / 选项 + 模板参数表单 | brief、人群、预算的结构化输入 | 2–3 人周 | approval.ts、actions、Composer | Solo / API Key 无人可答 |
| P0-3 | 预览式审批 | 发布、发送、改预算安全可控 | 2 人周 | 集成 schema、ApprovalCard | 预览与实际不一致 |
| P1-1 | 应用内联 + MCP Apps 方言 | 品牌编辑器、日历、预算器 | 4–5 人周 | apps、bridge、AppFrame | 性能、同源问题 |
| P1-2 | MCP Apps 宿主 | 直接用 Canva / Amplitude / Hex | 3–4 人周 | mcp.ts、沙箱代理域名 | 第三方代码安全 |
| P1-3 | 卡片评审流 | 多人评审闭环（差异化） | 3–4 人周 | 资产、通知、ACL | 概念混淆 |
| P1-4 | 卡片 / 工具选择评估 | 质量可控 | 1–2 人周 | evals | — |
| P2-1 | 定时 / 事件推卡片 | 竞品监控、异常提醒 | 4+ 人周 | 新调度器 | 成本 |
| P2-2 | 集成输出视图 | 少写提示词就能出卡 | 1–2 人周 | 集成、P0-1 | — |
| P2-3 | HTML 内联 + 升级为应用 | 原型到应用的路径 | 1–2 人周 | 资产、应用 | — |
| P2-4 | @ 外部对象 | 上下文更精确 | 2 人周 | references、集成 | — |

---

## 7. 端到端旅程（加了交互界面之后）

### 旅程 A：双 11 活动，从策划到复盘

角色：市场经理小林（成员）、文案阿杰（成员）、品牌主管王姐（编辑者）、Agent「活动策划助手」（绑定技能「大促 brief」、集成：Ptengine、Meta ads、小红书 / 微信（假设有）、飞书）。

1. **发起**：小林在首页输入「策划一次双 11 活动，主推新品防晒，预算 30 万」。
2. **brief 表单（P0-2）**：Agent 没有连问五个问题，而是弹出一张 **brief 表单卡**：目标（拉新 / 转化，单选，预填「转化」）、预算 30 万、时间 10/24–11/11、目标人群（预填「近 90 天浏览过防晒品类的女性 18–35」）、渠道（多选：小红书、微信、Meta）、品牌禁用词（引用资产「品牌手册」）。小林改了两个字段后提交。
3. **数据依据（P0-1）**：Agent 调 Ptengine 和 Meta ads 读去年同期数据，出一张 **KPI + 渠道对比图卡片**（每个数字都标注来源步骤）。小林在图上点「小红书」，问「为什么去年小红书 ROI 最高」。
4. **预算分配（P1-1，应用组件）**：团队之前用 app-creator 做过一个「预算分配器」应用，它在会话里**内联出现**：拖动各渠道预算，预估 GMV 由应用工具计算并实时更新。小林定稿后点「用这个方案」，应用通过 `ui/message` 把方案发回会话。
5. **多版本文案（P0-1 + P1-3）**：Agent 按渠道各出 4 版文案和配图方向，用 **对比卡** 并排展示。小林勾了 6 版，点「发起评审」给阿杰和王姐。王姐在通知里打开评审资产，逐条通过 / 驳回，并批注「B2 的『最低价』违反广告法，换说法」。评审结论自动回到会话，Agent 按批注修改。
6. **发布确认（P0-3）**：Agent 调用「小红书发帖」「Meta 创建广告组」。审批卡里是**平台样式预览**（小红书笔记卡片的样子，Meta 广告的样子）+ 关键影响（预算 8 万、投放时间、受众规模约 120 万）。小林把发布时间从 20:00 改成 21:00 后批准。改动进审计。
7. **复盘（P0-1，未来 P2-1 自动）**：11/12，小林在同一个会话里说「复盘一下」。Agent 拉数据，出 **周报卡**（KPI、渠道表、亮点、问题），小林逐块调整后「存为页面」分享给团队。表现差的文案被加入评估集，作为下次「大促 brief」技能的反例。

**对比现状**：现在第 2、3、5、6 步都是文字往返，第 5 步要把文案复制到飞书文档找人评审，第 6 步的确认卡是 JSON 参数表，第 7 步要手动导出报表。

### 旅程 B：周一投放日报与异常处理

1. （P2-1）每周一 9:00，触发器以小林的身份运行「投放分析助手」，在通知里推一张卡：上周花费、ROAS、CPA 的 KPI 卡，异常标红（「Meta 广告组 X 的 CPA 涨了 63%」）。
2. 小林点开会话，在**可筛选的表格卡**里按广告组排序，选中广告组 X → 卡片通过 `update-model-context` 告诉 Agent「用户选中了 X」→ 小林问「什么原因？」
3. Agent 读取素材频次、受众重叠数据，给出两个处理方案的**选项卡**（「暂停 X」/「降低出价 20% 并换素材」）。小林选了第二个。
4. **预览式审批**：出价变更的 diff 卡（旧值 → 新值，日预算影响）→ 批准 → 调 Meta ads 写接口 → 卡片显示执行结果和回滚入口。
5. 一周后再看时，这条操作记录、选项和理由都在会话与审计里，可以直接做「上次调整是否有效」的对比。

---

## 8. 需要你决定的问题

1. **卡片协议路线**：建议「原生声明式卡片（P0）+ 应用 / MCP Apps iframe（P1）」两层并行。是否认可？还是先只做其中一层？
2. **`ask_user` 无人可答时**（Solo 模式、API Key 触发、应用 `agents.chat` 触发）：A. 返回「无人可答」由模型按默认值继续（推荐用于 Solo）；B. 运行失败；C. 转成通知等人（与审批相同）。
3. **外部 MCP Apps**：是否支持？由工作空间所有者按 MCP 资源逐个开启、默认关闭——是否可以？需要额外准备一个独立的沙箱代理域名（与应用子域名分开），这件事是否放进 LAUNCH-CHECKLIST？
4. **Kumi 应用的桥协议**：是否接受迁到 MCP Apps 方言（`kumi:*` 消息改为 `ui/*` + `tools/call`，`kumi.*` 能力保留为扩展）？系统未上线，按「不做兼容」原则可以直接切换。
5. **第一批营销集成和渠道预览组件**做哪些：小红书、微信公众号、抖音 / 巨量、Meta、Google Ads、邮件（哪家）、Ptengine？这决定 P0-3 预览组件的种类。
6. **评审的形态**：做成独立的「评审单」资产类型，还是扩展「存下来的消息」？评审人是否必须是工作空间成员（是否允许外部链接评审，例如给客户方）？
7. **图表与数据真实性规则**：是否强制「卡片里的数字必须引用工具结果」（没有来源就不渲染图表、降级为文字）？建议强制。
8. **定时 / 事件触发（P2-1）**是否列入上线范围？它会引入成本和配额问题（按空间、按 Agent 的上限）。
9. **对外叫法**：「卡片」「交互回复」，还是跟随行业叫「Intelligent UI / 生成式界面」？（用户可见处要用 Kumi 自己的词，三种语言一致。）

### 决定（2026-10-08，用户确认）

1. 两层都做：原生声明式卡片（P0）+ 应用 / MCP Apps iframe（P1）。
2. `ask_user` 无人可答（Solo、API Key、应用触发）：这些运行里不提供提问能力，模型按合理假设继续，并在结果里写明做了哪些假设。
3. 支持外部 MCP Apps：工作空间所有者按 MCP 资源逐个开启、默认关闭；独立的沙箱代理域名记进 LAUNCH-CHECKLIST。
4. Kumi 应用的桥协议直接换成 MCP Apps 标准（不做兼容）。
5. 第一批渠道预览：Meta、Google Ads、邮件。
6. 评审做成独立的资产类型（评审单）。外部评审人以后经分享链接加入。
7. 定时 / 事件触发不进上线范围，放下一轮。
8. 卡片里的数字必须引用工具结果（没有来源不渲染图表、降级为文字）——按建议采用。
9. 对外叫法：待设计文档里给出候选再定。

---

## 9. 来源清单

**OpenAI 官方（开发者文档，2026-10 抓取）**
- Add UI to your MCP server：https://developers.openai.com/plugins/build/chatgpt-ui
- UI guidelines：https://developers.openai.com/plugins/concepts/ui-guidelines
- Plugin Extensions：https://developers.openai.com/plugins/build/extensions（规范：https://github.com/openai/mcp-extensions）
- Plugin architecture / Skills / MCP Events / Optimize Metadata / Security & Privacy：https://developers.openai.com/plugins/llms-full.txt（单文件导出）
- ChatKit widgets：https://developers.openai.com/api/docs/guides/chatkit-widgets
- 官方公告「GPT-6 and Intelligent UI for everyone」：https://openai.com/index/gpt-6-for-everyone/（本次抓取 403，内容取自下列媒体转述）

**MCP / Anthropic / Google 官方**
- MCP Apps 提案（2025-11-21）：https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/
- MCP Apps 文档：https://modelcontextprotocol.io/docs/extensions/apps；示例：https://github.com/modelcontextprotocol/ext-apps/tree/main/examples
- Claude 交互式连接器（2026-01-26）：https://claude.com/blog/interactive-tools-in-claude
- Google Generative UI（2025-11-18）：https://research.google/blog/generative-ui-a-rich-custom-visual-interactive-user-experience-for-any-prompt/
- A2UI：https://developers.googleblog.com/introducing-a2ui-an-open-project-for-agent-driven-interfaces/

**合作方官方（营销案例）**
- Adobe in ChatGPT（2025-12-10）：https://news.adobe.com/news/2025/12/adobe-photoshop-express-acrobat-chatgpt
- Semrush in ChatGPT（2025-12-17）：https://www.semrush.com/news/439260-semrush-launches-official-app-in-chatgpt-offering-users-direct-access-to-semrush-data/
- HubSpot 深度研究连接器（2025-06）：https://www.hubspot.com/company-news/hubspot-deep-research-connector-for-chatgpt
- HubSpot 写入能力（2026-02-26）：https://developers.hubspot.com/changelog/take-action-with-chatgpt-update-crm-records-access-more-objects-and-engagements
- Canva MCP 与 ChatGPT：https://canva.com/newsroom/news/deep-research-integration-mcp-server/

**媒体转述**
- 9to5Mac（2026-10-07）：https://9to5mac.com/2026/10/07/openai-brings-gpt-6-to-chatgpt-and-debuts-intelligent-ui/
- MacRumors（2026-10-07）：https://www.macrumors.com/2026/10/07/chatgpt-intelligent-ui/
- PYMNTS（2026-10）：https://www.pymnts.com/news/artificial-intelligence/2026/openai-enables-chatgpt-to-answer-with-visuals-and-interactive-experiences/
- TechCrunch（2025-10-06）：https://techcrunch.com/2025/10/06/openai-launches-apps-inside-of-chatgpt/
- The Register（2026-03-13）：https://www.theregister.com/2026/03/13/claude_charts_a_new_course/
- YourStory（2025-12-17，应用目录）：https://yourstory.com/ai-story/openai-chatgpt-app-submissions

**第三方观点 / 待核实**
- Ken Ashe（官方说了什么、没说什么）：https://kenashe.ai/blog/2026-10-07-gpt-6-and-intelligent-ui-what-openai-actually-announced
- Explainx（组件库 + 编译器的解读）：https://explainx.ai/blog/chatgpt-intelligent-ui-gpt-6-interactive-answers-explained-2026
- beri.net（推理档位、管理员设置、配额）：https://www.beri.net/article/chatgpt-gpt-6-intelligent-ui-october-sol-luna-vs-work-codex-september-enterprise-admin-desktop-app
- The AI Career Lab（能否关闭）：https://theaicareerlab.com/blog/what-is-chatgpt-intelligent-ui-2026
- Canvas 退场：https://aiweekly.co/alerts/openai-silently-drops-canvas-from-gpt-55-update
- Apps → Plugins 改名：https://www.dragapp.com/blog/what-happened-to-chatgpt-plugins/
- ChatGPT 应用 iframe 沙箱逆向（Postman，2026-01）：https://dev.to/infoxicator/i-reverse-engineered-chatgpt-apps-iframe-sandbox-2ok3

**已知未验证**：Intelligent UI 的帮助中心说明与发布说明原文（help.openai.com 403）；「Work / Codex 仍用 9 月模型」等细节只见于第三方，未写进结论；Klaviyo、Mailchimp 是否有官方 ChatGPT 应用未查到。
