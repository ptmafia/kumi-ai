import { resolve } from "node:path";
import { defineConfig } from "vite";

// base "./"：资源用相对路径，应用无论挂在哪个地址下（Kumi 的发布地址带路径前缀）都能加载
// allowedHosts: true：沙箱预览走执行服务的预览域名（如 4173-<沙箱>.preview.example.com），Vite 6 默认只放行 localhost，会回 403「Blocked request」
// 多页面：index.html 是应用页；ui/*.html 是工具界面（kumi-app.json 里工具的 ui.entry，例如 /ui/tool-view.html），新增页面在下面加一项
export default defineConfig({
  base: "./",
  build: {
    outDir: "dist",
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        "tool-view": resolve(__dirname, "ui/tool-view.html"),
      },
    },
  },
  server: { allowedHosts: true },
  preview: { allowedHosts: true },
});
