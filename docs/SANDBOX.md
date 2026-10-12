# 执行服务（沙箱）

执行服务在「工作空间设置 → 执行服务」里配置（只有工作空间所有者能改）。有三种来源，代码在 `server/engine/sandbox.ts`：

- **平台托管（默认）**：平台运营方部署一次仓库附带的桥接 Worker（[`sandbox/cloudflare-executor`](../sandbox/cloudflare-executor/README.md)，基于 Cloudflare Sandbox SDK 1.x 与 Containers，实现下文的 `/env` 协议与端口预览），把地址与 Token 写进服务端环境变量（`CF_SANDBOX_URL` / `CF_SANDBOX_TOKEN`，可选 `CF_SANDBOX_PREVIEW_DOMAIN`）。配了以后，**没设置过执行服务的工作空间（包括选了自建却没填地址的）直接用它**，工作空间不用填任何东西；设置页显示「已开启 · 平台托管的执行环境」。服务端没配时这一项不出现，工作空间需要自己选下面两种之一。
- **E2B（自带密钥）**：在「高级：使用自己的执行服务」里填一把 [E2B](https://e2b.dev) API Key（存工作空间密钥，加密）与可选模板名，Kumi 主进程直接用 e2b SDK 为每个会话创建云沙箱（`server/engine/e2b-env.ts`）。同一会话复用同一个沙箱：沙箱 id 记在 `session_sandboxes` 表里，任意实例都能重连（部署 / 重启后沙箱里的文件与开发服务器都还在）；空闲 `E2B_IDLE_MS`（默认 10 分钟）没人用由 E2B 的超时回收，池里的沙箱已被回收时自动换新的；进程停机只释放句柄、不销毁会话沙箱（预览沙箱照旧销毁）；删除会话时销毁它的沙箱。e2b SDK 走自己的 HTTPS 客户端到 E2B 官方 API（不经 `safeFetch`，目标域名固定、凭据是租户自己的 key）。
- **自建执行服务**：同样在「高级」里，填实现下文协议的服务 URL 与 Token。主程序没有内置宿主机脚本执行器，也没有附带 Docker 沙箱实现。

已经在用 E2B 或自建的工作空间，可以随时「改用平台托管」。

## 平台托管沙箱的计费

平台托管沙箱的运行时间是 Kumi 的成本，按**醒着的分钟**扣工作空间的积分（1 积分 / 分钟，`SANDBOX_MILLI_PER_MINUTE`）；自带 E2B Key 与自建执行服务不计、不扣。模型用的是自带 Key 还是 Kumi 模型都不影响这一条（自带 Key 的模型调用不扣积分，平台托管沙箱照扣）。代码在 `server/billing/sandbox-meter.ts`，`server/engine/sandbox.ts` 打开平台托管沙箱时登记。

- **怎么算醒着**：从打开起算；最后一次操作（命令、读写文件、预览地址等）之后 `SANDBOX_METER_IDLE_MS`（10 分钟，与桥接 Worker 的容器休眠时间 `INACTIVITY_MS` 一致）没有新操作就算睡了，不再计；之后再有操作从那一刻续算。命令在跑时一直算醒着（长命令不少记）。运行结束、删除会话、服务停机时记到当下；关闭后容器在执行服务那边再挂的那段不记。所以等你确认、等你回答的运行，沙箱最多多算 10 分钟；资产预览沙箱（一直不关）只算准备预览那段加 10 分钟。
- **什么时候记**：每 5 分钟（`SANDBOX_METER_INTERVAL_MS`）一笔、关闭时一笔，每笔一行 `usage_events`（`kind = sandbox`、`source = sandbox`、`minutes`、`credits` 毫积分、`costMicros` 成本，`sourceRef` 是会话 id，预览是 `preview-<资产 id>`）。进程崩溃最多丢 5 分钟。
- **不足 1 分钟按 1 分钟、多实例不重复**：按自然分钟算——醒着的时间碰到的每一个自然分钟算 1 分钟。每个分钟在 `idempotency` 表认领一行（`sandbox-meter:<会话 id>:<分钟序号>`，主键冲突 = 已记过），同一沙箱同时被几个运行、几个实例打开时同一分钟只记一次；这些行由保留期清理一小时后删掉。
- **记在谁名下**：运行里的沙箱记运行的发起者（与这次运行的模型用量同一个人，带 `runId`）；资产预览记打开预览的人。
- **成本**：`SANDBOX_COST_MICROS_PER_MINUTE`（1,200 微美元 ≈ $0.0012 / 分钟，Cloudflare Containers standard-1 按目录价估），只用于毛利分析。
- **积分用完时**：打开平台托管沙箱前检查积分（`canStart(ctx, { sandbox: true })`），不够时**只拦沙箱、不拦对话**：运行照常进行，执行类工具（`bash / read / write / edit`）返回「本月积分已用完，执行服务暂停」，会话里有一条提示；资产预览返回 402（前端弹升级提示）。已经打开的沙箱在这次运行里用完再停（在跑的跑完）。

## 沙箱按需打开

运行开始时不等沙箱：沙箱的打开与附件同步在后台进行，最多等 `SANDBOX_PREP_WAIT_MS`（默认 1.5 秒，期间事件流发 `run_phase`（`phase: "sandbox"`），会话里显示「正在准备沙箱…」）；没就绪就先开始这一轮，沙箱工具、`preview_app`、`save_asset` 等第一次用到时再等它就绪。打不开时工具仍在，调用返回错误，并向会话发一条 `run_notice`。

## 确认策略

沙箱里的 `bash / write / edit` 只作用于隔离的沙箱，**默认不用逐次确认**（每一步都在会话里能看到），`read` 始终免确认。Agent 的「沙箱里的操作也要确认」（`sandboxConfirm`，默认关）打开后，`bash / write / edit` 每次都要确认；每次调用按 Agent 当时的配置判定。会话设置了确认方式（输入框底栏）时以会话为准：「逐次确认」每次都问，「沙箱内自动」「全自动 Solo」不问。发布应用、保存技能、系统集成的写操作、`run_skill_script` 等仍各自确认。中断后结果未知的同参数重调照旧先问人（Solo 模式下直接拒绝）。

只读指令型、参考资料型 Skills 不需要执行服务。

沙箱里写的代码项目约定放在 `/home/user/projects/<项目名>/`；产出用 `save_asset` 保存进资产库（目录打成 zip，跳过 node_modules / .git / __pycache__ / .venv 等；`.html` 存成可预览的页面；其余文件按 MIME 存为文件资产，单个上限 `ASSET_FILE_MAX_BYTES`，默认 100 MB）。bash 命令没给 timeout 时默认最长 10 分钟（`E2B_EXEC_DEFAULT_TIMEOUT_MS`，旧名 `E2B_EXEC_TIMEOUT_MS` 仍可用；平台托管、E2B、自建执行服务一致，会作为 `timeout` 发给执行服务），模型给的 timeout 夹到上限 `SANDBOX_EXEC_MAX_TIMEOUT_MS`（默认 15 分钟）；E2B 把沙箱寿命延长到命令结束之后，运行被中止时会杀掉沙箱里仍在跑的命令。

项目预览：E2B 给沙箱端口分配公网地址 `https://<port>-<sandboxId>.e2b.app`；平台托管与自建执行服务走下文的 `/env/expose`（实现了才可用）。会话里 Agent 用 bash 在后台启动服务（绑定 0.0.0.0）后调用 `preview_app`；资产库的项目 zip「运行预览」会单开一个预览沙箱（空闲 `PREVIEW_IDLE_MS`，默认 30 分钟），解压后按入口启动：dist / build / out 下有 index.html 直接静态服务，有 package.json 时先 `npm install`，再 `npm run build`（之后静态服务产物）或 `npm start` / `npm run dev`（带 `--host 0.0.0.0`），根目录有 index.html 时静态服务。主应用 CSP 的 frame-src 只放行 `https://*.e2b.app`、`https://*.e2b.dev`；HTML 资产在自带 `frame-src 'none'` 的外壳里渲染，自我导航仍被挡住。

沙箱里的约定目录：技能包在沙箱工作目录下的 `skills/<name>/`——E2B 是 `/home/user/skills/<name>/`，Cloudflare 是 `/workspace/skills/<name>/`，本地开发执行器是会话的沙箱根目录（开了沙箱工具的 Agent 运行开始时同步；每条命令开始时就在工作目录里，系统提示词的「沙箱」一节与 app-creator 技能按这个写，不让模型猜），用户上传的附件在 `/home/user/uploads/`（沙箱打开后在后台把会话已发送的附件同步进去，已存在同尺寸的跳过；还在输入框里待发送的附件不进沙箱）。

执行服务承担两类工作：

1. **技能脚本一次性执行**（`run_skill_script` 工具，无状态 `POST /`，见下文「协议」）；
2. **有状态沙箱**（`POST /env/*`）：开启了「沙箱工具」的 Agent（以及应用构建助手、集成构建助手）会拿到 harness 内置的 `bash / read / write / edit` 工具，工具的每次文件读写与命令都在这个沙箱里执行；绑定的技能包也会同步进沙箱，由模型用 `read` 直接读取。

自建模式下仓库附带两个实现：`sandbox/e2b-executor`（把 E2B 放到独立进程里跑，适合不想让主进程持有 E2B key 的部署）与 `sandbox/local-executor`（**仅限本机开发**，直接用宿主机的 bash 与文件系统，没有隔离；只监听 127.0.0.1，且把每个会话的文件限制在 `DATA_DIR/sandbox-local/<workspaceId>/<sessionId>/` 下）。E2B 模式下脚本执行（`run_skill_script`）同样在会话的 E2B 沙箱里跑：技能包写进 `/home/user/.skill-runs/<executionId>/`，按扩展名选 python3 / node / npx tsx / bash。

## 设置

在「工作空间设置 → 执行服务」的「高级：使用自己的执行服务」里填写完整 POST 地址和可选 Bearer Token。若服务在本机运行，先在 `.env` 开启确切主机的内网白名单，再重启 Kumi。

例如服务地址 `http://127.0.0.1:4318/execute`，配合：

```dotenv
ALLOW_PRIVATE_INTEGRATIONS=true
PRIVATE_INTEGRATION_HOSTS=127.0.0.1
```

这不会启动 4318 端口的服务；你需要先提供实现下方接口的执行服务。

## 协议

Agent 必须先 load_skill，随后才可请求 run_skill_script，且 path 必须位于该 Skill 的 scripts/ 目录。用户在会话中确认后，Kumi 向配置地址发送：

```json
{
  "executionId": "act_唯一操作ID",
  "skill": "campaign-analysis",
  "path": "scripts/analyze.py",
  "args": ["--period", "7d"],
  "files": [
    { "path": "SKILL.md", "base64": "文件的Base64内容" },
    { "path": "scripts/analyze.py", "base64": "文件的Base64内容" }
  ]
}
```

Header 为 Content-Type: application/json；有密钥时附带 Authorization: Bearer。请求只携带当前已授权技能包，不含宿主机目录、模型密钥或其他工作空间数据。

执行服务返回 2xx 文本或 JSON 即作为工具结果；非 2xx 作为失败。建议返回：

```json
{
  "exitCode": 0,
  "stdout": "分析结果",
  "stderr": "",
  "artifacts": []
}
```

当前请求正文限制为 2 MB（含 Base64 膨胀），因此可执行包上限低于上传包上限。结果上限为 120 KB；连接最长 60 秒且受到 Agent 整体超时与取消信号控制。返回的 artifacts 仅是 JSON 元数据，本项目尚未实现执行产物下载接口。

## 有状态沙箱协议 `/env/*`

Kumi 在开启沙箱工具的 Agent 运行时（后台）打开一个环境，运行结束后关闭；所有请求带与上面相同的 `Authorization: Bearer`。地址以配置的执行服务 URL 为基准按根路径解析（配置 `http://host:4318/execute` 时请求的是 `http://host:4318/env/open`）。

| 请求 | 说明 |
|---|---|
| `POST /env/open {key}` → `{envId, cwd}` | `key` 由 Kumi 生成为 `workspaceId/sessionId`；同一个 key 复用同一个沙箱，空闲超过 `SANDBOX_TIMEOUT_MS`（E2B 实现为 `ENV_IDLE_MS`）后回收。`cwd` 是沙箱里的工作目录。 |
| `POST /env/exec {envId, command, cwd?, env?, timeout?, maxOutputBytes?}` | `timeout` 单位秒。成功返回 `{ok:true, value:{exitCode, stdout, stderr, truncated}}`；超时 / 无法启动返回 `{ok:false, error:{code:"timeout"|"spawn_error"|"unknown", message}}`。stdout / stderr 各自只保留尾部 `maxOutputBytes`（默认 120 KB）。 |
| `POST /env/fs {envId, op, path, …}` | `op` ∈ `read` / `readLines {maxLines}` / `readBinary`（value 为 base64）/ `write {content|base64}` / `append {content|base64}` / `rename {to}` / `info` / `list` / `exists` / `mkdir {recursive}` / `remove {recursive, force}` / `tempDir {prefix}` / `tempFile {prefix, suffix}` / `canonical` / `absolute` / `join {parts}`。成功 `{ok:true, value}`；失败 `{ok:false, error:{code, message, path?}}`，`code` 取 pi-agent-core `FileErrorCode`（`not_found` / `permission_denied` / `not_directory` / `is_directory` / `invalid` / `not_supported` / `unknown`）。`info` / `list` 返回 `{name, path, kind:"file"|"directory"|"symlink", size, mtimeMs}`。 |
| `POST /env/expose {envId, port}` → `{url}` | 可选：沙箱里监听 `port`（绑定 0.0.0.0）的服务的预览地址。实现了它，项目预览（`preview_app` 与资产库「运行预览」）才可用；没实现返回 404 / 501。 |
| `POST /env/close {envId, destroy?}` | 释放本次运行的句柄；沙箱本身按 key 保留给同一会话的下一次运行，空闲超时后才回收。`destroy: true` 立即销毁。 |

服务层面的失败（鉴权 401、`envId` 不存在 404、参数非法 400、沙箱创建失败 5xx）走非 2xx，Kumi 侧把它们映射为工具结果里的错误而不是让运行崩掉。

### 本地开发实现

```bash
EXECUTOR_TOKEN=dev-token node sandbox/local-executor/server.mjs   # 从仓库根目录运行，依赖主项目 node_modules
```

然后在 `.env` 放行 `127.0.0.1`（见上文），在「工作空间设置 → 执行服务」的自建执行服务里填 `http://127.0.0.1:4318/` 与同一个 token。它没有任何隔离——模型给出的命令会以你的用户身份在你的机器上执行，只用于开发调试。

## 执行服务的职责

服务必须验证自己的认证；独立校验所有文件路径；在临时隔离目录或容器内运行；配置 CPU、内存、时间、文件和输出限制；默认隔离网络与凭据；不要挂载宿主机业务目录。基于 executionId 实现去重，并允许查询不确定的执行结果。HTTP 请求取消本身不能保证远端进程已经停止，应由执行服务负责超时和清理。

Skill 的 compatibility 和依赖声明不会在本项目中自动安装。执行服务需提供确定的 Python、Node 或其他运行环境。带有脚本的 Skill 不能被解释为已经获得访问广告平台或其他业务系统的权限。
