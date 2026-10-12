/**
 * 两个执行服务（e2b-executor / local-executor）共用的 HTTP 小工具：读正文、回 JSON、Bearer 鉴权、
 * 把 FileError / ExecutionError 序列化成 /env 协议的 { ok:false, error:{code,message,path} }。
 */
import { timingSafeEqual } from "node:crypto";

export const badRequest = (msg, status = 400) => Object.assign(new Error(msg), { status });

export const readBody = (req, maxBytes) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(badRequest("请求正文过大", 413));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

export const send = (res, status, payload) => {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
};

/** 有 token 时校验 Authorization: Bearer；长度先比，避免不同长度时提前返回泄露信息。 */
export const authorized = (req, token) => {
  if (!token) return true;
  const auth = req.headers.authorization || "";
  const got = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  return got.length === token.length && timingSafeEqual(Buffer.from(got), Buffer.from(token));
};

/** 按字节数保留输出尾部（bash 工具关心的是结尾的报错 / 最终结果）。 */
export const tailBytes = (buf, maxBytes) => {
  if (buf.length <= maxBytes) return { text: buf.toString("utf8"), truncated: false };
  return { text: buf.subarray(buf.length - maxBytes).toString("utf8"), truncated: true };
};

/** Result → 协议 JSON。error 只留 code / message / path，不带 cause（可能含宿主细节）。 */
export const resultJson = (r) =>
  r.ok
    ? { ok: true, value: r.value === undefined ? null : r.value }
    : {
        ok: false,
        error: { code: r.error.code || "unknown", message: r.error.message, ...(r.error.path ? { path: r.error.path } : {}), ...(r.error.spillPath ? { spillPath: r.error.spillPath } : {}) },
      };

/** FileInfo 里的 Uint8Array 等不可 JSON 化的东西：readBinary 走 base64。 */
export const binaryJson = (r) => (r.ok ? { ok: true, value: Buffer.from(r.value).toString("base64") } : resultJson(r));

/** 校验 /env/open 的 key：Kumi 生成的 `workspaceId/sessionId`，只允许安全字符与单层斜杠分隔。 */
export const safeKey = (key) => {
  if (typeof key !== "string" || !key || key.length > 200) return null;
  const parts = key.split("/");
  if (parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return null;
  return parts.join("/");
};

const NL = 0x0a;
const countNewlines = (buf, from = 0, to = buf.length) => {
  let n = 0;
  for (let i = from; i < to; i++) if (buf[i] === NL) n++;
  return n;
};

/**
 * 按字节保留尾部，并报告丢掉了多少（字节数 / 换行数），供调用方的输出窗口统计 skipped。
 * 切点落在 UTF-8 字符边界上（不把一个字符切成两半）。dropped 是此前已经丢掉的部分（流式保留尾部时累计）。
 */
export const tailWithOmitted = (buf, maxBytes, dropped = { bytes: 0, newlines: 0 }) => {
  let start = buf.length > maxBytes ? buf.length - maxBytes : 0;
  while (start > 0 && start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  return {
    text: buf.subarray(start).toString("utf8"),
    truncated: start > 0 || dropped.bytes > 0,
    omitted: {
      bytes: dropped.bytes + start,
      newlines: dropped.newlines + countNewlines(buf, 0, start),
      endsWithNewline: start > 0 ? buf[start - 1] === NL : !!dropped.endsWithNewline,
    },
  };
};

/** 一段输出里的换行数（流式保留尾部时累计丢弃量用）。 */
export const newlinesIn = (buf) => countNewlines(buf);
