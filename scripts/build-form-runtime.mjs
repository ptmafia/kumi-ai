/**
 * 把表单填写端 runtime（server/forms/runtime/src）打成两段 JS 字符串，写进 server/forms/runtime.generated.ts（入库）：
 *   STANDALONE_JS —— 公开填写页 / 预览页（server/forms/public.ts 带 nonce 内联进 HTML）
 *   EMBED_JS      —— /f/embed.js
 *   EDITOR_JS     —— 编辑器里的预览（GET /api/forms/:id/preview-html，带选中协议，server/forms/runtime/src/editor.ts）
 *
 * 生成物入库：服务端直接 import，不依赖构建顺序；tests/forms-public.test.ts 重新生成并逐字节比对，源改了忘了跑会失败。
 * `npm run build:form-runtime` 单独跑；`npm run build` 开头也会跑。
 *
 * 内联安全（照 survey-form scripts/build-runtime.mjs）：STANDALONE_JS 原样塞进 `<script>…</script>`，
 * esbuild 的 `supported: { 'inline-script': true }` 把字符串里的 `</script` 写成 `<\/script`；`<!--` 它不处理，
 * 生成后断言产物里两者都没有，出现即构建失败（让人把源码里那段文字拆开写）。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const OUT = join(root, "server/forms/runtime.generated.ts");

/**
 * shared/forms/lint.ts 为发布检查的文案引了 shared/i18n（顶层就用到全部词典，打进来有 5MB）。填写端只用 resolveAnswers 等纯函数，
 * 这里把 shared/i18n/index.ts 换成只有 interpolate / msg 的小模块（填写端的系统文案在 runtime/src/i18n.ts 自带）。
 */
const i18nStub = {
  name: "form-runtime-i18n-stub",
  setup(b) {
    b.onResolve({ filter: /\/i18n\/index\.ts$/ }, (a) => ({ path: a.path, namespace: "i18n-stub" }));
    b.onLoad({ filter: /.*/, namespace: "i18n-stub" }, () => ({
      loader: "ts",
      contents:
        "export const msg = (s: string) => s;\n" +
        "export function interpolate(s: string, p?: Record<string, unknown>) { return p ? s.replace(/\\{(\\w+)\\}/g, (m, k) => (p[k] == null ? m : String(p[k]))) : s; }\n",
    }));
  },
};

async function bundle(entry) {
  const esbuild = await import("esbuild");
  const r = await esbuild.build({
    entryPoints: [join(root, "server/forms/runtime/src", entry)],
    bundle: true,
    format: "iife",
    minify: true,
    target: "es2019",
    write: false,
    legalComments: "none",
    logLevel: "warning",
    supported: { "inline-script": true },
    plugins: [i18nStub],
  });
  const js = r.outputFiles[0].text;
  const m = /<\/script|<!--/i.exec(js);
  if (m) throw new Error(`server/forms/runtime/src/${entry} 的打包产物里出现了 \`${m[0]}\`（位置 ${m.index}），内联进 <script> 会提前结束标签：把源码里这段文字拆开写`);
  return js;
}

/** 生成文件的内容（不写盘）：测试拿它和入库文件比 */
export async function renderFormRuntime() {
  const [standalone, embed, editor] = await Promise.all([bundle("standalone.ts"), bundle("embed.ts"), bundle("editor.ts")]);
  return [
    "// 生成物，不要手改：由 scripts/build-form-runtime.mjs 从 server/forms/runtime/src 打包（npm run build:form-runtime）。",
    "",
    `export const STANDALONE_JS: string = ${JSON.stringify(standalone)};`,
    "",
    `export const EMBED_JS: string = ${JSON.stringify(embed)};`,
    "",
    `export const EDITOR_JS: string = ${JSON.stringify(editor)};`,
    "",
  ].join("\n");
}

export async function buildFormRuntime({ quiet = false } = {}) {
  const text = await renderFormRuntime();
  let same = false;
  try {
    same = readFileSync(OUT, "utf8") === text;
  } catch {
    /* 第一次生成 */
  }
  if (!same) writeFileSync(OUT, text);
  if (!quiet) console.log(`[build-form-runtime] ${(text.length / 1024).toFixed(1)} KB → server/forms/runtime.generated.ts${same ? "（无变化）" : ""}`);
  return { out: OUT, changed: !same };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await buildFormRuntime();
  } catch (e) {
    console.error(`\n[x] ${e?.message ?? e}\n`);
    process.exit(1);
  }
}
