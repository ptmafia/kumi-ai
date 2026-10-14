# 系统集成（AI 对话创建的自定义集成）

用户要求（2026-10-07）：「补充一种资产：系统集成。我想有一个内置的系统集成的 skill，和创建应用的 skill 一样，期望通过和 AI 的交互逐步创建出这种集成方式，然后集成后可以调用各种能力……不想持续迭代开发，想通过创建自定义集成的方式来创建比如链接 google，链接 meta 等各个平台」。一直做到交付；系统未上线，不做兼容。

## 1. 是什么
- **系统集成**是一种资产（新类型 `integration`）：描述「怎么连一个外部平台、能做哪些事」——基础地址、认证方式、一组**动作**（每个动作 = 一个 HTTP 接口：方法、路径、参数的 JSON Schema、读 / 写）。
- **不用写代码、不用发版**：用户在对话里告诉 AI「我要连 Google Sheets，读写表格」，内置技能 `integration-creator` 带着 Agent 查文档、起草集成、请用户在安全的界面里填凭据或授权、逐个动作试调、修正，直到可用。之后随时可以让 AI 接着完善（加动作、改参数）——集成是有版本的资产。
- **调用**：Agent 绑定集成后，每个动作就是它的一个工具（写操作默认需要确认）；应用通过 SDK `studio.invoke("integrations.call", …)` 调用（manifest 声明权限 `integrations.call:<集成标识>`，使用者授权）。

## 2. 数据
- 资产 `integration`（配置类：有密钥列、版本历史、默认全员可查看、所有者 / 编辑者可改）。明细 `config`：
  ```
  { slug, description, icon?, docsUrl?, baseUrl,
    auth: { type: "none" | "api_key" | "bearer" | "basic" | "oauth2",
            in?: "header" | "query", name?: string,            // api_key 放在哪
            oauth?: { authorizeUrl, tokenUrl, scopes: string[], clientId, authParams?: Record<string,string>, tokenAuth: "body" | "basic" } },
    credentialScope: "workspace" | "user",                     // 全空间共用一份凭据，或每个人连自己的账号
    headers?: Record<string,string>,                            // 固定的非敏感请求头
    actions: [{ name, title, description, method, path, input: JSONSchema, effect: "read" | "write", approval?: boolean }],
    status: "draft" | "ready" }
  ```
- 凭据（都加密存储，不进对话、不进日志、出现在输出里会被脱敏）：
  - 全空间：资产的密钥列，JSON 信封 `{ apiKey | token | username+password | clientSecret, oauth?: { accessToken, refreshToken, expiresAt, scope } }`。
  - 每个人：新表 `integration_credentials (integrationId, userId) → 加密信封`。
  - OAuth 的 clientSecret 属于集成（全空间），用户的 token 按 credentialScope 存。
- OAuth 授权中的状态复用 `oauth_states`（加 `data` 列存 PKCE verifier 与发起类型）。

## 3. 调用引擎（server/integrations/engine.ts）
- 构造请求：路径里的 `{参数}` 用输入替换（编码）；其余输入：GET / DELETE 进查询串，其他方法进 JSON 请求体。注入认证；加固定请求头；`safeFetch`（私网保护、DNS 固定、不跟随重定向）、30 秒超时、响应默认最多 256 KB（结果交给模型看）；本体取数 / 取样 / 对账等引擎内部调用传 `maxBytes`（默认 8 MB，`INTEGRATION_ENGINE_MAX_BYTES` 可调），结果只进引擎计算。
- OAuth：access token 过期前 60 秒自动刷新（tokenUrl，表单请求）；401 时刷新一次再试；刷新失败提示重新授权。
- 地址校验：保存与调用都 `validateUrl(baseUrl)`；路径不能带协议 / 主机（防止借集成访问别的地址）。
- 结果：JSON 原样（过大截断并说明），出错带 HTTP 状态与平台的错误信息（脱敏后）。
- 审计：每次调用写入运行事件；写操作需要确认时进 actions 表（与现有审批一致）。应用调用记 `app.invoke`。

## 4. 内置技能 integration-creator 与工具
- Agent 开「允许创建系统集成」（`integrationCreator`）时提供：
  - `save_integration`：新建或更新集成（草稿）。参数是集成定义；**不接受任何密钥**（含 `Authorization` 之类的固定头一律拒绝）。新建后返回集成 id 与「请用户去连接」的链接。需要确认。
  - `get_integration`：读出现有集成（接着完善时先读）。
  - `test_integration`：用当前的凭据调用一个动作，返回状态与响应样本（截断）。写操作需要确认。没有凭据时返回「需要连接」及连接链接。
- 技能说明规定流程：弄清平台与要做的事 → 查官方文档（有沙箱时可用 curl 查公开文档；不确定的地方问用户）→ 起草（最少的动作、最小的 OAuth 权限）→ 请用户在界面里填凭据 / 授权（**绝不在对话里要密钥**）→ 读操作逐个试调、修正 → 写操作说明后再试 → 标记 ready → 告诉用户怎么绑定给 Agent / 在应用里用。常见平台（Google、Meta、Slack、GitHub、Notion）的授权地址与要点写在技能的参考文件里。
- 会话里 `save_integration` / `test_integration` 的结果显示集成卡片：「去连接」「打开集成」。

## 5. 界面
- 「连接与能力」新增页签「系统集成」：列表（状态、动作数、连接状态）；「用 AI 新建集成」（集成构建助手：开了 integrationCreator 的 Agent，没有就自动建，同应用构建助手）。
- 集成详情（抽屉 / 页面）：说明、认证与连接（全空间：所有者填凭据 / 授权；每个人：「连接我的账号」）、动作列表（读 / 写、参数）、试调用（选动作、填参数 JSON、看结果）、版本历史、「让 AI 接着完善」。
- Agent 编辑页「能力」：新增「系统集成」多选（未连接的标出来）。
- 资产库能看到集成（点开去集成详情）。

## 6. 权限
- 新建 / 修改集成：编辑者以上（与工具不同：工具要所有者——集成的出站地址受校验、密钥不进定义；全空间凭据只有所有者能填 / 授权）。
- 全空间凭据：所有者设置；每个人凭据：成员自己连，只给自己用。
- 绑定到 Agent：能编辑那个 Agent。运行时按「运行的用户」取凭据（每个人凭据）。
- 复制到其他工作空间（2026-10-14 追加）：源和目标都要是所有者；带全空间静态凭据（要确认、通知源空间其他所有者）与调用者本人的个人凭据，服务端重新加密；OAuth 令牌不复制，目标授权一次；见 docs/ARCHITECTURE.md「系统集成」与 docs/API.md `POST /integrations/:id/copy`。
- 应用：manifest 声明 `integrations.call:<slug>`，使用者授权后才能调用；按使用者的身份取凭据。

## 7. 验收
- 三库全量测试：引擎（参数替换、查询 / 请求体、认证注入各方式、OAuth 刷新与 401 重试、私网与跨主机拒绝、超时与大小限制、脱敏）、OAuth 授权回调（PKCE、state 一次性、按人存）、工具（save / get / test、拒绝密钥、需要连接）、Agent 绑定调用、应用 capability 与权限、每个人凭据隔离、版本历史。
- 浏览器走查：用 AI 新建集成（演示）、填凭据、试调用、OAuth 授权（假 OAuth 服务）、绑定 Agent 调用、日文界面。
