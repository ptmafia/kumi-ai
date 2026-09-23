# Artifacts 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agent 产出的 HTML 能在会话里直接渲染，并由用户决定是否留存进资产库、可版本回滚。

**Architecture:** 纯前端识别 assistant 消息里的 ```html 代码块，在对话区上方以覆盖层渲染（`iframe sandbox="allow-scripts"` + 注入 CSP，不给 `allow-same-origin`）。保存走既有的 `POST/PUT /resources`，`kind: "artifact"`。资产库复用已有的「连接与资源」Tabs 外壳，加第五个 tab。

**Tech Stack:** React 19 · TypeScript · Vite · @ptengine/design-components · node:test

**Spec:** `docs/superpowers/specs/2026-09-23-artifacts-design.md`

## Global Constraints

- **只动 `src/**`**。数据层（`shared/types.ts`、`server/api.ts`、`server/store.ts`）已随 `6915339` 落地，本计划不再触碰 `server/`、`tests/`、`docs/` 之外的任何后端文件。
- **提交一律用 `git commit -- <路径>`**。`.git/index` 是仓库级共享的，`git add X && git commit` 会把其他会话正处于暂存态的文件一起带走（本仓库已真实发生两次）。未跟踪的新文件先 `git add`，再 `git commit -- <全部路径>`。
- **禁止硬编码色值**。灰阶一律 `#101C1F` 配透明度，用既有 CSS 变量：`--foreground`(90%) / `--muted-foreground`(70%) / `--subtle-foreground`(40%) / `--border` / `--muted` / `--accent`。
- **字号只能取自字阶**：12/16 · 13/20 · 14/20 · 16/24 · 24/36。正文基准是 14/20。
- **不得给库组件传 margin/padding 类**。库样式表有一条无 layer 的 `[class^="ptx-"]{margin:0;padding:0}`，会静默清零；需要间距就在 `src/style.css` 里用普通规则供给。
- **不得给库组件传观感 className**（字号/颜色/圆角/阴影）。`tests/design-lint.test.ts` 会拦。
- **`iframe` 绝不能同时有 `allow-scripts` 和 `allow-same-origin`**。两者并存时 iframe 内脚本可移除自身 sandbox 属性。
- 文案保持中文。

---

### Task 1：识别 HTML 产出

**Files:**
- Create: `src/lib/artifact.ts`
- Test: `tests/artifact-detect.test.ts`

**Interfaces:**
- Produces:
  - `type DetectedArtifact = { title: string; content: string }`
  - `detectArtifact(markdown: string): DetectedArtifact | null`
  - `withCsp(html: string): string`

- [ ] **Step 1: 写失败的测试**

创建 `tests/artifact-detect.test.ts`：

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { detectArtifact, withCsp } from "../src/lib/artifact";

const fence = (lang: string, body: string) =>
  "```" + lang + "\n" + body + "\n```";

test("完整 HTML 文档被识别", () => {
  const md = "这是结果：\n\n" + fence("html", "<!doctype html><title>报表</title><body>x</body>");
  const got = detectArtifact(md);
  assert.ok(got);
  assert.match(got!.content, /<!doctype html>/);
});

test("含 <html> 或 <body> 的也算", () => {
  assert.ok(detectArtifact(fence("html", "<html><body>x</body></html>")));
  assert.ok(detectArtifact(fence("html", "<body><p>x</p></body>")));
});

test("HTML 片段不被识别——Agent 讲解时贴的代码不该变成 artifact", () => {
  assert.equal(detectArtifact(fence("html", '<div class="card">示例</div>')), null);
  assert.equal(detectArtifact(fence("html", "<p>一段文字</p>")), null);
});

test("非 html 语言标记不被识别", () => {
  assert.equal(detectArtifact(fence("js", "<!doctype html><body>x</body>")), null);
  assert.equal(detectArtifact(fence("", "<!doctype html><body>x</body>")), null);
});

test("一条消息里多个 html 块，只取第一个", () => {
  const md =
    fence("html", "<!doctype html><title>甲</title><body>1</body>") +
    "\n\n" +
    fence("html", "<!doctype html><title>乙</title><body>2</body>");
  assert.match(detectArtifact(md)!.content, /甲/);
});

test("标题取自 <title>，没有则用兜底名", () => {
  assert.equal(
    detectArtifact(fence("html", "<!doctype html><title>周报</title><body>x</body>"))!.title,
    "周报",
  );
  assert.equal(
    detectArtifact(fence("html", "<!doctype html><body>x</body>"))!.title,
    "未命名页面",
  );
});

test("没有代码块时返回 null", () => {
  assert.equal(detectArtifact("就是一段普通回复，没有代码。"), null);
});

test("withCsp 把策略注入到最前面", () => {
  const out = withCsp("<!doctype html><body>x</body>");
  assert.match(out, /Content-Security-Policy/);
  assert.ok(
    out.indexOf("Content-Security-Policy") < out.indexOf("<body>"),
    "CSP 必须在文档内容之前，否则前面的脚本不受约束",
  );
});

test("withCsp 的策略禁止外部脚本与外发连接", () => {
  const out = withCsp("<body>x</body>");
  assert.match(out, /default-src 'none'/);
  assert.match(out, /script-src 'unsafe-inline'/);
  assert.ok(!/script-src[^;]*https?:/.test(out), "不得放行任何外部脚本源");
});

test("artifact 自带 CSP 时仍然注入我们的——多条策略取交集，只会更严", () => {
  const out = withCsp(
    '<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src *"><body>x</body>',
  );
  assert.equal(out.match(/Content-Security-Policy/g)!.length, 2);
  assert.ok(out.indexOf("default-src 'none'") < out.indexOf("script-src *"));
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `node --import tsx --test tests/artifact-detect.test.ts`
Expected: FAIL，`Cannot find module '../src/lib/artifact'`

- [ ] **Step 3: 写实现**

创建 `src/lib/artifact.ts`：

```ts
/** 从 Agent 回复里识别出的可渲染产物 */
export type DetectedArtifact = { title: string; content: string };

/**
 * 门槛：必须是一份完整文档（含 doctype / html / body 之一）才算 artifact。
 * 没有这道门槛，Agent 讲解时贴的 HTML 片段会被误判成可渲染产物。门槛偏严是
 * 有意的——漏判的代价是用户看到一个普通代码块，误判的代价是消息流里冒出一堆
 * 打不开的假卡片。
 */
const LOOKS_LIKE_DOCUMENT = /<!doctype\s+html|<html[\s>]|<body[\s>]/i;

/** 只认显式标了 html 的围栏；语言标记缺失或写成别的，一律不识别 */
const HTML_FENCE = /```html\r?\n([\s\S]*?)```/gi;

export function detectArtifact(markdown: string): DetectedArtifact | null {
  HTML_FENCE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HTML_FENCE.exec(markdown))) {
    const content = m[1].trim();
    if (!LOOKS_LIKE_DOCUMENT.test(content)) continue;
    const title = content.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim();
    return { title: title || "未命名页面", content };
  }
  return null;
}

/**
 * 注入运行策略：允许内联脚本，禁止一切外部加载与外发连接。
 *
 * 配合 `<iframe sandbox="allow-scripts">`（**不给 allow-same-origin**，两者并存
 * 时 iframe 内脚本可以移除自身的 sandbox 属性，隔离就形同虚设）。
 *
 * 注入到最前面有两个原因：一是它之前的脚本不受约束，二是多条 CSP 取交集——
 * artifact 自带一条更宽松的策略也绕不过去，合并结果只会更严。
 */
const POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; " +
  "style-src 'unsafe-inline'; img-src data:;";

export function withCsp(html: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${POLICY}">\n${html}`;
}
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `node --import tsx --test tests/artifact-detect.test.ts`
Expected: 10 pass / 0 fail

- [ ] **Step 5: 全量回归**

Run: `npm run check && npm test`
Expected: tsc 无输出；测试全绿（基线 254 + 新增 10）

- [ ] **Step 6: 提交**

```bash
git add src/lib/artifact.ts tests/artifact-detect.test.ts
git commit -m "feat(artifact): 识别 Agent 回复里的完整 HTML 产出

门槛设为必须含 doctype/html/body 之一：没有它，Agent 讲解时贴的 HTML 片段会被
误判成可渲染产物。门槛偏严是有意的——漏判只是看到普通代码块，误判会让消息流里
冒出一堆打不开的假卡片。

withCsp 注入到文档最前面：它之前的脚本不受约束，且多条 CSP 取交集，artifact
自带更宽松的策略也绕不过去。" -- src/lib/artifact.ts tests/artifact-detect.test.ts
```

---

### Task 2：沙箱渲染组件

**Files:**
- Create: `src/components/ArtifactPanel.tsx`
- Modify: `src/style.css`（追加 `.artifact-*` 规则）
- Test: `tests/artifact-sandbox.test.ts`

**Interfaces:**
- Consumes: `withCsp` from `src/lib/artifact`
- Produces: `<ArtifactPanel title content onClose onSave />`，props 类型
  `{ title: string; content: string; onClose: () => void; onSave?: () => void }`

- [ ] **Step 1: 写失败的测试**

这条测的是安全边界，用真实浏览器跑。创建 `tests/artifact-sandbox.test.ts`：

```ts
/**
 * 安全边界测试：artifact 的 HTML 在 iframe 里运行时，内联脚本要能跑，外部脚本
 * 必须被挡住，且不能碰到宿主页面。这是用户明确要求的边界（"都运行，但不运行
 * 外部脚本"），必须有测试守。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { withCsp } from "../src/lib/artifact";

const CHROME =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

async function runInSandbox(artifactHtml: string) {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    timeout: 120000,
    args: ["--no-first-run", "--disable-gpu"],
  });
  try {
    const page = await browser.newPage();
    await page.setContent(
      `<!doctype html><body><div id="host">HOST-SECRET</div><iframe id="f"></iframe></body>`,
    );
    await page.evaluate((html) => {
      const f = document.getElementById("f") as HTMLIFrameElement;
      f.setAttribute("sandbox", "allow-scripts");
      f.srcdoc = html;
    }, withCsp(artifactHtml));
    await page.waitForTimeout(2500);
    const frame = page.frames().find((f) => f !== page.mainFrame());
    const selfReport = frame ? await frame.textContent("#out") : null;
    const hostReadable = await page.evaluate(() => {
      const f = document.getElementById("f") as HTMLIFrameElement;
      try {
        return !!f.contentDocument;
      } catch {
        return false;
      }
    });
    return { selfReport, hostReadable };
  } finally {
    await browser.close();
  }
}

const PROBE = `<!doctype html><body><div id="out">init</div>
<script src="https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/dist/confetti.browser.js"></script>
<script>
  const log = [];
  log.push("inline:" + "ran");
  log.push("external:" + (typeof confetti !== "undefined"));
  try { log.push("parent:" + (parent.document ? "OPEN" : "no")); }
  catch (e) { log.push("parent:BLOCKED"); }
  document.getElementById("out").textContent = log.join("|");
</script></body>`;

test("内联脚本运行，外部脚本被阻止，宿主不可达", async () => {
  const { selfReport, hostReadable } = await runInSandbox(PROBE);
  assert.ok(selfReport, "iframe 内脚本应该执行并写出结果");
  assert.match(selfReport!, /inline:ran/, "内联脚本必须能运行");
  assert.match(selfReport!, /external:false/, "外部脚本必须被 CSP 阻止");
  assert.match(selfReport!, /parent:BLOCKED/, "不得访问宿主页面 DOM");
  assert.equal(hostReadable, false, "宿主不应能读取 iframe 文档（不透明源）");
});

test("artifact 自带宽松 CSP 也绕不过去", async () => {
  const evil =
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src * 'unsafe-inline'">` +
    PROBE.replace("<!doctype html>", "");
  const { selfReport } = await runInSandbox(evil);
  assert.match(selfReport!, /external:false/, "多条 CSP 取交集，仍须挡住外部脚本");
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `node --import tsx --test tests/artifact-sandbox.test.ts`
Expected: FAIL，`Cannot find package 'playwright-core'`

- [ ] **Step 3: 装测试依赖**

`playwright-core` 不下载浏览器，用系统已装的 Chrome。版本需满足 `pnpm-workspace.yaml` 的 `minimumReleaseAge: 10080`（7 天）。

```bash
npx --yes pnpm@11.25.0 add -D playwright-core@1.56.0
```

- [ ] **Step 4: 再次运行测试，确认失败在正确的地方**

Run: `node --import tsx --test tests/artifact-sandbox.test.ts`
Expected: FAIL，`Cannot find module '../src/lib/artifact'` 已解决，此时应因组件未建而失败或直接通过（本测试只依赖 `withCsp`，Task 1 已实现 → 应当 PASS）
若 PASS，说明安全边界已成立，继续下一步建组件。

- [ ] **Step 5: 写组件**

创建 `src/components/ArtifactPanel.tsx`：

```tsx
import { useState } from "react";
import { X, Download, Save, Code, Eye } from "lucide-react";
import { Button } from "./common";
import { withCsp } from "@/lib/artifact";

/**
 * artifact 的查看面板：盖在对话区上方，不新增第四栏——实测 1440 宽下对话区只剩
 * 924px，再切一刀会挤到不可用，覆盖层在窄屏上也成立。
 */
export default function ArtifactPanel({
  title,
  content,
  onClose,
  onSave,
}: {
  title: string;
  content: string;
  onClose: () => void;
  onSave?: () => void;
}) {
  const [showSource, setShowSource] = useState(false);
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([content], { type: "text/html;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = title.replace(/[^\w一-龥-]+/g, "_") + ".html";
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="artifact-panel">
      <header className="artifact-panel-head">
        <strong>{title}</strong>
        <span className="artifact-panel-kind">HTML</span>
        <div className="artifact-panel-actions">
          <Button
            variant="ghost"
            size="icon"
            aria-label={showSource ? "看预览" : "看源码"}
            onClick={() => setShowSource((v) => !v)}
          >
            {showSource ? <Eye size={16} /> : <Code size={16} />}
          </Button>
          <Button variant="ghost" size="icon" aria-label="下载" onClick={download}>
            <Download size={16} />
          </Button>
          {onSave && (
            <Button variant="secondary" onClick={onSave}>
              <Save size={15} />
              保存到资产库
            </Button>
          )}
          <Button variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X size={16} />
          </Button>
        </div>
      </header>
      {showSource ? (
        <pre className="artifact-source">{content}</pre>
      ) : (
        // sandbox 只给 allow-scripts：绝不能同时给 allow-same-origin，否则
        // iframe 内的脚本可以移除自己的 sandbox 属性，隔离形同虚设。
        <iframe
          className="artifact-frame"
          sandbox="allow-scripts"
          srcDoc={withCsp(content)}
          title={title}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 6: 加样式**

追加到 `src/style.css` 末尾：

```css
/* artifact 覆盖层：盖住对话区，不新增第四栏 */
.artifact-panel {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  background: var(--background);
}
.artifact-panel-head {
  flex: none;
  height: 52px;
  padding: 0 16px;
  display: flex;
  align-items: center;
  gap: 10px;
  border-bottom: 1px solid var(--border);
  font-size: 14px;
  line-height: 20px;
}
.artifact-panel-kind {
  height: 20px;
  padding: 0 6px;
  display: inline-flex;
  align-items: center;
  border-radius: 6px;
  background: var(--accent);
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  color: var(--muted-foreground);
}
.artifact-panel-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
}
.artifact-frame {
  flex: 1;
  min-height: 0;
  width: 100%;
  border: none;
  background: #fff;
}
.artifact-source {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 16px;
  overflow: auto;
  background: var(--muted);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 18px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
/* 覆盖层用 absolute 定位，宿主需要成为包含块 */
.chat-main {
  position: relative;
}
```

- [ ] **Step 7: 全量回归**

Run: `npm run check && npm test`
Expected: tsc 无输出；全绿

- [ ] **Step 8: 提交**

```bash
git add src/components/ArtifactPanel.tsx tests/artifact-sandbox.test.ts
git commit -m "feat(artifact): 沙箱渲染面板

iframe 只给 allow-scripts，绝不给 allow-same-origin——两者并存时 iframe 内脚本
可以移除自身 sandbox 属性，隔离就形同虚设。配合注入的 CSP，实测：内联脚本运行、
外部脚本被阻止、parent.document 不可达、宿主读不到 iframe 文档。

覆盖层而非第四栏：实测 1440 宽下对话区只剩 924px，再切一刀不可用。" -- src/components/ArtifactPanel.tsx src/style.css tests/artifact-sandbox.test.ts package.json pnpm-lock.yaml
```

---

### Task 3：会话里的卡片与打开

**Files:**
- Modify: `src/components/Conversations.tsx`（消息渲染处，见 `:748` 的 `<div className="markdown">`）
- Modify: `src/style.css`

**Interfaces:**
- Consumes: `detectArtifact` from `src/lib/artifact`；`ArtifactPanel` from `./ArtifactPanel`
- Produces: 会话内的 artifact 卡片与面板开关状态

- [ ] **Step 1: 引入依赖与状态**

在 `src/components/Conversations.tsx` 顶部 import 区加：

```tsx
import { FileCode } from "lucide-react";
import { detectArtifact } from "@/lib/artifact";
import ArtifactPanel from "./ArtifactPanel";
```

在组件的 `useState` 声明区（`[notes, setNotes]` 之后）加：

```tsx
    [openArtifact, setOpenArtifact] = useState<{
      title: string;
      content: string;
    } | null>(null),
```

- [ ] **Step 2: 消息里渲染卡片**

把 `:748` 那段 assistant 分支改成：

```tsx
                            ) : (
                              <>
                                <div className="markdown">
                                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                    {m.content}
                                  </ReactMarkdown>
                                </div>
                                {(() => {
                                  // 只在消息落库后识别。流式过程中半截 HTML 会
                                  // 反复触发渲染，等完整内容到位再判定。
                                  const art = detectArtifact(m.content);
                                  if (!art) return null;
                                  return (
                                    <button
                                      type="button"
                                      className="artifact-card"
                                      onClick={() => setOpenArtifact(art)}
                                    >
                                      <FileCode size={16} />
                                      <span className="artifact-card-title">
                                        {art.title}
                                      </span>
                                      <span className="artifact-card-meta">
                                        HTML · {Math.ceil(art.content.length / 1024)} KB
                                      </span>
                                      <span className="artifact-card-open">打开</span>
                                    </button>
                                  );
                                })()}
                              </>
                            )}
```

- [ ] **Step 3: 挂载面板**

在 `<section className="chat-main">` 内部、`</section>` 之前加：

```tsx
          {openArtifact && (
            <ArtifactPanel
              title={openArtifact.title}
              content={openArtifact.content}
              onClose={() => setOpenArtifact(null)}
            />
          )}
```

- [ ] **Step 4: 卡片样式**

追加到 `src/style.css`：

```css
/* 消息流里的 artifact 卡片：一行，点开才看内容 */
.artifact-card {
  margin-top: 10px;
  width: 100%;
  height: 44px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--card);
  text-align: left;
  font-size: 13px;
  line-height: 20px;
  transition:
    border-color 0.12s,
    background 0.12s;
}
.artifact-card:hover {
  border-color: rgb(16 28 31 / 0.2);
  background: rgb(16 28 31 / 0.02);
}
.artifact-card-title {
  font-weight: 500;
  color: var(--foreground);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.artifact-card-meta {
  font-size: 12px;
  line-height: 16px;
  color: var(--subtle-foreground);
}
.artifact-card-open {
  margin-left: auto;
  font-size: 12px;
  line-height: 16px;
  color: var(--muted-foreground);
}
```

- [ ] **Step 5: 全量回归**

Run: `npm run check && npm test`
Expected: tsc 无输出；全绿（design-lint 四条必须仍过）

- [ ] **Step 6: 实拍验证**

起服务后用浏览器打开一个含 HTML 产出的会话，确认：卡片出现、点开覆盖层、内联脚本生效、关闭回到会话。

- [ ] **Step 7: 提交**

```bash
git commit -m "feat(artifact): 会话里显示产出卡片，点开覆盖层查看

只在消息落库后识别：流式过程中半截 HTML 会反复触发渲染。" -- src/components/Conversations.tsx src/style.css
```

---

### Task 4：保存到资产库（新建 / 更新）

**Files:**
- Modify: `src/components/Conversations.tsx`
- Modify: `src/components/ArtifactPanel.tsx`（无改动则跳过；`onSave` 已在 Task 2 预留）

**Interfaces:**
- Consumes: `post` / `put` from `@/api`；`Modal` `Field` `Pick` `Submit` from `./common`
- Produces: 保存弹窗，调用 `POST /resources` 或 `PUT /resources/:id`，`kind: "artifact"`

- [ ] **Step 1: 加保存状态**

在 `Conversations` 的 `useState` 区加：

```tsx
    [saving, setSaving] = useState(false),
    [saveName, setSaveName] = useState(""),
    [saveDesc, setSaveDesc] = useState(""),
    [saveTarget, setSaveTarget] = useState("new"),
    [savingBusy, setSavingBusy] = useState(false),
```

- [ ] **Step 2: 写保存逻辑**

在 `chooseSession` 之后加：

```tsx
  // 同一会话里已经保存过的资产。版本归属由用户选择而不是自动判断：前端识别方案
  // 下，前端无从知道第二次产出是"上一个的新版本"还是"一个全新的页面"。按会话
  // 自动归并会在一次会话做两个页面时出错；按标题匹配依赖 Agent 随口起的标题。
  const sessionArtifacts = data.resources.filter(
    (r) => r.kind === "artifact" && r.data.sessionId === sessionId,
  );
  const saveArtifact = async () => {
    if (!openArtifact) return;
    if (!saveName.trim()) {
      toast.error("请输入资产名称");
      return;
    }
    setSavingBusy(true);
    try {
      const body = {
        kind: "artifact",
        name: saveName.trim(),
        data: {
          format: "html",
          content: openArtifact.content,
          description: saveDesc.trim(),
          agentId: session?.agentId || "",
          sessionId: sessionId || "",
        },
      };
      if (saveTarget === "new") await post("/resources", body);
      else await put("/resources/" + saveTarget, body);
      await refresh();
      toast.success(saveTarget === "new" ? "已保存到资产库" : "已保存为新版本");
      setSaving(false);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSavingBusy(false);
    }
  };
```

确认顶部 import 里有 `put`：

```tsx
import { api, post, put, patch, del, download, workspaceId } from "@/api";
```

- [ ] **Step 3: 面板接上保存**

把 Task 3 的 `<ArtifactPanel ... />` 改成：

```tsx
            <ArtifactPanel
              title={openArtifact.title}
              content={openArtifact.content}
              onClose={() => setOpenArtifact(null)}
              onSave={
                canEdit
                  ? () => {
                      setSaveName(openArtifact.title);
                      setSaveDesc("");
                      setSaveTarget("new");
                      setSaving(true);
                    }
                  : undefined
              }
            />
```

- [ ] **Step 4: 保存弹窗**

在 `Conversations` 的 return 里，与其它 `<Modal>` 并列处加：

```tsx
      <Modal
        open={saving}
        onClose={() => setSaving(false)}
        title="保存到资产库"
        footer={
          <Submit busy={savingBusy} onClick={saveArtifact} label="保存" />
        }
      >
        {sessionArtifacts.length > 0 && (
          <Pick
            label="保存方式"
            value={saveTarget}
            onChange={setSaveTarget}
            options={[
              { value: "new", label: "新建资产" },
              ...sessionArtifacts.map((r) => ({
                value: r.id,
                label: "更新到「" + r.name + "」",
              })),
            ]}
          />
        )}
        <Field label="名称">
          <Input
            value={saveName}
            onChange={(e) => setSaveName(e.target.value)}
            placeholder="给这份资产起个名字"
          />
        </Field>
        <Field label="描述" help="一句话说明它是什么，方便以后找到它。">
          <Input
            value={saveDesc}
            onChange={(e) => setSaveDesc(e.target.value)}
            placeholder="可留空"
          />
        </Field>
      </Modal>
```

- [ ] **Step 5: 全量回归**

Run: `npm run check && npm test`
Expected: tsc 无输出；全绿

- [ ] **Step 6: 实拍验证两条路径**

保存一次 → 资产库出现一条；同一会话再保存、选「更新到…」→ 仍是一条，版本数 +1。

- [ ] **Step 7: 提交**

```bash
git commit -m "feat(artifact): 手动保存到资产库，支持新建与更新为新版本

版本归属交给用户选择：前端识别方案下，前端无从判断第二次产出是新版本还是新
页面。按会话自动归并会在一次会话做两个页面时出错，按标题匹配依赖 Agent 随口
起的标题。既然存不存已由用户决定，存到哪也由用户决定。

更新走既有的 updateResource，自动写入 resource_versions，复用现成的回滚。" -- src/components/Conversations.tsx
```

---

### Task 5：资产库 tab

**Files:**
- Modify: `src/components/Resources.tsx`（`ResourcesShell` 的 `tabs` 数组，见 `:150`；新增 `Artifacts` 组件）
- Modify: `src/App.tsx`（路由分派与 `resourceViews`）

**Interfaces:**
- Consumes: `ResourcesShell`（同文件内）、`ArtifactPanel` from `./ArtifactPanel`
- Produces: `export function Artifacts({ data, refresh, navigate })`

- [ ] **Step 1: tabs 加一项**

`src/components/Resources.tsx` 的 `tabs` 数组末尾加：

```tsx
    { key: "artifacts", label: "资产", n: count("artifact") },
```

- [ ] **Step 2: 写 Artifacts 组件**

在 `Memories` 之后追加：

```tsx
export function Artifacts({
  data,
  refresh,
  navigate,
}: {
  data: Bootstrap;
  refresh: () => Promise<void>;
  navigate: (v: string, id?: string) => void;
}) {
  const [preview, setPreview] = useState<Resource | null>(null);
  const [remove, setRemove] = useState<Resource | null>(null);
  const [q, setQ] = useState("");
  const canEdit = data.workspace.role !== "viewer";
  const items = data.resources.filter(
    (r) =>
      r.kind === "artifact" &&
      (r.name + r.data.description).toLowerCase().includes(q.toLowerCase()),
  );
  const agentName = (id: string) =>
    data.resources.find((a) => a.id === id)?.name || "";
  return (
    <ResourcesShell view="artifacts" navigate={navigate} data={data}>
      <Notice>
        Agent 在会话里产出的 HTML 页面。保存后可以反复查看、下载，更新会保留历史
        版本。
      </Notice>
      <div className="section-bar">
        <h2>
          资产 <span className="muted small">{items.length}</span>
        </h2>
        <div className="search">
          <Search />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索资产…"
            aria-label="搜索资产"
          />
        </div>
      </div>
      <div className="resource-list">
        {items.map((r) => (
          <div className="resource-row" key={r.id}>
            <div className="resource-mark">
              <FileCode size={18} />
            </div>
            <div className="resource-info">
              <h3>{r.name}</h3>
              <p>{r.data.description || "没有描述"}</p>
              <div className="tags">
                <Badge variant="secondary">HTML</Badge>
                <Badge variant="secondary">
                  {Math.ceil((r.data.content || "").length / 1024)} KB
                </Badge>
                {agentName(r.data.agentId) && (
                  <Badge variant="secondary">
                    来自 {agentName(r.data.agentId)}
                  </Badge>
                )}
              </div>
            </div>
            <div className="actions">
              <Button variant="secondary" onClick={() => setPreview(r)}>
                <Eye size={14} />
                查看
              </Button>
              {canEdit && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={"删除 " + r.name}
                  onClick={() => setRemove(r)}
                >
                  <Trash2 size={16} />
                </Button>
              )}
            </div>
          </div>
        ))}
        {!items.length && (
          <Empty
            title={q ? "没有匹配的资产" : "还没有资产"}
            description={
              q
                ? "换个关键词试试。"
                : "在会话里让 Agent 产出 HTML，打开后点「保存到资产库」。"
            }
          />
        )}
      </div>
      {preview && (
        <ArtifactPanel
          title={preview.name}
          content={preview.data.content}
          onClose={() => setPreview(null)}
        />
      )}
      <Confirm
        open={!!remove}
        onClose={() => setRemove(null)}
        title={"删除资产「" + (remove?.name || "") + "」？"}
        description="删除后无法恢复，历史版本一并移除。"
        onConfirm={async () => {
          if (!remove) return;
          await del("/resources/" + remove.id);
          setRemove(null);
          await refresh();
        }}
      />
    </ResourcesShell>
  );
}
```

顶部 import 补 `FileCode`：

```tsx
import { FileCode } from "lucide-react";
```

并 import 面板：

```tsx
import ArtifactPanel from "./ArtifactPanel";
```

- [ ] **Step 3: 面板在资产页也要能盖住**

追加到 `src/style.css`：

```css
/* 资产库里的预览同样用覆盖层，宿主是页面本身 */
.page {
  position: relative;
}
```

- [ ] **Step 4: 接路由**

`src/App.tsx`：

```tsx
const resourceViews = ["tools", "mcp", "skills", "memory", "artifacts"];
```

import 加 `Artifacts`：

```tsx
import { Skills, Connections, Memories, Artifacts } from "@/components/Resources";
```

分派处（`view === "memory"` 那行之后）加：

```tsx
        ) : view === "artifacts" ? (
          <Artifacts data={data} refresh={refresh} navigate={navigate} />
```

- [ ] **Step 5: 全量回归**

Run: `npm run check && npm test`
Expected: tsc 无输出；全绿

- [ ] **Step 6: 实拍验证**

访问 `#artifacts`：tab 高亮、面包屑显示「连接与资源」、列表与空态正常、查看能打开面板、删除确认带资产名。

- [ ] **Step 7: 提交**

```bash
git commit -m "feat(artifact): 连接与资源加「资产」tab

复用既有的 ResourcesShell 外壳与 resource-row 样式，预览复用 ArtifactPanel。" -- src/components/Resources.tsx src/App.tsx src/style.css
```

---

## 自查记录

**Spec 覆盖**：§4 识别 → Task 1；§5 呈现 → Task 2+3；§6 运行边界 → Task 1（`withCsp`）+ Task 2（sandbox 属性与测试）；§7 保存与版本 → Task 4；§8 资产库 → Task 5；§9 测试策略 → Task 1 的 10 条 + Task 2 的 2 条 + Task 3/4/5 的实拍验证。§3 数据模型已随 `6915339` 落地，无对应任务。

**类型一致性**：`DetectedArtifact { title, content }` 在 Task 1 定义，Task 3 的 `openArtifact` 状态与 Task 2 的 `ArtifactPanel` props 同形；`withCsp(html: string): string` 在 Task 1 定义，Task 2 的组件与测试都按此签名调用。

**已知取舍**：Task 2 Step 4 存在"测试可能直接 PASS"的情况——该测试只依赖 Task 1 的 `withCsp`，不依赖组件。这是有意的：安全边界应当独立于 UI 成立，先让它在组件存在前就绿，反而证明了边界由 `withCsp` + sandbox 属性共同保证，而不是被组件实现细节兜住。
