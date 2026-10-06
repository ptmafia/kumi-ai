// Studio → 分发 Worker 的工具调用签名（spec 2026-10-06 §8.3）。分发 Worker（sandbox/cloudflare-dispatch/worker.js）用
// 同一个 STUDIO_DISPATCH_SECRET 以 WebCrypto 校验：HMAC-SHA256(secret, `${t}.${脚本名}.${路径}.${白名单 JSON}.${sha256(body)}`)。
// 路径（/__studio/tools/<name>）也签进去：不能把调 A 工具的签名拿去调 B 工具。
import { createHash, createHmac } from "node:crypto";

export function signToolRequest(secret: string, scriptName: string, allow: string[], body: string, t = Date.now(), path = ""): Record<string, string> {
  const allowJson = JSON.stringify(allow);
  const bodyHash = createHash("sha256").update(body).digest("hex");
  const v = createHmac("sha256", secret).update(`${t}.${scriptName}.${path}.${allowJson}.${bodyHash}`).digest("hex");
  return { "x-studio-sig": `t=${t},v=${v}`, "x-studio-allow": allowJson };
}
