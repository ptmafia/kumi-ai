# Kumi 品牌标志

来源：品牌图 [`docs/brand/brand-sheet.png`](brand/brand-sheet.png)。全部素材是按这张图**重绘的矢量**，不嵌位图；
由 `npm run gen:brand`（`scripts/brand/gen-brand.mjs`）从几何参数、字标轮廓与 `src/styles/tokens.css` 的颜色生成，`tests/brand.test.ts` 检查生成物与源一致。
商标与域名的核实见 [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md)「品牌」。

## 标志的构成

三个人手拉手围成一圈：三个圆点等距排在一个圆上（互成 120°，顶上那个略向右偏 8°），三段弧把它们连起来。
每段弧是「外缘同心圆 − 偏心内圆」围出的月牙：从一个圆点出发、粗端贴着它，顺时针收细到下一个圆点前；圆点与弧之间留一圈等宽的空隙。

| 参数（原图像素）          | 值                                         |
| ------------------------- | ------------------------------------------ |
| 顶部圆点方向              | −82.2°（屏幕坐标，0° 向右、顺时针为正）    |
| 圆点所在圆半径 / 圆点半径 | 93.75 / 39.2                               |
| 圆点与弧的空隙            | 9.75（favicon 加宽到 17，16px 下也分得开） |
| 弧外缘半径                | 114.9                                      |
| 弧内缘                    | 圆心朝下一个圆点方向偏 37.2，半径 73.2     |

参数是对品牌图逐像素拟合出来的（`scripts/brand/geometry.mjs`）：重绘的标志栅格化后与原图色块的 IoU 为 0.89，
差别在边缘 1–2px，来自原图本身不完全对称。

### 颜色（逐像素取色）

| 部分                     | 渐变（起 → 止）                                                                      | token                |
| ------------------------ | ------------------------------------------------------------------------------------ | -------------------- |
| 两个深色圆点（顶、左下） | `#3D55B5` → `#1F3580`，自上而下                                                      | `--logo-dot-*`       |
| 浅色圆点（右下）         | `#AAB7FA` → `#8B9BF3`                                                                | `--logo-dot-light-*` |
| 右弧（顶 → 右下）        | `#2F47A6` → `#415ED0`，从粗端到细端                                                  | `--logo-arc-1-*`     |
| 下弧（右下 → 左下）      | `#7A8CF0` → `#3D55C8`                                                                | `--logo-arc-2-*`     |
| 左弧（左下 → 顶）        | `#5164EA` → `#5A6EEB`                                                                | `--logo-arc-3-*`     |
| 白色版（深色底）         | 圆点 `#FFFFFF` → `#E3E7FB`、浅色圆点 `#E6E9FC` → `#B4BFFA`、弧 `#C7D0FC` → `#98A6EE` | `--logo-white-*`     |
| 应用图标底               | `#3852B8` → `#11296C`，左上 → 右下                                                   | `--logo-tile-*`      |
| 字标                     | `#1F2937`                                                                            | `--brand-ink`        |

`--logo-*` 只给标志用，业务代码不引用，也不进应用模板主题。应用图标底比色板里的 `#3B5BDB → #1E3A8A` 暗一些：按图里实际的颜色取，换成色板值会显得发亮、和图不像。

### 字标

「Kumi」用 **Newsreader**（Production Type，SIL OFL 1.1，见 `THIRD_PARTY_NOTICES.txt`）的 wght 560、opsz 42 实例，**转成轮廓**（`scripts/brand/wordmark.json`），运行时不加载字体。

选它是因为：系统宋体（Songti SC）的拉丁字母比图里细、宽（IoU 0.27），而且是 Apple 的系统字体，不能转成轮廓随产品分发；开源衬线体里逐个比对（同高度栅格化后算 IoU），Newsreader 0.81 最接近（Source Serif 4、Literata、Crimson Pro、Libre Caslon 都在 0.66 以下）。
换字重或字体：按 `scripts/brand/outline-wordmark.py` 头部的说明重跑一次，再 `npm run gen:brand`。

## 组合与用法

| 版本                                             | 用在                                                                                                       |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| 横版（标志 + 字标，`logo.svg` / `KumiLogo`）     | 有横向空间的地方：展开的侧栏、窄屏顶栏、登录 / 注册 / 邀请页、授权同意页、公开分享页、出错页与连接失败页 |
| 只有标志（`symbol.svg` / `KumiMark`）            | 小位置：收起的侧栏、启动页、首页问候语上方；Kumi 自己的头像（会话列表、署名）                            |
| 竖版（`logo-stacked.svg`、单色 `logo-mono.svg`） | 方形版位（分享图、印刷）                                                                                   |
| 应用图标（`app-icon.svg`）                       | 浏览器图标、主屏幕图标                                                                                     |

比例（单位 H = 标志高度）：横版字标 K 高 0.652H、与标志间距 0.262H，K 的竖向中心对齐标志中心；竖版字标 K 高 0.41H、与标志间距 0.074H，水平居中。

- **留白**：四周至少留 0.25H（横版里标志与字标的间距大致就是这么宽）。
- **最小尺寸**：标志 16px（16px 以下用 favicon 版：无渐变、空隙加宽）；横版高度不小于 16px（字标 K 约 10px）。
- **浅色底**（canvas、surface、白）用彩色版；**深色底**用白色版（`symbol-white.svg`、`logo-white.svg`）或应用图标；单色印刷 / 需要跟随文字颜色时用单色版（`currentColor`）。
- **不要**：拉伸或压扁（组件按高度等比缩放）；旋转标志；改圆点或弧的颜色、给它们换别的渐变；加描边、投影、发光；把字标换成别的字体或用文字重打「Kumi」；把彩色版放在照片或品牌蓝底上（用白色版）。

## 在代码里

`src/components/brand/KumiLogo.tsx` 是全产品唯一的品牌标记组件（`tests/brand.test.ts` 防止旧的「K」圆形标记、`BrandMark`、`font-brand` 字标回来）：

- `<KumiMark size={20} variant="color" | "mono" | "white" | "app-icon" title?="Kumi" />`：只有标志。不给 `title` 时是装饰（`aria-hidden`）。
- `<KumiLogo height={20} variant="color" | "mono" | "white" layout="horizontal" | "stacked" />`：标志 + 字标，读屏念「Kumi」。

颜色取自 tokens 的 CSS 变量，组件里不写色值（design-lint 规则 1）。几何在 `kumi-logo.generated.ts`，由 `npm run gen:brand` 生成，不要手改。

## 色板

| token         | 值        | 用途                                                                                    |
| ------------- | --------- | --------------------------------------------------------------------------------------- |
| `--brand-600` | `#3B5BDB` | 强调色 `--accent-ink`：焦点环、链接、导航「当前」细条、计数徽标、未读点、步骤点、进度条 |
| `--brand-500` | `#6366F1` | 只给标志与品牌素材（白底 4.47:1，不够当文字）                                           |
| `--brand-300` | `#A5B4FC` | 只给标志与品牌素材（装饰）                                                              |
| `--brand-100` | `#E0E7FF` | 强调浅底 `--accent-soft`、`--info-bg`                                                   |
| `--brand-ink` | `#1F2937` | 只给字标                                                                                |

**主按钮一律墨色**（design-lint 规则 13）：品牌蓝只做点缀，不做主按钮。Agent 标识色 `--agent-blue-*` 保留原来的墨靛 `#3D4F8C`，不跟品牌色走。

### 墨色

界面文字是暖墨 `--ink #2B2926`，不用色板里的 `#1F2937`：两者明度几乎一样（L* 16.7 / 16.3、白底对比度 14.5 / 14.7），
但色相一暖一冷（b* +2.3 / −10.4，ΔE2000 = 10.7），而 `ink-2`…`ink-4`、边框与底色全是暖调——只换 `ink` 会让正文和整套纸色脱节。`#1F2937` 只用在字标上。

### 对比度（WCAG 2.x）

| 前景      | 背景                            | 对比度 | 结论                                                           |
| --------- | ------------------------------- | ------ | -------------------------------------------------------------- |
| brand-600 | 白 surface                      | 5.67:1 | 文字 AA ✓                                                      |
| brand-600 | canvas `#FAF8F4`                | 5.34:1 | 文字 AA ✓                                                      |
| brand-600 | surface-2 `#F3EFE7`（侧栏）     | 4.94:1 | 文字 AA ✓                                                      |
| brand-600 | accent-soft / info-bg `#E0E7FF` | 4.60:1 | 文字 AA ✓（信息徽章、选中的芯片）                              |
| brand-600 | selected `#E8E2D6`              | 4.39:1 | 只够非文字（焦点环、细条 ≥ 3:1 ✓）；不要在选中行上用品牌蓝写字 |
| 白字      | brand-600                       | 5.67:1 | 计数徽标 ✓                                                     |
| brand-500 | 白                              | 4.47:1 | 非文字 ✓，文字 ✗（所以不进界面）                               |

键盘焦点是 2px 的 `accent-ink` 描边、偏移 2px（`base.css` 的 `:focus-visible`），输入类控件另有 3px 的 `accent-ring` 光晕（`shadow-focus`）或边框变成 `accent-ink`；描边对所有底色都 ≥ 3:1。

## 文件清单

`public/` 根目录（浏览器默认会请求的）：`favicon.ico`（16 / 32 / 48）、`favicon.svg`、`apple-touch-icon.png`（180，满版、无圆角，由 iOS 加遮罩）、`site.webmanifest`。

`public/brand/`：

| 文件                                                      | 内容                                                 |
| --------------------------------------------------------- | ---------------------------------------------------- |
| `symbol.svg` / `symbol-mono.svg` / `symbol-white.svg`     | 标志：彩色、单色（`currentColor`）、白色（深色底）   |
| `logo.svg` / `logo-white.svg`                             | 横版：彩色、白色                                     |
| `logo-stacked.svg` / `logo-mono.svg`                      | 竖版：彩色、单色                                     |
| `app-icon.svg`                                            | 应用图标（圆角 = 边长 × 22.5%）                      |
| `favicon.svg`                                             | 小尺寸版：无渐变、空隙加宽、标志放大到 74%           |
| `icon-192.png` / `icon-512.png` / `icon-maskable-512.png` | manifest 图标（maskable 版标志缩到 50%，留出安全区） |
| `og-image.png`                                            | 1200×630 分享卡片（还没接 `og:image`，见上线待办）   |

`theme-color`（`index.html`）与 manifest 的 `theme_color` / `background_color` 都是暖纸色 `--canvas #FAF8F4`：浏览器工具栏、安装后的窗口标题栏与启动画面和界面一致，不用品牌蓝。

## 应用图标（用户做的应用）

用户做的应用不长成 Kumi。应用模板的 `public/icon.svg`（`server/engine/builtin-skills/app-creator/templates/vite-ts/public/icon.svg`）是中性占位：米灰圆角方块 + 窗口线框，根元素带 `data-kumi-placeholder`，由 `npm run gen:brand` 生成，改了之后要 `npm run gen:skills`。

- 发布时认出占位图标就不内联成应用图标（`server/engine/cloudflare-publish.ts` 的 `iconDataOf`；应用自带图标超过 64 KB 也不用）；应用单独打开时浏览器标签页仍显示这个占位。
- 应用没有自己的图标时，Kumi 在「工作空间」菜单与提到侧栏的应用、收起的图标栏、全部应用、商店、⌘K、应用设置、授权页、资产库的应用缩略图里画**名字首字 + 底色**（`src/features/apps/AppIcon.tsx`）：与 Agent 默认头像同一套规则——首字按字素取（中日文汉字、假名、合成表情都不拆开），拉丁字母大写；底色是 Agent 标识色 blue / violet / teal 之一，按名字确定地取（`shared/app-icon.ts`，FNV-1a），同一个应用在各处颜色一致。
- 应用要自己的图标有两条路：在应用设置「基本信息」里点大图标「更换图标」（内置图标 + 底色、表情，或上传图片；`shared/app-icon-custom.ts`），设了之后再发布也保留；或在应用源码里整个替换 `public/icon.svg`（SVG / PNG / WebP，≤ 64 KB，不带占位属性）。

## 对照

`npm run gen:brand` 之后，把 `docs/brand/brand-sheet.png` 与生成的 SVG 同尺寸并排渲染对比（主标志、ICON / SYMBOL、应用图标、单色四格），确认 IoU 与边缘差异没有变差。
