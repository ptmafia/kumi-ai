# 企划、图片与设计规范资产、发布与编辑补齐 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Kumi 里补齐企划（第三个官方模块）、图片与设计规范资产、落地页的 SEO 与分享、出图、导入网页、代码继承与字体——每项按 Ptengine 的完整行为实现，且全部是已有机制的实例。

**Architecture:** 企划 = 官方模块注册表一条 + `ModuleAdapter`；图片与字体 = `file` 资产；设计规范 = 新资产类型（明细表 + 通用版本）；SEO = 落地页 settings 随版本快照；出图 = 模型连接的能力位 + `generateImages()`；联网 = `web_search`/`web_fetch` 两个工具；文件夹代码 = 文件夹资产数据 + 页面 settings。

**Tech Stack:** 同主仓库（Node 22 / node:http / typeorm sqlite+pg / typebox / React 19 + Vite + Tailwind token / `@ptengine/lp-editor{,-core}` + jsdom / esbuild）。

**Spec:** `docs/superpowers/specs/2026-11-19-plan-and-assets-design.md`（§10 的五项补定优先于前文）。

## Global Constraints

- 工作树 `~/Downloads/kumi-plan`，分支 `feat/plan-and-assets`。提交 `git commit -m "…" -- <精确文件路径…>`，新文件先 `git add <路径>` 同一条命令链；不用目录 pathspec、不 `git add -A` / stash / reset。结尾 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- **不新增平行机制**：新功能必须挂在设计 §1 表里指定的已有机制上；需要偏离时停下报告。
- **完整行为**：按设计各节「完整行为」与参照源码实现全部状态、空态、错误、权限；不按静态稿的简化程度验收。
- 数据库 sqlite + pg；新表 / 列用新迁移文件（时间戳 > 1758000080400），登记 `server/db/data-source.ts`，`tests/db-entities.test.ts` 同步。
- 文案 `t()` / `msg` + `translate`，英日译文；提示词与正则按 `scripts/lint-i18n-ignore.mjs` 注释；`npm run lint`、`tests/i18n*.test.ts`、`tests/design-lint.test.ts` 通过。设计规则：只用 token 与 `src/components/ui/*`、`<h1>` 只经 PageHeader、iframe 只用 AssetFrame/AppFrame（lp-editor 包自建帧除外）、危险操作 ConfirmDialog。
- 用户可见处不写供应商名。外部取数一律 `safeFetch`。
- 每个任务结束：`npm run check` 通过；本任务新增 / 改动的测试在 sqlite 与 pg 上通过（pg：`TEST_DB=pg DB_SMOKE=1 …`，逐文件跑）；涉及界面的任务做浏览器走查（独立端口与 DATA_DIR、`DATABASE_URL` 指向 pg 里单独的走查库，按自己启动的 PID 停服务，**不按端口杀进程，不碰 3008**），1440 与 1024（编辑器 1440 与 1280）截图并核对遮挡。
- 新接口在 `docs/API.md` 写一行；模型可见提示词变化不能突破 `tests/` 里的提示词预算测试。

## Review Focus

1. **图片读权限**：分享给同事的落地页 / 企划，同事能看到页面里的图（引用即可读），但不能从图片地址越权读到别人私有资产。→ Task 2 测试 `image readable via referencing asset only`。
2. **企划 AI 改动与手改竞态**：沿用 draftRev 条件写；`module_edit` 旧 baseRev 拒收。→ Task 8 测试 `plan stale baseRev rejected`。
3. **完整性校验不放过占位语**：诉求里出现「待补充 / 推测 / TBD」等视为缺项，工具结果列出。→ Task 8 测试 `placeholder text counts as missing`。
4. **文件夹代码影响别人已发布页面**：无编辑权不能保存；影响他人页面需确认；审计。→ Task 13 测试 `folder code requires edit and audits`。
5. **导入 ZIP 的路径穿越与压缩炸弹**：拒绝且不落盘。→ Task 14 测试 `zip traversal and bomb rejected`。

---

### Task 1: 模块注册表去硬编码 + 新资产类型与表的地基

**Files:** `shared/modules/registry.ts`、`server/modules/tools.ts`、`server/modules/settings.ts`、`shared/types.ts`、`shared/assistant.ts`、`shared/build-tools.ts`、`shared/builtin-skills.ts`、`server/engine/build-modes.ts`、`server/assets/codecs.ts`、`server/assets/repo.ts`、`server/assets/hooks.ts`、`src/features/assets/assetIcon.ts`、`src/features/assets/library.ts`、`src/app/assetRoute.ts`、`src/app/routes.ts`、`server/db/entities.ts`、新迁移、`server/db/data-source.ts`
**Produces:**
- 注册表条目新增字段 `editorFlag`、`url(id): string`、`toolLabel`（中文原文）；`ModuleId` 加 `"plan"`；工具层、搭建模式 flags、BUILD_TOOL_KINDS、标签、URL 全部从注册表派生（表单 / 落地页行为不变）。
- 资产类型 `plan`（业务表 `plans`，明细 null，FOLDERABLE / TRASHABLE，彻底删除清 `plans`、`module_revisions`、引用）与 `design_spec`（明细表 `asset_design_specs`，进 VERSIONED_KINDS，FOLDERABLE / TRASHABLE）。
- 表：`plans(id, workspaceId, draft, draftRev, stage, updatedAt)`、`plan_versions(planId, version, draft, note, createdBy, createdAt)`、`asset_design_specs(id, data, status, error, updatedAt)`、`module_media` 加 `fileAssetId` 列。
- 路由：`#/plans`、`#/plans/new`、`#/plans/:id/:step?`（占位页，后续任务替换）；资产图标与标签（企划、设计规范）。
- [ ] 测试：`registry drives tools and build modes`（三模块开关各自控制工具与搭建入口；关掉 plan 后 plan 工具不出现）、`plan and design_spec assets purge clean`、db-entities 表数
- [ ] 实现 → 通过（sqlite + pg）→ 提交

### Task 2: 图片 = file 资产（服务端）

**Files:** `server/landing-pages/media.ts`（改为调用通用图片服务）、新建 `server/images/service.ts`、`server/images/api.ts`、`server/images/convert.ts`、`server/engine/complete.ts`（图片输入）、`shared/images.ts`（地址与 mime 规则）、`server/landing-pages/{compile,hosting,exports,figma,service,adapter}.ts`、`shared/landing-pages/source.ts`、`server/engine/retention.ts`、迁移脚本（`module_media` → 图片资产）
**Produces:**
- `storeImage(ctx, {bytes|url, origin, ownerAssetId?, name?}) → {assetId, sha, ext, width, height}`（按 §10-2：同一用户同 sha 复用其资产；服务端来源按设计 §3 转 WebP，纯 wasm 编码库或保留原格式）；`imageUrl(assetId, sha, ext)` = `/api/files/<assetId>/<sha>.<ext>`；`GET /api/files/:assetId/:file`（读权限 = 能看该图片资产或能看任一引用它的资产；`Cache-Control`、正确 mime、nosniff）。
- 引用表：`module_media(ownerAssetId, sha256, fileAssetId)`；保存草稿 / AI 改动 / 发布时按源重算引用；retention 不变。
- `completeOnce` 接受 `user: string | ContentPart[]`（图片部分 `{type:"image", data, mimeType}`），模型不支持图片输入时去掉图片并在结果里标记。
- `describeImage(ctx, assetId)`：AI 写替代文字（completeOnce + 图片），上传后后台写入 summary.alt。
- 发布改写：`img/<sha>.<ext>` 不变；缺 alt 的 img 用资产 alt 补。
- 迁移：旧 `module_media` 行生成图片资产并回填 `fileAssetId`、改写草稿里的旧地址。
- [ ] 测试：`image readable via referencing asset only`、`same user same sha reuses asset, other user gets own`、`external and figma images become image assets with origin`、`migration rewrites old media urls`、`alt filled on publish`
- [ ] 实现 → 通过 → 提交

### Task 3: 图片界面——资产库图片视图、详情、回收站、统一选图器

**Files:** `src/features/images/*`（`ImageLibraryPage.tsx`、`ImageDetailDrawer.tsx`、`ImagePicker.tsx`、`uploadPipeline.ts`、`optimize.worker.ts`）、资产库接入、落地页编辑器换图 / MediaDialog、表单图片题、落地页发布页（分享图 / 图标位）
**Produces:** 浏览器端压缩管线（设计 §3 规则，Worker + 回退，并发压缩 2 / 上传 4，可取消）；资产库「图片」视图（网格、搜索、来源筛选、按引用分组 / 平铺、全屏预览、复制地址、删除被引用时列出引用并可跳转、回收站恢复 / 彻底删除）；详情抽屉（尺寸、压缩前后、替代文字可改、标签、可见范围、被谁用着、整体替换＝所有引用一起换）；`<ImagePicker>`（选现有 / 上传 / 粘贴地址 / 生成〔Task 6 接上〕），所有选图入口改用它。
- [ ] 测试（纯函数）：压缩决策表（gif 原样、超大拒绝、转 webp 规则）、引用分组、替换影响清单
- [ ] 实现 → 通过 → 走查（上传、复用、替换、回收站、在编辑器换图）→ 提交

### Task 3B: 大内容放对象存储（用户追加，设计 §11）

**Files:** 新建 `server/blobs/{store,fs,s3,cache}.ts`、`server/engine/assets.ts`（storeAssetBytes 改走 blob 层）、`server/engine/retention.ts`、落地页 / 表单 / 组件 / 修订 / HTML 资产 / 通用版本快照 / 技能正文 / 本体定义与版本的读写处、新迁移（加 `…Sha` 列、搬数据、删旧列）、`server/runtime.ts` 与事件写入处（超阈值载荷转存）、`.env.example`、`docs/DATABASE.md`、`docs/DEPLOY.md`
**Produces:** `putBlob(ws, bytes|string) → {sha, size}`、`getBlob(ws, sha) → Buffer`（缓存）、`hasBlob`；驱动 fs / s3（S3 兼容签名，轻量依赖、钉精确版本）；所有大字段改存哈希；事件载荷超阈值转存（读时透明还原）。
- [ ] 测试：`blob store fs and s3 (fake s3) roundtrip and dedupe`、`draft and versions stored as blobs not columns`、`migration moves existing content idempotently`（sqlite + pg）、`retention collects unreferenced blobs`、`large event payload offloaded and restored`；稳定性：同一组运行用例改前改后对比
- [ ] 分步提交：① blob 层 + 文件字节 + 应用包；② 模块内容（落地页、表单、组件、修订）；③ 其余资产（HTML 资产、通用版本快照、技能正文、MCP 工具清单、评测结果超阈值）；④ 核心路径（本体定义与版本、对话引擎与动作结果超阈值载荷）——范围以设计 §12 盘点表为准——④ 先跑稳定性对比
- [ ] 实现 → 通过 → 提交

### Task 3C: 多节点就绪（用户追加，设计 §13）

**Files:** 新建 `server/cluster/{ratelimit,invalidate}.ts`（共享限流、跨节点失效通道：pg LISTEN/NOTIFY + sqlite 进程内）、`server/forms/public.ts`、`server/landing-pages/{hosting,beacon,ontology}.ts`、`server/forms/ontology.ts`、`server/mcp-server/*` 限流处、本体实时缓存失效处、`server/config.ts`（多节点启动校验：对象存储、加密密钥与实例 id 来自环境变量）、`tests/helpers/`（双实例启动助手）、`docs/DEPLOY.md`
**Produces:** 按角色部署 `KUMI_ROLES=web,worker,public`（默认 all；节点只起自己角色的路由与后台循环）；重计算（编译、图片转换、字体子集化、导入解析）走任务表由 worker 认领（沿用已有认领 / 租约）；`rateLimit(key, limit, windowMs) → {ok, retryAfter}`（跨节点共享）、`invalidate(channel, key)` / `onInvalidate(channel, fn)`；设计 §13 表里每一处按「改为」落地；双实例测试助手。
- [ ] 测试（双实例、pg + 假对象存储）：`unpublish on B stops serving on A immediately`、`image uploaded on A readable on B`、`anonymous submit limit shared across nodes`、`daily stats survive restart`、`multi-node startup requires env key and blob store`、`roles start only their routes and loops`、`heavy job runs on worker node and result visible on web node`
- [ ] 实现 → 通过（pg 必跑）→ 提交

### Task 4: SEO 与分享 + 页面体检

**Files:** `shared/landing-pages/api.ts`（settings 字段）、`server/landing-pages/{service,compile,seo,audit}.ts`、`src/features/landing-pages/publish/{SeoSection,ShareCard,SerpPreview,AiCheck,PageAudit}.tsx`
**Produces:** 设计 §2 全部：字段、随版本快照、计分与阻止、「AI 按页面内容写」（一笔可撤回设置改动）、AI 体检（SEO / GEO，按 HTML 哈希判过时、单项重跑）、一键优化（发布时注入的修补 + 插入 FAQ 走 module_edit）、页面体检、搜索 / 分享预览、图标默认取设计规范 Logo、`finalizeHtml` 注入。
- [ ] 测试：`title missing blocks publish`、`seo snapshot follows version`、`head injection escapes and absolutizes og image`、`audit groups external requests`、`ai check stale by html hash`（替身模型）
- [ ] 实现 → 通过 → 走查 → 提交

### Task 5: 设计规范资产

**Files:** `shared/design-spec/{schema,theme}.ts`（主题映射纯函数，前后端共用）、`server/design-spec/{service,api,parse}.ts`、`src/features/design-spec/*`、落地页新建 / 编辑器「套用设计规范」、表单外观「用设计规范」、企划新建（Task 9 用）
**Produces:** 设计 §4 全部：资产 CRUD 与版本、页面四节 + 语气与禁用 + donts 可编辑、归一与保存规则、URL / PDF / 图片解析（safeFetch + jsdom 统计 + completeOnce，状态流转与失败重试）、主题映射（brand-N、primary、accent、字体声明 / 绑定 / 未命中）、套用为一笔可撤回事务、页面记住所用规范并提示「套用最新」。
- [ ] 测试：`allocation must sum to 100`、`theme mapping order dedupe and accent`、`reapply idempotent`、`parse picks hex only from candidates`（替身模型 + 固定 HTML/CSS 夹具）、`parse failure retry`
- [ ] 实现 → 通过 → 走查 → 提交

### Task 6: 出图能力 + 快捷编辑出图

**Files:** `server/store.ts`（provider schema 能力位）、连接设置界面、`server/engine/images-gen.ts`、`server/images/api.ts`（生成接口）、`src/features/landing-pages/editor/quick-image/*`、`ImagePicker` 的「生成」页签、分享图「用首屏生成」
**Produces:** provider 能力位「能出图」+ 出图模型名；`generateImages()`（主路径 images 接口、参考图 / 商品图保真规则、比例、count ≤3、超时、计量与积分闸、结果入图片资产 origin=ai）；编辑器快捷出图（设计 §6 全部交互）；无能力时的说明与去设置的链接。
- [ ] 测试：`generate stores assets and meters`（假 images 服务）、`no capability explains`、`product image fidelity prompt appended`、`aspect nearest`
- [ ] 实现 → 通过 → 走查（假服务）→ 提交

### Task 7: 联网调研工具

**Files:** `server/engine/web-tools.ts`、`server/modules/tools.ts`（挂载到 plan 搭建会话）
**Produces:** `web_search {query, lang?}`（DuckDuckGo HTML，限流时 Bing；≤8 条 `{title,url,snippet}`）与 `web_fetch {url}`（safeFetch + jsdom：title、description、可见正文 ≤10000 字、≤100 链接）；只在 plan 搭建会话挂载；失败如实返回。
- [ ] 测试：`search parses ddg and falls back`（假响应）、`fetch extracts visible text and blocks private`、`tools only in plan build`
- [ ] 实现 → 通过 → 提交

### Task 8: 企划服务端（适配器、校验、一次性能力、技能）

**Files:** `shared/plans/{schema,completeness,ops,outdated}.ts`、`server/plans/{service,api,adapter,oneshot,sim}.ts`、`server/engine/builtin-skills/{plan-requirements,plan-outline,plan-wireframe}/**`（含方法预设中英日、文案规则、类型参考）、`server/engine/build-modes.ts`（plan 模式提示词）
**Produces:** 设计 §5.1–5.2 全部：草稿与 draftRev 条件写、版本、`ModuleAdapter`（change = 一幕对象序列，按 mastra 对象协议应用；完整性校验与占位语；线框 HTML 用 core 校验 + 服务端生成公共骨架）、已过时判定、REST 一次性能力（文案批次与分类、单卡 / 单栏修改、查证来源含构成比例计算、改写、模拟用户默认 / 严格）、技能搬运并按 Kumi 改写（本体引用、资产引用、语言政策中英日）。
- [ ] 测试：`plan stale baseRev rejected`、`placeholder text counts as missing`、`requirements object protocol applies and resets`、`outline insert replace delete`、`wireframe section validated by core`、`outdated only on core copy or brief change`、`explain-source composition by chars`、`sim stance strict format`（替身）、技能清单含三份技能与预设
- [ ] 实现 → 通过 → 提交

### Task 9: 企划界面（一）：列表、新建、诉求设计

**Files:** `src/features/plans/{PlansListPage,PlanNewPage,PlanShell,api}.tsx`、`src/features/plans/requirements/*`
**Produces:** 设计 §5.3 新建与诉求设计全部（三种起点、本体槽位挑选与背景带入、附件与设计规范与语言、三大部分卡片、行内编辑、单卡 / 单栏 AI 修改、查证来源对话框、文案三区与批次、AI 面板复用 `AiPanel`、已过时提示）。
- [ ] 测试（纯函数）：槽位句子拼装、文案三区状态机、来源构成环形数据
- [ ] 实现 → 通过 → 走查（假模型跑完诉求）→ 提交

### Task 10: 企划界面（二）：构成、线框、模拟用户、导出、版本

**Files:** `src/features/plans/outline/*`、`src/features/plans/wireframe/*`、`src/features/plans/sim/*`
**Produces:** 设计 §5.3 构成与线框全部（看板交互、单块重新生成、整体重新生成后的差异审阅、偏好面板、受众分析、线框画布与点选工具条、生成配图〔Task 6〕、整体重新生成、撤销重做、全屏、左栏联动、模拟用户页签、导出 HTML / CSV、版本）。
- [ ] 测试（纯函数）：差异审阅的接受 / 拒绝合并、偏好校验、导出 CSV
- [ ] 实现 → 通过 → 走查 → 提交

### Task 11: 企划交接到页面

**Files:** `server/plans/handoff.ts`、`src/features/plans/HandoffDialog.tsx`、落地页发布页 / 编辑器「来自企划」与差异带入、表单建题
**Produces:** 设计 §5.3 交接全部：落地页（线框 → v4 + 套规范；无线框按构成生成）、两个版本、表单；`planId + planRev` 记录；页面侧「来自企划」与变化提示、差异带到页面（AI 面板输入框预填，不自动发送）；一份企划多次交接。
- [ ] 测试：`handoff creates editable v4 page with theme`、`two versions use two core copies`、`form from plan uses persona and goal`、`plan change detected on page`
- [ ] 实现 → 通过 → 走查 → 提交

### Task 12: 字体

**Files:** `src/features/landing-pages/editor/fonts/*`、`server/fonts/{service,subset}.ts`、Google 目录快照生成脚本与产物、发布编译
**Produces:** 设计 §7 字体全部（上传解析预览与授权提示、字体 = file 资产、发布时子集化〔纯 wasm〕、Google 目录选择器、缺字体检测与自动解析、批量替换）；托管与发布产物带字体文件。
- [ ] 测试：`subset keeps used glyphs`、`missing detection union excludes generic`、`replace sets landing weight per L4`
- [ ] 实现 → 通过 → 走查 → 提交

### Task 13: 代码继承与页面代码

**Files:** `server/landing-pages/{scripts,hosting,publish}.ts`、文件夹设置界面、编辑器「代码」分区、托管 CSP
**Produces:** 设计 §7 代码继承全部 + §10-4 权限与确认与审计；Kumi 托管出页时注入、边缘自动重新部署（上限 200、截断可继续）。
- [ ] 测试：`folder code requires edit and audits`、`inheritance accumulates root to leaf and page disable`、`gtm id validated and expanded`、`head code cannot close head`、`hosted page injects without republish`
- [ ] 实现 → 通过 → 走查 → 提交

### Task 14: 导入网页

**Files:** `server/landing-pages/import.ts`、导入审阅界面、落地页搭建会话工具 `import_page`
**Produces:** 设计 §7 导入全部：HTML 预检 / ZIP / 网址、解包安全、图片入资产、第三方脚本识别、审阅页、Agent 按 v4 重建、保留脚本进页面代码、还原风险进页面检查。
- [ ] 测试：`zip traversal and bomb rejected`、`html sniff`、`third-party scripts classified`、`import_page returns trimmed structure`
- [ ] 实现 → 通过 → 走查（真实网页一份）→ 提交

### Task 15: 文档、帮助站、全量测试、走查、真实模型复测

**Files:** `docs/MODULES.md`、`docs/API.md`、`docs/DATABASE.md`、`README.md`、`docs/LAUNCH-CHECKLIST.md`、帮助站三语文章（企划、图片、设计规范、SEO 与分享、字体与代码、导入）、走查脚本
- [ ] `npm run check`、`npm run lint`、`npm test`、`npm run test:pg`、`npm run build`、帮助站构建
- [ ] 真实模型：企划全流程（含联网调研）→ 落地页 → 发布；企划 → 表单；设计规范解析一个真实官网；有出图连接时出图一次；导入一个真实网页。有问题修了再跑
- [ ] 提交

### Task 16: Ptengine 代理与原生接入

**Files:** `server/integrations/ptengine/{auth,proxy,client}.ts`、`server/api.ts` 路由、连接页 Ptengine 登录弹窗、`server/ontology/mcp-source.ts` / `packs/ptengine.ts` 改优先走代理、`.env.example`、`docs/LAUNCH-CHECKLIST.md`
**Produces:** 设计 §14 全部：Ptengine 账号登录（md5、2FA、onlyPti 拒绝）、JWT 加密存储与过半续期（多节点条件更新）、`/api/ptengine/graphql` 与 `/api/ptengine/rest/*` 代理（头部白名单、sid 校验、50MB、SSE 透传、登录失效识别）、档案进资产、本体读动作优先走代理、只读 Agent 工具。
- [ ] 测试：`login md5 and 2fa`、`onlyPti rejected`、`renew once under concurrency`、`forged auth headers dropped`、`sid outside profiles rejected`、`sse passthrough`、`graphql unauthenticated marks reconnect`
- [ ] 测试环境真实账号：列档案、查一次数据（账号由用户提供，不写进文件）
- [ ] 实现 → 通过 → 走查 → 提交
