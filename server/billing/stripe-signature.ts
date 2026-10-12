// Stripe webhook 签名（计划 §0.2 第 9 条；B5）：与 Stripe 官方格式一致——请求头 Stripe-Signature: t=<秒>,v1=<hex>，
// v1 = HMAC-SHA256(secret, `${t}.${原始请求体}`)。真 Stripe 与打桩（stripe-fake.ts 自签）走同一个验签函数。
import { createHmac, timingSafeEqual } from "node:crypto";

/** 时间戳与现在相差超过 5 分钟拒绝（防重放；Stripe 官方 SDK 的默认值） */
export const SIGNATURE_TOLERANCE_S = 300;

export function signStripePayload(payload: string, secret: string, atMs: number): string {
  const t = Math.floor(atMs / 1000);
  const v1 = createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

/** 签名对且没过期返回 true；任何一项不对都是 false（调用方回 400） */
export function verifyStripeSignature(rawBody: Buffer | string, header: string, secret: string, nowMs: number): boolean {
  if (!header || !secret) return false;
  let t = NaN;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t") t = Number(v);
    else if (k === "v1") sigs.push(v);
  }
  if (!Number.isFinite(t) || !sigs.length) return false;
  if (Math.abs(nowMs / 1000 - t) > SIGNATURE_TOLERANCE_S) return false;
  const body = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.${body}`).digest("hex"), "utf8");
  return sigs.some((s) => {
    const got = Buffer.from(s, "utf8");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}
