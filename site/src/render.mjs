// 生成三语首页（index.html / en.html / ja.html）和二级页（how*.html，见 how.mjs）。
// 只用 Node 自带模块：`node site/src/render.mjs`。生成的 HTML 提交进仓库，部署只要 site/ 下的 *.html、*.css 和 assets/。
//
// 首页的动画都是 HTML + CSS 重绘的界面（不是截图轮播），只动 transform / opacity。
// 页面里内联一段很小的脚本：按步骤给动画容器加 s1、s2… 类、做数字滚动、进入视口才播放。
// 没有脚本时显示最后一帧（容器初始带 done 类）；prefers-reduced-motion 时脚本不播放，同样停在最后一帧。
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import zh from "./copy.zh.mjs";
import en from "./copy.en.mjs";
import ja from "./copy.ja.mjs";
import "./how.mjs";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..");
const APP_URL = process.env.KUMI_APP_URL || "/"; // 注册入口（上线清单「落地页」）
const CONTACT_URL = process.env.KUMI_CONTACT_URL || APP_URL;

const LANGS = [
  { copy: zh, code: "zh", label: "中文", short: "中" },
  { copy: en, code: "en", label: "English", short: "EN" },
  { copy: ja, code: "ja", label: "日本語", short: "日" },
];
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const SCRIPT = `
(function () {
  var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce || !("IntersectionObserver" in window)) return;
  function fmt(el, v) {
    var d = +(el.getAttribute("data-dec") || 0);
    el.textContent = (el.getAttribute("data-pre") || "") + v.toFixed(d) + (el.getAttribute("data-suf") || "");
  }
  function count(el) {
    var to = +el.getAttribute("data-count"), t0 = performance.now(), dur = 900;
    (function tick(t) {
      var p = Math.min(1, Math.max(0, (t - t0) / dur));
      fmt(el, to * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(tick);
    })(t0);
  }
  function type(el) {
    var full = el.getAttribute("data-type"), i = 0;
    el.textContent = "";
    var id = setInterval(function () {
      i++; el.textContent = full.slice(0, i);
      if (i >= full.length) clearInterval(id);
    }, 70);
  }
  document.querySelectorAll("[data-seq]").forEach(function (box) {
    var steps = +box.getAttribute("data-seq"), gap = (box.getAttribute("data-gap") || "1600").split(",").map(Number);
    var hold = +(box.getAttribute("data-hold") || 3000), timer = null, step = 0, visible = false;
    box.classList.remove("done");
    box.classList.add("run");
    function clear() { for (var k = 1; k <= steps; k++) box.classList.remove("s" + k); }
    function next() {
      if (!visible) { timer = null; return; }
      if (step >= steps) { step = 0; clear(); timer = setTimeout(next, 500); return; }
      step++;
      box.classList.add("s" + step);
      box.querySelectorAll("[data-at='" + step + "']").forEach(function (el) {
        if (el.hasAttribute("data-type")) type(el);
        if (el.hasAttribute("data-count")) count(el);
      });
      timer = setTimeout(next, step >= steps ? hold : (gap[step - 1] || gap[gap.length - 1]));
    }
    new IntersectionObserver(function (es) {
      visible = es[0].isIntersecting;
      if (visible && !timer) { step = 0; clear(); timer = setTimeout(next, 300); }
    }, { threshold: 0.35 }).observe(box);
  });
})();
`;

function heroDemo(d) {
  return `<figure class="demo done" data-seq="4" data-gap="2200,2200,1400" data-hold="4200" aria-label="${esc(d.label)}">
  <div class="win">
    <div class="win-bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span class="win-title">${d.agent}</span><span class="win-linked">${d.linked}</span></div>
    <div class="win-body">
      <p class="bubble-user"><span data-at="1" data-type="${esc(d.ask)}">${d.ask}</span><span class="caret" aria-hidden="true"></span></p>
      <div class="qcard">
        <p class="qcard-title">${d.qTitle}</p>
        ${d.opts
          .map(
            (o, i) => `<div class="opt${i === 0 ? " opt-pick" : ""}"><span class="radio" aria-hidden="true"></span><span class="opt-t">${o.t}${o.rec ? ` <em>${o.rec}</em>` : ""}</span>${o.v ? `<b>${o.v}</b>` : "<b></b>"}</div>`,
          )
          .join("")}
        <svg class="cursor" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3l14 8-6 1.5L10 19z"/></svg>
      </div>
      <div class="acard">
        <p class="acard-title">${d.aTitle}</p>
        <div class="abars">${d.bars
          .map((x) => `<div class="abar"><span class="abar-t">${x.t}</span><i style="--w:${x.v / 3}"></i><b data-at="4" data-count="${x.v}" data-dec="0">${x.v}</b></div>`)
          .join("")}</div>
        <p class="src">${d.source}</p>
      </div>
    </div>
  </div>
  <figcaption class="demo-steps">${d.steps.map((s, i) => `<span class="ds ds${i + 1}"><i>${i + 1}</i>${s}</span>`).join("")}</figcaption>
</figure>`;
}

function duty(c) {
  return `<ol class="track done" data-seq="${c.flow.length}" data-gap="900" data-hold="2600">${c.flow
    .map((f, i) =>
      f.ai
        ? `<li class="tk tk-ai st${i + 1}"><span class="tk-dot" aria-hidden="true"></span><span class="tk-label">AI · ${f.ai}</span></li>`
        : `<li class="tk tk-you st${i + 1}"><span class="tk-you-badge">${c.you}</span><span class="tk-label">${f.you}</span><span class="tk-btn">${f.act}</span></li>`,
    )
    .join("")}</ol>`;
}

/** 估算一段文字在 SVG 里的宽度（CJK 按 1em，其余按 0.56em），给胶囊定宽 */
const tw = (t, size) => [...String(t)].reduce((w, ch) => w + (/[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1 : 0.56), 0) * size;

function loopFig(l) {
  // 520 × 430 的画布：左上是业务问题，右上是流入的数据，中间是逐个长出来的小关系图，右边是指标，底部是回答和飘回去的同义词
  const N = [
    [110, 200],
    [290, 200],
    [110, 290],
    [290, 290],
  ];
  const links = [
    [0, 1],
    [1, 3],
    [2, 3],
    [0, 2],
  ];
  const pill = (cls, x, y, text, size, h = 40, extra = "") => {
    const w = Math.round(tw(text, size) + 36);
    return `<g class="${cls}"${extra}><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}"/><text x="${x + w / 2}" y="${y + h / 2 + size * 0.35}" text-anchor="middle" style="font-size:${size}px">${text}</text></g>`;
  };
  const qW = Math.round(tw(l.q, 17) + 36);
  const synW = Math.round(tw(l.synonym, 15) + 32);
  const ansW = Math.round(tw(l.answer, 16) + 36);
  return `<figure class="loopfig done" data-seq="6" data-gap="1100,1100,2000,1100,1100" data-hold="3200">
  <svg viewBox="0 0 520 430" role="img" aria-label="${esc(l.label)}">
    ${pill("lf-q", 20, 20, l.q, 17, 44).replace(`width="${qW}"`, `width="${qW}"`)}
    <defs><marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#736b60"/></marker><marker id="ahg" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#2f6b3f"/></marker></defs>
    <path class="lf-ar ar2" d="M110 66 L110 176" marker-end="url(#ah)"/>
    <path class="lf-ar ar3" d="M380 92 C 345 110, 320 140, 312 176" marker-end="url(#ah)"/>
    <path class="lf-ar ar4" d="M356 230 L 386 238" marker-end="url(#ah)"/>
    <path class="lf-ar ar5" d="M448 284 L 448 364" marker-end="url(#ah)"/>
    <path class="lf-ar lf-ar-back ar6" d="M70 368 C 40 345, 50 322, 72 312" marker-end="url(#ahg)"/>
    <g class="lf-graph">
      ${links.map(([a, b], i) => `<line class="lf-link lk${i}" x1="${N[a][0]}" y1="${N[a][1]}" x2="${N[b][0]}" y2="${N[b][1]}"/>`).join("")}
      ${N.map(([x, y], i) => `<g class="lf-node nd${i}"><rect x="${x - 64}" y="${y - 20}" width="128" height="40" rx="10"/><text x="${x}" y="${y + 6}" text-anchor="middle">${l.nodes[i]}</text></g>`).join("")}
    </g>
    <g class="lf-feeds">${l.feeds.map((f, i) => pill(`lf-feed fd${i}`, 500 - Math.round(tw(f, 15) + 32), 20 + i * 44, f, 15, 34)).join("")}</g>
    <g class="lf-metric"><rect x="392" y="208" width="112" height="74" rx="12"/><text x="448" y="236" text-anchor="middle" class="lf-m-k">${l.metric}</text><text x="448" y="268" text-anchor="middle" class="lf-m-v" data-at="4" data-count="${l.metricValue}" data-dec="0">${l.metricValue}</text></g>
    ${pill("lf-answer", 500 - ansW, 370, l.answer, 16, 44)}
    ${pill("lf-syn", 20, 370, l.synonym, 15, 44)}
  </svg>
  <figcaption class="lf-stages">${l.stages.map((s, i) => `<span class="ls ls${i + 1}"><i>${i + 1}</i>${s}</span>`).join("")}</figcaption>
</figure>`;
}

function caseVisual(it) {
  if (it.kind === "dtc")
    return `<div class="cv cv-dtc done" data-seq="3" data-gap="1400,1600" data-hold="3000">
      <div class="bars">${it.bars
        .map((b) => `<div class="bar"><span class="bar-v"><span class="q">?</span><b data-at="2" data-count="${b.v}">${b.v}</b></span><i style="--h:${b.v / 3}"></i><span class="bar-t">${b.t}</span></div>`)
        .join("")}</div>
      <p class="chip">${it.chip}</p></div>`;
  if (it.kind === "store")
    return `<div class="cv cv-store done" data-seq="3" data-gap="1400,1600" data-hold="3000">
      ${it.rows.map((r) => `<div class="row${r.hi ? " row-hi" : ""}"><span>${r.t}</span><span class="row-v"><span class="q">?</span><b>${r.v}</b></span></div>`).join("")}
      <p class="chip">${it.chip}</p></div>`;
  return `<div class="cv cv-loyalty done" data-seq="3" data-gap="1400,1600" data-hold="3000">
      <p class="rate"><span class="from">${it.from}</span><span class="arrow">→</span><span class="to">${it.to}</span></p>
      <p class="state"><span class="bad">${it.bad}</span><span class="good">${it.good}</span></p></div>`;
}

function vs(v) {
  return `<div class="vs">
    <figure class="vs-col vs-other done" data-seq="3" data-gap="1200" data-hold="2600">
      <figcaption>${v.other}</figcaption>
      ${v.days.map((d, i) => `<div class="vs-msg m${i + 1}"><span class="day">${d}</span><span class="b">${v.rule}…</span></div>`).join("")}
      <p class="vs-ans">${v.otherAns}</p>
      <ul>${v.otherPts.map((p) => `<li>${p}</li>`).join("")}</ul>
    </figure>
    <figure class="vs-col vs-kumi done" data-seq="3" data-gap="1200" data-hold="2600">
      <figcaption>${v.kumi}</figcaption>
      <div class="vs-msg vs-mem"><span class="b">${v.rule}</span><span class="mem">${v.remembered}</span></div>
      ${v.days.map((d, i) => `<div class="vs-hit h${i + 1}"><span class="day">${d}</span><b>${v.kumiAns}</b><span class="srcchip">${v.src}</span></div>`).join("")}
      <ul>${v.kumiPts.map((p) => `<li>${p}</li>`).join("")}</ul>
    </figure>
  </div>`;
}

function page(L) {
  const c = L.copy;
  const code = L.code;
  const langs = LANGS.map(
    (o) =>
      `<a href="${o.copy.file}" hreflang="${o.copy.lang}" lang="${o.copy.lang}"${o.code === code ? ' aria-current="page"' : ""}><span class="lang-long">${o.label}</span><span class="lang-short" aria-hidden="true">${o.short}</span></a>`,
  ).join("");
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
  ${LANGS.map((o) => `<link rel="alternate" hreflang="${o.copy.lang}" href="${o.copy.file}">`).join("\n  ")}
  <link rel="stylesheet" href="home.css">
</head>
<body>
  <a class="skip" href="#main">${c.skip}</a>
  <header class="top">
    <div class="wrap top-in">
      <a class="brand" href="${c.file}"><img src="assets/brand/logo.svg" width="85" height="24" alt="Kumi"></a>
      <a class="top-how" href="${c.how}">${c.nav.how}</a>
      <nav class="langs" aria-label="${esc(c.nav.lang)}">${langs}</nav>
      <a class="btn btn-dark btn-sm" href="${APP_URL}">${c.nav.cta}</a>
    </div>
  </header>
  <main id="main">
    <section class="hero">
      <div class="wrap hero-in">
        <div class="hero-text">
          <h1>${c.hero.title.split("<br>").map((x) => `<span class="h-line">${x}</span>`).join(" ")}</h1>
          <p class="hero-sub">${c.hero.sub}</p>
          <p class="hero-cta"><a class="btn btn-dark" href="${APP_URL}">${c.hero.cta}</a><span>${c.hero.note}</span></p>
        </div>
        ${heroDemo(c.demo)}
      </div>
    </section>

    <section class="vs-sec" aria-labelledby="vs-t">
      <div class="wrap">
        <h2 id="vs-t">${c.vs.title}</h2>
        ${vs(c.vs)}
      </div>
    </section>

    <section class="duty" aria-labelledby="duty-t">
      <div class="wrap">
        <h2 id="duty-t">${c.duty.title}</h2>
        <p class="sub">${c.duty.sub}</p>
        ${duty(c.duty)}
      </div>
    </section>


    <section class="cases" aria-labelledby="cases-t">
      <div class="wrap">
        <h2 id="cases-t">${c.cases.title}</h2>
        <ul class="case-list">${c.cases.items
          .map(
            (it) => `<li class="case">
            <h3>${it.q}</h3>
            ${caseVisual(it)}
            <p class="case-result">${it.result}</p>
            <a class="case-zoom" href="assets/shots/${it.shot}-${code}.webp" target="_blank" rel="noopener" aria-label="${esc(it.alt)}">${c.cases.zoom} ↗</a>
          </li>`,
          )
          .join("")}</ul>
      </div>
    </section>


    <section class="loop" aria-labelledby="loop-t">
      <div class="wrap">
        <h2 id="loop-t">${c.loop.title}</h2>
        ${loopFig(c.loop)}
      </div>
    </section>

    <section class="price" aria-labelledby="price-t">
      <div class="wrap">
        <h2 id="price-t">${c.pricing.title}</h2>
        <ul class="plans">${c.pricing.plans
          .map(
            (p) => `<li class="plan${p.featured ? " plan-hi" : ""}"><h3>${p.name}</h3><p class="pp"><b>${p.price}</b>${p.contact ? "" : ` <span>${c.pricing.per}</span>`}</p><p class="pl">${p.line}</p>${
              p.cta ? `<a class="btn btn-dark" href="${APP_URL}">${p.cta}</a>` : p.contact ? `<a class="btn btn-line" href="${CONTACT_URL}">${p.contact}</a>` : ""
            }</li>`,
          )
          .join("")}</ul>
        <p class="note">${c.pricing.note}</p>
      </div>
    </section>

    <section class="end">
      <div class="wrap end-in">
        <img src="assets/brand/symbol.svg" width="48" height="48" alt="">
        <h2>${c.final.title}</h2>
        <a class="btn btn-dark btn-lg" href="${APP_URL}">${c.final.cta}</a>
        <a class="end-how" href="${c.how}">${c.final.how}</a>
      </div>
    </section>
  </main>
  <footer class="foot"><div class="wrap foot-in"><img src="assets/brand/logo.svg" width="71" height="20" alt="Kumi"><nav class="langs" aria-label="${esc(c.nav.lang)}">${langs}</nav><span>${c.footer}</span></div></footer>
  <script>${SCRIPT.trim()}</script>
</body>
</html>
`;
}

for (const L of LANGS) {
  writeFileSync(join(SITE, L.copy.file), page(L));
  console.log(`写入 site/${L.copy.file}`);
}
