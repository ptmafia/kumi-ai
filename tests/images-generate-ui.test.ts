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
const { canGenerateImages, providerDraftFrom, toProviderPayload, validateProvider, providerPills } = await import("../src/features/settings/providers/providerForm.ts");

const SHA = "a".repeat(64);
const page = `<main><section data-pt-id="s1">
<img data-pt-id="ph" data-pt-type="media" data-pt-placeholder data-pt-image-prompt="洗面台上的化妆水，柔和晨光" src="" alt="" class="aspect-[4/3] border-dashed">
<img data-pt-id="lib" data-pt-type="media" src="/api/files/artifact_x1/${SHA}.webp" srcset="/a.webp 1x, /b.webp 2x" sizes="100vw" alt="手持精华瓶" class="w-full">
<img data-pt-id="ext" data-pt-type="media" src="https://cdn.example.com/hero.jpg" alt="">
<img data-pt-id="rel" data-pt-type="media" src="./local.png" alt="">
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
  // 参考图来源
  assert.deepEqual(refOfSrc(`http://localhost:5173/api/files/artifact_y/${SHA}.png`), { assetId: "artifact_y" });
  assert.equal(refOfSrc("data:image/png;base64,AAA"), null);
  assert.equal(refOfSrc(""), null);
});

test("preview swaps src only and drops srcset", () => {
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
  assert.deepEqual(a, { src: "/api/files/artifact_new/x.webp", srcset: null, sizes: null, "data-pt-placeholder": null, "data-pt-image-prompt": null, alt: "洗面台上的化妆水，柔和晨光" });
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
