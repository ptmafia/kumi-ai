/** 头像弹层的纯逻辑（spec 2026-10-09-agent-create §5.4）：取景几何、选文件的检查、表情与图标的搜索；按钮的静态渲染。 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { centerCrop, clampCrop, coverScale, moveCrop, sourceRect, zoomTo } from "../src/features/agents/avatar/crop.ts";
import { uploadProblem } from "../src/features/agents/avatar/encode.ts";
import { AVATAR_CHOICES, filterChoices } from "../src/features/agents/avatar/choices.ts";
import { AvatarPicker } from "../src/features/agents/avatar/AvatarPicker.tsx";
import { AGENT_ICON_NAMES, isSingleEmoji } from "../shared/agent-avatar.ts";

const W = { width: 800, height: 400 };

test("取景：铺满并居中；拖不出边；缩放以中心为基准；取出的原图区域是正方形", () => {
  assert.equal(coverScale(W, 200), 0.5);
  const c = centerCrop(W, 200);
  assert.deepEqual(c, { zoom: 1, x: -100, y: 0 });
  assert.deepEqual(sourceRect(c, W, 200), { sx: 200, sy: 0, size: 400 });
  assert.deepEqual(moveCrop(c, 500, 50, W, 200), { zoom: 1, x: 0, y: 0 }, "不能露出空白");
  assert.deepEqual(moveCrop(c, -500, 0, W, 200).x, -200);
  const z = zoomTo(c, 2, W, 200);
  assert.equal(z.zoom, 2);
  // 中心点（原图 400,200）仍在取景框中心
  const r = sourceRect(z, W, 200);
  assert.equal(r.sx + r.size / 2, 400);
  assert.equal(r.sy + r.size / 2, 200);
  assert.equal(clampCrop({ zoom: 9, x: 0, y: 0 }, W, 200).zoom, 4);
  assert.equal(clampCrop({ zoom: 0.2, x: 0, y: 0 }, W, 200).zoom, 1);
});

test("选文件：只收 PNG / JPG / WebP，≤ 2 MB；SVG、GIF、超大当场报错", () => {
  assert.equal(uploadProblem({ type: "image/png", size: 1000 }), null);
  assert.equal(uploadProblem({ type: "image/webp", size: 2 * 1024 * 1024 }), null);
  assert.match(uploadProblem({ type: "image/svg+xml", size: 100 })!, /PNG、JPG、WebP/);
  assert.match(uploadProblem({ type: "image/gif", size: 100 })!, /PNG、JPG、WebP/);
  assert.match(uploadProblem({ type: "image/jpeg", size: 2 * 1024 * 1024 + 1 })!, /2 MB/);
});

test("表情与图标：都是服务端认的（单个表情、名单里的图标）；三语关键词都能搜到", () => {
  for (const c of AVATAR_CHOICES) assert.ok(c.kind === "emoji" ? isSingleEmoji(c.value) : (AGENT_ICON_NAMES as readonly string[]).includes(c.value), c.value);
  assert.equal(AVATAR_CHOICES.filter((c) => c.kind === "icon").length, AGENT_ICON_NAMES.length);
  for (const q of ["宣传", "campaign", "キャンペーン", "MAIL", "メール"]) assert.ok(filterChoices(q).length > 0, q);
  assert.ok(filterChoices("📣").some((c) => c.value === "📣"));
  assert.equal(filterChoices("zzzz").length, 0);
});

test("头像按钮：可编辑时是带「更换头像」名字的按钮；只读时只是头像", () => {
  const editable = renderToStaticMarkup(h(AvatarPicker, { name: "活动策划助手", value: { color: "teal" }, onChange: () => {} }));
  assert.match(editable, /<button[^>]*aria-label="更换头像"/);
  assert.match(editable, /活/);
  const ro = renderToStaticMarkup(h(AvatarPicker, { name: "活动策划助手", value: { color: "teal" }, onChange: () => {}, readOnly: true }));
  assert.doesNotMatch(ro, /<button/);
});
