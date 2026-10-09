/**
 * Agent 头像（docs/superpowers/specs/2026-10-09-agent-create-design.md §5）：
 * 共享校验（类型签名、大小、宽高、SVG 拒绝、表情、图标、首字）+ 接口（保存校验、摘要只带缩略图、历史版本与回滚）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { crc32, deflateSync } from "node:zlib";
import {
  AVATAR_DATA_LIMITS,
  AVATAR_THUMB_LIMITS,
  avatarInitial,
  checkAvatarImage,
  isAgentIconName,
  isSingleEmoji,
  sniffImage,
  summarizeAvatar,
} from "../shared/agent-avatar.ts";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

// ---- 测试图片：真实的 PNG（zlib 压缩的扫描行）、带 SOF0 的 JPEG 头、三种 WebP 头
function png(w: number, h: number, pad = 0): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x7f);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), ...(pad ? [chunk("tEXt", Buffer.alloc(pad, 0x41))] : []), chunk("IEND", Buffer.alloc(0))]);
}
function jpeg(w: number, h: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])]);
}
function webpX(w: number, h: number): Buffer {
  const b = Buffer.alloc(30);
  b.write("RIFF", 0);
  b.writeUInt32LE(22, 4);
  b.write("WEBP", 8);
  b.write("VP8X", 12);
  b.writeUInt32LE(10, 16);
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  return b;
}
function webpLossless(w: number, h: number): Buffer {
  const b = Buffer.alloc(30);
  b.write("RIFF", 0);
  b.write("WEBP", 8);
  b.write("VP8L", 12);
  b[20] = 0x2f;
  const bits = (w - 1) | ((h - 1) << 14);
  b.writeUInt32LE(bits >>> 0, 21);
  return b;
}
function webpLossy(w: number, h: number): Buffer {
  const b = Buffer.alloc(30);
  b.write("RIFF", 0);
  b.write("WEBP", 8);
  b.write("VP8 ", 12);
  b.writeUInt16LE(w, 26);
  b.writeUInt16LE(h, 28);
  return b;
}
const url = (type: string, bytes: Buffer) => `data:image/${type};base64,${bytes.toString("base64")}`;
const SVG = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>').toString("base64")}`;

test("sniffImage：PNG、JPEG、三种 WebP 的类型与宽高按文件头读出；不认识的返回 null", () => {
  assert.deepEqual(sniffImage(png(256, 256)), { type: "png", width: 256, height: 256 });
  assert.deepEqual(sniffImage(jpeg(64, 48)), { type: "jpeg", width: 64, height: 48 });
  assert.deepEqual(sniffImage(webpX(256, 200)), { type: "webp", width: 256, height: 200 });
  assert.deepEqual(sniffImage(webpLossless(64, 64)), { type: "webp", width: 64, height: 64 });
  assert.deepEqual(sniffImage(webpLossy(120, 90)), { type: "webp", width: 120, height: 90 });
  assert.equal(sniffImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), null);
  assert.equal(sniffImage(Buffer.from("GIF89a....")), null);
});

test("checkAvatarImage：只收 png / jpeg / webp；SVG、GIF、类型与内容不符、超大、超尺寸都拒绝", () => {
  assert.equal(checkAvatarImage(url("png", png(256, 256)), AVATAR_DATA_LIMITS).ok, true);
  assert.equal(checkAvatarImage(url("jpeg", jpeg(256, 256)), AVATAR_DATA_LIMITS).ok, true);
  assert.equal(checkAvatarImage(url("webp", webpX(64, 64)), AVATAR_THUMB_LIMITS).ok, true);
  const reason = (v: unknown, l = AVATAR_DATA_LIMITS) => {
    const r = checkAvatarImage(v, l);
    return r.ok ? "ok" : r.reason;
  };
  assert.equal(reason(SVG), "format", "SVG 不收（能带脚本）");
  assert.equal(reason(`data:image/gif;base64,${Buffer.from("GIF89a").toString("base64")}`), "format");
  assert.equal(reason("https://example.com/a.png"), "format", "只收内联的 data URL，不收外链");
  assert.equal(reason(url("png", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))), "mismatch", "声明 PNG、内容是 SVG");
  assert.equal(reason(url("png", jpeg(64, 64))), "mismatch", "声明 PNG、内容是 JPEG");
  assert.equal(reason(url("png", png(64, 64, 210 * 1024))), "size", "超过 200 KB");
  assert.equal(reason(url("png", png(1024, 1024))), "dimensions", "边长超过 512");
  assert.equal(reason(url("png", png(256, 256)), AVATAR_THUMB_LIMITS), "dimensions", "缩略图边长超过 128");
  assert.equal(reason(42), "format");
});

test("isSingleEmoji / isAgentIconName / avatarInitial / summarizeAvatar", () => {
  for (const e of ["📣", "👍🏽", "👩‍💻", "🇯🇵", "✍️", "1️⃣"]) assert.equal(isSingleEmoji(e), true, e);
  for (const e of ["", "a", "1", "#", "📣📊", "📣 ", "hi📣", "<img>", "活"]) assert.equal(isSingleEmoji(e), e === "📣 ", JSON.stringify(e));
  assert.equal(isAgentIconName("megaphone"), true);
  assert.equal(isAgentIconName("skull"), false);
  assert.equal(avatarInitial("活动策划助手"), "活");
  assert.equal(avatarInitial("  weekly bot"), "W");
  assert.equal(avatarInitial("週報アシスタント"), "週");
  assert.equal(avatarInitial(""), "");
  assert.deepEqual(summarizeAvatar({ type: "image", data: "data:full", thumb: "data:thumb" }), { type: "image", thumb: "data:thumb" });
  assert.deepEqual(summarizeAvatar({ type: "emoji", value: "📣" }), { type: "emoji", value: "📣" });
});

// ---- 接口
await setupTestDb("agent-avatar");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_agent_avatar";
await seedWorkspace({ workspaceId: ws, userId: "u_av_owner", name: "AV" });
await addMember(ws, "u_av_member", "member");
for (const u of ["u_av_owner", "u_av_member"]) await insertRow("auth_sessions", { token: sha(`tok_${u}`), userId: u, expiresAt: Date.now() + 3600_000 });
const call = async (user: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie: `kumi_session=tok_${user}`, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const IMAGE = { type: "image", data: url("png", png(256, 256)), thumb: url("png", png(64, 64)) };
const agent = (avatar?: unknown, o: Record<string, unknown> = {}) => ({ kind: "agent", name: "活动策划助手", data: { prompt: "你负责策划营销活动。", ...(avatar !== undefined ? { avatar } : {}), ...o } });

test("保存：图片、表情、图标头像能存；SVG、类型不符、多个表情、名单外图标返回 400", async () => {
  for (const avatar of [IMAGE, { type: "emoji", value: "📣" }, { type: "icon", value: "megaphone" }]) {
    const r = await call("u_av_owner", "/resources", "POST", agent(avatar));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.avatar, avatar);
  }
  const bad = [
    { type: "image", data: SVG, thumb: IMAGE.thumb },
    { type: "image", data: IMAGE.data, thumb: SVG },
    { type: "image", data: url("png", jpeg(256, 256)), thumb: IMAGE.thumb },
    { type: "image", data: "https://example.com/a.png", thumb: IMAGE.thumb },
    { type: "emoji", value: "📣📊" },
    { type: "emoji", value: "<b>x</b>" },
    { type: "icon", value: "skull" },
    { type: "svg", value: SVG },
  ];
  for (const avatar of bad) {
    const r = await call("u_av_owner", "/resources", "POST", agent(avatar));
    assert.equal(r.status, 400, JSON.stringify(avatar).slice(0, 80));
  }
  const svg = await call("u_av_owner", "/resources", "POST", agent({ type: "image", data: SVG, thumb: IMAGE.thumb }));
  assert.match(svg.body.error, /PNG、JPG、WebP/);
});

test("请求体上限 400 KB：40000 字的中文指令加图片头像能保存", async () => {
  const r = await call("u_av_owner", "/resources", "POST", agent(IMAGE, { prompt: "策".repeat(40000) }));
  assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 200));
});

test("摘要：bootstrap 与 GET /resources 只带 64px 缩略图（不带 256px 全图）；GET /resources/:id 是全文", async () => {
  const created = (await call("u_av_owner", "/resources", "POST", agent(IMAGE))).body;
  const boot = await call("u_av_owner", "/bootstrap");
  const inBoot = boot.body.resources.find((r: any) => r.id === created.id);
  assert.deepEqual(inBoot.data.avatar, { type: "image", thumb: IMAGE.thumb });
  assert.equal(inBoot.data._summary, true);
  const list = await call("u_av_owner", "/resources");
  assert.deepEqual(list.body.find((r: any) => r.id === created.id).data.avatar, { type: "image", thumb: IMAGE.thumb });
  const full = await call("u_av_owner", `/resources/${created.id}`);
  assert.deepEqual(full.body.data.avatar, IMAGE);
  // 拿摘要去保存会被拒（不会把全图悄悄抹掉）
  const put = await call("u_av_owner", `/resources/${created.id}`, "PUT", { kind: "agent", name: inBoot.name, data: inBoot.data });
  assert.equal(put.status, 409);
});

test("历史版本：换头像是一次保存，旧头像在版本里，回滚恢复；成员（只能使用）不能改", async () => {
  const created = (await call("u_av_owner", "/resources", "POST", agent({ type: "emoji", value: "📣" }))).body;
  const full = (await call("u_av_owner", `/resources/${created.id}`)).body;
  const changed = await call("u_av_owner", `/resources/${created.id}`, "PUT", { kind: "agent", name: full.name, data: { ...full.data, avatar: IMAGE } });
  assert.equal(changed.status, 200, JSON.stringify(changed.body).slice(0, 200));
  const cleared = await call("u_av_owner", `/resources/${created.id}`, "PUT", { kind: "agent", name: full.name, data: { ...full.data, avatar: undefined } });
  assert.equal(cleared.body.data.avatar, undefined, "恢复默认 = 不带 avatar");
  const versions = (await call("u_av_owner", `/resources/${created.id}/versions`)).body as any[];
  const avatars = versions.map((v) => v.data.avatar?.type ?? "default");
  assert.ok(avatars.includes("emoji") && avatars.includes("image"), JSON.stringify(avatars));
  const withEmoji = versions.find((v) => v.data.avatar?.type === "emoji");
  const rolled = await call("u_av_owner", `/resources/${created.id}/rollback`, "POST", { version: withEmoji.version });
  assert.equal(rolled.status, 200, JSON.stringify(rolled.body).slice(0, 200));
  assert.deepEqual(rolled.body.data.avatar, { type: "emoji", value: "📣" });
  const denied = await call("u_av_member", `/resources/${created.id}`, "PUT", { kind: "agent", name: full.name, data: { ...full.data, avatar: { type: "icon", value: "bot" } } });
  assert.equal(denied.status, 403);
});
