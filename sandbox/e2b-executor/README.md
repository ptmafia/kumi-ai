# Skill 脚本执行服务 · E2B 实现

把 Pi Studio 的 Agent Skill 脚本放进 [E2B](https://e2b.dev) 云沙箱执行，实现
[`docs/SANDBOX.md`](../../docs/SANDBOX.md) 约定的接口。

这是一个**独立进程、独立依赖**的服务，不属于 Pi Studio 主程序，也不进主项目的
依赖树。主程序只通过「模型与设置 → 技能脚本执行」里的 URL + Bearer Token 调用它。

## 为什么是独立服务

`docs/SANDBOX.md` 明确写了本项目"没有内置宿主机脚本执行器，也没有附带 Docker
沙箱实现"——外接执行服务是设计意图，不是权宜之计。好处是执行环境可以独立升级、
独立部署、独立限流，出问题也不会波及主程序。

## 启动

```bash
cd sandbox/e2b-executor
cp .env.example .env     # 填 E2B_API_KEY 和 EXECUTOR_TOKEN
npm install
node --env-file=.env server.mjs
```

启动后 `GET /health` 可以探活。

## 让 Pi Studio 连上它

1. 服务默认监听 `127.0.0.1:4318`，属于内网地址，Pi Studio 默认会拦截。先在
   主项目的 `.env` 里放行：

   ```dotenv
   ALLOW_PRIVATE_INTEGRATIONS=true
   PRIVATE_INTEGRATION_HOSTS=127.0.0.1
   ```

   改完**重启 Pi Studio**。

2. 在「模型与设置 → 技能脚本执行」填：
   - 执行服务 URL：`http://127.0.0.1:4318/`
   - 认证 Token：与 `.env` 里的 `EXECUTOR_TOKEN` 一致

3. 给 Agent 绑定一个带 `scripts/` 的 Skill。Agent 会拿到 `run_skill_script`
   工具，**每次执行都需要在会话里确认**。

## 有状态沙箱（`/env/*`）

除了一次性执行技能脚本，服务还实现了 `docs/SANDBOX.md` 的有状态协议：Studio 里开启了「沙箱工具」的
Agent，每次运行会 `POST /env/open {key}` 拿到一个 E2B 沙箱（同一会话复用，空闲 `ENV_IDLE_MS`
——默认与 `SANDBOX_TIMEOUT_MS` 相同——后 kill），随后 `bash / read / write / edit` 工具的每一步都是一次
`/env/exec` 或 `/env/fs` 请求，运行结束 `/env/close`。文件操作直接走 E2B 的 `files` API，
`append / canonical / tempDir / tempFile` 用沙箱内的 shell 补齐。

共享的 HTTP 小工具在 `../lib/http.mjs`（与本地开发实现 `../local-executor` 共用）。

## 行为约定

| 情况 | 返回 |
|---|---|
| 脚本退出码 0 | 200，`{exitCode:0, stdout, stderr, artifacts:[]}` |
| 脚本非零退出 | **仍是 200**，`exitCode` 非 0，stderr 带原因 |
| 鉴权失败 / 参数非法 / 沙箱创建失败 | 非 2xx，`{error}` |

脚本自己失败不是服务失败——那种情况要把 stderr 交给 Agent 让它修正，而不是回一个
没有上下文的 HTTP 错误。这也是 `docs/SANDBOX.md` 建议的返回体里带 `exitCode`
字段的原因。

实现上有一处容易踩：E2B 的 `commands.run()` 在非零退出码时**抛 `CommandExitError`**
而不是正常返回，异常对象自身带 `exitCode`/`stdout`/`stderr`。不捕获的话，脚本一个
正常的 `sys.exit(1)` 会变成服务 500。

## 支持的脚本类型

按扩展名选解释器：`.py` → `python3`，`.js`/`.mjs` → `node`，`.ts` → `npx tsx`，
`.sh` → `bash`。默认的 `base` 模板自带 python3 和 node；脚本需要第三方库时，用
E2B 自建模板并把 `E2B_TEMPLATE` 指过去——**Skill 的依赖声明不会自动安装**。

## 这个服务做了什么防护

按 `docs/SANDBOX.md`「执行服务的职责」逐条：

- **独立鉴权**：Bearer Token 定长比较 + `timingSafeEqual`
- **独立校验路径**：拒绝绝对路径、`..`、反斜杠、空段和 NUL；执行路径必须在
  `scripts/` 下。不假设调用方已经校验过
- **隔离执行**：每次请求起一个全新 E2B 沙箱，用完即 `kill()`
- **不泄露凭证**：沙箱的环境变量只给 `SKILL_NAME`，不透传本服务的环境变量
  （`E2B_API_KEY` 不会进沙箱）
- **超时与清理**：命令级 + 沙箱级双重超时，`finally` 里一定回收沙箱，避免脚本
  卡死后一直计费
- **限流**：并发上限，超出返回 503
- **去重**：同一 `executionId` 在 TTL 内重放复用首次结果，不重复执行。失败结果
  不入缓存，允许重试
- **输入输出上限**：请求体 2MB、输出 120KB，与主程序两侧的限制对齐

## 已知边界

- **去重是进程内的**。服务重启或多实例部署时会失效，需要外部存储才能做到跨实例
  幂等
- **artifacts 恒为空数组**。主程序目前也没有实现执行产物的下载接口
- **沙箱默认可以出网**。要收紧网络策略得用 E2B 的自建模板和出网规则配置
