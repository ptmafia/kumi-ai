# Task 17 删除清单：runtime.ts 哪些能删、哪些必须留

切换默认运行时之后要删掉 `server/runtime.ts` 里被 Harness 取代的代码。
**这个文件不能整体删除**——新的 `server/studio/` 路径有 7 个文件在 import 它。

下面的清单基于对 import 语句的精确提取（不是文本 grep：`wiring.ts` 里大量注释提到
`createRun` 之类的名字，按文本匹配会得出完全错误的结论）。

---

## 可以删除

| 符号 | 行号 | 行数 | 说明 |
|---|---:|---:|---|
| `createRun` | 433 | ~46 | 旧运行时入口，被 `runWithHarness` 取代 |
| `steerRun` | 479 | ~16 | 被 wiring.ts 的新实现取代 |
| `cancelRun` | 495 | ~13 | 同上 |
| `decideAction` | 508 | ~41 | 被 `server/studio/approval.ts` 取代 |
| `executeRun` | 549 | **862** | 旧运行时的执行循环，**删除量的大头** |
| `stableStringify` | 1412 | ~21 | 仅被 `runtime.ts:680`（待删区间内）使用；`approval.ts:87` 有自己的一份 |
| `liveRuns` / `LiveRun` | 55 | — | 旧运行时的内存态，详见下方「调用点」 |

合计约 **1000 行**，`runtime.ts` 会从 1478 行降到 **约 480 行**。

---

## 必须保留（新路径正在使用）

各文件真实的 import：

```
server/studio/wiring.ts   ← liveRuns, decideAction, cancelRun, steerRun, emit, redactSecrets
server/studio/harness.ts  ← modelFor, streamOptionsFor, compactionSettingsFor,
                             buildSystemPrompt, agentMemories
server/studio/tools.ts    ← emit, searchMemories, checkLineage, executeBuiltin, redactSecrets
server/studio/events.ts   ← emit
server/studio/approval.ts ← emit
server/studio/concurrency.ts ← liveRuns
server/studio/models.ts   ← modelFor
server/api.ts             ← createRun, testProvider, openrouterModels, safeError, liveRuns
```

保留清单：`emit`、`redactSecrets`、`safeError`、`modelFor`、`streamFor`、
`streamOptionsFor`、`compactionSettingsFor`、`buildSystemPrompt`、`agentMemories`、
`memorySection`、`packMemories`、`searchMemories`、`checkLineage`、`runLineage`、
`MAX_AGENT_DEPTH`、`executeBuiltin`、`testProvider`、`openrouterModels`、
`OPENROUTER_BASE_URL`、`repairTranscript`、`findCompactionCut`。

> `memorySection` 目前没有任何外部引用，但它被同文件的 `buildSystemPrompt` 使用，
> 不要因为「外部没人用」就删掉它。

---

## 要改的调用点

这几处都是**新旧共存期的分派逻辑**，形如「如果这个 run 是旧运行时创建的就走旧路径」。
切换时服务是停的，不存在飞行中的旧 run，所以整块删除，直接走新路径：

| 位置 | 现状 | 改成 |
|---|---|---|
| `server/api.ts:189` | `if (process.env.STUDIO_RUNTIME === "harness") {...} return createRun(...)` | 直接调 `runWithHarness` |
| `server/studio/wiring.ts:126` | `liveRuns.has(a.runId) ? decideAction(...) : <新>` | 只留新路径 |
| `server/studio/wiring.ts:280` | `if (liveRuns.has(run.id)) return cancelRun(...)` | 删掉这一行 |
| `server/studio/wiring.ts:314` | `if (liveRuns.has(run.id)) return steerRun(...)` | 删掉这一行 |
| `server/studio/concurrency.ts:29` | `return liveRuns.size + harnessRuns.size` | `return harnessRuns.size` |
| `server/index.ts:16` | `const { liveRuns } = await import("./runtime")` | 删掉这行 import |
| `server/index.ts:117` | `stop()` 里 `for (const r of liveRuns.values())` | **改成遍历 `harnessRuns`**，见下方警告 |

上面七处改完，`liveRuns` 就没有引用了，可以连同 `LiveRun` 类型一起删除。

> ### ⚠️ `index.ts:117` 不是单纯的删除，是一处漏接的线
>
> 那个循环是**优雅停机**：把在途运行逐个 abort、拒掉待审批。它只遍历 `liveRuns`，
> 而 `index.ts` 对 `server/studio/` 下的东西一个引用都没有——也就是说
> **切换之后，服务停止时 harness 的在途运行完全不被通知，直接被 `setTimeout` 强杀**。
>
> 后果接上本仓库另一份文档里的限制 A：工具执行到一半被硬杀 → lane 状态留在 JSONL
> →下次用户发消息触发 `resume()` → **那个工具被重跑一遍**。
>
> **这一半已经做完了**：`stop()` 现在调用 `drainHarnessRuns()`，面向 `harnessRuns`
> 发信号并等待落定。所以 `liveRuns` 那个循环可以放心删除，不会带走停机能力。
>
> **顺序依赖**：改停机逻辑必须在删 `liveRuns` 之前——现在这个前提已经满足。

---

## 对 ORM 迁移（另一条线的 Task 8）的影响

数据库调用点会因为这次删除而减少：

| 范围 | 现在 | 删除后 |
|---|---:|---:|
| 待删区间 433–1411 | 17 | — |
| `server/runtime.ts` 全文 | 18 | **1** |
| `server/` 全目录 | 84 | **67** |

统计命令（`db.prepare` / `db.exec` 两种模式）：

```bash
grep -rn "db\.prepare\|db\.exec" --include="*.ts" server | wc -l
```

> **这些数字已验证不含注释行**：同样的 grep 排除掉纯注释行之后仍然是 84 / 18 / 17，
> 污染率 0%。作为对照，`grep -rn "\bcreateRun\b" server` 是 16 行，排除注释只剩
> 4 行——污染率 75%。
>
> 区别在于模式的形状：`db.prepare` 这类**带点号的表达式**在注释里很少被原样写出，
> 而 `createRun` 这类**裸标识符**在讨论它的注释里就是直接写名字。这个项目注释密度很高，
> 按裸符号名 grep 统计引用会严重高估。

**ORM 那条线必须在本次删除完成之后重新测量**，沿用旧数字会让实现者去找一批已经
不存在的调用点——而那种失败很难诊断：执行者会以为自己搜索方式不对，反复扩大搜索面，
而不是怀疑数字本身。

---

## 删除后的验证

1. `npx tsc --noEmit` —— 捕捉遗漏的引用。
   **但它抓不到动态 import**：本仓库的测试和 `server/index.ts` 用的是
   `const { X } = await import("../server/runtime")`，删除后要到运行时才炸。
   删完必须另外跑一遍：
   ```bash
   grep -rn 'await import(.*runtime\|require(.*runtime' --include="*.ts" server tests scripts
   ```
   我盘点依赖时正是在这里差点翻车：写的正则只匹配静态 `import {...} from`，
   `server/studio/` 下恰好全是静态的所以结论没错，`server/index.ts` 那处却被整个跳过。

   **指向 `runtime` 的动态 import 共 10 处**（静态 import 另有 10 处），
   删除时每一处都要单独决定是保留、搬迁，还是连同调用点一起删：

   | 位置 | 引用的符号 |
   |---|---|
   | `server/index.ts:16` | `liveRuns` |
   | `tests/unit.test.ts:8` | `packMemories` |
   | `tests/unit.test.ts:49` | `modelFor` |
   | `tests/unit.test.ts:105` | `checkLineage`, `MAX_AGENT_DEPTH` |
   | `tests/unit.test.ts:126` | `streamOptionsFor` |
   | `tests/unit.test.ts:213` | `searchMemories` |
   | `tests/studio-wiring.test.ts:25` | `liveRuns` |
   | `tests/studio-harness.test.ts:18` | `buildSystemPrompt` |
   | `tests/integration.test.ts:18` | `liveRuns`, `repairTranscript` |
   | `tests/studio-tools.test.ts:37` | `liveRuns` |

   `liveRuns` 出现 4 次最值得注意。
2. `npm test` —— 基线 268 passed / 0 failed / 2 skipped（2 skipped 需要 playwright）
3. 测试文件里引用旧符号的地方要一并处理：`tests/runtime-parity.test.ts` 整个文件的
   存在意义就是比对新旧两条路径，旧路径删除后它**应当整体删除**，而不是改到能过
