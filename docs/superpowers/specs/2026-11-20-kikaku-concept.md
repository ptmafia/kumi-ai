# 企画（kikaku）概念说明：给 Kumi 实现用（2026-11-20）

> 用途：在动手实现 `2026-11-19-plan-and-assets-design.md` §5 之前，先把「企画」到底是什么讲清楚。依据是 Ptengine 的源码（只读）：前端 `~/Documents/Ptmind/Ptengine/frontend-base/apps/x/src`、AI 服务 `~/Documents/Ptmind/Ptengine/mastra-ai-lp-service`（读的是 2026-11-20 的 `e415417a`）、存储 `~/Documents/Ptmind/Ptengine/iam-service-answers/migrations`。下文路径的简写：`fe/` = `frontend-base/apps/x/src/`，`wiz/` = `fe/views/landing-pages/ai/new/`，`ms/` = `mastra-ai-lp-service/`。
> 日文术语保留原文，后面附解释。

---

## 0. 一句话

**企画是日本 LP 制作里「设计开工之前、需要和客户达成一致的那部分」：先定写给谁、说什么、凭什么让人信（訴求設計），再定按什么顺序说（構成），最后画出低保真的页面骨架、文案写成能直接用的完稿（ワイヤーフレーム）。交付的是一份经过确认的「企画案」，它是之后デザイン（视觉设计）和コーディング（编码）的依据，页面上线以后还继续当作「这页为什么这样做」的背景来用。**

它不是英文里的 plan（日程、安排、计划），也不只是一份策划文档，而是**一份分阶段、逐项确认过的提案（案）**：AI 或制作方提出候选，人来「採用（采用）／避ける（避免）／反映する（应用）」，确认过的内容作为下游的定稿输入。

---

## 1. 行业里的企画，以及 Ptengine 怎么叫它

### 1.1 日本 LP 制作流程里的位置

日本代理公司和制作公司做 LP，普遍按这个顺序走（行业文章一致，见文末来源）：

```
ヒアリング（需求访谈）
  → 企画：市場・競合調査 → ペルソナ設定 → 訴求軸の決定 → 構成案
  → ワイヤーフレーム
  → デザイン（デザインカンプ：视觉稿）
  → コーディング（编码）
  → 公開（上线）→ 運用・LPO（持续优化）
```

- **谁来做**：Web ディレクター／LP ディレクター、マーケター（策略）、コピーライター（文案）。设计师和工程师都排在后面。代理公司里「企画担当」就是给客户提案的人。
- **交付物**：
  - **LP 企画書／企画案**：给客户看、需要客户签字确认的提案文档。
  - **訴求設計（诉求设计）**：ペルソナ（用户画像）、商材（商品）、競合（竞品）、流入元（流量来源）、コンバージョン目標（转化目标），在这些基础上定 **訴求軸**（诉求轴：这位读者此刻最需要听到的 3–5 个方向）和 **選ばれる理由**（选择我们的理由），最后是 **キャッチコピー／価値提案**（标语／价值主张）。
  - **構成案（构成案）**：用文字写成的分段大纲，写清每一段说什么、按什么顺序说。Ptengine 代码里叫 **台割（daiwari）**，这是杂志、印刷业的词，意思是「哪页放哪块内容」的分配表；代码注释直接写了「日式杂志编辑管线：人・貨・場 是構成幕的三类进料，台割是構成产出」（`fe/stores/aiStudio.ts:75-76`）。
  - **ワイヤーフレーム（线框）**：把构成案画成低保真骨架，只解决结构，不解决好不好看；文案写成能直接用的完稿，不放方括号占位。
- **为什么必须先做**：`ms/workspace/skills/lp-structure-plan/SKILL.md:12-21` 原文：生产流程是「Structure plan → Wireframe → Design comp」，跳过构成案，会把「这段要不要、顺序对不对」的争论推到评审和设计工时都已经很贵的阶段。`lp-wireframe-build/SKILL.md:13,207` 也说：构成案没做完就排版，到线框评审时还在争这些问题。
- **和几个相近词的关系**：
  - 企画 ⊃ 訴求設計 + 構成案 + ワイヤーフレーム。デザイン 和 コーディング 不属于企画。
  - 構成案 ≈ content outline / structure plan（只有文字）；ワイヤーフレーム = wireframe（有版面）。
  - 「LP企画書」是这些内容的成书形式。Ptengine 不出 PPT，而是把企画书做成一份可编辑的结构化资产，能导出 CSV、HTML 和 Figma。

### 1.2 Ptengine 产品里的叫法（逐字取自 i18n）

| 概念 | 日（ja） | 中（zh） | 英（en） | 出处 |
|---|---|---|---|---|
| 一级 App／列表 | 企画 | 企划 | Planning | `fe/i18n/locales/{ja-JP,zh-CN,en-US}.ts:355/358/354`；`shell-*.ts:37` |
| 单份文档 | 企画案（未命名：無題の企画） | 企划案（未命名：未命名策划） | plan（Untitled plan） | `wiz/i18n.ts:157,1236,2349` |
| 新建按钮 | 企画を作成 | 新建企划 | New plan | `ja-JP.ts:6257` 等 |
| 第 1 步 | 訴求設計 | 诉求设计 | Messaging | `wiz/i18n.ts:131-136,1214-1219,2323-2328` |
| 第 2 步 | 構成 | 构成 | Outline（看板标题写的是 Structure，自身就不一致） | 同上；`wiz/i18n.ts:1930` |
| 第 3 步 | ワイヤーフレーム | 线框 | Wireframe | 同上 |
| 第 1 步的三个部分 | 前提情報／戦略分析／価値提案 | 前提信息／策略分析／价值主张 | The brief／Strategy／Value proposition | `wiz/i18n.ts:588-656,1683-1757,2791-2866` |
| 画像 | ペルソナ | 用户画像 | Personas | 同上 |
| 诉求轴 | 訴求軸 | 诉求轴 | Appeal axes | 同上 |
| 选择我们的理由 | 選ばれる理由 | 选择我们的理由 | Why customers choose you | 同上 |
| 核心价值主张 | コア価値提案・ファーストビュー | 核心价值主张 · 首屏 | Core · first view | 同上 |
| 文案候选的三种状态 | 採用／候補／避ける | 采用／候选／避免 | — | `wiz/i18n.ts:2895` |
| 构成上方的说明 | 訴求の仮説 | 诉求假设 | Why it works | `wiz/i18n.ts:854,1959,3067` |
| 方法预设 | ノウハウ（構成的型；切换时叫「誌面スタイル」） | 方法 | — | `wiz/i18n.ts:2769-2783,3043` |
| 页面偏好 | ページの方針 | 页面偏好 | — | `wiz/i18n.ts:2943` |
| 模拟用户 | 想定ユーザー | 模拟用户 | Simulated user | `wiz/i18n.ts:1051,2160,3268` |
| 交接 | 「ページ」へ引き継ぐ | 交给「页面」制作 | hand it off to Pages | `shell-*.ts:38` |

**为什么这么叫**：
- 2026-09 企画从「获客／页面」模块里拆出来，成为一级 App（`fe/views/planning/planningRoutes.ts:1-22`；`ja-JP.ts:5968` 的注释「企画案 = AI ランディングページウィザードの保存物。2026-09 に集客から分離」）。拆分的理由：页面（ページ）负责制作、发布和分析，企画负责「开工前想清楚」，两边各有自己的容器，互相看不到（`iam-service-answers/migrations/sql/202609081445_lpx_planning_container.sql`）。
- App 名的说明行（ja）：「AI と一緒にページの構成とワイヤーフレームを固め、『ページ』へ引き継ぎます」。也就是**企画的终点是交给页面，自己不发布**。
- 代码里的标识：App 和路由叫 `planning`；资产类型叫 `proposal`（提案）；AI 服务里叫 `plan`（`planId`、`plan-basics.ts`）；三步的 key 是 `context | daiwari | wireframe`，这是历史遗留，`context` 实际指诉求设计（`wiz/wizardSteps.ts:2-13`）。

---

## 2. Ptengine 的完整实现

### 2.1 总体形态

- **三幕**：訴求設計 → 構成 → ワイヤーフレーム（`wiz/wizardSteps.ts:2-13`）。第四幕「デザイン」已经隐藏：旧 URL 的 `design`、`publish` 都会归一成 `wireframe`（`wizardSteps.ts:42-55`），视觉设计交给「页面」去做。类型里的 `stage: 'design'`、`designIntake`、`pageUrl` 等只是兼容老数据（`fe/types/studio-asset.ts:421-500`）。
- **路由**：`/{sid}/planning`（列表）、`/planning/ai-create`（新建起点屏）、`/planning/new`（生成一个 executionId 再跳转）、`/planning/{executionId}/{step}`（向导）（`fe/views/planning/planningRoutes.ts`）。
- **一份企画案 = 一个 executionId**。执行 id 同时是：AI 服务 lpx store 的键、三个 agent 的记忆线程（`makeAgentThreadId(executionId, agentId)`），以及交接后**页面 AI 对话所用的线程 id**（`page.settings.aiThreadId`）。

### 2.2 存储（三层）

| 层 | 内容 | 出处 |
|---|---|---|
| 资产（iam） | `lpx_studio_asset` 一行，`kind='proposal'`，`content` 是 `WizardProposalContent` 的 JSON 快照。资产住在 planning 容器里，分团队 `/Planning` 和个人 `<home>/Planning`，带文件夹、共享和成员权限 | `iam…/sql/33_lpx_studio_asset.sql`、`202609081445_lpx_planning_container.sql`；类型 `fe/types/studio-asset.ts:440-500` |
| 产物版本（iam） | `lpx_studio_asset_version`，每个「资产 × 产物」一条独立版本线（`wireframe`／`page_html`／`content`），记录 trigger（kickoff／regenerate／chat／abort／manual／…）和用户原话，大内容放 S3 | `sql/44_lpx_studio_asset_version.sql`；`studio-asset.ts` 的 `StudioArtifactKind` |
| AI 工作副本（mastra） | `LpxPageCreationStore`（Redis + PG），存 `context`、`requirements`（TrackedRecord）、`requirementsBaseline`、`outline`、`storyline`、`personaAvatars`、`wireframe` 等。每个 TrackedRecord 带 `inputDigest` 和 `rebasePending` | `ms/src/mastra/api/lpx/lib/store.ts:30-120` |

`WizardProposalContent` 的主要字段：`stage`、`executionId`、`createdBy`、`intake`（IntakeContext）、`methodologyId`、`outlinePreferences`、`requirements`、`storyline`、`outline`（规范形态）与 `daiwari`（看板用的编辑投影）、`audienceAnalyses`、`wireframe[]`、`wireframeCommon`（公共骨架 CSS）、`createdPageIds`、`wireframePageId`。

### 2.3 新建（起点屏 `fe/views/planning/ai-create/`）

- 标题「今回の企画、どこから始めますか？」。三条预制句子（`templates.ts`），默认一条都不选：
  1. **商材・ターゲット・ゴールは決まっている**（商品、受众、目标都已想好）：句子里有六个槽位，依次是 ページタイプ／ターゲット／流入チャネル／商材／コンバージョン目標／参考資料，每个槽位从资产库里挑卡片。
  2. **配信中の広告クリエイティブから始める**（从在投的广告创意开始）：先读出广告承诺了什么，再让页面接住这个承诺。必须带文件，没带文件时，那句「我传了文件」整句不发（`templates.ts:20-27`）。
  3. **前に書いた構想の続きから**（接着以前的构想写）：附上以前的构想文件，把零散的想法收成一份企画。
- **LP 类型**（ページタイプ，`fe/stores/aiStudio.ts:127-160`、`wiz/i18n.ts:2622-2645`）：サイト型（站点型）／縦長 LP（长页）／記事 LP（文章型）／アンケート LP（问卷型）／カタログ型（目录型，新建时已不列出）／その他（其他），也可以自己写。类型决定信息结构，并决定下游加载哪个 `lp-type-*` 技能。
- `IntakeContext`（`aiStudio.ts:162-178`）按 人（audience）・貨（product）・場（channel，含进页前看到的广告截图）・goal・inspiration 分组，每组是资产 id 列表，每个资产可以附一句「参考它的哪部分」的备注；另有 `additionalNotes` 和附件。
- 输入来自**资产库卡片**：persona／product／competitor／touchpoint（流量渠道）／goal／inspiration／data_insight／methodology／brand_info／design_spec（`studio-asset.ts:33-50`）。

### 2.4 第 1 幕：訴求設計（`wiz/requirements/**`、`ms/…/routes/requirements/**`、agent `requirements-analyst`）

页面上的说明（ja，`wiz/i18n.ts:2790`）：「ペルソナを起点に、商材、競合、流入元、コンバージョン目標を整理し、ページで応える訴求と選ばれる理由を明確にします。ここで決めた内容は構成とワイヤーフレームの土台になり、ページのダッシュボードにも表示されます。」（以画像为起点整理商品、竞品、流量来源和转化目标，明确页面要回应的诉求和被选择的理由；这里定下的内容是构成和线框的基础，也会显示在页面的仪表盘上。）

- **01 前提情報**（前提信息，即证据）：
  - ペルソナ：1–3 个，按 JTBD 写，固定五栏：片付けたいジョブ（要完成的任务）／プッシュ（推力：对现有做法的不满）／プル（拉力：新做法的吸引）／不安（切换前的顾虑）／習慣（现在怎么将就）。
  - 商材：五栏，特徴／実績・信頼性／購入時の判断材料／機能的価値／情緒的価値。
  - 競合：直接竞品 ≥2、间接竞品 ≥2，加一条「業界の当たり前」（行业常规）。
  - 流入チャネル：五栏，流入元／検索語・広告文／利用端末／広告で約束したこと／訪問時の心理状態。
  - データインサイト：**只有素材里有实测数据时才出现**。
  - コンバージョン目標：四栏，コンバージョン／達成の基準／直前の行動／行動を妨げる要因。
- **02 戦略分析**（策略分析，即证据的归纳）：訴求軸 3–5 条，从画像一侧推导，不从商品一侧推导；選ばれる理由的每条带 axis（对应的诉求轴）／proof（依据）／edge（胜出之处），而且必须同时胜过直接竞品、间接竞品和行业常规。
- **03 価値提案**（价值主张，即把证据变成信息）：一批 20 条「标题 + 一行副标」，覆盖 8 种用途（hook／explore／emotion／logic／trust／compare／reassure／convert）；人来标 採用／避ける，并星标一条 **コア価値提案**（放首屏，也是全页文案的主轴）。「再来 20 条」之前先问方向，可以留空（`wiz/i18n.ts:2846-2865`）。
- 还有一个不展示的 `zeitgeist`（这群人、这个市场当下关注什么），只给下游用。
- **完整性闸门**（`ms/…/requirements/completeness.ts`）：缺栏位、占位语（「待补充」「要確認」「TBD」等）、人数和条数不够时把缺项发回给 AI，最多补两轮；素材里有数据信号（%、n=、CVR 等）却没有数据卡，算缺项。
- **人能做的操作**：行内改字；单卡「AIで修正」（1 或 3 个版本对照后应用）；对话里提整体修改，结果进入**改前改后对照，确认后才应用**（`deferCommit`，见 `routes/requirements/README.md`，「用户应用候选才 PUT」）；方向变化后 AI 会自动重写文案并给出对照（`wiz/i18n.ts:2840-2842` 的 copiesRewriting）；查证来源；前提信息的卡片可以**「ナレッジアセットとして保存」**，存回资产库（`RequirementsStep.tsx:316-331`）；画像可以画线稿头像（`persona-avatar.ts`）。
- **离开条件**：至少有一个画像（`WizardLayout.tsx` 的 `needPersona`）。

### 2.5 第 2 幕：構成（`wiz/steps/DaiwariStep.tsx`、`wiz/daiwari/**`、agent `outline-designer`）

- 进料：只把确认过的简报交给 AI，读法见 `ms/src/mastra/agents/lpx/lib/requirements-brief.ts`，构成读的是带「已采用文案」的版本。另有 ページの方針（页面偏好：页面长度、文案量、文案长度、内容取向四条五档滑轨，加标题形式和按钮形式）、ノウハウ（方法预设：12 个行业，中日两版；团队也可以把自己的方法存成 `methodology` 资产；默认「AIにおまかせ」交给 AI 判断），以及 LP 类型。
- 产出：
  - **コア価値提案 + 訴求の仮説**（storyline，即这条核心主张为什么能打动这位读者）。
  - **ページ構成の提案**：区块列表，每块有 purpose（14 种角色：first-view／empathy／education／solution／scenario／authority／product／testimonial／comparison／offer／faq／cta／guarantee／flow）、4 条要点，以及**完稿文案** `copy{eyebrow?, headline, claim?, description, cta?, ctaNote?}`。说明原文是「ページのコピー（完成稿・ワイヤーフレームでそのまま使用）」，即这是完稿，线框里原样使用（`wiz/i18n.ts:3058`）。
- AI 的规则：`lp-structure-plan` 技能，内容包括四项输入、axis ≠ device（每块同时写它服务的诉求轴和让人信服的手段）、高风险品类必须有权威区块、信任模块的厚薄由四个变量决定；外加 `jp-page-taste`、`lp-type-*`、`data-insight-query`（`ms/…/agents/lpx/outline-designer/index.ts:33`）。
- **人能做的操作**：看板拖拽、上下移、删除（二次确认）、改标题、单块重新生成（可以附意见）；整体重新生成（增加／精简／重新生成／自定义）之后进入**差异审阅**，可以逐项或全部「反映する／反映しない」（`wiz/daiwari/DaiwariReviewBoard.tsx`、`wiz/i18n.ts:2917-2940`）。
  - 服务端用 `confirm` 路由校验：输入 digest 和基线都没变才写入，否则返回 `OUTLINE_PROPOSAL_STALE`。只接受了一部分时置 `rebasePending`，下一轮把已存结果作为权威基线注入（`ms/…/outline-design/routes/confirm.ts`、`lib/store.ts:47-55`）。
- **离开条件**：至少 3 块。

### 2.6 第 3 幕：ワイヤーフレーム（`wiz/steps/WireframeStep.tsx`、`wiz/wireframe/**`、agent `wireframe-designer`）

- 进料：构成 + 简报。线框读的是**不带已采用文案的简报**，因为构成里的文案可能已经被人改过；被拒的文案方向仍然要读（`requirements-brief.ts` 的 `BRIEF_READERS`）。
- 产出：每个 section 一段 v4 HTML（`WireframeSection{name, html}`，name 与构成逐字一致，一一对应，不增不漏），公共骨架 `wireframeCommon` 由服务端生成。技能有 `structure-to-wireframe-v4`、`event-tracking`、`interactive-components`、`jp-page-taste`（日文页）或 `web-de-slop`（其他语言），以及当前类型对应的 `lp-type-*`（`wireframe-designer/index.ts:22-50`）。v4 线框**不再写注释**（`system-prompt.ts:100`）。图位里画参考用的线稿（`wireframe-illustration*.ts`）。
- **人能做的操作**：点选文字、图片或区块，弹出工具条（删除、改字、换图、AI 修改、查证来源、生成配图）；整体重新生成（丰富／精简／重新生成／自定义）；撤销和重做（内存栈，刷新就清空）；对话里撤回某条消息、从某条消息开一个新对话；导出 HTML、构成 CSV、诉求 CSV，以及 Figma（插件导入码）。
- **离开条件**：至少 3 个 section，并且线框已生成完。

### 2.7 贯穿三幕的能力

- **想定ユーザー（模拟用户）**：每一幕右栏都有这个页签，可以选扮演哪个画像，每幕 4 条建议问法；开场白是「私はとても厳しい『{{who}}』タイプのユーザーです」（我是非常挑剔的「{{who}}」型用户）（`wiz/i18n.ts:3266-3308`，服务端在 `ms/src/mastra/api/audience-sim/`）。
- **查証来源**（explain-source，`ms/…/text-assist/explain-source.ts`）：逐句标出来源（用户资料／网络调研／上游内容／AI 推断），给出确信度；来自用户资料的句子可以「修正资料」，原地打开对应资产；补充说明只属于这份企画，可以在这里直接改。
- **过时（outdated）机制**（`ms/…/lib/digest.ts`、`lib/outdated.ts`；前端在 `wiz/WizardLayout.tsx:418-450`）：
  - 每次生成完成，记下输入的 sha256 digest：构成 = `{context, 简报渲染文本}`，线框 = `{context, outline, 简报}`。
  - 用户**往后**切到构成或线框时，先调 `/outdated`；如果过时，弹窗「前のステップが変更されました」，选项是「このまま進む／作り直す」（保留／重新生成）。构成重新生成后要经过差异审阅。
  - digest 用的是**渲染后的简报**，所以只往候选池追加未采用的文案不会让下游过时；改核心文案、改采用或避免、改简报内容会（`requirements/README.md` 末段）。
  - `requirementsBaseline` 处理老企划第一次补出简报的情形，避免误报过时。
- **全局 Agent 也能操作企画**（`fe/views/agent-runtime/surfaces/planning.ts`）：提供 read／requirements／outline／wireframe（发一句话让某一幕生成）／adopt（必须带读到的 candidateHash 才能采用）／save 这几个操作，每次写入前校验 documentHash 和 version。**AI 产出的只是候选，采用才算数**，这条对外部 Agent 同样适用。
- **协作和权限**：团队／我的／共享给我三个根，文件夹，成员权限（权限只作用于这份企画）；复制（复制出一份完整的新企划）；删除后管理员可以恢复；数据损坏的行照常显示，并且可以删除（`fe/views/planning/planningItem.ts`）。同一份企画在别处被改过时，以当前页为准保存并提示（`wiz/i18n.ts` 的 `snapshotConflict`）。
- **所有权校验**：AI 服务凭 requirements 线程的 resourceId 判断归属，拿不到归属时拒绝（`ms/…/lib/plan-basics.ts`）。

### 2.8 交给页面（引き継ぎ）

有两条入口：

1. **向导里点「エディターを開く」**（`wiz/useWireframeHandoff.ts:80-110`、`wiz/enterEditor.ts`）：
   - 用线框生成 v4 页面，CSS 是 Tailwind JIT 现编的。
   - 记下 `wireframePageId` 和交接时的 HTML 基线，并在 `createdPageIds` 里登记，列表因此显示「完了」。
   - **线框之后又改过，再点一次，会往同一个页面写一个新版本**：先和基线比较，没变就不写。如果关联的页面不是 v4，就另建一页。
2. **新建落地页时选「参考にする企画（任意）」**（`fe/views/landing-pages/create/useCreateSubmit.ts:210-400`、`fe/views/planning/planToPageHandoff.ts`）：
   - 只有走到了构成、或者已经有简报的企画才能选（`planningItem.ts:94-96` 的 `isPlanReferenceable`）。
   - 首版内容按企画的进度降级：有设计稿就用设计稿；只有线框就用线框转出的 HTML；都没有就建空白页。
   - 同时生成一条**开场指令**（含构成全文、确认过的文案和画像），**只填进输入框，不自动发送**（`fe/components/landing-pages/editor/chat/PageChatPanel.tsx:256-268`）。
   - 「参照 ≠ 交接」：这条路不标完成，同一份企画可以参考着建很多页。
   - 页面的 `settings.aiThreadId = executionId`，**页面的 AI 对话接着用企画那条线程**；`settings.planHandoff` 记首版来自哪一幕。

**交接之后企画仍然起作用**（容易漏的一点）：
- 页面仪表盘的概览里有一张「企画案の情報」卡，显示 01 前提情報的摘要，并有「企画案を開く」按钮（`fe/views/landing-pages/dashboard/PlanIntakeCard.tsx`）。
- 页面编辑 AI（`ms/src/mastra/api/page-design/stream.ts`）和**页面数据分析 AI**（`ms/src/mastra/api/data-insight/stream.ts`）都会通过 `loadPlanBasics` 读入这份企画的 01 前提情報，作为背景（`plan-basics.ts:152-169` 的 `planBasicsBlock`）：解读数字时对照这些画像、这个流量来源和这个转化目标；改进建议要说清回应了哪个画像的哪个顾虑。

### 2.9 关键文件索引

前端（`fe/`）：
- `views/planning/{planningRoutes,planningItem,planToPageHandoff,pendingPlanKickoff,PlanningPickerDialog,PlanningReferenceField,PlanningListPage}.ts(x)`
- `views/planning/ai-create/{PlanAiCreatePage,templates,LpTypeCards,PromptComposer}.tsx`
- `views/landing-pages/ai/new/{wizardSteps,WizardLayout,proposalArchive,agentClient,i18n,useWireframeHandoff,enterEditor}.ts(x)`
- `wiz/requirements/{requirementsTypes,requirementsModel,RequirementsStep,CatchCopyList,PersonaCard,BriefCards}.tsx`
- `wiz/steps/{DaiwariStep,WireframeStep}.tsx`、`wiz/daiwari/{daiwariDiff,DaiwariReviewBoard,roles,OutlinePreferencesPanel}.ts(x)`
- `wiz/text-toolbar/SourceCheckDialog.tsx`、`wiz/ui/UserSimTab.tsx`、`wiz/wireframe/{WireframeBoard,wireframeToHtml,WireframeExportMenu}.ts(x)`
- `stores/aiStudio.ts`（IntakeContext、Outline、DaiwariBlock、OutlinePreferences）、`types/studio-asset.ts`（WizardProposalContent、版本类型）
- `views/agent-runtime/surfaces/{planning,planningActions}.ts`、`views/landing-pages/dashboard/PlanIntakeCard.tsx`、`views/landing-pages/create/useCreateSubmit.ts`

AI 服务（`ms/`）：
- `src/mastra/agents/lpx/{requirements-analyst,outline-designer,wireframe-designer}/{index,system-prompt,user-prompt}.ts`
- `src/mastra/agents/lpx/lib/{requirements-brief,outline-preferences,lp-type,types,language}.ts`
- `src/mastra/api/lpx/routes/requirements/{stream,catchcopy,refine,completeness,fold,persona-avatar,README.md}`
- `src/mastra/api/lpx/routes/outline-design/routes/{stream,confirm,refine,history}.ts`
- `src/mastra/api/lpx/routes/wireframe-design/routes/{stream,sanitize-section,history}.ts`
- `src/mastra/api/lpx/routes/text-assist/{explain-source,rewrite}.ts`、`src/mastra/api/audience-sim/`
- `src/mastra/api/lpx/lib/{store,digest,outdated,plan-basics,wireframe-illustration}.ts`、`lib/asset/presets/data/methodology.{zh,ja}.ts`
- `workspace/skills/{lp-appeal-analysis,lp-structure-plan(+references/type-*.md),structure-to-wireframe-v4,lp-type-{site,long-form,article,survey,catalog},jp-page-taste,web-de-slop,copywriting-general,copywriting-ja,outline-design,lp-wireframe-build}`

存储：`iam-service-answers/migrations/sql/{33_lpx_studio_asset,44_lpx_studio_asset_version,202609081445_lpx_planning_container}.sql`

---

## 3. 我们的设计 §5 的偏差与遗漏

> 行号指 `docs/superpowers/specs/2026-11-19-plan-and-assets-design.md`。前半是「理解偏差」，后半是「遗漏」。§5 的数据结构、完整性规则、文案规则、三幕界面大体与 Ptengine 一致，下面只列不一致或缺少的地方。

### 3.1 理解偏差

1. **把企画当成「做落地页之前的策划案」，没有抓住「提案→采用」这个核心**（:11、:64-70）。Ptengine 每一幕都是「AI 出候选，人采用后才成为定稿」：
   - 诉求设计的对话修改要先对照再应用（`deferCommit`）；
   - 构成的整体重生成要逐项审阅；
   - 全局 Agent 必须带 candidateHash 才能 adopt（`agent-runtime/surfaces/planning.ts`）；
   - 资产类型直接叫 `proposal`。

   §5.1 的 `draft` 只有一份「当前稿」。§5.2 让 `module_edit` 直接写入。§5.3 只给构成做了差异审阅（:91），诉求设计那幕对话修改后的对照应用和方向变化后的文案重写对照（`wiz/i18n.ts:2840-2843`）都没写。
   - 建议：`module_edit` 对企画产出的是一笔「候选」，界面上对照后由人应用；或者沿用现有 AI 编辑层的「待确认修订」，用「AI 修订 + 撤回」来代替。两种做法都要在 §5.2 写明。

2. **「上游变了，下游标已过时」的判定对象写错了一半**（:71）。§5 写「线框记录它基于的构成哈希」，而 Ptengine 的线框 digest 是 `{context, outline, 简报渲染}`（`ms/…/lib/digest.ts` 的 `wireframeInputDigest`）：简报变了，线框也过时，不只看构成。另外两点：
   - 输入的 `context`（所选资产与备注）也在 digest 里。挑的商品资产内容被改了，同样算过时。Kumi 对应的是所引用本体对象和背景记录的内容。
   - 构成的 storyline 不进 digest（`lib/store.ts:100-104`），改诉求假设不会让线框过时。

3. **交接方式与 Ptengine 不一致，却写着「与 Ptengine 一致」**（:94）。§5 写「企划之后变了显示差异并可『带到页面』，作为该页 AI 会话里的一条开场指令」。Ptengine 实际是：
   - 开场指令**只在建页那一次**填进输入框（`pendingPlanKickoff.ts`，读一次就清掉）。
   - 企画之后变了：从向导再点「エディターを開く」，会**往同一页写一个新版本**（与基线比较，没变就不写，`useWireframeHandoff.ts:88-110`），不是差异文本。
   - 页面的 AI **直接用企画那条线程**（`aiThreadId = executionId`）。

   「差异带到页面」是 Kumi 新加的能力，可以保留，但要标明是新增；按「不要过度设计」，建议先只做 Ptengine 那两件事：建页时预填一次；企画变了再做一次时写新版本。

4. **「两个版本」和「表单」的交接不是 Ptengine 行为**（:94）。Ptengine 只有落地页这一个交接目标，A/B 是在页面那边做的（`LandingPageAnalyticsPage` 的假设、生成、比较、开始测试）。这两项是 Kumi 新增，按「只修有真实失败例的问题」，建议放到后面，或者写明是新增。

5. **版本模型不对**（:93）。§5 写「存为版本」（手动）。Ptengine 是：
   - 每次 AI 运行或手动保存都自动发版，记触发来源和用户原话（`StudioVersionTrigger`）；
   - 线框和正文各有**独立的版本线**；
   - 编辑器内的撤销和重做是内存栈。

   Kumi 现有的 `module_revisions` 已经是自动修订，§5.3 不应该再发明一个「存为版本」按钮。直接复用 AI 修订和手改修订就行，「回到某版」就是再写一笔修订。

6. **第 0 节把企画说成「诉求设计 → 构成 → 线框 → 交给页面」的线性流程**（:11），漏了「交接之后企画继续当背景用」。见下一节第 1 条。

### 3.2 遗漏

1. **交接后的回流**（这是最大的遗漏，也最符合 Kumi 的「资产回流为 AI 上下文」）。Ptengine 交接后：
   - 页面仪表盘有「企画案の情報」卡（`PlanIntakeCard.tsx`）；
   - 页面编辑 AI 和页面数据分析 AI 都读这份企画的 01 前提情報作为背景（`plan-basics.ts` 的 `planBasicsBlock`；`ms/src/mastra/api/data-insight/stream.ts`、`page-design/stream.ts`）。

   §5 只写了「来自企划」的标签（:94）。Kumi 应该在落地页的 AI 会话和分析里，自动带上来源企画的前提信息。

2. **前提信息卡「保存为知识资产」**（`RequirementsStep.tsx:316-331`）没有写。在 Kumi 里，这应该是「把 AI 调研出的竞品、画像、渠道记成本体对象或背景记录」，这正是本体回流，可以复用 `kumi_record_context` 这类已有能力。

3. **LP 类型技能和地区品味技能**：
   - `lp-type-{site,long-form,article,survey,catalog}` 这 5 个技能决定构成和线框**怎么画**，各类型之间是互斥的：文章型禁止首屏放 CTA，长页型要求首屏有 CTA。Ptengine 按 `lpType` 只挂其中一个（`wireframe-designer/index.ts:33-50`、`agents/lpx/lib/lp-type.ts`）。
   - `jp-page-taste`（日文页）和 `web-de-slop`（其他语言）二选一。

   §5.2（:75-78）只搬了 `lp-structure-plan` 和 `structure-to-wireframe-v4`，§10.5 也只提了方法预设。缺了这些，「问卷型」和「文章型」做出来会和长页一样。

4. **线框阶段的埋点与交互组件技能**（`event-tracking`、`interactive-components`）：线框阶段就把计量标记和交互块定下来。Kumi 落地页已有埋点和表单接入，要说明线框产物是否带这些标记。

5. **ノウハウ也是可以用户自建的资产**（`MethodologyContent`，`studio-asset.ts`）。§5.1（:65）的 `methodology` 写了「团队的方法背景记录 id」，但没写界面上怎么选（Ptengine 是构成幕设置卡里的选择器，切换后自动按新方法重新生成，`wiz/i18n.ts:3101-3110`），也没写怎么新建。

6. **离开每一幕的条件**：诉求设计至少 1 个画像（`WizardLayout.tsx` 的 `needPersona`）；线框至少 3 个 section，并且要生成完。§5.3 只写了构成「少于 3 块不能进入下一步」（:91）。

7. **企画的列表行为**：进度列（訴求設計中／構成中／ワイヤーフレーム中／完了）、团队／我的／共享三个根、复制、损坏行可删除、按更新时间和创建者筛选（`ja-JP.ts:6250-6357`）。Kumi 的通用资产列表大部分已经有，但进度列和「完了」的含义（交接过并不锁定）要写进 §5.3。

8. **全局 Agent 驱动企画的协议**（read → 指定某一幕生成 → 读候选 → 按 hash 采用 → 保存）。Kumi 的 `module_*` 已经是这个位置，但「采用」这一步要显式提供（见 3.1 第 1 条），包括 MCP 端（`ask_kumi`）。

9. **查证来源里的「补充说明」**：补充说明只属于这份企画，可以在查证弹窗里直接改，改完提示「让 AI 重新生成这一段」（`wiz/i18n.ts:87-95`）。§5.3（:90）只写了「修正资料」打开本体对象或资产。

10. **构成重新生成要把用户手改过的画像分析一并带上**（`AudienceAnalysisCard.tsx` 的头注；`rebasePending`）。也就是说，人改过的东西是下一轮 AI 的权威基线。§5.2 没有说 Agent 每轮要以当前已存的稿为准、而不是以自己的记忆为准。Kumi 的 `module_read` 每轮读当前稿就能满足，但要写进技能。

11. **语言规则**：产物语言在一次请求内固定，用户在对话里要求换语言也不换（`agents/lpx/CLAUDE.md`「Output language」）；商品名、品牌名保持原文，不翻译（`lp-appeal-analysis/SKILL.md`）。§10.5 只说了支持三语。

12. **§5.3 写了 Ptengine 没有的东西**：「受众分析用本体里的真实流量构成（冷 / 热）」（:91）。Ptengine 构成幕的人群分析是 AI 产出、人可以编辑的卡片，没有冷热流量数据。这是 Kumi 新增，§10.3 已经限定为「有数据才显示」，可以保留，但不要写成「照 Ptengine」。

---

## 4. 命名建议

### 4.1 界面（按行业叫法与 Ptengine 对齐，不另造白话；白话只放说明行）

| 概念 | 中 | 日 | 英 |
|---|---|---|---|
| 模块／列表 | 企划 | 企画 | Plans |
| 单份文档 | 企划案（未命名：未命名企划） | 企画案（無題の企画） | Plan（Untitled plan） |
| 第 1 幕 | 诉求设计 | 訴求設計 | Messaging |
| 第 2 幕 | 构成 | 構成 | Outline |
| 第 3 幕 | 线框 | ワイヤーフレーム | Wireframe |
| 01／02／03 | 前提信息／策略分析／价值主张 | 前提情報／戦略分析／価値提案 | Brief／Strategy／Value proposition |
| 画像、诉求轴、选择理由 | 用户画像、诉求轴、选择我们的理由 | ペルソナ、訴求軸、選ばれる理由 | Personas、Appeal axes、Reasons to choose |
| 核心主张 | 核心价值主张 | コア価値提案 | Core value proposition |
| 文案状态 | 采用／候选／避免 | 採用／候補／避ける | Use／Candidate／Avoid |
| 构成说明 | 诉求假设 | 訴求の仮説 | Why it works |
| 方法预设 | 方法 | ノウハウ | Playbook |
| 模拟用户 | 模拟用户 | 想定ユーザー | Simulated user |
| 交接动作 | 做成页面 | ページを作成 | Create page |

说明：
- **中文用「企划」，不用「策划」**。「策划」是中文里的泛称，Ptengine zh 偶尔混用「未命名策划」「策划案」，那是遗留的不一致，Kumi 统一成「企划／企划案」。Kumi 现有的注册表名已经是「企划」（`shared/modules/registry.ts:38`），不用改。
- **「构成」保留**。它是日文 構成 的直译，Ptengine zh 也这么叫；给中文用户的说明行写「页面结构：放哪些区块、按什么顺序」。
- **英文**：Ptengine 的列表叫 Planning，文档叫 plan。Kumi 的列表用名词复数 **Plans**，和 Forms、Landing pages 一致。英文第 2 幕统一叫 **Outline**，Ptengine 混用了 Outline 和 Structure，我们不跟。
- 需要强调对象的地方（例如落地页上的「来自企划」），英文写 **From plan**，不写 brief。brief 在英文业界只指第 1 幕的那部分。

### 4.2 代码标识：保留 `plan`，不改

- 现状：`ModuleId`、`AssetKind`、`SessionBuildKind` 已经是 `"plan"`，路由是 `#/plans`（`shared/modules/registry.ts:9,38`、`shared/types.ts:25,28,257`、`server/assets/codecs.ts:10,59`）。Ptengine 的 AI 服务也叫 plan（`planId`、`plan-basics.ts`），英文界面也叫 plan。
- 不改成 `kikaku`：罗马字标识读的人少，也和全仓英文标识的风格不一致。Ptengine 的 `daiwari` 正是反例，代码注释里还要专门解释它。
- 不改成 `proposal`：Kumi 里「提案」容易和 AI 修订、待确认操作混淆。「采用」的语义放在操作名上（`adopt`），不放在类型名上。
- 唯一要注意的是和计费的 `plan`（订阅套餐，`server/billing/*`）重名。约定：企划相关的变量和字段一律写全，用 `planAssetId`、`fromPlanId`、`planRev`；计费那边保持 `billingPlan` 或 `subscriptionPlan`。不用为此改名。
- 三幕的 key 建议用 `messaging | outline | wireframe`，不沿用 Ptengine 遗留的 `context | daiwari`。§5.1 写的 `requirements` 也可以接受，因为它与 mastra 一致、便于对照搬运规则；但界面叫「诉求设计／Messaging」，key 用 `messaging` 更不容易误读。两者选一个，全仓统一。

---

## 5. 「生产可用」的 Kumi 企画必须具备的能力（不是 demo）

**A. 输入与新建**
1. 三种起点，句子带槽位。槽位从本体对象、背景记录和 Kumi 资产里挑，每项可以写「参考哪部分」的备注；可以附文件和广告截图（「从在投广告开始」没带图时，那句话不发）；可以选 LP 类型（五类加自填）、语言、设计规范、方法。
2. 新建时记住发起时所在的文件夹和团队／个人归属，复制可用，共享与权限沿用资产机制。

**B. 诉求设计**
3. 先联网调研再写（`web_search`／`web_fetch`），出处记完整 URL；三部分结构固定；完整性校验不过就补写，最多两轮，仍缺的如实标出；没有实测数据就不出数据卡。
4. 文案一批 20 条，8 种用途，「再来 20 条」先问方向；采用、避免、核心三种状态，再点一次退回候选；核心文案按「有效指定 → 第一条采用 → 第一条非避免」解析。
5. 行内编辑；单卡 AI 修改（1 或 3 个版本对照后应用）；对话里的整体修改**先对照、后应用**；方向变化后自动重写文案，并给出对照。
6. 查证来源：逐句四类来源加确信度；用户资料可以原地修正；补充说明可以在弹窗里改。
7. 前提信息的卡片能**存回本体**（竞品、画像、渠道、目标、数据洞察），存入后成为别的企画和别的 Agent 的上下文。
8. 至少一个画像才能往后走。

**C. 构成**
9. 页面偏好四条五档滑轨加标题和按钮形式；方法选择器（预设和团队自建两种，切换时询问是否按新方法重新生成）；按 LP 类型挂对应的类型技能。
10. 产出核心主张、诉求假设和区块列表，每块有角色、要点和**完稿文案**；看板操作齐全；单块重新生成可以附意见。
11. 整体重新生成后进入差异审阅，可以逐项或全部接受、拒绝；只接受了一部分时，下一轮以当前已存的稿为基线；审阅期间别处改了，就作废这份提案，并要求重新生成。
12. 至少 3 块才能往后走。

**D. 线框**
13. 每块一段 v4 HTML，与构成逐字对应；服务端生成公共骨架，用 lp-editor-core 校验；确认过的文案原样放进去；手机单列；图位带提示词和线稿配图。
14. 点选工具条、整体重新生成、撤销和重做、全屏、构成缩略栏联动；导出 HTML 和两份 CSV。

**E. 贯穿三幕**
15. 模拟用户：每幕可用，可选画像，默认和严格两档，结论可以「交给 AI 改」。
16. **过时判定**：digest 覆盖所引用对象的内容、简报渲染文本和上游产物；往后切换时询问保留还是重新生成；只追加未采用的候选不触发。
17. **修订与并发**：AI 和人的每次改动都是一笔可撤回的修订（复用 `module_revisions`），修订带 draftRev 条件写，旧 baseRev 拒收；在别处被改过时有提示，且不静默覆盖。
18. **长任务可恢复**：生成在服务端继续跑，断线或刷新后能接上进度并拿到结果（Ptengine 的 `streamInterrupted` 与轮询 history）。要满足多节点：状态进库，不靠单进程内存。
19. 全局 Agent 和 MCP 可以读企画、指定某一幕生成、按候选 hash 采用、保存，都受同一套校验。
20. 每次一次性调用（文案批次、单卡修改、查证、模拟、改写）都计量，并走积分闸。

**F. 交接与回流**
21. 「做成页面」：落地页首版用线框转成的 v4 页并套用设计规范；没有线框就建空白页，开场指令带构成全文和确认过的文案，只填进输入框、不自动发送。页面记录 `planAssetId`（加交接时的修订号）。一份企划可以做多页；交接过显示「已完成」，但不锁定。
22. 企划之后又改了：从企划再做一次时，往**同一页写一笔新修订**（没变化就不写），可以在页面版本里撤回。
23. 落地页的详情或发布页有「企划案信息」卡（前提信息摘要，加打开企划的按钮）。**落地页的 AI 会话和数据分析自动读入来源企划的前提信息**，用作解读和建议的依据。
24. 三语界面和三语产物，产物语言在一次请求内固定；商品名、品牌名保持原文。

---

## 来源（行业流程）

- [LP制作の流れ（stock-sun）](https://stock-sun.com/column/lp-production-flow/)
- [LP制作の流れと費用（sungrove）](https://www.sungrove.co.jp/lp-production-flow-cost/)
- [LP制作のポイント（sienca）](https://sienca.jp/blog/cro/lp-creating-point/)
- [ランディングページの作り方（web-kanji）](https://web-kanji.com/posts/landing-page-how-to-make)
- [issoh LP 制作](https://www.issoh.co.jp/service/web/lp/)
