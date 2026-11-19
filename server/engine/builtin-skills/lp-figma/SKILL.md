---
name: lp-figma
description: 照 Figma 设计稿还原 Kumi 落地页。当用户贴出 Figma 链接（figma.com/design/… 或 /file/…）、说「照这个设计稿做落地页」「把 Figma 还原成页面」时使用。用 figma_read 读节点与导出图片，按 v4 三层结构一个顶层区域一笔 module_edit 生成；有手机稿就对应 max-md / 基础槽，没有按规则折叠。没连 Figma 时引导用户在同一个对话里连上再继续。
metadata:
  builtin: "true"
  version: "1.0"
---

# 照 Figma 还原落地页（lp-figma）

和 `lp-generation` 一起用：页面格式、编辑操作、组件都按 `lp-generation` 的 `references/v4-format.md`（先读它）；这里只讲「从设计稿到 v4 页」怎么做。还原的是**用户的设计**：文案、配色、字体、间距照稿子来，不按策略库重新企划（用户要求优化时再参考 lp-generation 的策略）。

## 1. 读设计稿

1. **先读、后建页面**：直接 `figma_read { url }`（链接里带 `node-id` 就直接读那个 Frame）。还没建页面时它先确认 Figma 连没连上（没连见第 2 步，这时不要建页面）；连上了、要读节点（会导出图片、要存进页面）时它会说先建页面——这时再 `module_create`（名字用设计稿的名字），用同样的参数再调一次 `figma_read`。不带节点读概览不需要页面。
2. 结果是 `figma_not_connected`：工作空间还没连 Figma。用用户的语言告诉他：打开结果里的 `connectUrl`，按 `steps` 生成个人访问令牌（只读）填进去；`canConnect` 为 false 时请工作空间所有者来填。**不要让用户把令牌贴在对话里。** 用户说填好了再调一次 `figma_read`。
3. 链接没带节点时结果是概览 `pages`（每页的顶层 Frame 与尺寸）：用 `ask_user` 请用户选要还原的 Frame。宽 ≥ 1024 的多半是 PC 稿、≤ 480 的是手机稿，名字里常有 PC / SP / Desktop / Mobile——同一页的 PC 与手机稿**一起读**（`nodeId` 逗号分隔）。
4. 其他错误：`figma_forbidden`（令牌失效或这个账号打不开这份稿子，请用户换令牌）、`figma_not_found`（链接不对）、`figma_too_large`（连浅层结构都读不下：先不带节点读概览，再按其中某个 Frame / 区域的 `nodeId` 读，或请用户给更小区域的链接）——照结果里的话告诉用户。

`figma_read` 返回的每个 Frame 有 `layout`：节点树的布局要点——`type`、`name`、尺寸 `w`/`h`、自动布局 `layout`（`mode` row / column、`gap`、`padding` [上右下左]、`justify`、`align`、`wrap`）、`sizing`（fill / hug / fixed）、`fill`（背景色）、`color` 与 `font`（文字）、`radius`、`stroke`、`shadow`、自由摆放时的相对坐标 `x`/`y`；导出成图片的节点带 `image`（Kumi 媒体地址，直接写进 `src`）。`exportLater` 里的节点超过了一次导出的上限：还原到那些区域时用它们（或所在区域）的 `nodeId` 再读一次就会导出；`exportFailed` 里的导出失败了，用占位图并告诉用户。结果带 `truncated` 时说明太大没展开完：已展开的照常还原，没展开的区域（只有名字和尺寸、没有 children）用它的 `nodeId` 再读。

## 2. 定主题

先通读一遍 Frame，统计出现最多的颜色与字体，用 `set id: "theme"` 写进 `@theme`（或新建时放进 `initial` 骨架）：

- 颜色 → `--color-brand`（主按钮 / 强调）、`--color-ink`（正文字色）、`--color-muted`、`--color-surface`（底色）、`--color-tint`（浅色区块底）、`--color-line`、`--color-accent`……命名按用途，不按色值。
- 字体 → `--font-sans` / `--font-serif` / `--font-display`（Figma 的字体名，后面接通用族兜底）。
- 反复出现的大标题字号 → `--text-display-1` / `--text-display-2`（PC 与手机稿都有时用 `clamp(手机值, vw, PC值)`）；区块上下留白 → `--spacing-section-y`；卡片圆角 → `--radius-card`。
- `<html lang>` 用设计稿文字的语言。

## 3. 切区块

页面 Frame 的**顶层子节点**一般就是一个个区块（首屏、卖点、评价、价格、FAQ、页脚……），每个生成一个 `<section>`，`data-pt-name` 用节点名或按内容起的名字（用户的语言）。设计稿里的嵌套多于两层容器时要压平：区块 › 容器 › 容器 › 叶子 是最深的。

一个区块一笔 `module_edit`（新页面第一笔 `replace` 掉自带的空区块，之后 `insert` 到 `root`），`label` 写「还原：首屏」这样的话。

## 4. 节点 → v4

| Figma | v4 |
|---|---|
| 自动布局 row / column | 容器 `flex` / `flex flex-col`；`gap` → `gap-*`，`padding` → `pt-* pr-* pb-* pl-*`（像素 ÷ 4 取整：24px → `gap-6`，40px → `py-10`）；`justify` / `align` → `justify-*` / `items-*`；`wrap` → `flex-wrap` |
| 等宽的多列卡片 | `grid grid-cols-1 md:grid-cols-N gap-*` |
| `sizing.w = fill` | `w-full` / `flex-1`；`fixed` → `w-[…px]`；`hug` 不写 |
| 自由摆放（有 `x`/`y`、没有自动布局） | 按位置读出行列关系，改写成 flex / grid；不要整页用绝对定位 |
| TEXT | 文字叶子：最大的标题 `<h1>`，区块标题 `<h2>`，其余 `<p>` / `<span>`；`font.size` → `text-*` 或主题 token，`weight` → `font-bold` 等，`lineHeight` → `leading-*`，`align` → `text-center` / `text-right`，`color` → 主题颜色 class。文字**逐字照搬**设计稿 |
| 按钮（名字含 Button / CTA / ボタン，或「带填充的容器 + 一行文字」） | `<a data-pt-type="button" href="…" data-pt-track='{"eventName":"cta_…","properties":[]}'>`（埋点值是 JSON，eventName 是埋点名）；链接目标稿子里没有就写 `#` 并在收尾时问用户 |
| 带 `image` 的节点 | `<img data-pt-type="media" src="image 地址" alt="…">`，宽高比写 `aspect-[w/h]`；图标保持原尺寸（`size-6` 等） |
| 背景是图片的区块（区块底层是一张大图、上面压着文字） | 容器上 `bg-[url(图片地址)] bg-cover bg-center`，文字照常放叶子 |
| 纯色块、分隔线 | `<div data-pt-type="shape">` |
| `fill` / `radius` / `stroke` / `shadow` | `bg-*`（主题色）、`rounded-*`（16px → `rounded-2xl`，或 `rounded-card`）、`border border-*`、`shadow-*`（就近取） |

颜色一律用主题 token 的 class，不写 Tailwind 自带色板，也不写 `style`。

## 5. PC 与手机

- **两份稿都有**：基础槽按**手机稿**写，PC 稿不同的地方加 `md:`（例如手机 `flex-col`、PC `md:flex-row`；手机 `text-2xl`、PC `md:text-5xl`；手机图换 PC 图用 `<picture>` 两个 source）。只在手机稿里出现的元素加 `data-pt-hide="pc"`，只在 PC 稿里的加 `data-pt-hide="mobile"`（尽量少：两端内容应该一致）。
- **只有 PC 稿**：按规则折叠——横排改成 `flex-col md:flex-row`，多列改成 `grid-cols-1 md:grid-cols-N`（横向很多的卡片可以 `data-pt-layout-mobile="scroll"`），大字号用主题的 `clamp()` token 或 `text-3xl md:text-5xl` 这样分两档，左右留白手机上收到 `px-4`，图片 `w-full`。
- **只有手机稿**：基础槽照手机稿写，PC 上用 `md:max-w-[…] md:mx-auto` 把内容收在中间，必要时多列。

## 6. 收尾

`module_read` 看一遍结构，对照设计稿检查有没有漏区块、漏文字、漏图。告诉用户：还原了哪些 Frame、哪些地方做了近似（自由摆放改成了 flex、没导出的图用了占位、链接目标待定）、在哪打开（`open`），请用户在编辑器里对照 PC / 手机两种宽度看一下。
