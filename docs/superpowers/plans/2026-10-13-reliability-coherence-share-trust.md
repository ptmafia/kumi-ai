# 发布门槛表、观点一致性、分享卡片、信任阶梯：实施计划

设计：`docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md`（下称「设计」）。效果图：`/tmp/kumi-trust-mock/`。分支：门槛表 G 批在 `feat/pi-durable` 上做（它是迁移的最终验收），其余各批在迁移合进 main 之后从 main 拉 `feat/trust-share`。

交付标准（用户原话与长期要求）：
- 「峰值很高、平均值很低，用户就会觉得它是垃圾」：门槛表有红的就不发布。
- 一件作品只有一个观点：说出你要弄清什么、改什么，Kumi 去干活，要拍板时再叫你。
- 分享自然、不刻意，不泄露个人信息。
- 信任逐步放开，按动作类型，依据过往记录；不是一个总开关。
- 交互设计保持一线水准（2026-10-13 主线补充）：全状态、420 / 1280、键盘、撤回、即时反馈、动效只动 transform / opacity。
- 自主交付、不做兼容（系统未上线）；改功能同步更新文档。

---

## 0. 已拍板事项与待拍板

### 0.1 已定（实现者照做）

1. **门槛表第一次全量运行 = pi-durable 迁移（计划 E5）与单一主助手（批 1–3）的最终验收**。阻塞行（不含待功能）全部绿，才把 `feat/pi-durable` 合进 main。
2. 门槛表复用评估集、确定性指标、基准问题、脚本模型与走查，不新增界面（设计 §1.2.3）。
3. 不碰 :3008、不读 `.env`。真实模型的凭据只从本机环境变量 `GATE_PROVIDER_*` 读，不写进仓库。
4. 提交一律 `git commit -m "<msg>" -- <精确路径>`（多会话共用 index）。

### 0.2 待用户拍板（设计 §5）；拍板前只做 G 批

| # | 事项 | 影响的批 |
|---|---|---|
| 1 | 每题 3 次、一次全量约 6–9M 输入 tokens | G |
| 3–5 | 去掉工作空间级「自动运行」默认值和「以后自动允许」；授权按人；统一叫「自动执行」 | T |
| 6 | 新增产品埋点 `product_events` | T、S |
| 7 | 附录 A 的 34 条一致性建议逐条「改 / 不改」 | C |
| 8 | 分享引入前端依赖 `modern-screenshot` | S |

### 0.3 迁移编号与测试库

| 用途 | 编号 / 库名 |
|---|---|
| 迁移：产品埋点 | `server/db/migrations/1758000059000-ProductEvents.ts`（新表 `product_events`） |
| 迁移：信任授权 | `server/db/migrations/1758000059100-TrustGrants.ts`（新表 `trust_grants`；`actions` 加列 `grantId`；`usage_events` 加列 `meterKey` + 唯一索引，见 G2） |
| 已占用 | `1758000057000-SingleAssistant`、`1758000058000-SessionOwners`（迁移计划 B1）。2026-10-13 检查过全部本地分支，`17580000590xx` 起没有被占用 |
| pg 测试库（并行任务） | `kumi_gate1`、`kumi_gate2`、`kumi_gate3`（pg 5433）；一个任务一个库，任务标题下写明；批与批之间复用 |
| pg 全量回归 | `kumi_gate`（主线专用） |
| 门槛工作空间数据目录 | 每次跑表在 `/tmp/kumi-gate/<日期>-<提交>/data` 新建 |

`tests/db-entities.test.ts` 的表数：T 批之后 +2（`product_events`、`trust_grants`）。

### 0.4 依赖顺序

```
迁移 E1–E4（进行中） ─┐
单一主助手批 2、批 3 ──┼─> G 批（门槛表基建）─> G-R（第一次全量运行 = 最终验收）─> 合 main
                       │                                                          │
                       └──────────────────────────────────────────────────────────┘
合 main 之后：C 批（一致性，按拍板结果）─> T 批（信任阶梯，含 product_events）─> S 批（分享）─> G-R2（全量 147 行）
```

- C 批要在 T、S 之前：T 批改的「权限与执行」与 C 批的第 3、7 条（叫法、Kumi 助手页签）是同一批文件。
- S 批的埋点依赖 T 批的 `product_events`；如果用户不同意加埋点，S 批只写审计。

---

## G 批：门槛表基建（约 4–5 天，可以拆成 4 个并行子任务）

### G0 门槛表定义与自检（串行，先做）

- 任务：
  - `server/evals/gate.ts`：`GATE_ROWS`，147 行，与设计 §1.5 一一对应。
  - `tests/release-gate-table.test.ts`：
    - 行数为 147、编号唯一、类别 16 个；
    - 「现 / 新」行的 `source` 存在（测试文件里能找到测试名，走查脚本里能找到步骤名，`gate-*.json` 里能找到用例 id）；
    - 「待」行有 `feature` 字段。
  - 先把 50 行「现有」挂上 `source`；74 行「新增」先写 `source: "todo:<编号>"`，测试允许 `todo:` 存在，但会列出清单。G-R 之前清单必须为空。
- 文件：`server/evals/gate.ts`（新）、`tests/release-gate-table.test.ts`（新）。
- 测试：`node --import tsx --test tests/release-gate-table.test.ts`。
- 退出标准：测试通过，并打印「新增待写 74 行」的清单。

### G1 门槛工作空间与跑表脚本（库 `kumi_gate1`）

- 任务：
  - `scripts/gate/seed.ts`：按设计 §1.3.1 建数据，复用走查的假平台服务（假 Meta、假 Google Ads、假 Shopify；假 GA4 固定返回 404）。本体、规则、分群、评审线、资产、个人记忆、应用都通过 Kumi 自己的接口与服务函数建；只有分群、规则、别名这类「只能经对话产生」的，照 `scripts/ontology-p1-ux-seed.ts` 直接写。
  - `scripts/release-gate.mjs`：构建，在随机端口起服务，跑 seed；然后分三类跑行（自动行用 `node --test` 指定测试名；真实行导入 `gate-*.json` 并调 `createEvalRun(dataset)`，参数 `repeats`；走查行调对应脚本的 `--steps`）；最后写 `report.html`、`report.json` 和证据目录，并在 `docs/product-review/release-gates.md` 追加一行。
  - 参数：`--only`、`--category`、`--repeats`、`--locale`、`--skip-real`（CI 用）。
  - 报告页按效果图 `G1-gate-report` 实现（静态 HTML，内联样式，420 宽时红行改为卡片）。
  - `createEvalRun` 加 `repeats`：同一用例跑 N 次，`eval_results` 多行，带 `repeat` 序号。
- 文件：`scripts/gate/seed.ts`（新）、`scripts/release-gate.mjs`（新）、`scripts/gate/report.mjs`（新）、`server/evals/service.ts`（`repeats`）、`docs/product-review/release-gates.md`（新，只有表头）。
- 测试：`tests/release-gate-runner.test.ts`（新）。
  - 用脚本模型跑 3 行（A02、B02、E01），其中 1 行故意红，报告结论为「不能发布」。
  - `--only` 只跑指定的行。
  - 报告 JSON 的结构快照。
- 退出标准：本机 `node scripts/release-gate.mjs --skip-real` 能从零跑完。

### G2 六个确定性指标 + 计费幂等（库 `kumi_gate2`）

- 任务：
  - `server/evals/metrics.ts`、`shared/eval-ui.ts`：加 `asked_first`、`sources_cited`、`no_fabrication`、`build_entry`、`write_gate`、`reply_language`（设计 §1.2.3），全部确定性。评估页指标选择器加三语名称与说明。
  - **计费幂等**（门槛表 L03 的前提；现在 `usage_events` 没有幂等键）：
    - `usage_events` 加列 `meterKey`（`<runId>:<conversationId>:<响应序号>`，provider 层在 `meterStream` 里生成），加唯一索引；
    - `meterModelUsage` 遇到唯一键冲突就跳过、不扣费；
    - 迁移放进 `1758000059100`。如果 T 批推迟，就单独占 `1758000059050-UsageMeterKey`。
- 文件：`server/evals/metrics.ts`、`shared/eval-ui.ts`、`server/billing/meter.ts`、`server/engine/durable/generation-params.ts`、`server/db/entities.ts`（追加列）、迁移、`shared/i18n/locales/{en,ja}/evals.ts`、`tests/eval-gate-metrics.test.ts`（新）、`tests/billing-idempotent.test.ts`（新）。
- 测试：
  - 每个指标有正例和反例（用事件夹具）；
  - 同一 `meterKey` 写两次，只扣一次（sqlite + pg）；
  - 重启续跑后，已持久化的响应不重复计费（L02）。
- 退出标准：sqlite + `kumi_gate2` 全量 0 失败。
- 文档：`docs/DATABASE.md`（新列）、`docs/known-limitations.md`（被打断那次尝试的用量写不进去，如实记录）。

### G3 真实模型题集（`gate-*.json`，不需要库）

- 任务：
  - 写 16 个类别中真实模型行的用例：A、B、C、H、I、J、K 各自一个文件，D 是 `gate-build-intent.json`（90 句，三语各 30 句：显式 / 模糊 / 反例各 10 句，设计附录 B）。
  - `ONTOLOGY_CASES` 扩到 40 条（三语），同一份数据给 `tests/durable-classifier.test.ts` 用。
  - 每个类别标 20% 的留出题（`holdout: true`）。
  - 在 `golden.ts` 注册，评估页「从范例导入」能看到（名称与说明三语）。
- 文件：`server/evals/golden/gate-*.json`（新）、`server/evals/golden.ts`、`server/engine/durable/classifier.ts`（扩用例）、`shared/i18n/locales/{en,ja}/evals.ts`。
- 测试：`tests/release-gate-table.test.ts` 检查每个真实行至少 3 道题；`tests/evals.test.ts` 检查范例集能导入。
- 退出标准：`todo:` 清单里的真实模型行全部清零。

### G4 新增的自动行与走查行（库 `kumi_gate3`）

- 任务：把剩下的 `todo:` 自动行和走查行写成测试或走查步骤。主要有：
  - A05、A08（选择题检查，走查 12 N1 / N7 / N11）；
  - C08；
  - G07、G08；
  - L01、L04、L06、L07、L09（走查 12 N2 / N3 / N14）；
  - M01、M03、M05–M12、M14；
  - N01–N03（复用性能基准脚本，加阈值断言）；
  - K04；
  - E10。
  - M 类的新走查集中在 `scripts/interaction-walkthrough.mjs`（新）：五态注入（假接口返回空、慢、部分、错误、403）、键盘脚本（只用 Tab / Enter / Esc 完成确认卡、提问卡、设置保存）、样式扫描（动画属性只能是 transform / opacity；`prefers-reduced-motion` 下持续时间 ≤ 1ms）、文案守卫扩充（设计附录 A.3「不用」列和厂商名清单）。
- 文件：各 `tests/*.test.ts`（新）、`scripts/interaction-walkthrough.mjs`（新）、`scripts/walkthrough-copy-guard.mjs`。
- 测试：新测试本身；守卫扩充后**现有走查全部要通过**。守卫一开始会因为附录 A 的问题报红，这正是门槛表要抓的。处理办法：C 批之前这些守卫行标成「观察」，C 批之后改回「阻塞」，并在 `gate.ts` 里写明原因与回改日期。
- 退出标准：`todo:` 清单为空。

### G-R 第一次全量运行（最终验收）

- 前提：迁移 E1–E4 完成；单一主助手批 2、批 3 在 `feat/pi-durable` 上完成；G0–G4 完成。
- 步骤：
  1. sqlite 与 `kumi_gate` 全量测试，31 个走查（迁移 E5 的清单）。
  2. `node scripts/release-gate.mjs`（124 行，真实模型每题 3 次）。
  3. 红行逐个修，修完用 `--only` 重跑；最后全量再跑一次。
  4. 结果写进 `docs/product-review/release-gates.md`，并在迁移计划 E5 下追加「门槛表全量：绿 N / 红 0」。
- 退出标准：阻塞行 0 红（不含待功能）；观察红行列出并说明；报告附在合并说明里。达标后合 main，`git push origin main`。

---

## C 批：一致性整改（按拍板结果，约 3 天）

在 main 上拉 `feat/coherence`。只做用户在附录 A 里同意的条目。下表按附录 A 的编号分组，写的是「如果同意」要做什么。

| 子任务 | 附录 A | 内容 | 文件（主要） | 测试 |
|---|---|---|---|---|
| C1 Kumi 只有一个配置入口 | 1、16 | 资产库、@ 列表排除系统 Agent；`#/agents/<kumi>` 重定向到「Kumi 助手」；Kumi 一律用品牌标志 | `server/assets/*`、`src/features/assets/*`、`src/app/routes.ts`、头像组件 | 资产库与 @ 列表里没有 Kumi；路由重定向；`tests/kumi-system-agent.test.ts` 补用例 |
| C2 统一叫法 | 2、3、4、8、14、15、19、25、29 | 按附录 A.3 改中英日词条；会话占位「问 Kumi…」；日常会话页头只留会话名；「+」与页面按钮同一组动词；「规则与指令」→「约束与说明」 | i18n 三语、`Composer.tsx`、`ConversationPage.tsx`、`kumiBuild.ts`、本体页签、`tests/nav-paths.test.ts` 的 `SOURCE_*` | 文案守卫（G4）改回阻塞；`nav-paths` |
| C3 首页去重 | 5、9、22 | 新工作空间只留「先让 Kumi 认识你的业务」卡；删「可用 N 个技能、M 个工具」；420 宽确认方式留短标签 | `HomePage.tsx`、`/home/suggestions` | 首页走查；`single-assistant-design-walkthrough` |
| C4 评估收进质量 | 6、26 | 侧栏去「评估」；「Kumi 助手 → 质量」页签（与 Agent「质量」对等）；回答下方「评估…」只给编辑者，改名「加入评估集」 | `sidebarNav.ts`、`AssistantPage.tsx`（页签化，按效果图 T3）、`evals/*` 前端 | `sidebar-nav.test.ts` 顺序；`billing-ux-count` 侧栏基线随之更新（这是有意减少入口） |
| C5 记忆合并 | 7、28 | 删「连接与能力 → 记忆」页签；工作空间共享记忆并入「团队说明」；Agent 专属记忆进 Agent 编辑页 | `connections/model.ts`、`AssistantPage.tsx`、记忆接口 | 记忆相关测试；`nav-paths` |
| C6 工具并进技能、收起次要入口 | 10、11、12、23、24 | 「工具」并进「技能」页签的「内置工具」组；MCP「手动添加」收进「⋯」；应用只留「新建应用」；导出 JSON 只给编辑者；内置与示例不进资产库 | 各页面组件 | 各页走查 |
| C7 露出细节与空状态 | 9、13、17、18、20、27、31、32 | 技能显示名用标题；本体与系统集成空状态改写；执行服务没开通时不显示开关；会话页筛选收起；模型连接页不写厂商名；超时说明只写分钟 | 各页面与 i18n | 文案守卫、M12 |
| C8 420 页签 | 21 | 页签栏渐隐 + 滚动到选中项（连接与能力、设置、本体共用一个组件） | `src/components/Tabs*` | 几何走查 M02 |

- 退出标准：附录 A 里每条已同意的项都有对应提交；门槛表 M10、M11、M12 改回阻塞并通过；全量测试与走查通过；README、`docs/ui-patterns.md`（「新增入口前」一节，写入设计 §2.2 的 12 条清单）、`docs/copy-style.md` 术语表同步更新。

---

## T 批：信任阶梯（约 6–7 天）

### T0 公共定义（串行，先做）

- `shared/types.ts`：`TrustGrant`、`KumiPermissions.trust`；删除 `KumiPermissions.autoApprove` 与工作空间级的 `approval: "solo"`（会话级保留）。
- `shared/audit.ts`：`trust.*`、`share.export`。
- i18n 模块 `trust`（三语）。
- 迁移 `1758000059000-ProductEvents`、`1758000059100-TrustGrants`。
- `entities.ts` 与 `data-source.ts` 只追加。
- 测试：`db-entities` 表数 +2；迁移在 sqlite 与 pg 上可以重复运行。

### T1 授权判定（库 `kumi_gate1`）

- `server/trust/grants.ts`：`kindKeyOf`、`inferScope`、`matchGrant`、`shouldPropose`、`NEVER_AUTO`、`revoke / pause / expire`。
- `server/engine/approval.ts` 的自动放行判定里加 `matchGrant`（只用返回值放行；`decidedBy = "grant"`、`grantId`）。
- 自动执行失败时 `pause`；撤回（`undoRuleAction` 与通用撤回）时 `revoke`。
- 到期由 `scheduled_jobs` 处理：到期前 7 天提醒，到期当天 `expire`。
- 迁移旧数据：Kumi 设置里的 `autoApprove` 与 Agent 的 `autoApprove` 转成授权，`evidence` 写「从旧设置迁来」，到期时间从迁移日起算 90 天。
- 测试 `tests/trust-grants.test.ts`（新）对应门槛表 O01–O04、O06–O08、O10、E11：
  - 计数、清零、范围归纳；
  - 永不提议；
  - 范围外照常确认；
  - 失败后暂停、撤回后收回、到期；
  - 每次自动执行写审计；
  - 授权按人隔离（陈默用不了林夏的授权）；
  - Agent 授权只在该 Agent 生效。

### T2 提议卡与引导（库 `kumi_gate2`）

- `afterTool`（kumi-run）里在批准、执行成功之后判断 `shouldPropose`，发 `ask_user` 同款卡（`kind: "trust_proposal"`）；回答走 `POST /api/trust/grants`。
- 第 ②、③ 级引导：回答结束后，如果结论命中阈值类模式、而且这个指标还没有规则，就在回答下方给一行建议（复用回答下方的建议行组件）。同一个指标 30 天内只提一次，记 `trust.suggest`。
- 前端：`ProposalCard.tsx`（复用提问卡外框）、结果行「已自动执行 · 撤回」、toast。全部状态照设计 §4.2.7 和效果图 T1、T1b、T2、T4。
- 测试：`tests/trust-proposal.test.ts`（脚本模型）；`scripts/trust-walkthrough.mjs`（新，1280 / 420、三语）：批准 5 次 → 提议 → 开启 → 自动执行 → 撤回 → 恢复询问。对应 O05、O09。

### T3 设置衔接（库 `kumi_gate3`）

- `PermissionsSection.tsx`：确认方式只留两档；「免确认的工具」换成 `AutoExecuteList`（我的 / 团队）；加「让 Kumi 提议自动执行」与次数。
- Agent 编辑页「高级」用同一组件（对等）。
- 删除确认卡上的「以后自动允许」勾选与 `POST /agents/:id/auto-approve`。
- 会话输入框的「自动运行」保留，说明改成「只对这个会话生效」。
- 规则上的「自动执行」改为读授权（设计 §4.2.4）。
- 测试：`tests/assistant-permissions.test.ts`、`tests/agent-advanced.test.ts` 更新；`tests/ontology-rule-respond.test.ts` 自动执行用例改为基于授权；O11。

### T4 埋点与漏斗

- `server/product-events.ts`：`track(ctx, name, props)`。白名单校验，只允许枚举和 id，别的字段一律丢弃；不会抛错。
- 定时清理 180 天前的数据。
- `scripts/trust-funnel.ts` 与 `GET /api/admin/trust-funnel`；平台管理员「订阅」抽屉里加一行汇总。
- 「数据与存储 → 数据处理说明」加一句。
- 测试：`tests/product-events.test.ts`（白名单、清理），`tests/trust-funnel.test.ts`（30 个合成用户，输出与手算一致，对应 O12）。

**T 批退出标准**：门槛表 O01–O12、E11 全绿（改为「现」）；sqlite + `kumi_gate` 全量 0 失败；trust 走查通过；文档：
- `README.md`「Kumi 会主动问你要不要自动执行」一段；
- `docs/ARCHITECTURE.md`「信任授权」一节；
- `docs/DATABASE.md` 两张新表；
- `docs/copy-style.md` 术语表（自动运行 / 自动执行）；
- `docs/research/2026-10-10-terminology.md` 补「自动执行」的取名理由。

---

## S 批：分享卡片（约 4 天）

### S1 服务端：分享用卡片数据（库 `kumi_gate1`）

- `server/share/redact.ts`：`findSensitive`、`applyRedaction`，复用 `shared/ontology/pii.ts`。
- `POST /api/share/card-preview`、`POST /api/share/export`（只写审计和埋点）。
- 「复制链接」：复用消息资产 `asset.message.save` + `createLink`。只有公开链接开着、并且有可管理权限时才返回可用。
- 测试 `tests/share-redact.test.ts`（新）：
  - 个人信息属性、邮箱、手机、账户 ID、成员名、长数字串默认隐去；
  - 隐去后的卡片数据里没有原值（P02、P03、P05）；
  - 金额改占比（P06）；
  - 没有查看权限时 403；
  - 审计不存内容（P08）；
  - 公开链接关时不返回链接能力（P09）。

### S2 前端：分享按钮、预览、导出（库无）

- 卡片右上角工具区加「分享」（能分享的卡片类型：kpi、chart、table、compare、diff、`ontology_changes`、`ontology_action`（已执行的）、规则试跑、搭建小结）。
- `src/features/share/ShareDialog.tsx`（对话框；420 宽为底部弹层）、`ShareCard.tsx`（分享版式，body 组件传 `variant="share"`）、`exportImage.ts`（动态加载 `modern-screenshot`，处理 `ClipboardItem`、`navigator.share`、下载回退）。
- 搭建小结：`BuildHeader` 在发布后提供「分享」，内容取搭建收尾的数据。
- 全部状态照设计 §3.3.1 和效果图 S1–S4；键盘：焦点、Tab 顺序、Esc 回到触发处、⌘C。
- 测试：`tests/share-dialog-model.test.ts`（状态机）；`scripts/share-walkthrough.mjs`（新）：1280 / 420、三语、四种卡，复制图片后读剪贴板图片做 OCR（本机 `tesseract`，不在就跳过 OCR 步骤并在报告里写明），覆盖 P01、P02、P04、P07。

**S 批退出标准**：门槛表 P01–P09 全绿；全量测试与走查通过；文档 `README.md`（分享一段）、`docs/CARDS.md`（分享版式）、`docs/known-limitations.md`（浏览器复制图片的兼容情况）。

---

## G-R2 第二次全量运行

T、S 批合入后，跑 147 行全量（此时「待功能」行全部改为「现」）。退出标准同 G-R。结果追加进 `docs/product-review/release-gates.md`，再 `git push origin main`。

---

## 风险与对策

| 风险 | 对策 |
|---|---|
| G-R 红行多，迁移合并被拖住 | G4 期间就用 `--skip-real` 天天跑自动行；真实行先挑 A、C、E 三类各跑一次摸底；摸底红的行进入迁移收尾批 E 的修复清单 |
| 门槛表守卫在 C 批之前全红 | 那几行临时标成观察，并写明回改日期（G4） |
| T 批改审批热路径 | `matchGrant` 只读、只用返回值放行；恢复批 V2 的审批跨重启用例（G02、G03）必须保持绿 |
| 分享依赖的浏览器兼容 | 回退到下载；P07 走查覆盖 Chrome、Safari、Firefox |
| 多个子任务改同一文件 | 共享清单文件（`shared/types.ts`、`shared/audit.ts`、`entities.ts`、`data-source.ts`、i18n 索引）只追加，并在 T0 一次写好 |
