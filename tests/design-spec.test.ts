/**
 * 设计规范资产（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §4）：
 * 占比合计 100 的校验与归一、主题映射（占比降序、去重、accent）、重复套用幂等、解析只取候选里的 hex（替身模型 + 固定 HTML / CSS 夹具）、
 * 解析失败后重试、保存的乐观锁与解析中锁定、回到某一版、新建落地页默认用最近的一套、套用是一笔可撤回的改动、规范改了提示「套用最新」。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("design-spec");
await import("../server/assets/hooks");
const app = await startApp();
const { _setCompleteOnceForTests } = await import("../server/engine/complete.ts");
const { registerDesignSpecParseJob } = await import("../server/design-spec/service.ts");
await registerDesignSpecParseJob();
const { _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
const { _setAutoDescribeForTests } = await import("../server/images/service.ts");
_setAutoDescribeForTests(false);
const { normalizeSpec, specErrors, allocationValid, balanceTo100 } = await import("../shared/design-spec/schema.ts");
const { specToBrandTokens, themeWithSpec, specToFormTheme, planFonts } = await import("../shared/design-spec/theme.ts");
const { extractCandidates, sanitizeParsed } = await import("../server/design-spec/parse.ts");

// ── 夹具：一个品牌站（首页 + 外链样式表 + Logo 图） ──────────────────────
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const SITE_CSS = `
:root { --brand: #0A3A8C; }
body { background: #FDF6E3; color: #2B2420; font-family: "Noto Sans JP", sans-serif; }
h1, h2 { font-family: 'Zen Kaku Gothic New', serif; color: #041D47; }
.btn-cta { background-color: #FF5A1F; color: white; }
.btn-cta:hover { background-color: #E04A12; }
.card { border: 1px solid rgb(232, 221, 211); background: var(--brand); }
.shadow { color: rgba(0, 0, 0, 0.1); }
`;
const SITE_HTML = `<!doctype html><html><head><title>CICA Lab | 敏感肌のためのスキンケア</title>
<meta property="og:site_name" content="CICA Lab"><meta name="description" content="敏感肌にやさしい">
<meta property="og:image" content="/og.png">
<link rel="stylesheet" href="/site.css"><link rel="icon" href="/favicon.png" sizes="32x32">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;700&display=swap">
</head><body><header><a href="/"><img src="/img/logo.png" alt="CICA Lab logo"></a><nav></nav></header>
<h1>ゆらぐ季節の肌に、やさしい保湿を。</h1><p>敏感肌のために作られたスキンケア。毎日の保湿を、もっとシンプルに。</p>
<a class="btn-cta" href="#offer">初回限定セットを見る</a><div class="card">カード</div><div class="card">カード</div>
<p style="color:#123456">inline</p></body></html>`;
let siteUp = true;
const site = createServer((req, res) => {
  if (!siteUp) return void res.writeHead(500).end();
  if (req.url === "/") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(SITE_HTML);
  if (req.url === "/moved") return void res.writeHead(301, { location: "/" }).end();
  if (req.url === "/site.css") return void res.writeHead(200, { "content-type": "text/css" }).end(SITE_CSS);
  if (req.url === "/img/logo.png" || req.url === "/og.png" || req.url === "/favicon.png") return void res.writeHead(200, { "content-type": "image/png" }).end(PNG);
  res.writeHead(404).end();
});
await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
const siteBase = `http://127.0.0.1:${(site.address() as any).port}`;

after(async () => {
  _setCompleteOnceForTests(null);
  await app.close();
  await new Promise<void>((r) => site.close(() => r()));
  await teardownTestDb();
});

/** 替身模型：按给的 JSON 回答，记下收到的提示 */
let seen: { system: string; user: unknown }[] = [];
function modelSays(json: unknown | (() => unknown)) {
  seen = [];
  _setCompleteOnceForTests(async (_ctx, p) => {
    seen.push(p);
    const v = typeof json === "function" ? (json as () => unknown)() : json;
    if (v instanceof Error) throw v;
    return JSON.stringify(v);
  });
}
const GOOD = (logo: string) => ({
  brandName: "CICA Lab",
  logoText: "CICA LAB",
  logoImageUrl: logo,
  logoTagline: null,
  logoRules: { clearSpace: "四周留出字高 1 倍", minSize: "数字端宽度 ≥ 88px", donts: ["拉伸变形", "改主色", "放在花哨底图上", "加投影", "加描边", "第六条会被截掉"] },
  colors: [
    { name: "页面底色", hex: "#fdf6e3", usage: "整体背景", percentage: 40 },
    { name: "品牌主色", hex: "#041D47", usage: "标题", percentage: 25 },
    { name: "CTA", hex: "#FF5A1F", usage: "按钮", percentage: 10 },
    { name: "编出来的", hex: "#ABCDEF", usage: "不在页面里", percentage: 10 },
    { name: "正文文字", hex: "#2B2420", usage: "正文", percentage: 15 },
  ],
  fonts: [
    { role: "标题", family: "Zen Kaku Gothic New", note: "700" },
    { role: "正文", family: "Noto Sans JP" },
    { role: "编出来的", family: "Comic Sans Pro" },
  ],
  imageryStyle: "柔和自然光",
  tone: "亲切、专业、不夸大。避免「最强」「100% 有效」。",
});

const runJobs = async () => {
  await _tickSchedulerOnce();
};
const spec = (id: string) => app.request(`/design-specs/${id}`);

test("allocation must sum to 100", async () => {
  const n = normalizeSpec({ brandName: "  A  ", colors: [{ hex: "abc", percentage: 30.6, name: " x " }, { hex: "zzz", percentage: 50 }, { hex: "#00ff00", percentage: 150 }], fonts: [{ role: "", family: "" }, { role: "标题", family: " Inter " }], logoRules: { donts: [" a ", "a", ""] } });
  assert.equal(n.brandName, "A");
  assert.deepEqual(n.colors.map((c) => [c.hex, c.percentage]), [["#AABBCC", 31], ["#00FF00", 100]], "丢非法 hex、短写展开、占比夹紧取整");
  assert.deepEqual(n.fonts, [{ role: "标题", family: "Inter" }], "丢空字体行");
  assert.deepEqual(n.logoRules.donts, ["a"], "禁用去空去重");
  assert.equal(allocationValid(n.colors), false);
  assert.deepEqual(specErrors(n, "名称"), ["allocation"]);
  assert.deepEqual(specErrors({ brandName: "", colors: [] }, " "), ["name_required", "brand_required"]);
  assert.equal(allocationValid([]), true, "没有颜色不算错");
  assert.deepEqual(balanceTo100([{ percentage: 50 }, { percentage: 30 }]).map((c) => c.percentage), [70, 30], "补齐加在占比最大的上");
  assert.deepEqual(balanceTo100([{ percentage: 90 }, { percentage: 30 }]).map((c) => c.percentage), [70, 30]);

  // 接口：占比不对 400，不对的不存
  const c = await app.request("/design-specs", "POST", { mode: "blank" });
  assert.equal(c.status, 201);
  assert.equal(c.body.status, "draft");
  const bad = await app.request(`/design-specs/${c.body.id}`, "PUT", { name: "品牌 A", data: { brandName: "A", colors: [{ hex: "#112233", percentage: 60 }, { hex: "#445566", percentage: 30 }], fonts: [], logoRules: { donts: [] } }, expectedVersion: c.body.version });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "invalid_spec");
  assert.deepEqual(bad.body.details.errors, ["allocation"]);
  const noBrand = await app.request(`/design-specs/${c.body.id}`, "PUT", { name: "", data: { brandName: "", colors: [], fonts: [], logoRules: { donts: [] } }, expectedVersion: c.body.version });
  assert.deepEqual(noBrand.body.details.errors, ["name_required", "brand_required"]);
  const ok = await app.request(`/design-specs/${c.body.id}`, "PUT", { name: "品牌 A", data: { brandName: "A", tone: "直白", colors: [{ hex: "#112233", percentage: 70, name: "主色" }, { hex: "#445566", percentage: 30 }], fonts: [], logoRules: { donts: [] } }, expectedVersion: c.body.version });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.status, "generated");
  assert.equal(ok.body.name, "品牌 A");
  assert.equal(ok.body.version, c.body.version + 1);
  // 乐观锁：拿旧版本号再存 409，不覆盖
  const stale = await app.request(`/design-specs/${c.body.id}`, "PUT", { name: "品牌 A", data: { brandName: "B", colors: [], fonts: [], logoRules: { donts: [] } }, expectedVersion: c.body.version });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "stale_version");
  assert.equal((await spec(c.body.id)).body.brandName, "A");
  // 回到第 1 版之前的那一版（空白草稿没有品牌名，不能回）；再改一次后回到上一版
  const v2 = await app.request(`/design-specs/${c.body.id}`, "PUT", { name: "品牌 A", data: { brandName: "A2", colors: [], fonts: [], logoRules: { donts: [] } }, expectedVersion: ok.body.version });
  assert.equal(v2.body.brandName, "A2");
  const versions = (await app.request(`/resources/${c.body.id}/versions`)).body as { version: number; data: { brandName?: string } }[];
  const prev = versions.find((v) => v.data.brandName === "A")!;
  const back = await app.request(`/design-specs/${c.body.id}/restore`, "POST", { version: prev.version, expectedVersion: v2.body.version });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.equal(back.body.brandName, "A");
  assert.equal(back.body.colors.length, 2);
  assert.equal(back.body.version, v2.body.version + 1, "回到某一版 = 用旧内容再存一版");
});

test("theme mapping order dedupe and accent", () => {
  const s = {
    colors: [
      { name: "底色", hex: "#FDF6E3", usage: "背景", percentage: 30 },
      { name: "主色", hex: "#041d47", usage: "标题", percentage: 40 },
      { name: "按钮", hex: "#FF5A1F", usage: "CTA", percentage: 10 },
      { name: "重复", hex: "#041D47", usage: "", percentage: 10 },
      { name: "文字", hex: "#333333", usage: "正文", percentage: 10 },
    ],
  };
  const t = specToBrandTokens(s);
  assert.deepEqual(t.map((x) => [x.name, x.value]), [["brand-1", "#041D47"], ["brand-2", "#FDF6E3"], ["brand-3", "#FF5A1F"], ["brand-4", "#333333"], ["primary", "var(--color-brand-1)"], ["accent", "var(--color-brand-3)"]], "占比降序、同占比保持原序、重复 hex 取先出现的、accent 指向 CTA 色");
  assert.equal(t[0]!.comment, "主色 · 标题");
  assert.equal(specToBrandTokens({ colors: [{ name: "a", hex: "#111111", usage: "", percentage: 100 }] }).some((x) => x.name === "accent"), false, "没有 CTA 色不出 accent");
  // 同名覆盖（连注释）、新 token 追加在 @theme 块末尾，其余原样；块后面的字体段不受影响
  const theme = "@theme {\n  --color-brand-1: #000000; /* 旧 */\n  --color-ink: #111111;\n}\n/* lpx-fonts:start */@font-face{font-family:'X'}/* lpx-fonts:end */";
  const r = themeWithSpec(theme, s);
  assert.equal(r.changed, true);
  assert.match(r.theme, /--color-brand-1: #041D47; \/\* 主色 · 标题 \*\/\n {2}--color-ink: #111111;/);
  assert.match(r.theme, /--color-accent: var\(--color-brand-3\);\n\}\n\/\* lpx-fonts:start \*\/@font-face\{font-family:'X'\}/);
  assert.doesNotMatch(r.theme, /旧/);
  // 注释里的 */、< > 去掉，不会提前结束注释或 style
  assert.doesNotMatch(themeWithSpec("@theme { }", { colors: [{ name: "a */ </style>", hex: "#123456", usage: "", percentage: 100 }] }).theme, /\*\/ <|<\/style/);
  // 表单外观：强调色 = CTA、背景 / 文字按角色、字体取正文
  assert.deepEqual(specToFormTheme({ ...s, fonts: [{ role: "标题", family: "Zen" }, { role: "正文", family: "Noto Sans JP" }] }), { accent: "#FF5A1F", background: "#FDF6E3", foreground: "#333333", fontFamily: "Noto Sans JP" });
  // 字体：Google 目录有的声明、字体库有的绑定、都没有的未命中；已声明的跳过
  assert.deepEqual(planFonts(["Noto Sans JP", "My Brand Font", "Inter", "Zen"], { google: (f) => (f === "Noto Sans JP" || f === "Zen" ? f : null), library: (f) => f === "My Brand Font", declared: ["zen"] }), { google: ["Noto Sans JP"], library: ["My Brand Font"], missed: ["Inter"] });
});

test("reapply idempotent", async () => {
  const s = { colors: [{ name: "主色", hex: "#0A3A8C", usage: "", percentage: 60 }, { name: "CTA", hex: "#FF5A1F", usage: "按钮", percentage: 40 }] };
  const once = themeWithSpec("@theme {\n  --color-surface: #ffffff;\n}", s);
  const twice = themeWithSpec(once.theme, s);
  assert.equal(twice.changed, false);
  assert.equal(twice.theme, once.theme);

  // 新建落地页（空白、不指定）用最近的一套：主题合上规范色、页面记着规范；再套一次不改草稿（幂等）
  const c = await app.request("/design-specs", "POST", { mode: "blank", name: "CICA" });
  const saved = await app.request(`/design-specs/${c.body.id}`, "PUT", { name: "CICA", data: { brandName: "CICA Lab", tone: "亲切", colors: s.colors, fonts: [{ role: "正文", family: "Noto Sans JP" }], logoRules: { donts: [] } }, expectedVersion: c.body.version });
  assert.equal(saved.status, 200);
  const list = await app.request("/design-specs");
  assert.equal(list.body.latestId, c.body.id, "最近改过的一套");
  const page = (await app.request("/landing-pages", "POST", { name: "页" })).body;
  assert.match(page.draft, /--color-brand-1: #0A3A8C;/);
  assert.match(page.draft, /--color-accent: var\(--color-brand-2\);/);
  assert.equal(page.settings.designSpecId, c.body.id);
  assert.equal(page.settings.designSpecVersion, saved.body.version);
  // 字体在服务端直接写进页面（Google 字体的链接 + 主题块字体段，格式与编辑器一致；server/fonts/declare.ts）
  assert.match(page.draft, /fonts\.googleapis\.com\/css2\?family=Noto\+Sans\+JP:wght@400;700&amp;display=swap/);
  assert.match(page.draft, /--font-noto-sans-jp: 'Noto Sans JP', [^;]+; \/\* google \*\//);
  assert.equal(page.settings.designSpecFontsPending, undefined, "不再有「字体待声明」");
  assert.equal(page.designSpec.stale, false);
  // 指定不用（照 Figma 还原）、带着源复制：不套
  const none = (await app.request("/landing-pages", "POST", { name: "不用", designSpecId: "none" })).body;
  assert.doesNotMatch(none.draft, /--color-brand-1/);
  assert.equal(none.settings.designSpecId, null);
  // 第一次套用：颜色已经一样，不写草稿、修订号不变（幂等）
  const a1 = await app.request(`/landing-pages/${page.id}/design-spec`, "POST", { specId: c.body.id, baseRev: page.draftRev });
  assert.equal(a1.status, 200, JSON.stringify(a1.body));
  assert.equal(a1.body.changed, false);
  assert.equal(a1.body.rev, page.draftRev);
  assert.deepEqual(a1.body.fonts, ["Noto Sans JP"]);

  // 规范改了：页面不自动改，提示「套用最新」
  const edited = await app.request(`/design-specs/${c.body.id}`, "PUT", { name: "CICA", data: { brandName: "CICA Lab", colors: [{ name: "主色", hex: "#112233", usage: "", percentage: 60 }, { name: "CTA", hex: "#FF5A1F", usage: "按钮", percentage: 40 }], fonts: [], logoRules: { donts: [] } }, expectedVersion: saved.body.version });
  const p2 = (await app.request(`/landing-pages/${page.id}`)).body;
  assert.match(p2.draft, /#0A3A8C/, "已有页面不自动改");
  assert.equal(p2.designSpec.stale, true);
  // 套用最新：一笔修订（可撤回），返回同一组 op 给编辑器；过期的修订号 409
  const staleRev = await app.request(`/landing-pages/${page.id}/design-spec`, "POST", { specId: c.body.id, baseRev: p2.draftRev - 1 });
  assert.equal(staleRev.status, 409);
  const a2 = await app.request(`/landing-pages/${page.id}/design-spec`, "POST", { specId: c.body.id, baseRev: p2.draftRev });
  assert.equal(a2.body.changed, true);
  assert.equal(a2.body.rev, p2.draftRev + 1);
  assert.equal(a2.body.ops.length, 1);
  assert.equal(a2.body.ops[0].id, "theme");
  assert.equal(a2.body.designSpec.stale, false);
  assert.equal(a2.body.designSpec.version, edited.body.version);
  const p3 = (await app.request(`/landing-pages/${page.id}`)).body;
  assert.match(p3.draft, /--color-brand-1: #112233;/);
  const again = await app.request(`/landing-pages/${page.id}/design-spec`, "POST", { specId: c.body.id, baseRev: p3.draftRev });
  assert.equal(again.body.changed, false, "重复套用不再改");
  assert.equal(again.body.rev, p3.draftRev);
  // 撤回这一笔：主题回到套用前
  const undo = await app.request(`/landing-pages/${page.id}/revisions/${a2.body.rev}/undo`, "POST", {});
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.match(undo.body.draft, /--color-brand-1: #0A3A8C;/);
  // Agent 读页面时带上规范摘要（语气、颜色）
  const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
  const boot = (await app.request("/bootstrap")).body;
  const read = await landingPageAdapter.read({ workspaceId: boot.workspace.id, userId: boot.user.id, role: "owner" }, page.id);
  const ds = (read.content as { designSpec?: { brandName: string; colors: string[] } }).designSpec!;
  assert.equal(ds.brandName, "CICA Lab");
  assert.match(ds.colors[0]!, /^#112233 60%/);
});

test("parse picks hex only from candidates", async () => {
  // 统计：页面与外链样式表里的颜色（rgb / white 归一、透明度低的不算）、字体、Logo 候选（绝对地址）
  const cand = extractCandidates(SITE_HTML, [SITE_CSS], `${siteBase}/`);
  const hexes = cand.colors.map((c) => c.hex);
  for (const h of ["#FDF6E3", "#2B2420", "#041D47", "#FF5A1F", "#0A3A8C", "#E8DDD3", "#FFFFFF", "#123456"]) assert.ok(hexes.includes(h), `候选里有 ${h}：${hexes.join(",")}`);
  assert.ok(!hexes.includes("#000000"), "透明度 0.1 的不算");
  assert.ok(hexes.indexOf("#FDF6E3") < hexes.indexOf("#E04A12"), "body 背景（大面）比悬停色权重高");
  assert.deepEqual(cand.fonts.map((f) => f.family).sort(), ["Noto Sans JP", "Zen Kaku Gothic New"]);
  assert.equal(cand.logos[0]!.url, `${siteBase}/img/logo.png`);
  assert.equal(cand.siteName, "CICA Lab");
  // 校验：hex 只能取自候选、占比重分到 100、字体只能取自候选、Logo 逐字取自候选、禁用最多 5 条
  const s = sanitizeParsed(GOOD(`${siteBase}/elsewhere.png`), { colors: hexes, fonts: cand.fonts.map((f) => f.family), logos: cand.logos.map((l) => l.url) }, "fallback");
  assert.deepEqual(s.fields.colors.map((c) => c.hex), ["#FDF6E3", "#041D47", "#FF5A1F", "#2B2420"]);
  assert.equal(s.fields.colors.reduce((a, c) => a + c.percentage, 0), 100);
  assert.deepEqual(s.fields.fonts.map((f) => f.family), ["Zen Kaku Gothic New", "Noto Sans JP"]);
  assert.equal(s.logoUrl, null, "不在候选里的 Logo 地址不要");
  assert.equal(s.fields.logoRules.donts.length, 5);
  assert.deepEqual(s.dropped, { colors: 1, fonts: 1 });

  // 整条路：新建（官网解析）→ 解析中 → worker 跑完 → 有内容、Logo 存成图片资产、能被选择器选到
  modelSays(GOOD(`${siteBase}/img/logo.png`));
  const c = await app.request("/design-specs", "POST", { mode: "url", url: `${siteBase}/moved` });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.status, "generating");
  // 解析中只锁这一条：不能存、不能再发起
  assert.equal((await app.request(`/design-specs/${c.body.id}`, "PUT", { name: "x", data: { brandName: "x", colors: [], fonts: [], logoRules: { donts: [] } }, expectedVersion: c.body.version })).body.code, "spec_parsing");
  assert.equal((await app.request(`/design-specs/${c.body.id}/parse`, "POST", {})).status, 409);
  await runJobs();
  const done = (await spec(c.body.id)).body;
  assert.equal(done.status, "generated", JSON.stringify(done));
  assert.deepEqual(done.colors.map((x: { hex: string }) => x.hex), ["#FDF6E3", "#041D47", "#FF5A1F", "#2B2420"]);
  assert.equal(done.colors.reduce((a: number, x: { percentage: number }) => a + x.percentage, 0), 100);
  assert.equal(done.brandName, "CICA Lab");
  assert.equal(done.sourceUrl, `${siteBase}/`, "跟随跳转后的地址");
  assert.ok(done.logoImageAssetId, "Logo 存成图片资产");
  assert.match(done.logoUrl, /^\/api\/files\/artifact_/);
  assert.equal(done.tone, GOOD("").tone);
  assert.ok(done.version >= 1, "解析完成存了一版");
  const prompt = String((seen[0]!.user as { type: string; text?: string }[])[0]!.text);
  assert.match(prompt, /<page-colors>[\s\S]*#FDF6E3/);
  assert.match(prompt, /<logo-candidates>[\s\S]*img\/logo\.png/);
  assert.match(seen[0]!.system, /MUST come from <page-colors>/);
  // 网站图标默认取它的 Logo
  const page = (await app.request("/landing-pages", "POST", { name: "图标", designSpecId: c.body.id })).body;
  assert.equal(page.defaultFaviconUrl, done.logoUrl);
});

test("parse failure retry", async () => {
  // 模型回的东西读不了 → 失败，原因写进状态；规范还在
  modelSays(() => new Error("upstream 500"));
  const c = await app.request("/design-specs", "POST", { mode: "url", url: `${siteBase}/` });
  await runJobs();
  const failed = (await spec(c.body.id)).body;
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /upstream 500/);
  // 打不开的网址：说明原因
  siteUp = false;
  const r1 = await app.request(`/design-specs/${c.body.id}/parse`, "POST", {});
  assert.equal(r1.status, 202);
  await runJobs();
  assert.match((await spec(c.body.id)).body.error, /没能打开这个网址/);
  siteUp = true;
  // 重新解析成功
  modelSays(GOOD(`${siteBase}/img/logo.png`));
  const r2 = await app.request(`/design-specs/${c.body.id}/parse`, "POST", {});
  assert.equal(r2.body.status, "generating");
  await runJobs();
  const ok = (await spec(c.body.id)).body;
  assert.equal(ok.status, "generated");
  assert.equal(ok.error, null);
  assert.equal(ok.colors.length, 4);
  // 模型给的颜色全不在页面里：失败，不写进去
  modelSays({ ...GOOD(""), colors: [{ name: "x", hex: "#ABCDEF", usage: "", percentage: 100 }] });
  await app.request(`/design-specs/${c.body.id}/parse`, "POST", {});
  await runJobs();
  const bad = (await spec(c.body.id)).body;
  assert.equal(bad.status, "failed");
  assert.equal(bad.colors.length, 4, "之前的内容还在");
  // 没有样式的页面不调模型直接失败；没有来源的不能重新解析
  const blank = await app.request("/design-specs", "POST", { mode: "blank" });
  assert.equal((await app.request(`/design-specs/${blank.body.id}/parse`, "POST", {})).body.code, "spec_no_source");
  // 中断（任务不在了）的解析读的时候当失败
  const { writeStatus } = await import("../server/design-spec/parse.ts");
  const { repo } = await import("../server/db/data-source.ts");
  const { AssetDesignSpecs, Assets } = await import("../server/db/entities.ts");
  const boot = (await app.request("/bootstrap")).body;
  await writeStatus(boot.workspace.id, blank.body.id, "generating", null);
  const a = await repo(Assets).findOneBy({ id: blank.body.id });
  await repo(AssetDesignSpecs).update({ id: a!.locatorId! }, { updatedAt: Date.now() - 60_000 });
  const orphan = (await spec(blank.body.id)).body;
  assert.equal(orphan.status, "failed");
  assert.match(orphan.error, /解析中断了/);
});

test("brand manual (pdf text + images) parse keeps hex from text", async () => {
  modelSays({ ...GOOD(""), colors: [{ name: "主色", hex: "#0A3A8C", usage: "", percentage: 70 }, { name: "编的", hex: "#ABCDEF", usage: "", percentage: 30 }], fonts: [{ role: "正文", family: "手册里写的字体" }] });
  const c = await app.request("/design-specs", "POST", { mode: "file", fileName: "brand.pdf", text: "主色 #0A3A8C\n辅色 #fdf6e3", imageAssetIds: [] });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  await runJobs();
  const done = (await spec(c.body.id)).body;
  assert.equal(done.status, "generated", JSON.stringify(done));
  assert.deepEqual(done.colors.map((x: { hex: string; percentage: number }) => [x.hex, x.percentage]), [["#0A3A8C", 100]], "手册写了色值时只取这些");
  assert.deepEqual(done.fonts.map((f: { family: string }) => f.family), ["手册里写的字体"]);
  assert.equal(done.source.kind, "file");
  assert.match(done.source.textSha, /^[a-f0-9]{64}$/);
});

test("new landing page build session remembers the chosen spec", async () => {
  const list = (await app.request("/design-specs")).body as { specs: { id: string; status: string; brandName: string }[] };
  const chosen = list.specs.find((s) => s.status === "generated" && s.brandName)!;
  const s = await app.request("/sessions", "POST", { build: { kind: "landing_page", designSpecId: chosen.id } });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal(s.body.build.designSpecId, chosen.id);
  const { readSessionBuild } = await import("../server/engine/build-modes.ts");
  const boot = (await app.request("/bootstrap")).body;
  assert.equal((await readSessionBuild(boot.workspace.id, s.body.id))?.designSpecId, chosen.id);
  // 照 Figma 还原：不用规范
  const none = await app.request("/sessions", "POST", { build: { kind: "landing_page", designSpecId: "none" } });
  assert.equal(none.body.build.designSpecId, "none");
  assert.equal((await app.request("/sessions", "POST", { build: { kind: "landing_page", designSpecId: "../x" } })).status, 400);
  // module_create 走的适配器：用会话里选的那套，结果带给 AI 的摘要（语气、颜色）
  const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
  const ctx = { workspaceId: boot.workspace.id, userId: boot.user.id, role: "owner" as const };
  const r = await landingPageAdapter.create(ctx, { name: "AI 建的页", designSpecId: chosen.id });
  assert.equal((r.designSpec as { id: string }).id, chosen.id);
  assert.ok(Array.isArray((r.designSpec as { colors: string[] }).colors));
  assert.equal((await app.request(`/landing-pages/${r.id}`)).body.settings.designSpecId, chosen.id);
  // Agent 能按工作空间资产读设计规范
  const { readReference } = await import("../server/engine/references.ts");
  const out = (await readReference(ctx, s.body.id, chosen.id, 0, { access: "workspace" } as never)) as { text?: string };
  assert.match(String(out.text ?? JSON.stringify(out)), /brandName/);
});

test("stats stay within budget on big pages (3000 rules x 3000 elements)", () => {
  const html = `<!doctype html><html><head><style>${Array.from({ length: 200 }, (_, i) => `.in${i} p { color: #10${String(i % 100).padStart(2, "0")}20 }`).join("")}</style></head><body>${Array.from({ length: 3000 }, (_, i) => `<div class="c${i} x"><section><p><span>t</span></p></section></div>`).join("")}</body></html>`;
  const css = Array.from({ length: 3000 }, (_, i) => `div.c${i} section > p span, .x .c${i} p, body div:not(.c${i}) span { color: #${(i % 4096).toString(16).padStart(3, "0")}; background: #FDF6E3 }`).join("\n");
  const t0 = Date.now();
  const c = extractCandidates(html, [css], "https://x.test/");
  const ms = Date.now() - t0;
  assert.ok(ms < 2000, `统计用了 ${ms}ms`);
  assert.ok(c.colors.length > 0);
  assert.equal(c.colors[0]!.hex, "#FDF6E3", "背景色权重最大");
});

test("accent re-points to brand-1 when the new spec has no CTA color", () => {
  const withCta = { colors: [{ name: "主色", hex: "#111111", usage: "", percentage: 60 }, { name: "CTA", hex: "#FF5A1F", usage: "按钮", percentage: 40 }] };
  const first = themeWithSpec("@theme { }", withCta).theme;
  assert.match(first, /--color-accent: var\(--color-brand-2\);/);
  const noCta = { colors: [{ name: "主色", hex: "#222222", usage: "", percentage: 70 }, { name: "辅色", hex: "#333333", usage: "", percentage: 30 }] };
  const next = themeWithSpec(first, noCta).theme;
  assert.match(next, /--color-accent: var\(--color-brand-1\);/, "原来指向 brand-N 的 accent 改指 brand-1");
  // 用户自己写的 accent 不动
  assert.match(themeWithSpec("@theme {\n  --color-accent: #ABCDEF;\n}", noCta).theme, /--color-accent: #ABCDEF;/);
  assert.equal(themeWithSpec(next, noCta).changed, false, "幂等");
});

test("module_create still works when the chosen spec is gone", async () => {
  const c = await app.request("/design-specs", "POST", { mode: "blank", name: "要删的" });
  await app.request(`/design-specs/${c.body.id}`, "PUT", { name: "要删的", data: { brandName: "Gone", colors: [{ hex: "#123456", percentage: 100 }], fonts: [], logoRules: { donts: [] } }, expectedVersion: c.body.version });
  assert.equal((await app.request(`/assets/${c.body.id}`, "DELETE")).status < 300, true);
  const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
  const boot = (await app.request("/bootstrap")).body;
  const r = await landingPageAdapter.create({ workspaceId: boot.workspace.id, userId: boot.user.id, role: "owner" }, { name: "规范没了", designSpecId: c.body.id });
  assert.ok(r.id);
  assert.equal((r.designSpec as { unavailable?: boolean }).unavailable, true);
  const rec = (await app.request(`/landing-pages/${r.id}`)).body;
  assert.equal(rec.settings.designSpecId, null);
});

test("new page with spec writes fonts server side; publish preview reminds unresolved fonts", async () => {
  const c = await app.request("/design-specs", "POST", { mode: "blank", name: "带字体" });
  await app.request(`/design-specs/${c.body.id}`, "PUT", { name: "带字体", data: { brandName: "F", colors: [{ hex: "#123456", percentage: 100 }], fonts: [{ role: "正文", family: "Noto Sans JP" }, { role: "标题", family: "No Such Font 123" }], logoRules: { donts: [] } }, expectedVersion: c.body.version });
  const page = (await app.request("/landing-pages", "POST", { name: "字体", designSpecId: c.body.id })).body;
  assert.match(page.draft, /family=Noto\+Sans\+JP/);
  assert.doesNotMatch(page.draft, /No Such Font/);
  const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
  const boot = (await app.request("/bootstrap")).body;
  const ctx = { workspaceId: boot.workspace.id, userId: boot.user.id, role: "owner" as const };
  // 规范字体都写进去了：发布确认卡不提醒
  const pv = await landingPageAdapter.publishPreview(ctx, page.id, "publish");
  assert.ok(!pv.summary.some((s: string) => /字体没有加载/.test(s)), JSON.stringify(pv.summary));
  // 页面里引用了却没加载的字体：提醒一句，不挡发布
  // 主题块字体段之外加一个没加载的字体 token（AI 自己写的那种）
  const body = page.draft.replace("</style>", "@theme { --font-heading: 'No Such Font 123', serif; }</style>").replace('class="min-h-[120px]"', 'class="min-h-[120px] font-heading"');
  assert.equal((await app.request(`/landing-pages/${page.id}/draft`, "PUT", { baseRev: page.draftRev, source: body })).status, 200);
  const pv2 = await landingPageAdapter.publishPreview(ctx, page.id, "publish");
  assert.ok(pv2.summary.some((s: string) => /字体没有加载.*No Such Font 123/.test(s)), JSON.stringify(pv2.summary));
  assert.ok(!pv2.blocking.some((s: string) => /字体/.test(s)), "不挡发布");
});

test("stats budget branch: 4000 elements x 15000 rules", () => {
  const html = `<!doctype html><html><body>${Array.from({ length: 4000 }, (_, i) => `<div class="d${i}"><p>t</p></div>`).join("")}</body></html>`;
  const css = Array.from({ length: 15000 }, (_, i) => `body div.d${i % 4000} p:not(.q${i}), section .s${i} span { color: #${(i % 4096).toString(16).padStart(3, "0")}; background: #FDF6E3 }`).join("\n");
  const t0 = Date.now();
  const c = extractCandidates(html, [css.slice(0, 1_400_000)], "https://x.test/");
  const ms = Date.now() - t0;
  assert.ok(ms < 2500, `统计用了 ${ms}ms`);
  assert.equal(c.colors[0]!.hex, "#FDF6E3");
});

test("model images are read with a byte cap even without content-length", async () => {
  const { imagePart, MODEL_IMAGE_MAX } = await import("../server/design-spec/parse.ts");
  let sent = 0;
  const big = createServer((_req, res) => {
    // 分块传输、不给长度：一直灌到超过上限
    res.writeHead(200, { "content-type": "image/png", "transfer-encoding": "chunked" });
    res.write(PNG);
    const chunk = Buffer.alloc(256 * 1024, 1);
    const pump = () => {
      while (sent < MODEL_IMAGE_MAX * 3) {
        sent += chunk.length;
        if (!res.write(chunk)) return void res.once("drain", pump);
      }
      res.end();
    };
    pump();
  });
  await new Promise<void>((r) => big.listen(0, "127.0.0.1", r));
  try {
    const out = await imagePart(`http://127.0.0.1:${(big.address() as any).port}/huge.png`);
    assert.equal(out, null, "超过上限的图不给模型");
    assert.ok(sent < MODEL_IMAGE_MAX * 3, `读到上限就中止连接（已发 ${sent}）`);
    const small = createServer((_req, res) => void res.writeHead(200, { "content-type": "image/png" }).end(PNG));
    await new Promise<void>((r) => small.listen(0, "127.0.0.1", r));
    const ok = await imagePart(`http://127.0.0.1:${(small.address() as any).port}/ok.png`);
    assert.equal(ok?.type, "image");
    await new Promise<void>((r) => small.close(() => r()));
  } finally {
    big.closeAllConnections?.();
    await new Promise<void>((r) => big.close(() => r()));
  }
});
