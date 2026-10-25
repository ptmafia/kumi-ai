// 错误码静态扫描（帮助站第二版蓝图 §5.2）：从 server/、shared/ 的源码里找出所有错误码字面量，
// 给生成器（errors.json）和测试（tests/help-reference.test.ts）共用。
// - api：`code: "xxx"`（ApiError / fail(…, { code }) 的 code，以及工具结果里的 code 字段）与 BILLING_ERROR_CODES；
// - oauth：OAuth 端点与 MCP 端点返回的 RFC 6749 / RFC 6750 错误（`oauthError(res, 400, "xxx"`、`error: "xxx"`）。
// 不读 .generated.ts（生成物）。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) {
      if (n !== "node_modules") walk(p, out);
    } else if (/\.tsx?$/.test(n) && !n.endsWith(".generated.ts") && !n.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

/** 扫描结果：code → { kinds: Set<"api" | "oauth">, files: Set<相对路径> } */
export function scanErrorCodes(root = ROOT) {
  const found = new Map();
  const add = (code, kind, file) => {
    const e = found.get(code) ?? { kinds: new Set(), files: new Set() };
    e.kinds.add(kind);
    e.files.add(relative(root, file));
    found.set(code, e);
  };
  for (const f of [...walk(join(root, "server")), ...walk(join(root, "shared"))]) {
    const s = readFileSync(f, "utf8");
    for (const m of s.matchAll(/\bcode: "([a-z_][a-z0-9_]*)"/g)) add(m[1], "api", f);
    const rel = relative(root, f);
    if (rel.startsWith("server/oauth-server/") || rel.startsWith("server/mcp-server/")) {
      for (const m of s.matchAll(/oauthError\(\s*\w+,\s*\d+,\s*"([a-z_]+)"/g)) add(m[1], "oauth", f);
      for (const m of s.matchAll(/\berror: "([a-z_]+)"/g)) add(m[1], "oauth", f);
    }
    if (rel === "shared/billing/errors.ts") {
      const arr = /BILLING_ERROR_CODES = \[([^\]]*)\]/.exec(s);
      for (const m of (arr?.[1] ?? "").matchAll(/"([a-z_]+)"/g)) add(m[1], "api", f);
    }
  }
  return found;
}
