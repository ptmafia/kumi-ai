/**
 * 对象的确定性 id 与主键串（设计 §1.7.1）：
 * - key：主键各属性的值 encodeURIComponent 后用 "|" 连接；超过 255 个字符存 "h:" + sha256。
 * - _oid：「o」+ base32(sha256(workspaceId \n type \n key)) 前 20 位。live 对象用同一算法，手动关联可以指向 live 对象，
 *   类型从 live 改成 stored 后 id 不变。
 */
import { base32, sha256, sha256Hex } from "./hash.ts";
import { AUTO_KEY, type ObjectTypeDef } from "./types.ts";

export const KEY_MAX = 255;

export const objectId = (workspaceId: string, type: string, key: string) => "o" + base32(sha256(`${workspaceId}\n${type}\n${key}`)).slice(0, 20);

/** 一个主键分量规范成字符串：字符串原样（identifier 保留前导零），数字、布尔转字符串，其余 JSON */
function part(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return JSON.stringify(v);
}

/**
 * 对象的 key。主键有分量缺值（undefined / null / 空串）时返回 null，调用方报「主键缺值」。
 * 主键是 ["_auto"] 时取 value._key（服务端生成的 uuid）。
 */
export function keyOf(t: Pick<ObjectTypeDef, "primaryKey">, value: Record<string, unknown>): string | null {
  const names = t.primaryKey.length === 1 && t.primaryKey[0] === AUTO_KEY ? ["_key"] : t.primaryKey;
  if (!names.length) return null;
  const parts: string[] = [];
  for (const n of names) {
    const v = value[n];
    if (v === undefined || v === null || v === "") return null;
    parts.push(encodeURIComponent(part(v)));
  }
  const key = parts.join("|");
  return key.length > KEY_MAX ? "h:" + sha256Hex(key) : key;
}
