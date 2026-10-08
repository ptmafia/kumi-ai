# Kumi · 组建你的 Agent 团队

Kumi 取自中日文的「组 / 組」：组建团队。这是一个多租户 B2B SaaS 的 Agent 工作空间，基于 **Pi Core Agent SDK** 构建：团队在一个工作空间里搭 Agent、接业务系统、沉淀资产、评估质量，再把做好的东西做成应用给大家用。包含中文 / English / 日本語界面、Node.js API 服务和持久层（默认本地 SQLite，通过 `DATABASE_URL` 可切换到 PostgreSQL 或 MySQL，见 [docs/DATABASE.md](docs/DATABASE.md)）。

## 1. 本地启动

需要 **Node.js 22.19 或更高版本**（推荐 Node.js 24）。首次安装依赖需要联网；本地运行不需要部署平台、云数据库或 Docker。

```bash
npx --yes pnpm@11.25.0 install --frozen-lockfile   # 或 npm run setup
npm run dev
```

打开 **http://127.0.0.1:3008**。第一次访问时创建自己的账号（密码至少 10 个字符）。项目没有预设账号或 API Key。

`npm run dev` 下前端修改会热更新；修改 `server/` 后需要停止并重新运行。构建与运行构建版本：

```bash
npm run build
npm start
```

请保留 `pnpm-lock.yaml` 与 `pnpm-workspace.yaml`，以使用锁定版本及依赖安装策略。服务启动时读根目录的 `.env`（不覆盖已有的环境变量）；配置项见第 6 节与 [.env.example](.env.example)。

**生产部署**（多实例、滚动发布零停机、Docker 镜像、Kubernetes 示例、环境变量全集与运维手册）见 [docs/DEPLOY.md](docs/DEPLOY.md)。

## 2. 第一次使用

1. 创建账号后自动进入「<你的名字>的工作空间」，里面有一个示例 Agent「落地页诊断助手」，带示例技能和工具。
2. 还没有模型连接时，Agent 用**演示模型**：真的经过 Pi Core 的多轮执行和工具调用，但回复与指标是固定示例，不调用大模型。首页会提示「添加模型」。
3. 在「设置 → 模型连接」添加模型：选服务商与模型、填 API Key，点「测试并保存」——先测表单里的配置，失败不保存。可以把一个连接设为工作空间的**默认模型**；没设时用最早建的、有密钥的连接。内置构建助手都用默认模型。
4. 在首页或 Agent 页「开始会话」，发一条消息。首页默认选上次用的 Agent，没有就选团队推荐的。

模型支持这几种接入：内置模型列表（pi-ai 目录里只需 API Key 的服务商，上下文窗口与价格自动带出）、OpenAI Chat Completions 兼容协议、Anthropic Messages 协议、OpenRouter（会加载它的模型列表供选择）。网关需同时支持流式输出和工具调用。「推理档位」由 SDK 映射成各家的具体参数。尚未实现 Responses 专属模型或模型的 OAuth 登录。

## 3. 功能概览

侧边栏按「要做什么」分组：标题栏是 Kumi 标志、通知铃铛（有未读时红点带数量，超过 9 显示 9+，点开就地弹出通知面板）与收起按钮；下面是新会话、搜索（⌘K / Ctrl+K，搜会话、Agent、页面与设置），有会话在等你确认时出现「待确认 N」；「团队」是 Agent、连接与能力、资产库、评估；「应用」是固定的应用（多于 5 个时其余收进「更多」）；「最近」只列自己的真实会话（调试、评估、应用发起的不列）。底部依次是「设置」（工作空间设置）、工作空间菜单（只管切换与新建工作空间）、个人菜单（账号设置、语言、退出）——同一个功能只有一个入口。

### Agent

- 建、改、删；指令（系统提示词）、模型、推理档位、温度、输出长度、最大轮数、运行时限；开场问题（空会话里点了填进输入框）；提示词模板。
- 能力：绑定技能、工具、MCP 服务、系统集成、子 Agent；记忆；沙箱工具；允许创建技能。
- **草稿 / 已发布**：新建是草稿，只有能编辑它的人能开会话调试；页头「发布」先做检查、列出缺项，再确认；已发布后在 ⋯ 菜单「改回草稿」，确认框写清影响。「保存」只保存内容，不改状态。成员只能用已发布的 Agent。
- 版本历史与回滚；多人同时编辑时提示别处的修改。
- Solo 模式：Agent 独立跑完整个任务，工具调用不等人确认（每次都记审计），委派的子 Agent 同样生效；最大轮数可到 200、运行时限可到 2 小时。
- 内置助手：应用构建助手、集成构建助手（不进「绑定到 Agent」和子 Agent 勾选，不当首页默认）。

### 会话与确认

- 流式回答；运行中插话、排队、取消排队；停止；中断后「继续」。
- 会话树：重新生成、编辑重发、切换分支、条目标签；子 Agent 的步骤挂在委派步骤下，刷新后仍在。
- 输入框：提示语写明用法（「@ 引用资产，/ 使用技能或模板」）；底栏从左到右是「+」菜单（上传附件、引用资产、使用技能、插入模板）、当前 Agent（首页可切换）、推理深度（模型支持推理时出现，只对这一条消息生效）、确认方式（逐次确认 / 沙箱内自动 / 全自动 Solo，作用于这个会话，只有能编辑这个 Agent 的人能改）、发送。运行中输入框上方是运行状态条（「N 个步骤运行中 · N 个失败 · N 项待确认」，点了跳过去）。
- `/` 使用技能或模板：列出这个 Agent 的模板、已绑定的技能（含按开关提供的内置技能）、你看得到但没绑定的其他技能——后者标「本次临时使用」，只对这一条消息生效、不改 Agent 配置，发送时按你的权限校验，记进运行事件与操作审计。`@` 与 `/` 是同一个选择列表（拼音、假名、打分一致；↑↓ 选、Enter / Tab 用、Esc 关），选中的技能、资产、附件都显示成输入框上方同样的标签；`/` 最多一个、`@` 可以多个，两者与附件可以同用。选带参数的模板时弹出参数表单（名字、说明、必填在 Agent 编辑页「提示词模板」里按 `$1`、`$2` 写），也照样可以手打 `/名字 参数`。
- 附件：选好、粘贴或拖入就上传（缩略图、进度、失败重试，传完才能发送），单个 20 MB、一次最多 8 个；文本类小文件直接交给模型，开了沙箱工具的 Agent 在沙箱里处理其余文件；支持图片的模型连接直接看图。粘贴带截图的文字（Excel、Word、飞书、网页）时粘文字，只有文件时才当附件。
- @ 引用资产：在输入框里输入 `@`（或「+」菜单里的「引用资产」）搜索、按类型筛选、进目录浏览，选页面、文件、消息或目录，被引用的内容就成为这次会话的上下文——页面转成 Markdown、文本文件与消息原文直接写进消息（单项 32K 字，超出可续读），图片发给支持图片的模型，其他二进制按需放进沙箱，目录给清单。只列、只读你能查看的资产；发送时按发送人权限校验。引用记进「本会话引用」（页头 @ 按钮，可打开、可移除），之后的轮次和委派的子 Agent 用 `read_reference` / `search_references` 在这个范围里读取与搜索，每次按当前运行用户的权限复查。引用的内容会写进会话，能看到会话的人也能看到。
- 工具步骤先给一句人话摘要，原始参数与返回折叠在「查看原始数据」里；工具失败在会话里醒目标出。
- **确认**：需要确认的工具调用显示确认卡，先写这次要做什么，再给参数；可以带理由拒绝、可以加入免确认名单。默认等 30 分钟，不算进运行时限；离开页面时浏览器标签显示待确认数，等了 1 分钟没人处理给发起人发通知。沙箱里的命令与文件读写默认免确认（Agent 可以改成也要确认）。
- 重命名、归档、回收站、JSON 导出；运行追踪（会话菜单「查看运行追踪」）；token 计数与费用。
- 会话有类型（会话 / 调试 / 评估 / 应用发起 / 外部系统），建会话时记下，改名不影响。侧边栏「最近」与 ⌘K 默认只列真实会话；评估会话从评估页进入。
- 全部会话页服务端分页（滚到底自动加载、「已显示 n / 共 m 项」），可按类型、进行中 / 已归档、Agent 筛选，按名称与最后一次提问搜索；⌘K 每类有「查看全部」，带着搜索词跳到对应列表。
- 长会话首屏只取最近一段（100 轮或 200 条消息），往上滚再加载更早的，滚动位置不跳。

### 连接与能力

「连接与能力」有五个页签，绑定到 Agent 后生效：

- **工具**：内置工具（计算器、当前时间、示例指标）与 HTTP API 工具（JSON Schema 参数、Bearer 认证、调用前确认）。
- **MCP**：远程 Streamable HTTP / SSE；无认证、Bearer 或 OAuth 2.1；测试连接、发现工具、选择允许的工具。
- **技能**：上传 `SKILL.md` 或 ZIP（见第 4 节）；开了「允许创建技能」的 Agent 能在会话里写好技能并保存。内置技能用本地化的名字与说明。
- **记忆**：工作空间记忆与 Agent 记忆；Agent 记忆按人隔离，只读写运行者自己的；Agent 可以写入、更新、停用。
- **系统集成**：把外部系统的 HTTP API 接进来——地址、认证方式（API Key、Bearer、Basic、OAuth 2.0）和一组动作（读 / 写）。可以让集成构建助手读文档帮你起草，也可以自己填。凭据由工作空间共用一份，或每人连接自己的账号；OAuth 有分步设置向导，非所有者可以「通知所有者」完成设置。「试调用」验证动作；**草稿 / 已发布**同 Agent，发布前检查凭据与动作。已发布的集成绑定到 Agent 后，每个动作是一个工具（写操作默认要确认，用运行者自己的凭据）；应用用 `kumi.integrations.call` 调用。会话里需要连接时出现「需要连接」卡片。

模型连接、工具、MCP 只有所有者能改；系统集成编辑者以上可以建和改，工作空间凭据只有所有者能填。细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)「系统集成」。

### 沙箱与执行服务

- 开了「沙箱工具」的 Agent 获得执行命令、读、写、编辑文件四个工具，在隔离沙箱里执行；在 `/home/user/projects/` 写代码、装依赖、跑测试；用 `save_asset` 把项目、pdf / docx / xlsx / 图片、HTML 页面存进资产库；`preview_app` 在会话右侧预览跑起来的 Web 项目。
- 沙箱按需打开：发送不等沙箱，第一次用到时才等它就绪。
- 执行服务三种来源：平台托管（服务端配了就默认用它）、E2B（填自己的 API Key）、自建执行服务。见 [docs/SANDBOX.md](docs/SANDBOX.md)。

### 资产库

- 团队的产出都在这里：目录（可嵌套）、页面、文件、应用、存下来的消息、应用数据表、会话，以及 Agent、技能等配置。
- 按目录授权：可见性（私有 / 可查看 / 可编辑）加按人授权（查看 / 编辑 / 管理），目录上的授权对其中所有内容生效。列表有「分享」列与「我的权限」，默认不列会话。
- 分享对话框按类型换词；工作空间链接与公开链接（只用于页面、文件、消息，需所有者在「设置 → 分享」开启）。
- 转移所有权；回收站（30 天后彻底删除）；按版本回看与下载。
- 预览：HTML 页面、PDF、图片、文本 / 代码，项目 zip 列出文件清单并可「运行预览」；把 HTML 页面或项目包「发布为应用」。

### 评估

- 在服务里用 deepeval 评判，评判模型是工作空间里的一个模型连接（所有者设默认）。
- 指标：回答相关性、任务完成度、正确性、忠实度、幻觉、工具调用正确性，以及自定义评判标准。
- 三种方式：挑运行记录评估；建评估集（用例可以从运行记录或低分结果加入）跑回归，与上一次和加入时的基线逐项对比；自动评估（按比例抽样已完成的运行）。
- 概览与每个 Agent 的质量页（通过率、各指标、趋势、低分记录）；结果可以存成报告。
- 权限：看得到 Agent 才能看它的评估；发起评估要编辑者以上；对 Agent 有管理权限的人能评估它的全部运行，看不到的会话只显示分数。
- 接口接受 API Key，可以接进 CI。见 [docs/API.md](docs/API.md)「评估」。

### 应用

- 应用构建助手按描述、团队模板或已有应用做出应用，发布到 Cloudflare Workers for Platforms（平台配置）；应用的显示名与访问地址分开，地址可以改。
- 应用通过 SDK 里的 `kumi` 对象调用 Kumi 的能力：当前用户、应用数据、资产、和绑定的 Agent 对话、调用系统集成；每个能力要用户授权。
- 应用可以带给 Agent 用的工具；分享给工作空间、安装前预览、固定到侧边栏；应用打不开时显示 Kumi 自己的状态页。
- 应用商店：平台管理员在「设置 → 平台管理 → 商店管理」上架、更新、下架。
- 见 [docs/APPS.md](docs/APPS.md)。

### 工作空间与成员

- 四种角色：**所有者**（管理连接、成员、API Key、审计和设置）、**编辑者**（建和改 Agent、技能、记忆、系统集成、评估）、**成员**（使用已发布的 Agent 与应用，不能改配置）、**查看者**（只能查看；首页是「共享给我的」）。
- 一次性邀请链接（7 天有效，可重新生成）；所有者在成员页改角色、转让所有者身份；移出成员时交接资产（会话归档、不转给接收人）。
- 站内通知：分享给你、转给你、交接给你、角色变了、有操作在等你确认。入口是侧边栏标题栏（收起的图标栏、窄屏顶部栏同样）的铃铛，没有单独的通知页。
- 界面语言（中文 / English / 日本語）存在账号上；示例内容按看的人的语言显示。

### 设置

「设置」按角色显示：模型连接、成员、API Key、执行服务、应用发布、分享、操作审计（可筛选、导出 CSV）、数据与存储。成员与查看者只看到模型连接和数据与存储；平台管理员另有「平台管理」分区。账号设置（显示名、密码、用户 ID）在左下角个人菜单里。

### 搜索与选择

Agent、成员、目录等可能很多的单选都是带搜索的下拉（分组、键盘、限高滚动），多选是带搜索的勾选列表；搜索支持名称的拼音全拼与首字母、平假名片假名互通。首页 Agent 选择器分「最近用过 / 团队常用 / 全部 / 内置助手 / 我的草稿」（⌘J 打开）；Agent 列表可按「我的 / 共享给我 / 已发布 / 草稿」筛选、按更新时间 / 名称 / 最近使用排序；资产库可按更新时间 / 名称 / 大小排序。规范见 [docs/ui-lists.md](docs/ui-lists.md)。

### 外部调用

API Key（只有所有者能建；明文只显示一次；可限定 Agent、角色、有效期，默认 90 天；每分钟 60 次；可吊销）；一步式发起运行、SSE 流式返回、请求幂等。见第 5.1 节。

### 多实例与运维

审批、插话、停止可从任一实例发出；会话正文可存数据库（`SESSION_STORE=db`）；滚动发布零停机；健康检查、Prometheus 指标、JSON 日志与密钥脱敏。见 [docs/DEPLOY.md](docs/DEPLOY.md)。

## 4. 使用标准 Agent Skills

单文件可以直接上传 `SKILL.md`。包含参考资料或脚本时，上传 ZIP，内容示例：

```text
campaign-analysis/
  SKILL.md
  references/metrics.md
  assets/report-template.md
  scripts/analyze.py
```

`SKILL.md` 示例：

```markdown
---
name: campaign-analysis
description: 分析营销活动表现，核对指标口径并给出可验证的优化建议。
metadata:
  version: "1.0.0"
---

先确认活动目标、时间范围、归因窗口和转化定义。
按需读取 references/metrics.md 中的指标口径。
通过已授权工具读取真实数据；没有数据时说明缺口。
分别列出事实、假设、建议，以及下一步验证方法。
```

ZIP 根目录名需与 `name` 一致。每包只包含一个 `SKILL.md`；上限为压缩文件 4 MB、解压总计 8 MB、80 个文件、每个文件 1 MB；`SKILL.md` 最大 120 KB。

上传后，在 Agent 编辑页的「能力」里勾选并保存。模型先拿到技能名称和描述，匹配任务后通过 `load_skill` 加载正文，通过 `read_skill_file` 读取引用文件。`allowed-tools`、`compatibility` 等元数据会保留；**技能文本不能自行授予工具权限**。

带脚本的技能需要执行服务（见上文「沙箱与执行服务」）：Agent 获得 `run_skill_script` 工具，每次执行需确认。开了沙箱工具的 Agent，绑定的技能会同步进沙箱，模型可以直接读。项目**不在宿主机上执行上传文件里的命令**；仓库附带的 `sandbox/local-executor` 是无隔离的本机开发实现，只用于调试。

同名技能需先从 Agent 解除绑定并删除，再上传替换版本；Agent 在会话里创建的同名技能可以覆盖更新并留版本。

## 5. 连接业务 API 与 MCP

接业务系统优先用**系统集成**：一份定义可以被多个 Agent 和应用共用，支持 OAuth 2.0 与每人各自的凭据，有试调用与草稿 / 已发布。OAuth 回调地址是 `KUMI_PUBLIC_URL`（没配时按访问地址）加 `/api/integrations/oauth/callback`，在集成的设置向导里能看到并复制。

HTTP 工具适合简单的单个接口：支持 GET、POST、PUT、PATCH、DELETE，GET 把参数放进查询字符串，其余方法发 JSON；参数必须是根类型为 `object` 的 JSON Schema；凭据填在独立的 Bearer Token 字段，额外请求头只用于非敏感字段。HTTP 工具携带 `X-Idempotency-Key`；是否真正去重取决于你的接口。

MCP 支持远程 HTTP / SSE 服务：保存连接、测试并发现工具，选择允许的工具，再绑定到 Agent。OAuth 2.1 支持动态客户端注册与 PKCE，回调地址是 `/api/mcp/oauth/callback`。未实现 stdio 进程启动与 resources / prompts；stdio MCP 需要你提供 HTTP 桥接。

外部写入建议保留「调用前确认」：会话会显示要做什么和参数，确认后才执行。

## 5.1 从外部系统调用 Agent

在「设置 → API Key」创建 Key，明文只在创建时显示一次，库中只存哈希。Key 可以限定只能访问指定 Agent、选角色（编辑者 / 成员 / 查看者），设有效期（默认 90 天，可选长期有效），随时吊销。

```bash
# 发起一次运行，直接以 SSE 流式返回全过程
curl -N -X POST "http://127.0.0.1:3008/api/agents/<agentId>/runs?stream=1" \
  -H "Authorization: Bearer kumi_xxx" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: your-unique-key" \
  -d '{"input":"帮我分析这周的投放数据"}'
```

去掉 `?stream=1` 则立即返回 `{runId, sessionId}`，之后用 `GET /api/runs/<runId>/events` 订阅，断线可用 `Last-Event-ID` 或 `?after=` 续传。带上 `Idempotency-Key` 时，同一个 key 返回同一个 runId 而不是重复发起。需要确认的运行会停在 `awaiting_approval`：要么在 Agent 编辑页的「审批」里把工具加入免确认名单，要么由你的系统调确认接口。完整接口见 [docs/API.md](docs/API.md)。

## 6. 配置

复制 `.env.example` 为 `.env` 修改，改完重启。常用项：

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3008` | 监听地址；生产（`NODE_ENV=production`）默认 `0.0.0.0` |
| `DATA_DIR` | `./data` | 数据目录（见第 7 节） |
| `DATABASE_URL` | 不设（sqlite） | `postgres://…` 或 `mysql://…` |
| `ALLOW_SIGNUP` | `false` | 是否开放注册；默认只能通过邀请加入 |
| `ALLOW_PRIVATE_INTEGRATIONS` / `PRIVATE_INTEGRATION_HOSTS` | `false` / — | 允许访问内网的确切主机（本地模型、本地 MCP、本地执行服务、内网系统集成） |
| `KUMI_PUBLIC_URL` | — | Kumi 的公网地址：OAuth 回调、邀请链接、应用工具回调都用它；生产必填 |
| `KUMI_PUBLIC_TUNNEL` | — | 本地开发设 `cloudflared`，没配 `KUMI_PUBLIC_URL` 时自动开临时隧道 |
| `CF_SANDBOX_URL` / `CF_SANDBOX_TOKEN` | — | 平台托管的执行环境；配了以后工作空间默认用它 |
| `CF_ACCOUNT_ID` / `CF_API_TOKEN` / `CF_PUBLISH_*` / `CF_DISPATCH_SECRET` | — | 应用发布，见 [docs/APPS.md](docs/APPS.md) |
| `PLATFORM_ADMIN_USER_IDS` | — | 平台管理员的用户 ID（「个人菜单 → 账号设置」里能看到） |
| `KUMI_MAIL_PROVIDER` | `none` | 邀请邮件。默认不发信，邀请时给出链接由所有者转发；`ses` 目前是占位，读配置但不真正发出 |

默认只允许连接公网服务。连本地模型或本地 MCP 时：

```dotenv
ALLOW_PRIVATE_INTEGRATIONS=true
PRIVATE_INTEGRATION_HOSTS=localhost,127.0.0.1
```

只能写确切主机名，不支持通配符。模型连接要求非空 API Key；本地服务不验证时填它允许的占位值。环境变量全集（多实例、超时、容量、评估、调优项）见 [docs/DEPLOY.md](docs/DEPLOY.md) 第 3 节。

## 7. 数据、账号与备份

运行数据在 `DATA_DIR`（默认 `data/`）：

- `kumi.sqlite` 及其 WAL 文件：默认数据库（配了 `DATABASE_URL` 后表数据改存 PostgreSQL / MySQL）。
- `.encryption-key`：主密钥，用 AES-256-GCM 加密模型连接、工具、MCP、系统集成、执行服务的密钥；设了 `KUMI_ENCRYPTION_KEY` 时用环境变量。
- `sessions/`：会话正文（`.jsonl`；`SESSION_STORE=db` 时新会话存数据库）。
- `skills/`：技能包文件。`artifacts/`：文件资产正文。`uploads/`：会话附件。

不论用哪种数据库，`DATA_DIR` 都要放在持久存储上，备份要同时覆盖数据库与整个 `DATA_DIR`（含主密钥），详见 [docs/DATABASE.md](docs/DATABASE.md)。**主密钥丢失后，已保存的密钥无法解密。** 启动时自动执行数据库迁移；sqlite 下有待执行的迁移时先做一份完整备份。

本地使用保持 `HOST=127.0.0.1`。同一个数据目录只运行一个服务实例；服务异常退出后出现陈旧锁提示时，确认没有实例在用这个目录，再删除其中的 `.server-lock`。服务重启会把未完成的运行标为中断，不会自动重放外部动作。

## 8. 验证与开发

```bash
npm test            # sqlite 全量测试
npm run test:pg     # PostgreSQL（见 docs/DATABASE.md）
npm run test:mysql  # MySQL
npm run check       # 类型检查
npm run build
npm run smoke
```

真实协议适配用本地 HTTP 测试服务验证，不使用用户的模型密钥，也不向实际业务平台发请求。`npm run walkthrough` 等走查脚本用浏览器把界面走一遍，启动的服务不读 `.env`（`KUMI_SKIP_DOTENV=1`）。

主要代码：

| 路径 | 职责 |
| --- | --- |
| `src/` | React + TypeScript 界面 |
| `shared/` | 前后端共用的类型、规则与三语文案（`shared/i18n/`） |
| `server/api.ts` | API 路由与权限检查 |
| `server/store.ts` | 数据模型、租户查询、角色判定、加密 |
| `server/engine/` | 运行（Pi Core harness 接线、工具、确认、沙箱、会话、应用） |
| `server/assets/` | 资产库：权限、目录、分享、链接、通知、所有权 |
| `server/integrations/` | 系统集成：定义校验、凭据、OAuth、调用引擎、发布检查、构建助手 |
| `server/evals/` | 评估：指标、deepeval 评判、运行记录、队列、报告 |
| `server/db/` | TypeORM 数据源、实体、迁移 |
| `sandbox/` | 执行服务实现（Cloudflare 桥接、E2B、本机开发）与应用分发 Worker |
| `tests/` | 测试 |
| `docs/` | 架构、API、部署、数据库、执行服务、应用 |

界面文案的写法见 [docs/copy-style.md](docs/copy-style.md)；对话框结构、按钮位置（主要操作右下、辅助操作左下、分块表单的按钮在块末尾右对齐）、按钮状态与动效时长见 [docs/ui-patterns.md](docs/ui-patterns.md)。

## 9. 用于正式多租户 SaaS 时

Pi Core 负责模型与工具循环；Kumi 补上了工作空间、身份、角色、持久化、运行管理、资产治理、系统集成与评估。

已经具备的：四种角色与资产级授权、API Key 与作用域、请求幂等、按 Key 限流、操作审计与导出、资源版本与回滚、工具执行幂等账本、提示词缓存与重试、上下文摘要压缩、多实例与滚动发布、Agent 评估与回归。

多实例要同时满足：`DATABASE_URL` 指向 PostgreSQL / MySQL、`SESSION_STORE=db`、每个实例设稳定的 `INSTANCE_ID` 并共享 `DATA_DIR` 卷（见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)「多实例部署」）。内置模型列表只列只需 API Key 的服务商；其他请用手填的 OpenAI / Anthropic 协议连接。

上线前待办见 [docs/LAUNCH-CHECKLIST.md](docs/LAUNCH-CHECKLIST.md)（执行服务切换、发信、品牌、应用重新发布）。正式 SaaS 仍需要按业务补齐：SSO / 租户身份映射、密钥托管、每租户 token 配额与熔断（并发上限与限流目前按实例计）、审计保留策略、数据保留策略、真实发信。工作空间是应用层隔离，不是进程或容器隔离。记忆用文本和关键词检索，没有向量库。⌘K 只搜名称与标题，跨会话的全文搜索尚未接入。

## 10. 版本与参考

Pi Agent Core 与 Pi AI 固定为 `0.85.1`，评估用的 deepeval 固定为 `0.9.21`，依赖由锁文件固定。升级 SDK 前请运行协议和工具回归测试。

搜索的拼音匹配用 `pinyin-pro`（MIT，固定 `3.29.4`）：只在第一次输入英文字母时按需加载，打成单独的分包，不进首屏。匹配规则见 [docs/API.md](docs/API.md)「搜索与匹配」，列表与选择器的规范见 [docs/ui-lists.md](docs/ui-lists.md)。

- [Pi SDK 文档](https://pi.dev/docs/latest/sdk)
- [Pi 官方仓库](https://github.com/earendil-works/pi)
- [Agent Skills 规范](https://agentskills.io/specification)
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)

第三方组件的许可证见 `THIRD_PARTY_NOTICES.txt` 和安装后的各依赖目录。
