// MCP Apps 确认卡（src/mcp-app/confirm/）→ 单文件 HTML → server/mcp-server/confirm-app.generated.ts（MCP 服务端设计 §7.2）。
// 用法：npm run build:mcp-app（重新生成并写入）；npm run build:mcp-app -- --check（重新构建并比对，不一致退出 1，不写文件）。
//
// - 单独的 Vite 配置（configFile: false），不读也不影响主应用的 vite.config.ts；产物不写盘（write: false），在内存里内联。
// - JS、CSS 全部内联进一个 HTML，不引用任何外部地址（宿主按 CSP 全空加载）。
// - 译文：两遍构建。第一遍用空字典，扫出产物里实际出现的源文案；第二遍只带这些键的英文、日文译文（全部字典有 2 MB 多，
//   卡片用到的不到 1/20）。中文是源文案，不用带。
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const APP_ROOT = fileURLToPath(new URL("../src/mcp-app/confirm/", import.meta.url));
const OUT = fileURLToPath(new URL("../server/mcp-server/confirm-app.generated.ts", import.meta.url));
const check = process.argv.includes("--check");
const VIRTUAL = "\0kumi-mcp-app-dicts";
const NO_PINYIN = "\0kumi-mcp-app-no-pinyin";

/** shared/i18n/index.ts 里的 ./locales/index.ts → 只含给定译文的虚拟模块 */
function dictsPlugin(dicts) {
  return {
    name: "kumi-mcp-app-dicts",
    enforce: "pre",
    resolveId(source, importer) {
      if (importer && /[\\/]shared[\\/]i18n[\\/]/.test(importer) && /(^|[\\/])locales[\\/]index\.ts$/.test(source)) return VIRTUAL;
      // 拼音库（约 300 KB）只用于按拼音搜索、给新类型起标识：确认卡里用不到，换成不出结果的替身（搜索照常按原文匹配）
      if (source === "pinyin-pro") return NO_PINYIN;
      return null;
    },
    load(id) {
      if (id === NO_PINYIN) return `export const pinyin = (_s, o) => (o && o.type === "array" ? [] : "");\n`;
      if (id !== VIRTUAL) return null;
      return `export const MODULES = [];\nexport const DICTS = ${JSON.stringify(dicts)};\nexport const BY_MODULE = { en: {}, ja: {} };\n`;
    },
  };
}

async function bundle(dicts) {
  const res = await build({
    configFile: false,
    root: APP_ROOT,
    logLevel: "warn",
    plugins: [dictsPlugin(dicts), react(), tailwindcss()],
    resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
    define: { __PI_CORE_VERSION__: JSON.stringify(""), __APP_VERSION__: JSON.stringify("mcp-app"), "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      emptyOutDir: false,
      outDir: fileURLToPath(new URL("../node_modules/.cache/kumi-mcp-app", import.meta.url)),
      assetsInlineLimit: 100_000_000,
      cssCodeSplit: false,
      modulePreload: false,
      reportCompressedSize: false,
      rollupOptions: { output: { codeSplitting: false } },
    },
  });
  const outputs = (Array.isArray(res) ? res : [res]).flatMap((r) => r.output);
  const js = outputs.filter((o) => o.type === "chunk").map((o) => o.code);
  // --stats：列出占地方最多的模块（看包为什么大）
  if (process.argv.includes("--stats"))
    for (const c of outputs.filter((o) => o.type === "chunk"))
      console.log(
        Object.entries(c.modules)
          .map(([id, m]) => [m.renderedLength, id.replace(ROOT, "")])
          .sort((a, b) => b[0] - a[0])
          .slice(0, 40)
          .map(([n, id]) => `${Math.round(n / 1024)} KB  ${id}`)
          .join("\n"),
      );
  const css = outputs.filter((o) => o.type === "asset" && o.fileName.endsWith(".css")).map((o) => String(o.source));
  const html = outputs.find((o) => o.type === "asset" && o.fileName.endsWith(".html"));
  if (!html || js.length !== 1) throw new Error(`构建产物不对：${outputs.map((o) => o.fileName).join(", ")}`);
  return { js: js[0], css: css.join("\n"), html: String(html.source) };
}

const noClose = (s) => s.replace(/<\/(script|style)/gi, "<\\/$1");

function inline({ js, css, html }) {
  let out = html
    .replace(/\s*<script type="module"[^>]*src="[^"]*"[^>]*><\/script>/, "")
    .replace(/\s*<link rel="stylesheet"[^>]*href="[^"]*"[^>]*>/, "")
    .replace(/\s*<link rel="modulepreload"[^>]*>/g, "");
  // 用函数替换：代码里的 $&、$' 之类不能被当成替换模式
  out = out.replace("</head>", () => `<style>${noClose(css)}</style>\n</head>`).replace("</body>", () => `<script type="module">${noClose(js)}</script>\n</body>`);
  // 不引用任何外部地址：src / href 只允许 data:、# 与空
  const ext = [...out.matchAll(/\s(?:src|href)="([^"]*)"/g)].map((m) => m[1]).filter((u) => u && !u.startsWith("data:") && !u.startsWith("#"));
  if (ext.length) throw new Error("单文件 HTML 里还引用了外部地址：" + ext.join(", "));
  return out;
}

const { DICTS } = await import(new URL("../shared/i18n/locales/index.ts", import.meta.url).href);
const first = await bundle({ en: {}, ja: {} });
const pick = (lang) => Object.fromEntries(Object.entries(DICTS[lang]).filter(([k]) => first.js.includes(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const dicts = { en: pick("en"), ja: pick("ja") };
const second = await bundle(dicts);
const html = inline(second);
const file = `// 由 scripts/build-mcp-app.mjs 生成，不要手改。源文件在 src/mcp-app/confirm/（npm run build:mcp-app）。\n// i18n-ignore：整页 HTML（含译文），不是界面源文案\nexport const CONFIRM_APP_HTML = ${JSON.stringify(html)};\n`;
const kb = (n) => `${Math.round(n / 1024)} KB`;
const summary = `JS ${kb(second.js.length)} · CSS ${kb(second.css.length)} · HTML ${kb(html.length)} · 译文 en ${Object.keys(dicts.en).length} 条 / ja ${Object.keys(dicts.ja).length} 条`;
if (check) {
  let current = "";
  try {
    current = readFileSync(OUT, "utf8");
  } catch {
    // 没有文件：当作不一致
  }
  if (current !== file) {
    console.error(`server/mcp-server/confirm-app.generated.ts 不是最新的：运行 npm run build:mcp-app 重新生成（${summary}）`);
    process.exit(1);
  }
  console.log(`确认卡产物是最新的（${summary}）`);
} else {
  writeFileSync(OUT, file);
  console.log(`已写入 ${OUT.replace(ROOT, "")}（${summary}）`);
}
