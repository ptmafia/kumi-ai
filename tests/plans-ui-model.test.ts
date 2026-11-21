// 企划界面的纯函数（src/features/plans/model.ts）：新建页的句子拼装、文案三区状态机、查证来源环形图、候选逐栏对照、改一个字段。
import test from "node:test";
import assert from "node:assert/strict";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const M = await import("../src/features/plans/model.ts");
const { normalizeMessaging } = await import("../shared/plans/schema.ts");

test("槽位句子拼装：没填的槽连引导词一起略去；带备注；广告起点没图整句不发；补充说明另起一段", () => {
  const ready = M.startDef("ready")!;
  const s = M.composeKickoff({ start: ready, hasFiles: false, picks: { lpType: [{ key: "long-form", title: "长页 LP" }], product: [{ key: "p", title: "CICA 精华", note: "只看成分" }], goal: [] } });
  assert.equal(s, "这次要做一个长页 LP，主推CICA 精华（只看成分），帮我把这份企划想清楚。");
  // 第一段没填：后面那段的引导标点不留在句首
  const s2 = M.composeKickoff({ start: ready, hasFiles: false, picks: { audience: [{ key: "a", title: "敏感肌" }, { key: "b", title: "上班族" }] } });
  assert.equal(s2, "面向敏感肌、上班族，帮我把这份企划想清楚。");
  const ad = M.startDef("ad")!;
  assert.equal(M.composeKickoff({ start: ad, hasFiles: false, picks: { product: [{ key: "p", title: "X" }] }, notes: "不要比价" }), "不要比价", "没附件时那句不发，只剩补充说明");
  assert.equal(M.composeKickoff({ start: ad, hasFiles: true, picks: { product: [{ key: "p", title: "X" }] } }), "我上传了在投广告的截图（见附件），主推X。请先看懂这张广告在承诺什么，再做一份能接住它的企划。");
  assert.equal(M.composeKickoff({ start: null, hasFiles: false, picks: {}, notes: "  想做个问卷页 " }), "想做个问卷页");
  assert.equal(M.composeKickoff({ start: null, hasFiles: false, picks: {} }), "");
  // 附件要求
  assert.equal(M.filesSatisfied(ad, [{ mimeType: "application/pdf" }]), false);
  assert.equal(M.filesSatisfied(ad, [{ mimeType: "image/png" }]), true);
  assert.equal(M.filesSatisfied(M.startDef("draft"), []), false);
  assert.equal(M.filesSatisfied(M.startDef("draft"), [{ mimeType: "application/pdf" }]), true);
  assert.equal(M.filesSatisfied(ready, []), true);
});

test("文案三区状态机：星 = 核心并采用；对勾 / 叉再点退回候选；核心不能直接改；三区编号跟生成顺序、核心排采用区第一", () => {
  const m = normalizeMessaging({ copies: [1, 2, 3, 4].map((i) => ({ id: `c${i}`, text: `文案${i}`, use: i % 2 ? "hook" : "trust" })), coreCopyId: "c1" });
  // 核心不能直接改成避免 / 候选
  assert.equal(M.reduceCopy(m, { id: "c1", to: "avoided" }), m);
  let x = M.reduceCopy(m, { id: "c2", to: "adopted" });
  assert.equal(x.copies[1]!.status, "adopted");
  // 已在采用区再按对勾 = 退回候选
  assert.equal(M.toggleTarget("adopted", "adopted"), "candidate");
  assert.equal(M.toggleTarget("candidate", "avoided"), "avoided");
  x = M.reduceCopy(x, { id: "c2", to: M.toggleTarget("adopted", "adopted") });
  assert.equal(x.copies[1]!.status, "candidate");
  x = M.reduceCopy(x, { id: "c3", to: "avoided" });
  x = M.reduceCopy(x, { id: "c4", to: "core" });
  assert.equal(x.coreCopyId, "c4");
  assert.equal(x.copies[3]!.status, "adopted");
  const z = M.copyZones(x, null);
  assert.deepEqual(z.adopted.map((i) => i.no), [4], "c1 原来是核心但状态是候选：星给了 c4 后回到候选");
  assert.deepEqual(z.candidate.map((i) => i.no), [1, 2]);
  assert.deepEqual(z.avoided.map((i) => i.no), [3]);
  // 按用途筛：只隐藏、不改号
  assert.deepEqual(M.copyZones(x, "trust").candidate.map((i) => i.no), [2]);
  assert.equal(M.copyUseCounts(x.copies).hook, 2);
  // 不认识的 id 原样返回
  assert.equal(M.reduceCopy(x, { id: "nope", to: "adopted" }), x);
});

test("来源构成环形图：按比例分段、接着上一段，比例为 0 的不画；读屏说明列出百分比", () => {
  const arcs = M.ringArcs({ "user-material": 0.5, research: 0, "earlier-step": 0.25, inference: 0.25 }, 100);
  assert.deepEqual(
    arcs.map((a) => [a.kind, a.dash, a.offset]),
    [
      ["user-material", 50, 0],
      ["earlier-step", 25, 50],
      ["inference", 25, 75],
    ],
  );
  assert.ok(arcs.every((a) => a.color.startsWith("var(--")), "只用 tokens");
  assert.equal(M.ringLabel({ "user-material": 0.6, research: 0, "earlier-step": 0, inference: 0.4 }), "来自你提供的资料 60%、AI 推断（没有出处） 40%");
});

test("候选逐栏对照：改了、加了、删了的栏都标出来；完全一样是空；同名要点按序号区分", () => {
  const before = { title: "上班族", rows: [{ key: "situation", bullet: "", details: "早上赶时间" }, { key: "worries", bullet: "", details: "怕刺激" }, { bullet: "其他", details: "a" }] };
  assert.deepEqual(M.fieldChanges(before, JSON.parse(JSON.stringify(before))), []);
  const after = { title: "上班族", rows: [{ key: "situation", bullet: "", details: "早上 10 分钟出门" }, { key: "habit", bullet: "", details: "只用凡士林" }, { bullet: "其他", details: "a" }, { bullet: "其他", details: "b" }] };
  assert.deepEqual(M.fieldChanges(before, after).sort(), ["#其他~1", "habit", "situation", "worries"].sort());
  assert.deepEqual(M.fieldChanges({ title: "A", summary: "x", rows: [] }, { title: "B", summary: "x", rows: [] }), ["title"]);
  assert.deepEqual(M.fieldChanges(null, after), [], "新增的卡整张就是新增，不逐栏标");
  // 画像栏按 JTBD 顺序排
  assert.deepEqual(M.orderedRows([{ key: "habit", bullet: "", details: "" }, { key: "situation", bullet: "", details: "" }], "persona").map((r) => r.key), ["situation", "habit"]);
});

test("改一个字段：按 JSON 指针不可变地写；路径不存在就原样返回；缺项按 code 出文案", () => {
  const m = { personas: [{ name: "A", analysis: [{ bullet: "x", details: "old" }] }] };
  const keys = M.pointerKeys("/messaging/personas/0/analysis/0/details").slice(1);
  const next = M.setAt(m, keys, "new");
  assert.equal(next.personas[0]!.analysis[0]!.details, "new");
  assert.equal(m.personas[0]!.analysis[0]!.details, "old", "原对象不变");
  assert.equal(M.setAt(m, ["personas", "5", "name"], "z"), m);
  assert.equal(M.setAt(m, ["nope", "x"], "z"), m);
  assert.equal(M.gapText({ code: "card_slots", target: "product" }), "「商品」还有栏没写");
  assert.equal(M.gapText({ code: "persona_slots", target: "上班族" }), "画像「上班族」还有栏没写");
});

test("撤回 / 重做沿修订链：连按撤回一笔一笔往回，不会撤了又恢复；重做把撤掉的拿回来；有新改动后不能重做", () => {
  // 1、2、3 是普通改动（新的在前）
  let revs: { rev: number; restoredFrom: number | null }[] = [3, 2, 1].map((rev) => ({ rev, restoredFrom: null }));
  const push = (restoredFrom: number | null) => (revs = [{ rev: revs[0]!.rev + 1, restoredFrom }, ...revs]);
  assert.deepEqual(M.undoTargets(revs), { undo: 3, redo: null });
  push(3); // 撤回 3 → 4
  assert.deepEqual(M.undoTargets(revs), { undo: 2, redo: 4 });
  push(2); // 再撤回 2 → 5（以前的实现会撤掉 4，把 3 又恢复回来）
  assert.deepEqual(M.undoTargets(revs), { undo: 1, redo: 5 });
  push(5); // 重做：回到 5 之前 → 2 回来（6）
  assert.deepEqual(M.undoTargets(revs), { undo: 2, redo: 4 }, "重做后撤回的是 2，还能再重做 3");
  push(4); // 再重做 → 3 回来（7）
  assert.deepEqual(M.undoTargets(revs), { undo: 3, redo: null });
  push(3); // 撤回 3（8）
  push(null); // 新的改动（9）：不能重做了
  assert.deepEqual(M.undoTargets(revs), { undo: 9, redo: null });
  assert.deepEqual(M.undoTargets([]), { undo: null, redo: null });
});

test("有画像却没有文案：完整性校验报 copies_missing（真实模型首轮漏写 03 价值主张）", async () => {
  const { messagingGaps } = await import("../shared/plans/completeness.ts");
  const m = normalizeMessaging({ personas: [{ name: "A", analysis: [{ key: "situation", bullet: "x", details: "y" }] }] });
  assert.ok(messagingGaps(m).some((g) => g.code === "copies_missing"));
  const withCopy = normalizeMessaging({ ...m, copies: [{ id: "c1", text: "文案", status: "candidate" }] });
  assert.ok(!messagingGaps(withCopy).some((g) => g.code === "copies_missing"));
  assert.ok(!messagingGaps(normalizeMessaging({})).some((g) => g.code === "copies_missing"), "还没有画像时只报没有画像");
  const allAvoided = normalizeMessaging({ ...m, copies: [{ id: "c1", text: "文案", status: "avoided" }] });
  assert.deepEqual(messagingGaps(allAvoided).filter((g) => g.code.startsWith("copies_")).map((g) => g.code), ["copies_all_avoided"], "全部避免时说清是没有可用的");
  assert.equal(M.gapText({ code: "copies_all_avoided" }), "没有可用的文案（全部标了避免）");
  assert.equal(M.gapText({ code: "copies_missing" }), "还没有价值主张文案");
  assert.equal(M.gapText({ code: "something_new" }), "还有内容没写全");
});

// ── Task 10：构成、线框、导出 ──────────────────────────────────────────

const OM = await import("../src/features/plans/outlineModel.ts");
const EM = await import("../src/features/plans/exportModel.ts");
const WM = await import("../src/features/plans/wireframeModel.ts");
const { normalizeOutline, normalizeDraft } = await import("../shared/plans/schema.ts");
const { diffItems } = await import("../shared/plans/ops.ts");
const { JSDOM } = await import("jsdom");
const parser = new new JSDOM("").window.DOMParser();
const sec = (name: string, extra: Record<string, unknown> = {}) => ({ name, purpose: "product", bullets: [{ bullet: "b", details: "d" }], copy: { headline: `${name}标题`, description: `${name}正文` }, ...extra });

test("差异审阅：对照带按提案顺序排、删掉的留在原位；逐项接受 / 拒绝的结果以现在的定稿为基线", () => {
  const def = normalizeOutline({ storyline: "旧假设", audience: [{ name: "新客", analysis: [{ bullet: "来源", details: "信息流" }] }], sections: [sec("首屏"), sec("痛点"), sec("价格"), sec("收尾")] });
  const cand = normalizeOutline({ storyline: "新假设", audience: [{ name: "新客", analysis: [{ bullet: "来源", details: "搜索" }] }], sections: [sec("首屏"), sec("证据"), sec("痛点", { copy: { headline: "新痛点", description: "x" } }), sec("收尾")] });
  const items = diffItems("outline", def, cand);
  const rows = OM.reviewRows(def, cand, items);
  assert.deepEqual(
    rows.map((r) => (r.kind === "same" ? `=${r.section.name}` : r.kind === "insert" ? `+${r.after.name}` : r.kind === "delete" ? `-${r.before.name}` : r.kind === "replace" ? `~${r.after.name}` : r.kind)),
    ["storyline", "audience", "=首屏", "+证据", "~痛点", "-价格", "=收尾"],
  );
  // 全部接受 = 提案本身
  assert.deepEqual(OM.reviewResult(def, cand, items.map((i) => i.id)), cand);
  // 只接受「新增证据」与「删掉价格」：诉求假设、受众分析、痛点保持定稿
  const part = OM.reviewResult(def, cand, ["section:证据", "section:价格"]);
  assert.equal(part.storyline, "旧假设");
  assert.equal(part.audience[0]!.analysis[0]!.details, "信息流");
  assert.deepEqual(part.sections.map((s) => s.name), ["首屏", "证据", "痛点", "收尾"]);
  assert.equal(part.sections[2]!.copy.headline, "痛点标题", "拒绝的修改不换上");
  // 全部拒绝 = 定稿不动
  assert.deepEqual(OM.reviewResult(def, cand, []), def);
});

test("页面偏好：自定义没写不能保存；旧组合归到三种标题 / 按钮形式；摘要一行", () => {
  const p = OM.withPrefDefaults({ headings: ["eyebrow", "theme"], cta: "short" });
  assert.deepEqual(p.headings, ["theme"]);
  assert.equal(p.cta, "shortWithNote", "界面不再列的「只有短按钮」归到短按钮 + 说明");
  assert.equal(OM.headingModeOf(p), "theme");
  assert.equal(OM.prefsMissingCustom({ ...p, cta: "custom" }, "theme"), "cta");
  assert.equal(OM.prefsMissingCustom({ ...p, cta: "custom", ctaCustom: "  " }, "theme"), "cta");
  assert.equal(OM.prefsMissingCustom(p, "custom"), "headings");
  assert.equal(OM.prefsMissingCustom({ ...p, headingsCustom: "上方一行讲好处" }, "custom"), null);
  const saved = OM.finalizePrefs({ ...p, headingsCustom: "上方一行讲好处", cta: "sentence", ctaCustom: "残留" }, "custom");
  assert.equal(saved.headingsCustom, "上方一行讲好处");
  assert.equal(saved.ctaCustom, undefined, "没选自定义按钮时不留它的文字");
  assert.equal(OM.headingModeOf(saved), "custom");
  assert.equal(OM.summarizePreferences(OM.withPrefDefaults(null)), "标准长度的页、文案偏少、句子偏短、培育与销售均衡、区块主题、短按钮 + 下方说明");
});

test("看板重排：拖拽、上下移、键盘都用同一个挪位置；越界不动；新区块名字唯一", () => {
  assert.deepEqual(OM.moveSection(["a", "b", "c", "d"], 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(OM.moveSection(["a", "b", "c", "d"], 3, 0), ["d", "a", "b", "c"]);
  assert.deepEqual(OM.moveSection(["a", "b"], 0, 5), ["a", "b"]);
  assert.deepEqual(OM.moveSection(["a", "b"], 1, 1), ["a", "b"]);
  assert.equal(OM.uniqueSectionName([{ name: "新区块" }, { name: "新区块 2" }], "新区块"), "新区块 3");
  assert.equal(OM.uniqueSectionName([], "新区块"), "新区块");
});

test("CSV 导出：带 BOM、CRLF；逗号 / 引号 / 换行加引号，公式前缀变字面量；构成与诉求两份的版式", () => {
  assert.equal(EM.csvCell('他说"好",然后\n走了'), '"他说""好"",然后\n走了"');
  assert.equal(EM.csvCell("=SUM(A1)"), "'=SUM(A1)");
  assert.equal(EM.csvCell("-10%"), "'-10%");
  assert.equal(EM.csvCell("普通"), "普通");
  const file = EM.csvFile([["a", "b"], ["c"]]);
  assert.ok(file.startsWith("﻿"), "带 BOM，Excel 才按 UTF-8 打开中日文");
  assert.equal(file.slice(1), "a,b\r\nc");
  assert.equal(EM.exportFileName('企划/秋季:投放?', "构成", "csv"), "企划 秋季 投放 构成.csv");
  const d = normalizeDraft({
    messaging: { personas: [{ name: "敏感肌", analysis: [{ key: "situation", bullet: "x", details: "通勤" }] }], copies: [{ id: "c1", text: "核心句", subhead: "副标", status: "adopted", use: "hook" }, { id: "c2", text: "避开", status: "avoided" }], coreCopyId: "c1", axes: [{ bullet: "不刺激", details: "d" }] },
    outline: { storyline: "假设", audience: [{ name: "新客", analysis: [{ bullet: "来源", details: "信息流" }] }], sections: [{ name: "首屏", purpose: "first-view", bullets: [{ bullet: "要传达的内容", point: "结论", details: "细节" }], copy: { headline: "7 日で", description: "正文, 带逗号", cta: "まずは" } }] },
  });
  const o = EM.outlineCsvRows(d, "秋季");
  assert.deepEqual(o[0], ["页面构成", "秋季"]);
  assert.ok(o.some((r) => r[0] === "核心价值主张" && r[1] === "核心句"));
  assert.ok(o.some((r) => r[0] === "诉求假设" && r[1] === "假设"));
  const head = o.find((r) => r[0] === "序号")!;
  assert.deepEqual(head.slice(0, 9), ["序号", "区块名", "角色", "眉标", "标题", "主张句", "正文", "按钮", "按钮下方说明"]);
  assert.equal(head[9], "要传达的内容");
  const row = o[o.length - 1]!;
  assert.deepEqual(row.slice(0, 3), ["1", "首屏", "首屏"]);
  assert.equal(row[9], "结论\n细节");
  const m = EM.messagingCsvRows(d, "秋季");
  assert.deepEqual(m[0], ["诉求设计", "秋季"]);
  const parts = m.filter((r) => /^0[123] /.test(r[0] ?? "")).map((r) => r[0]);
  assert.deepEqual(parts, ["01 前提信息", "02 策略分析", "03 价值主张"]);
  const copies = m.filter((r) => r[1] === "核心" || r[1] === "避免");
  assert.deepEqual(copies.map((r) => r[3]), ["核心句", "避开"], "采用（核心第一）→ 候选 → 避免");
});

test("线框画布：按路径改字 / 换图 / 删除，块根不能删；点到的元素归类；图位比例；帧消息只认对的形状", () => {
  const html = `<section data-pt-type="section" class="py-10"><div data-pt-type="container"><h2 data-pt-type="text" class="text-ink">旧<strong>标题</strong></h2><img data-pt-type="media" data-pt-placeholder data-pt-image-prompt="角色：实拍" src="" alt="图" class="w-full aspect-4/3"><button data-pt-type="button">买</button></div></section>`;
  assert.equal(WM.inspect(html, [0, 0], parser)!.kind, "text");
  assert.equal(WM.inspect(html, [0, 0], parser)!.text, "旧标题");
  const img = WM.inspect(html, [0, 1], parser)!;
  assert.deepEqual([img.kind, img.prompt, img.aspect, img.placeholder], ["image", "角色：实拍", "4:3", true]);
  assert.equal(WM.inspect(html, [0], parser)!.kind, "block");
  assert.equal(WM.inspect(html, [], parser)!.kind, "block");
  assert.equal(WM.inspect(html, [9], parser), null);
  const t1 = WM.setText(html, [0, 0], "新标题\n第二行", parser)!;
  assert.match(t1, /<h2 data-pt-type="text" class="text-ink">新标题<br>第二行<\/h2>/);
  assert.equal(WM.setText(html, [0, 1], "x", parser), null, "图片不能改字");
  const i1 = WM.setImage(html, [0, 1], { url: "/api/files/img_1/" + "a".repeat(64) + ".png", alt: "新图" }, parser)!;
  assert.doesNotMatch(i1, /data-pt-placeholder/);
  assert.match(i1, /data-pt-image-prompt="角色：实拍"/, "图位提示词留着");
  assert.match(i1, /alt="新图"/);
  const r1 = WM.removeAt(html, [0, 2], parser)!;
  assert.doesNotMatch(r1, /<button/);
  assert.equal(WM.removeAt(html, [], parser), null, "块根不能删（区块的增删在构成里）");
  assert.equal(WM.aspectOfClass("w-full aspect-video"), "16:9");
  assert.equal(WM.aspectOfClass("aspect-3/4"), "3:4");
  assert.equal(WM.aspectOfClass("w-full"), null);
  assert.ok(WM.frameMessage({ kumiWf: "f", type: "pick", path: [0, 1], rect: { x: 1, y: 2, w: 3, h: 4 } }));
  assert.equal(WM.frameMessage({ kumiWf: "f", type: "pick", path: [-1], rect: { x: 1, y: 2, w: 3, h: 4 } }), null);
  assert.equal(WM.frameMessage({ type: "height", h: 10 }), null);
  assert.ok(WM.frameMessage({ kumiWf: "f", type: "undo" }));
  const doc = WM.frameDocument({ html, css: ".x{}", canvasCss: ".y{}", frame: "f1", lang: "ja", bodyClass: "font-sans" });
  assert.match(doc, /<html lang="ja">/);
  assert.match(doc, /"f1"/);
  assert.doesNotMatch(doc, /allow-same-origin/);
});

// ── Task 10 评审修复 ──────────────────────────────────────────────────

test("线框帧：编译样式里的任意值不能提前结束 <style>（core 校验能过的 content-['</style><script>…']）", async () => {
  const W = await import("../server/plans/wireframe.ts");
  const evil = `<section data-pt-type="section" class="py-4"><p data-pt-type="text" class="content-['</style><script>parent.postMessage(1,'*')</script>']">x</p></section>`;
  const c = W.checkWireframeSection(evil);
  assert.deepEqual(c.issues, [], "这个 class 本身能过 core 校验，所以只能在拼帧时转义");
  const r = await W.renderWireframe([{ html: c.html }], []);
  assert.match(r.css, /<\/style><script>/, "编译样式里原样带着它");
  const doc = WM.frameDocument({ html: c.html, css: r.css, canvasCss: W.WF_CANVAS_CSS + "</style><script>x()</script>", frame: "f", lang: "zh", bodyClass: W.WF_BODY_CLASS });
  // 浏览器怎么解析就怎么数：只有两段样式、一段桥接脚本（class 属性里的那串只是属性值）
  const parsed = new JSDOM(doc).window.document;
  assert.equal(parsed.querySelectorAll("style").length, 2);
  assert.equal(parsed.querySelectorAll("script").length, 1, "只有桥接脚本一段");
  assert.match(parsed.querySelectorAll("style")[0]!.textContent ?? "", /<\\\/style><script>/, "转义后留在样式里");
  assert.doesNotMatch(r.document, /<\/style><script>parent/i, "导出的单文件由 core 转义");
});

test("线框改字：<br> 读成换行；图标等不带字的子元素保留；带字的强调会去掉并标 lossy", () => {
  const br = `<section data-pt-type="section"><p data-pt-type="text">第一行<br>第二行</p></section>`;
  const a = WM.inspect(br, [0], parser)!;
  assert.equal(a.text, "第一行\n第二行");
  assert.equal(a.lossy, false);
  assert.match(WM.setText(br, [0], "新一\n新二", parser)!, /<p data-pt-type="text">新一<br>新二<\/p>/);
  const span = `<section data-pt-type="section"><p data-pt-type="text">先<strong>加粗</strong>后</p></section>`;
  const b = WM.inspect(span, [0], parser)!;
  assert.equal(b.text, "先加粗后");
  assert.equal(b.lossy, true, "带字的 <strong> 改字后会去掉：要提示");
  assert.match(WM.setText(span, [0], "全新", parser)!, /<p data-pt-type="text">全新<\/p>/);
  const svg = `<section data-pt-type="section"><a data-pt-type="button" href="#"><svg viewBox="0 0 1 1"><path d="M0 0"></path></svg>立即购买</a></section>`;
  const c = WM.inspect(svg, [0], parser)!;
  assert.equal(c.text, "立即购买");
  assert.equal(c.lossy, false);
  const out = WM.setText(svg, [0], "先试试", parser)!;
  assert.match(out, /<svg viewBox="0 0 1 1"><path d="M0 0"><\/path><\/svg>先试试<\/a>/, "图标留在原位，只换文字");
});

test("区块改名 / 删块：线框同名块跟着改名 / 一起删；空名、重名拦住", () => {
  const d = { outline: normalizeOutline({ sections: [sec("首屏"), sec("痛点"), sec("收尾")] }), wireframe: { sections: [{ name: "首屏", html: "<section></section>" }, { name: "痛点", html: "<section>p</section>" }] } };
  const r = OM.renameSectionPatch(d, 1, " 烦恼 ");
  assert.ok(!("error" in r));
  assert.deepEqual((r as any).outline.sections.map((s: any) => s.name), ["首屏", "烦恼", "收尾"]);
  assert.deepEqual((r as any).wireframe.sections.map((s: any) => s.name), ["首屏", "烦恼"]);
  assert.equal((OM.renameSectionPatch(d, 2, "终") as any).wireframe, undefined, "线框里没有这一块就不写线框");
  assert.deepEqual(OM.renameSectionPatch(d, 1, "  "), { error: "empty" });
  assert.deepEqual(OM.renameSectionPatch(d, 1, "收尾"), { error: "duplicate" });
  const del = OM.removeSectionPatch(d, "痛点");
  assert.deepEqual(del.outline.sections.map((s) => s.name), ["首屏", "收尾"]);
  assert.deepEqual(del.wireframe!.sections.map((s) => s.name), ["首屏"]);
  assert.equal(OM.removeSectionPatch(d, "收尾").wireframe, undefined);
});

test("滑轨：可访问名称与读出的值在 role=slider 上（不在外框）", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { Slider } = await import("../src/components/ui/slider.tsx");
  const html = renderToStaticMarkup(createElement(Slider, { min: 0, max: 4, step: 1, steps: 5, value: [2], "aria-labelledby": "lbl", "aria-valuetext": "6–8 块" }));
  const thumb = /<span role="slider"[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(thumb, /aria-labelledby="lbl"/);
  assert.match(thumb, /aria-valuetext="6–8 块"/);
  assert.equal((html.match(/aria-labelledby=/g) ?? []).length, 1, "外框不带");
  const named = renderToStaticMarkup(createElement(Slider, { min: 0, max: 4, value: [1], "aria-label": "页面长度" }));
  assert.match(/<span role="slider"[^>]*>/.exec(named)?.[0] ?? "", /aria-label="页面长度"/);
});
