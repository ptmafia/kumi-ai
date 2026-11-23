// 画布里 Kumi 表单预览的握手（src/features/landing-pages/editor/kumiFormComponent.ts）：子帧加载完发一次 ready，宿主认得出就回、认不出等句柄就位时 sync 推；
// 两种先后（ready 先到 / 宿主数据先推）都要画出来，不靠定时重试；序号去重，旧的不覆盖新的；只回答画布里 kumi-form 壳下的子帧、壳上写着的那份表单。
// jsdom 的 postMessage 不带 event.source：测试里把两边的投递换成带 source 的 MessageEvent（只改投递方式，不改协议）。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createKumiFormPreviewHost, kumiFormCanvasEntry, type FormPreview } from "../src/features/landing-pages/editor/kumiFormComponent.ts";

const tick = () => new Promise((r) => setTimeout(r, 20));

function setup(form = "form_a") {
  const dom = new JSDOM(`<!doctype html><body></body>`, { runScripts: "dangerously" });
  const main = dom.window as unknown as Window & typeof globalThis;
  // 画布帧：一个 kumi-form 壳，壳下是库组件子帧
  const canvas = main.document.createElement("iframe");
  main.document.body.appendChild(canvas);
  const cdoc = canvas.contentDocument!;
  const shell = cdoc.createElement("div");
  shell.setAttribute("data-pt-component", "lib");
  shell.setAttribute("data-pt-component-id", "kumi-form");
  shell.setAttribute("data-pt-component-settings", JSON.stringify({ form }));
  const lib = cdoc.createElement("iframe");
  lib.setAttribute("data-pt-lib-frame", "");
  shell.appendChild(lib);
  cdoc.body.appendChild(shell);
  const libWin = lib.contentWindow as unknown as Window & typeof globalThis & { eval(s: string): unknown };
  libWin.document.body.innerHTML = `<div class="kumi-form-embed" form="${form}"></div>`;
  // 宿主 → 子帧：带上 source = 主窗口（子帧脚本只认 window.top 发来的）
  libWin.postMessage = ((data: unknown) => void setTimeout(() => libWin.dispatchEvent(new libWin.MessageEvent("message", { data, source: main as never })), 0)) as never;
  const loads: string[] = [];
  const load = async (id: string): Promise<FormPreview> => (loads.push(id), { state: "ok", title: `表单 ${id}`, questions: ["邮箱"], submit: "提交", note: null });
  let handle: { frames(): { document: Document }[] } | null = null;
  const host = createKumiFormPreviewHost(() => handle as never, { win: main, load });
  /** 跑子帧脚本（子帧 → 宿主的投递换成带 source 的事件） */
  const runFrame = () => {
    const js = kumiFormCanvasEntry().js!.replace("window.top.postMessage(", "__toTop(");
    (libWin as unknown as { __toTop: (d: unknown) => void }).__toTop = (data) => void setTimeout(() => main.dispatchEvent(new main.MessageEvent("message", { data, source: libWin as never })), 0);
    libWin.eval(js);
  };
  return { main, libWin, host, loads, runFrame, ready: () => (handle = { frames: () => [{ document: cdoc }] }), embed: () => libWin.document.querySelector(".kumi-form-embed")!.textContent ?? "" };
}

test("ready arrives before the editor handle: sync draws it, no retry", async () => {
  const s = setup();
  const off = s.host.install();
  s.runFrame(); // 子帧先就位，宿主还没有句柄：不回
  await tick();
  assert.equal(s.embed(), "");
  assert.deepEqual(s.loads, []);
  s.ready();
  s.host.sync(); // 句柄就位：主动推
  await tick();
  assert.match(s.embed(), /表单 form_a/);
  assert.match(s.embed(), /提交/);
  assert.deepEqual(s.loads, ["form_a"]);
  // 子帧脚本里没有定时器：之后不会再问
  assert.doesNotMatch(kumiFormCanvasEntry().js!, /setTimeout|setInterval/);
  off();
});

test("data pushed before the frame listens: the frame's ready gets an answer", async () => {
  const s = setup();
  const off = s.host.install();
  s.ready();
  s.host.sync(); // 推的时候子帧还没装监听：这一条丢了
  await tick();
  assert.equal(s.embed(), "");
  s.runFrame(); // 子帧装好监听后发 ready：宿主一定回
  await tick();
  assert.match(s.embed(), /表单 form_a/);
  assert.deepEqual(s.loads, ["form_a"], "表单内容按 id 缓存，只取一次");
  // 再 sync：同一子帧同一份不重复推
  s.host.sync();
  await tick();
  assert.deepEqual(s.loads, ["form_a"]);
  off();
});

test("frame draws only newer previews and only from the editor window", async () => {
  const s = setup();
  s.runFrame();
  const send = (data: unknown, source: unknown) => s.libWin.dispatchEvent(new s.libWin.MessageEvent("message", { data, source: source as never }));
  const ok = (title: string) => ({ state: "ok", title, questions: [], submit: "提交", note: null });
  send({ __kumiLpForm: 1, type: "preview", form: "form_a", seq: 2, preview: ok("新的") }, s.main);
  send({ __kumiLpForm: 1, type: "preview", form: "form_a", seq: 1, preview: ok("旧的") }, s.main);
  assert.match(s.embed(), /新的/);
  send({ __kumiLpForm: 1, type: "preview", form: "form_a", seq: 3, preview: ok("别处来的") }, s.libWin);
  send({ __kumiLpForm: 1, type: "preview", form: "form_b", seq: 4, preview: ok("别的表单") }, s.main);
  assert.match(s.embed(), /新的/);
});

test("host answers only form frames in the canvas, for the form on the shell", async () => {
  const s = setup();
  const off = s.host.install();
  s.ready();
  // 子帧报的不是壳上那份：不回
  s.main.dispatchEvent(new s.main.MessageEvent("message", { data: { __kumiLpForm: 1, type: "ready", form: "form_other" }, source: s.libWin as never }));
  // 画布外的窗口：不回
  const stray = new JSDOM("").window;
  s.main.dispatchEvent(new s.main.MessageEvent("message", { data: { __kumiLpForm: 1, type: "ready", form: "form_a" }, source: stray as never }));
  await tick();
  assert.deepEqual(s.loads, []);
  off();
  // 卸载后不再应答
  s.runFrame();
  await tick();
  assert.deepEqual(s.loads, []);
});
