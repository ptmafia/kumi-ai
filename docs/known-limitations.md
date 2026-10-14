# 已知限制（pi-durable 运行时）

运行时换成 pi-durable 1.1.0 之后仍然存在的限制与取舍。机制见 [ARCHITECTURE.md](ARCHITECTURE.md)「运行时（pi-durable）」「幂等、失败和恢复」「多实例部署」，部署参数见 [DEPLOY.md](DEPLOY.md)。旧运行时时期的限制清单（`harness-switch-known-limitations.md`）已过时，只作历史记录。

## 运行时本身

- **pi-durable 标为 Experimental**：上游 API 可能在小版本里变。依赖精确锁在 `1.1.0`（`pi-durable`、`pi-ai`、`chord`、`pi-mcp`），pi-durable 的接触点收在 `server/engine/durable/`，例外是沙箱：`server/engine/sandbox.ts` 直接用 `pi-durable/tools` 的内置工具、`server/engine/sandbox-env.ts` 实现 `pi-durable/env` 的 `ExecutionEnv`（另有 `agent-types.ts`、`cloudflare-publish.ts`、`session-read.ts`、`branches.ts` 只 import 类型）；`pi-ai`、`pi-mcp` 在计费、模型目录、MCP 等模块里直接用。升级时这几处一起看。升级前先读上游 CHANGELOG，再跑 `tests/durable-*.test.ts`（含两个真 `kill -9` 的用例）与全量测试。
- **钩子抛错会被吞掉**：pi-durable 只有 `beforeTool` 的抛错等于拦截，其余钩子抛错只上报（`onReport`）、运行照常。所以拦截一律靠返回值或 provider 层的 `deny`（积分闸），中止靠 `abort()`；新写钩子不能靠抛错拦东西。
- **进程第一次打开会话要回放整段提交日志**：会话正文是 `session_commits` 上的提交日志，进程里第一次打开一个会话（重启后、换实例后、被回放缓存淘汰后）要按 seq 从头回放一遍；之后进程内留着回放好的状态（`server/engine/durable/replay-cache.ts`，按提交内容字节数 LRU，`SESSION_REPLAY_CACHE_COMMITS`，1 个单位 ≈ 4 KB），再打开只追平新提交，会话由本进程开着时读路径直接读它的内存态。还没有落库快照：很长的会话（几千条提交）在新实例上第一次打开仍要几十毫秒；多实例下同一会话的连续消息落在不同实例时每次都是第一次。流式文字第一段立即提交、之后按 `SESSION_PROGRESS_MS`（默认 250ms）合并提交，调小会让日志更长。
- **服务端追加说明的待写队列在进程内**：评审结论、自动规则说明、本体发布说明写进会话时，会话若正被别的实例占着，排进本进程的待写队列退避重试（最多 30 分钟）。进程在写进去之前退出，这些说明丢失（评审单已记为送达，不会再补写；结论仍在评审单里可查）。
- **sqlite 下提交日志会并进外层事务**：durable 提交显式走 `getDataSource().manager`，pg 上与调用方的外层事务各自提交；sqlite 只有一个连接，在 `tx()` 事务体里发出的提交必然在那个事务里，外层回滚会带走它（sqlite 只用于单实例 / 开发）。

## 子 Agent

- **子 Agent 用父会话的 Harness 设置**：压缩阈值、整轮重试次数、请求头与缓存保留这些是 Harness 级设置，按父运行的 Agent 与连接写入；子 Agent 的模型、推理深度、工具、系统提示词是它自己的，但上面这几项跟着父运行。子 Agent 的模型窗口比父的小很多时，压缩可能来得偏晚。
- **后台子 Agent 不共享父运行的沙箱**：`call_agent` 的 `background: true` 由后台任务按发起人身份重建子运行，父运行结束后沙箱可能已关；它要用沙箱时自己打开，看不到父运行里还没写回会话的临时文件。
- **父运行的「停止」不停后台子 Agent**：后台任务是边界，停父运行只停前台的子 Agent。
- **测试缺口**：旧运行时有一组「子 Agent 绑定 MCP」的用例，durable 下没有对应版本。

## 重启与停服

- **停服时进程内排队的「下一轮」消息要用户重发**：插话（steer / followUp）在会话存储的 inbox 里，跨重启不丢；但「排到下一轮」（`nextRun`）在驱动实例的进程内存里。停服第二阶段把运行挂起交接时，这些消息不会写回，会话里会提示「服务升级期间，排队的消息没有发出，请重新发送」并附上原文。
- **等确认期间会话一直在运行**：等人确认 / 回答时会话保持 busy，新消息进 inbox 排队（界面有提示），不会另起一次运行。
- **被打断那次请求的用量记不上**：计量在响应结束后异步写（`server/engine/durable/generation-params.ts` 的 meterStream）。模型请求进行到一半被 kill -9，上游可能已经算了钱，但没有返回用量，这次不计；响应已完整返回、用量还没落库就被杀的，也会漏记一行。计费幂等键（`usage_events.meterKey`）只保证「同一次响应不重复扣」，不补漏记。出错结束的响应不带幂等键，之后的重试各自计。
- **后续运行里的重复动作仍要业务层校验**：执行到一半被杀的非幂等工具不会重跑，同参数重调先问人；但参数略有不同的重试、在新会话里让模型做同一件事、远端声明只读 / 幂等却有副作用的工具，都识别不了。

## 多实例

- **多实例下每次运行都要重开会话**：多实例部署（设了 `INSTANCE_ID`）时，一次运行结束、会话空闲就立即关掉并释放所有权租约，下一条消息分到哪个实例都能接着跑；代价是每次运行开始要从数据库回放这个会话的提交日志（长会话多几十到几百毫秒）。还有后台子 Agent 在跑的会话不释放，期间别的实例收到这个会话的新消息会先重试约 2.5 秒，仍拿不到才报「这个会话正由另一个服务实例处理，请稍后重试」；负载均衡按会话粘滞可以避开。读会话、审批、插话、停止不受影响（走数据库或 `run_commands`）。
- **失联实例的运行要等租约过期才接管**：最长约 `INSTANCE_STALE_MS + HEARTBEAT_MS`（租约更长时以 `SESSION_LEASE_MS` 为准）。
- **sqlite 没有目录锁**：旧的 `DATA_DIR` 单进程锁已删除，同一个 `DATA_DIR` 上起两个 sqlite 进程不会被拦，要自己避免。
- **容量参数按实例计**：并发上限、按 API Key 限流、登录失败计数、开着的会话数（`SESSION_MAX_OPEN`）都不跨实例汇总。

## 数据与脱敏

- **迁移前的旧会话数据还在**：JSONL 会话目录、`messages` 表、`<会话号>~legacy` 提交日志在启动迁移后原样保留作退路，上线前删除（[LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md) 第 23 节）。
- **会话正文是原文**：提交日志是模型每次重读的记录，不能脱敏；工具输出里的密钥只在展示层（事件流、会话接口）遮掉（`server/redact.ts`），只认识应用自己知道的密钥与常见格式。错误文案用的 `redactSecrets`（`server/runtime.ts`）只认平台模型 Key、`sk-` 前缀与 `Bearer` 几种形状。
