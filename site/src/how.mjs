// 二级页「看看怎么做到的」：site/how.html（中文）、how-en.html、how-ja.html。由 render.mjs 一起生成。
// 只用 Node 自带模块，不需要安装依赖：`node site/src/render.mjs`。
// 生成出来的 HTML 是最终产物，提交进仓库；部署只需要 site/ 下的 *.html、styles.css 和 assets/。
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import zh from "./how.zh.mjs";
import en from "./how.en.mjs";
import ja from "./how.ja.mjs";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..");

// 上线时改成正式地址（docs/LAUNCH-CHECKLIST.md「落地页」）。
const APP_URL = process.env.KUMI_APP_URL || "/"; // 注册 / 登录入口
const CONTACT_URL = process.env.KUMI_CONTACT_URL || APP_URL; // 企业版「联系我们」

const LANGS = [
  { copy: zh, code: "zh", label: "中文", short: "中", home: "index.html" },
  { copy: en, code: "en", label: "English", short: "EN", home: "en.html" },
  { copy: ja, code: "ja", label: "日本語", short: "日", home: "ja.html" },
];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 读 WebP 的宽高（VP8 / VP8L / VP8X），给 <img> 写 width / height，避免加载时跳动 */
function webpSize(file) {
  const b = readFileSync(file);
  const kind = b.toString("ascii", 12, 16);
  if (kind === "VP8X") return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  if (kind === "VP8 ") return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  if (kind === "VP8L") {
    const bits = b.readUInt32LE(21);
    return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
  }
  throw new Error(`${file} 不是 WebP`);
}

/** 截图 + 一句说明：assets/shots/<名字>-<语言>.webp */
function shot(name, code, caption, alt) {
  const rel = `assets/shots/${name}-${code}.webp`;
  const file = join(SITE, rel);
  if (!existsSync(file)) throw new Error(`缺截图 ${rel}`);
  const { w, h } = webpSize(file);
  return `<figure class="shot"><a class="shot-frame" href="${rel}" target="_blank" rel="noopener"><img src="${rel}" width="${w}" height="${h}" alt="${esc(alt)}" loading="lazy" decoding="async"></a><figcaption>${caption}</figcaption></figure>`;
}

function vsTable(t) {
  return `<div class="table-wrap">
          <table class="vs">
            <thead><tr><td></td><th scope="col">${t.head[1]}</th><th scope="col" class="col-kumi">${t.head[2]}</th></tr></thead>
            <tbody>${t.rows.map((r) => `<tr><th scope="row">${r[0]}</th><td data-label="${esc(t.head[1])}">${r[1]}</td><td class="col-kumi" data-label="${esc(t.head[2])}">${r[2]}</td></tr>`).join("")}</tbody>
          </table>
        </div>`;
}

function page(L) {
  const c = L.copy;
  const code = L.code;
  const altLinks = LANGS.map((o) => `<link rel="alternate" hreflang="${o.copy.lang}" href="${o.copy.file}">`).join("\n  ");
  const langSwitch = LANGS.map(
    (o) =>
      `<a href="${o.copy.file}" hreflang="${o.copy.lang}" lang="${o.copy.lang}"${o.code === code ? ' aria-current="page"' : ""}><span class="lang-long">${o.label}</span><span class="lang-short" aria-hidden="true">${o.short}</span></a>`,
  ).join("");

  const scenario = (s, idx) => `
    <section class="scenario${idx % 2 ? " scenario-alt" : ""}" id="${s.id}" aria-labelledby="${s.id}-title">
      <div class="wrap">
        <p class="label">${s.label}</p>
        <h2 id="${s.id}-title">${s.title}</h2>
        <p class="context">${s.context}</p>
        <div class="scenario-body">
        <div class="split">
          <div class="split-head" aria-hidden="true"><span>${c.cols.stage}</span><span class="who who-ai">${c.cols.ai}</span><span class="who who-you">${c.cols.you}</span></div>
          <ol class="split-rows">${s.rows
            .map(
              (r, i) => `<li class="split-row">
            <h3 class="stage"><span class="stage-n" aria-hidden="true">${i + 1}</span>${c.stages[i]}</h3>
            <p class="ai"><span class="tag tag-ai">${c.cols.ai}</span>${r[0]}</p>
            <p class="you"><span class="tag tag-you">${c.cols.you}</span>${r[1]}</p>
          </li>`,
            )
            .join("")}</ol>
        </div>
        <div class="gallery">${s.shots.map((x) => shot(x.name, code, x.caption, x.alt)).join("")}</div>
        </div>
      </div>
    </section>`;

  return `<!doctype html>
<html lang="${c.lang}" class="lang-${code}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(c.title)}</title>
  <meta name="description" content="${esc(c.description)}">
  <meta name="theme-color" content="#faf8f4">
  <link rel="icon" href="assets/brand/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="assets/brand/apple-touch-icon.png">
  ${altLinks}
  <link rel="stylesheet" href="how.css">
</head>
<body>
  <a class="skip" href="#main">${c.skip}</a>
  <header class="topbar">
    <div class="wrap topbar-inner">
      <a class="brand" href="${L.home}"><img src="assets/brand/logo.svg" width="85" height="24" alt="Kumi"></a>
      <nav class="topnav" aria-label="${esc(c.nav.menu)}"><a href="${L.home}">${c.nav.home}</a><a href="#scenarios">${c.nav.scenarios}</a><a href="#why">${c.nav.why}</a><a href="#pricing">${c.nav.pricing}</a></nav>
      <nav class="langs" aria-label="${esc(c.nav.lang)}">${langSwitch}</nav>
      <a class="btn btn-primary btn-sm topbar-cta" href="${APP_URL}">${c.nav.cta}</a>
    </div>
  </header>

  <main id="main">
    <section class="hero" aria-labelledby="hero-title">
      <div class="wrap hero-grid">
        <div class="hero-text">
          <h1 id="hero-title">${c.hero.title}</h1>
          <p class="lead">${c.hero.lead}</p>
          <div class="actions">
            <a class="btn btn-primary" href="${APP_URL}">${c.hero.primary}</a>
            <a class="btn btn-secondary" href="#scenarios">${c.hero.secondary}</a>
          </div>
          <p class="fine">${c.hero.note}</p>
        </div>
        <div class="duo" aria-label="${esc(c.hero.aiLabel)} / ${esc(c.hero.youLabel)}">
          <div class="duo-col duo-ai"><h2>${c.hero.aiLabel}</h2><ul>${c.hero.ai.map((x) => `<li>${x}</li>`).join("")}</ul></div>
          <div class="duo-col duo-you"><h2>${c.hero.youLabel}</h2><ul>${c.hero.you.map((x) => `<li>${x}</li>`).join("")}</ul></div>
        </div>
      </div>
    </section>

    <section class="chat" aria-labelledby="chat-title">
      <div class="wrap">
        <h2 id="chat-title">${c.chat.title}</h2>
        ${vsTable(c.chat)}
      </div>
    </section>

    <section class="intro" id="scenarios" aria-labelledby="intro-title">
      <div class="wrap">
        <h2 id="intro-title">${c.intro.title}</h2>
        <p class="section-lead">${c.intro.lead}</p>
        <p class="model-note">${c.intro.modelNote}</p>
        <ol class="path">${c.stages.map((s) => `<li>${s}</li>`).join("")}</ol>
      </div>
    </section>
    ${c.scenarios.map(scenario).join("")}

    <section class="why" id="why" aria-labelledby="why-title">
      <div class="wrap">
        <h2 id="why-title">${c.why.title}</h2>
        <p class="section-lead">${c.why.lead}</p>
        ${vsTable(c.why)}
        <h3 class="human-title">${c.why.humanTitle}</h3>
        <ol class="human">${c.why.human.map((x) => `<li><h4>${x.t}</h4><p>${x.d}</p></li>`).join("")}</ol>
      </div>
    </section>

    <section class="trust" aria-labelledby="trust-title">
      <div class="wrap trust-inner">
        <h2 id="trust-title">${c.trust.title}</h2>
        <ul>${c.trust.items.map((x) => `<li>${x}</li>`).join("")}</ul>
      </div>
    </section>

    <section class="pricing" id="pricing" aria-labelledby="pricing-title">
      <div class="wrap">
        <h2 id="pricing-title">${c.pricing.title}</h2>
        <p class="section-lead">${c.pricing.lead}</p>
        <ul class="plans">${c.pricing.plans
          .map(
            (p, i) => `<li class="plan${p.featured ? " plan-featured" : ""}">
            <div class="plan-head"><h3>${p.name}</h3>${p.featured ? `<span class="badge">${c.pricing.recommended}</span>` : ""}</div>
            <p class="price"><span class="price-num">${p.price}</span>${i < 2 ? `<span class="price-unit">${c.pricing.perMonth}</span>` : ""}</p>
            <p class="price-yearly">${p.yearly}</p>
            <ul class="plan-features">${p.features.map((f) => `<li>${f}</li>`).join("")}</ul>
            <a class="btn ${p.featured ? "btn-primary" : "btn-secondary"} btn-block" href="${i === 2 ? CONTACT_URL : APP_URL}">${p.cta}</a>
          </li>`,
          )
          .join("")}</ul>
        <p class="fine">${c.pricing.tax}</p>
        <p class="fine">${c.pricing.free}</p>
      </div>
    </section>

    <section class="final" aria-labelledby="final-title">
      <div class="wrap final-inner">
        <img src="assets/brand/symbol.svg" width="48" height="48" alt="" class="final-mark">
        <h2 id="final-title">${c.final.title}</h2>
        <p>${c.final.lead}</p>
        <a class="btn btn-primary" href="${APP_URL}">${c.final.primary}</a>
      </div>
    </section>
  </main>

  <footer class="footer">
    <div class="wrap footer-inner">
      <img src="assets/brand/logo.svg" width="71" height="20" alt="Kumi">
      <p>${c.footer.tagline}</p>
      <nav class="langs" aria-label="${esc(c.nav.lang)}">${langSwitch}</nav>
      <p class="fine">${c.footer.rights}</p>
    </div>
  </footer>
</body>
</html>
`;
}

for (const L of LANGS) {
  writeFileSync(join(SITE, L.copy.file), page(L));
  console.log(`写入 site/${L.copy.file}`);
}
