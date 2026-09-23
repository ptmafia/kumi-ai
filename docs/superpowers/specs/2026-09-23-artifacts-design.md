# Artifacts 设计：会话内渲染 + 资产库留存

**状态**：已批准，待实施
**日期**：2026-09-23
**数据层**：已随 `6915339` 落地（`artifact` 资源类型）

## 1. 要解决什么

Agent 产出 HTML 时，现在只能作为一段代码塞在消息流里——看不到效果，也留不下来。
本期让这类产出：

1. 在会话里直接渲染出来（可交互）
2. 由用户决定是否留存进"资产库"，留存后可反复取用、可回滚到旧版本

"资料库就是资产库，生成的 HTML 是其中一种资产类型"是需求原话，所以 artifact
不是新建一套存储，而是 `Resource` 的第六种 `kind`。

## 2. 范围

**做**：前端识别 HTML 产出、会话内渲染、手动保存进资产库、版本化、资产库管理界面。

**不做**（列出是为了防止实施时范围蔓延）：

- Agent 侧的 `create_artifact` 工具。它要改 `server/studio/tools.ts`，而 harness
  迁移第 3 期正在该文件上做不可逆切换。排到第二期。
- 自动保存。用户明确选择"保存才存"。
- 执行产物下载接口。`ArtifactConfig.artifacts` 字段继续留空，`docs/SANDBOX.md`
  里的同名能力本来也没实现。
- HTML 之外的格式。`format` 字段已预留 `markdown` / `svg`，但本期只接受 `html`。

## 3. 数据模型（已实现）

```ts
export type ArtifactConfig = {
  format: "html";
  content: string;
  description: string;
  agentId: string;   // 产出它的 Agent，可空
  sessionId: string; // 产出它的会话，可空
};
```

三条已固化的判断：

- **`content` 上限 1MB**。`resources.data` 随 bootstrap 全量下发，超大正文会拖垮
  首屏。
- **`agentId` 填了就校验存在**，避免资产详情指向一个已删除的 Agent。
- **`sessionId` 不校验存在性**。会话可以归档或删除，资产不该因此失效。

## 4. 识别策略

前端从 assistant 消息的 markdown 中查找 ```html 代码块。

**门槛**：块内容必须包含 `<!doctype`、`<html` 或 `<body` 之一，才视为 artifact。

没有这道门槛的话，Agent 讲解时贴的 HTML 片段（`<div class="x">…</div>`）会被误判
成可渲染的产物。门槛偏严：漏掉一个真 artifact 的代价是用户看到普通代码块，而误判
的代价是消息流里冒出一堆假卡片。

每条消息最多取第一个符合条件的块。流式输出过程中不识别——等消息落库后再判定，
否则半截 HTML 会反复触发渲染。

## 5. 呈现

消息流里是一张紧凑卡片：标题、`HTML` 标记、大小、「打开」。

点开时在对话区上方盖一层全高面板，关闭即回到会话。**不新增第四栏**——实测 1440
宽下对话区只剩 924px，再切一刀会挤到不可用；覆盖层在窄屏上也成立。

面板内有：预览 / 源码切换、保存按钮、关闭。

## 6. 运行边界

用户要求："都运行，但不运行外部脚本"。

实现：`<iframe sandbox="allow-scripts">` + `srcdoc`，并在 HTML 最前面注入

```html
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; script-src 'unsafe-inline';
               style-src 'unsafe-inline'; img-src data:;">
```

**关键：不能给 `allow-same-origin`**。它与 `allow-scripts` 同时存在时，iframe 内
的脚本可以移除自己的 sandbox 属性，整个隔离形同虚设。

多条 CSP 策略取交集，所以即使 artifact 自带一条更宽松的 CSP，合并结果仍然只会更
严，绕不过去。

### 实测证据

用 Playwright 起宿主页 + iframe 实测（脚本见实施计划）：

| 行为 | 结果 |
|---|---|
| 内联 `<script>` | 运行 |
| 外部 `<script src="https://cdn…">` | 被阻止，全局未定义 |
| 访问 `parent.document` | 抛异常，BLOCKED |
| `fetch()` 外发 | CSP 拦截 |
| 宿主读取 iframe 文档 | 不透明源，读不到 |

## 7. 保存与版本

点「保存到资产库」后弹窗，填名称与描述。

**归属判断交给用户**：如果当前会话已经保存过资产，弹窗多一个选项——新建资产，
或更新到已有的某条。

之所以不自动判断：前端识别方案里，第二次产出的 HTML 究竟是"上一个的新版本"还是
"一个全新的页面"，前端拿不到这个信息（工具驱动方案里 Agent 能显式声明，那是第二
期的事）。按会话自动归并会在"一次会话做两个不同页面"时出错；按标题匹配依赖 Agent
随口起的标题，不可靠。既然存不存已经由用户决定，存到哪也由用户决定，没有猜错的
可能。

更新走既有的 `updateResource`，自动写入 `resource_versions`，复用现成的回滚机制。

## 8. 资产库界面

「连接与资源」页增加第五个 tab「资产」，与工具 / MCP 服务 / Skills / 记忆并列。

行内容：名称、描述、版本数、来源 Agent、更新时间。
操作：预览（复用第 5 节的面板）、下载 `.html`、删除。

## 9. 测试策略

- **识别门槛**：完整 HTML 文档被识别；`<div>` 片段不被识别；一条消息多个 html 块
  只取第一个。
- **沙箱行为**：用第 6 节的探针形态断言四条——内联脚本运行、外部脚本被阻止、
  `parent.document` 不可达、宿主读不到 iframe。这是安全边界，必须有测试守。
- **CSP 注入**：artifact 自带 CSP 时，注入结果仍然阻止外部脚本。
- **保存两条路径**：新建产出一条新资源；更新写入新版本且可回滚。
- **数据层**（已随 `6915339` 落地 8 条）：落库读回、缺省值、超限与非法 format 被
  拒、悬空 `agentId` 被拒、与既有 kind 互不串味。

## 10. 与并发施工的关系

仓库内另有两个会话在工作：

- `pi-agent-studio-local-04`：harness 迁移第 3 期，领域是 `server/api.ts`、
  `server/studio/*`、`server/runtime.ts`、`tests/`、`docs/`、`scripts/`
- `pi-agent-studio-local-bc`：ORM 多数据库持久层，目前只有 spec

本期实施**只动 `src/**`**，数据层三处改动已在 `6915339` 提交完毕，因此与两者无
文件级交集。

提交一律用 `git commit -- <path>`：该形式绕过 index，只取指定路径的工作区内容，
其余暂存内容不受影响。`.git/index` 是仓库级共享的，`git add X && git commit` 会
把别人正处于暂存态的文件一起带走——这在本仓库已真实发生过两次。未跟踪的新文件需
先 `git add`，再 `git commit -- <路径>`，实测该组合同样不会波及他人暂存内容。

## 11. 已知边界

- 识别依赖 Agent 把 HTML 放进 ```html 代码块。用了别的语言标记或裸输出则识别不到。
  第二期的工具方案没有这个问题。
- 版本链靠用户手动选择维系。用户每次都选"新建"就会得到一堆独立资产，系统不纠正。
- `img-src data:` 意味着外部图片不显示。若后续要放开，需要同时评估它带来的外发
  信道（图片 URL 可以携带数据）。
