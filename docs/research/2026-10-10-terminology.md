# 竞品术语调研与 Kumi 的命名决定（2026-10-10）

用户要求（2026-10-10）：「关于可理解性检查，不要自己造，调研一下市场上的竞品看看人家文案命名参考，自己造的大白话会显得不专业」；随后授权「你直接帮我做选择，我相信你的品味」。

这份文档记录调研结果和每个命名决定的理由。命名原则写进了 [docs/copy-style.md](../copy-style.md) 第 4 节开头；设置清晰度走查见 [product-review/2026-10-09-settings-clarity.md](../product-review/2026-10-09-settings-clarity.md)。

## 0. 方法与可信度

一共查了 16 个产品，分三组。

| 组 | 产品 | 来源 | 中日文可信度 |
|---|---|---|---|
| 大模型厂商 | OpenAI ChatGPT（GPTs、Projects、Agents、Memory）、Anthropic Claude（Projects、Skills、Artifacts、Cowork、Claude Code）、Google Gemini（Gems、Gemini Enterprise / Agent Studio） | help.openai.com（经 Wayback 存档读取，直连 403）、support.claude.com、code.claude.com、platform.claude.com、support.google.com/gemini、docs.cloud.google.com，各取 en / zh / ja 版本 | OpenAI 的中日文帮助是机器翻译，界面标签常保留英文；Claude 帮助中心的中日文也偏机翻（例如「工件」「努力レベル」）；Google 的中文最接近界面原文 |
| 企业软件 | Microsoft Copilot Studio、Salesforce Agentforce、HubSpot Breeze、Notion AI、Jasper | learn.microsoft.com/zh-cn、/ja-jp（每页注明人工翻译 HT 或机器翻译 MT）、help.salesforce.com（只取到导航标题）、knowledge.hubspot.com/zh-cn、/ja、notion.com/zh-cn、/ja/help | Microsoft 以 HT 页为准；Salesforce 只有文档标题；Jasper 只有英文界面 |
| 构建平台 | Dify、Coze（扣子）、n8n、Zapier Agents、Relevance AI、Lindy | Dify 仓库 `web/i18n/locales/{en-US,zh-Hans,ja-JP}`（界面原文）；Coze Studio 仓库 `studio-i18n-resource/src/locales/{zh-CN,en}.json`（界面原文，没有日文）；其余四个是英文文档 | Dify 与 Coze 是界面原文，中文最可信 |

本文件里，产品前标「UI」的是界面标签，标「文档」的是帮助或文档里的说法。来源编号与链接见文末。

## 1. 主要发现

1. **「指令」是业界通用词。**
   - 英文都写 Instructions：OpenAI、Microsoft、HubSpot、Notion、Google、Zapier。
   - 中文：指令（Google Gem、HubSpot、Notion）、说明（Microsoft、OpenAI 机翻）、提示词（Dify）、人设与回复逻辑（Coze）。
   - 日文都写 指示。
   - Kumi 原来的「它负责做什么」是自造的说法。
2. **能力开关用名词，不用「能……」「允许……」。**
   - OpenAI GPT 的 Capabilities 是 Web Search / Canvas / Image Generation / Code Interpreter & Data Analysis。
   - Claude 是 Code execution and file creation / Memory。
   - Copilot Studio 是 Code interpreter / Memory。
   - Kumi 原来的「能运行代码、处理文件（沙箱）」「能做应用」「允许保存记忆」读起来像句子，不像设置项。
3. **运行代码：「代码执行」或「代码解释器」。**
   - 代码执行：Claude「代码执行和文件创建 / コード実行とファイル作成」，Dify「代码执行 / コード実行」。
   - 代码解释器：Microsoft「代码解释器 / コード インタープリター」，OpenAI「Code Interpreter」。
   - Kumi 的能力不只是解释 Python，还能执行命令、读写文件、构建应用，所以选「代码执行」。
4. **思考强度：「思考」+ 等级。**
   - Google：思考等级 / Thinking level / 思考レベル。
   - Claude：Effort（低 / 中 / 高 / 超高 / 最大）。
   - ChatGPT：Thinking 档（即时 / 中 / 高 / 极高）。
   - Coze 与 Dify 的开关叫「深度思考」，但只有开 / 关。
   - Kumi 有 7 档，选 Google 的「思考等级」。档位名对齐 ChatGPT 与 Claude：极高 / Extra high / 非常に高い。
5. **生成参数照搬业界原词。**
   - 温度 / Temperature / 温度：Google、Microsoft、Dify。Coze 叫「生成随机性」。
   - 最大回复长度：Coze 的叫法。Google 是「输出词元数上限 / 最大出力トークン」，Relevance 是 Maximum output tokens，Dify 是「最大标记」。
   - 「回答的随机性」「单次回复长度上限」是自造的。
6. **轮数沿用开发者 SDK 的说法；超时用「超时」。**
   - 消费级产品都没有把轮数和超时当界面设置，只有开发者工具有。
   - 轮数：Anthropic 的 `maxTurns`、OpenAI Agents SDK 的 `max_turns` 都叫 turns；Dify、n8n 叫 Max iterations / 最大迭代次数。
   - 超时：Dify / Coze 叫「超时时间 / 超时设置」，日文「タイムアウト」。
7. **人工确认：「问不问你」三档，最后一档叫「自动」。**
   - ChatGPT 应用权限：始终询问 / 重要操作 / 从不询问。
   - Claude：手动 / 自动，Cowork 有手动批准 / 自动批准 / 跳过所有批准。
   - Relevance：Auto Run / Approval Required。
   - Lindy：Always allow / Require approval。
   - Copilot Studio 的工具选项：「在运行之前询问最终用户」。
   - Kumi 的「逐次确认 / 外部操作才确认 / 全自动」按这个格局改名，Solo 开关同名。
8. **@ 一个 Agent 叫「提及 / Mention / メンション」。**
   - Notion「@mention Agents」；Claude Code「@-mention」。
   - Dify：提及 / メンション。
   - Coze：「@智能体」。
   - Kumi 的「点名」是自造的。
9. **以下沿用 Kumi 原来的叫法，和业界一致或没有共识：**
   - 技能 / Skill / スキル：OpenAI、Claude、Google、Microsoft、Notion 都用。
   - 工具 / Tools / ツール：Microsoft、Dify。
   - MCP 服务：所有产品都不翻译 MCP。
   - 开场问题 / Conversation starters：Dify「开场问题」，OpenAI「Conversation starters」。
   - 提示词模板 / Prompt templates：Microsoft「提示模板」，Salesforce「提示模板」。
   - 子 Agent / Sub-agents / サブエージェント：Claude、Salesforce、Google、Microsoft。
   - 草稿 / 发布 / 已发布：全部产品。
   - 可查看 / 可编辑：Claude、OpenAI。
   - 所有者 / 成员：OpenAI、Claude、Notion、Coze。
   - 工作空间：OpenAI、Notion、Dify、Coze。
   - 资产库 / Library / ライブラリ：ChatGPT 的 Library。
   - 交互卡片：Coze「卡片」，Microsoft「自适应卡片」。
   - 系统集成：Zapier、Lindy、HubSpot 叫 Integrations；Claude 叫 Connectors，OpenAI 叫 Apps，没有共识。
   - 评估：Microsoft「代理评估 / 测试集」，Coze「评测 / 评测集」，Claude API「评估」，没有共识。

## 2. 概念 × 竞品对照（摘要）

每格写 中文 / English / 日本語。「—」表示没有这个功能或没查到；英文产品只写英文。

| 概念 | OpenAI | Claude | Google | Microsoft Copilot Studio | Dify | Coze | 其他 |
|---|---|---|---|---|---|---|---|
| 指令 | 说明 / Instructions / 指示 | 设置项目说明 / Project instructions / プロジェクト指示 | 指令 / instructions / カスタム指示（Gem，UI） | 说明（UI）、指令（正文） / Instructions / 指示 | 提示词 / Prompt / プロンプト | 人设与回复逻辑 / Persona & Prompt | HubSpot、Notion：指令 / 指示；Zapier：Instructions |
| 知识 | 知识 / Knowledge / ナレッジ | 项目知识库 / project knowledge / プロジェクトナレッジ | 知识 / Knowledge / 知識 | 知识 / Knowledge / ナレッジ | 知识库 / Knowledge / ナレッジベース | 知识 / Knowledge | HubSpot：知识 / ナレッジ |
| 记忆 | 记忆 / Memory / メモリ；「引用已保存的记忆」 | 记忆 / Memory / メモリ | 记忆功能 / Memory / メモリー | 记忆 / Memory / メモリ | 记忆 / Memory / メモリ | 记忆、长期记忆 / Long-term memory | Relevance：Long-Term Memory |
| 工具与集成 | 应用、操作、插件 / Apps, Actions, Plugins / アプリ、アクション | 连接器 / Connectors / コネクタ | 关联的应用 / Connected Apps / アプリ連携 | 工具、连接器 / Tools, Connector / ツール、コネクタ | 工具、插件 / Tools / ツール | 插件、工具 / Plugins | Salesforce、HubSpot：操作 / アクション；Zapier、Lindy：Integrations |
| MCP | MCP | 连接器（MCP） | custom apps（MCP） | 模型上下文协议 / Model Context Protocol | MCP | MCP服务 | 都不翻译 |
| 代码执行 | Code Interpreter & Data Analysis / Code Interpreter & データ分析 | 代码执行和文件创建 / Code execution and file creation / コード実行とファイル作成 | —（Canvas） | 代码解释器 / Code interpreter / コード インタープリター | 代码执行 / Code / コード実行 | 代码 / Code | n8n：Code node |
| 人工确认 | 始终询问 / 重要操作 / 从不询问；允许一次 / 始终允许 | 手动 / 自动；需要批准 / 始终允许；Manually approve / Automatically approve / Skip all approvals | 确认；Approval / 承認（Enterprise） | 在运行之前询问最终用户 / Ask the end user before running / 実行する前にエンド ユーザーに質問 | 人工介入 / Human Input / 人間の入力 | — | Relevance：Auto Run / Approval Required；Lindy：Always allow / Require approval；Zapier：Require approval |
| 思考 | 思考：即时 / 中 / 高 / 极高 / Thinking / 即時 / 中程度 / 高い / 非常に高い | 工作量（MT）/ Effort：Low…Extra high / Max / 努力；扩展思考 / extended thinking / 拡張思考 | 思考等级 / Thinking level / 思考レベル（Low / Medium / High） | 深度推理 / Deep reasoning / 詳細な推論 | 深度思考中 / Thinking... / 考え中 | 深度思考 / Thinking | Relevance：Effort Level |
| 温度 | —（只在 API） | —（只在 API） | 温度 / Temperature / 温度 | 温度 / Temperature / 温度 | 温度 / Temperature | 生成随机性 / Temperature | n8n：Sampling Temperature |
| 最大输出 | —（API max_output_tokens） | —（API max_tokens） | 输出词元数上限 / Maximum output tokens / 最大出力トークン | — | 最大标记 / Max Tokens | 最大回复长度 / Response max length | Relevance：Maximum output tokens |
| 轮数 | Agents SDK max_turns | 最大轮次（Claude Code maxTurns） | — | — | 最大迭代次数 / Maximum Iterations / 最大反復回数 | — | n8n：Max Iterations |
| 超时 | — | — | — | — | 超时设置 / Timeout / タイムアウト | 超时时间 / Timeout | Relevance：Agent Timeout |
| 开场问题 | 对话开场白 / Conversation starters / 会話スターター | — | 起始提示 / starter prompts / 開始プロンプト（Enterprise） | 对话启动 / Conversation Start | 开场问题 / Opening Questions / 開始質問 | 开场白预置问题 | |
| 提示词模板 | — | — | — | 提示模板 / Prompt templates / プロンプトテンプレート | — | 快捷指令 / Shortcuts | Salesforce：提示模板；Jasper：Prompt Library |
| 技能 | Skills | 技能 / Skills / スキル | 技能 / Skills / スキル | 技能 / Skills / スキル | Skill / Skills / スキル | 技能（是工具的分组，不是技能包） | Notion：技能 / スキル；Lindy：Skills |
| 子 Agent | handoffs（SDK） | 子代理 / sub-agents / サブエージェント | 子代理 / subagent / サブエージェント | 子智能体 / Child agent / 子エージェント | Agent 策略 | 多 Agents、跳转 | Salesforce：子代理 / Subagents |
| @ 一个 Agent | 输入 @ 来引入 GPT | @-mention（Claude Code） | 即将改为 @ | —（在指令里用 /） | 提及 / Mention / メンション | @智能体 | Notion：@mention Agents |
| 评估 | Preview | 评估、测试用例 / evaluations, test cases / 評価、テストケース | Preview、Runs | 代理评估、测试集、测试用例 / Agent evaluation, Test set / エージェント評価、テストセット | — | 评测、评测集 | Salesforce：测试中心、测试套件；n8n：Evaluations |
| 发布 | 草稿、发布 / Create, Update / 下書き | 发布、取消发布 / Publish, Unpublish / 公開、公開を取り消す | 草稿、发布 / draft | 发布 / Publish / 公開 | 发布、草稿、已发布 / Publish, Draft / 公開、ドラフト | 发布、草稿 | Salesforce：激活 / 有効化 |
| 分享权限 | Can chat / Can view settings / Can edit / チャット可能 / 編集可能 | 可查看 / 可编辑 / Can view / Can edit / 表示可能 / 編集可能 | 查看者 / 编辑者 / 所有者 / Viewer / Editor / 閲覧者 / 編集者 | 共享、所有者 / Share, Owner / 共有 | 访问权限 / Access / アクセス権限 | 协作者 / Collaborator | Notion：允许查看 / 允许编辑 / 全部权限 |
| 角色 | 所有者 / 管理员 / 成员 / Owner, Admin, Member / オーナー / 管理者 / メンバー | 用户 / 管理员 / 所有者 / User, Admin, Owner | 应用管理员 | 环境创建者 / 系统管理员 | 工作空间所有者 / 管理者 / Workspace Owner / Admin / ワークスペースのオーナー | 所有者 / 管理员 / 成员 / Owner / Admin / Member | Notion：工作空间所有者、成员、访客 |
| 文件库 | 资料库 / Library / ライブラリ | 工件（MT） / Artifacts / アーティファクト | 笔记本 / notebooks / ノートブック | — | 文件 / Files / ファイル | 资源库 / Resource Library | Lindy：Artifacts |
| 应用与卡片 | canvas、apps | Artifacts、交互式连接器 / interactive connectors | Canvas | 自适应卡片 / Adaptive card / アダプティブ カード | 应用 / App / アプリ | 卡片 / Card(s)、应用 | |

## 3. Kumi 的命名决定

**原则**
- 设置名用业界通用词，三种语言各取主流产品在那种语言里的叫法。
- 大白话只写在说明行：它管什么、改了会怎样、依赖什么。
- 不露实现词（沙箱、harness、slot……），也不造口语化的新词。
- 没有共识时取主流产品用得最多的，并写明理由。

### 3.1 改名

| 概念 | 原来 | 现在（中 / 英 / 日） | 理由 |
|---|---|---|---|
| 系统提示词 | 它负责做什么 | **指令 / Instructions / 指示** | 英文所有产品都叫 Instructions；中文 Google、HubSpot、Notion 叫「指令」；日文都叫「指示」。原来的「它负责做什么」改写进输入框占位与说明 |
| 读长期记忆 | 使用长期记忆 | **记忆 / Memory / メモリ** | OpenAI、Claude、Microsoft、Dify、Coze 的开关都叫 Memory / 记忆。新建页摘要卡芯片、记忆页空状态（「还没有记忆」）也同名，界面上不再出现「长期记忆」 |
| 写长期记忆 | 允许保存记忆 | **保存记忆 / Save memories / メモリを保存** | ChatGPT 是「已保存的记忆」，Claude 有「查看和编辑记忆」。开关用名词短语，不用「允许……」 |
| 产出资产 | 允许产出资产 | **保存到资产库 / Save to Library / ライブラリに保存** | ChatGPT 的 Library、Kumi 已有的资产库同名；开关用名词短语。新建页摘要卡的能力芯片同名（不再写「产出资产」，2026-10-10 r7 走查） |
| 运行代码、处理文件 | 能运行代码、处理文件（沙箱） | **代码执行 / Code execution / コード実行** | Claude「代码执行和文件创建」、Dify「代码执行」。比「代码解释器」（Microsoft、OpenAI）贴切：Kumi 的能力不只是解释 Python。「沙箱」去掉，「隔离的执行环境」写在说明里 |
| 执行环境里也确认 | 运行代码、改文件前也要确认 | **代码执行前确认 / Require approval for code execution / コード実行前に承認** | 和工具的「调用前确认」同一个句式；英文对齐 Zapier「Require approval」 |
| 创建技能 | 能创建技能 | **技能构建 / Skill builder / スキルの作成** | 开关名与对应的内置技能同名，名词短语，同 GPT 的 Capabilities 写法；原来编辑页「内置技能」组里就叫这个 |
| 做应用 | 能做应用 | **应用构建 / App builder / アプリの作成** | 同上 |
| 接入系统 | 能接入新系统 | **集成构建 / Integration builder / システム連携の作成** | 同上 |
| 写数据表 | 允许写数据表 | **数据表写入 / Write to tables / テーブルへの書き込み** | 名词短语 |
| 不经确认直接执行（原 Solo） | 全自动运行 | **自动运行 / Auto-run / 自動実行** | Claude 的「手动 / 自动」、Relevance 的 Auto Run。「全」字多余 |
| 会话的确认方式（三档） | 逐次确认 / 外部操作才确认 / 全自动 | **始终询问 / 重要操作时询问 / 自动运行**；Always ask / Ask for important actions / Auto-run；常に確認 / 重要な操作で確認 / 自動実行 | 照 ChatGPT 应用权限的「始终询问 / 重要操作 / 从不询问」格局；最后一档与编辑页开关同名，不写「从不询问」。日文不写「重要な操作のみ確認」：中英文都没有「只」的意思，「のみ」多出一层限定（2026-10-10 r7 走查） |
| 思考强度 | 深度思考（推理档位、推理深度） | **思考等级 / Thinking level / 思考レベル**；底栏与「模型与运行」组摘要「思考：中 / Thinking: Medium / 思考：中」（名字和值之间有冒号，不写「思考中」） | Google 三种语言都是这个词；Kumi 有 7 档，不是 Coze / Dify 那种「深度思考」开关 |
| 思考档位 | 关闭 / 最少 / 低 / 中 / 高 / **很高** / 最大 | 关闭 / 最少 / 低 / 中 / 高 / **极高** / 最大；Off / Minimal / Low / Medium / High / Extra high / Max；オフ / 最小 / 低 / 中 / 高 / 非常に高い / 最大 | 对齐 ChatGPT「极高」、Claude「Extra high / 非常に高い」 |
| 模型能力标签 | 深度思考（支持深度思考） | **推理模型 / Reasoning model / 推論モデル** | 「推理模型」是行业通称；Microsoft 写「深层推理模型」 |
| Temperature | 回答的随机性 | **温度 / Temperature / 温度** | Google、Microsoft、Dify 三种语言都叫「温度」 |
| 最大输出 | 单次回复长度上限 | **最大回复长度 / Max output tokens / 最大出力トークン数** | 中文取 Coze 的界面原文（比 Dify 的「最大标记」好懂）；英日取 Google、Relevance 的叫法 |
| 运行超时 | 运行时间上限 | **运行超时 / Run timeout / 実行タイムアウト** | Dify / Coze 叫「超时时间」，日文「タイムアウト」 |
| 确认等待超时 | 等你处理的时长上限 | **确认超时 / Approval timeout / 承認タイムアウト** | 同上；「确认」是 Kumi 术语表里工具调用前确认的词 |
| 模型名覆盖 | 指定模型 | **模型名称 / Model name / モデル名** | Kumi 评估设置里已有同名字段「模型名称（留空用连接的默认模型）」 |
| 能力页签的开关组 | 基础能力（更早叫「默认开启」） | **内置能力 / Built-in capabilities / 組み込み機能** | 对应 ChatGPT GPT 的 Capabilities |
| 子 Agent 一节 | 请其他 Agent 帮忙 | **子 Agent / Sub-agents / サブエージェント** | Claude、Salesforce、Google、Microsoft 都叫子代理或 subagent；字段名本来就是「子 Agent」 |
| @ 一个 Agent | 点名 | **提及 / Mention / メンション** | Notion、Claude Code 叫 @-mention；Dify 叫「提及 / メンション」 |

### 3.2 沿用（和业界一致）

技能、工具、MCP 服务、开场问题、提示词模板、最大轮数、交互卡片、引用、草稿 / 已发布 / 发布、可查看 / 可编辑 / 可管理、所有者 / 编辑者 / 成员 / 查看者、工作空间、资产库、评估 / 评估集 / 用例、系统集成、执行服务（设置页名）。

**没有共识、沿用 Kumi 原来叫法的几个**
- **系统集成**：Claude 叫 Connectors，OpenAI 叫 Apps，Google 叫 Connected Apps，Zapier、Lindy、HubSpot 叫 Integrations，没有共识。Kumi 的集成是「把一个外部平台的接口做成一组动作」，和 Integrations 的意思最接近；改名牵动导航、构建助手、审计，收益小。
- **评估集**：Microsoft 叫测试集，Coze 叫评测集，没有共识，保持和「评估」同一个词根。
- **最大轮数**：Anthropic 与 OpenAI 的 SDK 都叫 turns；Dify、n8n 的「迭代次数」更偏工作流。运行状态里的「已达到最大轮数」不用跟着改。
- **执行服务**：设置页配置的是外部服务（平台托管、E2B、自建），不是某个能力开关，保留。

### 3.3 说明行怎么写

名字照业界，说明行讲清三件事：它管什么、改了会怎样（影响谁、花不花钱、能不能撤销）、依赖什么。例如：
- **温度**：「越低回答越稳定、每次越一致；越高越多变。范围 0–2，一般不用改。」
- **代码执行**：「在隔离的执行环境里运行代码、读写文件（表格、图片、文档）；工作空间没配置执行服务时不生效。」

## 4. 来源

- **OpenAI**：help.openai.com/{en,ja-jp,zh-hans-cn}/articles/8554397、8554407、8798878（GPTs）、8590148、11146739（memory）、11487775、12584461（apps / MCP）、20001354（thinking levels）、20001143（Workspace Agents）、20001066（skills）、10169521、20001052、11750701（projects / library / roles）；developers.openai.com/api/docs/guides/reasoning。
- **Claude**：support.claude.com/{en,ja,zh-CN}/articles/8664678（effort / thinking）、11817273（memory）、12512176、13837440、11176164（skills / plugins / connectors）、12111783（code execution）、16761823、13364135（Cowork 审批）、9267276、9519189（roles / sharing）、17153992、9547008（artifacts）；code.claude.com/docs/{en,ja,zh-CN}/permission-modes、/sub-agents；platform.claude.com/docs/{en,ja,zh-CN}/build-with-claude/extended-thinking、/effort。
- **Google**：support.google.com/gemini/answer/15146780、16504957、18560919、17094296（Gems / skills）、16598469（memory）、13695044（apps）、16345172（Deep Think）；docs.cloud.google.com/gemini/enterprise/docs/workflow-builder/…、/gemini-enterprise-agent-platform/models/capabilities/content-generation-parameters、/models/thinking（?hl=zh-cn / ja）。
- **Microsoft**：learn.microsoft.com/{zh-cn,ja-jp}/microsoft-copilot-studio/authoring-instructions、add-tools-custom-agent、agent-extend-action-mcp、code-interpreter-for-prompts、authoring-add-other-agents、flows-advanced-approvals、analytics-agent-evaluation-intro、admin-share-bots、prompt-model-settings、authoring-reasoning-models、agents-experience/memory-overview、agents-experience/skills-overview。
- **Salesforce**：help.salesforce.com/s/articleView?id=ai.agent_builder_intro.htm&language={zh_CN,ja}。
- **HubSpot**：knowledge.hubspot.com/{zh-cn,ja}/ai-tools/customize-breeze-agents。
- **Notion**：notion.com/{zh-cn,ja}/help/custom-agents、notion-agent、create-and-manage-skills、sharing-and-permissions、add-members-admins-guests-and-groups。
- **Jasper**：jasper.ai/studio、jasper.ai/updates（只有英文）。
- **Dify**：github.com/langgenius/dify `web/i18n/locales/{en-US,zh-Hans,ja-JP}/{app-debug,agent-v-2,common,workflow,workflow-human-input,tools,permission,skill,navigation}.json`；模型参数标签见 github.com/langgenius/dify-plugin-sdks `src/dify_plugin/entities/model/__init__.py`。
- **Coze**：github.com/coze-dev/coze-studio `frontend/packages/arch/resources/studio-i18n-resource/src/locales/{zh-CN,en}.json`（键：model_config_temperature、devops_publish_multibranch_ModelInfo.MaxTokens、model_list_thinking_title、bot_ide_shortcut、bot_edit_type_memory、bot_edit_type_skills、team_management_role_*）。
- **n8n**：docs.n8n.io（AI Agent node、human-in-the-loop-tools、evaluations）。
- **Zapier**：help.zapier.com（Agents tools、require approval）。
- **Relevance AI**：relevanceai.com/docs（tools approval mode、agent settings）。
- **Lindy**：docs.lindy.ai（integrations guardrails、memory、skills）。
