import { defineConfig } from "vite";

// base "./"：资源用相对路径，应用无论挂在哪个地址下（Studio 的发布地址带路径前缀）都能加载
// allowedHosts: true：沙箱预览走公网域名（如 4173-xxx.e2b.app），Vite 6 默认只放行 localhost，会回 403「Blocked request」
export default defineConfig({
  base: "./",
  build: { outDir: "dist" },
  server: { allowedHosts: true },
  preview: { allowedHosts: true },
});
