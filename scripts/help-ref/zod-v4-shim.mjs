// zod-v4-hook.mjs 把 `zod` 指到这里：原样转出 zod 3.25 自带的 v4，只补一处 v3 写法——
// z.record(值 schema) 只给一个参数（v4 要求 z.record(键, 值)），按 v3 的含义补上字符串键。
import { z as v4 } from "zod/v4";

const record = (a, b, c) => (b === undefined || (b && !b._zod) ? v4.record(v4.string(), a, b) : v4.record(a, b, c));
export const z = new Proxy(v4, { get: (t, k) => (k === "record" ? record : t[k]) });
export default z;
