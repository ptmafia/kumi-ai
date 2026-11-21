/**
 * 图片界面的纯函数（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3）：
 * 浏览器端压缩决策表（src/features/images/uploadPipeline.ts）、按引用分组、整体替换与进回收站的影响清单、地址替换（shared/images.ts）。
 */
import test from "node:test";
import assert from "node:assert/strict";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const P = await import("../src/features/images/uploadPipeline.ts");
const { groupByReference, replaceImpact, trashImpact, replaceImageRefs, rewriteImagesForPublish, imageUrl } = await import("../shared/images.ts");

const MB = 1024 * 1024;
const f = (name: string, size: number, type = "") => ({ name, size, type });

test("compression decision table: gif kept, svg / ico / unknown rejected, raster converted", () => {
  assert.deepEqual(P.planUpload(f("a.gif", 2 * MB, "image/gif")), { action: "keep", type: "image/gif" });
  for (const [name, type] of [["a.png", "image/png"], ["a.jpg", "image/jpeg"], ["a.webp", "image/webp"], ["a.avif", "image/avif"], ["a.jpg", "image/jpg"]])
    assert.equal(P.planUpload(f(name!, MB, type)).action, "convert", name);
  assert.equal(P.planUpload(f("logo.svg", 1000, "image/svg+xml")).action, "reject");
  assert.equal(P.planUpload(f("fav.ico", 1000, "image/x-icon")).action, "reject");
  assert.equal(P.planUpload(f("a.bmp", 1000, "image/bmp")).action, "reject");
  // 浏览器没给类型时按扩展名认
  assert.deepEqual(P.planUpload(f("PHOTO.JPEG", MB)), { action: "convert", type: "image/jpeg" });
  assert.equal(P.planUpload(f("x.svg", 10)).action, "reject");
});

test("compression decision table: source size gates (empty, >100MB) and output >10MB", () => {
  assert.equal(P.planUpload(f("a.png", 0, "image/png")).action, "reject");
  assert.equal(P.planUpload(f("a.png", 100 * MB, "image/png")).action, "convert", "正好 100MB 可以");
  assert.equal(P.planUpload(f("a.png", 100 * MB + 1, "image/png")).action, "reject");
  assert.equal(P.planUpload(f("a.gif", 100 * MB + 1, "image/gif")).action, "reject");
  assert.equal(P.outputSizeError(10 * MB), null);
  assert.match(P.outputSizeError(10 * MB + 1)!, /10MB/);
});

test("compression decision table: gif side limit 8000, resize long edge to 4096, webp naming", () => {
  assert.equal(P.keptDimensionError({ width: 8000, height: 120 }), null);
  assert.ok(P.keptDimensionError({ width: 8001, height: 120 }));
  assert.ok(P.keptDimensionError({ width: 10, height: 9000 }));
  assert.equal(P.keptDimensionError(null), null, "读不出尺寸不拦（服务端再认）");
  assert.deepEqual(P.constrainedImageSize(8192, 4096), { width: 4096, height: 2048 });
  assert.deepEqual(P.constrainedImageSize(1200, 800), { width: 1200, height: 800 }, "不放大");
  assert.deepEqual(P.constrainedImageSize(3000, 9000), { width: 1365, height: 4096 });
  assert.deepEqual(P.constrainedImageSize(1, 100000), { width: 1, height: 4096 }, "至少 1 像素");
  assert.equal(P.outputFilename("hero.final.PNG", "image/webp"), "hero.final.webp");
  assert.equal(P.outputFilename(".png", "image/webp"), "image.webp");
  assert.equal(P.outputFilename("hero.jpg", "image/png"), "hero.png");
  // 没缩、转完更大：用原文件；缩过的、变小的用转出来的
  assert.equal(P.pickSmaller("image/webp", 1000, { bytes: 1200, resized: false }), "source");
  assert.equal(P.pickSmaller("image/png", 1000, { bytes: 1200, resized: false }), "source");
  assert.equal(P.pickSmaller("image/webp", 1000, { bytes: 1200, resized: true }), "output");
  assert.equal(P.pickSmaller("image/webp", 1000, { bytes: 800, resized: false }), "output");
});

const owner = (id: string, name: string, kind = "landing_page") => ({ id, kind, name });

test("group by reference: one group per owner, image repeated across groups, unused last", () => {
  const a = owner("lp_a", "Alpha"), b = owner("lp_b", "Beta"), c = owner("form_c", "Cica", "form");
  const imgs = [
    { id: "i1", uses: [a, b] },
    { id: "i2", uses: [b] },
    { id: "i3", uses: [] },
    { id: "i4", uses: [c, c] },
    { id: "i5", uses: [b, a] },
  ];
  const g = groupByReference(imgs);
  assert.deepEqual(g.map((x) => x.owner?.id ?? null), ["lp_b", "lp_a", "form_c", null], "按数量多到少；同数按名称；未使用最后");
  assert.deepEqual(g[0]!.images.map((i) => i.id), ["i1", "i2", "i5"], "组内保持原顺序");
  assert.deepEqual(g[2]!.images.map((i) => i.id), ["i4"], "同一份资产重复列出只算一次");
  assert.deepEqual(g[3]!.images.map((i) => i.id), ["i3"]);
  assert.deepEqual(groupByReference([{ id: "x", uses: [a] }]).map((x) => x.owner?.id ?? null), ["lp_a"], "没有未使用的就没有那一组");
});

const use = (id: string, o: Partial<{ inDraft: boolean; published: boolean; canEdit: boolean }>) => ({ id, kind: "landing_page", name: id, inDraft: true, published: false, canEdit: true, ...o });

test("replace impact list: changes editable drafts, lists no-edit and history-only, flags republish", () => {
  const r = replaceImpact([use("p1", {}), use("p2", { published: true }), use("p3", { canEdit: false }), use("p4", { inDraft: false, published: true }), use("p5", { inDraft: false, canEdit: false })]);
  assert.deepEqual(r.change.map((u) => u.id), ["p1", "p2"]);
  assert.deepEqual(r.noEdit.map((u) => u.id), ["p3"]);
  assert.deepEqual(r.historyOnly.map((u) => u.id), ["p4", "p5"]);
  assert.deepEqual(r.republish.map((u) => u.id), ["p2"], "已发布的要重新发布才生效");
  const t2 = trashImpact([use("p1", {}), use("p4", { inDraft: false, published: true }), use("p6", { inDraft: false })]);
  assert.deepEqual(t2.blocking.map((u) => u.id), ["p1"]);
  assert.deepEqual(t2.publishedOnly.map((u) => u.id), ["p4"]);
});

test("replaceImageRefs swaps every version of one image asset, leaves others alone", () => {
  const s1 = "a".repeat(64), s2 = "b".repeat(64), s3 = "c".repeat(64);
  const src = `<img src="${imageUrl("img_1", s1, "webp")}"><img srcset="https://kumi.example${imageUrl("img_1", s2, "png")} 2x"><img src="${imageUrl("img_2", s3, "webp")}">`;
  const to = imageUrl("img_9", s3, "gif");
  const r = replaceImageRefs(src, "img_1", to);
  assert.equal(r.count, 2);
  assert.equal(r.source, `<img src="${to}"><img srcset="${to} 2x"><img src="${imageUrl("img_2", s3, "webp")}">`);
  assert.equal(replaceImageRefs(src, "img_x", to).count, 0);
  // JSON 草稿（表单）里同样能换
  const json = JSON.stringify({ image: imageUrl("img_1", s1, "webp") });
  assert.equal(JSON.parse(replaceImageRefs(json, "img_1", to).source).image, to);
  assert.equal(rewriteImagesForPublish(`<img src="${imageUrl("img_1", s1, "webp")}">`, "/f/CODE/img/"), `<img src="/f/CODE/img/${s1}.webp">`);
});

test("compression decision table: encoder returns non-WebP (Safari canvas) -> source if not resized, actual output if resized", () => {
  // 没缩：用原文件（不管画布编出来的 PNG 大还是小）
  assert.equal(P.chooseOutput("image/jpeg", 2 * MB, { type: "image/png", bytes: 5 * MB, resized: false }), "source");
  assert.equal(P.chooseOutput("image/png", 2 * MB, { type: "image/png", bytes: 1 * MB, resized: false }), "source");
  assert.equal(P.chooseOutput("image/avif", 1 * MB, { type: "image/png", bytes: 3 * MB, resized: false }), "source");
  // 缩过（长边超 4096）：编出来更小、不超 10MB 就用它
  assert.equal(P.chooseOutput("image/png", 30 * MB, { type: "image/png", bytes: 8 * MB, resized: true }), "output");
  assert.equal(P.chooseOutput("image/jpeg", 5 * MB, { type: "image/jpeg", bytes: 3 * MB, resized: true }), "output");
  // Safari、需缩放、PNG 输出超 10MB、原文件 ≤ 10MB → 原文件；比原文件大也退回原文件
  assert.equal(P.chooseOutput("image/jpeg", 5 * MB, { type: "image/png", bytes: 18 * MB, resized: true }), "source");
  assert.equal(P.chooseOutput("image/jpeg", 5 * MB, { type: "image/jpeg", bytes: 6 * MB, resized: true }), "source");
  // 原文件也超 10MB：只能用编出来的（超了由 outputSizeError 报）
  assert.equal(P.chooseOutput("image/png", 30 * MB, { type: "image/png", bytes: 12 * MB, resized: true }), "output");
  // 重编类型：JPEG 源 → JPEG 输出；PNG / WebP / AVIF 源 → PNG（保留透明）
  assert.equal(P.fallbackEncodeType("image/jpeg"), "image/jpeg");
  assert.equal(P.fallbackEncodeType("image/png"), "image/png");
  assert.equal(P.fallbackEncodeType("image/webp"), "image/png");
  assert.equal(P.fallbackEncodeType("image/avif"), "image/png");
  // 是 WebP 时照旧：变大且没缩用原文件
  assert.equal(P.chooseOutput("image/png", 1000, { type: "image/webp", bytes: 1200, resized: false }), "source");
  assert.equal(P.chooseOutput("image/png", 1000, { type: "image/webp", bytes: 800, resized: false }), "output");
});
