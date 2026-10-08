// 浏览器里的译文字典（规模化审查 S-84）：shared/i18n/locales/index.ts 在前端构建时被替换成这个文件（vite.config.ts 的 kumiLocaleSplit），
// 英文、日文字典不再打进入口包——启动时只按当前语言下载一份（中文不用下载），之后 t() 照常同步翻译。
// main.tsx 等字典装好才加载应用本体：模块顶层的 t()（菜单文案常量等）求值时字典已经在了。
export const MODULES = [] as const;
export const DICTS: Record<"en" | "ja", Record<string, string>> = { en: {}, ja: {} };
export const BY_MODULE: Record<"en" | "ja", Record<string, Record<string, string>>> = { en: {}, ja: {} };

export async function loadDicts(locale: string): Promise<void> {
  if (locale === "en") Object.assign(DICTS.en, (await import("./locale-en")).default);
  else if (locale === "ja") Object.assign(DICTS.ja, (await import("./locale-ja")).default);
}
