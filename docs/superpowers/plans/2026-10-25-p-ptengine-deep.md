# P · Kumi 天生懂你的网站 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 广告 × Ptengine 的联合主动发现进首页「今天」（新板块「广告落地页」），接上 Ptengine 后马上重算，站点按广告落地页自动对上，先答后建带联合问题。

**Architecture:** 新检测 `server/today/site.ts` 用四次 `computeMetric`（花费、点击按广告活动 × 天；活动访问、活动跳出率按活动参数 × 天）在代码里按活动对齐，产出 `TodayData` 新变体 `site`；句子、排序、核对数字、首页、对话里的「看看 / 准备暂停」全部沿用 `shared/today.ts` 与 `server/today/brief.ts` / `server/engine/today-answer.ts` 现有流水线。站点推荐在 `settingOptions` 里算（数据包新设置 `ptengine_site_domain` 作为同一条记录的附带值），先答后建与 SettingPicker 消费它。

**Tech Stack:** TypeScript、node:test、TypeORM（sqlite / pg）、React。

**Spec:** `docs/superpowers/specs/2026-10-25-p-design.md`

## Global Constraints

- 文案中英日三语，句子里每个数字都要能在检测数据里找到（`todayUnbacked`）。
- 阈值：跳出 `SITE_MIN_VISITS = 30`、`SITE_BOUNCE_MIN_PP = 0.15`、`SITE_BOUNCE_MIN_RATIO = 1.25`、`SITE_SPEND_KEEP = 0.8`；没到站 `SITE_MIN_CLICKS = 50`、`SITE_ARRIVAL_DROP = 0.5`、`SITE_ARRIVAL_BASE_MIN = 0.2`；`SITE_BASE_MIN_DAYS = 5`；`SITE_OBJECTS_MAX = 5`。
- 不改 compute_metric、不加模型工具、不改通用连接与存储内核。
- 提交：`git commit -m "..." -- <精确路径>`，末行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## Review Focus

- 同一个 utm_campaign 对上 Meta 与 Google 两个同名活动 → 不下结论（Task 2 测）。
- 前 7 天只有 3 天有数据（新活动）→ 不出提醒（Task 2 测）。
- 昨天广告花费为 0（已经停了）→ 不出提醒（Task 2 测）。
- Ptengine 出错 → 缺数据行写「Ptengine 落地页数据」，其余类照常（Task 3 测）。
- 两个站点域名都和落地页对上 → 不推荐（Task 5 测）。

---

### Task 1: `site` 类的类型、排序、句子（shared/today.ts）

**Files:** Modify `shared/today.ts`、`shared/i18n/locales/{en,ja}/today.ts`、`shared/onboarding.ts`（ROLE_TODAY_KINDS 类型与 ads/content 加 site）、`shared/hatch.ts`（TODAY 加 site）、`src/features/home/Today.tsx`（图标）。Test: `tests/today-site.test.ts`（纯函数部分）。

**Interfaces — Produces:**
- `TODAY_KINDS = ["connection","stock","site","rule","pending","goal","anomaly"]`
- `type SiteObject = { oid: string; title: string; utm: string; spend: number; clicks: number | null; visits: number; bounceRate: number | null; baseBounceRate: number | null; per100: number | null; basePer100: number | null }`
- `TodayData` 新变体 `{ kind: "site"; ontologyId: string; signal: "bounce" | "arrival"; day: string; count: number; objects: SiteObject[]; currency?: string; platforms: string[]; at: number }`
- 分数：bounce 80、arrival 85；tone bad；key `site:${ontologyId}:${signal}:${day}`。
- todayView：单个 / 多个 × 两种信号的标题、出处、按钮（look 带 `today: { key, intent: "look" }`，prepare_pause 带 `intent: "prepare_pause"`），多个时 `list` 为活动名。

- [ ] Step 1: 写测试：四种组合的 zh 标题与设计文案逐字一致；`todayUnbacked` 三语都为空；`todayScore` bounce 80 / arrival 85；`pickToday` 认 site。
- [ ] Step 2: 跑 `node --test tests/today-site.test.ts` 失败。
- [ ] Step 3: 实现；补 en / ja 词条；GAP_WHAT.site「落地页数据」。
- [ ] Step 4: 跑通；跑 `tests/today-model.test.ts tests/today-ui.test.ts` 不回归。
- [ ] Step 5: 提交。

### Task 2: 联合检测 `server/today/site.ts`

**Files:** Create `server/today/site.ts`；Test: `tests/today-site.test.ts`（假 Meta + 假 Ptengine MCP + DTC 公共本体）。

**Interfaces — Produces:**
- `matchKey(s: string): string`（NFKC、trim、合并空白、小写）
- `siteSignals(input: SiteInput): { bounce: SiteObject[]; arrival: SiteObject[] }`（纯函数；`SiteInput = { day: string; base: string[]; ads: Map<oid, { title; spend: Map<day,number>; clicks: Map<day,number>|null }>; site: Map<utmKey, { utm; visits: Map<day,number>; bounced: Map<day,number> }>; landingUtm?: Map<oid,string> }`）
- `detectSite(ctx, rt, yesterday, o: { signal?; now }, out: TodayData[], note: (e, o) => void): Promise<void>`

- [ ] Step 1: 纯函数测试：正例 bounce / arrival；反例（样本 < 30、基线 < 5 天、花费掉到 0 / < 80%、同名两个活动、对不上）。
- [ ] Step 2: 端到端测试：种 8 天 Meta insights（含 clicks）与 Ptengine 行，`detectSite` 出一条 bounce（数字手算）；Meta 落地页 utm 不同名时按落地页对上。
- [ ] Step 3: 跑失败 → 实现 → 跑通。
- [ ] Step 4: 提交。

### Task 3: 接进检测、对话（detect / brief / today-answer / service）

**Files:** Modify `server/today/detect.ts`（`run("site", …)`）、`server/today/service.ts`（全量失败的类加 site；`onPublished` 新增平台 → 重算）、`server/today/brief.ts`（briefItemOf 出 columns / objects；todayAskOf 认 site）、`server/engine/today-answer.ts`（actionTool、lookCard 副标题）。Test: `tests/today-site.test.ts`。

**Interfaces — Produces:** `markTodayStale(workspaceId: string, now: number): Promise<void>`（service.ts，导出给测试）。

- [ ] Step 1: 测试：`detectData` 结果含 site；Ptengine fail 时 gaps 里有 `{ check: "site", platform: "Ptengine" }`；`todayAskOf` 认出「准备暂停…」并返回 intent；`briefItemOf` 列与对象；`lookCard` 副标题；发布时新增平台把 fullAt 置空并排任务，同平台再发布不动。
- [ ] Step 2: 跑失败 → 实现 → 跑通；回归 `tests/home-today.test.ts tests/today-chat.test.ts tests/today-gaps.test.ts`。
- [ ] Step 3: 提交。

### Task 4: 站点域名设置与推荐

**Files:** Modify `server/ontology/packs/ptengine.ts`（`ptengine_site_domain`，`from.action List-Profiles value /domain`；`siteDomain: true`）、`server/ontology/packs/types.ts`（`siteDomain?: true`）、`server/ontology/templates/apply.ts`（`SettingOptions.suggested?: { value: string; domain: string }`）、新 `server/ontology/landing-hosts.ts`（`adLandingHosts(ctx, values): Promise<string[]>`，Meta list_campaigns 一页的落地页主机）、`server/ontology/default-core.ts`（多个候选时取 suggested；basisDecisions 写域名；followUps 联合问题）、`src/features/ontology/SettingPicker.tsx` + `templateModel.ts`（预选与提示行）、i18n。Test: `tests/ontology-ptengine.test.ts` 加用例。

- [ ] Step 1: 测试：两个站点、Meta 落地页在 kumi.example → `suggested.value === "pt_demo01"`、`also.ptengine_site_domain`；两个都对上 → 无 suggested；没接 Meta → 无；先答后建直接用推荐、decisions 有「kumi.example」；followUps 含联合问题。
- [ ] Step 2: 跑失败 → 实现 → 跑通；回归 `tests/ontology-packs.test.ts tests/answer-first*.test.ts`。
- [ ] Step 3: 提交。

### Task 5: 走查、文档、需求清单、验收页

- [ ] 走查脚本 `scripts/p-site-walkthrough.mjs`（独立端口、临时库、假 Meta + 假 Ptengine）：首页「今天」site 条目、展开名单、「看看」表格、个性化设置、站点选择提示；1440 / 390 × zh/en/ja × 减少动态效果；截图到 `~/Downloads/kumi-research/roadmap-shots/p/`。
- [ ] README、docs/ARCHITECTURE.md、帮助站三语「今天」与 Ptengine 相关页整篇改写。
- [ ] `~/Downloads/kumi-research/2026-10-25-Ptengine集成需求.md`；验收页 `~/Downloads/kumi-research/roadmap-acceptance/p.html`。
- [ ] 复核（代码 / 设计体验，opus），修 Critical / Important（先失败测试）。
- [ ] `npm run check`、相关测试、`npm test`、pg 相关测试（库 kumi_p）、帮助站 build；提交。
