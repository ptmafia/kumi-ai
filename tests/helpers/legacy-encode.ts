// 测试用：把文字编码成旧的代码页（CP949 / Shift_JIS / GBK / Windows-1252…）。Node 的 TextEncoder 只会 UTF-8，
// 这里把 TextDecoder 反过来用：解一遍所有单字节、双字节组合，记下「字 → 字节」。
const cache = new Map<string, Map<string, number[]>>();

function table(encoding: string): Map<string, number[]> {
  const hit = cache.get(encoding);
  if (hit) return hit;
  const dec = new TextDecoder(encoding, { fatal: true });
  const map = new Map<string, number[]>();
  const put = (bytes: number[]) => {
    try {
      const s = dec.decode(new Uint8Array(bytes));
      if ([...s].length === 1 && !map.has(s)) map.set(s, bytes);
    } catch {
      /* 不是合法的字节序列 */
    }
  };
  for (let b = 0x80; b <= 0xff; b++) put([b]);
  for (let a = 0x81; a <= 0xfe; a++) for (let b = 0x40; b <= 0xfe; b++) put([a, b]);
  cache.set(encoding, map);
  return map;
}

/** 文字 → 某种代码页的字节（ASCII 原样；编不了的字抛错） */
export function encodeLegacy(text: string, encoding: string): Uint8Array {
  const map = table(encoding);
  const out: number[] = [];
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) out.push(c);
    else {
      const b = map.get(ch);
      if (!b) throw new Error(`「${ch}」编不进 ${encoding}`);
      out.push(...b);
    }
  }
  return new Uint8Array(out);
}
