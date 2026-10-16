// 多轮往返（MRTR）的 requestState（设计 §3.3、§7.3、T5.1）：用服务端主密钥 AES-GCM 加密并认证（复用 store.encrypt），
// 内含 grant、工具名、参数哈希、动作 / 运行 id、过期时间（10 分钟）。客户端原样回传；重发时解密校验，任何一项对不上一律拒绝
// （SDK 的 requestState.verify 钩子抛错 → -32602 Invalid or expired requestState）。
import { decrypt, encrypt } from "../store.ts";
import { argsHashOf } from "../engine/approval.ts";
import type { McpState } from "./types.ts";

export const STATE_TTL_MS = 10 * 60_000;
const PREFIX = "kms1.";

export function mintState(s: Omit<McpState, "v" | "e">, now = Date.now()): string {
  return PREFIX + encrypt(JSON.stringify({ ...s, v: 1, e: now + STATE_TTL_MS }));
}

/** 解开并校验（grant 必须相同、没过期）；不合格抛错 */
export function openState(raw: string, grantId: string | undefined, now = Date.now()): McpState {
  if (typeof raw !== "string" || !raw.startsWith(PREFIX) || raw.length > 8000) throw new Error("malformed requestState");
  let s: McpState;
  try {
    s = JSON.parse(decrypt(raw.slice(PREFIX.length))) as McpState;
  } catch {
    throw new Error("requestState failed authentication");
  }
  if (!s || s.v !== 1) throw new Error("unsupported requestState");
  if (!grantId || s.g !== grantId) throw new Error("requestState belongs to another authorization");
  if (!(Number(s.e) > now)) throw new Error("requestState expired");
  return s;
}

/** 状态还要和这次调用对上：同一个工具、同样的参数 */
export function stateMatches(s: McpState, tool: string, args: unknown): boolean {
  return s.t === tool && s.h === argsHashOf(args ?? {});
}

export const hashArgs = (args: unknown) => argsHashOf(args ?? {});
