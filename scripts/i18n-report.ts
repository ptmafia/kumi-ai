// 国际化缺口报告：node --import tsx scripts/i18n-report.ts <路径前缀…>
// 列出这些路径下未翻译的中文字面量、动态 fail() 文案，以及源文案在英文 / 日文字典里缺的条目。
import { found } from "../tests/helpers/i18n-scan.ts";
import { DICTS } from "../shared/i18n/locales/index.ts";

const prefixes = process.argv.slice(2);
const mine = (file: string) => !prefixes.length || prefixes.some((p) => file.startsWith(p));
const untranslated = found.untranslated.filter((x) => mine(x));
const dynamicFail = found.dynamicFail.filter((x) => mine(x));
const missing = (lang: "en" | "ja") => [...found.keys].filter(([k, f]) => mine(f) && !(k in DICTS[lang])).map(([k, f]) => `${f}: ${k}`);
console.log(`未翻译的中文字面量：${untranslated.length}`);
for (const x of untranslated) console.log("  " + x);
console.log(`动态 fail() 文案：${dynamicFail.length}`);
for (const x of dynamicFail) console.log("  " + x);
for (const lang of ["en", "ja"] as const) {
  const m = missing(lang);
  console.log(`${lang} 缺译：${m.length}`);
  for (const x of m.slice(0, 200)) console.log("  " + x);
}
