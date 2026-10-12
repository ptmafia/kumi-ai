// 用同一个模板生成三语落地页：site/index.html（中文）、site/en.html、site/ja.html。
// 只用 Node 自带模块，不需要安装依赖：`node site/src/render.mjs`。
// 生成出来的 HTML 是最终产物，提交进仓库；部署只需要 site/ 下的 *.html、styles.css 和 assets/。
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import zh from "./copy.zh.mjs";
import en from "./copy.en.mjs";
import ja from "./copy.ja.mjs";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..");

// 上线时改成正式地址（docs/LAUNCH-CHECKLIST.md「落地页」）。
const APP_URL = process.env.KUMI_APP_URL || "/"; // 注册 / 登录入口
const CONTACT_URL = process.env.KUMI_CONTACT_URL || APP_URL; // 企业版「联系我们」

const LANGS = [
  { copy: zh, code: "zh", label: "中文", short: "中" },
  { copy: en, code: "en", label: "English", short: "EN" },
  { copy: ja, code: "ja", label: "日本語", short: "日" },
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

/** 截图：assets/shots/<名字>-<语言>.webp */
function shot(name, code, alt, { eager = false, cls = "" } = {}) {
  const rel = `assets/shots/${name}-${code}.webp`;
  const file = join(SITE, rel);
  if (!existsSync(file)) throw new Error(`缺截图 ${rel}`);
  const { w, h } = webpSize(file);
  return `<figure class="shot ${cls}"><a class="shot-link" href="${rel}" target="_blank" rel="noopener"><img src="${rel}" width="${w}" height="${h}" alt="${esc(alt)}"${eager ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async"></a></figure>`;
}

function loopDiagram(d) {
  // 圆心 (280,225)、半径 150；三个节点在 -90°、30°、150°。
  const lines = (arr, x, y, anchor, cls) =>
    `<text x="${x}" y="${y}" text-anchor="${anchor}" class="${cls}">${arr.map((t, i) => `<tspan x="${x}" dy="${i ? "1.35em" : 0}">${esc(t)}</tspan>`).join("")}</text>`;
  const node = (x, y, n, label) =>
    `<g class="loop-node"><circle cx="${x}" cy="${y}" r="48"/><text x="${x}" y="${y - 8}" text-anchor="middle" class="loop-num">0${n}</text><text x="${x}" y="${y + 16}" text-anchor="middle" class="loop-label">${esc(label)}</text></g>`;
  return `<svg class="loop-svg" viewBox="-30 0 620 470" role="img" aria-labelledby="loop-title">
  <title id="loop-title">${esc(d.label)}</title>
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" class="loop-arrow"/></marker>
    <marker id="arrow-back" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" class="loop-arrow-back"/></marker>
  </defs>
  <circle cx="280" cy="225" r="150" class="loop-track"/>
  <path d="M341 88 A150 150 0 0 1 429.2 240.7" class="loop-arc" marker-end="url(#arrow)"/>
  <path d="M368.2 346.4 A150 150 0 0 1 191.8 346.4" class="loop-arc" marker-end="url(#arrow)"/>
  <path d="M130.8 240.7 A150 150 0 0 1 219 88" class="loop-arc loop-arc-back" marker-end="url(#arrow-back)"/>
  <circle cx="280" cy="225" r="70" class="loop-center"/>
  <text x="280" y="222" text-anchor="middle" class="loop-center-title">${esc(d.center)}</text>
  <text x="280" y="246" text-anchor="middle" class="loop-center-sub">${esc(d.centerSub)}</text>
  ${node(280, 75, 1, d.nodes[0])}
  ${node(410, 300, 2, d.nodes[1])}
  ${node(150, 300, 3, d.nodes[2])}
  ${lines(d.arc1, 448, 140, "start", "loop-note")}
  ${lines(d.arc2, 280, 412, "middle", "loop-note")}
  ${lines([...d.arc3, "↺ " + d.back], 112, 118, "end", "loop-note loop-note-back")}
</svg>`;
}

function page(L) {
  const c = L.copy;
  const code = L.code;
  const altLinks = LANGS.map((o) => `<link rel="alternate" hreflang="${o.copy.lang}" href="${o.copy.file}">`).join("\n  ");
  const langSwitch = LANGS.map(
    (o) =>
      `<a href="${o.copy.file}" hreflang="${o.copy.lang}" lang="${o.copy.lang}"${o.code === code ? ' aria-current="page"' : ""}><span class="lang-long">${o.label}</span><span class="lang-short" aria-hidden="true">${o.short}</span></a>`,
  ).join("");
  const row = (r, i, extraCls = "") => `
      <div class="feature ${r.wide ? "feature-wide" : i % 2 ? "feature-flip" : ""} ${extraCls}">
        <div class="feature-text">
          <h3>${r.t}</h3>
          <p>${r.d}</p>
        </div>
        ${shot(r.shot, code, r.alt)}
      </div>`;
  const cards = (arr, cls = "") => `<ul class="cards ${cls}">${arr.map((x) => `<li class="card"><h3>${x.t}</h3><p>${x.d}</p></li>`).join("")}</ul>`;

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
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <a class="skip" href="#main">${c.skip}</a>
  <header class="topbar">
    <div class="wrap topbar-inner">
      <a class="brand" href="${c.file}"><img src="assets/brand/logo.svg" width="85" height="24" alt="Kumi"></a>
      <nav class="topnav" aria-label="${esc(c.nav.menu)}">
        <a href="#build">${c.nav.build}</a><a href="#process">${c.nav.process}</a><a href="#consume">${c.nav.consume}</a><a href="#loop">${c.nav.loop}</a><a href="#pricing">${c.nav.pricing}</a>
      </nav>
      <nav class="langs" aria-label="${esc(c.nav.lang)}">${langSwitch}</nav>
      <a class="btn btn-primary btn-sm topbar-cta" href="${APP_URL}">${c.nav.cta}</a>
    </div>
  </header>

  <main id="main">
    <section class="hero" aria-labelledby="hero-title">
      <div class="wrap hero-grid">
        <div class="hero-text">
          <p class="eyebrow">${c.hero.eyebrow}</p>
          <h1 id="hero-title">${c.hero.title}</h1>
          <p class="lead">${c.hero.lead}</p>
          <div class="plain"><strong>${c.hero.plainLabel}</strong><span>${c.hero.plain}</span></div>
          <div class="actions">
            <a class="btn btn-primary" href="${APP_URL}">${c.hero.primary}</a>
            <a class="btn btn-secondary" href="#loop">${c.hero.secondary}</a>
          </div>
          <p class="fine">${c.hero.note}</p>
        </div>
        ${shot("answer-card", code, c.hero.shotAlt, { eager: true, cls: "shot-hero" })}
      </div>
      <div class="wrap">
        <ol class="flow" aria-label="${esc(c.hero.flowLabel)}">${c.hero.flow.map((f, i) => `<li${i === c.hero.flow.length - 1 ? ' class="flow-back"' : ""}>${f}</li>`).join("")}</ol>
      </div>
    </section>

    <section class="section problem" aria-labelledby="problem-title">
      <div class="wrap">
        <p class="kicker">${c.problem.kicker}</p>
        <h2 id="problem-title">${c.problem.title}</h2>
        <ul class="cards cards-4">${c.problem.items.map((x, i) => `<li class="card card-problem"><span class="card-index" aria-hidden="true">${i + 1}</span><h3>${x.t}</h3><p>${x.d}</p></li>`).join("")}</ul>
        <p class="answer">${c.problem.answer}</p>
        <h3 class="compare-title">${c.problem.compare.title}</h3>
        <div class="compare-wrap">
          <table class="compare">
            <thead><tr>${c.problem.compare.head.map((h, i) => (i ? `<th scope="col"${i === 2 ? ' class="col-kumi"' : ""}>${h}</th>` : `<td></td>`)).join("")}</tr></thead>
            <tbody>${c.problem.compare.rows
              .map((row) => `<tr><th scope="row">${row[0]}</th><td data-label="${esc(c.problem.compare.head[1])}">${row[1]}</td><td class="col-kumi" data-label="${esc(c.problem.compare.head[2])}">${row[2]}</td></tr>`)
              .join("")}</tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="section" id="build" aria-labelledby="build-title">
      <div class="wrap">
        <p class="kicker">${c.build.kicker}</p>
        <h2 id="build-title">${c.build.title}</h2>
        <p class="section-lead">${c.build.lead}</p>
        ${c.build.rows.map((r, i) => row(r, i)).join("")}
      </div>
    </section>

    <section class="section section-alt" id="process" aria-labelledby="process-title">
      <div class="wrap">
        <p class="kicker">${c.process.kicker}</p>
        <h2 id="process-title">${c.process.title}</h2>
        <p class="section-lead">${c.process.lead}</p>
        ${cards(c.process.cards, "cards-auto")}
        ${row(c.process.rule, 1, "feature-spaced")}
      </div>
    </section>

    <section class="section" id="consume" aria-labelledby="consume-title">
      <div class="wrap">
        <p class="kicker">${c.consume.kicker}</p>
        <h2 id="consume-title">${c.consume.title}</h2>
        <p class="section-lead">${c.consume.lead}</p>
        ${c.consume.rows.map((r, i) => row(r, i)).join("")}
        ${cards(c.consume.cards, "cards-4 cards-spaced")}
      </div>
    </section>

    <section class="section section-alt" id="loop" aria-labelledby="loop-heading">
      <div class="wrap">
        <p class="kicker">${c.loop.kicker}</p>
        <h2 id="loop-heading">${c.loop.title}</h2>
        <p class="section-lead">${c.loop.lead}</p>
        <div class="loop-grid">
          <div class="loop-figure">${loopDiagram(c.loop.diagram)}</div>
          <ul class="loop-list">${c.loop.items.map((x) => `<li><h3>${x.t}</h3><p>${x.d}</p></li>`).join("")}</ul>
        </div>
        ${shot("changes", code, c.loop.alt, { cls: "shot-wide" })}
      </div>
    </section>

    <section class="section" id="scenarios" aria-labelledby="scenarios-title">
      <div class="wrap">
        <p class="kicker">${c.scenarios.kicker}</p>
        <h2 id="scenarios-title">${c.scenarios.title}</h2>
        <p class="section-lead">${c.scenarios.lead}</p>
        <ul class="cards cards-auto scenarios">${c.scenarios.items
          .map((x) => `<li class="card"><h3>${x.t}</h3><dl><dt>${c.scenarios.askLabel}</dt><dd>${x.q}</dd><dt>${c.scenarios.hasLabel}</dt><dd>${x.o}</dd></dl></li>`)
          .join("")}</ul>
      </div>
    </section>

    <section class="section section-alt" id="trust" aria-labelledby="trust-title">
      <div class="wrap">
        <p class="kicker">${c.trust.kicker}</p>
        <h2 id="trust-title">${c.trust.title}</h2>
        <div class="trust-grid">
          <ul class="trust-list">${c.trust.items.map((x) => `<li><h3>${x.t}</h3><p>${x.d}</p></li>`).join("")}</ul>
          ${shot("consent", code, c.trust.alt)}
        </div>
      </div>
    </section>

    <section class="section" id="pricing" aria-labelledby="pricing-title">
      <div class="wrap">
        <p class="kicker">${c.pricing.kicker}</p>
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
        <p class="fine pricing-note">${c.pricing.tax}</p>
        <p class="fine pricing-note">${c.pricing.free}</p>
      </div>
    </section>

    <section class="final" aria-labelledby="final-title">
      <div class="wrap final-inner">
        <img src="assets/brand/symbol.svg" width="56" height="56" alt="" class="final-mark">
        <h2 id="final-title">${c.final.title}</h2>
        <p>${c.final.lead}</p>
        <div class="steps">
          <h3>${c.final.stepsTitle}</h3>
          <ol>${c.final.steps.map((s) => `<li>${s}</li>`).join("")}</ol>
          ${c.final.stepsNote ? `<p class="fine">${c.final.stepsNote}</p>` : ""}
        </div>
        <div class="actions actions-center">
          <a class="btn btn-primary" href="${APP_URL}">${c.final.primary}</a>
          <a class="btn btn-secondary" href="#main">${c.final.secondary}</a>
        </div>
      </div>
    </section>
  </main>

  <footer class="footer">
    <div class="wrap footer-inner">
      <img src="assets/brand/logo.svg" width="71" height="20" alt="Kumi">
      <p>${c.footer.tagline}</p>
      <nav class="langs langs-footer" aria-label="${esc(c.nav.lang)}">${langSwitch}</nav>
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
