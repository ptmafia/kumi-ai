// 出图的前端纯函数（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §6）：选中图片的描述（占位、参考图、预填描述）、
// 画布预览片段（只换 src、去 srcset / sizes）、换上时清占位标记；参考图来源；模型连接表单的「图像生成」两项。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const { window } = new JSDOM("");
(globalThis as any).DOMParser = window.DOMParser;
(globalThis as any).CSS = { escape: (s: string) => s.replace(/["\\]/g, "\\$&") };

const { describeImageTarget, previewFragment, replaceAttrs } = await import("../src/features/landing-pages/editor/quick-image/describe.ts");
const { refOfSrc } = await import("../shared/images-gen.ts");
const { applyCandidate, canApply, canGenerate, leaveCard, showOnCanvas, undoApplied } = await import("../src/features/landing-pages/editor/quick-image/controller.ts");
const { mergeRound } = await import("../src/features/images/generate/useImageGeneration.ts");
const { canGenerateImages, providerDraftFrom, toProviderPayload, validateProvider, providerPills } = await import("../src/features/settings/providers/providerForm.ts");

const SHA = "a".repeat(64);
const page = `<main><section data-pt-id="s1">
<img data-pt-id="ph" data-pt-type="media" data-pt-placeholder data-pt-image-prompt="洗面台上的化妆水，柔和晨光" src="" alt="" class="aspect-[4/3] border-dashed">
<img data-pt-id="lib" data-pt-type="media" src="/api/files/artifact_x1/${SHA}.webp" srcset="/a.webp 1x, /b.webp 2x" sizes="100vw" alt="手持精华瓶" class="w-full">
<img data-pt-id="ext" data-pt-type="media" src="https://cdn.example.com/hero.jpg" alt="">
<img data-pt-id="rel" data-pt-type="media" src="./local.png" alt="">
<picture data-pt-id="pic" data-pt-type="media"><img data-pt-id="inner" src="https://cdn.example.com/p.jpg" alt="壳里的图"></picture>
<div data-pt-id="bgdiv" class="bg-[url(/x.png)]"></div>
</section></main>`;

test("describe selected image", () => {
  const ph = describeImageTarget(page, "ph");
  assert.equal(ph.placeholder, true);
  assert.equal(ph.reference, null);
  assert.equal(ph.defaultPrompt, "洗面台上的化妆水，柔和晨光");
  const lib = describeImageTarget(page, "lib");
  assert.equal(lib.placeholder, false);
  assert.deepEqual(lib.reference, { assetId: "artifact_x1" });
  assert.equal(lib.defaultPrompt, "手持精华瓶");
  assert.deepEqual(describeImageTarget(page, "ext").reference, { url: "https://cdn.example.com/hero.jpg" });
  assert.equal(describeImageTarget(page, "rel").reference, null);
  assert.equal(describeImageTarget(page, "nope").placeholder, true);
  // 选中的是壳：取里面那张 img 的 id 与属性；没有 img（背景图）时换不了
  const pic = describeImageTarget(page, "pic");
  assert.equal(pic.imageId, "inner");
  assert.equal(pic.defaultPrompt, "壳里的图");
  assert.equal(ph.imageId, "ph");
  assert.equal(describeImageTarget(page, "bgdiv").imageId, null);
  // 参考图来源
  assert.deepEqual(refOfSrc(`http://localhost:5173/api/files/artifact_y/${SHA}.png`), { assetId: "artifact_y" });
  assert.equal(refOfSrc("data:image/png;base64,AAA"), null);
  assert.equal(refOfSrc(""), null);
});

test("preview swaps src only and drops srcset", () => {
  assert.match(previewFragment(page, "inner", "/n.webp")!, /^<img[^>]*data-pt-id="inner"/);
  assert.equal(previewFragment(page, "pic", "/n.webp"), null, "片段只给 img 本身");
  const f = previewFragment(page, "lib", "/api/files/artifact_new/" + "b".repeat(64) + ".webp")!;
  const el = new window.DOMParser().parseFromString(f, "text/html").body.firstElementChild!;
  assert.equal(el.getAttribute("data-pt-id"), "lib");
  assert.match(el.getAttribute("src")!, /artifact_new/);
  assert.equal(el.hasAttribute("srcset"), false);
  assert.equal(el.hasAttribute("sizes"), false);
  assert.equal(el.getAttribute("alt"), "手持精华瓶");
  // 带 style 的元素包不收：不预览
  assert.equal(previewFragment(`<img data-pt-id="s" style="color:red" src="/x.png">`, "s", "/y.png"), null);
});

test("replacing a placeholder clears its markers", () => {
  const a = replaceAttrs(page, "ph", "/api/files/artifact_new/x.webp");
  // 虚线框占位：去掉 border* / bg-* 类，保留比例与圆角
  assert.deepEqual(a, { src: "/api/files/artifact_new/x.webp", srcset: null, sizes: null, "data-pt-placeholder": null, "data-pt-image-prompt": null, alt: "洗面台上的化妆水，柔和晨光", class: "aspect-[4/3]" });
  const md = replaceAttrs(`<img data-pt-id="m" data-pt-placeholder src="" class="rounded-xl md:border-dashed border-2 md:border-gray-300 bg-gray-100 w-full">`, "m", "/y.webp");
  assert.equal(md.class, "rounded-xl w-full");
  // 没有虚线框的占位：类不动
  assert.equal(replaceAttrs(`<img data-pt-id="n" data-pt-placeholder src="" class="rounded-xl border">`, "n", "/y.webp").class, undefined);
  assert.deepEqual(replaceAttrs(page, "lib", "/z.webp"), { src: "/z.webp", srcset: null, sizes: null });
});

test("provider form image generation fields", () => {
  assert.equal(canGenerateImages({ protocol: "openai", builtinProvider: "" }), true);
  assert.equal(canGenerateImages({ protocol: "openrouter", builtinProvider: "" }), true);
  assert.equal(canGenerateImages({ protocol: "anthropic", builtinProvider: "" }), false);
  assert.equal(canGenerateImages({ protocol: "builtin", builtinProvider: "openai" }), true);
  assert.equal(canGenerateImages({ protocol: "builtin", builtinProvider: "google" }), false);
  const d = { ...providerDraftFrom(null), name: "x", model: "m", secret: "k", imageGeneration: true, imageModel: "" };
  assert.ok(validateProvider(d, { hasSecret: false }).imageModel);
  const ok = { ...d, imageModel: " img-1 " };
  assert.equal(validateProvider(ok, { hasSecret: false }).imageModel, undefined);
  assert.equal(toProviderPayload(ok).data.imageGeneration, true);
  assert.equal(toProviderPayload(ok).data.imageModel, "img-1");
  // 换成不能出图的协议：一并关掉
  const anth = toProviderPayload({ ...ok, protocol: "anthropic" });
  assert.equal(anth.data.imageGeneration, false);
  assert.equal(anth.data.imageModel, "");
  // 读回已存的连接
  const back = providerDraftFrom({ id: "p", kind: "provider", name: "x", data: { protocol: "openrouter", baseUrl: "", model: "m", imageGeneration: true, imageModel: "img-1" } } as any);
  assert.equal(back.imageGeneration, true);
  assert.equal(back.imageModel, "img-1");
  assert.ok(providerPills({ id: "p", kind: "provider", name: "x", hasSecret: true, data: { imageGeneration: true, imageModel: "img-1" } } as any).some((p) => p.label === "能出图"));
});

/** 假编辑器：记下预览、改动与撤销 */
function fakeHandle(source: string) {
  const calls: string[] = [];
  let version = 1;
  return {
    calls,
    getHtml: () => source,
    previewReplace: (id: string) => calls.push(`preview:${id}`),
    clearPreview: () => calls.push("clear"),
    selection: () => "lib",
    applyOps: (ops: any[]) => (calls.push(`apply:${ops[0].id}:${ops[0].attrs.src}`), version++),
    replaceImage: (url: string) => (calls.push(`replace:${url}`), version++),
    history: () => ({ version }),
    undo: () => (calls.push("undo"), version++),
    bump: () => version++,
  };
}

test("quick image: canvas preview, apply and undo, lock, leave", () => {
  const h = fakeHandle(page);
  // 选一张 → 预览；切回原图 → 撤掉预览；收不了片段 → 撤掉并说明
  assert.equal(showOnCanvas(h as any, "lib", "/api/files/a/x.webp"), "preview");
  assert.equal(showOnCanvas(h as any, "lib", null), "original");
  assert.equal(showOnCanvas({ ...h, getHtml: () => `<img data-pt-id="s" style="x" src="/a.png">` } as any, "s", "/b.png"), "unavailable");
  assert.deepEqual(h.calls, ["preview:lib", "clear", "clear"]);
  // 应用：先撤预览，再一笔改动（同源地址走 applyOps）；随后撤回撤这一步
  h.calls.length = 0;
  const after = applyCandidate(h as any, "lib", "/api/files/a/new.webp");
  assert.deepEqual(h.calls, ["clear", "apply:lib:/api/files/a/new.webp"]);
  assert.equal(undoApplied(h as any, after), "undone");
  assert.equal(h.calls.at(-1), "undo");
  // 之后又改过：不撤，交给 ⌘Z
  const after2 = applyCandidate(h as any, "lib", "/api/files/a/new2.webp");
  h.bump();
  assert.equal(undoApplied(h as any, after2), "changed");
  assert.notEqual(h.calls.at(-1), "undo");
  // 锁定：AI 在改页面时不能生成、不能应用；没有能换的 img 也不能生成
  assert.equal(canGenerate({ prompt: "x", busy: false, locked: false, imageId: "lib" }), true);
  assert.equal(canGenerate({ prompt: "x", busy: false, locked: true, imageId: "lib" }), false);
  assert.equal(canGenerate({ prompt: " ", busy: false, locked: false, imageId: "lib" }), false);
  assert.equal(canGenerate({ prompt: "x", busy: false, locked: false, imageId: null }), false);
  assert.equal(canApply({ url: "/a", locked: true }), false);
  assert.equal(canApply({ url: "/a", locked: false }), true);
  // 离开（收起、选区变了、离开编辑器）：画布回到原样
  h.calls.length = 0;
  leaveCard(h as any);
  assert.deepEqual(h.calls, ["clear"]);
});

test("round results do not overwrite a retried cell", () => {
  const keys = ["k1", "k2", "k3"];
  // 第 2 格已经单格重试（key 换成 r1，正在出）：这一轮后来的状态不覆盖它
  const list = [{ key: "k1", status: "pending" }, { key: "r1", status: "pending" }, { key: "k3", status: "pending" }] as any[];
  const img = { assetId: "a", url: "/u", width: 1, height: 1 };
  const merged = mergeRound(list, keys, [{ status: "done", image: img }, { status: "failed", error: "x" }, { status: "done", image: img }]);
  assert.deepEqual(merged.map((c) => [c.key, c.status]), [["k1", "done"], ["r1", "pending"], ["k3", "done"]]);
});
