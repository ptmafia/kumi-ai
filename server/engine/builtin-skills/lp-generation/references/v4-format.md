# v4 落地页格式（module_edit 写进去的 HTML 必须符合）

Kumi 的落地页源是一份「v4 格式」的 HTML：平台（服务端）与可视化编辑器用同一个引擎校验、补 id、编译。写错的结构整笔被拒（`invalid_ops`，结果里有 `rule` 与出错的那一步），按 `rule` 改了再提交。

## 1. 整份文档

```html
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="lpx-format" content="4">
<style type="text/tailwindcss" data-pt-id="theme">
@theme {
  --color-brand: #b4532a;
  --color-accent: #d6336c;
  --color-ink: #2b2420;
  --color-muted: #7a6f68;
  --color-surface: #ffffff;
  --color-tint: #faf4ee;
  --color-line: #e8ddd3;
  --font-sans: "Noto Sans JP", "Hiragino Sans", sans-serif;
  --font-serif: "Noto Serif JP", "Yu Mincho", serif;
  --text-display-1: clamp(1.75rem, 5vw, 2.75rem);
  --text-display-2: clamp(1.375rem, 3.6vw, 2rem);
  --text-lead: clamp(0.9375rem, 2.2vw, 1.125rem);
  --spacing-section-y: clamp(2.5rem, 6vw, 5rem);
  --radius-card: 0.75rem;
}
</style>
</head>
<body data-pt-id="root" class="flex flex-col bg-surface text-ink font-sans">
<section data-pt-name="ファーストビュー" class="bg-tint px-4 py-section-y">
<div class="mx-auto flex max-w-[1080px] flex-col items-center gap-6 md:flex-row">
<div class="flex w-full flex-col items-center gap-4 md:w-1/2 md:items-start">
<p data-pt-type="text" class="text-sm tracking-widest text-brand">SPRING COLLECTION</p>
<h1 data-pt-type="text" class="text-center font-serif text-display-1 font-bold leading-tight md:text-left">ゆらぐ季節の肌に、<br>やさしい保湿を。</h1>
<a data-pt-type="button" data-pt-track='{"eventName":"cta_hero","properties":[]}' href="#offer" class="flex min-h-12 w-full max-w-[420px] items-center justify-center rounded-card bg-brand text-base font-bold text-surface hover:opacity-90">初回限定セットを見る</a>
</div>
<img data-pt-type="media" data-pt-placeholder data-pt-image-prompt="洗面台に置かれた化粧水ボトル、柔らかい朝の光" src="" alt="商品イメージ" class="aspect-[4/3] w-full rounded-card object-cover md:w-1/2">
</div>
</section>
</body>
</html>
```

- `<html lang>` 写页面的目标语言（ja / zh-CN / en / ko …）。新建时把这样一份骨架作为 `module_create` 的 `initial` 传进去，语言、主题、第一个区块一次到位；不传则是一份带一个空区块的空白页（语言跟编辑器界面）。
- 页面里**不写 `data-pt-id`**：缺的由平台补（`module_read` 读回来的结构里能看到补好的 id，之后的改动用它们定位）。骨架里只有 `theme`（主题块）与 `root`（body）两个固定 id。
- `<head>` 里只有这几样：不加 `<link>`、`<script>`、别的 `<style>`。

## 2. 三层结构

`body` › **区块 section** › **容器 container** › **叶子 leaf**，只有这一套：

- **区块**：`<section>`，必须是 body 的直接子元素。`data-pt-name` 写给人看的名字（图层里显示，用用户的语言，例如「首屏」「お客様の声」）。区块里只放容器。
- **容器**：普通 `<div>`（可不写 `data-pt-type`，写就是 `data-pt-type="container"`），负责排版（flex / grid、间距、背景、`mx-auto max-w-[…]` 定内容宽度）。容器里可以再嵌**一层**容器，不能更深（区块 › 容器 › 容器 › 叶子 是最深的）。删掉区块的最后一个容器会连区块一起删。
- **叶子**：带 `data-pt-type` 的元素，四类，叶子里不能再放容器或叶子：

| 类型 | 写法 | 说明 |
|---|---|---|
| `text` | `<h1>`…`<h6>`、`<p>`、`<span>`、`<ul>` / `<ol>` 加 `data-pt-type="text"` | 里面可以有内联标记：`<strong>` `<em>` `<br>` `<span class>` `<a href>`、列表的 `<li>`（这些不带 id） |
| `media` | `<img>`、`<picture>`（PC / 手机换图）、内联 `<svg>`、`<video>` 加 `data-pt-type="media"` | 图片要写 `alt`；未落图用占位（见下） |
| `button` | `<a data-pt-type="button" href="…">` | 行动按钮；加埋点 `data-pt-track='{"eventName":"cta_hero","properties":[]}'`（值是 JSON，eventName 是埋点名），数据页按它统计点击 |
| `shape` | `<div data-pt-type="shape" class="…">` | 纯装饰的形状（分隔线、色块、圆点），靠 class 画 |

## 3. 样式：Tailwind class 与三个槽

- 只用 Tailwind v4 的 class，**不写 `style`**（唯一例外：`--pt-` 开头的自定义属性；其余内联样式会阻止发布）。
- 三个槽：**基础**（不带前缀，两端共用，按手机写）· **`md:`**（PC 覆盖，≥ 768px）· **`max-md:`**（只在手机）。PC 与手机不同就写 `基础 + md:`，例如 `flex-col md:flex-row`、`grid-cols-1 md:grid-cols-3`、`text-2xl md:text-4xl`。
- 状态前缀只用 `hover:` `focus-visible:` `active:` `disabled:`，与设备前缀一起时设备在前（`md:hover:underline`）。不用 `group-*` / `peer-*` / `focus:`（会被拒）。
- 颜色、字体、字号、间距、圆角**走 `@theme` 的 token**：主题里定义 `--color-brand`，class 就写 `bg-brand` / `text-brand` / `border-brand`；`--font-serif` → `font-serif`；`--text-display-1` → `text-display-1`；`--spacing-section-y` → `py-section-y`；`--radius-card` → `rounded-card`。**不要用 Tailwind 自带色板**（`text-gray-500`、`bg-red-600` 会被判错）——要新颜色先加进主题。
- 任意值（`[…]`）只用于尺寸：`w-[…]` `h-[…]` `max-w-[1080px]` `min-h-[…]` `aspect-[4/3]` `bg-[url(…)]`。
- 品牌色板 / 字体：本体里有品牌、设计规范类背景就取来写进 `@theme`；没有就按行业与地域的配色惯例定 5–8 个颜色 token。

改主题：`{ "op": "set", "id": "theme", "text": "@theme {\n  --color-brand: #b4532a;\n  …\n}" }`（整块替换）。改 body 的 class：`{ "op": "set", "id": "root", "classes": { "add": ["bg-surface"] } }`。

## 4. 开关属性

| 写法 | 作用 |
|---|---|
| `data-pt-hide="mobile"` / `"pc"` | 这一端不显示（尽量少用：两端内容应一致，只是呈现不同） |
| `data-pt-layout-mobile="scroll"` / `"stack"` | PC 网格 → 手机横滑 / PC 轮播 → 手机纵向平铺（写在容器上） |
| `<picture data-pt-type="media"><source media="(min-width:768px)" srcset="PC 图"><img src="手机图" alt="…" class="…"></picture>` | PC 与手机换图 |
| `data-pt-placeholder` + `data-pt-image-prompt="画面描述"` + `src=""` + `aspect-*` | 还没有图时的占位（编辑器里画占位框，用户可以换图）。**占位图会阻止发布**：做完要告诉用户哪些图要换 |
| `data-pt-opaque="text"`（写在 `<table>` 上） | 表格整体是一个叶子：结构锁定，`td` / `th` 的文字能改 |

## 5. 图片

- 用户上传的、Figma 导出的图片地址形如 `/api/landing-pages/<页面 id>/media/<sha>.png`，直接写进 `src`。
- 写进去的外部 `https://` 图片，平台会下载进这份页面的媒体库并改成上面那种地址（下不了的保持原样，页面检查里提醒）。
- 没有真实图片时用占位（上表），不要编造图片地址。

## 6. 组件

**内置组件**（`data-pt-component` 声明，设置写在 `data-pt-component-settings` 的 JSON 里，可重复的条目放 `_blocks`；放在容器里）：

| 组件 | 设置 | 条目 `_blocks` |
|---|---|---|
| `faq` | `title`、`style`（accordion / list）、`iconStyle`（chevron / plus） | `{ "type": "item", "settings": { "question", "answer"（可带简单 HTML）, "defaultOpen" } }` |
| `sticky-cta` | `buttonText`、`buttonUrl`、`text`、`showAfter`（滚动多少像素后出现）、`showOn`（mobile / all）、`align` | — |
| `countdown` | `endDate`（ISO 时间）、`showDays/Hours/Minutes/Seconds`、`labelDays…` | — |
| `carousel` | `layout`（hero / image）、`autoplay`、`interval`、`showDots`、`showArrows` | `{ "type": "slide", "settings": { "image", "title", "subtitle", "buttonText", "buttonUrl" } }` |
| `tabs` | `title`、`tabStyle`（underline / pill / boxed）、`defaultTab` | `{ "type": "tab", "settings": { "title", "content", "icon" } }` |

```
<div data-pt-component="faq" data-pt-component-settings='{"title":"よくある質問","_blocks":[{"type":"item","settings":{"question":"定期縛りはありますか？","answer":"いいえ。いつでも解約できます。"}}]}'></div>
```

**收集线索 / 报名**：用 Kumi 表单组件（提交进 Kumi 的表单资产，能看数据）——`<div data-pt-component="lib" data-pt-component-id="kumi-form" data-pt-component-settings='{"form":"<表单资产 id>"}'></div>`。表单要先发布，否则阻止发布；还没有表单时告诉用户先建一份表单（或在表单搭建里建好再回来）。

**组件资产（库组件）**：v4 源里不能有脚本。带交互、要在多份落地页复用的部件（自定义轮播、计算器、动画计数……），用 `lp_component_save { name, html, css, js, settings }` 存成组件资产，再把它返回的 `shell` 用 `module_edit` 插进容器：

```
<div data-pt-component="lib" data-pt-component-id="lp_component_…" data-pt-component-settings='{"title":"お客様の声"}'></div>
```

- 组件的 `html` 只有一个根元素、不带脚本与事件属性；设置项的值会作为**同名属性**写到根元素上（`title="お客様の声"`），`js` 从属性读（`el.getAttribute("title")`），`json` 类型的设置是 JSON 串。
- `js` 只在编辑器的组件沙箱与发布后的页面里运行；不能加载外部脚本。组件之后再改不影响已发布的页面，重新发布才更新。

## 7. 禁止项（整笔被拒或阻止发布）

- `<script>`、任何 `on*` 事件属性、`javascript:` / `data:text/html` 地址；
- `style` 属性（`--pt-*` 变量除外）、主题块以外的 `<style>`；
- 区块不在 body 下、容器嵌超过两层（区块 › 容器 › 容器 › 叶子 是最深的；一笔改动新带进来更深的嵌套会被拒，`rule` 为 `STRUCTURE`）、叶子里放结构、片段有多个根；
- 不认识的 `data-pt-component`、设置项名字或类型对不上。

## 8. 编辑操作（module_edit 的 change）

一笔 = 一个数组，按顺序执行，任一步失败整笔不生效。位置 `index` 是父元素里第几个子元素（从 0 开始；放到最后就写现有子元素的个数）。

| op | 写法 |
|---|---|
| `insert` | `{ "op": "insert", "parentId": "root", "index": 1, "html": "<section …>…</section>" }`——片段只能有一个根，根的层级要放得进父元素（区块进 `root`，容器进区块或容器，叶子进容器） |
| `replace` | `{ "op": "replace", "id": "pt-xxxx", "html": "<section …>…</section>" }`——整个替换，根元素沿用原来的 id |
| `set` | `{ "op": "set", "id": "pt-xxxx", "text": "新的文字（可带内联标记）", "attrs": { "href": "#offer", "alt": "…" }, "classes": { "add": ["md:text-left"], "remove": ["text-center"] } }`，三项按需写；`attrs` 里值写 `null` 是删掉这个属性 |
| `move` | `{ "op": "move", "id": "pt-xxxx", "parentId": "pt-yyyy", "index": 0 }` |
| `delete` | `{ "op": "delete", "id": "pt-xxxx" }` |

新建页面后 body 里有一个空区块：第一笔用 `replace` 把它换成首屏，之后一个区块一笔 `insert` 到 `root`。

## 9. 两个完整区块示例

**お客様の声（证明 · 高密度）**——PC 三列、手机横滑：

```html
<section data-pt-name="お客様の声" class="bg-surface px-4 py-section-y">
<div class="mx-auto flex max-w-[1080px] flex-col gap-6">
<h2 data-pt-type="text" class="text-center font-serif text-display-2 font-bold">ご愛用者さまの声</h2>
<div data-pt-layout-mobile="scroll" class="grid grid-cols-1 gap-4 md:grid-cols-3">
<p data-pt-type="text" class="rounded-card border border-line bg-tint p-5 text-sm leading-relaxed"><strong class="text-brand">★★★★★</strong><br>季節の変わり目でも、朝までしっとりが続きます。<br><span class="text-xs text-muted">30代・乾燥肌</span></p>
<p data-pt-type="text" class="rounded-card border border-line bg-tint p-5 text-sm leading-relaxed"><strong class="text-brand">★★★★★</strong><br>香りが控えめで、家族みんなで使っています。<br><span class="text-xs text-muted">40代・混合肌</span></p>
<p data-pt-type="text" class="rounded-card border border-line bg-tint p-5 text-sm leading-relaxed"><strong class="text-brand">★★★★☆</strong><br>ベタつかないのに、乾燥が気にならなくなりました。<br><span class="text-xs text-muted">20代・敏感肌</span></p>
</div>
<p data-pt-type="text" class="text-center text-xs text-muted">※ 個人の感想です。効果を保証するものではありません。</p>
</div>
</section>
```

**初回限定オファー（价格 · 行动）**——一个区块里两个容器：PC 左图右文（手机上下）、价格用强调色、按钮带埋点；下面分隔线 + FAQ 组件：

```html
<section data-pt-name="初回限定オファー" class="flex flex-col gap-8 bg-tint px-4 py-section-y">
<div class="mx-auto flex w-full max-w-[1080px] flex-col items-center gap-6 md:flex-row">
<picture data-pt-type="media" class="w-full md:w-1/2">
<source media="(min-width:768px)" srcset="/api/landing-pages/PAGE/media/0000000000000000000000000000000000000000000000000000000000000000.png">
<img src="/api/landing-pages/PAGE/media/1111111111111111111111111111111111111111111111111111111111111111.png" alt="トライアルセット" class="aspect-square w-full rounded-card object-cover md:aspect-[4/3]">
</picture>
<div class="flex w-full flex-col items-center gap-3 md:w-1/2 md:items-start">
<p data-pt-type="text" class="rounded-full bg-accent px-3 py-1 text-xs font-bold text-surface">初回限定</p>
<h2 data-pt-type="text" class="text-center text-display-2 font-bold md:text-left">7日間トライアルセット</h2>
<p data-pt-type="text" class="text-lead text-muted"><span class="line-through">通常 3,980円</span> → <strong class="text-display-2 text-accent">1,980円</strong>（税込・送料無料）</p>
<ul data-pt-type="text" class="list-disc pl-5 text-sm leading-loose"><li>いつでも解約OK</li><li>30日間返金保証</li></ul>
<a data-pt-type="button" data-pt-track='{"eventName":"cta_offer","properties":[]}' href="#order" class="flex min-h-14 w-full max-w-[420px] items-center justify-center rounded-card bg-brand text-lg font-bold text-surface hover:opacity-90">今すぐ申し込む</a>
</div>
</div>
<div class="mx-auto flex w-full max-w-[1080px] flex-col gap-6">
<div data-pt-type="shape" class="h-px w-full bg-line"></div>
<div data-pt-component="faq" data-pt-component-settings='{"title":"よくある質問","style":"accordion","_blocks":[{"type":"item","settings":{"question":"定期縛りはありますか？","answer":"いいえ。1回のみのお試しも可能です。"}},{"type":"item","settings":{"question":"返金はできますか？","answer":"30日以内なら全額返金します。"}}]}'></div>
</div>
</section>
```

（示例里的价格、评价、保证只示范写法；真实页面以用户给的为准，不要编造。）
