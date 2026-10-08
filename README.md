# Kumi · 组建你的 Agent 团队

Kumi 取自中日文的「组 / 組」：组建团队。这是一个多工作空间的 Agent 平台，基于 **Pi Core Agent SDK** 构建。包含中文管理界面、Node.js API 服务和持久层（默认本地 SQLite 数据库，通过 `DATABASE_URL` 可切换到 PostgreSQL 或 MySQL，见 [docs/DATABASE.md](docs/DATABASE.md)）。适合用来验证 Martech Agent 产品，以及继续开发自己的多租户系统。

## 1. 本地启动

需要 **Node.js 22.19 或更高版本**（推荐 Node.js 24）。首次安装依赖需要联网；不需要部署平台、云数据库或 Docker。

**生产部署**（多实例、滚动发布零停机、Docker 镜像、Kubernetes 示例、环境变量与运维手册）见 [docs/DEPLOY.md](docs/DEPLOY.md)。

解压后，在 `kumi` 文件夹中打开终端：

```bash
npx --yes pnpm@11.25.0 install --frozen-lockfile
npm start
```

打开 **http://127.0.0.1:3008**。第一次访问时创建自己的初始账户，密码至少 10 个字符。项目没有预设账户或 API Key。

压缩包包含已经构建好的 `dist/`。如需修改代码，使用：

```bash
npm run dev
```

前端修改会热更新；修改 `server/` 后需要停止并重新运行。修改完成后执行 `npm run build`，再用 `npm start` 运行构建版本。按 `Ctrl+C` 停止。

也可以运行 `npm run setup` 安装依赖。请保留 `pnpm-lock.yaml` 与 `pnpm-workspace.yaml`，以使用锁定版本及依赖安装策略。

## 2. 第一次使用

1. 创建初始账户，进入自动生成的 Martech 工作空间。
2. 打开默认的「营销分析助手」，点击「运行」，发送一条消息。
3. 默认 Agent 使用**明确标注的演示模式**：实际经过 Pi Core 的多轮执行和工具调用，但模型回复及营销指标是固定示例，不调用大模型、不消耗模型额度。
4. 在「模型与设置」添加自己的模型连接，填写 API URL、模型 ID 和 API Key，保存后测试连接。
5. 编辑 Agent，把模型连接切换为新配置，保存后新建会话，即可使用真实模型。

真实模式支持 OpenAI Chat Completions 兼容协议、Anthropic Messages 协议和 OpenRouter。走的是 pi-ai 的 `streamSimple`，所以「推理档位」这一个 Agent 设置在两类后端上都能生效，由 SDK 映射成各家的具体参数。网关需同时支持流式输出和工具调用。模型 ID 请填写你的账户实际可用的 ID。OpenAI 使用 `https://api.openai.com/v1`；Anthropic 使用 `https://api.anthropic.com`；OpenRouter 使用 `https://openrouter.ai/api/v1`。选择 OpenRouter 协议时，模型 ID 输入框会加载 OpenRouter 的模型目录供选择，选中后自动带出上下文窗口；目录只是候选项，仍可直接输入任意模型 ID。尚未实现 Responses 专属模型或 OAuth 登录。

## 3. 已实现的功能

| 模块         | 功能                                                                                                                                                              |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent 构建   | 创建、编辑、删除；系统提示词；模型；Skill、工具、MCP、子 Agent 绑定；提示词模板；温度、输出长度、最大轮数、超时                                                   |
| Agent Skills | 上传单个 `.md` 或 ZIP；校验 YAML 元数据；保留目录和资源；查看、下载、删除；按需加载                                                                               |
| 工具集成     | 内置计算器、当前时间、明确标注的示例指标；配置 HTTP API 和 JSON Schema；Bearer 认证；调用确认                                                                     |
| MCP          | Streamable HTTP / SSE；Bearer 或 OAuth 2.1 授权；连接测试；工具发现；工具白名单；实际工具调用                                                                     |
| 外部调用     | API Key（哈希存储、Agent 作用域、限流、吊销）；一步式发起运行；SSE 流式返回；请求幂等                                                                             |
| 记忆         | 工作空间记忆、Agent 专属记忆；手动管理；关键词检索；Agent 可写入、更新与停用（同名自动合并）                                                                      |
| 会话         | 创建、继续、重命名、归档、删除、JSON 导出；消息持久化；运行状态恢复查看；会话树：重新生成、编辑重发、切换分支、条目标签；子 Agent 步骤刷新后仍可见             |
| 运行         | Pi Core AgentHarness（会话级实例复用）；流式响应；运行中插话、排队、下一轮再问与取消排队；工具结果；人工确认（可带理由、可设免审批白名单、单独超时）；子 Agent 委派（同一会话的 lane）；显式调用技能与提示词模板（`/名字 参数`）；图片输入（粘贴 / 选择，随消息发给支持图片的模型）；停止；超时；轮数上限；token 计数与按目录价格累计的费用；运行追踪（telemetry span 落库，会话菜单可查看） |
| 文件附件     | 消息可带任意文件（pdf / Office / 表格 / 代码 / 压缩包 / 图片，单个 20 MB、最多 8 个）；文本类内容直接交给模型，开了沙箱工具的 Agent 在 `/home/user/uploads/` 里用 bash / python 处理其余文件；不支持图片的模型连接上图片按普通文件处理；附件可在会话里下载 |
| 会话里 @ 引用资产 | 在输入框里输入 `@`（或点「引用资产」）搜索、按类型筛选、进目录浏览，选页面、文件、消息或目录，被引用的内容就成为这次会话的上下文：页面转成 Markdown、文本文件与消息原文直接写进消息（单项 32K 字，超出写明可续读），图片发给支持图片的模型，其他二进制按需放进沙箱，目录给清单。只列、只读你能查看的资产；发送时按发送人权限校验。引用记进「本会话引用」（页头 @ 按钮，可打开、可移除），之后的轮次和委派的子 Agent 都能用 `read_reference` / `search_references` 在这个范围里读取与搜索，每次按当前运行用户的权限复查。引用的内容会写进会话，能看到会话的人也能看到 |
| Solo 模式    | Agent 独立跑完整个任务：工具调用不等人确认（每次都记审计，`decidedBy=solo`），委派的子 Agent 同样生效；系统提示词要求不中途提问、自行假设、做完汇报；上次中断、结果未知的调用不会被自动重复执行；最大轮数可到 200、运行时限可到 2 小时 |
| 自建技能     | Agent 开启「允许创建技能」后带上内置的 `skill-creator` 技能：按规范写好技能包（说明 + 脚本 + 参考资料，可在沙箱里先跑通），经 `create_skill`（需确认）保存到工作空间、绑定给自己并当场生效；同名技能可覆盖更新并留版本 |
| 沙箱编码与产出 | 开了沙箱工具的 Agent 在 `/home/user/projects/` 里写代码、装依赖、跑测试（单条命令默认可跑 10 分钟）；用 `save_asset` 把项目目录（自动打成 zip，跳过 node_modules / .git / 缓存）、pdf / docx / xlsx / 图片 / csv、.html 页面保存进资产库 |
| Cloudflare   | 执行服务可选 Cloudflare：部署仓库附带的桥接 Worker（Sandbox SDK 1.x + Containers）后，沙箱工具、技能脚本、附件、项目预览都跑在你自己的 Cloudflare 账号里 |
| 应用发布     | 配置 Cloudflare Workers for Platforms 后，Agent 用 `publish_app`（需确认）把构建好的站点发布到你的 dispatch namespace，资产库里的 HTML 页面与项目包也能一键「发布为应用」；已发布应用在资产库里内嵌预览、复制嵌入代码直接贴进你的产品、可下线 / 重新发布。一键准备脚本 `scripts/cloudflare-publish-setup.mjs` |
| 项目预览     | Web 项目在 E2B 沙箱里真正跑起来预览：会话里 Agent 起好服务后调用 `preview_app`，右侧分栏内嵌可交互的预览；资产库里的项目 zip 可「运行预览」（有 index.html 起静态服务，有 package.json 先 npm install 再 build / start），约 30 分钟没人看自动关闭；也可新窗口打开 |
| 资产库       | HTML 页面可预览、看源码；文件资产按类型预览——PDF、图片、文本 / 代码直接看，项目 zip 列出文件清单，其他文件下载；所有资产可下载、按版本回看（文件资产的历史版本也能下载） |
| 沙箱工具     | Agent 可开启 pi-agent-core 内置 `bash / read / write / edit`，全部在工作空间配置的执行服务沙箱里执行；技能包同步进沙箱供模型直接读取；`bash / write / edit` 需确认 |
| 多实例       | 审批决策、插话、停止、取消排队可从任一实例发出并生效；会话正文可存数据库（`SESSION_STORE=db`，通过 pi-agent-core 的 Storage 一致性套件）；运行按 `instanceId` 与心跳归属，启动收尾不误伤别的实例 |
| 上下文管理   | 用 Pi Core 的 token 估算判断阈值；超限时把早前对话压成滚动摘要保留在系统提示词，而不是直接丢弃                                                                    |
| 模型能力     | 可从 pi-ai 内置目录（40 个 provider）选模型，contextWindow / 价格自动带出，也可手填 OpenAI / Anthropic 协议连接；提示词缓存（短期/长期）；失败重试；统一推理档位（off→max）；模型能力声明（推理、图片） |
| 工作空间     | 登录后创建与切换；所有者、编辑者、查看者；服务端成员校验；资源和文件按工作空间隔离                                                                                |
| 本地持久化   | 默认 SQLite，可通过 `DATABASE_URL` 切换 PostgreSQL / MySQL；Skill 文件；模型与连接密钥加密；运行事件和工具操作记录；资源版本历史与回滚；操作审计                    |

「就绪 / 草稿」是 Agent 的管理标签；草稿也可以试运行。模型 token 计数来自上游 usage；费用按连接的每百万 token 单价（内置目录连接自动带出目录价格）由 pi-ai 逐次计算并累计到每次运行。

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

上传后，在 Agent 的 Skills 页签中勾选并保存。模型首先获得技能名称和描述，匹配任务后通过 `load_skill` 加载正文，通过 `read_skill_file` 读取引用文件。二进制资产可保存和下载，目前不会作为图片或多模态输入送入模型。

`allowed-tools`、`compatibility` 等元数据会保留；**技能文本不能自行授予工具权限**。依赖特定 IDE、宿主机路径、联网命令或特定工具名称的 Skill 需要适配本项目的运行环境。

脚本在沙箱里执行：在「模型与设置 → 执行服务（沙箱）」选 **E2B（内置）** 填一把 E2B API Key 即可（推荐），或选「自建执行服务」填自己部署的服务地址与 Token；之后 Agent 获得 `run_skill_script` 工具，每次执行均需确认。项目**不直接执行上传文件中的宿主机 shell 命令**，也不附带 Docker 执行服务；协议与两种模式见 [docs/SANDBOX.md](docs/SANDBOX.md)。不需要脚本的 Skills 无需配置此项。

配置了执行服务（任一模式）后，还可以在 Agent 编辑器的「记忆与资产」里打开**沙箱工具**：Agent 获得 pi-agent-core 内置的 `bash` / `read` / `write` / `edit` 四个工具，全部在执行服务提供的沙箱里执行（`bash`、`write`、`edit` 每次需确认，`read` 免审批）；绑定的 Skills 会同步进沙箱，模型可以用 `read` 直接读技能文件。仓库附带的 `sandbox/local-executor` 是无隔离的本机开发实现，只用于调试；生产请用 `sandbox/e2b-executor` 或自建实现。

同名技能需先从 Agent 解除绑定并删除，再上传替换版本。当前版本记录元数据与内容摘要，未实现多版本并存和自动升级。

## 5. 连接业务 API 与 MCP

HTTP 工具支持 GET、POST、PUT、PATCH、DELETE：GET 将模型生成的参数放入查询字符串，其余方法发送 JSON。工具参数必须使用根类型为 `object` 的 JSON Schema。凭证填写在独立 Bearer Token 字段中；额外请求头仅用于非敏感字段。需要其他鉴权方式、参数重组、OAuth 刷新或签名的业务服务，可以通过自己的 API 适配层或 MCP 服务接入。

外部写入建议保留默认的「调用前确认」。会话会显示实际工具名称和参数；确认后才执行。HTTP 工具携带 `X-Idempotency-Key`；是否真正去重取决于你的业务接口是否实现该约定。

MCP 支持远程 HTTP / SSE 工具服务。先保存连接、测试并发现工具，再选择允许使用的工具，最后绑定到 Agent。

认证方式有三种：无认证、Bearer Token、OAuth 2.1。选择 OAuth 后保存连接，在列表里点「授权」会打开授权服务器页面，完成后凭证加密落库并由 SDK 自动续期；支持动态客户端注册与 PKCE。授权回调地址是 `/api/mcp/oauth/callback`，`state` 绑定工作空间与连接且 10 分钟过期。

未实现 stdio 进程启动与 resources/prompts 功能；stdio MCP 需要你提供 HTTP 桥接。

## 5.1 从外部系统调用 Agent

在「模型与设置」创建 API Key，明文只在创建时显示一次，库中只存哈希。Key 可以限定为只能访问指定 Agent，也可以设置有效期（默认 90 天，可选长期有效），随时吊销。

```bash
# 发起一次运行，直接以 SSE 流式返回全过程
curl -N -X POST "http://127.0.0.1:3008/api/agents/<agentId>/runs?stream=1" \
  -H "Authorization: Bearer kumi_xxx" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: your-unique-key" \
  -d '{"input":"帮我分析这周的投放数据"}'
```

去掉 `?stream=1` 则立即返回 `{runId, sessionId}`，之后用 `GET /api/runs/<runId>/events` 订阅，断线可用 `Last-Event-ID` 或 `?after=` 续传。带上 `Idempotency-Key` 时，同一个 key 会返回同一个 runId 而不是重复发起。

Bearer 请求不做 Origin 校验（CSRF 只对浏览器 Cookie 有意义），但每个 Key 每分钟限 60 次请求。需要工具审批的运行会停在 `awaiting_approval`：要么在 Agent 的「审批」页把该工具加入免审批白名单，要么由你的系统调用审批接口决策。

## 6. 连接本地模型或本地 MCP

默认只允许连接公网服务。复制 `.env.example` 为 `.env`，显式允许本地主机，例如：

```dotenv
HOST=127.0.0.1
PORT=3008
DATA_DIR=./data
ALLOW_PRIVATE_INTEGRATIONS=true
PRIVATE_INTEGRATION_HOSTS=localhost,127.0.0.1
```

修改 `.env` 后重启应用。需要访问内网服务时，把确切主机名加入白名单，不支持通配符。可使用提供 OpenAI 兼容接口且支持工具调用的本地模型服务。当前模型连接要求非空 API Key；若本地服务不验证认证，可填写它允许的占位值。

## 7. 数据、账号与备份

运行数据保存在 `data/`（可通过 `DATA_DIR` 修改）：

- `kumi.sqlite` 及其 WAL 文件：账户、工作空间、Agent、会话元数据、记忆、运行与操作记录（默认持久层；配置 `DATABASE_URL` 后这些表数据改存 PostgreSQL 或 MySQL，本机不再生成 `kumi.sqlite`，配置说明见 [docs/DATABASE.md](docs/DATABASE.md)）。
- `.encryption-key`：本机生成的主密钥，用于 AES-256-GCM 加密模型和连接凭证（数据库里存的是密文）。
- `sessions/`：按工作空间和会话 ID 保存的会话正文（`.jsonl`）。
- `skills/`：按工作空间和技能 ID 保存的技能包文件。

后三项在任何数据库配置下都存在本机 `DATA_DIR`：即使用了 PostgreSQL / MySQL，`DATA_DIR` 也必须放在持久存储上，备份要同时覆盖数据库与整个 `DATA_DIR`（含主密钥），详见 [docs/DATABASE.md](docs/DATABASE.md) §1。

**先停止服务，再备份整个数据目录，包括主密钥。** 恢复时也恢复整个目录。主密钥丢失后，已保存的 API Key 无法解密。磁盘整体保护仍由你的操作系统负责；消息、提示词、工具输入输出并未全盘加密。启动时会自动执行数据库迁移；sqlite 下如果检测到待执行的迁移，会先用 `VACUUM INTO` 生成一份迁移前的完整备份（`kumi.sqlite.pre-seq.bak`），详见 [docs/DATABASE.md](docs/DATABASE.md)。

默认关闭开放注册。所有者可以在设置中创建或添加成员；已有用户加入工作空间时不会修改其原有密码。所有工作空间成员可读取本空间资源与历史，编辑者可构建和运行 Agent，只有所有者可管理模型凭证、连接和成员。

本地使用保持 `HOST=127.0.0.1`。同一个数据目录只运行一个服务实例。若服务异常退出并出现陈旧锁提示，确认没有任何实例在使用该目录后，再删除其中的 `.server-lock`。服务重启会把未完成运行标为中断，不会自动重放外部动作。

## 8. 验证与开发

```bash
npm test
npm run check
npm run build
npm run smoke
```

集成测试覆盖：登录与权限、跨工作空间访问拒绝、密钥加密、Pi Core 多轮工具执行、会话保存、标准 Skill 包校验、模型协议适配、MCP 发现与调用、工具确认和拒绝、确认期间权限撤销、取消运行、引用文件加载、记忆写入、异常会话修复。

真实协议适配使用本地 HTTP 测试服务验证；没有使用用户模型密钥，也没有向实际广告平台发送请求。Anthropic 适配已通过类型检查和构建，但未连接真实账户验收。构建版本另有首次启动、静态资源、SSE 和服务重启后数据恢复的端到端接口检查。当前环境未完成浏览器逐项点击和视觉验收。

主要代码：

| 路径                | 职责                                           |
| ------------------- | ---------------------------------------------- |
| `src/`              | React + TypeScript 中文管理界面                |
| `server/runtime.ts` | Pi Core 运行、工具映射、确认、记忆、事件持久化 |
| `server/skills.ts`  | Agent Skills 解析、ZIP 校验、文件读写          |
| `server/mcp.ts`     | MCP 官方客户端接入                             |
| `server/api.ts`     | API 路由与权限检查                             |
| `server/store.ts`   | 数据模型、租户查询、加密                       |
| `server/db/`        | TypeORM 数据源、实体、迁移（sqlite/postgres/mysql，见 [docs/DATABASE.md](docs/DATABASE.md)） |
| `server/network.ts` | 外部请求、地址检查、DNS 绑定                   |
| `tests/`            | 集成测试                                       |
| `docs/`             | 架构、API 与脚本执行服务约定                   |

## 9. 用于正式多租户 SaaS 时

Pi Core 负责模型与工具循环；本项目补上了工作空间、身份、持久化和运行管理。它是可运行的本地产品基础，并非已经完成生产隔离认证的平台。

已经具备的：API Key 与作用域、请求幂等、按 Key 限流、操作审计、资源版本与回滚、工具执行幂等账本、提示词缓存与重试、上下文摘要压缩、运行中插话。

多实例横向扩展需要同时满足：`DATABASE_URL` 指向 PostgreSQL / MySQL、`SESSION_STORE=db`（JSONL 会话文件不支持多实例）、每个实例设稳定的 `INSTANCE_ID` 并共享 `DATA_DIR` 卷。满足后审批 / 插话 / 停止从任一实例发出都能生效，运行按 `instanceId` 与心跳归属，失联实例的运行由活着的实例回收（细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)「多实例部署」与 [docs/DATABASE.md](docs/DATABASE.md) §3）。相关环境变量：`SESSION_STORE`（jsonl | db）、`INSTANCE_ID`、`HEARTBEAT_MS`、`INSTANCE_STALE_MS`、`APPROVAL_POLL_MS`、`COMMAND_POLL_MS`、`COMMAND_WAIT_MS`、`SANDBOX_RESPONSE_MAX_BYTES`。内置模型目录只列出实现支持受控出站、且只需 API Key 的 provider（Google / Vertex / Bedrock / Azure / Copilot / Codex / Cloudflare 不在其中，这些请用手填的 OpenAI / Anthropic 协议连接或等待上游支持）。

正式 SaaS 仍需要按业务补齐：你的 SSO / 租户身份映射、密钥托管、队列与独立 Worker、每租户 token 配额与熔断（并发上限与限流目前按实例计）、审计保留与导出策略、数据保留策略及监控。工作空间当前属于应用层隔离，不是进程或容器隔离。记忆使用文本和关键词检索；尚未实现向量库或 RAG 知识库。评测（数据集、回归对比）尚未实现。跨会话搜索尚未接入。大量历史记录需要分页和上下文预算改进。

架构说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。API 概览见 [docs/API.md](docs/API.md)。数据库配置与三方言细节见 [docs/DATABASE.md](docs/DATABASE.md)。

## 10. 版本与参考

Pi Agent Core 与 Pi AI 固定为 `0.85.1`，使用该版本的真实 `Agent`、`StreamFn`、工具执行与事件 API，不依赖 Pi CLI。依赖由锁文件固定。升级 SDK 前请运行协议和工具回归测试。

- [Pi SDK 文档](https://pi.dev/docs/latest/sdk)
- [Pi 官方仓库](https://github.com/earendil-works/pi)
- [Agent Skills 规范](https://agentskills.io/specification)
- [Agent Skills 客户端集成](https://agentskills.io/client-implementation/adding-skills-support)
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)

第三方组件的许可证见 `THIRD_PARTY_NOTICES.txt` 和安装后的各依赖目录。
