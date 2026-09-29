import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

// 数据与存储页显示的运行时版本（spec §12.5）：从 package.json 的依赖版本读，构建时注入 src/lib/buildInfo.ts
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  define: { __PI_CORE_VERSION__: JSON.stringify(pkg.dependencies["@earendil-works/pi-agent-core"]) },
  build: { outDir: "dist/client" },
  server: { host: "127.0.0.1", allowedHosts: ["terminal.local"] },
});
