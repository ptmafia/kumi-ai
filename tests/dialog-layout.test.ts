/**
 * 对话框结构（docs/ui-patterns.md「对话框结构」）：头部（标题与说明，不滚动）/ 正文 DialogBody（单独滚动）/ 底部按钮栏（不滚动）。
 * 之前底部按钮栏是 sticky 叠在滚动内容上：下拉框下半截被按钮栏盖住，也看不出下面还有内容，按钮下方还多出一块空白。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const ROOT = new URL("../", import.meta.url).pathname;
const { DialogBody, DialogFooter, scrollEdges } = await import("../src/components/ui/dialog.tsx");

test("DialogFooter 不再 sticky 叠在内容上，也不用负边距撑出底部空白", () => {
  const html = renderToStaticMarkup(h(DialogFooter, null, h("button", null, "保存")));
  assert.match(html, /data-slot="dialog-footer"/);
  assert.doesNotMatch(html, /sticky|-mb-5|bottom-0/);
});

test("DialogBody：正文在自己的滚动区里；底部有「下面还有内容」的淡出层，内容放得下时不显示", () => {
  const html = renderToStaticMarkup(h(DialogBody, null, h("p", null, "内容")));
  assert.match(html, /data-slot="dialog-body"/);
  assert.match(html, /data-slot="dialog-body-scroll"[^>]*class="[^"]*overflow-y-auto/);
  assert.match(html, /data-slot="dialog-body-fade"[^>]*class="[^"]*opacity-0/);
  assert.ok(html.indexOf("内容") > html.indexOf("dialog-body-scroll"), "子元素在滚动区里");
});

test("scrollEdges：按滚动位置判断上方 / 下方是否还有内容", () => {
  assert.deepEqual(scrollEdges({ scrollTop: 0, scrollHeight: 300, clientHeight: 300 }), { top: false, bottom: false });
  assert.deepEqual(scrollEdges({ scrollTop: 0, scrollHeight: 600, clientHeight: 300 }), { top: false, bottom: true });
  assert.deepEqual(scrollEdges({ scrollTop: 120, scrollHeight: 600, clientHeight: 300 }), { top: true, bottom: true });
  // 滚到底（含小数像素误差）
  assert.deepEqual(scrollEdges({ scrollTop: 299.5, scrollHeight: 600, clientHeight: 300 }), { top: true, bottom: false });
});

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : /\.tsx$/.test(e.name) ? [join(dir, e.name)] : []));
}
// 不需要 DialogBody 的：搜索（结果区自己限高滚动）、图片预览（只有一张限高的图；图片库的大图预览同理）、落地页版本预览（一个铺满的成品帧，帧里自己滚动）、
// 企划里只有标题 + 一句说明 + 几个选项按钮的选择框（没有正文可滚：「前一步改过了」、做成页面前的「线框还有没采用的提案 / 还没画完」）；
// 新建 A/B 测试前「原版有还没发布的改动」同类（一句说明 + 取消 / 先发布原版再建 / 按线上版本建）
const EXEMPT = new Set(["src/app/SearchDialog.tsx", "src/features/conversation/Messages.tsx", "src/features/landing-pages/editor/VersionsDrawer.tsx", "src/features/images/ImageLightbox.tsx", "src/features/plans/editor/PlanEditorPage.tsx", "src/features/plans/editor/Handoff.tsx", "src/features/abtests/NewAbTestEntry.tsx"]);

test("每个 <DialogContent> 都把正文放进 <DialogBody>（头部与底部按钮栏不随内容滚动）", () => {
  const bad: string[] = [];
  for (const p of walk(join(ROOT, "src"))) {
    const rel = relative(ROOT, p);
    if (rel.startsWith("src/components/ui/") || EXEMPT.has(rel)) continue;
    const s = readFileSync(p, "utf8");
    const contents = s.split("<DialogContent").length - 1;
    if (!contents) continue;
    const bodies = s.split("<DialogBody").length - 1;
    if (bodies < contents) bad.push(`${rel}: DialogContent ${contents} 个，DialogBody ${bodies} 个`);
  }
  assert.deepEqual(bad, []);
});
