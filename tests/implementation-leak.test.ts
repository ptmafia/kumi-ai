// 正文里露出的实现细节（2026-10-14 走查 P1-1、复测 14–16）：shared/implementation-leak.ts
import test from "node:test";
import assert from "node:assert/strict";
import { implementationLeaks } from "../shared/implementation-leak.ts";

test("走查里出现过的实现细节都能认出来", () => {
  const cases: [string, string][] = [
    ["我刚用 compute_metric 算了一下：ROAS 2.3", "compute_metric"],
    ["按 store.city 拆开看，上海最好", "store.city"],
    ["按 marketing_initiative 归组", "marketing_initiative"],
    ["（公共本体 core v11，平台口径 v1）", "core v11"],
    ["我刚用 core 本体试算", "core"],
    ["返回 `truncated: true`、0 行", "truncated: true"],
    ["之前取数超 256KB 报错", "256KB"],
    ["预览跑在端口 4173 上", "端口 4173"],
    ["文件在 /home/user/projects/app 里", "/home/user"],
    ["按技能文件 references/definitions.md 的写法", "references/definitions.md"],
    ["应用里调 kumi.user.get() 拿到当前用户", "kumi.user.get("],
    ["per the shared ontology `core` v11", "`core`"],
  ];
  // 英文标识只认已知的名字（#32）：这里给出本体里的名字
  const names = ["store", "city", "marketing_initiative"];
  for (const [text, want] of cases) assert.ok(implementationLeaks(text, { names }).some((x) => x.includes(want) || want.includes(x)), `${text} → ${implementationLeaks(text)}`);
});

test("本体英文名紧贴汉字（按community）才算；业务话、品牌名、链接、文件名、代码块不算", () => {
  assert.deepEqual(implementationLeaks("按community 拆开，新品尝鲜群最好", { names: ["community", "store"] }), ["community"]);
  assert.deepEqual(implementationLeaks("Meta 昨天花了 $8,612.92，ROAS（平台口径）2.34。", { names: ["campaign"] }), []);
  assert.deepEqual(implementationLeaks("详见 [报表](https://example.com/a_b.c) 或 report_2025.csv，邮件 a_b@x.com"), []);
  assert.deepEqual(implementationLeaks("示例：\n```js\nkumi.user.get()\nconst a_b = 1\n```\n就这样"), []);
  assert.deepEqual(implementationLeaks("The core message is simple: spend fell 12%."), []);
  assert.deepEqual(implementationLeaks("utm_source 写 newsletter 就行"), []);
});

test("用户问题里写了的词可以照写", () => {
  assert.deepEqual(implementationLeaks("compute_metric 是按本体口径算数的工具。", { question: "compute_metric 是干嘛的？" }), []);
});

test("日文回答里写中文的「本体」「公共本体」算；「本体価格」不算", () => {
  assert.deepEqual(implementationLeaks("公共本体（共通）の下単転換率は 25.2% です。"), ["公共本体"]);
  assert.deepEqual(implementationLeaks("本体の定義によると、新品グループが最も高いです。"), ["本体"]);
  assert.deepEqual(implementationLeaks("本体価格は 3,000 円です。"), []);
});

test("接入数据 / 建应用时，在建的动作名、字段名不算外露（工具名、core、路径照样算）", () => {
  assert.deepEqual(implementationLeaks("小红书的集成建好了（读动作 list_notes）。", { technical: true }), []);
  assert.deepEqual(implementationLeaks("小红书的集成建好了（读动作 list_notes）。", { tools: ["list_notes"] }), ["list_notes"]);
  assert.deepEqual(implementationLeaks("小红书的集成建好了（读动作 list_notes）。"), [], "没登记的英文标识不算（#32）");
  assert.ok(implementationLeaks("我用 compute_metric 试了一下", { technical: true }).includes("compute_metric"));
});

test("过程话（process）另外认库名、渲染技术词、文件路径、沙箱 / 容器 / 依赖安装类词（用户截图那种）", () => {
  const cases: [string, string][] = [
    ["找到原因了：sigma 在这个环境里 WebGL 画不出来，改用 SVG 兜底。", "sigma"],
    ["sigma 在这个环境里 WebGL 画不出来", "WebGL"],
    ["改用 SVG 兜底", "SVG"],
    ["沙箱又被回收了，我把项目目录恢复一下。", "沙箱"],
    ["把源码拷到 /tmp 里再装一次", "/tmp"],
    ["源码在 tmp 下面", "tmp"],
    ["项目目录被清空了", "项目目录"],
    ["重装依赖后再试", "重装依赖"],
    ["改一下 src/App.tsx 里的图形组件", "src/App.tsx"],
    ["用 npm 装上 graphology", "npm"],
    ["换成 echarts 画", "echarts"],
    ["Switching to Canvas rendering in the sandbox.", "Canvas"],
    ["サンドボックスが回収されたので復元します", "サンドボックス"],
    ["React 组件报错了", "React"],
    ["改用 PostgreSQL 存", "PostgreSQL"],
  ];
  for (const [text, want] of cases) {
    const got = implementationLeaks(text, { process: true });
    assert.ok(got.some((x) => x.toLowerCase() === want.toLowerCase()), `${text} → ${got}`);
  }
});

test("过程话识别不误伤：业务名词、日期比值、普通说法、用户自己提到的词", () => {
  const ok = [
    "找到原因了：图形组件在部分电脑上画不出来。",
    "恢复应用源码。",
    "执行环境空闲太久被回收了，我恢复一下。",
    "换成更稳的画法，画不出来时自动退回普通图形。",
    "查一下 10/14 的 ROAS/CPA 和上周比怎么样。",
    "按门店和城市拆开看双 11 的销售进程。",
    "销售终端的数据也接进来。",
    "看一下 Meta 和 TikTok 的花费。",
    "把图表改成按周汇总。",
    "Checking last week's spend by channel.",
    "Customers react quickly to discounts.",
    "先看看节点之间的关系图。",
    "整理一下第 3 季度的复盘报告（report_2025.csv）。",
  ];
  for (const text of ok) assert.deepEqual(implementationLeaks(text, { process: true }), [], text);
  // 用户自己提到的库名 / 业务名（「Sigma 系列」「sigma 图谱」）不算
  assert.deepEqual(implementationLeaks("先看 Sigma 系列这周的销量。", { process: true, question: "Sigma 系列这周卖得怎么样" }), []);
  assert.deepEqual(implementationLeaks("sigma 画不出来，我换个画法。", { process: true, question: "我的 sigma 图谱是空白的" }), []);
  // 最终回答（不带 process）不因这些词改写：提到 SVG 文件、沙箱不算
  assert.deepEqual(implementationLeaks("已导出 SVG 文件，可以直接下载。"), []);
});
