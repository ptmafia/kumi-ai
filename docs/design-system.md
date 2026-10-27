# Kumi 主题规范（design system）

这份文档写的是 Kumi 的视觉规则：颜色、文字、间距、圆角与阴影、图标、动效、层级，以及暗色模式。
取值的唯一来源是 `src/styles/tokens.css`（`@theme` 把变量映射成 Tailwind 类）；交互规则（对话框、按钮位置、吸顶、截断、点击目标）见 `docs/ui-patterns.md`，文案见 `docs/copy-style.md`，标志与色板见 [brand.md](brand.md)。
能机械检查的部分由 `tests/design-lint.test.ts` 守住（规则编号写在各节末尾，汇总见第 11 节）。

## 0. 方向

- **暖纸色基调**：画布是带暖调的纸色（canvas），卡片与输入是白（surface），悬停、选中、次级底色都是米灰，不用冷灰。
- **墨色为主、品牌蓝为点**：主按钮是近黑的墨色（`bg-ink`），不是品牌色；品牌蓝（`accent-ink` = `brand-600 #3B5BDB`）只做焦点环、链接和「当前」指示等小点缀。
- **标题衬线、正文无衬线**：中文与英文的标题用衬线（宋体 / Georgia），日文全部用无衬线（明朝体在界面里生硬）。
- **紧凑的工具型界面**：界面主字号 13px，正文 14px 只用在对话内容里。
- **圆角偏柔、阴影极少**：只有弹层与输入框两种投影；层次靠边框与底色，不靠阴影。

## 1. 语义颜色

业务代码只用 Tailwind 语义类（`bg-surface`、`text-ink-3` …）或 `var(--*)`，不写色值（规则 1、6）。

### 表面

| token | 用途 |
|---|---|
| `canvas` | 页面底色 |
| `surface` | 卡片、列表容器、对话框、输入框 |
| `surface-2` | 侧栏底色；次级块（代码块、只读信息块、页内分组底色） |
| `hover` | 可点元素的悬停底色（**唯一**的悬停色） |
| `selected` | 当前选中的行 / 导航项、按下态；也是实心按钮禁用时的底色 |
| `user-bubble` | 会话里用户消息的气泡 |
| `overlay` | 对话框、抽屉的遮罩 |
| `border-strong` / `border-soft` / `divider` | 控件与容器边框 / 卡片边框 / 分隔线 |

悬停统一 `hover:bg-hover`。侧栏行的悬停用 `hover:bg-selected/60`（侧栏是 `surface-2` 底，`hover` 和它太接近），这是唯一的特例；代码里还剩 11 处 `hover:bg-surface-2` 是旧写法，新代码不再用。

### 文字

| token | 对比度（canvas 上） | 用途 |
|---|---|---|
| `ink` | 13.7:1 | 标题、正文、名称 |
| `ink-2` | — | 说明、次要正文、标签 |
| `ink-3` | 4.95:1 | 元信息、时间戳、提示、表头——**要读的小字最浅到这一档** |
| `ink-4` | 3.87:1，不达 AA | 只给占位符、分隔点、装饰图标、不可用项 |
| `ink-inverse` | — | 深底上的文字（主按钮、提示气泡） |

### 强调

**主按钮与主要操作一律墨色**：`Button` 的 `primary`（默认）是 `bg-ink`，输入框的发送、插话、模板参数表单的提交也用它；按钮没有品牌蓝一档（规则 13 检查 `buttonVariants` 里没有 `accent`、代码里没有 `variant="accent"`）。

`accent-ink`（`brand-600`）与 `accent-soft`（`brand-100`），`accent-ring`（品牌蓝 16% 透明，焦点阴影用）。允许的用途：焦点环、链接、导航「当前」细条、**选中态的标签 / 芯片**（Composer 里选中的技能与引用、SchemaForm 的选中项、提及标记）、未读圆点与计数徽标、步骤点、进度条、上手步骤小标题。除此之外不要用品牌蓝做装饰；实心 `bg-accent-ink` 只允许在规则 13 列出的那几个文件里。

### 品牌色板

`brand-600 #3B5BDB`、`brand-500 #6366F1`、`brand-300 #A5B4FC`、`brand-100 #E0E7FF`、`brand-ink #1F2937`（详见 [brand.md](brand.md)「色板」）。业务代码不直接写 `brand-*`：
强调色走 `accent-ink`（= brand-600）、`accent-soft`（= brand-100）；brand-500 / 300 只给标志；`brand-ink` 只给字标——界面文字仍是暖墨 `ink`（见 brand.md「墨色」）。
对比度：brand-600 在白底 5.67:1、canvas 5.34:1、surface-2 4.94:1、accent-soft 4.60:1（文字 AA）；在 `selected` 上 4.39:1，只能做焦点环与细条，不在选中行上写品牌蓝的字。

### 状态

每种状态一对「底 / 字」，需要整块着色的警示与错误另有边框和面：

| 状态 | 底 | 字 | 边框 / 面 | 用在 |
|---|---|---|---|---|
| ok | `ok-bg` | `ok-fg`（标记用 `ok-mark`） | — | 已发布、已连接、通过；工作卡片完成的 ✓、界面配置的新项高亮 |
| warn | `warn-bg` | `warn-fg` | `warn-border` / `warn-surface` | 需要注意但能继续（调用前确认、等你处理、自动运行、即将过期） |
| err | `err-bg` | `err-fg` | `err-border` / `err-surface` | 失败、危险操作（`danger` 按钮用 err-fg 实底） |
| info | `info-bg` | `info-fg` | — | 中性提示、会扩大访问的说明 |
| neutral | `neutral-bg` | `neutral-fg` | — | 草稿、私有、未开启 |

Agent 标识色 `agent-{blue,violet,teal}-{bg,fg}` 只给 AgentAvatar、应用的默认图标（AppIcon：首字 + 底色，见 brand.md「应用图标」）与关系图的来源色条用。

### 数据色

`data-1` … `data-8`（`bg-data-1` 等）只给交互卡片里的图表系列：按顺序分配、不循环；相邻两色在色觉障碍模拟下仍分得开。3、4、5 号对白底不足 3:1，所以图表一律带图例与「表格」视图（`src/features/cards/charts/`）。

### 同值的 token

`--hover` 与 `--divider` 同为 `#f1ece3`；`--info-*` 与 `--accent-*` 同值（都引用 `--brand-600` / `--brand-100`）；`--agent-blue-*` 保留原来的墨靛 `#3d4f8c`，不跟品牌色走；`--neutral-bg` 与 `--surface-2` 肉眼几乎一样。它们语义不同，保留独立 token，以后调色时可以分别动；新代码按语义选，不要因为「同色」混用。

### 透明度修饰

`/60`、`/90` 这类只允许出现在基础组件（`src/components/ui/*`：按钮悬停 `ink/90`、表格行悬停 `hover/60`）与侧栏悬停。页面里需要的中间色先在 tokens.css 定义。

## 2. 文字层级

字阶只有这 8 档（规则 2、6）。`text-ui` 是 body 的默认字号，写不写都一样。

| 类 | 字号 / 行高 | 字重 | 用在 |
|---|---|---|---|
| `text-display` | 28 / 36 | serif medium | 只有首页问候语 |
| `text-title` | 24 / 32 | serif semibold | 列表页大标题（PageHeader `page`）、登录与邀请页、应用的标准页头 |
| `text-title-sm` | 18 / 28 | serif semibold | 详情页标题（编辑器、资产、评估集、评估任务）、对话框 / 抽屉 / 确认框标题、设置分区标题 |
| `text-heading` | 15 / 22 | serif semibold | 卡片标题（Agent 卡片）、表单分组标题 |
| `text-body` | 14 / 24 | normal | 会话内容 |
| `text-ui` | 13 / 20 | normal；名称 medium；分区小标题 semibold | 界面主字号：按钮、输入、列表名称 |
| `text-caption` | 12 / 18 | normal；表头 medium | 说明、元信息、表头、小按钮 |
| `text-micro` | 11 / 16 | normal | 角标、计数、状态标签里的小字 |

1. **一种层级一种写法**。页内分区小标题统一 `text-ui font-semibold text-ink`；更低一层的「眉题」（分组名、侧栏组名）`text-caption font-medium text-ink-3`。
2. 标题一律 `font-serif`（日文自动回落无衬线），正文与控件不用衬线。
3. 字重只用 normal / medium / semibold，不用 bold。
4. 日文行高在 tokens 里自动放宽（caption 20、ui 22、body 26），代码里不另写 `leading-*`。
5. 字体随 `<html lang>` 走：`--app-font-sans` / `--app-font-serif` 按中、英、日分三套（tokens.css），`font-sans` / `font-serif` 类跟着变。

## 3. 间距

用 Tailwind 4px 刻度。常用值与含义：

| 值 | 用在 |
|---|---|
| `gap-1` / `gap-1.5` | 图标与文字、标签内部 |
| `gap-2` | 按钮组、表单行内元素、页头里的按钮 |
| `gap-3` | 卡片网格、表单字段之间、筛选行 |
| `gap-4` | 对话框正文的块与块（DialogBody 内置） |
| `px-4 md:px-8` | **所有页面**的左右内边距（列表页、详情页、设置分区）；窄屏 16、宽屏 32 |
| `p-4` | 卡片内边距 |
| `p-5` | 对话框、抽屉的内边距（组件内置，不要覆盖） |

- 页面内容列：页头和正文共用一条居中的列（见下面「页面内容列」）。会话正文 720px、首页 640px、Agent 编辑页的表单 680px 是各自的居中列。
- 不写任意值间距（`p-[7px]`）；`0.5`、`1.5`、`2.5`、`3.5` 这些半档只在控件内部（按钮、标签、菜单项）用。

### 页面内容列

列宽变量 `--page-col-*` 在 `src/styles/base.css`（页面版式，不放进应用模板镜像的 tokens.css）。页头和正文落在同一条居中的列里：同样的最大宽度、同样的左右边距，页头右侧的操作按钮和正文右边缘对齐。主区域比列窄时列就是整个主区域（1440 及以下、手机宽度和以前一样）；更宽时左右等分留白。

| `width` | 列宽（含边距） | 正文宽 | 用在 |
|---|---|---|---|
| `wide`（默认） | 1440（`--page-col-wide`） | 1376 | 列表、表格、卡片网格、本体详情 |
| `standard` | 1104（`--page-col-standard`） | 1040 | 自动化列表与详情、设置各分区 |
| `reading` | 768（`--page-col-reading`） | 720 | 评审单、应用设置、存下来的消息 / 界面 / 模板 |

- 列表页用 `<PageHeader>`（默认 wide），其他档写 `width`；详情页的一行吸顶条用 `<StickyPageBar width=…>`；滚动容器外的固定页头写 `data-page-width`。设置的分区不用写，设置内容区统一是 standard。
- 正文块照旧 `mx-4 md:mx-8`（阅读列 `px-6`），**不要再自己写 `max-w` 定列宽**——列宽由页头的 `width` 决定，页头和正文才会一起变。表单可以在列里再窄（`max-w-2xl`），左边和页头对齐。
- 吸顶条的左右边距要和正文一致（标准、宽列都是 `px-4 md:px-8`），返回按钮和正文左边对齐。
- 铺满的工作区（会话窗格、Agent 编辑、资产预览与数据表、应用 iframe）不用内容列，原因写在 `tests/page-layout.test.ts`。

## 4. 圆角与阴影

| 圆角 | 值 | 用在 |
|---|---|---|
| `rounded-xs` | 4 | 复选框、分段控件里的项、小标签 |
| `rounded-md` | 8 | 按钮（各尺寸）、输入框、选择器、菜单项、提示气泡、缩略图、卡片里的小块 |
| `rounded-lg` | 14 | 卡片、列表容器、对话框、弹层、下拉菜单、空状态 |
| `rounded-xl` | 18 | 输入框外壳（Composer）、用户消息气泡 |
| `rounded-full` | — | 徽标、头像、圆点、胶囊 |

只用这几档（规则 6）；没有 `rounded-sm`（与 md 只差 1px，已合并），应用模板主题（`scripts/app-theme/components.css` → `npm run gen:skills` 生成的 `kumi-theme.css`）同一套。

阴影只有四个：`shadow-pop`（弹层、对话框、抽屉、未保存浮条）、`shadow-composer`（输入框）、`shadow-focus` / `shadow-focus-err`（3px 的焦点光晕，`accent-ring` / `err-bg`）。卡片不用阴影，用 `border-border-soft`（规则 6）。键盘焦点另有全局的 2px `accent-ink` 描边、偏移 2px（`src/styles/base.css`，`:focus-visible`）。

## 5. 对话框宽度

`DialogContent` 只用 `size` 四档（规则 11），每档都是 `min(宽, 100vw − 32px)`：

| size | 宽 | 用在 |
|---|---|---|
| `sm` | 420 | 单字段（新建目录、重命名、新建评估集）、选择后确认（移动、转移、应用预览） |
| `md`（默认） | 520 | 一般表单、分享设置、账号设置 |
| `lg` | 640 | 多个长文本框（用例、导入、开始评估）、上传技能 |
| `xl` | 760 | 创建应用、运行追踪 |

确认框（`alert-dialog.tsx`）固定 440。抽屉（`sheet.tsx`）默认 480，系统集成 560。

## 6. 图标

全部用 `lucide-react`，描边默认 2（只有复选框的勾与步骤状态点用 3）。尺寸四档：

| 尺寸 | 用在 |
|---|---|
| `size-3` | 芯片 / 标签里的清除 ×、行内小箭头（胶囊里的 ChevronDown） |
| `size-3.5` | 行内文字旁的图标（面包屑 ›、搜索框的 ×、行内 Spinner） |
| `size-4` | 按钮、菜单项、列表行图标（Button 与菜单项默认就是 4，不用写） |
| `size-5` | 空状态、卡片头像里的图标 |

- 装饰图标 `aria-hidden`；只有图标的按钮必须有 `aria-label`。
- 下拉菜单的勾选指示容器与图标同为 size-4。
- 品牌标记只用 `KumiMark` / `KumiLogo`（brand.md「在代码里」），不用 lucide 图标或文字拼。

### 资产类型图标

资产库列表、@ 选择里的资产行、引用芯片与引用范围、共享给我的、文件缩略卡、产出的文件卡片、附件，以及「连接与能力」各页签和 Agent 能力区的类型图标，都从 `src/features/assets/assetIcon.ts` 取（`KIND_ICON` / `assetIcon()` / `<AssetTypeIcon>`），同一套 lucide 线性图标、同一尺寸（列表行 size-4、芯片 size-3.5）、描边 2、`aria-hidden`（类型名已经写在旁边的文字里）。

| 类型 | 图标 | 类型 | 图标 |
|---|---|---|---|
| 目录 | `Folder` | Agent | `Bot` |
| 页面 | `PanelsTopLeft` | 技能 | `BookOpen` |
| 文件 | 按细分，见下表 | 工具 | `Wrench` |
| 应用 | `AppWindow` | MCP | `Server` |
| 应用模板 | `LayoutTemplate` | 系统集成 | `Cable` |
| 消息 | `MessageSquareText` | 模型连接 | `Cpu` |
| 会话 | `MessagesSquare` | 记忆 | `Brain` |
| 数据表 | `Table2` | 评估集 | `ListChecks` |
| 评审单 | `ClipboardCheck` | | |

文件按 MIME 与扩展名细分（`fileIconKind`：先看 MIME 的大类 image / audio / video，再看扩展名，最后看 MIME 的细节）：

| 细分 | 图标 | 例子 |
|---|---|---|
| 压缩包 / 源码包 | `FileArchive` | zip、tar.gz、7z、rar |
| PDF、文档 | `FileText` | pdf、docx、odt、rtf |
| 表格 | `FileSpreadsheet` | xlsx、xls、csv、tsv、numbers |
| 演示 | `Presentation` | pptx、key |
| 图片 | `FileImage` | image/*、png、svg |
| 代码 | `FileCode` | js、ts、py、json、html、sql、ipynb |
| 音频 / 视频 | `FileAudio` / `FileVideoCamera` | audio/*、mp3；video/*、mp4、mov |
| 文本 | `FileText` | md、txt、log |
| 其他 | `File` | 认不出的 |

- **资产类型处不放 Agent 头像**（表情、图片、首字）：图标说的是「这是什么类型」，Agent 行也是 `Bot`。Agent 自己的头像只用在识别 Agent 本身的地方——侧栏会话行、会话页头、消息署名、「连接与能力 → Agent」的行、提及 Agent（@ 选择器、⌘K 的「Agent · 开始新会话」）。
- 类型 → 图标的对照只在 `assetIcon.ts` 里定义，别处不再写 `Record<AssetKind, 图标>`；规则 15 守住这两条。

## 7. 动效

三档时长、一条缓动（用法详见 `docs/ui-patterns.md`「动效」）：`duration-fast` 120ms（悬停、颜色）、`duration-base` 180ms（弹层进出场）、`duration-panel` 200ms（改变布局的面板），`ease-standard` = `cubic-bezier(0.2, 0, 0, 1)`。循环动效只有运行中的两种（`src/styles/base.css`：呼吸 `--loop-breathe` 1.8s、光扫 `--loop-shimmer` 2.2s，见 `docs/ui-patterns.md`「运行中与等待」）。

- 不写数字时长（规则 10）；**写了 `transition*` 就要写 tokens 时长**（规则 12，否则悄悄用 Tailwind 默认 150ms）。
- 只动 transform / opacity（门槛 M09，`tests/gate-motion.test.ts`）。
- `prefers-reduced-motion` 时全部关掉。
- 横向滚动条的边缘淡出（`scroll-fade-x`）用滚动驱动动画，跟随滚动位置，不算动效。

## 8. 层级（z-index）

| 值 | 用在 |
|---|---|
| `z-10` | 吸顶表头、卡片里的浮层按钮 |
| `z-20` | 吸顶页头与工具条（`PageHeader`）、Agent 编辑页的未保存浮条、关系图的右侧栏 |
| `z-30` | 输入框的弹出选择列表、关系图搜索的结果列表 |
| `z-40` | Agent 编辑页的试用栏（窄屏覆盖层）、引用范围浮层 |
| `z-50` | 对话框、抽屉、下拉、弹层、提示气泡（Radix Portal） |

只用这五档；新的浮层先看它属于哪一类。

## 9. 控件尺寸

按钮 `default` h-8、`sm` h-7（小圆角、caption 字号）、`lg` h-9，图标按钮 `icon` / `icon-sm` / `icon-lg`；输入、选择器 h-8，`size="sm"` 的选择器 h-7。同一行里的按钮用同一个尺寸。禁用：实心按钮换浅底（`selected`）+ ink-3（不降透明度，保证可读），其余控件 `opacity-50`。命中区另有下限（32×32，触屏 40×40），见 `docs/ui-patterns.md`「点击目标」。

## 10. 暗色模式

**外观三选一**：跟随系统（默认）/ 浅色 / 深色，入口在账号菜单「外观 ›」（语言上面一行，触发行右侧小字写当前选择），选中即生效、不刷新。选择存在账号上（`users.theme`，`PATCH /auth/theme`，换设备一致），本机另记一份（`localStorage["kumi-theme"]`）给 `index.html` 的首帧脚本用（深色时不闪白），cookie `kumi-theme` 给服务端渲染的页面用。逻辑在 `src/lib/theme.ts`：系统切换时跟随、别的标签页换了同步、换的那一帧关掉全站过渡（`[data-theme-switching]`）、`theme-color` 跟着 `--canvas`。设计见 [2026-10-26-dk-design.md](superpowers/specs/2026-10-26-dk-design.md)。

**取值**：`src/styles/tokens-dark.css`（`:root[data-theme="dark"]`，`src/styles/index.css` 在 tokens.css 之后引入）。方向：暖炭底（不是纯黑）+ 米白文字；越上层越亮（canvas → surface → surface-2 → selected）；品牌蓝提亮一档（强调色 `#93a6f2`，对 canvas 7.3:1）；状态色低明度底、高明度字；Agent 标识色、数据色（dataviz 参考调色板的暗色列，对卡片底校验过）、阴影（更深的黑，层级主要靠边框）各有暗色值；标志用品牌规范里深色底的浅色版（应用图标自带深蓝底，不变）。不放进 tokens.css：标志素材与应用模板主题的生成脚本按变量名从 tokens.css 取色。

**只在暗色里不同的几个语义 token**（浅色就是原来的值，`var()` 指过去）：浮层的底 / 高亮行 / 分隔线 `--raised` / `--raised-hover` / `--raised-divider`（菜单、下拉、弹出层、提示，暗色里比侧栏更亮）；键盘焦点环 `--focus-ring` / `--focus-ring-err`（暗色 0.7 不透明度，对各级表面 ≥ 3:1）；关着的开关轨道 `--switch-off`。暗色下应用页的 iframe 四周留 8px、圆角加框（`[data-app-page-frame]`，base.css），浅色应用不和深色侧栏硬切。

**写新界面时**：照常只用语义类与 `var(--*)`，不写 `dark:` 变体；新加颜色 token 必须同时在 tokens-dark.css 写暗色值（lint 规则 18.2）；阴影这类复合值在 `:root` 定义变量、`@theme` 里引用（规则 18.1）。以 `bg-ink` 做的反色块（主按钮、提示气泡、未保存浮条）在暗色下自然变成浅底深字，不用另写。

**对比度**：`tests/theme-contrast.test.ts` 两种外观逐对计算——正文类（ink / ink-2 / ink-3 在各级表面与用户气泡上、强调色、五种状态字、Agent 标识字、主按钮）≥ 4.5:1，焦点环、完成标记、图表系列色 ≥ 3:1。暗色没有例外；浅色有几对原本就差一点（ink-3 在 hover / selected / 用户气泡上，数据色 3–5），测试里列为已知、数值变了会提醒。

**不跟着变的**：模型生成的 HTML 资产与邮件预览（文档，作者写的颜色原样显示，iframe 元素用两种外观都是白色的 `--paper`）；叠在图片上的字（`--on-media`）；旧版 SDK 的应用；邮件；帮助站（Starlight 自带暗色）。

**嵌入的界面**：应用、工具界面、外部 MCP 界面经 MCP Apps 的 `hostContext.theme` 拿到当前外观，变了收到 `ui/notifications/host-context-changed`。应用模板的 `kumi-theme.css` 带同一套暗色块，`<html data-kumi-theme="follow">` 时 `kumi-sdk.js` 把外观写到 `<html data-theme>`（握手前先按系统猜）。模板默认不跟随：模型写的应用常带写死的颜色，跟随会深底深字，等内置技能说明补上暗色要求后再默认打开。MCP Apps 确认卡（`src/mcp-app/confirm/`）跟随外部客户端的主题。

**服务端页面**：OAuth 回调页、MCP 授权出错页用 `server/page-tokens.ts` 的浅 / 暗两套色值（测试核对与 tokens 一致），cookie 选了浅 / 深就照它，否则按 `prefers-color-scheme`。

## 11. 守门的 lint（tests/design-lint.test.ts）

| 规则 | 内容 |
|---|---|
| 1 | 色值字面量只在 tokens.css（与 tokens-dark.css） |
| 18 | 颜色能跟着外观换：`@theme` 里不写色值；每个颜色变量都有暗色值；`server/` 下的色值只在 `page-tokens.ts`；`src` 里不写 CSS 颜色关键字（`fill="white"`、画布 `fillStyle`） |
| 2、6 | 只用字阶、语义色、刻度内圆角、规定的阴影，不用 Tailwind 自带调色板与旧别名 |
| 3 | 不引用旧设计库（`@ptengine/design-components`、`next-themes`） |
| 4 | 带 `danger` 按钮的文件必须用 `ConfirmDialog` |
| 5 | iframe / `<object>` 只在资产与预览组件里，sandbox 固定 |
| 7 | 旧页面与兼容层不残留引用 |
| 8 | 按语言调整断行的元素选择器放在 `@layer base` 里 |
| 9 | 对话框 / 抽屉底栏不自己排版（只用 `start` / `footerStart`） |
| 10 | 动效时长只用 tokens |
| 11 | 对话框宽度只用 `DialogContent size`，不在 className 里写 `max-w` / `w` |
| 12 | 写了 `transition*` 的类名同时写 `duration-fast|base|panel` |
| 13 | 主按钮都是墨色：按钮没有 `accent` 一档；实心品牌蓝底 `bg-accent-ink` 只允许在导航细条、计数徽标、未读点、步骤点、进度条这几个文件里 |
| 14 | 页面级 `<h1>` 只通过 `PageHeader` / `StickyPageBar` / 固定页头出现 |
| 15 | 资产类型处只用 `assetIcon.ts` 的类型图标 |
| 16 | 小点击目标加 `relative hit-area`（或写 `data-hit-exempt`） |
| 17 | 吸底的操作区标 `data-sticky-actions` |

另有 `tests/page-layout.test.ts`：每个路由归了版式类（列表 / 标准 / 阅读 / 铺满 / 自带居中 / 整屏），页头声明的内容列与归类一致，`src` 里的页头都属于已归类的页面。
