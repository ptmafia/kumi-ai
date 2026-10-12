// 统计首页的可见文字量：中文、日文数汉字和假名，英文数单词。
// 「首屏」= .hero-text（标题、副标题、按钮旁的小字，不含按钮）；「整页正文」= <main> 里所有可见文字，不含按钮与「看截图」链接、不含图片替代文字。
// 用法：node site/src/count.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..");
const strip = (html) =>
  html
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<a [^>]*class="[^"]*(btn|case-zoom)[^"]*"[^>]*>[\s\S]*?<\/a>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z]+;/g, " ");
const cjk = (t) => (t.match(/[぀-ヿ㐀-鿿]/g) || []).length;
const words = (t) => (t.match(/[A-Za-z0-9][A-Za-z0-9'’.,%¥$-]*/g) || []).length;

for (const [file, lang] of [["index.html", "zh"], ["en.html", "en"], ["ja.html", "ja"]]) {
  const html = readFileSync(join(SITE, file), "utf8");
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
  const heroText = main.slice(main.indexOf('class="hero-text"'), main.indexOf('<figure class="demo'));
  const m = strip(main);
  const h = strip(heroText);
  const fmt = (t) => (lang === "en" ? `${words(t)} 词` : `${cjk(t)} 字`);
  console.log(`${file}  首屏 ${fmt(h)}  整页正文 ${fmt(m)}`);
}
