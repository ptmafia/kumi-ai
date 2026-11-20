// 落地页编辑器宿主的纯函数（docs/superpowers/specs/2026-11-18-official-modules-design.md §6.4、§8，静态稿 06）：
//   - 发送前：本地有没存的改动先 flush，再进 AI 锁定；冲突时不发；
//   - module_edited：rev 接得上才应用同一组 op，跳号 / 没带 op 整份重载；
//   - 插入菜单 → lp-editor 的 InsertKind；
//   - 样式页签里两端分开的值写成「PC … · 手机 …」。
import test from "node:test";
import assert from "node:assert/strict";
import { beforeSend, classValue, editedAction, insertItems, insertKindFor, slotLabel } from "../src/features/landing-pages/editor/controller.ts";

test("send flushes pending draft before run", async () => {
  const calls: string[] = [];
  let status: "dirty" | "saved" = "dirty";
  const steps = await beforeSend({
    status: () => status,
    flush: async () => {
      calls.push("flush");
      status = "saved";
    },
    startTurn: () => calls.push("startTurn"),
  });
  assert.deepEqual(calls, ["flush", "startTurn"]);
  assert.deepEqual(steps, ["flush", "startTurn"]);

  // 已经存好：不 flush，直接进锁定
  calls.length = 0;
  await beforeSend({ status: () => "saved", flush: async () => void calls.push("flush"), startTurn: () => calls.push("startTurn") });
  assert.deepEqual(calls, ["startTurn"]);

  // flush 失败：不进锁定，错误交给面板（这条不发）
  calls.length = 0;
  await assert.rejects(
    beforeSend({
      status: () => "dirty",
      flush: async () => {
        throw new Error("offline");
      },
      startTurn: () => calls.push("startTurn"),
    }),
    /offline/,
  );
  assert.equal(calls.length, 0);

  // 冲突：直接拒绝（409）
  await assert.rejects(beforeSend({ status: () => "conflict", flush: async () => {}, startTurn: () => calls.push("startTurn") }), (e: { status?: number }) => e.status === 409);
  assert.equal(calls.length, 0);
});

test("edited event with mismatched rev triggers reload", () => {
  const ops = [{ op: "set", id: "a", text: "x" }];
  assert.equal(editedAction({ localRev: 3, status: "saved", event: { rev: 4, baseRev: 3, ops } }), "apply");
  // 跳号：中间漏了一笔
  assert.equal(editedAction({ localRev: 3, status: "saved", event: { rev: 6, baseRev: 5, ops } }), "reload");
  // 没带 op（撤销换回快照）
  assert.equal(editedAction({ localRev: 3, status: "saved", event: { rev: 4, baseRev: 3 } }), "reload");
  assert.equal(editedAction({ localRev: 3, status: "saved", event: { rev: 4, baseRev: 3, ops: [] } }), "reload");
  // 只改了 SEO 与分享设置：接上修订号，不重载画布；跳号仍重载；本地有没存的改动仍是冲突
  assert.equal(editedAction({ localRev: 3, status: "saved", event: { rev: 4, baseRev: 3, settingsOnly: true } }), "adopt");
  assert.equal(editedAction({ localRev: 3, status: "saved", event: { rev: 6, baseRev: 5, settingsOnly: true } }), "reload");
  assert.equal(editedAction({ localRev: 3, status: "dirty", event: { rev: 4, baseRev: 3, settingsOnly: true } }), "ignore", "有没存的改动：不进冲突，下次保存由服务端接住");
  assert.equal(editedAction({ localRev: 3, status: "saving", event: { rev: 5, baseRev: 4, settingsOnly: true } }), "ignore");
  assert.equal(editedAction({ localRev: 3, status: "conflict", event: { rev: 4, baseRev: 3, settingsOnly: true } }), "ignore");
  // 改了页面内容的（没带 settingsOnly）在本地有改动时仍是冲突
  assert.equal(editedAction({ localRev: 3, status: "dirty", event: { rev: 4, baseRev: 3, ops: [{ op: "set", id: "a", text: "x" }] } }), "conflict");
  // 旧的 / 重复的
  assert.equal(editedAction({ localRev: 4, status: "saved", event: { rev: 4, baseRev: 3, ops } }), "ignore");
  // 本地有没存的改动：进冲突
  assert.equal(editedAction({ localRev: 3, status: "dirty", event: { rev: 4, baseRev: 3, ops } }), "conflict");
  assert.equal(editedAction({ localRev: 3, status: "saving", event: { rev: 4, baseRev: 3, ops } }), "conflict");
});

test("insert menu maps to InsertKind", () => {
  assert.equal(insertKindFor("h1"), "text-h1");
  assert.equal(insertKindFor("p"), "text-p");
  assert.equal(insertKindFor("section"), "section");
  assert.equal(insertKindFor("button"), "button");
  assert.equal(insertKindFor("image"), "image");
  assert.equal(insertKindFor("faq"), "component-faq");
  // 图形走拖画，不是 insertAt
  assert.equal(insertKindFor("rect"), null);
  assert.equal(insertKindFor("nope"), null);
  const items = insertItems();
  assert.equal(new Set(items.map((i) => i.key)).size, items.length, "键不重复");
  // 要地址的只有图片 / 视频 / 动图
  assert.deepEqual(items.filter((i) => "needsSrc" in i && i.needsSrc).map((i) => i.key), ["image", "video", "gif"]);
});

test("style panel slot labels for split values", () => {
  assert.equal(classValue("md:text-6xl", "text-"), "6xl");
  assert.equal(classValue("max-md:text-[52px]", "text-"), "52px");
  assert.equal(classValue("leading-[1.02]", "leading-"), "1.02");
  assert.equal(classValue(undefined, "text-"), "");

  // 两端一致：一个值
  assert.deepEqual(slotLabel({ slots: { base: "text-4xl" }, split: false, pcValueFrozen: false }, "text-"), { split: false, pc: "4xl", mobile: "4xl", text: "4xl" });
  // 分开：PC 读 md、手机读 max-md
  const split = slotLabel({ slots: { base: "text-4xl", md: "md:text-[100px]", maxMd: "max-md:text-[52px]" }, split: true, pcValueFrozen: false }, "text-");
  assert.equal(split.split, true);
  assert.equal(split.text, "PC 100px · 手机 52px");
  // 只有手机覆盖：PC 回落基线
  assert.equal(slotLabel({ slots: { base: "text-4xl", maxMd: "max-md:text-2xl" }, split: false, pcValueFrozen: false }, "text-").text, "PC 4xl · 手机 2xl");
  // 分开但一端没设
  assert.equal(slotLabel({ slots: { md: "md:text-xl" }, split: true, pcValueFrozen: false }, "text-").text, "PC xl · 手机 —");
  // 什么都没有
  assert.equal(slotLabel(undefined, "text-").text, "");
});

test("published page carries the animation runtime only when the page uses animations", async () => {
  const { finalizeHtml } = await import("../server/landing-pages/compile.ts");
  const plain = finalizeHtml('<html><head></head><body><h1 data-pt-id="a">Hi</h1></body></html>', "p1", "https://kumi.example");
  assert.ok(!plain.includes("pt-anim-ready"));
  const animated = finalizeHtml('<html><head></head><body><h1 data-pt-id="a" data-pt-anim="fade">Hi</h1></body></html>', "p1", "https://kumi.example");
  assert.ok(animated.includes("@keyframes pt-fade"), "带关键帧");
  assert.ok(animated.includes('classList.add("pt-anim-ready")'), "带触发脚本");
  // 都在 </head> 前，信标照样在
  assert.ok(animated.indexOf("pt-anim-ready") < animated.indexOf("</head>"));
  assert.ok(animated.includes("/api/public/landing-pages/p1/events"));
});

test("tracking name: JSON eventName wins, plain names stay; beacon sends the same key", async () => {
  const { trackName, beaconScript } = await import("../server/landing-pages/compile.ts");
  const { trackNameOf } = await import("../src/features/landing-pages/editor/inspector/ActionPanel.tsx");
  assert.equal(trackName('{"eventName":"hero_cta","properties":[]}'), "hero_cta");
  assert.equal(trackName("  cta_final "), "cta_final");
  assert.equal(trackName('{"foo":1}'), '{"foo":1}');
  assert.equal(trackName(null), "");
  assert.equal(trackNameOf("cta_old"), "cta_old");
  assert.equal(trackNameOf('{"eventName":"a","properties":[]}'), "a");
  // 信标脚本：在一个假的 DOM 里点一下，发出去的 key 是 eventName
  const sent: { kind: string; key?: string }[] = [];
  const listeners: Record<string, (e: unknown) => void> = {};
  const el = { getAttribute: () => '{"eventName":"hero_cta","properties":[]}' };
  const g = {
    fetch: (_u: string, o: { body: string }) => (sent.push(JSON.parse(o.body)), Promise.resolve()),
    document: { addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] = f), querySelectorAll: () => [] },
    window: { addEventListener: () => {} },
  };
  new Function("fetch", "document", "window", beaconScript("https://k.example/e"))(g.fetch, g.document, g.window);
  listeners.click!({ target: { closest: () => el } });
  assert.deepEqual(sent, [{ kind: "view" }, { kind: "click", key: "hero_cta" }]);
});
