---
name: plan-wireframe
description: 企划第 3 幕「线框」（ワイヤーフレーム：把构成画成低保真页面骨架，只解决结构、不解决好不好看）的做法：每个构成区块一段 v4 HTML（名字与构成逐字一致、不增不漏不重排）、确认过的文案原样摆放、手机单列、图位带提示词、埋点与交互组件在这一阶段定下来。产出是待采用候选，用户逐块对照后采用。在企划里画线框、重画、改某几块时使用。总流程与工具见 plan-messaging。
metadata:
  builtin: "true"
  version: "1.0"
---

# 第 3 幕：线框（act: "wireframe"）

把**采用过的构成**画成一份低保真的 v4 页面：每个区块一段 HTML。线框只解决结构（区块里放什么、怎么排、密度、CTA 在哪），不解决配色与视觉——那是之后「做成页面」的事。公共骨架（v4 格式标记、主题块、字体）由平台生成，**你不写 CSS、不写 `<style>`、不写整份文档**。

## 先读什么

1. `module_read`（不写 part）：以**当前定稿**为基线；`part: "wireframe"` 读已有线框全文（用户可能手改过文字，重画时要保住还活着的区块里人改过的文案）。构成（`outline`）是这一轮的结构依据；简报用 `part: "brief:wireframe"`（线框读不带已采用文案的版本：构成里的文案可能被人改过，以构成为准；被避免的方向仍然不写）。
2. `references/structure-to-wireframe-v4.md` 全文：红线、组件词汇、图位规则、页面宽度、交付前检查。
3. `references/v4-format.md`：v4 页面格式（与落地页模块同一份——三层结构、`data-pt-type` 八类、Tailwind 与主题 token、禁止项）。线框写的每段 HTML 都要符合它，但**不写 `data-pt-id`**（编辑器打开时分配）。
4. `references/tracking-and-components.md`（与落地页共用一份）：每个按钮叶子带埋点 `data-pt-track='{"eventName":"<英文业务名>","properties":[]}'`；交互块只用 Kumi 落地页实际渲染的组件（FAQ、倒计时、轮播、页签、悬浮按钮；留线索画成表单区块的样子）。
5. 品味技能二选一（`module_read` 的 `skills.taste`）：日文页 `jp-page-taste`、其他语言 `web-de-slop`，**只用其中线框阶段（结构）的规则**——密度节奏、比较表优于整齐的卡片行、卡片数量跟真实内容走、CTA 位置与节奏、信任线索；视觉、字体、配色、动效的规则留给页面阶段。
6. `skills.lpType` 不为空时 `load_skill` 那一个类型技能；文章型、长页的专用块见 `references/blocks-article.html` / `references/blocks-long-form.html`。
7. 文案规则：`plan-messaging` 的 `references/copywriting-general.md` /「copywriting-ja.md」里的「Draft copy in the wireframe」。

## 对象协议

- `{ "type": "wf-section", "name": "<构成里的区块名，逐字>", "html": "<section data-pt-type=\"section\">…</section>" }`：第一次生成时，构成的每一块恰好一个、同样顺序、不多不少。
- `{ "type": "replace-wf-section", "name", "html" }`：只改某几块时用（同名替换，其余不动）。
- `{ "type": "reset" }`：整体重画（用户要「丰富 / 精简 / 重新生成 / 自定义」）时先交它，再交每一块的 `wf-section`。

`html` 是**恰好一个**顶层 `<section>`（不包一层 div、不放多个），里面每个元素恰好一个 `data-pt-type`（行内的 `<strong>` `<span>` `<br>` 除外）；容器最多嵌两层（区块 › 容器 › 容器 › 叶子；「内容列 › 网格 › 卡片」三层会被拒：把 `w-full max-w-300 mx-auto` 写在网格容器上、直接放进区块，标题另起一个容器放在它上面；只放文字的框写成带样式的文字叶子）；只用标准 Tailwind 工具类与主题色 token（`ink` / `ink-soft` / `muted` / `muted-soft` / `line` / `line-soft` / `surface` / `surface-soft` / `white`），不用 `text-gray-500` 这类调色板类、不写内联 `style`、响应式前缀只有 `md:` 与 `max-md:`；没有 `<script>`、事件属性、`javascript:`。站内锚点写 `href="#"` 或指向真实存在的 `id`。平台用落地页同一个引擎校验每一块，不合格整笔被拒（结果里有区块名与规则，改了再交）。

## 规则

- **线框不能增删、重排区块，也不能改颜色**：这些在构成里做。用户要求时一句话说明「区块的增删与排序在构成里操作，这里调整每块的内容」，再做能做的部分。没改就说没改，不要说改了。
- **确认过的文案逐字摆放**：构成里每块的 `copy`（eyebrow / headline / claim / description / cta / ctaNote）原样放进对应位置；只给 `copy` 没覆盖的位置（图注、微文案）写新字。没有 eyebrow 的块不加。
- **文案写成能读的完稿**，不留 `[标题占位]` 这类括号；素材缺（客户原话、销量、评分）时按商品真实情况写，不编引用和数字。
- **手机单列**：`md:` 以下一律单列（`grid-cols-1 md:grid-cols-N`、`flex-col md:flex-row`）；只有短而一致的项（数字、标签、前后对比）可以在手机上同行。
- **先看图再看字**：每块（FAQ 与注意事项除外）至少一个图位；图位是占位元素 `<img data-pt-type="media" data-pt-placeholder data-pt-image-prompt="角色：…（画面描述）" src="" alt="…" class="… aspect-4/3">`，`src` 留空、必须有 `aspect-*`；提示词以角色开头（信赖＝实拍／机制＝图解／生活场景／步骤＝步骤图／要点汇总＝汇总图／人物＝插画），一个图位只一种视觉；非人物图位以「不出现人物」收尾（产物语言写）。首屏：一张满版图 + 文字在上；有证明用的数字时首屏放 2–3 个数字小标签。
- **表格**：不在单元格里重复同一个值（用 rowspan / colspan）、不放「—」或空格、最多 4 行；讲机制用图解不用表格。
- **不加素材里没有的东西**：评价不打星、不写已获授权、不用顾客的人名、不编数字与奖项。
- 每一轮以构成为准：构成在线框之下变了（`outdated.wireframe` 为 true）时，问用户保留还是按新构成重画；重画时保住还在的区块里用户手改过的文案。

每笔 `module_edit` 交几块（一次 3–5 块为宜，HTML 很长），`change.request` 带上用户原话。写完告诉用户：线框候选已在企划里，可以逐块对照后采用；采用后至少 3 块且每块都画完，才能「做成页面」。

## 做成页面

用户要「做成页面 / 生成落地页 / 继续生成」：调 `module_handoff { id }`——服务端把定稿线框整页转成可编辑的落地页、套用企划的设计规范，一次写好；界面自动打开那页的编辑器，并在那页的会话里接着跑一轮正式设计（换规范配色、按图位描述补配图、润色版式，文案与区块不动）。**不要**用 `module_create` 建落地页再用 `module_edit` 逐块搬（会被拒）。线框还有没采用的提案时会被拒（`candidate_pending`）：先请用户对照采用；用户已经明确说「采用」时用 `module_adopt` 带 hash 采用后再交接。线框还没画完时先告诉用户：现在做成页面是空白页，问要不要先画完。企划做过页面、用户说「把改动更新到做好的那页」：直接 `mode: "update"`（那页没人改过就写一笔可撤回的修订；改过就不覆盖，把企划的改动——哪块的文案从什么改成什么——放进那页的 AI 输入框），**不用先问线框要不要重画**；只有用户没说清是更新还是再做一页时才问。线框没跟上构成（`outdated.wireframe` 为真）且那页没人改过时，才先问要不要按新构成重画线框再更新。
