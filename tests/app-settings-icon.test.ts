/** 应用设置的图标：内置图标 / 表情生成的 SVG（前后端同一个函数），上传图片的清洗（WebP 部分；PNG / JPEG 见 app-settings.test.ts）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { APP_ICON_COLORS, APP_ICON_EMOJIS, APP_ICON_GLYPH_NAMES, appIconDataUrl, appIconSvg, isValidIconChoice, tintOf } from "../shared/app-icon-custom.ts";
import { sanitizeIconImage } from "../server/engine/apps/icon-image.ts";

test("内置图标与表情：名单里的每一个都能画；SVG 里没有脚本、事件、外链；名单外的不画", () => {
  for (const glyph of APP_ICON_GLYPH_NAMES) {
    const svg = appIconSvg({ kind: "glyph", glyph, color: APP_ICON_COLORS[0] });
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.doesNotMatch(svg, /<script|on[a-z]+=|href|url\(/i, glyph);
  }
  for (const emoji of APP_ICON_EMOJIS) assert.ok(appIconSvg({ kind: "emoji", emoji, color: APP_ICON_COLORS[1] }).includes(emoji));
  assert.equal(isValidIconChoice({ kind: "glyph", glyph: "__proto__", color: APP_ICON_COLORS[0] }), false);
  assert.equal(isValidIconChoice({ kind: "glyph", glyph: "star", color: "#000000" }), false);
  assert.throws(() => appIconSvg({ kind: "emoji", emoji: "<x>", color: APP_ICON_COLORS[0] }));
  assert.match(appIconDataUrl({ kind: "glyph", glyph: "star", color: "#3b5bdb" }), /^data:image\/svg\+xml;base64,/);
  assert.equal(tintOf("#000000", 0), "#ffffff");
  assert.equal(APP_ICON_GLYPH_NAMES.length >= 24, true);
});

function riff(chunks: Buffer[]): Buffer {
  const body = Buffer.concat([Buffer.from("WEBP"), ...chunks]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0);
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}
function ch(type: string, data: Buffer): Buffer {
  const h = Buffer.alloc(8);
  h.write(type, 0, "latin1");
  h.writeUInt32LE(data.length, 4);
  return Buffer.concat([h, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}
function vp8x(w: number, h: number, flags: number): Buffer {
  const b = Buffer.alloc(10);
  b[0] = flags;
  b.writeUIntLE(w - 1, 4, 3);
  b.writeUIntLE(h - 1, 7, 3);
  return ch("VP8X", b);
}
function vp8l(w: number, h: number): Buffer {
  const b = Buffer.alloc(9);
  b[0] = 0x2f;
  b.writeUInt32LE(((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14), 1);
  return ch("VP8L", b);
}
const url = (b: Buffer, mime = "image/webp") => `data:${mime};base64,${b.toString("base64")}`;

test("WebP：去掉 EXIF / XMP / ICC 块并清掉对应标志位，留下图像与透明度；动图、伪装类型拒绝", () => {
  const src = riff([vp8x(64, 64, 0x10 | 0x08 | 0x04 | 0x20), vp8l(64, 64), ch("EXIF", Buffer.from("GPS-SECRET")), ch("XMP ", Buffer.from("<x:xmpmeta>"))]);
  const out = Buffer.from(sanitizeIconImage(url(src)).split(",")[1], "base64");
  assert.ok(!out.includes(Buffer.from("GPS-SECRET")) && !out.includes(Buffer.from("xmpmeta")));
  assert.ok(out.includes(Buffer.from("VP8L")));
  assert.equal(out[20], 0x10, "只留 alpha 标志");
  assert.equal(out.readUInt32LE(4), out.length - 8, "RIFF 长度重算");
  assert.throws(() => sanitizeIconImage(url(riff([vp8x(64, 64, 0x02), vp8l(64, 64)]))), /动图/);
  assert.throws(() => sanitizeIconImage(url(riff([vp8l(64, 64), ch("ANIM", Buffer.alloc(6))]))), /动图/);
  assert.throws(() => sanitizeIconImage(url(riff([vp8l(64, 64)]), "image/png")), /不一致/);
  assert.throws(() => sanitizeIconImage(url(riff([ch("EXIF", Buffer.from("x"))]))), /损坏/);
  assert.throws(() => sanitizeIconImage(url(riff([vp8l(4000, 64)]))), /太大/);
});
