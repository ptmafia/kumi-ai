import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

// 数据与存储页显示的运行时版本（spec §12.5，pi-durable），构建时注入 src/lib/buildInfo.ts。读实际安装的那个包的 version（终审 M8）：
// package.json 里的依赖声明将来可能写成 ^0.85.1 这样的范围；读不到安装的包（没装依赖就跑配置）时才退回依赖声明
const CORE = "@earendil-works/pi-durable";
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
function coreVersion(): string {
  try {
    return readJson(`./node_modules/${CORE}/package.json`).version;
  } catch {
    return readJson("./package.json").dependencies[CORE];
  }
}

/**
 * 前端构建版本（F4）：环境变量 APP_VERSION（发布流水线给）优先，否则 package 版本 + 构建时间。
 * 注入为 __APP_VERSION__（src/lib/appVersion.ts），并写进 dist/client/version.json——服务端启动时读它，
 * 在每个 /api 响应上带 x-app-version，旧页面据此提示刷新。开发服务器里是 "dev"，不检查。
 */
export function computeAppVersion(env: Record<string, string | undefined>, pkgVersion: string, now: number): string {
  return env.APP_VERSION || `${pkgVersion}-${now.toString(36)}`;
}

/** 构建时往客户端产物根目录写 version.json */
export function versionJsonPlugin(version: string): Plugin {
  return {
    name: "kumi-app-version-json",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ version }) });
    },
  };
}

/**
 * 译文字典按语言拆分（规模化审查 S-84）：shared/i18n/index.ts 里的 `./locales/index.ts`（服务端与测试用，静态打包全部语言）
 * 在前端换成 src/lib/i18nDicts.ts——启动时只下载当前语言的那一份。
 */
export function kumiLocaleSplit(): Plugin {
  const target = fileURLToPath(new URL("./src/lib/i18nDicts.ts", import.meta.url));
  return {
    name: "kumi-locale-split",
    enforce: "pre",
    resolveId(source, importer) {
      if (source === "./locales/index.ts" && importer && /[\\/]shared[\\/]i18n[\\/]index\.ts$/.test(importer)) return target;
      return null;
    },
  };
}

export default defineConfig(({ command }) => {
  const appVersion = command === "build" ? computeAppVersion(process.env, readJson("./package.json").version, Date.now()) : "dev";
  return {
    plugins: [kumiLocaleSplit(), react(), tailwindcss(), versionJsonPlugin(appVersion)],
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    define: { __PI_CORE_VERSION__: JSON.stringify(coreVersion()), __APP_VERSION__: JSON.stringify(appVersion) },
    build: { outDir: "dist/client" },
    server: { host: "127.0.0.1", allowedHosts: ["terminal.local"] },
  };
});
