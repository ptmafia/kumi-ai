# Ptengine 原生接入第 2 期验收结论（2026-11-23）

> 计划 [plans/2026-11-22-ptengine-native.md](../plans/2026-11-22-ptengine-native.md) Task 18；验收标准是设计 [2026-11-22-ptengine-native-design.md](2026-11-22-ptengine-native-design.md) §3.6 七条，按实现后的现状验：分析状态 15 种（不是计划写的 7 种）、区块配置写 page-analysis + 离线沙箱测量 + 出口自检门控、冲突接管 / 保留、热图深链（开关 `PTENGINE_HEATMAP_LINK`）、转化目标（usePageGoal）、本体「落地页区块」与数据包 v3、企划构成数字、AI 区块建议（口头采用）。真实环境要做的事在 [LAUNCH-CHECKLIST.md](../../LAUNCH-CHECKLIST.md) §7，其中「CP-14 待授权的测试环境写操作」一节汇总了第 1、2 期全部待授权项。

## 怎么验的

- **走查脚本** `scripts/native-p2-walkthrough.mjs`，可重复跑：`npm run build && node --import tsx scripts/native-p2-walkthrough.mjs`。两段，各自独立的临时 pg 库，跑完删：
  - **假后端**（默认）：本进程里起假 Cloudflare、假 DNS、假 Ptengine 后端、假对象存储；坐标测量用本地离线容器（`sandbox/local-executor` 的离线会话 = `--network none` 的 kumi-measure 镜像，真实 Chromium）。先在进程内按真实流程备数据，再起三个生产构建的 Kumi（`dist/server.js --production`，共享库与对象存储）：A、B 两个开关都开、坐标在离线容器里量；C 两个开关都关。
  - **真实账号**（`NATIVE_P2_REAL=1`，凭据先 `source ~/.kumi-ptengine-test.env`）：只登录与调只读接口。加 `NATIVE_P2_MODEL=1`（再 source `~/.kumi-test-model.env`）跑第 5 条真实模型。凭据只从环境变量读，脚本不打印、不落盘；截图前确认页面没有账号邮箱，日志与截图已逐个核对不含账号、密码、模型地址与 Key。
- **全程没有调用任何真实 Cloudflare 接口；对 Ptengine 测试环境零写操作（只有登录）。** 真实账号段 Kumi 的区块配置开关关着（状态 `computed`），「已写入」只记在 Kumi 自己的临时库里。
- **界面**：Chrome（Playwright）。发布页 1440 / 1024、编辑器 1440 / 1280，每张截图都做几何检查（无横向溢出、对话框在视口内、焦点不在视口外、无供应商名，英日不漏翻——用户自己的数据如页面名、企划内容不算）。截图在 `~/Downloads/kumi-mockups/ptengine-native/impl-t18/`（假后端 65 张 + 真实账号 9 张，`report.json` / `real-run.txt` / `real-model-run.txt`）。
- **结果**（假后端在 db80125a 的构建上跑；真实账号两段在 459d4736 的构建上跑，之后的提交只动了测试、发布页滚动方式与 4.0 入参解压，不碰第 1、5 条的路径）：假后端最终一轮 **168/168**（第 2 条 23、第 3 条 95、第 4 条 7、第 6 条 9、第 7 条 5、键盘 21、现状能力 8）；真实账号 **9/9**；真实模型那一轮 **22 项里 21 过**，没过的一项是脚本把手机端块名对错（PC 块名去对手机看板），改脚本后真实账号重跑 9/9，第 5 条那一轮的 12 项全过。

## 七条逐条结论

| # | 结论 | 验了什么 | 没验 / 留到上线前 |
|---|---|---|---|
| 1 测试账号真实页面的区块数字与 Ptengine 一致（PC、手机） | **通过**（与 Ptengine 落地页看板）；新页面在客户域名上真实可达是**上线前验收** | 只读导入 15 个档案，只读找到一页 PC 13 块 / 手机 16 块都有配置和数据的页面；Kumi 建一页对到同一地址，取 2026-10-25–11-23 同一日期范围：<br>• Kumi `/block-metrics` 与 Ptengine 落地页看板的区块表（x 应用 `LandingPageDashboardPage` → `compositeQuery landingPageBlocks`，与 data-query `page_block_metrics` 同一个处理器）逐块比对**曝光、曝光率、平均停留、流失、流失率**，PC 13 块、手机 13 块全部一致（整数相等、比率差 ≤ 1e-4、停留差 ≤ 1ms）<br>• 编辑器数据层每条上的曝光率与接口一致（PC、手机各 13 条） | ① 没在浏览器里打开 Ptengine 前端看板界面本身（比的是那个界面调用的同一个只读接口）。② **旧版热图叠加层**的区块表（insight 应用 `listPageAnalysisBlockMetricsReport`，ES 管线）与看板口径不一致：探测时一页曝光完全一致、平均停留不同（叠加层整秒），本页叠加层的曝光只有看板的零头（91 vs 18544）——是 Ptengine 两条管线之间的问题，已提 PQ-28，热图深链打开前（CP-14 第 3 项）在真实叠加层上再对一次。③ 新发布页面在真实客户域名上被采集、在 BLOCK_DATA_DELAY_MIN 内出数：依赖上线前的真实 SaaS 区 |
| 2 改版再发布后区块配置整份更新、无旧块、新块「还没有数据」 | **通过（假后端）**；测试环境真写**未验，待授权（CP-14）** | • 第 1 版：PC / 手机各一份配置、6 块、选择器都是 `[data-pt-block="<块 id>"]`<br>• 改版（删一块、加一块）再发布：整份换成新版 6 块、旧块不在、每设备仍只一份；写入前先冻结第 1 版数据<br>• 新块 isNew / no_data，编辑器写「这一版新加，还没有数据」（三语、两宽都完整显示——走查修好的截断）；样本不足 low_sample<br>• 换路径：旧地址上 Kumi 的块删掉、新地址整份写入<br>• Ptengine 暂时 502：中途不落最终状态，退避后写完；一直拒绝保存：连续几次后才落 failed · SAVE_REJECTED<br>• 冲突：两个设备都先检查、一份不写；「保留」记在服务端、再发布也不写；「接管」（全键盘：Tab → Enter → 危险确认框 → 接管并覆盖）后整份覆盖、审计一条<br>• 开关关着：状态 computed、快照进对象存储、对 Ptengine 零区块配置调用<br>• 出口自检：离线容器里四条出口（https、直连 IP、UDP 53、元数据）都挡住才通过，结果进库、B 读到 A 测的那一份 | 在 Ptengine 测试环境真实发布 / 改版 / 换路径各一次、核对 Ptengine 区块分析里的块与坐标：写操作，见下文「需要授权」第 2 项 |
| 3 分析状态都真实触发、给对的按钮 | **通过** | 15 种状态全部在发布页「Ptengine 分析」区真实出现（1440 / 1024 各一遍）：not_published、kumi_address、domain_issue、no_profile、no_access（成员身份）、reconnect（假后端令牌失效后真实走到）、awaiting_registration、v5_not_enabled、blocks_pending、blocks_waiting_ptengine（开关关着的实例 C）、blocks_conflict、blocks_denied（编辑者对档案只有 view 时发布，原因 profile_edit）、blocks_failed、collecting、ready。每种：界面状态与接口一致，接口里能做的动作都有按钮，不能做的写明找谁（「请 owner 把这个档案共享给你」），不截断。英日两语：就绪、未开通、冲突、等待登记 × 两宽 | 「域名出问题」是把域名状态改成 attention（改库）造的：怎么进 attention 是第 1 期验过的事，这里只验分析区的推导与按钮 |
| 4 伪造 sid 被拒；只有对档案有 view 的人能看数据 | **通过** | • 区块数据接口带 `sid` / `profile_id` 一律 400<br>• 代理：经英国站调 data-query 时正文 profile_id 写别的站点 403；GraphQL 变量 sid 写别的站点 403；都没发给 Ptengine<br>• 看不到档案的成员：level none、fallback no_access、不问 Ptengine；对档案有 view 的编辑者拿到同一份区块数据；看不到页面 404<br>• 对档案只有 view：不能接管（403）、不能用自己的权限重写（403），零写入<br>• 热图深链（长期分享链接）只有页面 view 的人拿不到（403） | — |
| 5 真实模型在真实数据上给有证据的建议，采用后可撤回 | **通过** | 真实测试账号的页面 + 真实模型（claude-sonnet-5-5）：数据层开着时输入框上方有「根据区块数据给建议」→ 27 秒出建议卡（证据「第 2 块「home-news」流失率 23%，全页平均 7.2%」「第 3 块曝光率 43%」，改动「把 home-best-sellers 移到 home-news 前」）→ 交建议不改页面 → 看改动不写草稿 → 采用 = 一笔修订（标签「区块数据建议：…（依据：…）」、source ai、origin lpbs:）、不自动发布 → 撤回：草稿回到采用前、历史多一笔「撤回：…」、卡上「已撤回，可以再采用」→ 口头「按第 1 条改」由 AI 采用同一条（修订同样带来源与依据）→ 再撤回，草稿回到最初 | 只跑了 1 次，这次模型只给了 1 条建议（卡片允许 1–3 条）；Task 16 的 2 次基线 / 修后对照另见 task-16 报告 |
| 6 企划构成的数字与编辑器一致 | **通过** | 企划交接在第 2 版发布前记下（段落进区块清单），`/plans/:id/section-metrics` 每段（6 段，手机，同一日期范围）的曝光率 / 平均停留 / 状态与编辑器区块数据逐块相同；界面上键盘聚焦构成旁的数字 → Enter → 编辑器数据层定位到同一块、数字一致；三语 × 1440 / 1024 截图 | — |
| 7 多节点：区块配置写入可恢复，缓存跨节点失效 | **通过** | 两个生产实例手动复现：<br>• A 上发布（不等区块配置）→ 写到问 Ptengine 那一步（Ptengine 卡住）时 kill -9 认领任务的实例 → 另一个实例回收过期认领接着写完（54 秒）：PC + 手机各一份、3 块、真实 Chromium 量出的坐标从上往下不重叠、没有重复建配置<br>• 缓存：A、B 各取一次后再取都命中缓存、不问 Ptengine；A 刷新拿到新数后 B 经跨节点通道丢掉缓存，下一次只重取一次、拿到同一个新数<br>`*-cluster` 测试在全量 test:pg 里跑（见下文） | — |

### 现状能力（一并验收，全部通过）

- 本体：Ptengine 数据包 v3 带「落地页区块」（landing_page_block）；发布页「这页在本体里」写「区块指标：已接上 6 个区块」。
- 就绪时三项数字（访客 2,910 等）、转化目标默认「Kumi 表单提交」（档案里 kumi_form_submit 那个目标）。
- 热图深链：开关关着 409 并给「在 Ptengine 打开」；开着时「打开热图」是 PC / 手机两项的菜单，所有者拿到 `<页面地址>?ptengine_heatmap_token=…&pt_sid=…`，假后端存了这页、手机的配置。
- 编辑器数据层键盘：按 D 打开、读屏读「区块 3（中段 · ¥99 试用） · 曝光率 61%，平均停留 4 秒，流失率 24%…」、Tab 到数据条有焦点环、Esc 关闭并去掉 `/edit/data`（三语、两宽）。
- 搭建模式首轮工具 ≤ 40（`tests/build-modes-first-round.test.ts`）、模型流空闲保护（`tests/stream-idle-timeout.test.ts`）在全量测试里。

## 走查与全量测试发现并修好的问题

| 提交 | 问题 | 修法 |
|---|---|---|
| `17aaaa83` | `npm run lint` 失败：`shared/run-error.ts`（4c9beda5 模型流空闲超时）新增的 `/stream idle timeout/` 按英文措辞匹配，超出 i18n-ignore 基线（13 → 14） | 这串是 Kumi 自己的看门狗写的固定标记：`STREAM_IDLE_ERROR` 共享常量，stream-pace 与 runErrorView 共用、按包含判断；不放宽基线 |
| `459d4736` | 编辑器数据层：日文 1280 宽下新加区块的说明「この版で追加。まだデータがありません」被截成「まだデータがあ…」 | 高的条放两行，矮的条仍一行截断（悬停浮层有全文）；走查对三语两宽断言不截断 |
| `db80125a` ① | 全量 npm test：`asset-icon` 没跟上 Task 19 新增的资产类型 ab_test | 测试补上（图标 SquareSplitHorizontal，与其它类型互不相同） |
| `db80125a` ② | 全量 npm test：发布页被发布前检查挡住时滚到检查区写死 `behavior: "smooth"`（Task 14），减少动态时也平滑滚动（gate-motion M09） | 改用 `scrollMotion()` |
| `db80125a` ③ | 全量 npm test：体验记录 4.0 入参的 gzip 解压（Task 21 `engage/wire.ts`）直接调 `gunzipSync`，违反「服务端解压都走 safe-zip」 | `safe-zip.ts` 新增 `safeGunzip(bytes, maxBytes)`，wire.ts 改用，上限仍 2MB |

走查脚本自身的问题（调度时钟、成员可见范围、登录限流、状态顺序等）在脚本里改，不算产品问题，过程见 SDD 账本 task-18 报告。

## 需要用户授权（CP-14）

第 1、2 期全部待授权项汇总在 LAUNCH-CHECKLIST §7「CP-14 待授权的测试环境写操作」。第 2 期两项：

- **写区块配置**（第 2 条、开关 `PTENGINE_BLOCK_CONFIG_WRITE`）：
  - **做什么**：用一个测试档案、一个测试页面，在测试环境发布一次（建 PC / 手机两份 page-analysis 配置并写区块）、改版再发布一次（整份覆盖）、换路径一次（旧地址删 Kumi 的块），需要时接管一次已有配置；到 Ptengine 区块分析核对块名、坐标（PC、手机各一次）。
  - **影响范围**：只动这个测试档案里这一两个测试地址的区块配置（`page_config_index` / `page_block_config`），不动别的地址、不动元素配置。
- **生成一次页面级热图链接**（开关 `PTENGINE_HEATMAP_LINK`）：
  - **做什么**：对一个有数据的测试页面调一次 `setHeatMapWithToken`（Kumi「打开热图」），浏览器打开回来的链接，核对叠加层、区域前缀、日期、设备，并把叠加层上的区块数字与 Kumi 对一遍（PQ-28）。
  - **影响范围**：往 `heatmap_config_data_cache` 加一行，不改档案设置；生成的是长期有效的分享链接，目前无法作废（PQ-27）。

第 1 期的「测试档案加一个主域验证 profilesByPermission 同步」仍待授权，见第 1 期验收。

## 全量测试

在只含已提交内容的干净检出里跑（`git worktree add --detach`，主工作区有第 3 期 Task 22 的未提交改动），机器负载敏感，全部串行。

- `npm run check`、`npm run lint`：通过（lint 修了 `17aaaa83`）。`npm run build`：通过（db80125a）。
- `npm test`（sqlite）：459d4736 上 8324 项，通过 8295、失败 3、跳过 26；3 项失败都与本分支有关（上表 db80125a ①②③），修后所在文件重跑 28/28。**db80125a 上重跑：8332 项，通过 8306、失败 0、跳过 26。**
- `npm run test:pg`（db80125a）：独立库 `kumi_t18pg`，按文件分 10 组串行跑、每组重建库，用完已删。**合计 8312 项通过、0 失败、跳过 20**（sqlite 专属与 MCP 分支专属）。`*-cluster` 测试都在里面且通过，其中第 2 期的两条：`landing-pages-blocks-cluster`「job resumes on other node」（真实离线测量容器）、`landing-pages-block-metrics-cluster`「cache shared and invalidated across nodes」。
- 跳过的 26 项（sqlite）同第 1 期：pg 专属、没配 Stripe 测试密钥、MCP 分支专属等。
