# 面向日本用户的设计与交互评审（2026-10-07）

用户要求：「从设计角度 review 一下交互和界面设计，做一波反馈和优化，面向日本用户，比较挑剔和在意用户体验」。
评审：日本 B2B SaaS 设计视角（freee / SmartHR / kintone 风格），ja-JP、1440 / 1280 / 1024 / 390 宽走查，截图在 /tmp/pi-ja-design-review/（评审者本机）。
下面逐条照录评审结论（编号用于提交与回归），「执行分组」见末尾。

## P0（必须修）
1. **日文用中文字体渲染**（`src/styles/tokens.css` 的 `--font-sans` / `--font-serif`）：字体栈 PingFang SC / Hiragino Sans GB / Songti SC，日文显示中文字形与标点。改为按语言：
   `:root:lang(ja){ --font-sans: "Hiragino Sans","Hiragino Kaku Gothic ProN","Noto Sans JP","BIZ UDPGothic","Yu Gothic UI","Yu Gothic","Meiryo",system-ui,sans-serif; --font-serif: var(--font-sans); }`；中文保持现状。日文不用衬线标题。`index.html` 初始 `lang="zh-CN"` 与中文 title / description：服务端按 Accept-Language（与已登录账号语言）设置 lang、标题本地化。
2. **IME 变换中按 Esc 丢失输入**：`AssetHeader.tsx` 描述编辑 Esc、`ConversationHeader.tsx` 改名 Esc（Enter 缺 keyCode 229）、`Composer.tsx` 斜杠菜单 Enter 缺 229；Radix 的 dialog / sheet / alert-dialog / popover 在变换中按 Esc 会关闭。加共用 `isImeComposing(e)`（`nativeEvent.isComposing || isComposing || keyCode === 229`），所有响应 Enter / Esc 的 onKeyDown 都用；各 Content 原语 `onEscapeKeyDown` 在变换中 preventDefault。
3. **公开链接页把 Markdown 原文显示给外部访客**（`src/app/PublicLinkPage.tsx` 显示 description）：消息类型不显示描述，或去 Markdown、两行截断。存消息时名字改为「会话标题（YYYY/MM/DD）」而不是正文前 60 字。
4. **有公开链接时仍显示「非公開」**（资产页头 meta、资产库可见性列、分享对话框）：按最高暴露程度显示——「公開リンクあり（誰でも閲覧可）」>「リンクを知っているメンバー」>「メンバーが閲覧可能」>「非公開」；公开状态用地球图标 + 警示色；分享对话框公开链接一行加警示「このリンクを知っている人は、ログインせずに誰でも閲覧できます」。
5. **审计日志显示原始事件码与 ID**（`src/features/settings/audit/AuditPage.tsx`）：动作映射为可读标签（「メッセージをライブラリに保存」「共有設定を変更」「公開リンクを作成」…，原始码放 tooltip），显示对象名称（可点击）而非 ID，完整时间 `2026/10/07 16:25:03`，加筛选（期间、操作者、操作）与「CSV をエクスポート」（UTF-8 带 BOM，Excel 可开）。
6. **通知「誰か さんが…」**（`src/app/notifications.ts` + app 字典「有人」）：没有操作者名时用单独模板「「{name}」が共有されました」，只有真实名字才加 さん。
7. **「〇〇 さん」前有空格**：home「{greeting}，{name}」→「{greeting}、{name}さん」；app / auth / settings 里同类；资产转移 toast 加 さん：「「{asset}」を{name}さんに譲渡しました」。名字本身的空格保留。

## P1（强烈建议）
8. **对比度不达 WCAG AA**（tokens.css）：`--ink-3: #736b60`（canvas 4.95、surface-2 4.58）；`--ink-4: #857c70` 只用于装饰性文字，时间戳与提示改用 ink-3；禁用的发送按钮对比度提高。
9. **日文断行（禁则）**（`src/styles/base.css`）：`:lang(ja) body{ line-break: strict; overflow-wrap: anywhere; }`；`:lang(ja) :is(h1,h2,h3,p,…){ word-break: auto-phrase; text-wrap: pretty; }`；标题、按钮、label `text-wrap: balance`。
10. **日文行高过紧**：`:lang(ja)` 下 `--text-ui--line-height: 22px`、`--text-caption--line-height: 20px`、`--text-body--line-height: 26px`；聊天正文 1.75；正文可加 `letter-spacing: .02em`（标题与数字不加）。
11. **含日文的文字用了等宽字体**：`ConversationHeader.tsx`（ターン · ツール回数）、`Steps.tsx`、`RunTraceList.tsx` 改 `font-sans tabular-nums`；等宽只给 ID 与代码。
12. **长标题塞进对话框标题与 toast**：分享、转移、删除确认对话框用固定短标题（「共有設定」「オーナー権限の譲渡」「ゴミ箱に移動しますか？」），名字放正文的单行芯片（truncate + title）；保存 toast「ライブラリに保存しました」+ 名字第二行截断一行。
13. **存到资产库可重复点、生成重复**（`Messages.tsx`）：存过后变「保存済み」（实心 BookmarkCheck，可点开）；按钮显示图标 + 文字「ライブラリに保存」；操作行常驻 60% 不透明度；「再生成」同一行。
14. **删除没有撤销、回收站没有说明**：toast 加「元に戻す」（8 秒）；回收站横幅「ゴミ箱のアイテムは、移動してから 30 日後に完全に削除されます。」；列「完全削除まで あと {n} 日」；行内「復元」「完全に削除」按钮；「ゴミ箱を空にする」。
15. **工作空间级公开链接开关无确认**：开、关都确认（关时说明「既存の公開リンク {n} 件がただちに無効になります。」），两种都记审计。
16. **分享对话框两种生效方式混在一起、死路**：分成「メンバー」「リンク」两段，链接段注明「リンクはすぐに有効になります」；对所有者显示「設定を開く」；链接到期显示「有効期限：2026/10/14 16:35」。
17. **会话的分享藏在 ⋯ 菜单、菜单顺序有风险**（`ConversationHeader.tsx`）：页头加可见的「共有」按钮；菜单顺序 共有 / 実行トレース / エクスポート / アーカイブ / 分隔线 / 削除；菜单 `min-w-[200px]`、项不换行。
18. **转移对话框死路**：没有可接收成员时菜单项禁用并给出原因 tooltip「譲渡できるメンバー（オーナー・編集者）がいません」；对话框内加「メンバーを招待」链接。
19. **成员页空状态与待接受邀请矛盾**（`src/features/settings/members/`）：有待接受邀请时不显示空状态、只保留页头 CTA；角色用带一行说明的单选卡片代替被截断的 Select；明确说明邀请不会发邮件、加「招待リンクを再発行」。
20. **不能改密码 / 编辑个人资料**（`src/app/UserMenu.tsx`）：加「アカウント設定」（姓名、邮箱、「パスワードを変更」）；用户 ID 显示为「ユーザー ID」+ 复制按钮。（SSO / 2FA 记为后续）
21. **API Key 表单**：有效期改选择（30 日 / 90 日（推奨）/ 1 年 / 無期限），默认 90 天；确认按钮「保存したので閉じる」；日文统一「API キー」。
22. **模型连接表单**（`providers/ProviderFields.tsx`）：「入力単価（USD / 100 万トークン）」；数字用 `Intl.NumberFormat` 千分位；上下文窗口、缓存、重试等收进「詳細設定」。
23. **日期时间与时长格式**（`src/lib/format.ts`）：非当年显示年份 `2025/10/07 16:24`；title 提示完整「2026年10月7日(水) 16:24」；列表中 24 小时内用相对时间（`Intl.RelativeTimeFormat`）；时长「0.4 秒」「1 分 05 秒」。
24. **资产库没有列标题**：加粘性表头「名前 / オーナー / 公開範囲 / 更新日時」（可排序）；「種類」改下拉筛选；每个范围给页标题。
25. **连接卡片文字溢出**（`src/features/connections/`）：`shrink-0 whitespace-nowrap` + 间距；文案「エージェント 1 件で使用中」。
26. **窄屏 / 移动端**（`src/app/Shell.tsx`）：1200px 以下侧栏自动收成图标栏；768px 以下侧栏改抽屉 + 汉堡按钮；1100px 以下隐藏所有者与可见性列；1024px 以下设置导航「実行サービス（サンドボックス）」缩短或改标签页。
27. **公开页可被索引、没有上下文**：公开接口与页面 `X-Robots-Tag: noindex, nofollow` + `<meta name="robots" content="noindex">`；页脚「{workspace} の {name}さんが共有 · 閲覧専用 · 有効期限 …」；无效链接页给出下一步「共有した方に新しいリンクを依頼してください」。
28. **术语统一（ja）**：所有权转移 → 譲渡 / オーナー権限（不用 移転・移譲・所有権・所有者）；离职交接 → 引き継ぎ / 引き継ぎ先（不用 受取人・受け取る人）；移出成员 → 削除（不用 除外）；吊销 → 無効化（不用 失効）；会话 → 会話（「新しい会話」，不用 チャット）；量词 → 件（不用 個）；失败 → 「〜できませんでした。」；重试 → 「しばらくしてからもう一度お試しください。」；长音：フォルダー / ブラウザー / コンテナー；工作空间菜单副标题「スクリプト実行」与设置导航统一；`grant::恢复` 用「再許可」。
29. **服务端 / 系统错误给出下一步**：「サーバーでエラーが発生しました。しばらくしてからもう一度お試しください。（リクエスト ID：{id}）」；权限错误「閲覧者のため、この操作はできません。編集が必要な場合はオーナーに依頼してください。」；登录错误去掉多余前缀。

## P2（打磨）
30. 首页输入框信息行开头多余的「·」；Agent 胶囊最大宽 280px + tooltip；开场问题卡片去掉重复 Agent 名的副标题。
31. 输入框占位太长被截断：「メッセージを入力（/ でスキルを呼び出し）」。
32. 自动会话标题在固定长度处截断无省略号：按词组边界截断并加「…」。
33. Agent 卡片标题在 1440 也被截断：允许两行或最小宽 360px、三列。
34. 设置 · 数据与存储：标签列 200px；面向 SaaS 用户的文案里出现 `.env`、`docs/SANDBOX.md`、`ALLOW_PRIVATE_INTEGRATIONS`、复制 data 目录——对非平台管理员隐藏自建部署说明，改为数据处理说明（存在哪、加密、保留期、模型提供方是否训练）。
35. 通知弹层：列表为空时隐藏「すべて既読にする」。
36. 侧栏分组「構築」→「作成と管理」；默认工作空间名「Martech ワークスペース」→「{name}さんのワークスペース」。
37. 进行中文案一律带「…」（作成中… / 送信中… / 読み込み中…）。
38. 按钮与状态：「許可する / 拒否」→「許可 / 拒否」；「準備完了」→「利用可能」；「{time} に期限切れ」→「有効期限：{time}」；「7 天」→「7 日間」。
39. 未保存浮条遮住系统提示词输入框：滚动区底部留 64px。
40. 修正字体后检查标题里的拉丁文与「Pi Studio」字标。
41. 发送键选项：可选 ⌘/Ctrl+Enter 发送，提示里显示当前设置。

## 已经做得好的（保持）
主输入框的 IME 处理与提示；です・ます基本自然、全角标点一致、拉丁文与数字两侧空格一致；破坏性操作说明后果清楚；Agent 编辑器未保存守卫；演示模式标注清楚；空状态有引导；登录错误说明原因与下一步；登录前可切换语言；头像用姓的首字；24 小时制；表格千分位；权限文案说明谁能操作。

## 执行分组（并行，文件不重叠）
- **A 基础（排版、IME、格式、窄屏）**：1、2、8、9、10、11、23、26、40、37（通用组件内的）。文件：`src/styles/**`、`src/lib/**`、`src/components/**`、`src/app/Shell.tsx`、`src/app/Sidebar.tsx`（只做响应式）、`index.html`、`server/http-static.ts`（lang 与标题）。字典：common、components。
- **B 资产与会话**：3、4、12、13、14、16、17、18、24、25、30、31、32、33、41，以及 6 以外的资产相关文案。文件：`src/features/assets/**`、`src/features/conversation/**`、`src/features/home/**`、`src/features/connections/**`、`src/features/agents/**`、`server/assets/**`（资产列表带链接暴露信息、清空回收站、存消息命名）、`server/studio/session-title.ts`。字典：assets、conversation、home、connections、agents、apps。
- **C 设置、账号、审计、通知、公开页与全局文案**：5、6、7、15、19、20、21、22、27、28、29、34、35、36、38、39。文件：`src/features/settings/**`、`src/features/auth/**`、`src/app/**`（Shell/Sidebar 除外）、`server/api.ts`、`server/auth.ts`、`server/seed.ts`、`server/studio/retention.ts`（如需）。字典：settings、auth、app、server。术语统一（28）各组在自己的字典模块里做。

## 执行结果（2026-10-07）
P0 全部、P1 除 SSO / 2FA 外全部、P2 全部完成（分支 feat/ja-ux）。39（未保存浮条遮挡）核对后无需改：编辑器滚动区已有 96px 底部留白。
验收：三库全量测试；UI 走查、三语言走查、资产治理走查；日文界面截图复查（字体实测为 Hiragino Sans，不再出现中文字形）；独立安全复核（3 个 Important 已修并有回归测试）。

### 决定
- 审计日志遵循隐私优先：工作空间所有者在审计里看不到成员私有资产的名字（只显示「页面（非公开）」）；已彻底删除的资产，只有操作者本人能看到当时记下的名字。
- 清空回收站只清自己放进去的、确认那一刻之前的内容；同事放进回收站的保留 30 天由他们自己处理。
- 改密码是账号级操作，不写入工作空间审计（审计按工作空间）；失败按账号限次（15 分钟 10 次）。
- 公开链接页显示分享者姓名与工作空间名（不显示邮箱）；默认工作空间名含创建者姓名——如需匿名可改名。

### 延后
- SSO（SAML）与双重认证：日本企业采购常见要求，需要单独设计。
- 邮件通知（分享、邀请）：需要邮件基础设施。
