import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

// 工具界面（交互卡片）：kumi-app.json 里工具的 ui.entry（例如 /ui/tool-view.html）自动加进构建；没声明的页面不打包
// （ui/tool-view.html 只是示例，应用不用工具界面时它不进产物，也就不会多要权限）
function toolPages(): Record<string, string> {
  let manifest: { tools?: { ui?: { entry?: unknown } }[] };
  try {
    manifest = JSON.parse(readFileSync(resolve(__dirname, "kumi-app.json"), "utf8"));
  } catch {
    return {};
  }
  const pages: Record<string, string> = {};
  for (const tool of manifest.tools ?? []) {
    const entry = tool?.ui?.entry;
    if (typeof entry !== "string") continue;
    const file = entry.split(/[?#]/)[0].replace(/^\/+/, "");
    if (/\.html$/.test(file)) pages[file.replace(/\.html$/, "").replace(/\//g, "-")] = resolve(__dirname, file);
  }
  return pages;
}

// base "./"：资源用相对路径，应用无论挂在哪个地址下（Kumi 的发布地址带路径前缀）都能加载
// allowedHosts: true：沙箱预览走执行服务的预览域名（如 4173-<沙箱>.preview.example.com），Vite 6 默认只放行 localhost，会回 403「Blocked request」
// 多页面：index.html 是应用页；工具界面按上面的 toolPages() 自动加入；应用自己的其他页面在 input 里加一项
export default defineConfig({
  base: "./",
  build: {
    outDir: "dist",
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        ...toolPages(),
      },
    },
  },
  server: { allowedHosts: true },
  preview: { allowedHosts: true },
});
