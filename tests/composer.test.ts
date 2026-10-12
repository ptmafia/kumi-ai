import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { composerLimitHint, composerMode, pasteIntent, pickerPlacement, shouldSubmitOnKey } from "../src/features/conversation/composerMode.ts";
import { Composer } from "../src/features/conversation/Composer.tsx";

const base = { draft: "", running: false, sending: false, archived: false, canEdit: true };

test("composerMode 覆盖 spec §7.6 的每个状态", () => {
  assert.equal(composerMode(base), "idle");
  assert.equal(composerMode({ ...base, draft: "hi" }), "idle");
  assert.equal(composerMode({ ...base, sending: true }), "sending");
  assert.equal(composerMode({ ...base, running: true }), "stop");
  assert.equal(composerMode({ ...base, running: true, draft: "  " }), "stop");
  assert.equal(composerMode({ ...base, running: true, draft: "补充" }), "steer");
  assert.equal(composerMode({ ...base, archived: true, running: true }), "archived");
  assert.equal(composerMode({ ...base, canEdit: false, archived: true }), "readonly");
});

test("shouldSubmitOnKey：Enter 提交；Shift+Enter 换行；输入法组字中（isComposing 或 keyCode 229）不提交", () => {
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false }), true);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: true }), false);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false, isComposing: true }), false);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false, keyCode: 229 }), false);
  assert.equal(shouldSubmitOnKey({ key: "a", shiftKey: false }), false);
});

const noop = () => {};
const render = (props: any) =>
  renderToStaticMarkup(h(Composer, { value: "", onChange: noop, placeholder: "回复…", onSend: noop, onSteer: noop, onStop: noop, ...props }));

test("Composer：空闲且没有输入时发送按钮禁用；发送按钮用强调色", () => {
  const html = render({ mode: "idle" });
  assert.match(html, /aria-label="发送"[^>]*disabled|disabled[^>]*aria-label="发送"/);
  assert.match(html, /\bbg-ink\b/); // 发送是主要操作：墨色（用户决定 2026-10-09）
});

test("Composer：运行中没有输入时显示停止按钮", () => {
  assert.match(render({ mode: "stop" }), /aria-label="停止运行"/);
});

test("Composer：运行中有输入时主按钮是插话，另有其他发送方式菜单", () => {
  const html = render({ mode: "steer", value: "补充" });
  assert.match(html, /插话/);
  assert.match(html, /aria-label="其他发送方式"/);
});

test("Composer：已归档时换成横条，并提供取消归档入口", () => {
  const html = render({ mode: "archived", onUnarchive: noop });
  assert.match(html, /这个会话已归档/);
  assert.match(html, /取消归档后继续/);
  assert.doesNotMatch(html, /<textarea/);
});

test("Composer：查看者模式下输入框禁用，并显示说明", () => {
  const html = render({ mode: "readonly", readonlyText: "你是查看者，无法发送消息" });
  assert.match(html, /<textarea[^>]*disabled/);
  assert.match(html, /你是查看者，无法发送消息/);
});

test("composerLimitHint（M10）：发送超过 30000 字、插话超过 4000 字时给出超限提示，其余情况为 null", () => {
  assert.equal(composerLimitHint("idle", "字".repeat(30000)), null);
  assert.equal(composerLimitHint("idle", "字".repeat(30001)), "消息最多 30000 字（当前 30001 字）");
  assert.equal(composerLimitHint("steer", "字".repeat(4000)), null);
  assert.equal(composerLimitHint("steer", "字".repeat(4001)), "插话最多 4000 字（当前 4001 字）");
  assert.equal(composerLimitHint("sending", "字".repeat(30001)), null);
  assert.equal(composerLimitHint("stop", ""), null);
});

test("Composer（M10）：输入框不设 maxLength，粘贴超长内容不会被浏览器静默截断", () => {
  for (const mode of ["idle", "stop", "steer", "sending"]) assert.doesNotMatch(render({ mode, value: "x" }), /maxlength/i, mode);
});

test("Composer（M10）：发送模式超过 30000 字时禁用发送，并提示超限", () => {
  const html = render({ mode: "idle", value: "字".repeat(30001) });
  assert.match(html, /消息最多 30000 字（当前 30001 字）/);
  assert.match(html, /aria-label="发送"[^>]*disabled|disabled[^>]*aria-label="发送"/);
  assert.doesNotMatch(render({ mode: "idle", value: "字".repeat(30000) }), / disabled=""/);
});

test("Composer：sendLabel 覆盖主按钮文案（M2 的「保存并发送」）；不传时仍是图标按钮", () => {
  const custom = render({ mode: "idle", value: "hi", sendLabel: "保存并发送" });
  assert.match(custom, /<button[^>]*>(?:(?!<\/?button)[\s\S])*保存并发送<\/button>/);
  assert.match(custom, /\bbg-ink\b/);
  assert.doesNotMatch(custom, /aria-label="发送"/);
  assert.match(render({ mode: "sending", value: "hi", sendLabel: "保存并发送" }), /保存并发送/);
  assert.match(render({ mode: "idle", value: "hi" }), /aria-label="发送"/);
});

test("Composer：插话草稿超过 4000 字时禁用插话按钮，改显示超限提示", () => {
  const html = render({ mode: "steer", value: "字".repeat(4001) });
  assert.match(html, /插话最多 4000 字（当前 4001 字）/);
  assert.match(html, /<button[^>]*\bdisabled\b[^>]*>(?:(?!<\/?button)[\s\S])*插话/);
});

test("发送键（日文评审 #41）：mod-enter 时 ⌘/Ctrl+Enter 发送、Enter 换行；组字中都不提交；提示写明当前设置", async () => {
  const { parseSendKey, sendHint } = await import("../src/features/conversation/composerMode.ts");
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false }, "mod-enter"), false);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false, metaKey: true }, "mod-enter"), true);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false, ctrlKey: true }, "mod-enter"), true);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false, metaKey: true, isComposing: true }, "mod-enter"), false);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false, ctrlKey: true, keyCode: 229 }, "mod-enter"), false);
  assert.equal(parseSendKey(null), "enter");
  assert.equal(parseSendKey("mod-enter"), "mod-enter");
  assert.equal(parseSendKey("garbage"), "enter");
  assert.equal(sendHint("enter", true), "Enter 发送 · Shift+Enter 换行");
  assert.equal(sendHint("mod-enter", true), "⌘+Enter 发送 · Enter 换行");
  assert.equal(sendHint("mod-enter", false), "Ctrl+Enter 发送 · Enter 换行");
});

/** 发送按钮那个标签上有没有 disabled 属性（class 里的 disabled: 变体不算） */
const sendDisabled = (html: string) => {
  const tag = html.match(/<button[^>]*aria-label="发送"[^>]*>/)?.[0];
  assert.ok(tag, "应有发送按钮");
  return / disabled=""/.test(tag!);
};

test("Composer 附件：上传中显示进度与「附件上传中」提示，发送按钮不可用；全部上传成功后才能发送", () => {
  const uploading = render({
    mode: "idle",
    value: "看看这张图",
    attachments: [{ id: "a1", name: "shot.png", mimeType: "image/png", size: 2048, previewUrl: "blob:local-1", status: "uploading", progress: 0.4 }],
    onAttach: noop,
    onRemoveAttachment: noop,
  });
  assert.match(uploading, /<img[^>]*src="blob:local-1"/, "图片立刻显示本地缩略图");
  assert.match(uploading, /role="progressbar"[^>]*aria-valuenow="40"/);
  assert.match(uploading, /附件上传中/);
  assert.equal(sendDisabled(uploading), true);
  const done = render({
    mode: "idle",
    value: "看看这张图",
    attachments: [{ id: "a1", name: "shot.png", mimeType: "image/png", size: 2048, previewUrl: "blob:local-1", status: "done", uploadId: "up_0123456789abcdef0123" }],
    onAttach: noop,
    onRemoveAttachment: noop,
  });
  assert.doesNotMatch(done, /附件上传中/);
  assert.equal(sendDisabled(done), false, "全部上传成功后发送按钮可用");
});

test("Composer 附件：上传失败显示原因与「重试」「移除」，发送按钮不可用；附件都传好但没有文字时仍不能发送（要说点什么）", () => {
  const failed = render({
    mode: "idle",
    value: "看看",
    attachments: [{ id: "a2", name: "报表.xlsx", mimeType: "application/vnd.ms-excel", size: 4096, status: "error", error: "网络连接失败，请检查网络后重试" }],
    onAttach: noop,
    onRemoveAttachment: noop,
    onRetryAttachment: noop,
  });
  assert.match(failed, /网络连接失败，请检查网络后重试/);
  assert.match(failed, /aria-label="重试上传 报表\.xlsx"/);
  assert.match(failed, /aria-label="移除附件 报表\.xlsx"/);
  assert.equal(sendDisabled(failed), true);
  const onlyFile = render({
    mode: "idle",
    value: "",
    attachments: [{ id: "a3", name: "a.pdf", mimeType: "application/pdf", size: 10, status: "done", uploadId: "up_0123456789abcdef0124" }],
    onAttach: noop,
    onRemoveAttachment: noop,
  });
  assert.equal(sendDisabled(onlyFile), true);
});

test("粘贴：带文字的内容（Excel、Word、飞书、网页复制时剪贴板里同时有文字和截图）粘成文字，不变成附件", () => {
  const f = (name: string) => ({ name });
  // 只有文件：截图、从访达复制的文件 → 附件
  assert.equal(pasteIntent({ files: [f("image.png")], text: "", html: "" }), "files");
  // 从访达复制文件时 text/plain 是文件名 → 仍是附件
  assert.equal(pasteIntent({ files: [f("报表.xlsx")], text: "报表.xlsx", html: "" }), "files");
  assert.equal(pasteIntent({ files: [f("a.png"), f("b.png")], text: "a.png\nb.png", html: "" }), "files");
  // 表格 / 文档 / 网页：有富文本，或文字不是文件名 → 文字
  assert.equal(pasteIntent({ files: [f("image.png")], text: "表格里的文字", html: "<table><tr><td>表格里的文字</td></tr></table>" }), "text");
  assert.equal(pasteIntent({ files: [f("image.png")], text: "表格里的文字", html: "" }), "text");
  assert.equal(pasteIntent({ files: [f("image.png")], text: "", html: "<img src=x>" }), "files", "只有一张图的富文本（网页里复制图片）当附件");
  // 没有文件 → 文字
  assert.equal(pasteIntent({ files: [], text: "hello", html: "" }), "text");
});

test("@ 选择器的位置：上方放得下就往上；首页输入框靠近窗口顶部时往下，高度不超过可用空间", () => {
  // 会话页：输入框在底部，上方很宽裕
  assert.deepEqual(pickerPlacement({ top: 700, bottom: 820, viewportHeight: 900 }), { side: "above", maxHeight: 420 });
  // 首页：输入框在窗口上部（截图里上方只有约 150px）
  const home = pickerPlacement({ top: 150, bottom: 300, viewportHeight: 900 });
  assert.equal(home.side, "below");
  assert.ok(home.maxHeight <= 900 - 300 - 8 - 12 && home.maxHeight >= 160);
  // 两边都窄（小窗口）：选宽裕的一侧，至少 160
  const tiny = pickerPlacement({ top: 120, bottom: 300, viewportHeight: 480 });
  assert.equal(tiny.side, "below");
  assert.equal(tiny.maxHeight, 160);
});

test("运行中带附件（走查 11 S7）：有传好的附件就能插话（不写字也行）；加号菜单可用、能上传附件；附件没传好时插话不可用", () => {
  assert.equal(composerMode({ ...base, running: true, attachments: 1 }), "steer");
  assert.equal(composerMode({ ...base, running: true, attachments: 0 }), "stop");
  const done = [{ id: "a1", name: "走查11-会员.csv", mimeType: "text/csv", size: 985, status: "done", uploadId: "up_0123456789abcdef0123" }];
  const html = render({ mode: "steer", attachments: done, onAttach: noop });
  assert.match(html, /插话/);
  assert.doesNotMatch(html, /aria-label="添加附件、引用资产、使用技能或模板"[^>]*disabled/, "运行中也能加附件");
  const stop = render({ mode: "stop", onAttach: noop });
  assert.doesNotMatch(stop, /aria-label="添加附件、引用资产、使用技能或模板"[^>]*disabled/, "运行中没写字时也能加附件");
  const uploading = render({ mode: "steer", attachments: [{ ...done[0], status: "uploading" }], onAttach: noop });
  assert.match(uploading, /附件上传中，传完才能发送/);
});

test("排队中的插话带附件：剥掉附件块，写文件名", async () => {
  const { queueText } = await import("../src/features/conversation/QueuePanel.tsx");
  const block = '\n\n<attachments>\n<file id="up_0123456789abcdef0123" name="走查11-会员.csv" type="text/csv" size="985">\n会员号\n</file>\n</attachments>';
  assert.equal(queueText("两份都传了" + block), "两份都传了 · 附件：走查11-会员.csv");
  assert.equal(queueText(block), "附件：走查11-会员.csv");
  assert.equal(queueText("补充一句"), "补充一句");
});

test("底栏：运行状态单独一格，输入框窄时换到下面一行，不和「回到最新」、停止键挤在一起（走查 11 G9）", () => {
  const html = render({ mode: "stop", status: h("span", { "data-run-status": "" }, "2 个失败 · 2 个已自行处理 · 1 项待处理"), trailing: h("button", { "data-slot": "jump-to-latest" }, "回到最新") });
  assert.match(html, /data-composer-status[^>]*@max-\[519px\]:col-span-full[^>]*@max-\[519px\]:row-start-2|class="[^"]*@max-\[519px\]:col-span-full[^"]*@max-\[519px\]:row-start-2[^"]*"[^>]*data-composer-status/);
  assert.match(html, /col-start-3 row-start-1/, "回到最新与停止键固定在第一行最右");
});
