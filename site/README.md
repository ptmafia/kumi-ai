# Kumi 落地页（site/）

纯静态的营销官网首页：HTML + CSS，没有脚本、没有外部字体和图片。三种语言各一个文件：

| 文件 | 语言 |
| --- | --- |
| `index.html` | 中文（主语言） |
| `en.html` | English |
| `ja.html` | 日本語 |

页头和页脚的语言切换在三个文件之间跳转，`<link rel="alternate" hreflang>` 互相指向。

## 本地预览

```bash
python3 -m http.server 8090 --directory site   # 然后打开 http://127.0.0.1:8090/
```

直接双击打开 `site/index.html` 也能看。不要用 3008 端口（那是产品本身）。

## 部署

把 `site/` 下的 `index.html`、`en.html`、`ja.html`、`styles.css` 和 `assets/` 上传到任意静态托管即可；`src/` 和这份 README 不用上传。

「免费试用」「开始使用」按钮指向产品的注册入口，企业版「联系我们」指向联系方式。现在默认都是 `/`，定了正式域名后这样重新生成：

```bash
KUMI_APP_URL=https://<产品地址>/ KUMI_CONTACT_URL=mailto:<联系邮箱> node site/src/render.mjs
```

（记在 `docs/LAUNCH-CHECKLIST.md`「落地页」。）

## 改文案

三个 HTML 是由同一个模板生成的，**不要直接改 HTML**：

- 文案：`src/copy.zh.mjs`（中文源文案）、`src/copy.en.mjs`、`src/copy.ja.mjs`，三个文件的结构一样，改一种语言时对照另外两种一起改。
- 模板：`src/render.mjs`（页面结构、闭环示意图的 SVG）。样式：`styles.css`（颜色、字体取自 `src/styles/tokens.css` 与 `docs/design-system.md`）。
- 改完运行 `node site/src/render.mjs`，只用 Node 自带模块，不需要安装依赖。

文案规则：

- 术语和 `shared/i18n/locales/{en,ja}` 里的译法一致（本体 / Ontology / オントロジー、公共本体、场景本体、对象、验证规则、AI 指令、同义词、计算方式……），见 `docs/copy-style.md` 第 4 节与 `docs/research/2026-10-11-ontology-terminology.md`。
- 只写已经实现的能力（以 `docs/product-review/2026-10-10-acceptance.md` 和 README 为准）；不编造客户、Logo 和效果数字。
- 不出现底层供应商和模型厂商的名字；执行环境叫「执行服务」或「Kumi 托管的执行服务」。
- 价格来自 `shared/billing/plans.ts`：人民币含税，美元不含税，日元税抜（另加 10% 消费税）。改价时三份文案一起改。

## 换截图

截图在 `assets/shots/`，命名是 `<名字>-<语言>.webp`，每个名字三种语言各一张（没有该语言的版本时放中文那张的副本）：

| 名字 | 用在 | 现在的来源（产品走查脚本的输出，裁掉了侧栏） |
| --- | --- | --- |
| `answer-card` | 首屏 | `scripts/ontology-walkthrough.mjs`：会话里的 ROAS 卡片 |
| `builder-question` | 构建 · 构建助手提问 | `scripts/ontology-scratch-walkthrough.mjs`：指标选择题（只有中文） |
| `import-card` | 构建 · 缺什么传什么 | `scripts/ontology-journey-walkthrough.mjs`：导入确认卡（只有中文） |
| `overview` | 构建 · 两层结构 | journey（中文）/ ontology-walkthrough 术语页（英日）：本体总览 |
| `graph` | 构建 · 关系图 | journey（中文）/ ontology-walkthrough（英日）：关系图 |
| `compare` | 构建 · 变更前后对比 | `scripts/ontology-compare-walkthrough.mjs`：发布对话框 |
| `rule-card` | 处理 · 自动规则 | `scripts/ontology-rules-walkthrough.mjs`：建规则的确认卡 |
| `source-drawer` | 消费 · 回答带出处 | ontology-walkthrough：点开卡片来源后的指标详情 |
| `review` | 消费 · 写回平台 | `scripts/ontology-p1-walkthrough.mjs`：主管的评审单 |
| `changes` | 闭环 | ontology-p1-walkthrough：检查变化（同义词与待处理） |
| `consent` | 安全与治理 | journey：上传含个人信息的文件时的同意书（只有中文） |

步骤：

1. 用 `scripts/` 里的走查脚本重新截图（它们用随机端口和临时数据库，不碰 3008），或在演示工作空间里手动截。**截图里不能出现真实的个人邮箱、密码或客户数据**；演示数据用走查脚本自带的那套（「所有者的工作空间」「双 11」「投放分析」……）。
2. 裁掉侧栏和与主题无关的部分，宽度 650–1000px 为宜；对话框按对话框的白色边缘裁，圆角由页面的窗框盖住。
3. 转成 WebP：`cwebp -q 86 in.png -o site/assets/shots/<名字>-<语言>.webp`。
4. 改 `src/copy.*.mjs` 里对应的 `alt`（写清图里是什么，读屏会念），然后 `node site/src/render.mjs`——模板会读出新图片的宽高写进 `<img>`。

英文、日文的截图界面是对应语言，但走查脚本的演示数据（对象名、指标名）是中文的；要换成全英文或全日文的演示数据，需要给走查脚本加对应语言的种子数据。

## 自查

```bash
node site/src/shoot.mjs            # 截图放在 /tmp/kumi-landing/shots/
```

起一个临时静态服务（随机端口），用 Playwright 截中文 1440 / 1024 / 420、英文与日文 1440 / 420 的整页图，并检查：没有横向滚动、没有元素超出视口、图片都加载出来、标题和按钮的文字没被裁掉、图文块互不重叠。有问题时退出码为 1，明细在 `report.json`。页面高于 16000px 时（420 宽的长页面）分段保存为 `-p1.png`、`-p2.png`（浏览器一次最多截 16384px）。需要本机装有 Chrome（或用 `CHROME_PATH` 指定）。
