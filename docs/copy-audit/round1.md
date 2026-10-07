# 文案审查第一轮（en 词典 agents/app/apps/assets/conversation/components/common/auth/sessions/home 逐行 + 全词典术语统计）

总体：中文已克制（「您」0、「智能体」0、套话仅 2 处「一键」）。AI 味主要在：A 术语不一致；B 暴露实现细节（harness、实例/数据库、E2B、HTTP 410、146 KB、Cloudflare 边缘）；C「该/此」约 44 处；D 过度解释；E 英文风格不统一（引号、Couldn't/Failed to、Please、Library 大小写）。

## 规则
中文
1. 称「你」；不用「该/此」指代眼前的东西，用「这个/这条」。反：该审批已经处理或过期 → 正：这条审批已经处理或已过期
2. 一个概念一个词（见术语表）。
3. 不写实现细节（进程、实例、HTTP 状态码、供应商名、字节上限）。反：已下线（访问返回 410）→ 已下线
4. 说明一句话一个意思，最多两句；开关说明讲「打开后会怎样」+ 一个关键风险。
5. 不穷举会变化的列表，用上位词。
6. 导航路径用界面真实名字，写「A → B」。反：「模型与设置 → 执行服务」「设置 · 成员」→「工作空间设置 → 执行服务」「工作空间设置 → 成员」
7. 报错「X 失败：原因」或「没能 X」，直接给下一步；「请稍后重试」→「稍后再试」。
8. 不说「AI」，说集成构建助手 / 应用构建助手 / Agent。
9. 不用开发黑话：迭代 → 接着改；试调 → 试运行（注：界面页签现名「试调用」，统一时一并考虑）。
10. 不重复界面已可见的信息；空状态只写为什么空 + 怎么开始。
英文
11. Sentence case；导航名 Library / Trash 大写。
12. 失败统一 Couldn't …（现 96:9）。
13. 不写 Please。
14. 引号与撇号统一直引号 " 和 '（现弯引号 65、弯撇号 55）。
15. conversation 而不是 chat（「New chat」类按钮可例外需写进术语表——建议也统一为 New conversation 以与中文「新会话」一致）。
16. API key（key 小写，现 API Key 45 / API key 11）。
日文（待日文审查核对）
17. ボタン体言止め、説明はです・ます；「〜することができます」→「〜できます」；不用「〜させていただきます」。
18. 記号は全角「」（）：、… は 1 文字。
19. 用語は表に従う。

## 术语表
| 概念 | 中文 | 英文 | 日文 |
|---|---|---|---|
| 技能 | 技能（Skill 只留在技术标识 SKILL.md、skill-creator） | skill | スキル |
| Agent | Agent | agent | エージェント |
| 会话 | 会话（「新对话/开始对话/调试对话」→「新会话/开始会话/调试会话」；泛指的「对话」如「较早的对话已压缩」「密钥不会经过对话」可留） | conversation（session 只用于登录过期） | 会話 |
| 工作空间 | 工作空间（「全空间」→「全体成员」或「整个工作空间」；「空间内链接」→「工作空间链接」） | workspace | ワークスペース |
| 账号 | 账号（账户 8 处改） | account | アカウント |
| 资产 | 资产（用户可见处的「资源」改；技能包 resources 可叫「附带文件」） | asset；库名 Library | アセット |
| 资产库 | 资产库 | Library | アセットライブラリ |
| 系统集成 | 系统集成（按钮可简称「集成」）；API Key 调用方的「外部集成」→「外部调用方」 | integration | 連携（日文审查定） |
| 审批 | 名词审批；动词「需要你确认」 | approval / approve | 承認 |
| MCP 服务 | MCP 服务 | MCP server | MCP サーバー |
| 执行服务 | 执行服务（「脚本执行」全改；「沙箱」只在技术说明） | execution service | 実行サービス |
| 目录 | 目录 | folder | フォルダ |
| 评估集 / 用例 | 保持 | eval set / case | 評価セット / ケース |
| 产品名 | 现状 Pi Studio 9 / Studio 24；待定（建议保持 Pi Studio，不引入新名） | | |
| 应用修改 | 接着改（迭代 7 处改） | Keep improving / Improve an existing app / Update | 改善を続ける |
| 状态 | 就绪→Ready；可用→Available（两者别都译 Ready） | | |

## 具体条目（节选，改键=中文键要改并同步 en/ja）
3.1 全站元信息：app.ts:88/common.ts:19「基于 Pi Core 的本地 Agent 工作台……」不准确（SaaS 不是本地）→「在一个工作台里构建 Agent，连接工具和系统集成，管理资产，做评估，发布应用。」；app.ts:46「模型 · 成员 · API Key · 脚本执行」→「… · 执行服务」；agents.ts:276 沙箱工具说明 → 「给 Agent 加上 bash、读文件、写文件、编辑文件四个工具，在「工作空间设置 → 执行服务」配置的沙箱里运行；除读文件外每次都要你确认。没配置执行服务时不生效。」；agents.ts:302 与 connections 里 6 处「AI」→「集成构建助手」。
3.2 术语批量：Skill→技能（agents.ts:67–72、174；connections.ts:220、262）；对话→会话（app.ts:14、25；components.ts:40；agents.ts:129、136、221；conversation.ts:55、56；sessions.ts:13；英文 New chat/Debug chat/starting chats/in a chat/chat input → conversation）；空间→工作空间（41 处，`grep -n '[^作]空间' shared/i18n/locales/en/*.ts`）；账户→账号 8 处；迭代→接着改（apps.ts:116、141、181）；就绪/可用 英文区分；资源→资产（settings.ts:210–213 审计、server「此 API Key 无权修改这个资源」「找不到资源或资源不属于当前工作空间」）。
3.3 实现细节：conversation.ts:38 harness → 「这次运行每一步的耗时和状态（敏感信息已隐藏）。」；conversation.ts:109 实例失联 → 「服务切换时这次运行被中断，为免重复执行已停止。可以点「继续」接着做。」（核对界面上是否真有「继续」按钮）；conversation.ts:116 沙箱不可用 → 「沙箱暂时不可用，这次运行用不了文件和命令工具：{error}」；assets.ts:115 E2B 预览说明 → 「在沙箱里运行这个项目并预览，约 30 分钟没人查看会自动关闭。」；assets.ts:120「已下线（访问返回 410）」→「已下线」；assets.ts:291 → 「下线后约 1–2 分钟内，这个地址就打不开了；之后可以重新发布。」；assets.ts:126 → 「首次发布几秒内可以访问；更新和下线约 1–2 分钟后生效。」；assets.ts:186 → 「这份资产太大，描述暂时不能在这里修改。」；assets.ts:281「缺少 sessionId」→「缺少会话信息，刷新页面后再试」；agents.ts:203 子 Agent 说明 → 「这个 Agent 可以把任务交给子 Agent。最多套 3 层，子 Agent 用掉的 token 计入这次运行。」；「决策已记录；驱动该运行的实例会在轮询中继续执行」→「已记录，运行会继续」。
3.4「该/此」约 44 处：`grep -n '"[^"]*[该此][^"]*":' shared/i18n/locales/en/*.ts`；尽量主动句（「这个 Agent 没有绑定技能「{name}」」）。
3.5 过度解释：assets.ts:64 资产库说明 → 「团队的资产都在这里，可以用目录整理、分享给成员。」；assets.ts:85 → 「删除的内容会在这里保留 30 天。」；agents.ts:278 Solo 说明 → 「Agent 自己跑完整个任务：工具调用不再等你确认（都记在审计里），子 Agent 也一样；中断过、结果不明的调用不会自动重试。长任务记得调高「最大轮数」和「运行时限」。」；agents.ts:294「放心交给它」→「开启前确认它的工具和权限可以无人值守地运行。」；agents.ts:195 → 「只开放任务需要的能力。技能用到时才加载全文，不会扩大工具权限。」；agents.ts:169/170、182/183 同义键合并；agents.ts:232 → 「每次保存（包括回滚和勾选「以后自动允许」）都会留一个版本，最多保留 20 个。」；conversation.ts:99「{tools} 次工具」→「{tools} 次工具调用」；conversation.ts:121 与 218 合并；「一键」2 处去掉；settings.ts:43 路径发布说明精简（环境变量放文档）。
3.6 英文：Failed to → Couldn't（apps.ts:136；assets.ts:292–294、299；evals.ts:154、175；server.ts:362；settings.ts:377）；去 Please（10 处）；引号统一；library → Library（apps.ts:140、147、203、212；evals.ts:234；server.ts:354–355）；API Key → API key；settings.ts:221 去 Just；Steer 低优先级。
