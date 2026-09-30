import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

// 数据与存储页显示的运行时版本（spec §12.5），构建时注入 src/lib/buildInfo.ts。读实际安装的那个包的 version（终审 M8）：
// package.json 里的依赖声明将来可能写成 ^0.85.1 这样的范围；读不到安装的包（没装依赖就跑配置）时才退回依赖声明
const CORE = "@earendil-works/pi-agent-core";
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
function coreVersion(): string {
  try {
    return readJson(`./node_modules/${CORE}/package.json`).version;
  } catch {
    return readJson("./package.json").dependencies[CORE];
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  define: { __PI_CORE_VERSION__: JSON.stringify(coreVersion()) },
  build: { outDir: "dist/client" },
  server: { host: "127.0.0.1", allowedHosts: ["terminal.local"] },
});
