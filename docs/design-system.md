# Kumi 主题规范（design system）

这份文档写的是 Kumi 的视觉规则：颜色、文字、间距、圆角与阴影、图标、动效，以及暗色模式的现状。
它收紧的是**现有方向**，不是重新设计。取值的唯一来源是 `src/styles/tokens.css`；交互规则（对话框、按钮位置、吸顶、截断）见 `docs/ui-patterns.md`，文案见 `docs/copy-style.md`。
能机械检查的部分由 `tests/design-lint.test.ts` 守住（规则编号写在各节末尾）。

来源：2026-10-08 设计走查（`docs/product-review/2026-10-08-design-review.md`），盘点了全部 308 个 `.ts/.tsx` 文件里实际在用的类名。

## 0. 方向

- **暖纸色基调**：画布是带暖调的纸色（canvas），卡片与输入是白（surface），悬停、选中、次级底色都是米灰，不用冷灰。
- **墨色为主、品牌蓝为点**：主按钮是近黑的墨色（`bg-ink`），不是品牌色；品牌蓝（accent-ink = `brand-600 #3B5BDB`，2026-10-09 起取代原来的墨靛 `#3D4F8C`）只做焦点环、链接和「当前」指示等小点缀。标志与色板见 [brand.md](brand.md)。
- **标题衬线、正文无衬线**：中文与英文的标题用衬线（宋体 / Georgia），日文全部用无衬线（明朝体在界面里生硬）。
- **紧凑的工具型界面**：界面主字号 13px，正文 14px 只用在对话内容里。
- **圆角偏柔、阴影极少**：只有弹层与输入框两种投影；层次靠边框与底色，不靠阴影。

## 1. 语义颜色

业务代码只用 Tailwind 语义类（`bg-surface`、`text-ink-3` …）或 `var(--*)`，不写色值（规则 1、6）。

### 表面

| token | 用途 |
|---|---|
| `canvas` | 页面底色、侧栏外的画布 |
| `surface` | 卡片、列表容器、对话框、输入框 |
| `surface-2` | 次级块（代码块、只读信息块、页内分组底色） |
| `hover` | 可点元素的悬停底色（**唯一**的悬停色） |
| `selected` | 当前选中的行 / 导航项、按下态；也是实心按钮禁用时的底色 |
| `user-bubble` | 会话里用户消息的气泡 |
| `overlay` | 对话框、抽屉的遮罩 |

悬停统一 `hover:bg-hover`。现存的 `hover:bg-surface-2`（10 处）与侧栏的 `hover:bg-selected/60`（5 处）属于历史写法，新代码不再用；侧栏行的悬停保持 `selected/60`，作为「在 selected 底色家族里」的特例（侧栏本身是 canvas 底，hover 色和它太接近）。

### 文字

| token | 对比度 | 用途 |
|---|---|---|
| `ink` | — | 标题、正文、名称 |
| `ink-2` | — | 说明、次要正文、标签 |
| `ink-3` | canvas 上 4.95:1 | 元信息、时间戳、提示、表头——**要读的小字最浅到这一档** |
| `ink-4` | 不达 AA | 只给占位符、分隔点、装饰图标、不可用项 |
| `ink-inverse` | — | 深底上的文字（主按钮、提示气泡） |

### 强调

**主按钮与主要操作一律墨色**（用户决定 2026-10-09）：`Button` 的 `primary`（默认）是 `bg-ink`，输入框的发送、插话、模板参数表单的提交也用它；按钮没有品牌蓝一档（design-lint 规则 13 检查 `buttonVariants` 里没有 `accent`、代码里没有 `variant="accent"`）。

`accent-ink`（品牌蓝 `brand-600`）与 `accent-soft`（`brand-100`）。允许的用途：焦点环（`shadow-focus`）、链接、导航「当前」细条、**选中态的标签 / 芯片**（Composer 里选中的技能与引用、SchemaForm 的选中项）、未读圆点与侧栏计数、进度条。最后三类是走查时发现已成惯例的用法，正式收进规范；除此之外不要用品牌蓝做装饰。

### 品牌色板

`brand-600 #3B5BDB`、`brand-500 #6366F1`、`brand-300 #A5B4FC`、`brand-100 #E0E7FF`、`brand-ink #1F2937`（来自品牌图，详见 [brand.md](brand.md)「色板」）。业务代码不直接写 `brand-*`：
强调色走 `accent-ink`（= brand-600）、`accent-soft`（= brand-100）；brand-500 / 300 只给标志；`brand-ink` 只给字标——界面文字仍是暖墨 `ink`（与 #1F2937 的 ΔE2000 = 10.7，冷暖不同）。
对比度：brand-600 在白底 5.67:1、canvas 5.34:1、surface-2 4.94:1、accent-soft 4.60:1（文字 AA）；在 `selected` 上 4.39:1，只能做焦点环与细条，不在选中行上写品牌蓝的字。

### 状态

每种状态一对「底 / 字」，需要整块着色的警示与错误另有边框和面：

| 状态 | 底 | 字 | 边框 / 面 | 用在 |
|---|---|---|---|---|
| ok | `ok-bg` | `ok-fg` | — | 已发布、已连接、通过 |
| warn | `warn-bg` | `warn-fg` | `warn-border` / `warn-surface` | 需要注意但能继续（调用前确认、即将过期） |
| err | `err-bg` | `err-fg` | `err-border` / `err-surface` | 失败、危险操作（`danger` 按钮用 err-fg 实底） |
| info | `info-bg` | `info-fg` | — | 中性提示、会扩大访问的说明 |
| neutral | `neutral-bg` | `neutral-fg` | — | 草稿、私有、未开启 |

Agent 标识色 `agent-{blue,violet,teal}-{bg,fg}` 只给 AgentAvatar 与应用的默认图标（AppIcon：首字 + 底色，见 brand.md「应用图标」）用。

### 已知的重复取值（不改值，记录在案）

- `--hover` 与 `--divider` 同为 `#f1ece3`；`--info-*` 与 `--accent-*` 同值（都引用 `--brand-600` / `--brand-100`）；`--agent-blue-*` 是 Agent 标识色，保留原来的墨靛，不跟品牌色走；`--neutral-bg` 与 `--surface-2` 肉眼几乎一样。
- 它们语义不同，保留独立 token，以后调色时可以分别动；但新代码按语义选，不要因为「同色」混用。

### 透明度修饰

`/60`、`/90` 这类只允许出现在基础组件（`src/components/ui/*`：按钮悬停 `ink/90`、表格行悬停 `hover/60`）与侧栏悬停。页面里需要的中间色先在 tokens.css 定义。

## 2. 文字层级

字阶只有这 8 档（规则 2、6）。`text-ui` 是 body 的默认字号，写不写都一样。

| 类 | 字号 / 行高 | 字重 | 用在 |
|---|---|---|---|
| `text-display` | 28 / 36 | serif medium | 只有首页问候语 |
| `text-title` | 24 / 32 | serif semibold | 列表页大标题（PageHeader `page`）、登录与邀请页 |
| `text-title-sm` | 18 / 28 | serif semibold | 详情页标题（编辑器、资产、评估集、评估任务）、对话框 / 抽屉 / 确认框标题、设置分区标题 |
| `text-heading` | 15 / 22 | serif semibold | 卡片标题（Agent 卡片）、表单分组标题 |
| `text-body` | 14 / 24 | normal | 会话内容 |
| `text-ui` | 13 / 20 | normal；名称 medium；分区小标题 semibold | 界面主字号：按钮、输入、列表名称 |
| `text-caption` | 12 / 18 | normal；表头 medium | 说明、元信息、表头、小按钮 |
| `text-micro` | 11 / 16 | normal | 角标、计数、状态标签里的小字 |

规则：

1. **一种层级一种写法**。页内分区小标题统一 `text-ui font-semibold text-ink`；更低一层的「眉题」（分组名、侧栏组名）`text-caption font-medium text-ink-3`。
2. 标题一律 `font-serif`（日文自动回落无衬线），正文与控件不用衬线。
3. 字重只用 normal / medium / semibold，不用 bold。
4. 日文行高在 tokens 里自动放宽（caption 20、ui 22、body 26），代码里不另写 `leading-*`。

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

- 页面内容的最大宽度：会话与资产正文 720px，表单页 680px；新页面沿用这两档，不再增加。
- 不写任意值间距（`p-[7px]`）；`0.5`、`1.5`、`2.5`、`3.5` 这些半档只在控件内部（按钮、标签、菜单项）用。
- 2026-10-08 起评估集、评估任务详情页的左右内边距改为 `px-4 md:px-8`（以前固定 `px-6`，与列表页不齐）。

## 4. 圆角与阴影

| 圆角 | 值 | 用在 |
|---|---|---|
| `rounded-xs` | 4 | 复选框、分段控件里的项、小标签 |
| `rounded-md` | 8 | 按钮（各尺寸）、输入框、选择器、菜单项、提示气泡、缩略图、卡片里的小块 |
| `rounded-lg` | 14 | 卡片、列表容器、对话框、弹层、下拉菜单、空状态 |
| `rounded-xl` | 18 | 输入框外壳（Composer）、用户消息气泡 |
| `rounded-full` | — | 徽标、头像、圆点、Agent 选择胶囊 |

只用这几档（规则 6）。以前还有 `sm`（8）与 `md`（9）两档、只差 1px，2026-10-09 用户决定合并成 `md` = 8px：tokens、全部组件、应用模板主题（`scripts/app-theme/components.css` → `npm run gen:skills` 生成的 `kumi-theme.css`）都改了，design-lint 拦 `rounded-sm`。

阴影只有四个：`shadow-pop`（弹层、对话框、抽屉、未保存浮条）、`shadow-composer`（输入框）、`shadow-focus` / `shadow-focus-err`（焦点环）。卡片不用阴影，用 `border-border-soft`（规则 6）。

## 5. 对话框宽度

`DialogContent` 只用 `size` 四档（规则 11）：

| size | 宽 | 用在 |
|---|---|---|
| `sm` | 420 | 单字段（新建目录、重命名、新建评估集）、选择后确认（移动、转移、应用预览） |
| `md`（默认） | 520 | 一般表单、分享设置、账号设置 |
| `lg` | 640 | 多个长文本框（用例、导入、开始评估）、上传技能 |
| `xl` | 760 | 创建应用、运行追踪 |

确认框固定 440。抽屉默认 480，系统集成 560。

## 6. 图标

全部用 `lucide-react`，描边默认 2（只有复选框的勾与步骤状态点用 3）。尺寸四档：

| 尺寸 | 用在 |
|---|---|
| `size-3` | 芯片 / 标签里的清除 ×、行内小箭头（胶囊里的 ChevronDown） |
| `size-3.5` | 行内文字旁的图标（面包屑 ›、搜索框的 ×、行内 Spinner） |
| `size-4` | 按钮、菜单项、列表行图标（Button 与菜单项默认就是 4，不用写） |
| `size-5` | 空状态、卡片头像里的图标 |

- 装饰图标 `aria-hidden`；只有图标的按钮必须有 `aria-label`。
- 下拉菜单的勾选指示容器与图标同为 size-4（2026-10-08 修正：以前容器 3.5、图标 4，溢出）。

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

- **资产类型处不放 Agent 头像**（表情、图片、首字）：图标说的是「这是什么类型」，Agent 行也是 `Bot`。Agent 自己的头像只用在识别 Agent 本身的地方——侧栏会话行、会话页头、消息署名、「连接与能力 → Agent」的行、选择 / 点名 Agent（首页选择器、@ 点名、⌘K 的「Agent · 开始新会话」）。
- 类型 → 图标的对照只在 `assetIcon.ts` 里定义，别处不再写 `Record<AssetKind, 图标>`；design-lint 规则 15 守住这两条。

## 7. 动效

三档时长、一条缓动（详见 `docs/ui-patterns.md`「动效」）：`duration-fast` 120ms（悬停、颜色）、`duration-base` 180ms（弹层进出场）、`duration-panel` 200ms（改变布局的面板），`ease-standard`。运行中的循环动效（呼吸、光扫）只有两种，见 `docs/ui-patterns.md`「运行中与等待」。

- 不写数字时长（规则 10）；**写了 `transition*` 就要写 tokens 时长**（规则 12，2026-10-08 补了 14 处只写 `transition-colors`、悄悄用 Tailwind 默认 150ms 的地方）。
- `prefers-reduced-motion` 时全部关掉。
- 横向滚动条的边缘淡出（`scroll-fade-x`）用滚动驱动动画，跟随滚动位置，不算动效。

## 8. 层级（z-index）

| 值 | 用在 |
|---|---|
| `z-10` | 吸顶表头、卡片里的浮层按钮 |
| `z-20` | 吸顶页头工具条、未保存浮条 |
| `z-30` | 输入框的弹出选择列表 |
| `z-40` | 编辑器调试面板（窄屏覆盖层）、引用范围浮层 |
| `z-50` | 对话框、抽屉、下拉、弹层、提示气泡（Radix Portal） |

## 9. 控件尺寸

按钮 `default` h-8、`sm` h-7（小圆角、caption 字号）、`lg` h-9；输入、选择器 h-8，`size="sm"` 的选择器 h-7。同一行里的按钮用同一个尺寸（2026-10-08 修正评估集页头「开始评估」是 default、其余是 sm）。禁用：实心按钮换浅底 + ink-3（不降透明度，保证可读），其余控件 `opacity-50`。

## 10. 暗色模式

**现状**：没有。没有任何 `dark:` 类与 `prefers-color-scheme`；2026-10-08 起 `html { color-scheme: light }`，系统暗色时表单控件与滚动条也保持浅色，不会出现浅色页面里夹着深色控件。

**例外**（2026-10-16）：MCP Apps 确认卡（`src/mcp-app/confirm/`，嵌在外部 AI 客户端的对话里）跟随宿主的亮 / 暗主题。暗色取值在 `src/styles/tokens-dark.css`（`:root[data-theme="dark"]`，按下面第 3 条的方向），只有确认卡引入；不放进 tokens.css，因为标志素材与应用模板主题的生成脚本从 tokens.css 按变量名取色。应用本体仍只有浅色。

**建议**（2026-10-09 用户决定：上线前不做，记在 [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md)「上线后」）：

1. 颜色已经全部走 CSS 变量，做暗色的主要工作是在 tokens.css 加一组 `:root[data-theme="dark"]` 取值，业务代码基本不用动。
2. 先清掉三类阻碍：页面里的透明度修饰（`/60`、`/90`）、以 `bg-ink` 做的反色块（主按钮、提示气泡、未保存浮条——暗色下要换成浅底深字）、阴影里写死的暖棕 rgb。
3. 暗色的纸色方向：暖炭底（而不是纯黑）+ 米白文字，品牌蓝提亮一档保证焦点环可见；状态色的底改为低明度、字改为高明度。
4. 入口放在账号菜单「外观：跟随系统 / 浅色 / 深色」，默认跟随系统。

## 11. 守门的 lint（tests/design-lint.test.ts）

| 规则 | 内容 |
|---|---|
| 1 | 色值字面量只在 tokens.css |
| 2、6 | 只用字阶、语义色、刻度内圆角、两种阴影，不用旧别名 |
| 9 | 对话框 / 抽屉底栏不自己排版 |
| 10 | 动效时长只用 tokens |
| 11 | 对话框宽度只用 `DialogContent size`，不在 className 里写 `max-w` / `w`（以前 `max-w-xl`、`max-w-2xl` 共 17 处根本不起作用） |
| 12 | 写了 `transition*` 的类名同时写 `duration-fast|base|panel` |
| 13 | 主按钮都是墨色：按钮没有 `accent` 一档；实心品牌蓝底 `bg-accent-ink` 只允许在导航细条、计数徽标、未读点、步骤点、进度条这几个文件里（品牌标记改用 `KumiMark` / `KumiLogo`，见 brand.md） |
