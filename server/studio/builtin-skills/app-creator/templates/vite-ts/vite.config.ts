import { defineConfig } from "vite";

// base "./"：资源用相对路径，应用无论挂在哪个地址下（Studio 的发布地址带路径前缀）都能加载
export default defineConfig({ base: "./", build: { outDir: "dist" } });
