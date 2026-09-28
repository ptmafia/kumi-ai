# UI 重构 · 现有功能基线

**用途**：配套 [`2026-09-28-ui-redesign-design.md`](2026-09-28-ui-redesign-design.md)。这里记录重构前每个页面**实际有的**字段、操作、权限分支和不显眼的行为，作为"新界面不能丢什么"的依据。

**盘点日期**：2026-09-28，基于 `feat/harness-migration` @ `8475cc8`。

**怎么用**：实施每个页面前先读对应一节，重构完逐条核对。标 ⚠ 的是现状缺陷，设计文档里会说明修不修，不属于要保留的行为。行号指的是盘点时的源文件。

---

## 0. 全局约定

### 权限有三层，各页门槛不同

| 门槛 | 能做什么 | 前端 / 服务端 |
|---|---|---|
| owner | 工具和 MCP 的增、改、删、回滚、连接测试、授权、保存工具选择；模型连接；设置页的全部写操作；成员；API Key；审计 | `requireOwner` |
| editor 及以上（`role !== "viewer"`） | Agent 的增删改（**editor 也能删 Agent**）；Skills 上传和删除；记忆的增删改和启停；删除资产；新建会话、运行、审批 | `requireEdit` |
| viewer | 只能看 | — |

- 所以 **editor 在工具和 MCP 页实际是只读的**，不能和 Skills、记忆页用同一套权限。
- "不可用"现有三种表现：
  - `disabled` 置灰；
  - 删除类按钮**直接不渲染**；
  - AgentEditor 对 viewer 用 `readOnlyGuard`：保持正常外观、不置灰、拦截交互（AgentEditor.tsx:102-120）。
- ⚠ Settings 页对非 owner 一律 `disabled` 置灰，也没有说明，和上面不一致。新设计会统一，见设计文档 §14.1。

### 状态表达

- **三重编码**：图标 + 文字 + 颜色。
- "已停用"用中性样式加 `CircleSlash`，不用红色；红色只留给真正的故障，比如连接失败。

### 数据与刷新

- 所有写操作成功后调 `refresh()`，也就是重新请求 `GET /bootstrap`。
- bootstrap 包含：
  - user、workspaces、workspace；
  - 全部 resources（**含资产的完整 HTML，单个最大 1MB**）；
  - sessions：`updatedAt DESC`，**最多 300 条**；
  - runs：整个工作空间最近 **100 条**；
  - settings。
- `src/api.ts`：
  - 所有请求带 `x-workspace-id` 头；
  - 失败时抛出 `Error(result.error)`，并附上 `status`；
  - `download()` 用 fetch 拿 blob，然后通过 `<a download>` 下载，2 秒后 revoke。

### common.tsx 的行为

- **`Field`**：只有一个子控件时，自动把 label 的 for 关联到它（`tests/field-label.test.ts` 守着）。
- **`Pick`**：
  - 空值映射成 `"__none"`；
  - `label` 同时用作 aria-label 和 placeholder；
  - 多余的 props 会落在 trigger 上。
- **`Confirm`**：
  - 处理中禁用"取消"；
  - 失败时 `toast.error(errorPrefix + msg)`，**弹窗保持打开**；
  - 成功后自动关闭；
  - ⚠ 删除成功后都没有成功提示。
- **`Modal`**：没传 description 时默认显示"配置完成后保存到当前工作空间。"。
- **`time()`**：zh-CN 格式，"月/日 时:分"。

### 老数据兜底（必须保留）

- `artifactEnabled !== false`。这个字段上线前存的 Agent 没有它，应该视为开启。
- `autoApprove || []`
- `subAgentIds || []`
- `reasoningLevel || "off"`
- `approvalTimeoutSeconds ?? 300`

---

## 1. 会话（Conversations.tsx）

### 运行事件（SSE）

- 连接地址：`GET /api/runs/:id/events?after=<cursor>`。
- 断线最多重试 4 次，每次间隔 800ms。仍然失败就提示"事件连接中断，可以重新打开此会话恢复查看。"，然后重新加载会话。
- 各事件的处理：

| 事件 | 处理 |
|---|---|
| `assistant_started` | 清空正在流式显示的文本 |
| `text_delta` | 追加到流式文本 |
| `message_saved` | 按 id 去重后追加到消息列表；如果是 assistant 消息，清空流式文本 |
| `tool_started` / `tool_finished` | 按 `callId` 记录 `{name, args}`，结束时带 `{isError, result}`；`name` 已经是服务端给的可读标签 |
| `artifact_created` | 调 `refresh()`（工具产出的资产不在消息正文里，只能靠这个事件接进来） |
| `approval_required` | 按 `actionId` 去重后加入待审批列表 |
| `approval_decided` | 从待审批列表移除 |
| `context_trimmed` / `context_compacted` | 显示一条提示 |
| `subagent_started` / `subagent_finished` | 显示一条提示 |
| `skill_loaded` | 显示一条提示 |
| `memory_saved` | toast"已保存记忆：{name}" |
| `run_finished` | 清空运行状态；有 `error` 时显示错误；然后调 `load()` 和 `refresh()` |

- ⚠ 上面这些提示只存在于内存里，刷新页面后就没了。

### 并行分支 `feat/orm-multi-database` 新增的行为（必须支持）

- 事件 `interrupted_effects {interrupted: [{label}], message?}`：上次运行里有工具执行到一半服务中断了，结果未知。
- 审批项 `reason === "retry_after_interrupt"`（带 `interruptedAt`）时，审批卡要换成另一种样子：
  - 标题："上次执行结果未知，确认再执行一次？"
  - 红色提示："上次执行结果未知（服务中断，{时间}）：这个工具用同样的参数执行到一半就中断了，可能已经生效。请先核实，确认要再执行一次吗？"
  - **不提供**"以后自动允许"选项。
  - 确认按钮文案："确认再执行一次"。

### 消息数据

- `ChatMessage.data` 是完整的 AgentMessage：
  - assistant 的 content 数组里有 `toolCall`，字段为 `{id, name, arguments}`；
  - toolResult 有 `toolCallId`、`toolName`、`isError`；
  - 每条消息都带 `timestamp`。
- 工具名的显示映射（`toolLabel`）：

| 内部名 | 显示为 |
|---|---|
| `load_skill` | 加载 Agent Skill |
| `read_skill_file` | 读取技能文件 |
| `remember` | 保存记忆 |
| `search_memory` | 检索记忆 |
| `tool_<id 末 12 位>` | 对应工具资源的名称 |

### 审批

- 允许：`POST /actions/:id/decision {approved, reason}`，reason 最多 500 字。
- 如果勾了"以后自动允许"，允许之前先调 `POST /agents/:agentId/auto-approve {tool, enabled:true}`。
- 转发到顶层的子 Agent 审批，`name` 形如 `"{子 Agent 名} · {工具名}"`。
- 超时时间来自 Agent 的 `approvalTimeoutSeconds`，事件里不带过期时间。

### Composer（输入框）

- 在同一个位置只有一个主按钮，文案和行为随状态变化：
  - 空闲时是"发送"；
  - 运行中且没有输入时是"停止运行"，调 `POST /runs/:id/cancel`；
  - 运行中且有输入时是"插话"，调 `POST /runs/:id/steer {input, mode:"steer"}`；旁边的菜单里有"排队"（`mode:"followUp"`）和"停止运行"。
- 快捷键：Enter 发送或插话，Shift+Enter 换行，输入法组字中（`isComposing`）按 Enter 不发送。
- 已归档会话、viewer 用户下禁用。
- 发送：`POST /sessions/:id/runs {input}`，最多 30000 字。服务端在会话名等于"新会话"时，把它改成输入内容的前 32 个字。
- 插话：最多 4000 字。

### 会话管理

- 重命名：`PATCH /sessions/:id {name}`，1-120 字。
- 归档 / 取消归档：`PATCH /sessions/:id {archived}`。运行中返回 409。
- 删除：`DELETE /sessions/:id`。运行中返回 409。确认文案："消息、运行记录和工具操作记录都将删除，无法撤销。"
- 导出：`GET /sessions/:id/export`，下载 `conversation-{id 末 6 位}.json`。

### 资产

- 识别：`detectArtifact` 只识别 ```html 代码块，并且内容里要有 `<!doctype html`、`<html` 或 `<body`。只取第一个匹配的代码块，**只在消息落库后识别**，不在流式过程中识别。
- 这个识别规则必须和服务端 `tools.ts` 里的 `LOOKS_LIKE_DOCUMENT` 保持一致。
- 保存到资产库：
  - "保存方式"选项只在本会话已经有资产时才出现，可选"新建"或"更新到「X」"（后者用 `PUT`，会生成一个新版本）；
  - 名称必填；描述可以不填；
  - 请求体里写入 `agentId` 和 `sessionId`。
- ArtifactPanel：
  - `iframe sandbox="allow-scripts"`，**绝对不能加 `allow-same-origin`**；
  - 用 `withCsp()` 在文档**最前面**插入 CSP（`default-src 'none'` 等），外部资源全部会被拦截；
  - 下载是前端生成 Blob，文件名中 `[^\w一-龥-]` 替换成 `_`。

### 统计

- 取最近一次运行的 `turns`、`toolCalls`。
- `mode === "live"` 时才显示 `inputTokens + outputTokens`。
- 刻意**不显示成本**：没有可靠的数据来源。

---

## 2. Dashboard（Agent 构建首页）

- 4 张统计卡：
  - Agent 数；
  - Skill 数；
  - 工具数（⚠ 不含 MCP）；
  - 会话数（⚠ 包含已归档；bootstrap 最多 300 条，所以这个数封顶 300）。
- Agent 卡片内容：
  - 颜色头像（blue / violet / teal）；
  - 状态："已就绪"或"草稿"；
  - 描述，没有时显示"为这个 Agent 配置职责、技能与工具。"；
  - "{N} 个技能"、"{toolIds+mcpIds} 个连接"、"记忆"；
  - 模型标签：demo 显示"演示模型 · 无 API 消耗"；否则依次取 `data.model`、provider 的 model、"模型未配置"。
- "运行"按钮：`POST /sessions {agentId}`，然后跳到会话页。失败时提示"启动会话失败：{msg}，请检查网络连接后重试。"
- ⚠ 没有 Agent 且没有搜索词时，viewer 看到一片空白。
- 右栏：快速开始卡（静态内容），以及前 5 个未归档会话。

---

## 3. Agent 编辑器（AgentEditor.tsx）

### 生命周期

- 路由 `#agent/<id|new>`，按 key 重新挂载，表单状态在挂载时一次性初始化。
- 找不到 Agent 时显示"Agent 不存在 / 它可能已被移除。"，以及"返回 Agent 列表"。
- ⚠ 没有 dirty 标记，也没有离开确认，任何跳转都会丢掉未保存的修改。
- ⚠ 保存不走 `<form>`，所以数字框的 `min`/`max` 不生效；清空数字框会变成 0，提交后被服务端拒绝。

### 保存

- 前端只检查名称非空："请输入 Agent 名称"。
- 新建用 `POST /resources`，已有用 `PUT /resources/:id`，请求体 `{kind:"agent", name, data}`。
- 服务端：
  - `agentSchema`（store.ts:327）校验。**prompt 至少 1 个字**，前端没检查这一项。
  - 引用的所有 id 都必须存在，否则返回 404。
  - 更新时自动存一个版本，并写审计记录。
  - 整份覆盖写入，没有并发控制。
- 成功后提示"Agent 已保存"。新建完成后跳到这个 Agent 的 id。
- "保存并运行"：保存后调 `POST /sessions`，再跳转到会话。
- 失败提示："保存 Agent 失败：{msg}，请检查填写内容后重试"。

### 删除

- 确认文案："它的专属记忆和全部会话也会被删除。此操作无法撤销。"
- 服务端：有会话正在运行时返回 409"请先停止这个 Agent 的运行"。否则在一个事务里级联删除它的会话和专属记忆。

### 字段（`defaultAgent` 在 shared/types.ts:124-146）

| 分区 | 字段 | 限制 / 默认 |
|---|---|---|
| 提示词 | 名称 | 1-80 字 |
| | 状态 | draft / ready，只用于展示，不影响能否运行 |
| | 描述 | ≤600 字 |
| | 系统提示词 | 1-40000 字，默认带一段营销分析助手的文案 |
| | 标识颜色 | blue / violet / teal |
| Skills | 勾选列表 | 最多 30 个；每项显示 `v{version}`、描述、"{N} 个文件 · 按需加载"；右侧有"管理技能库"链接 |
| 工具与 MCP | 工具勾选 | 最多 30 个；**已停用的工具也列出**；显示类型标签、"调用前确认" |
| | MCP 勾选 | 最多 10 个；显示"已启用 N 个远程工具"；有"管理连接"链接 |
| 子 Agent | 勾选列表 | 排除自己；**最多 5 个**，满了之后未勾选的项 disabled；提示"调用链最多 3 层，自动防环，子运行 token 计入本次" |
| 审批 | 免审批白名单 | 存的是**工具名字符串**；只能"恢复询问"（移除），**不能在这里添加**，只能从会话审批卡写入 |
| 记忆 | 使用长期记忆 `memoryEnabled` | 默认 true |
| | 允许保存记忆 `memoryWrite` | 默认 false；`memoryEnabled` 关闭时 disabled |
| | 允许产出资产 `artifactEnabled` | 用 `!== false` 读取 |
| 运行设置 | 模型连接 | demo 或某个 provider |
| | 模型名称覆盖 | ≤200 字；只在非 demo 时显示；切回 demo 后仍然会被保存 |
| | 最大轮数 | 1-40，默认 12 |
| | 单轮输出 tokens | 256-32000，步长 256，默认 4096 |
| | 运行时限 | 15-900 秒，默认 180，包含等待审批的时间 |
| | 推理档位 | off / minimal / low / medium / high / xhigh / max；只有模型连接标了 `supportsReasoning` 才生效，⚠ 界面上没有提示 |
| | 审批等待上限 | 30-3600 秒，默认 300 |
| | temperature | 0-2，步长 0.1，默认 0.3 |

### 右栏概览

- 显示本地的计数。
- "近 7 天运行次数"是用 bootstrap 里的 runs 算的，⚠ 受 100 条上限影响，会少算。

### 其他

- ⚠ 服务端的版本历史和回滚接口，这个页面没有提供入口。
- ⚠ 保存会整份覆盖：如果在编辑器打开期间，会话里新增了免审批工具，一保存就会被覆盖掉。

---

## 4. 连接与资源（Resources.tsx）

### 外壳

- 四个 Tab：工具、MCP、Skills、记忆。Tab 上显示**未过滤的总数**。切换 Tab 就是切换路由。
- ⚠ 工具页和 MCP 页没有搜索框。

### Skills

- 页头：
  - "示例 SKILL.md"：`GET /skills/example`，所有角色都能用；
  - "上传技能"：editor 及以上。
- 列表行：
  - 显示 `v{version}`（来自 frontmatter 的 `metadata.version`，默认 "1.0"）、"{N} 个文件"、"{N} 个 Agent 使用"；
  - 有文件路径以 `scripts/` 开头时，显示"含脚本"警示标签；
  - "查看"所有角色都能用；"下载"（`GET /skills/:id/download`，zip，根目录为 `{name}/`）所有角色都能用；"删除"只有 editor 及以上才渲染。
- 上传：
  - 只接受 `.md` 或 `.zip`，前端检查 ≤4MB；
  - 文件以 8192 字节为一块转成 base64（避免栈溢出），然后 `POST /skills {filename, base64}`；
  - 成功提示"技能已导入，可以绑定给 Agent"。
- 服务端校验（skills.ts）：
  - 最多 80 个文件；单个文件 ≤1MB；解压后总共 ≤8MB；
  - 必须**恰好一个** SKILL.md，大小 ≤120KB，UTF-8 编码，以 YAML frontmatter 开头；
  - 目录名必须等于 frontmatter 里的 name；name 为 1-64 位小写字母、数字、连字符；description 为 1-1024 字；
  - **同名技能返回 409**：没有更新流程，只能先解绑、再删除、再重新上传。
- 预览弹窗：
  - 左边是文件列表，默认选中 SKILL.md；
  - 读取内容：`GET /skills/:id/content?path=`，出错时直接在内容区显示，不弹 toast；
  - 图片文件返回占位文字；
  - ⚠ 服务端有单文件下载接口 `GET /skills/:id/file?path=`，但界面没有用上。
- 删除：被 Agent 引用时返回 409"请先在 A、B 中解除绑定"。

### 工具和 MCP（Connections）

- 列表行的标签：

| 类型 | 标签 |
|---|---|
| 工具 | "内置工具"或"{method} API"；"已启用"或"已停用" |
| MCP | "SSE"或"Streamable HTTP"；OAuth 时显示"已授权"或"待授权"；"已连接"、"连接失败"或"未验证"；"{enabled}/{total} 个工具已选" |
| 两者都有 | 开启审批时显示"调用前确认" |

- 连接失败时显示红字：
  - 本次会话里测试过的，显示失败原因（只存在内存里）；
  - 否则显示"上次连接测试未通过（{lastChecked}）…"。
- **主操作选择**（Resources.tsx:660-670），按下面顺序取第一个满足的：
  1. OAuth 待授权 → "授权"（实心按钮）
  2. 连接失败 → "重新测试"
  3. 已发现工具 → "选择工具"
  4. 以上都不满足：MCP 显示"连接测试"，工具显示"编辑"
- "更多"菜单：其余候选操作，加上"历史"；owner 还能看到分隔线和"删除"。工具行的结果就是：主按钮"编辑"，菜单里"历史"和"删除"。
- 连接测试：`POST /mcp/:id/discover`，只有 owner 能做。
  - 新发现的工具**默认不勾选**；
  - 成功后自动打开工具选择，并提示"已发现 N 个工具"；
  - 失败时服务端把状态记为 error。
- 授权：`POST /mcp/:id/authorize`。
  - 返回 `{authorized:true}` 时提示"已完成授权"；
  - 否则用 `window.open(url, "_blank", "noopener,noreferrer")` 打开授权页，并提示"完成后回到这里点「连接测试」"；
  - 前端**不轮询**授权结果。
- 历史：`GET /resources/:id/versions`，最多 20 个版本。
  - 回滚：`POST /resources/:id/rollback {version}`；
  - 回滚本身也会生成一个新版本；
  - 回滚**不恢复密钥**；
  - 任何一次更新（包括连接测试、保存工具选择）都会占用一个版本名额。
- 选择工具：勾选列表，保存时 `PUT`。`enabledTools` 最多 60 个。

### 连接表单（ConnectionForm）

- 字段：
  - 名称：1-80 字；
  - 描述：工具必填，MCP 可以不填，≤1000 字；
  - MCP 专有：连接方式 `streamable-http`（默认）或 `sse`；认证 `bearer`（默认）、`oauth` 或 `none`；
  - 工具类型：http 或 builtin。切到 builtin 时，默认选中 `current_time` 并重置 schema；切回 http 时 schema **不会恢复**；
  - 内置能力：`current_time`、`calculator`、`metrics_demo`，每项都有预设的 schema；
  - URL（非 builtin 时）；请求方法（仅工具，默认 POST）；
  - 密钥区：
    - oauth：不显示输入框，只显示说明；
    - none：整块隐藏；
    - 其他情况：显示 "Bearer Token（可选）"，已有密钥时留空表示保持不变，另有"移除已保存的密钥"复选框；
  - 额外请求头（JSON）；
  - 参数 Schema（仅工具，根类型必须是 object）；
  - 调用前确认（默认开）；
  - 启用（仅工具，默认开）。
- 服务端：
  - 请求头禁止 host、cookie 等；键名匹配 `/authorization|token|secret|api.?key|password/i` 时返回 400；
  - MCP 保存时 `tools` 沿用旧值；URL 改了就把状态重置为"未验证"；
  - OAuth 的 secret 归属规则见 api.ts:523-535。
  - `validateUrl`：只允许 http(s)，不能带账号密码，默认禁止私网地址（除非 .env 显式放开），长度 ≤2048。
- ⚠ JSON 无效时直接提示原始的 JS 报错。
- ⚠ 从 bearer 切到 none 时，之前填的 secret 仍会被提交。

### 记忆

- editor 及以上可以增删改。
- 卡片网格：
  - 卡片头有启用开关，切换**立即**生效，调 `PUT`，成功时不提示；
  - 正文显示全文；
  - 标签：适用范围（"工作空间共享"或 Agent 名）、来源（"Agent 保存"或"手动添加"）；
  - 更新时间。
- 表单：
  - 标题 ≤80 字；内容 1-10000 字；
  - 适用范围选 agent 时，要再选一个 Agent；
  - ⚠ 保存时 `source` 被强制写成 manual。
- 删除提示："删除后将不再注入新的运行。已经存在的历史会话不会被重写。"

---

## 5. 资产库（Artifacts）

- 页头没有按钮。
- 列表：名称；描述；"HTML"；"{KB}"；"来自 {Agent}"（该 Agent 还存在时才显示）。
- "查看"会打开 ArtifactPanel，但面板里没有保存按钮。
- 删除只有 editor 及以上才渲染。
- ⚠ 界面没有版本历史、来源会话跳转、独立的下载按钮。`sessionId` 虽然存了，但没有展示。
- ⚠ 删除确认里写"历史版本一并移除"，这与实际不符：服务端不会删除 `resource_versions` 里的记录。
- 资产的两种来源：
  - `create_artifact` 工具：支持分段写入，累计 ≤1MB，不需要审批，Agent 的 `artifactEnabled !== false` 时才可用；
  - 用户在会话里手动保存。

---

## 6. 模型与设置（Settings.tsx）

- 权限只有 owner 和非 owner 两档：
  - 非 owner 看到的所有按钮和输入框都 disabled；
  - 成员卡片对非 owner 整块不渲染；
  - ⚠ 非 owner 在 API Key 区域一直看到"还没有 API Key"，其实是没有权限看；
  - `/members`、`/api-keys` 只有 owner 才会请求；
  - ⚠ 请求期间没有加载状态。

### 模型连接

- 列表：
  - 名称；"{model} · {baseUrl}"；
  - 协议标签：Anthropic、OpenRouter、OpenAI 兼容；
  - 密钥状态："密钥已加密保存"或"尚未设置密钥"。
- 测试：
  - 调 `POST /providers/:id/test`，**测的是已保存的配置**；
  - 同一时间只能测一个；
  - 服务端发送 "Reply with OK."，最多 32 个 token，超时 25 秒；
  - 成功提示"连接成功："加上回复的前 70 个字。
- 删除：有 Agent 引用时返回 409，并列出是哪些 Agent。
- 表单：
  - 用原生 form，原生校验生效。
  - 协议：openai、anthropic、openrouter。
    - **只有新建时**，切换协议会覆盖 Base URL（anthropic 用 `https://api.anthropic.com`，openrouter 用 `https://openrouter.ai/api/v1`，其他用 `https://api.openai.com/v1`）。
  - 模型 ID：
    - openrouter 时会拉取模型目录 `GET /providers/openrouter/models`，失败时静默；
    - 输入**精确匹配**目录里的某个 id 时，自动填入上下文窗口。
  - API Key：没有已存密钥时必填；留空表示保持不变；⚠ 界面上没办法清空已存的密钥。
  - 上下文窗口：4096-2000000，默认 128000。
  - 输入、输出单价：0-10000。
  - 提示词缓存：short（默认）、long、none。
  - 失败重试次数：0-5，默认 2。
  - 能力：`supportsReasoning`、`supportsImages`。

### 技能脚本执行

- 表单项："执行服务 URL"和"认证 Token"。Token 留空表示保持不变。
- 保存：`PATCH /settings {sandboxUrl, sandboxKey?}`。
- ⚠ 界面上没办法清空已存的 Token。服务端其实支持传 `""` 来清空。

### API Key

- 列表：
  - 名称；
  - 访问范围："限定 N 个 Agent"或"可访问全部 Agent"；
  - 最近使用时间；
  - 权限："可编辑"或"只读"；
  - 状态："启用中"或"已吊销"；
  - ⚠ 不显示过期时间和创建时间，已过期的 Key 仍然显示"启用中"。
- 吊销：软删除，吊销后仍留在列表里。
- 创建：
  - 用途名称：≤80 字；
  - 权限：editor（默认）或 viewer；
  - 可访问的 Agent：最多 50 个，不勾表示全部；
  - 有效天数：0-3650，0 表示长期有效，只有非 0 时才发送。
- 创建后，明文**只显示一次**：
  - 格式为 `pi_` 加 base64url；
  - 有"复制"按钮；在非安全上下文里 `navigator.clipboard` 不存在，点击没有任何反应；
  - ⚠ 关闭弹窗时没有二次确认，明文直接丢失。

### 操作审计

- 调 `GET /audit?limit=100`。
- 列表只显示 action 代码、target id、时间。
- ⚠ 不显示操作人，也没有分页。服务端支持 `before` 游标，limit 最大 500。
- action 代码：`resource.create`、`resource.update`、`resource.delete`、`resource.rollback`、`member.add`、`member.remove`、`settings.update`、`apikey.create`、`apikey.revoke`、`mcp.authorize.start`、`mcp.authorize.complete`。

### 工作空间与数据

- 只读信息：
  - 当前工作空间、你的角色；
  - "Pi Core 0.85.1"（⚠ 写死的）；
  - 存储位置；
  - 私网集成是否开启。
- 另有两段说明：备份方法，以及如何连接本地服务。

### 成员（仅 owner 可见）

- 列表：头像、姓名、邮箱、角色。可以移除非 owner 成员。⚠ 不能修改已有成员的角色。
- 添加成员：
  - 姓名 1-60 字；邮箱；初始密码 ≥10 位（邮箱已存在时仍然必填，但不会改掉原来的密码）；角色 editor 或 viewer。
  - 已经是成员时返回 409。
- 移除时服务端不允许移除自己。

---

## 7. 登录（Auth.tsx）

- 模式：`GET /auth/status` 返回的 `setupRequired` 为 true 时是初始化，否则是登录。
  - ⚠ `allowSignup` 字段界面上没有用到。
- 初始化需要填姓名（1-60）、邮箱、密码（10-128）。登录需要填邮箱和密码。
- 服务端：
  - 每个 IP 每分钟最多 12 次，超过返回 429；
  - 登录失败返回 401"邮箱或密码不正确"；
  - 用户第一次登录时自动创建"Martech 工作空间"；
  - cookie `pi_session` 有效期 7 天。
- 错误显示在**表单内**，不用 toast：
  - 初始化失败："创建账户失败：{reason}，请检查填写内容后重试。"
  - 登录失败："登录失败：{reason}，请确认邮箱与密码后重试。"
- 登录成功后，先 `setWorkspace("")` 清掉本地记住的工作空间，再调 `init()`。
- App 层的几种状态：
  - 启动中；
  - `/auth/status` 请求失败："暂时无法连接本地服务"，加"重新连接"按钮；
  - bootstrap 返回 401：回到登录页；
  - bootstrap 返回 403：清掉 workspaceId 后重试一次。

---

## 8. 已知后端缺陷（不属于 UI，本次不修）

1. 删除 Agent 时，服务端检查引用只看 `providerId`、`skillIds`、`toolIds`、`mcpIds`，**不看 `subAgentIds`**。被别的 Agent 当作子 Agent 的 Agent 可以直接删掉，之后父 Agent 再保存会返回 404。
2. 删除资源时不会删除 `resource_versions` 里的记录：这张表没有外键级联，也没有清理逻辑。
3. `GET /resources/:id/versions` 不检查角色。
