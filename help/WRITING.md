# 帮助站写作规范

给写和译帮助站文章的人看。界面文案的总规范在仓库 `docs/copy-style.md`，这里只写帮助文章特有的规则；两者冲突时以 `docs/copy-style.md` 的术语为准。

## 1. 写什么、给谁看

- **场景导向、AI native**：先写用户要做成什么（「上周哪个活动 ROAS 最低」），再写 Kumi 怎么替他做，人只做 Kumi 做不了的事（定口径、确认写操作、拍板、填凭据）。不写功能清单。
- **以当前产品为准**：每个按钮名、菜单路径都要在产品里核对过（产品的中文源文案就是 i18n 的键，英日译文在 `shared/i18n/locales/<语言>/`）。写不准的不写。
- **不写**：底层供应商名（云平台、模型服务商等，用户在选它的地方除外）；和其他 AI 产品的对比；实现细节（沙箱、进程、表名、环境变量名以外的内部标识）。第三方平台（Meta、Shopify、Ptengine）和外部 AI 客户端（Claude Code、ChatGPT……）作为操作对象可以点名。
- **常见问题只写真实遇到过的**：来自工单、真实测试、代码里专门处理过的报错。不编。

## 2. 文章模板

### 操作页（大多数）

```markdown
---
title: 连接 Shopify            # 动词开头的任务
description: 连接后，Kumi 能……   # 一句话：做完能得到什么
type: how-to                   # philosophy | concept | how-to | scenario | reference | troubleshooting | recipe
audience: human                # human | agent | both
assets: [connection]           # 这页涉及的资产类型：conversation | file | ontology | automation | app | connection | skill | agent | memory | layout | model
capabilities: [D05]            # 覆盖矩阵（help/coverage.yaml）里的能力 ID，覆盖检查用；占位页已预填，不要删
philosophy: [answer-first]     # 相关理念（文末自动渲染「相关理念」）
roles: [owner]                 # 谁能操作：owner | editor | member | viewer
plans: [starter, pro]          # 套餐限制（没有就省略）
verified: 2026-10-24@abc1234   # 最后一次对照代码核对的日期与提交
---

<一句话：做完能得到什么，不复述标题。>

:::note[开始前]
- **谁能操作**：……
- **你需要**：……
:::

## 最快的方式：在对话里说一句
> 用户会说的那句话

## 步骤
1. 一步一个动作；条件写在指令前面；界面元素**加粗**并与界面逐字一致。

## 连接后可以这样问（可选）

## 常见问题
<details><summary>问题</summary>

回答
</details>

## 相关文章
- 2–4 篇
```

英文的提示框标题写 `:::note[Before you start]`，日文写 `:::note[始める前に]`；「最快的方式」分别写 "The fastest way: say it in a conversation"、「いちばん早い方法：会話でひと言」；「常见问题 / 相关文章」写 "FAQ / Related articles"、「よくある質問 / 関連記事」。

### 概念页

一句话定义 → 一个营销场景里的例子 → 它怎么工作（不超过 3 点）→ 你会在哪里遇到它 → 下一步（2–4 篇）。

### 参考页

一句话总述 → 表格 → 每项写「含义 + 你该做什么」（错误码按 Stripe 的写法：code | 发生了什么 | 你该做什么）。

页面类型、必含部分与字数下限以 [PLAN-v2.md](PLAN-v2.md) §4 为准；能用的组件（示例 JSON、稳定锚点、「复制给 AI」、场景组合表、资产类型卡……）见 [README.md](README.md)「写作组件」。

## 3. 句子

1. **标题是任务或结果**，动词开头（「连接 Shopify」「用一句话创建自动规则」），不用名词堆叠。
2. **首句一行**说做完能得到什么。
3. **前置条件放最前**：谁能操作、需要什么、哪些套餐可用。
4. **先给最短路径**：每篇操作页先写「在对话里说一句」，再写手动步骤。
5. 称「你」（日文不用「あなた」），主动语态，现在时；条件写在指令前面；每步一个动作。
6. **长度**：操作页 300–900 字，超过就拆；概念页不超过 800 字。
7. **截图克制**：一篇最多 2–3 张，只在用户需要找位置时放；去掉截图正文也要能读懂。截图只用 `scripts/screenshots.mjs` 生成的。
8. **路径**写成 **工作空间设置 → 成员**（英文 **Workspace settings → Members**，日文 **ワークスペース設定 → メンバー**），每一段都是界面上的真实名字。
9. 中文引号用「」；英文用直引号；日文用「」。半角英数与假名、汉字之间加半角空格（日文：Kumi が、API キー、5 分）。
10. 不用套话：一键、轻松、强大、无缝、赋能、真正、感叹号；日文不用「〜を行う」「いただく」。

## 4. 术语表（三语）

和产品界面同一套叫法（详见 `docs/copy-style.md` 第 4 节）。翻译时必须遵守。

| 中文 | English | 日本語 |
|---|---|---|
| Kumi（不译） | Kumi | Kumi |
| 会话 / 新会话 | conversation / New conversation | 会話 / 新しい会話 |
| 工作空间 / 工作空间设置 | Workspace / Workspace settings | ワークスペース / ワークスペース設定 |
| 本体 | Ontology | オントロジー |
| 公共本体 / 场景本体 | Shared ontology / Scenario ontology | 共通オントロジー / シナリオ別オントロジー |
| 对象类型 / 对象 / 关系 | Object types / Objects / Relationships | オブジェクトタイプ / オブジェクト / リレーションシップ |
| 指标 / 口径（指标的定义） | Metrics / definition | 指標 / 定義 |
| 平台口径 / 自有口径 / 默认口径 | Platform-reported / First-party / Default definition | 媒体報告値 / 自社計測値 / 既定の定義 |
| 试算 / 暂不可算 | Try it / Can't calculate yet | 試算 / まだ計算不可 |
| 同义词 / 基准问题 / 变更前后对比 | Synonyms / Benchmark questions / Before / after | シノニム / ベンチマークの質問 / 変更前後の比較 |
| AI 指令 / 验证规则 | AI instructions / Validation rules | AI 指示 / 入力規則 |
| 确认卡 / 允许执行 / 修改后执行 / 拒绝 | confirmation card / Allow / Edit and run / Deny | 確認カード / 許可 / 修正して実行 / 拒否 |
| 等你处理 / 等你确认 | Waiting for you / Waiting for you to confirm | 対応待ち / 確認待ち |
| 首页「今天」 | Home "Today" | ホームの「今日」 |
| 自动规则 / 自动化 | Automated rule / Automations | 自動ルール / オートメーション |
| 按时间 / 按条件 | On a schedule / On a condition | スケジュールで実行 / 条件で実行 |
| 资产 / 资产库 / 回收站 | asset / Library / Trash | アセット / ライブラリ / ゴミ箱 |
| 应用 / 全部应用 / 接着改 | app / All apps / Keep improving | アプリ / すべてのアプリ / 改善を続ける |
| 技能 / 环境变量 / 含脚本 | Skills / Environment variables / Contains scripts | スキル / 環境変数 / スクリプトを含む |
| 连接与能力 / 系统集成 | Connections / Integrations | 接続と機能 / システム連携 |
| 连接 / 授权 / 重新授权 | connect / authorize / reauthorize | 接続 / 認証 / 再認証 |
| 凭据 / 令牌 | credentials / token | 認証情報 / トークン |
| 开启写权限 | Turn on write access | 書き込み権限をオンにする |
| 执行服务 / 执行环境 | execution service / isolated environment | 実行サービス / 隔離環境 |
| MCP 服务 / 已连接的外部应用 | MCP server / Connected apps | MCP サーバー / 接続済みの外部アプリ |
| 所有者 / 编辑者 / 成员 / 查看者 | Owner / Editor / Member / Viewer | オーナー / 編集者 / 一般メンバー / 閲覧者 |
| 编辑者席位 | Editor seats | 編集者シート |
| 套餐 / 积分 / 用量 | Plan / Credits / Usage | プラン / クレジット / 使用量 |
| 免费版 / 入门版 / 专业版 / 企业版 | Free / Starter / Pro / Enterprise | フリー / スターター / プロ / エンタープライズ |
| 个性化 / 记忆 | Personalization / Memory | パーソナライズ / メモリ |
| 界面（界面配置资产） | Layout | レイアウト |
| 主推商品 | featured product | 推し商品 |

## 5. 三语维护

- 中文是源语言。改了中文，同一个提交里改英文、日文（或在提交说明里写清哪几篇还没同步）。
- 第一版 22 篇核心文章三语齐全；其余文章可以只有中文，Starlight 会回退到中文并提示。
- 翻译用模型加本术语表，人工抽检：按钮名逐字对照产品界面，链接换成对应语言前缀，截图换成对应语言的。
