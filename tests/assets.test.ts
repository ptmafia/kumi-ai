import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  UPDATE_BODY_LIMIT,
  assetAgentName,
  assetSourceLabel,
  assetUpdateBaseBytes,
  assetCardMeta,
  assetDescriptionUpdate,
  assetSourceOptions,
  assetSourceOptionsKey,
  assetUpdateBlocked,
  assetUpdateBody,
  currentVersion,
  filterAssets,
  sourceSessionState,
  sourceSessionPath,
  thumbScale,
  updateBytesWith,
} from "../src/features/assets/model.ts";
import { AssetHeader } from "../src/features/assets/AssetHeader.tsx";
import { formatDay } from "../src/lib/format.ts";

const agent = (id: string, name: string) => ({ id, kind: "agent", name, data: {}, workspaceId: "w", hasSecret: false, createdAt: 1, updatedAt: 1 }) as any;
const asset = (id: string, data: any = {}, extra: any = {}) =>
  ({
    id,
    kind: "artifact",
    name: "落地页诊断报告",
    workspaceId: "w",
    hasSecret: false,
    createdAt: 1,
    updatedAt: new Date(2026, 8, 28, 19, 26).getTime(),
    data: { format: "html", content: "<!doctype html><html><body>hi</body></html>", description: "", agentId: "a1", sessionId: "s1", ...data },
    ...extra,
  }) as any;
const resources = [agent("a1", "落地页诊断助手"), agent("a2", "周报生成器")];

test("formatDay：只到日期", () => {
  assert.equal(formatDay(new Date(2026, 8, 28, 19, 26).getTime()), "9/28");
});

test("assetAgentName / assetCardMeta：来源 Agent 与日期；来源没有或已删除时写明（裁定 M3-8：列表不显示版本号）", () => {
  assert.equal(assetCardMeta(asset("x"), resources), "落地页诊断助手 · 9/28");
  assert.equal(assetAgentName(asset("x", { agentId: "gone" }), resources), "来源 Agent 已删除");
  assert.equal(assetAgentName(asset("x", { agentId: "" }), resources), "没有来源 Agent");
});

test("assetSourceLabel：资产页头的来源段——没有来源不显示（null），Kumi 写「Kumi」，Agent 写名字，已删除写明（UX 审查 #3）", () => {
  assert.equal(assetSourceLabel(asset("x", { agentId: "" }), resources), null);
  assert.equal(assetSourceLabel(asset("x"), resources), "落地页诊断助手");
  assert.equal(assetSourceLabel(asset("x", { agentId: "gone" }), resources), "来源已删除");
  assert.equal(assetSourceLabel(asset("x", { agentId: "k" }), [...resources, { ...agent("k", "Kumi 内部名"), data: { system: "kumi" } }]), "Kumi");
  assert.equal(assetSourceLabel(asset("x", { agentId: "k2" }), resources, "k2"), "Kumi", "Kumi 不在资源里时按工作空间的 Kumi id 认");
  assert.equal(assetCardMeta(asset("x", { agentId: "" }), resources), formatDay(asset("x").updatedAt), "卡片没有来源时只写日期");
});

test("assetSourceOptions / filterAssets：全部、按来源 Agent、没有来源的归一组（spec §11.1）", () => {
  const list = [asset("x1"), asset("x2", { agentId: "a1" }), asset("x3", { agentId: "gone" }, { name: "孤儿" })];
  assert.deepEqual(assetSourceOptions(list, resources), [
    { value: "all", label: "全部", count: 3 },
    { value: "agent:a1", label: "落地页诊断助手", count: 2 },
    { value: "none", label: "没有来源 Agent", count: 1 },
  ]);
  assert.deepEqual(filterAssets(list, "none", "", resources).map((a) => a.id), ["x3"]);
  assert.deepEqual(filterAssets(list, "agent:a1", "", resources).map((a) => a.id), ["x1", "x2"]);
  assert.deepEqual(filterAssets(list, "all", "孤儿", resources).map((a) => a.id), ["x3"]);
});

test("assetSourceOptionsKey：内容一样时 key 相等，来源真的变了才变（终审 M6，写法照 memoryScopeOptionsKey）", () => {
  const list = [asset("x1"), asset("x3", { agentId: "gone" })];
  const a = assetSourceOptions(list, resources);
  const b = assetSourceOptions(list, resources);
  assert.notEqual(a, b, "每次渲染都是新数组");
  assert.equal(assetSourceOptionsKey(a), assetSourceOptionsKey(b));
  assert.notEqual(assetSourceOptionsKey(a), assetSourceOptionsKey(assetSourceOptions(list.slice(0, 1), resources)), "少了「没有来源 Agent」一组，key 跟着变");
});

test("sourceSessionState：按 id 查到 → 可打开；查过但没有 → 已删除；还没查到（加载中、出错）→ 不确定，按可打开处理", () => {
  assert.equal(sourceSessionState("", null), "none");
  assert.equal(sourceSessionState("s1", [{ id: "s1" }]), "ok");
  assert.equal(sourceSessionState("s9", []), "deleted");
  assert.equal(sourceSessionState("s9", null), "unknown");
  assert.equal(sourceSessionPath("s 1"), "/sessions?kind=all&archived=all&ids=s%201");
});

test("assetUpdateBody：来源 Agent 已删除时 agentId 置空，否则服务端必然 404（裁定 M3-6）", () => {
  assert.equal(assetUpdateBody(asset("x"), " 新描述 ", resources).data.agentId, "a1");
  assert.equal(assetUpdateBody(asset("x"), " 新描述 ", resources).data.description, "新描述");
  assert.equal(assetUpdateBody(asset("x", { agentId: "gone" }), "d", resources).data.agentId, "");
  assert.equal(assetUpdateBody(asset("x"), "d", resources).name, "落地页诊断报告");
});

test("assetUpdateBlocked：请求体按 UTF-8 字节算，恰好 150000 可以改，多 1 字节就给出可见的原因（裁定 M3-5）", () => {
  const base = asset("x", { content: "" });
  const overhead = new TextEncoder().encode(JSON.stringify(assetUpdateBody(base, "", resources))).length;
  const exact = asset("x", { content: "a".repeat(UPDATE_BODY_LIMIT - overhead) });
  assert.equal(assetUpdateBlocked(exact, "", resources), null);
  const over = asset("x", { content: "a".repeat(UPDATE_BODY_LIMIT - overhead + 1) });
  assert.match(assetUpdateBlocked(over, "", resources)!, /^这份资产太大，描述暂时不能在这里修改。$/);
  // 中文一个字 3 字节：5 万字的正文就超了
  assert.notEqual(assetUpdateBlocked(asset("x", { content: "中".repeat(50000) }), "", resources), null);
});

test("assetDescriptionUpdate：改描述只换 description，正文取最新 GET 到的那一份；150KB 上限按最新正文重算（终审 M1）", () => {
  // 页面上的快照还是旧正文；Agent 在这期间写入了新版本
  const latest = asset("x", { content: "<p>Agent 刚写入的新版本</p>", description: "旧描述" });
  const r = assetDescriptionUpdate(latest, " 新描述 ", resources);
  assert.ok("body" in r);
  assert.equal(r.body.data.content, "<p>Agent 刚写入的新版本</p>", "正文是最新的，不是快照里的旧正文");
  assert.equal(r.body.data.description, "新描述");
  // 快照时还能改，最新的正文已经超过上限：不发请求，给出原因
  const grown = asset("x", { content: "a".repeat(UPDATE_BODY_LIMIT) });
  const blocked = assetDescriptionUpdate(grown, "新描述", resources);
  assert.ok("blocked" in blocked);
  assert.match(blocked.blocked, /这份资产太大/);
});

test("updateBytesWith：基准字节数加上描述的转义字节数，与整份序列化的结果一致（含引号、反斜杠、换行、中文）", () => {
  const a = asset("x", { content: "<p>正文</p>", description: "旧的" });
  const base = assetUpdateBaseBytes(a, resources);
  for (const d of ["", "新描述", ' 带"引号"与\\反斜杠\n换行 ', "emoji 🙂"]) {
    const full = new TextEncoder().encode(JSON.stringify(assetUpdateBody(a, d, resources))).length;
    assert.equal(updateBytesWith(base, d), full, JSON.stringify(d));
  }
});

test("currentVersion：没有旧版本是 v1；否则是最大版本号 + 1", () => {
  assert.equal(currentVersion([]), 1);
  assert.equal(currentVersion([{ version: 3 }, { version: 2 }]), 4);
});

test("thumbScale：按 1280 宽等比缩小", () => {
  assert.equal(thumbScale(320), 0.25);
  assert.equal(thumbScale(0), 0);
});

const header = (over: any = {}) =>
  renderToStaticMarkup(
    h(AssetHeader, {
      name: "落地页诊断报告",
      source: "Kumi",
      meta: "v2 · 更新于 9/28 19:26",
      description: "",
      canEdit: true,
      blockedFor: () => null,
      editing: null,
      onEdit() {},
      onCancelEdit() {},
      savingDescription: false,
      onSaveDescription: async () => true,
      session: "ok",
      onOpenSession() {},
      versionValue: "current",
      versionOptions: [{ value: "current", label: "当前 · v2", short: "v2", hint: "当前" }],
      versionsLoading: false,
      onVersion() {},
      onBack() {},
      onDownload() {},
      onOpenWindow() {},
      onDelete() {},
      ...over,
    }),
  );

test("AssetHeader（可编辑）：衬线名称、来自会话、版本选择、下载、新窗口、⋯；描述可以编辑", () => {
  const html = header();
  // 名称截断时悬停看全文（门槛 M03）：h1 带 title
  assert.match(html, /<h1 class="[^"]*font-serif[^"]*"[^>]*title="落地页诊断报告"[^>]*>落地页诊断报告<\/h1>/);
  assert.match(html, />来自会话 ↗<\/button>/);
  assert.match(html, /aria-label="查看版本"/);
  assert.match(html, /<button[^>]*aria-label="下载"/); // 只放图标，无障碍名称不变
  assert.match(html, /<button[^>]*aria-label="新窗口"/); // 只放图标，无障碍名称不变
  assert.match(html, /aria-label="资产操作"/);
  assert.match(html, />编辑描述<\/button>/);
  assert.match(html, /没有描述/);
});

test("AssetHeader：来源段「Kumi · 来自会话 ↗」挨着写；没有来源时不显示来源段（UX 审查 #3）", () => {
  assert.match(header(), />Kumi<\/span><span[^>]*>·<\/span><button[^>]*>来自会话 ↗<\/button>/);
  const none = header({ source: null, session: "none" });
  assert.doesNotMatch(none, /来源|Kumi/);
  assert.match(none, /v2 · 更新于 9\/28 19:26/);
});

test("AssetHeader：页头到 lg 才横排、名称有最小宽度；版本选择窄处只显示「v2」，完整标签放 title（UX 审查 #1、#2）", () => {
  const html = header();
  assert.match(html, /lg:flex-row/);
  assert.doesNotMatch(html, /sm:flex-row/, "640 宽不再横排把名称挤成一个字");
  assert.match(html, /<h1 class="[^"]*min-w-\[/);
  assert.match(html, /<button[^>]*aria-label="查看版本"[^>]*title="当前 · v2"|<button[^>]*title="当前 · v2"[^>]*aria-label="查看版本"/);
  assert.match(html, /<span class="lg:hidden">v2<\/span><span class="hidden lg:inline">当前 · v2<\/span>/);
});

test("AssetHeader：资产太大时「编辑描述」禁用，原因用可见文字写出来；来源会话已删除时按钮禁用并写明", () => {
  const big = header({ blockedFor: () => "这份资产约 300 KB，超过服务端单次更新的上限（约 146 KB），描述暂时不能在这里修改。", session: "ok" });
  // 不跨按钮匹配：只认包着"编辑描述"的那一个 <button>
  assert.match(big, /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*编辑描述<\/button><span[^>]*>这份资产约 300 KB/);
  assert.doesNotMatch(header(), /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*编辑描述<\/button>/, "能改时不禁用");
  const gone = header({ session: "deleted" });
  assert.match(gone, /<button[^>]*disabled=""[^>]*>来自会话 ↗<\/button><span[^>]*>会话已删除<\/span>/);
});

test("AssetHeader：编辑描述时没有改动，「保存」禁用，原因用可见文字写出来（终审 M3，与各抽屉的底栏一致）", () => {
  const submit = (html: string) => /<button[^>]*type="submit"[^>]*>/.exec(html)?.[0] ?? "";
  const same = header({ description: "旧描述", editing: "旧描述" });
  assert.match(submit(same), /disabled=""/);
  assert.match(same, /<span[^>]*>没有需要保存的更改<\/span>/);
  const changed = header({ description: "旧描述", editing: "新描述" });
  assert.doesNotMatch(changed, /没有需要保存的更改/);
  assert.ok(submit(changed) && !/disabled=""/.test(submit(changed)), "有改动时「保存」可以点");
});

test("AssetHeader（查看者）：没有编辑描述；⋯ 只在窄屏出现（装下载、新窗口）；没有来源会话时不显示「来自会话」", () => {
  const html = header({ canEdit: false, session: "none", description: "演示用" });
  assert.doesNotMatch(html, /编辑描述/);
  assert.match(html, /<button[^>]*class="[^"]*sm:hidden[^"]*"[^>]*aria-label="资产操作"/);
  assert.doesNotMatch(html, /来自会话/);
  assert.match(html, />演示用</);
});

// ---- 文件资产（沙箱产出：pdf / 图片 / 代码 / 项目 zip）----
const fileAsset = (data: any) => ({ id: "artifact_f", kind: "artifact", name: data.fileName ?? "x", workspaceId: "w", createdAt: 1, updatedAt: 1, data: { format: "file", content: "", description: "", agentId: "", sessionId: "", size: 2048, sha: "a".repeat(64), ...data } }) as any;

test("assetKind：按格式与 MIME 归类成 html / pdf / image / text / zip / other", async () => {
  const { assetKind } = await import("../src/features/assets/model.ts");
  assert.equal(assetKind({ data: { format: "html", content: "<p>" } } as any), "html");
  assert.equal(assetKind(fileAsset({ fileName: "r.pdf", mimeType: "application/pdf" })), "pdf");
  assert.equal(assetKind(fileAsset({ fileName: "a.png", mimeType: "image/png" })), "image");
  assert.equal(assetKind(fileAsset({ fileName: "a.svg", mimeType: "image/svg+xml" })), "image");
  assert.equal(assetKind(fileAsset({ fileName: "main.py", mimeType: "text/x-python" })), "text");
  assert.equal(assetKind(fileAsset({ fileName: "d.json", mimeType: "application/json" })), "text");
  assert.equal(assetKind(fileAsset({ fileName: "app.zip", mimeType: "application/zip" })), "zip");
  assert.equal(assetKind(fileAsset({ fileName: "x.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })), "other");
});

test("FileAssetThumb：显示扩展名标签与文件大小（不挂 iframe）", async () => {
  const { FileAssetThumb } = await import("../src/features/assets/FileAsset.tsx");
  const html = renderToStaticMarkup(h(FileAssetThumb, { asset: fileAsset({ fileName: "报告.pdf", mimeType: "application/pdf", size: 3 * 1024 * 1024 }) }));
  assert.match(html, /PDF/);
  assert.match(html, /3\.0 MB/);
  assert.doesNotMatch(html, /<iframe/);
});

test("FilePreviewBody：pdf 用 object 加载 blob 地址；图片用 img；文本用 pre；zip 列文件清单；其他给下载提示", async () => {
  const { FilePreviewBody } = await import("../src/features/assets/FileAsset.tsx");
  const pdf = renderToStaticMarkup(h(FilePreviewBody, { kind: "pdf", name: "r.pdf", url: "blob:pdf-1" }));
  assert.match(pdf, /<object[^>]*data="blob:pdf-1"[^>]*type="application\/pdf"/);
  assert.doesNotMatch(pdf, /<iframe/);
  const img = renderToStaticMarkup(h(FilePreviewBody, { kind: "image", name: "a.png", url: "blob:img-1" }));
  assert.match(img, /<img[^>]*src="blob:img-1"/);
  const text = renderToStaticMarkup(h(FilePreviewBody, { kind: "text", name: "main.py", text: "print('你好')" }));
  assert.match(text, /<pre[^>]*>print\(&#x27;你好&#x27;\)<\/pre>/);
  const zip = renderToStaticMarkup(h(FilePreviewBody, { kind: "zip", name: "app.zip", entries: [{ path: "src/index.ts", size: 1200 }, { path: "package.json", size: 30 }] }));
  assert.match(zip, /src\/index\.ts/);
  assert.match(zip, /1\.2 KB/);
  assert.match(zip, /2 个文件/);
  const other = renderToStaticMarkup(h(FilePreviewBody, { kind: "other", name: "x.docx" }));
  assert.match(other, /下载/);
});

test("ProjectPreviewPanel：未启动时给「启动预览」与说明；启动中显示进度日志；就绪嵌入预览；失败显示原因与重试", async () => {
  const { ProjectPreviewPanel } = await import("../src/features/assets/FileAsset.tsx");
  const idle = renderToStaticMarkup(h(ProjectPreviewPanel, { state: { status: "idle" }, canStart: true, onStart: () => {} }));
  assert.match(idle, />启动预览</);
  assert.match(idle, /在执行环境里运行这个项目/);
  const starting = renderToStaticMarkup(h(ProjectPreviewPanel, { state: { status: "starting", log: ["解压", "安装依赖：npm install"] }, canStart: true, onStart: () => {} }));
  assert.match(starting, /安装依赖：npm install/);
  const { setPreviewHosts } = await import("../src/components/PreviewFrame.tsx");
  setPreviewHosts(["preview.kumi.example"]);
  const ready = renderToStaticMarkup(h(ProjectPreviewPanel, { state: { status: "ready", url: "https://8000-x.preview.kumi.example/" }, canStart: true, onStart: () => {} }));
  setPreviewHosts([]);
  assert.match(ready, /<object[^>]*data="https:\/\/8000-x\.preview\.kumi\.example\/"/);
  assert.match(ready, />重新启动</);
  const failed = renderToStaticMarkup(h(ProjectPreviewPanel, { state: { status: "failed", error: "npm install 失败" }, canStart: true, onStart: () => {} }));
  assert.match(failed, /npm install 失败/);
  assert.match(failed, />重试</);
  // 平台没开通执行服务、没有权限这类重试也不会好的原因（4xx）：只写原因与下一步，不给「重试」（门槛 F05）
  const blocked = renderToStaticMarkup(h(ProjectPreviewPanel, { state: { status: "failed", error: "平台还没有开通执行服务，暂时不能运行项目预览，请联系平台管理员", retryable: false }, canStart: true, onStart: () => {} }));
  assert.match(blocked, /请联系平台管理员/);
  assert.doesNotMatch(blocked, />重试</);
  const viewer = renderToStaticMarkup(h(ProjectPreviewPanel, { state: { status: "idle" }, canStart: false, onStart: () => {} }));
  assert.match(viewer, /编辑者/);
});

const appAsset = (data: any = {}) => ({ id: "artifact_app", kind: "artifact", name: "小店", workspaceId: "w", createdAt: 1, updatedAt: 1, data: { format: "app", content: "", url: "https://a-1-shop.apps.acme.com/", scriptName: "a-1-shop", provider: "cloudflare-wfp", namespace: "ns", fileCount: 3, publishedAt: 1, description: "", agentId: "", sessionId: "", ...data } }) as any;

test("已发布应用：assetKind=app；缩略卡显示访问主机与状态；嵌入代码含地址；已下线时写明", async () => {
  const { assetKind, embedCodeOf } = await import("../src/features/assets/model.ts");
  const { AppAssetThumb, AppAssetPanel } = await import("../src/features/assets/FileAsset.tsx");
  assert.equal(assetKind(appAsset()), "app");
  assert.equal(embedCodeOf("https://a-1-shop.apps.acme.com/"), '<iframe src="https://a-1-shop.apps.acme.com/" style="width:100%;height:640px;border:0" loading="lazy"></iframe>');
  const thumb = renderToStaticMarkup(h(AppAssetThumb, { asset: appAsset() }));
  assert.match(thumb, /a-1-shop\.apps\.acme\.com/);
  assert.match(thumb, /已发布/);
  assert.match(renderToStaticMarkup(h(AppAssetThumb, { asset: appAsset({ unpublishedAt: 2 }) })), /已下线/);
  const panel = renderToStaticMarkup(h(AppAssetPanel, { asset: appAsset(), canEdit: true, onUnpublish: () => {}, onRepublish: () => {} }));
  assert.match(panel, /嵌入代码/);
  assert.match(panel, /&lt;iframe src=&quot;https:\/\/a-1-shop\.apps\.acme\.com\/&quot;/);
  assert.match(panel, />下线</);
  assert.match(panel, /1–2 分钟/);
  const down = renderToStaticMarkup(h(AppAssetPanel, { asset: appAsset({ unpublishedAt: 2 }), canEdit: true, onUnpublish: () => {}, onRepublish: () => {} }));
  assert.match(down, /已下线/);
  assert.match(down, />重新发布</);
  assert.doesNotMatch(down, /<object/);
});

test("已发布应用（应用即扩展）：缩略卡用应用图标；详情面板有「打开应用」；非作者看不到下线 / 重新发布", async () => {
  const { AppAssetThumb, AppAssetPanel } = await import("../src/features/assets/FileAsset.tsx");
  const icon = "data:image/svg+xml;base64,PHN2Zy8+";
  assert.match(renderToStaticMarkup(h(AppAssetThumb, { asset: appAsset({ iconData: icon }) })), /<img[^>]+src="data:image\/svg\+xml;base64,PHN2Zy8\+"/);
  const author = renderToStaticMarkup(h(AppAssetPanel, { asset: appAsset(), canEdit: true, onUnpublish: () => {}, onRepublish: () => {}, onOpenApp: () => {} }));
  assert.match(author, />打开应用</);
  assert.match(author, />下线</);
  const other = renderToStaticMarkup(h(AppAssetPanel, { asset: appAsset(), canEdit: false, onUnpublish: () => {}, onRepublish: () => {}, onOpenApp: () => {} }));
  assert.match(other, />打开应用</);
  assert.doesNotMatch(other, />下线</);
});

test("走查 s5：发布地址是供应商默认域名时界面只写「Kumi 托管地址」、复制时才给真实地址；嵌入代码同样不露出；自有域名照常显示；状态标签不被挤成竖排；内嵌预览由页面传入（带宿主）", async () => {
  const { isVendorHostedUrl } = await import("../shared/hosted-url.ts");
  const { AppAssetThumb, AppAssetPanel } = await import("../src/features/assets/FileAsset.tsx");
  assert.equal(isVendorHostedUrl("https://kumi-dispatch.administrator-828.workers.dev/a-1-weekly/"), true);
  assert.equal(isVendorHostedUrl("https://a-1-shop.apps.acme.com/"), false);
  assert.equal(isVendorHostedUrl("not a url"), false);
  const vendor = appAsset({ url: "https://kumi-dispatch.administrator-828.workers.dev/a-1-weekly/" });
  const panel = renderToStaticMarkup(h(AppAssetPanel, { asset: vendor, canEdit: true, onUnpublish: () => {}, onRepublish: () => {}, onOpenApp: () => {}, preview: h("div", { id: "hosted-preview" }) }));
  assert.doesNotMatch(panel, /workers\.dev/, "面板里任何地方都不露出供应商域名");
  assert.match(panel, /Kumi 托管地址/);
  assert.match(panel, />复制地址</);
  assert.match(panel, />复制嵌入代码</);
  assert.match(panel, /id="hosted-preview"/, "内嵌预览用页面传入的（带 Kumi 宿主的运行窗口）");
  assert.doesNotMatch(panel, /<object/);
  assert.match(panel, /class="[^"]*shrink-0[^"]*whitespace-nowrap[^"]*"[^>]*>已发布</, "「已发布」不换行、不被挤压（420 宽竖排）");
  assert.doesNotMatch(renderToStaticMarkup(h(AppAssetThumb, { asset: vendor })), /workers\.dev/);
  assert.match(renderToStaticMarkup(h(AppAssetThumb, { asset: vendor })), /Kumi 托管/);
  const own = renderToStaticMarkup(h(AppAssetPanel, { asset: appAsset(), canEdit: true, onUnpublish: () => {}, onRepublish: () => {} }));
  assert.match(own, /a-1-shop\.apps\.acme\.com/, "自有域名照常显示");
});

test("走查 s5：已发布应用的版本号用应用自己的发布版本（与应用页一致），不是资产存档序号", async () => {
  const { appVersionOf } = await import("../src/features/assets/model.ts");
  assert.equal(appVersionOf(appAsset({ version: 5 })), 5);
  assert.equal(appVersionOf({ data: { format: "html", content: "" } } as any), 0);
});
