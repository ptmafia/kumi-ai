# 漏 await 的 truthy 检查核对清单

tsc 抓不到这些：Promise 恒为 truthy，`if (!x)` 永不触发。逐条人工确认。

生成方式（Task 8 Step 1，在本 worktree 根目录执行）：

```bash
grep -rnE "if \(!?(await )?[a-zA-Z_]+\(" --include="*.ts" server scripts \
  | grep -E "resource|ownSession|ownRun|authorize|apiKey|contextForApiKey|workspaces"
```

行号是生成时（改动前）的行号。

- [x] server/api.ts:304:        if (!workspaces(user.id).length)
  → 已改为 `if (!(await workspaces(user.id)).length)`。注意这里不只是 truthy 陷阱：
  不加 await 时 `Promise.length` 是 undefined，`!undefined` 恒为 true，每次登录都会
  再建一个工作空间。
- [x] server/skills.ts:177:  if (resources(ctx, "skill").some((s) => s.name === meta.name))
  → 已改为 `(await resources(ctx, "skill")).some(...)`（tsc 也能抓到：Promise 上没有 some）。
- [x] server/auth.ts:77:    if (!checkRateLimit(ctx.apiKeyId!))
  → checkRateLimit 是同步的内存限流函数，不涉及数据库，保持同步，无需 await。
  （被 grep 命中只是因为同一行出现了 apiKey 字样。）同函数里上一行的
  `const ctx = contextForApiKey(token)` 已改为 `await contextForApiKey(token)`——
  那是真正的陷阱：不 await 时 `if (!ctx)` 永不触发，任何 `pi_` 前缀的假 token 都能过。
- [x] server/studio/wiring.ts:347:    if (!resourceSecret(ctx, p.id)) fail(400, "该模型连接尚未设置 API Key");
  → 已改为 `if (!(await resourceSecret(ctx, p.id)))`。这一处 tsc 完全不报错
  （Promise 在布尔上下文里是合法的），是本清单存在的理由。

## grep 抓不到、另行核对过的位置

grep 只认单行 `if (!fn(`。多行写法、语句级调用（`ownSession(ctx, sid);` 这种只为
404 副作用的调用）、以及把 Promise 传给 `any` 参数（`send(res, resources(ctx))` 会把
Promise 序列化成 `{}`）都抓不到，而且 tsc 同样不报错。为此用 TypeScript 编译器 API
写了一个一次性扫描（未入库，放在会话 scratchpad），对 `server/`、`scripts/`、`tests/`
的每个表达式检查：

1. 语句级表达式的类型是 Promise 且没有 await / void（漏 await 的副作用调用）；
2. `if` / `while` / 三元 / `!` / `&&` / `||` / `??` 的条件是 Promise；
3. Promise 作为实参传给类型为 `any` / `unknown` 的形参（`send(res, …)`、`res.end(…)` 等）；
4. 展开运算与模板字符串里的 Promise。

最终结果：`server/`、`scripts/` 零命中（剩余的只有 `Map.get()` 返回
`Promise | undefined` 的正当判空、以及有意 fire-and-forget 的 `.catch()/.finally()` 链）。
`tests/` 剩 3 处，均为改动前就存在、有意为之的写法（studio-wiring.test.ts 里对
`whenRunSettles()` 返回值判空、`assert.ok(settling)`、以及对陈旧 drive 的
fire-and-forget）。

扫描过程中实际抓到、且 tsc 不报错的漏 await（均已修复）：

- server/studio/tools.ts `check()`：`ownSession(tc.ctx, tc.sessionId);` 与
  `resource(tc.ctx, tc.agentId, "agent");` 两条语句级校验——不 await 时会话/Agent
  被删除后工具照常执行。
- server/studio/tools.ts `checkSkill()`：`resource(tc.ctx, skillId, "skill");`。
- server/studio/tools.ts run_skill_script：`skillFile(ctx, s.id, params.path);`
  存在性预检。
- server/api.ts：所有 `send(res, <async 调用>)`（bootstrap 的 resources、资源 CRUD、
  apiKeys、auditEntries、decideStudioAction 等）——不 await 时响应体是 `{}`。
- server/api.ts `streamRunEvents`：`authorize(ctx.userId, ctx.workspaceId);` 撤权复核。
- server/api.ts / tools.ts / seed.ts：所有 `audit(...)`、`updateResource(...)`、
  `addResource(...)` 语句级调用。
- tests/artifact-kind.test.ts：`addResource(ctx, …, validateResource(…))` 嵌套调用里的
  内层 `validateResource`（形参是 any）。
