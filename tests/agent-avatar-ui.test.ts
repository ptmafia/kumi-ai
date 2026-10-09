/**
 * AgentAvatar（spec 2026-10-09-agent-create §5.3）：图片 / 表情 / 图标 / 默认首字；2xs 与加载失败回落到底色 + 首字；已删除是中性灰。
 * 18 处调用都经过它：这里再扫一遍源码，确认没有只传颜色的旧写法。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentAvatar, agentAvatarProps, avatarKind } from "../src/components/AgentAvatar.tsx";

const IMG = { type: "image" as const, data: "data:image/webp;base64,AAAA", thumb: "data:image/webp;base64,BBBB" };
const render = (p: Parameters<typeof AgentAvatar>[0]) => renderToStaticMarkup(h(AgentAvatar, p));

test("avatarKind：图片在 2xs 与加载失败时回落到首字；摘要里只有缩略图也能画", () => {
  assert.equal(avatarKind(IMG, "md"), "image");
  assert.equal(avatarKind(IMG, "xs"), "image");
  assert.equal(avatarKind(IMG, "2xs"), "initial");
  assert.equal(avatarKind(IMG, "md", true), "initial");
  assert.equal(avatarKind({ type: "image", thumb: "data:image/webp;base64,BBBB" }, "sm"), "image");
  assert.equal(avatarKind({ type: "emoji", value: "📣" }, "2xs"), "emoji");
  assert.equal(avatarKind({ type: "icon", value: "megaphone" }, "2xs"), "icon");
  assert.equal(avatarKind(undefined, "lg"), "initial");
});

test("渲染：图片用全图（没有就缩略图）；默认是底色 + 首字；没有名字画机器人；gone 是中性灰", () => {
  assert.match(render({ name: "活动策划助手", avatar: IMG, size: "md" }), /<img[^>]*src="data:image\/webp;base64,AAAA"/);
  assert.match(render({ name: "x", avatar: { type: "image", thumb: IMG.thumb }, size: "sm" }), /src="data:image\/webp;base64,BBBB"/);
  const tiny = render({ name: "活动策划助手", color: "teal", avatar: IMG, size: "2xs" });
  assert.doesNotMatch(tiny, /<img/);
  assert.match(tiny, /bg-agent-teal-bg[^>]*>.*活/);
  assert.match(render({ name: "weekly bot", color: "violet" }), /bg-agent-violet-bg.*>W</);
  assert.match(render({ name: "a", color: "nope" }), /bg-agent-blue-bg/);
  assert.match(render({ avatar: { type: "emoji", value: "📣" } }), /📣/);
  assert.match(render({ avatar: { type: "icon", value: "megaphone" } }), /lucide-megaphone/);
  assert.match(render({}), /lucide-bot/);
  assert.match(render({ name: "已删除的", gone: true, avatar: { type: "emoji", value: "📣" } }), /bg-neutral-bg.*已/);
  assert.match(render({ name: "a" }), /aria-hidden="true"/);
  assert.deepEqual(agentAvatarProps({ name: "n", data: { color: "teal", avatar: IMG } }), { name: "n", color: "teal", avatar: IMG });
});

test("所有调用都传名字与头像：源码里没有只传 color 的 <AgentAvatar color=…>", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(f)) files.push(p);
    }
  };
  walk("src");
  const uses = files.flatMap((f) => (readFileSync(f, "utf8").match(/<AgentAvatar\b[^>]*>/g) ?? []).map((m) => `${f}: ${m}`));
  assert.ok(uses.length >= 18, `调用处 ${uses.length}`);
  const stale = uses.filter((u) => !/agentAvatarProps|avatar=|name=|\{\.\.\./.test(u));
  assert.deepEqual(stale, []);
});
