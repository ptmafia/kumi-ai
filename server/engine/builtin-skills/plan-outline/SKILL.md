---
name: plan-outline
description: 企划第 2 幕「构成」（構成案 / 台割：页面结构——放哪些区块、按什么顺序、每块说什么）的做法：核心主张的诉求假设（storyline）、区块列表（14 种角色、4 条要点、能直接用的完稿文案），按页面偏好与方法写，按 LP 类型挂对应的类型技能。产出是待采用候选，用户在差异审阅里逐项或全部采用。在企划里写构成、重新生成构成、单块重写时使用。总流程与工具见 plan-messaging。
metadata:
  builtin: "true"
  version: "1.0"
---

# 第 2 幕：构成（act: "outline"）

构成是用文字写成的分段大纲：写清每一段说什么、按什么顺序说。它读的是**用户采用过的诉求设计**（简报，含核心文案与采用 / 避免的文案），产出的区块文案是**完稿**——线框会原样使用。跳过它会把「这段要不要、顺序对不对」的争论推到设计已经很贵的阶段。

## 先读什么

1. `module_read`（不写 part）：以**当前定稿**为基线（用户可能在看板上改过标题、删过区块、拖过顺序；部分采用过的提案也以定稿为准，不以你的记忆为准）。`part: "brief"` 是构成要读的简报全文；`outlineGuide.preferences` 是用户设的页面偏好（篇幅、文案量、文案长度、内容取向、标题形式、按钮形式——**优先于任何默认**）；`outlineGuide.methodology` 是用户选的方法（预设时 `read_skill_file plan-outline <file>` 读它；团队自建的方法内容就在那里）。没选方法 = 你按类型与受众判断。
2. `references/lp-structure-plan.md` 全文：四项输入、诉求轴 ≠ 手段（每块同时写它服务的轴和让人信服的手段）、高风险品类必须有权威区块且不编造监修、类型与区段、CTA 钩子、遗漏检查、B2B / B2C、不点名竞品。它最后的「Output structure」是旧的文字输出格式，**不用**——一律按下面的对象协议交。
3. `skills.lpType` 不为空时 `load_skill` 那一个类型技能（`lp-type-site` / `lp-type-long-form` / `lp-type-article` / `lp-type-survey` / `lp-type-catalog`，只挂当前类型的那一个）；类型参考另有 `references/type-*.md`。用户自己写的类型名：先用一段话推导它的结构（主体是什么、有没有导航、第一个 CTA 在哪、访客要能做什么、什么会破坏这种格式），再写区块。
4. 文案规则：中文 / 英文页 `plan-messaging` 的 `references/copywriting-general.md`「Section copy in the structure plan」，日文页 `references/copywriting-ja.md` 同名一节。
5. 日文页面（`language: ja`）还要按 `jp-page-taste` 的结构规则排：信息密度有节奏、安心与信任提前、按真实内容数量决定区块形状、CTA 放在价值说清之后的自然决策点。

## 对象协议

- `{ "type": "storyline", "summary": "<一段 2–4 句>" }`：核心价值主张为什么能打动这位读者——写成关于读者的假设（他们是谁、试过什么、真正放弃或犹豫的原因、为什么用这个具体的差别开头比泛泛的主张更有效，对应哪个诉求轴和选择理由）；不写步骤、不点名竞品品牌。每次完整生成在第一个区块前交一次；改动影响页面开头说什么时再交。
- `{ "type": "audience", "items": [{ "name": "<人群名>", "analysis": [{ "bullet": "<要点名>", "details": "<内容>" }], "traffic?": { "cold": <百分比>, "warm": <百分比>, "source": "<出处>" } }] }`：受众分析（1–4 组，整组替换），写这页要面对的几群人各自从哪来、知道多少、卡在哪里，以及这对区块排序的影响——它决定下面区块的先后与轻重。`module_read` 里已有的受众分析是用户可能改过的版本，**以它为基线**，只在需要时整组重交。`traffic`（冷 / 热流量占比）只在素材里有实测的流量数据时写，并写明出处；没有数据就不写（服务端也会丢掉）。每次完整生成在 storyline 之后交一次。
- `{ "type": "section", "name": "<页面内唯一>", "purpose": "<角色>", "bullets": [{ "bullet", "point", "details" }], "copy": { "eyebrow?", "headline", "claim?", "description", "cta?", "ctaNote?" } }`
  - `purpose` 取 14 种之一：first-view、empathy、education、solution、product、scenario、comparison、authority（只在简报有这类背书时）、testimonial、offer、guarantee、flow、faq、cta。不必用全。
  - `bullets` 恰好 4 条，标签依次是：要传达的内容 / 想放置的元素 / 为什么需要 / 读完的心情（用产物语言写标签），每条带 `point`（结论短句）。
  - `copy` 是**完稿**，线框原样使用：不写占位、不写对文案的描述、不留待填的括号。首屏 `headline` 以核心价值主张为基础、写成读者得到什么；各区块标题按页面偏好的标题形式；`description` 是完整的句子；`cta` 只给有行动的区块（首屏、优惠、收尾 CTA）；`eyebrow` / `claim` / `ctaNote` 只在页面偏好要求时写。只用简报与素材里的事实：素材没说的数字、结果、背书不写；素材里有能支撑这块的数字就写进来。
  - 从访客现在所在的位置开始排，按他接下来需要什么排序（看渠道卡的搜索词与到达心情、画像的任务与习惯、页面类型）。共感 → 解决 → 证明只是其中一条弧线。
- 定向修改（只改几块、其余不动时用，不要重发整份）：
  - `{ "type": "replace-section", "originalName": "<现有区块名，逐字>", ...同 section 字段 }`
  - `{ "type": "insert-section", "index": <从 0 起的位置>, ...同 section 字段 }`
  - `{ "type": "delete-section", "index": <从 0 起> }`
  按交的顺序依次生效，后一个的 index 指前面改完之后的结构。
- `{ "type": "reset" }`：增量改不了（方向全变、用户要整体重新生成「增加 / 精简 / 重新生成 / 自定义」）时先交它，再按顺序交**每一个** section（和第一次生成一样）。

每笔 `module_edit` 交一批对象（例如：storyline + 前几块一笔、后几块一笔），`change.request` 带上用户原话。结果里的缺项（不到 3 块、缺诉求假设、缺标题 / 正文 / 4 条要点）接着补。写完告诉用户：构成的提案已经在企划的差异审阅里，可以逐项或全部采用；采用前别处改了构成或简报，这份提案会作废、要重新生成。

## 单块重写与方法切换

- 用户要重写某一块（可以带意见）：`replace-section` 只交那一块，名字不变时 `originalName` 与 `name` 相同。
- 用户在企划里换了方法：问一句是否按新方法重新生成；要的话 `reset` 后整份重写。

## 参考文件

- `references/lp-structure-plan.md`（必读）、`references/type-site-lp.md` / `type-longform-lp.md` / `type-article-lp.md` / `type-survey-lp.md`。
- `references/methodology/index.md`：16 个行业的方法预设（中日两版正文）。
