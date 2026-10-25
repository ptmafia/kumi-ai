# Kumi 落地页（site/）

纯静态页面：HTML + CSS + 一段内联的小脚本，没有外部字体、库或图片。

| 文件 | 内容 |
| --- | --- |
| `index.html` / `en.html` / `ja.html` | 首页（中 / 英 / 日）。「少说多看」：首屏一句话 + 重绘的产品演示动画；「你只做四件事」时间轴；三个真实场景的小动画；闭环动态图；价格；结尾。 |
| `how.html` / `how-en.html` / `how-ja.html` | 二级页「看看怎么做到的」：三个场景的五步「AI 做了什么 / 你做了什么」、AI 做的事、需要你拍板的四件事、权限与价格细节，配真实截图。 |
| `home.css` / `how.css` | 两个页面各自的样式（颜色、字体取自 `src/styles/tokens.css`）。 |
| `privacy*.html` / `terms*.html` | 隐私政策与服务条款（中 / 英 / 日，自包含）。由 `src/legal.mjs` 生成；外部 AI 客户端目录（Claude、ChatGPT）上架必填，Kumi 的授权页页脚经 `KUMI_PRIVACY_URL` / `KUMI_TERMS_URL` 链到它们。现在是**草稿**：运营主体、联系邮箱、生效日期是占位，适用法律未定，发布前填好并经法务审阅：`KUMI_LEGAL_ENTITY=… KUMI_LEGAL_EMAIL=… KUMI_LEGAL_DATE=… node site/src/legal.mjs`（三项都给了页面上的「草稿」提示才消失）。 |

页头和页脚的语言切换在同一页面的三种语言之间跳转。

### 首页的动画

- 演示、时间轴、闭环图、场景卡都是 HTML / CSS / SVG 重绘的界面，不是截图轮播；只动 `transform` / `opacity`（闭环图的流入箭头用了虚线偏移）。
- 内联脚本（`src/render.mjs` 里的 `SCRIPT`）：带 `data-seq` 的容器进入视口才播放，按步骤加 `s1`…`sN` 类，打字和数字滚动；离开视口暂停。
- 没有脚本时容器保留 `done` 类，显示最后一帧；`prefers-reduced-motion: reduce` 时脚本不播放，同样停在最后一帧，CSS 也关掉所有动画和过渡。
- 演示里的数字都来自产品走查：双 11 ROAS（Meta 3、Google Ads 2）、门店单客成本（¥9.10 / ¥18.47、规则试跑会提醒 2 次）、会员积分兑换率（45.4% → 40.1%）。改文案时不要换成编的数。

## 本地预览

```bash
python3 -m http.server 8090 --directory site   # 然后打开 http://127.0.0.1:8090/
```

直接双击打开 `site/index.html` 也能看。不要用 3008 端口（那是产品本身）。

## 部署

把 `site/` 下的全部 `*.html`、`home.css`、`how.css` 和 `assets/` 上传到任意静态托管即可；`src/` 和这份 README 不用上传。

「免费试用」「开始使用」按钮指向产品的注册入口，企业版「联系我们」指向联系方式。现在默认都是 `/`，定了正式域名后这样重新生成：

```bash
KUMI_APP_URL=https://<产品地址>/ KUMI_CONTACT_URL=mailto:<联系邮箱> node site/src/render.mjs
```

（记在 `docs/LAUNCH-CHECKLIST.md`「落地页」。）

## 改文案

HTML 都是生成的，**不要直接改 HTML**：

- 首页文案：`src/copy.{zh,en,ja}.mjs`；二级页文案：`src/how.{zh,en,ja}.mjs`。同一页面三种语言结构相同，一起改。
- 模板：`src/render.mjs`（首页，并引入 `src/how.mjs` 生成二级页）。
- 改完运行 `node site/src/render.mjs`。
- 字数：`node site/src/count.mjs`。首页首屏不超过 40 个汉字、整页正文不超过 600 个汉字（英日按同等密度）。
- 文案规则：短句、具体、不写套话；术语按 i18n 词典；只写已经实现的能力，不编客户、Logo 和效果数字；不出现底层供应商和模型厂商的名字。

## 换截图

截图只在二级页里出现（首页场景卡的「看截图」也链到其中三张）。截图在 `assets/shots/`，命名是 `<名字>-<语言>.webp`，每个名字三种语言各一张（没有该语言的版本时放中文那张的副本）：

| 名字 | 用在 | 现在的来源 |
| --- | --- | --- |
| `a-answer` | 场景一 · 回答带出处 | `scripts/ontology-walkthrough.mjs`：会话里的 ROAS 卡片（三语） |
| `a-review` | 场景一 · 主管批准改预算 | `scripts/ontology-p1-walkthrough.mjs`：评审单（三语） |
| `a-changes` | 场景一 · 同义词自动补上 | ontology-p1-walkthrough：检查变化（三语） |
| `b-answer` | 场景二 · 单客成本的回答 | 真实模型走查 12：问店长与单客成本（只有中文） |
| `b-rule` | 场景二 · 自动规则试跑 | 真实模型走查 12：自动规则确认卡（只有中文） |
| `c-metric` | 场景三 · 兑换率两种算法 | 真实模型走查 12（会员积分）：口径题（只有中文） |
| `c-compare` | 场景三 · 变更前后对比 | 真实模型走查 12：发布对话框逐题（只有中文） |
| `c-diagnose` | 场景三 · 期望值过期 | 真实模型走查 12：Kumi 的提问卡（只有中文） |

真实模型走查的原图里有侧栏（会话名、账号名），裁图时只留中间的卡片或对话框。

步骤：

1. 用 `scripts/` 里的走查脚本重新截图（它们用随机端口和临时数据库，不碰 3008），或在演示工作空间里手动截。**截图里不能出现真实的个人邮箱、密码或客户数据**；演示数据用走查脚本自带的那套（「所有者的工作空间」「双 11」「投放分析」……）。
2. 裁掉侧栏和与主题无关的部分，宽度 650–1000px 为宜；对话框按对话框的白色边缘裁，圆角由页面的窗框盖住。
3. 转成 WebP：`cwebp -q 86 in.png -o site/assets/shots/<名字>-<语言>.webp`。
4. 改 `src/how.*.mjs`（首页的是 `src/copy.*.mjs`）里对应的 `alt`（写清图里是什么，读屏会念），然后 `node site/src/render.mjs`——模板会读出新图片的宽高写进 `<img>`。

英文、日文的截图界面是对应语言，但走查脚本的演示数据（对象名、指标名）是中文的；要换成全英文或全日文的演示数据，需要给走查脚本加对应语言的种子数据。

## 自查

```bash
node site/src/shoot.mjs            # 静态截图（减少动态，停在最后一帧）放在 /tmp/kumi-landing-v3/shots/
node site/src/record.mjs           # 首页动画逐帧录制，放在 /tmp/kumi-landing-v3/rec/，并检查每一帧有没有横向溢出、减少动态时是否静止
python3 site/src/frames2gif.py /tmp/kumi-landing-v3/rec   # 把逐帧拼成 GIF
```

起一个临时静态服务（随机端口），用 Playwright 截首页中文 1440 / 1024 / 420、英文与日文 1440 / 420，以及二级页中文 1440 / 420 的整页图，并检查：没有横向滚动、没有元素超出视口、图片都加载出来、标题和按钮的文字没被裁掉、图文块互不重叠。有问题时退出码为 1，明细在 `report.json`。页面高于 16000px 时（420 宽的长页面）分段保存为 `-p1.png`、`-p2.png`（浏览器一次最多截 16384px）。需要本机装有 Chrome（或用 `CHROME_PATH` 指定）。
