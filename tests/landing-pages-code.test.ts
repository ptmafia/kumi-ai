/**
 * 代码继承（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「代码继承」、§10-4；server/landing-pages/code.ts、shared/landing-pages/code.ts）：
 * 文件夹代码的权限 / 确认 / 审计 / 乐观锁、从根到叶累加与本页停用、GTM 校验与展开、head 合法性、托管页不重新发布即生效与 CSP、
 * 边缘站点后台重新部署（每次最多 200 页、截断可继续、部分失败）、ZIP 导出带代码、Agent 读写页面代码（已发布要确认卡、可撤回）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
const { pageScriptName } = await import("../shared/landing-pages/source.ts");
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, countRows, findRow, findRows, updateRows, deleteRows } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import type { Context } from "../server/store";
import type { SessionBuild } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";
import type { ToolInvocation } from "../server/engine/agent-types.ts";

await setupTestDb("landing-pages-code");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
const { handlePublicModules } = await import("../server/modules/public-router.ts");
const { applyOps } = await import("../server/landing-pages/ops.ts");
const { core } = await import("../server/landing-pages/core.ts");
const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
const C = await import("../server/landing-pages/code.ts");
const S = await import("../shared/landing-pages/code.ts");
const sched = await import("../server/engine/scheduler.ts");
const { zipOf } = await import("../server/landing-pages/exports.ts");
const { unzipSync, strFromU8 } = await import("fflate");

const pages = createServer((req, res) => {
  void (async () => {
    if (!(await handlePublicModules(req, res, new URL(req.url || "/", "http://localhost")))) res.writeHead(404).end();
  })();
});
await new Promise<void>((r) => pages.listen(0, "127.0.0.1", r));
const pagesBase = `http://127.0.0.1:${(pages.address() as any).port}`;

after(async () => {
  C._setRedeployBatchForTests(null);
  await app.close();
  await new Promise<void>((r) => pages.close(() => r()));
  await teardownTestDb();
});

const boot = (await app.request("/bootstrap")).body;
const ws: string = boot.workspace.id;
const owner: Context = { workspaceId: ws, userId: boot.user.id, role: "owner" };
await C.registerCodeRedeployJob();

async function newFolder(name: string, parentId: string | null = null): Promise<string> {
  const r = await app.request("/assets/folders", "POST", { name, parentId });
  assert.equal(r.status, 201, r.text);
  return (r.body.id ?? r.body.asset?.id) as string;
}
async function moveInto(id: string, parentId: string | null) {
  const r = await app.request(`/assets/${id}`, "PATCH", { parentId });
  assert.equal(r.status, 200, r.text);
}
async function newPage(name: string, folderId?: string) {
  const r = await app.request("/landing-pages", "POST", { name });
  assert.equal(r.status, 200, r.text);
  const doc = core.parse(r.body.draft);
  const container = doc.querySelector('[data-pt-type="container"]')!.getAttribute("data-pt-id")!;
  const ops = [{ op: "insert", parentId: container, index: 0, html: '<h1 data-pt-type="text" class="text-2xl font-bold">春季新品</h1>' }];
  const a = applyOps(r.body.draft, ops);
  assert.ok(a.ok);
  const s = await app.request(`/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: (a as any).source });
  assert.equal(s.status, 200, s.text);
  if (folderId) await moveInto(r.body.id, folderId);
  return { id: r.body.id as string, slug: r.body.slug as string };
}
async function publish(id: string) {
  const r = await app.request(`/landing-pages/${id}/publish`, "POST", {});
  assert.equal(r.status, 200, r.text);
  return r.body as { host: string; url: string; version: number };
}
const gtm = (id: string, containerId: string, name = "") => ({ id, name, enabled: true, type: "gtm", containerId });
const custom = (id: string, position: "head" | "bodyStart" | "bodyEnd", code: string, name = "") => ({ id, name, enabled: true, type: "custom", position, code });
async function saveFolder(folderId: string, snippets: unknown[], o: { confirmed?: boolean; as?: { cookie: string } } = {}) {
  const cur = await app.request(`/landing-pages/folder-code/${folderId}`, "GET", undefined, o.as);
  const sha = cur.status === 200 ? cur.body.sha : "";
  return app.request(`/landing-pages/folder-code/${folderId}`, "PUT", { snippets, baseSha: sha, ...(o.confirmed ? { confirmed: true } : {}) }, o.as);
}
const hosted = async (slug: string) => {
  const r = await fetch(`${pagesBase}/s/${slug}/`);
  return { status: r.status, html: await r.text(), csp: r.headers.get("content-security-policy") ?? "" };
};

test("gtm id validated and expanded", async () => {
  const ok = (cid: string) => S.checkSnippets([gtm("g1", cid)], [], C.headCloses).ok;
  assert.equal(ok("GTM-5XK2LM"), true);
  assert.equal(ok(" GTM-5XK2LM "), true, "首尾空白去掉");
  for (const bad of ["", "GTM-", "gtm-5xk2lm", "GTM-5XK 2LM", "GTM-1');alert(1)//", "UA-123", "GTM-ABC<"]) assert.equal(ok(bad), false, bad);
  const r = S.renderCode([gtm("g1", "GTM-5XK2LM") as any], C.headCloses);
  assert.equal(r.any, true);
  assert.match(r.parts.head, /googletagmanager\.com\/gtm\.js\?id='\+i\+dl/);
  assert.match(r.parts.head, /'dataLayer','GTM-5XK2LM'\)/);
  assert.match(r.parts.bodyStart, /<noscript><iframe src="https:\/\/www\.googletagmanager\.com\/ns\.html\?id=GTM-5XK2LM"/);
  assert.equal(r.parts.bodyEnd, "");
  // 不合法的（老数据 / 直接写库）渲染时一个字都不注入
  assert.equal(S.renderCode([gtm("g2", "GTM-1');alert(1)//") as any], C.headCloses).any, false);
  // 接口同样挡
  const f = await newFolder("GTM 校验");
  const bad = await saveFolder(f, [gtm("g1", "GTM-bad id")]);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "code_invalid");
  assert.equal(bad.body.details.rule, "gtm_invalid");
  const good = await saveFolder(f, [gtm("g1", "GTM-5XK2LM", "全站 GTM")]);
  assert.equal(good.status, 200, good.text);
  assert.equal(good.body.snippets[0].containerId, "GTM-5XK2LM");
  // 注入的 HTML 位置：head 在 </head> 前、noscript 紧跟 <body …>、body 结尾在 </body> 前
  const html = S.injectCode('<html><head><title>x</title></head><body class="a"><main></main></body></html>', { head: "<H>", bodyStart: "<S>", bodyEnd: "<E>" });
  assert.equal(html, '<html><head><title>x</title><H>\n</head><body class="a">\n<S><main></main><E>\n</body></html>');
  // 锚点在原始成品上先找好：head 代码里写着「<body …>」「</body>」也不会把 body 开头 / 结尾的位置带偏
  const tricky = S.injectCode("<html><head></head><body><p>x</p></body></html>", { head: '<script>var a="<body class=z>", b="</body>"</script>', bodyStart: "<S>", bodyEnd: "<E>" });
  assert.equal(tricky, '<html><head><script>var a="<body class=z>", b="</body>"</script>\n</head><body>\n<S><p>x</p><E>\n</body></html>');
});

test("head code cannot close head", async () => {
  for (const bad of ["asdasd", "<div>x</div>", "</head>", "<body>", "</head><body>", "<img src=x>", "<p>hi</p>"]) assert.equal(C.headCloses(bad), true, bad);
  const pixel = `<script>!function(f,b,e,v,n,t,s){}(window,document,'script');fbq('init','1');</script><noscript><img height="1" width="1" style="display:none" src="https://www.facebook.com/tr?id=1&ev=PageView&noscript=1"/></noscript>`;
  for (const good of ["<script>window.a=1</script>", "<meta name=a content=b>", "<link rel=preconnect href=https://x.test>", "<style>a{}</style>", pixel, "  ", `<!--kumi-head-close-probe--><script></script>`])
    assert.equal(C.headCloses(good), false, good);
  // 剥 <noscript> 时跳过 <script> / <style> 文本与注释：里面写着「<noscript>」不能把后面真正顶开 head 的内容一起剥掉
  assert.equal(C.headCloses(`<script>var s="<noscript>"</script><div>bad</div><noscript></noscript>`), true);
  assert.equal(C.headCloses(`<style>/* <noscript> */</style><p>bad</p><noscript>x</noscript>`), true);
  assert.equal(C.headCloses(`<!-- <noscript> --><div>bad</div><noscript></noscript>`), true);
  assert.equal(C.headCloses(`<script>var s="</noscript>"</script><noscript><img src=x></noscript>`), false);
  assert.equal(S.stripNoscript(`<script>a("<noscript>")</script><noscript><img></noscript><b>`), `<script>a("<noscript>")</script><b>`);
  const p = await newPage("head 校验");
  const bad = await app.request(`/landing-pages/${p.id}/code`, "PUT", { snippets: [custom("c1", "head", "<div>横幅</div>", "横幅")] });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.details.rule, "head_unsafe");
  // 同样的代码放到 body 里是合法的
  const ok = await app.request(`/landing-pages/${p.id}/code`, "PUT", { snippets: [custom("c1", "bodyStart", "<div>横幅</div>", "横幅")] });
  assert.equal(ok.status, 200, ok.text);
  // 没改过的老条目（例如规则加严以前存下的）不卡别的改动：直接写一条坏的进库，再改别的
  const row = await findRow("landing_pages", { id: p.id });
  const st = JSON.parse(row.settings);
  st.code.snippets.push(custom("legacy", "head", "<div>老数据</div>"));
  await updateRows("landing_pages", { id: p.id }, { settings: JSON.stringify(st) });
  const cur = (await app.request(`/landing-pages/${p.id}/code`)).body;
  const toggled = await app.request(`/landing-pages/${p.id}/code`, "PUT", { snippets: cur.snippets.map((s: any) => (s.id === "c1" ? { ...s, enabled: false } : s)) });
  assert.equal(toggled.status, 200, toggled.text);
  // 坏的那条渲染时跳过
  const eff = await C.effectiveCodeFor(ws, (await findRow("landing_pages", { id: p.id }))!);
  assert.equal(eff.any, false);
});

test("folder code requires edit and audits", async () => {
  const viewer = await app.addMember("viewer");
  const editor = await app.addMember("editor");
  const f = await newFolder("秋季投放");
  const snippets = [gtm("g1", "GTM-AAA111", "全站")];
  // 文件夹私有：别的编辑者看不到（404）；查看者角色一律不能改（403）
  const hidden = await saveFolder(f, snippets, { as: editor });
  assert.equal(hidden.status, 404, hidden.text);
  assert.equal((await app.request(`/assets/${f}/sharing`, "PUT", { visibility: "view" })).status, 200);
  const viewOnly = await saveFolder(f, snippets, { as: editor });
  assert.equal(viewOnly.status, 403, "对文件夹只有查看权");
  assert.equal((await app.request(`/landing-pages/folder-code/${f}`, "GET", undefined, editor)).body.canEdit, false);
  assert.equal((await app.request(`/assets/${f}/sharing`, "PUT", { visibility: "edit" })).status, 200);
  const asViewer = await saveFolder(f, snippets, { as: viewer });
  assert.equal(asViewer.status, 403, "工作空间查看者");
  // 所有者在里面发布了一页：编辑者保存会影响别人已发布的页面 → 先确认
  const p = await newPage("别人的页面", f);
  await publish(p.id);
  const before = await countRows("audit", { action: "landing_page.folder_code" });
  const needs = await saveFolder(f, snippets, { as: editor });
  assert.equal(needs.status, 409, needs.text);
  assert.equal(needs.body.code, "folder_code_confirm");
  assert.equal(needs.body.details.affected.total, 1);
  assert.deepEqual(needs.body.details.affected.others.map((x: any) => x.name), ["别人的页面"]);
  assert.equal(await countRows("audit", { action: "landing_page.folder_code" }), before, "没确认不写");
  const saved = await saveFolder(f, snippets, { as: editor, confirmed: true });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.body.changed, true);
  const audits = await findRows("audit", { action: "landing_page.folder_code", target: f });
  assert.equal(audits.length, 1);
  assert.deepEqual(JSON.parse(audits[0].detail).gtm, ["GTM-AAA111"]);
  // 所有者改自己的页面所在的文件夹：不用确认
  const own = await saveFolder(f, [...snippets, custom("c1", "bodyEnd", "<script>window.x=1</script>")]);
  assert.equal(own.status, 200, own.text);
  assert.equal(await countRows("audit", { action: "landing_page.folder_code", target: f }), 2);
  // 拿旧的 baseSha 写：409 并带回现在的列表
  const stale = await app.request(`/landing-pages/folder-code/${f}`, "PUT", { snippets, baseSha: saved.body.sha });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "folder_code_stale");
  assert.equal(stale.body.details.snippets.length, 2);
  // 存在对象存储里，文件夹 summary 只记指针；回收按引用算在用
  const folderRow = await findRow("assets", { id: f });
  const ref = JSON.parse(folderRow.summary).code;
  assert.equal(ref.n, 2);
  assert.equal(C.folderCodeSha(folderRow.summary), ref.sha);
  // 清空：summary 去掉指针
  const cleared = await saveFolder(f, []);
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(JSON.parse((await findRow("assets", { id: f })).summary).code, undefined);
});

test("inheritance accumulates root to leaf and page disable", async () => {
  const a = await newFolder("品牌");
  const b = await newFolder("敏感肌", a);
  const p = await newPage("CICA 试用装", b);
  assert.equal((await saveFolder(a, [gtm("ga", "GTM-ROOT1", "全站 GTM"), custom("ca", "bodyEnd", "<script>window.order=['a']</script>", "根结尾")])).status, 200);
  assert.equal((await saveFolder(b, [custom("cb", "head", "<script>window.order.push('b')</script>", "子 head"), custom("cb2", "bodyEnd", "<script>window.order.push('b2')</script>", "子结尾")])).status, 200);
  assert.equal((await app.request(`/landing-pages/${p.id}/code`, "PUT", { snippets: [custom("cp", "bodyEnd", "<script>window.order.push('p')</script>", "本页")] })).status, 200);
  const v = (await app.request(`/landing-pages/${p.id}/code`)).body;
  assert.deepEqual(v.inherited.map((s: any) => [s.id, s.folderName]), [["ga", "品牌"], ["ca", "品牌"], ["cb", "敏感肌"], ["cb2", "敏感肌"]]);
  assert.deepEqual(v.snippets.map((s: any) => s.id), ["cp"]);
  await publish(p.id);
  const h1 = await hosted(p.slug);
  assert.equal(h1.status, 200);
  // 同一位置按从根到叶、再到本页的顺序
  const order = ["window.order=['a']", "push('b2')", "push('p')"].map((x) => h1.html.indexOf(x));
  assert.ok(order.every((i) => i > 0) && order[0]! < order[1]! && order[1]! < order[2]!, JSON.stringify(order));
  assert.ok(h1.html.indexOf("GTM-ROOT1") < h1.html.indexOf("push('b')"), "根的 GTM 在子的 head 代码之前");
  assert.ok(h1.html.indexOf("push('b')") < h1.html.indexOf("</head>"));
  assert.ok(h1.html.indexOf("window.order=['a']") > h1.html.indexOf("<body"));
  // 本页停用子文件夹的一条：列表里照样在（标 disabledOnPage），线上不再有
  const off = await app.request(`/landing-pages/${p.id}/code`, "PUT", { disabledInherited: ["cb"] });
  assert.equal(off.status, 200, off.text);
  assert.equal(off.body.inherited.find((s: any) => s.id === "cb").disabledOnPage, true);
  assert.equal(off.body.apply.status, "none", "托管页：出页时注入，当场生效");
  const h2 = await hosted(p.slug);
  assert.equal(h2.html.includes("push('b')"), false);
  assert.equal(h2.html.includes("push('b2')"), true);
  // 文件夹里停用的不注入；页面挪到根目录后只剩自己的
  assert.equal((await saveFolder(a, [{ ...gtm("ga", "GTM-ROOT1", "全站 GTM"), enabled: false }, custom("ca", "bodyEnd", "<script>window.order=['a']</script>", "根结尾")])).status, 200);
  assert.equal((await hosted(p.slug)).html.includes("GTM-ROOT1"), false);
  await moveInto(p.id, null);
  const h3 = await hosted(p.slug);
  assert.equal(h3.html.includes("window.order=['a']"), false);
  assert.equal(h3.html.includes("push('p')"), true);
  assert.equal((await app.request(`/landing-pages/${p.id}/code`)).body.inherited.length, 0);
});

test("hosted page injects without republish", async () => {
  const f = await newFolder("托管");
  const p = await newPage("托管页", f);
  const pub = await publish(p.id);
  assert.equal(pub.host, "kumi");
  const versions = await countRows("landing_page_versions", { pageId: p.id });
  const h0 = await hosted(p.slug);
  assert.equal(h0.html.includes("GTM-HOST1"), false);
  assert.equal((await saveFolder(f, [gtm("g", "GTM-HOST1")])).status, 200);
  // 托管缓存经失效通道清掉：马上就是新代码，不用重新发布、不出新版本
  const h1 = await hosted(p.slug);
  assert.equal(h1.html.includes("GTM-HOST1"), true);
  assert.equal(await countRows("landing_page_versions", { pageId: p.id }), versions);
  assert.equal(Number((await findRow("landing_pages", { id: p.id })).publishedVersion), pub.version);
  // 页面草稿改了但没发布：线上仍是发布的那一版（代码换了，内容没换）
  const rec = (await app.request(`/landing-pages/${p.id}`)).body;
  assert.equal(rec.hasUnpublishedChanges, false, "代码不算未发布的改动");
  // ZIP 导出带上合并后的代码
  const z = await zipOf(owner, p.id, null);
  assert.match(strFromU8(unzipSync(z.bytes)["index.html"]!), /GTM-HOST1/);
  // 预览（版本成品）不带
  const vh = await app.request(`/landing-pages/${p.id}/versions/${pub.version}/html`);
  assert.equal(String(vh.body.html).includes("GTM-HOST1"), false);
});

test("CSP relaxed only with custom code", async () => {
  const f = await newFolder("CSP");
  const p = await newPage("CSP 页", f);
  await publish(p.id);
  const strict = await hosted(p.slug);
  assert.match(strict.csp, /script-src 'sha256-/);
  assert.doesNotMatch(strict.csp, /unsafe-inline' 'unsafe-eval' https:/);
  assert.match(strict.csp, /sandbox allow-scripts/);
  assert.equal((await saveFolder(f, [custom("c", "head", "<script src=\"https://cdn.example.test/a.js\"></script>")])).status, 200);
  const relaxed = await hosted(p.slug);
  assert.match(relaxed.csp, /script-src 'unsafe-inline' 'unsafe-eval' https:/);
  assert.match(relaxed.csp, /connect-src \S+ https:/);
  assert.match(relaxed.csp, /sandbox allow-scripts/, "仍在沙箱里");
  assert.doesNotMatch(relaxed.csp, /allow-same-origin/);
  // 本页停用 → 没有生效的代码 → 回到严格 CSP
  assert.equal((await app.request(`/landing-pages/${p.id}/code`, "PUT", { disabledInherited: ["c"] })).status, 200);
  assert.match((await hosted(p.slug)).csp, /script-src 'sha256-/);
});

test("edge redeploy truncates at 200 and continues", async () => {
  assert.equal(S.REDEPLOY_BATCH, 200);
  const { startAppsPlatform } = await import("./helpers/apps.ts");
  const platform = await startAppsPlatform();
  const keep = JSON.parse((await findRow("workspaces", { id: ws })).settings || "{}");
  await updateRows("workspaces", { id: ws }, { settings: JSON.stringify({ ...keep, publish: { enabled: true } }) });
  C._setRedeployBatchForTests(2);
  const run = async () => {
    for (let i = 0; i < 10 && (await sched._tickSchedulerOnce(Date.now())) > 0; i++);
  };
  try {
    const f = await newFolder("边缘");
    const ps = [];
    for (let i = 0; i < 3; i++) ps.push(await newPage(`边缘页 ${i}`, f));
    for (const p of ps) assert.equal((await publish(p.id)).host, "edge");
    const versions = await countRows("landing_page_versions", { pageId: ps[0]!.id });
    const saved = await saveFolder(f, [gtm("g", "GTM-EDGE1")]);
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.body.redeploy.status, "queued");
    assert.equal(saved.body.redeploy.total, 3);
    await run();
    const s1 = (await app.request(`/landing-pages/folder-code/${f}`)).body.redeploy;
    assert.equal(s1.status, "truncated", JSON.stringify(s1));
    assert.equal(s1.processed, 2);
    assert.equal(s1.ok, 2);
    const live = ps.map((p) => platform.fake.fetchApp(pageScriptName(p.id), "/")!.body.includes("GTM-EDGE1"));
    assert.equal(live.filter(Boolean).length, 2, "这一批只部署了 2 页");
    // 继续：处理剩下的
    const cont = await app.request(`/landing-pages/folder-code/${f}/redeploy`, "POST", { mode: "continue" });
    assert.equal(cont.status, 200, cont.text);
    assert.equal(cont.body.status, "queued");
    await run();
    const s2 = (await app.request(`/landing-pages/folder-code/${f}`)).body.redeploy;
    assert.equal(s2.status, "done", JSON.stringify(s2));
    assert.equal(s2.processed, 3);
    for (const p of ps) assert.match(platform.fake.fetchApp(pageScriptName(p.id), "/")!.body, /GTM-EDGE1/);
    // 不出新版本
    assert.equal(await countRows("landing_page_versions", { pageId: ps[0]!.id }), versions);
    // 没有可继续的了
    assert.equal((await app.request(`/landing-pages/folder-code/${f}/redeploy`, "POST", { mode: "continue" })).status, 409);
    // 一趟有时间预算：到点先收手、马上接着跑（批次进度在 payload 里），最后照样全部完成、不算失败
    C._setRedeployBatchForTests(null, 0);
    assert.equal((await saveFolder(f, [gtm("g", "GTM-EDGE3")])).status, 200);
    await run();
    const sb = (await app.request(`/landing-pages/folder-code/${f}`)).body.redeploy;
    assert.equal(sb.status, "done", JSON.stringify(sb));
    assert.equal(sb.ok, 3);
    // 部分失败：一页的线上版本没了 → partial，列出页面名；重试从头再来
    C._setRedeployBatchForTests(null);
    const broken = ps[1]!;
    const bv = Number((await findRow("landing_pages", { id: broken.id })).publishedVersion);
    await deleteRows("landing_page_versions", { pageId: broken.id, version: bv });
    assert.equal((await saveFolder(f, [gtm("g", "GTM-EDGE2")])).status, 200);
    await run();
    const s3 = (await app.request(`/landing-pages/folder-code/${f}`)).body.redeploy;
    assert.equal(s3.status, "partial", JSON.stringify(s3));
    assert.deepEqual(s3.failed.map((x: any) => x.name), ["边缘页 1"]);
    assert.equal(s3.ok, 2);
    // 看不到那一页的人：失败的页面不给名字（只算个数）
    const stranger: Context = { workspaceId: ws, userId: "u_lp_code_stranger", role: "editor" };
    const { addMember } = await import("./helpers/apps.ts");
    await addMember(ws, stranger.userId, "editor");
    assert.deepEqual((await C.redeployState(ws, f, stranger))!.failed.map((x) => x.name), [""]);
    // 关了应用发布：失败并说清原因（不悄悄改成托管）
    await updateRows("workspaces", { id: ws }, { settings: JSON.stringify(keep) });
    const retry = await app.request(`/landing-pages/folder-code/${f}/redeploy`, "POST", { mode: "retry" });
    assert.equal(retry.status, 200, retry.text);
    await run();
    const s4 = (await app.request(`/landing-pages/folder-code/${f}`)).body.redeploy;
    assert.equal(s4.status, "failed", JSON.stringify(s4));
    assert.match(s4.error, /应用发布已关闭/);
    assert.equal((await findRow("landing_pages", { id: ps[0]!.id })).host, "edge");
  } finally {
    C._setRedeployBatchForTests(null);
    await updateRows("workspaces", { id: ws }, { settings: JSON.stringify(keep) });
    await platform.close();
  }
});

test("page code by agent: read, edit with confirm when live, undo", async () => {
  const { compileTools, toolNeedsApproval } = await import("../server/engine/tools");
  const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
  const { kumiAgentId, resolveKumiConfig } = await import("../server/engine/kumi.ts");
  const BM = await import("../server/engine/build-modes.ts");
  const { resource, now } = await import("../server/store");
  const { insertRow } = await import("./helpers/db.ts");
  const f = await newFolder("Agent 文件夹");
  assert.equal((await saveFolder(f, [gtm("gf", "GTM-AGENT1", "全站")])).status, 200);
  const p = await newPage("Agent 页", f);
  const sid = "s_lp_code_agent";
  const aid = await kumiAgentId(owner);
  const build: SessionBuild = { kind: "landing_page", active: true, startedAt: Date.now() };
  await insertRow("sessions", { id: sid, workspaceId: ws, agentId: aid, name: "改代码", createdAt: now(), updatedAt: now(), build: JSON.stringify(build) });
  const runId = `run_${sid}`;
  await insertRow("runs", { id: runId, workspaceId: ws, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = { ctx: owner, agentId: aid, runId, sessionId: sid, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [aid], mcpServers: [], mcpConnections: [], build };
  tc.effectiveCfg = BM.withBuildFlags(await resolveKumiConfig(owner, await resource(owner, aid, "agent")), "landing_page", owner.role);
  const tools = await compileTools(tc);
  const inv: ToolInvocation = { invocationId: "i", operationId: runId, turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
  const call = async (name: string, params: unknown) => {
    const r = await tools.find((t) => t.name === name)!.execute("c", params as never, () => {}, tc, inv, BACKGROUND_CONTEXT);
    const text = String((r.content as { text: string }[]).map((b) => b.text).join("\n"));
    return { isError: !!(r as { isError?: boolean }).isError, json: JSON.parse(text.slice(text.indexOf("{"))) };
  };
  // 读：继承来的（只读）+ 本页的
  const read = await call("module_read", { id: p.id, part: "code" });
  assert.equal(read.isError, false);
  assert.deepEqual(read.json.content.code.inherited.map((s: any) => s.containerId), ["GTM-AGENT1"]);
  const change = { code: { snippets: [custom("pa", "bodyEnd", "<script>window.chat=1</script>", "聊天插件")] } };
  // 没发布：直接改，不用确认
  assert.equal(await toolNeedsApproval(tc, "module_edit", { id: p.id, baseRev: read.json.rev, label: "加聊天插件", change }), false);
  const e1 = await call("module_edit", { id: p.id, baseRev: read.json.rev, label: "加聊天插件", change });
  assert.equal(e1.isError, false, JSON.stringify(e1.json));
  assert.equal(e1.json.rev, read.json.rev + 1);
  assert.ok(e1.json.summary.some((s: string) => /新增 1 条代码标签/.test(s)));
  // 发布后：改代码要确认卡（Solo、免确认名单也不放行），卡片列出改动；普通改动照常免确认
  await publish(p.id);
  const rev = Number((await findRow("landing_pages", { id: p.id })).draftRev);
  const change2 = { code: { disabledInherited: ["gf"] } };
  const args = { id: p.id, baseRev: rev, label: "本页不用 GTM", change: change2 };
  assert.equal(await toolNeedsApproval(tc, "module_edit", args), true);
  assert.ok(await tc.forced!.get("module_edit")!(args));
  assert.equal(await toolNeedsApproval(tc, "module_edit", { id: p.id, baseRev: rev, label: "改标题", change: [] }), false);
  const pv = await tc.previews!.get("module_edit")!(args);
  assert.equal(pv?.component, "module_publish");
  assert.equal((pv!.data as any).action, "code");
  assert.ok((pv!.data as any).summary.some((s: string) => /本页停用 1 条/.test(s)));
  const auditsBefore = await findRows("audit", { action: "landing_page.code", target: p.id });
  const e2 = await call("module_edit", args);
  assert.equal(e2.isError, false, JSON.stringify(e2.json));
  assert.equal((await hosted(p.slug)).html.includes("GTM-AGENT1"), false);
  // Agent 的改动写审计（via ai）
  const auditsAi = await findRows("audit", { action: "landing_page.code", target: p.id });
  assert.equal(auditsAi.length, auditsBefore.length + 1);
  assert.ok(auditsAi.some((a: any) => JSON.parse(a.detail).via === "ai"));
  // 撤回已发布页面的代码改动：同样改线上，同样要确认卡
  assert.equal(await toolNeedsApproval(tc, "module_undo", { id: p.id }), true);
  assert.ok(await tc.forced!.get("module_undo")!({ id: p.id }));
  const upv = await tc.previews!.get("module_undo")!({ id: p.id });
  assert.equal((upv!.data as any).action, "code");
  assert.ok((upv!.data as any).summary.some((s: string) => /撤回：本页不用 GTM/.test(s)));
  // 撤回：代码换回去、线上跟着回来
  const u = await call("module_undo", { id: p.id });
  assert.equal(u.isError, false, JSON.stringify(u.json));
  assert.equal((await hosted(p.slug)).html.includes("GTM-AGENT1"), true);
  const auditsUndo = await findRows("audit", { action: "landing_page.code", target: p.id });
  assert.equal(auditsUndo.length, auditsAi.length + 1, "撤回也写审计");
  assert.ok(auditsUndo.some((a: any) => JSON.parse(a.detail).via === "undo"));
  // 撤回之后最近一笔是撤回：不再要确认
  assert.equal(await toolNeedsApproval(tc, "module_undo", { id: p.id }), false);
  // 文件夹不是落地页：Agent 改不了文件夹的代码
  const nope = await call("module_edit", { id: f, baseRev: 0, label: "改文件夹", change: { code: { snippets: [] } } });
  assert.equal(nope.isError, true);
  // 编辑器草稿保存：期间只有代码改动（修订号 +1）不算冲突
  const cur = (await app.request(`/landing-pages/${p.id}`)).body;
  const draftSave = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: cur.draftRev - 3, source: cur.draft });
  assert.equal(draftSave.status, 200, draftSave.text);
});

test("page code save uses optimistic lock", async () => {
  const p = await newPage("乐观锁");
  const v0 = (await app.request(`/landing-pages/${p.id}/code`)).body;
  const a = await app.request(`/landing-pages/${p.id}/code`, "PUT", { snippets: [custom("x", "bodyEnd", "<script>1</script>")], baseHash: v0.hash });
  assert.equal(a.status, 200, a.text);
  assert.notEqual(a.body.hash, v0.hash);
  // 拿旧的指纹写：409，带回现在的代码
  const stale = await app.request(`/landing-pages/${p.id}/code`, "PUT", { snippets: [], baseHash: v0.hash });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "code_stale");
  assert.equal(stale.body.details.code.snippets.length, 1);
  assert.equal((await app.request(`/landing-pages/${p.id}/code`)).body.snippets.length, 1, "没被覆盖");
});

test("hidden ancestor folder code is redacted for viewers", async () => {
  const mia = await app.addMember("editor");
  const miaId = (await app.request("/bootstrap", "GET", undefined, mia)).body.user.id as string;
  const f = await newFolder("私有文件夹");
  assert.equal((await saveFolder(f, [gtm("hg", "GTM-SECRET1", "机密 GTM"), custom("hc", "bodyEnd", "<script>secret()</script>", "机密脚本")])).status, 200);
  const p = await newPage("共享给 Mia 的页", f);
  assert.equal((await app.request(`/assets/${p.id}/sharing`, "PUT", { grants: [{ userId: miaId, permission: "view" }] })).status, 200);
  const v = await app.request(`/landing-pages/${p.id}/code`, "GET", undefined, mia);
  assert.equal(v.status, 200, v.text);
  assert.equal(v.body.inherited.length, 2);
  for (const s of v.body.inherited) {
    assert.equal(s.hidden, true);
    assert.equal(s.folderName, null);
    assert.equal(s.name, "");
    assert.equal(s.code, undefined);
    assert.equal(s.containerId, undefined);
  }
  assert.doesNotMatch(v.text, /SECRET1|secret\(\)|机密/);
  // 所有者看得到
  assert.equal((await app.request(`/landing-pages/${p.id}/code`)).body.inherited[0].containerId, "GTM-SECRET1");
  // ZIP：只看得到页面的人导出时不带看不到的文件夹里的代码；对页面有编辑权的人（能发布的人）带完整代码
  const miaCtx: Context = { workspaceId: ws, userId: miaId, role: "editor" };
  assert.doesNotMatch(strFromU8(unzipSync((await zipOf(miaCtx, p.id, null)).bytes)["index.html"]!), /GTM-SECRET1/);
  assert.match(strFromU8(unzipSync((await zipOf(owner, p.id, null)).bytes)["index.html"]!), /GTM-SECRET1/);
});

test("pages moved out on folder trash or purge follow new inheritance", async () => {
  const mia = await app.addMember("editor");
  const f = await newFolder("要删的文件夹");
  assert.equal((await app.request(`/assets/${f}/sharing`, "PUT", { visibility: "edit" })).status, 200);
  assert.equal((await saveFolder(f, [gtm("tg", "GTM-TRASH1")])).status, 200);
  // Mia 在里面发布了一页（所有者对它没有管理权：删目录时它被留下、移回根目录）
  const r = await app.request("/landing-pages", "POST", { name: "Mia 的页" }, mia);
  const doc = core.parse(r.body.draft);
  const container = doc.querySelector('[data-pt-type="container"]')!.getAttribute("data-pt-id")!;
  const a = applyOps(r.body.draft, [{ op: "insert", parentId: container, index: 0, html: '<h1 data-pt-type="text" class="text-2xl font-bold">Mia</h1>' }]);
  assert.equal((await app.request(`/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: (a as any).source }, mia)).status, 200);
  assert.equal((await app.request(`/assets/${r.body.id}`, "PATCH", { parentId: f }, mia)).status, 200);
  assert.equal((await app.request(`/landing-pages/${r.body.id}/publish`, "POST", {}, mia)).status, 200);
  assert.match((await hosted(r.body.slug)).html, /GTM-TRASH1/);
  // 能删目录的人对目录里的内容一定有管理权（目录分享连同内容）：落地页跟着进回收站、下线，线上不会留着旧的继承代码
  const del = await app.request(`/assets/${f}`, "DELETE");
  assert.ok(del.status === 200 || del.status === 204, del.text);
  assert.ok((await findRow("assets", { id: r.body.id }))!.deletedAt);
  assert.equal((await hosted(r.body.slug)).status, 404);
  // 从回收站单独恢复这一页（上级还在回收站 → 放回根目录、走挪动后的更新；恢复后保持未发布）
  assert.equal((await app.request(`/assets/${r.body.id}/restore`, "POST", {})).status, 200);
  assert.equal((await findRow("assets", { id: r.body.id }))!.parentId, null);
  const after = await app.request(`/landing-pages/${r.body.id}/code`, "GET", undefined, mia);
  assert.equal(after.status, 200, after.text);
  assert.equal(after.body.inherited.length, 0, "不再继承回收站里那个文件夹的代码");
});

test("moved-out pages get their live code refreshed (trash / restore / purge share one hook)", async () => {
  // 直接验证挪动后的更新：页面在有代码的文件夹里发布 → 移回根目录（与删目录留下、恢复放回根目录、彻底删除留下走同一个 onSubtreeMoved）
  const f = await newFolder("挪出");
  assert.equal((await saveFolder(f, [gtm("mg", "GTM-MOVE1")])).status, 200);
  const p = await newPage("被挪出的页", f);
  await publish(p.id);
  assert.match((await hosted(p.slug)).html, /GTM-MOVE1/);
  const { transaction } = await import("../server/store");
  const { moveSubtree } = await import("../server/assets/paths.ts");
  await transaction(() => moveSubtree(ws, p.id, null));
  assert.match((await hosted(p.slug)).html, /GTM-MOVE1/, "只改了库：托管缓存还是旧的");
  await C.onSubtreeMoved(owner, p.id);
  assert.doesNotMatch((await hosted(p.slug)).html, /GTM-MOVE1/);
});

test("scheduler write-back does not postpone a request that came in during the run", async () => {
  const kind = "t13_expect";
  let bump = false;
  sched.registerJobKind(kind, {
    timeoutMs: 10_000,
    async handler(_sys, job, o) {
      // 处理中又有人要求做一次（ensureJob 换了 payload）
      if (bump) await sched.ensureJob(ws, kind, "k", o.now, { again: Date.now() });
      return { nextRunAt: o.now + 86_400_000, expectPayload: job.payload };
    },
  });
  const t0 = Date.now();
  await sched.ensureJob(ws, kind, "k", t0, { first: 1 });
  await sched._tickSchedulerOnce(t0);
  assert.ok(Number((await sched.getJob(ws, kind, "k"))!.nextRunAt) > t0 + 3_600_000, "没人打扰：按处理函数给的时间推迟");
  bump = true;
  await updateRows("scheduled_jobs", { kind, key: "k" }, { nextRunAt: t0 });
  await sched._tickSchedulerOnce(t0);
  const j = (await sched.getJob(ws, kind, "k"))!;
  assert.ok(Number(j.nextRunAt) < Date.now() + 60_000, "期间来了新请求：马上再跑，不推迟一天");
  assert.match(j.payload, /again/);
  await sched.removeJob(ws, kind, "k");
});
