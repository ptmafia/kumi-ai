// 只给帮助站参考生成器用（scripts/help-ref/schemas.mjs 的子进程）：把 `import { z } from "zod"` 解析成 zod 3.25 自带的 `zod/v4`（经 zod-v4-shim.mjs 补 v3 的单参数 z.record），
// 这样同一份 schema 源码按 v4 构建，就能用 v4 的 z.toJSONSchema 转成 JSON Schema（不新增依赖，不改业务代码）。
// 只影响这个子进程；服务端运行时照旧用 zod v3。
import { register } from "node:module";

const SHIM = new URL("./zod-v4-shim.mjs", import.meta.url).href;
register(
  "data:text/javascript," +
    encodeURIComponent(`export async function resolve(specifier, context, next) {
  if (specifier === "zod") return { url: ${JSON.stringify(SHIM)}, shortCircuit: true };
  return next(specifier, context);
}`),
);
