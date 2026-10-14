// 发布门槛表报告（设计 §1.3.4，效果图 G1-gate-report）：一页静态 HTML（内联样式，420 宽时表格改成一行一张卡片）+ Markdown + JSON。
// 结论 → 计数条 → 按类别小计 → 红行（先阻塞后观察，写达标线、这次结果、证据）→ 全部行（按类别折叠）→ 环境。
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const strip = (s) => String(s ?? "").replace(/`/g, "");

export const VERDICT_TEXT = { green: "绿", red: "红", skip: "跳过（待功能）", notrun: "未跑" };

/** 汇总：阻塞绿 / 阻塞红 / 观察绿 / 观察红 / 待功能 / 未跑，与结论 */
export function summarize(rows) {
  const n = (f) => rows.filter(f).length;
  const s = {
    total: rows.length,
    blockGreen: n((r) => r.level === "block" && r.verdict === "green"),
    blockRed: n((r) => r.level === "block" && r.verdict === "red"),
    watchGreen: n((r) => r.level === "watch" && r.verdict === "green"),
    watchRed: n((r) => r.level === "watch" && r.verdict === "red"),
    pending: n((r) => r.verdict === "skip"),
    notRun: n((r) => r.verdict === "notrun"),
    noMethod: n((r) => r.verdict === "red" && r.noMethod),
  };
  s.green = s.blockGreen + s.watchGreen;
  s.red = s.blockRed + s.watchRed;
  s.releasable = s.blockRed === 0 && s.notRun === 0;
  return s;
}

const verdictBadge = (r) =>
  r.verdict === "green" ? `<span class="b g">绿</span>` : r.verdict === "red" ? `<span class="b r">${r.noMethod ? "红 · 无测法" : "红"}</span>` : r.verdict === "skip" ? `<span class="b s">待功能</span>` : `<span class="b s">未跑</span>`;

export function renderHtml(report) {
  const { rows, env, categories } = report;
  const s = summarize(rows);
  const reds = rows.filter((r) => r.verdict === "red").sort((a, b) => (a.level === b.level ? a.id.localeCompare(b.id) : a.level === "block" ? -1 : 1));
  const title = s.releasable ? "可以发布" : s.blockRed ? `不能发布：${s.blockRed} 行阻塞未过` : `还不能下结论：${s.notRun} 行未跑`;
  const tiles = [
    ["g", s.blockGreen, "阻塞 · 绿"],
    ["r", s.blockRed, "阻塞 · 红"],
    ["y", s.watchRed, "观察 · 红"],
    ["n", s.watchGreen, "观察 · 绿"],
    ["n", s.pending, "待功能（不计）"],
    ...(s.notRun ? [["n", s.notRun, "未跑"]] : []),
  ];
  const cats = Object.entries(categories).map(([id, name]) => {
    const rs = rows.filter((r) => r.category === id && r.verdict !== "skip");
    const g = rs.filter((r) => r.verdict === "green").length;
    const br = rs.filter((r) => r.verdict === "red" && r.level === "block").length;
    const wr = rs.filter((r) => r.verdict === "red" && r.level === "watch").length;
    const t = rs.length || 1;
    return { id, name, n: rs.length, g, br, wr, bar: `<div class="bar"><i class="g" style="width:${(g / t) * 100}%"></i><i class="r" style="width:${(br / t) * 100}%"></i><i class="y" style="width:${(wr / t) * 100}%"></i></div>` };
  });
  const redRow = (r) => `<tr><td class="id" data-l="编号">${esc(r.id)}</td><td data-l="行为">${esc(strip(r.behavior))}</td><td data-l="级别">${r.level === "block" ? "阻塞" : "观察"}</td><td data-l="达标线">${esc(strip(r.threshold))}</td><td data-l="这次">${esc(r.actual)}${r.reason ? `<div class="sub">原因：${esc(r.reason)}</div>` : ""}${r.suspect ? `<div class="sub">疑似位置：${esc(r.suspect)}</div>` : ""}</td><td data-l="证据" class="ev">${esc(r.evidence ?? "")}${r.repro ? `<div class="sub">复现：${esc(r.repro)}</div>` : ""}</td></tr>`;
  const allRow = (r) => `<tr><td class="id" data-l="编号">${esc(r.id)}</td><td data-l="行为">${esc(strip(r.behavior))}</td><td data-l="测法">${esc(strip(r.methodText))}</td><td data-l="级别">${r.level === "block" ? "阻塞" : "观察"}</td><td data-l="结果">${verdictBadge(r)}</td><td data-l="这次">${esc(r.actual ?? "")}</td></tr>`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kumi 发布门槛表 · 报告</title>
<style>
body{margin:0;background:#faf9f7;color:#2b2a28;font:14px/1.6 -apple-system,"PingFang SC","Hiragino Sans",system-ui,sans-serif}
main{max-width:1000px;margin:0 auto;padding:32px 20px 64px}
.k{color:#8a857c;font-size:12px}h1{font-size:24px;margin:4px 0;font-weight:600}h2{font-size:16px;margin:28px 0 10px;font-weight:600}
.meta{color:#6b665e;font-size:13px}
.tiles{display:flex;flex-wrap:wrap;gap:12px;margin:18px 0}.tile{border-radius:10px;padding:10px 16px;min-width:110px;background:#f0ede8}
.tile b{display:block;font-size:22px}.tile.g{background:#e9f1ea;color:#2f6b3a}.tile.r{background:#fbe5e2;color:#a63a2b}.tile.y{background:#fbf1de;color:#8a5a12}
.card{background:#fff;border:1px solid #ebe7e0;border-radius:12px;overflow:hidden}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:9px 12px;border-bottom:1px solid #f0ede8;vertical-align:top}th{color:#8a857c;font-weight:500;font-size:12px}
td.id{font-family:ui-monospace,Menlo,monospace;white-space:nowrap}td.ev{font-size:12px;color:#6b665e;word-break:break-all;max-width:260px}.sub{font-size:12px;color:#6b665e;margin-top:4px}td[data-l="级别"]{white-space:nowrap}
.bar{display:flex;height:6px;border-radius:3px;overflow:hidden;background:#eee;min-width:120px}.bar i{display:block}.bar .g{background:#3d8a4c}.bar .r{background:#c0412f}.bar .y{background:#c8952a}
.b{border-radius:6px;padding:1px 7px;font-size:12px;white-space:nowrap}.b.g{background:#e9f1ea;color:#2f6b3a}.b.r{background:#fbe5e2;color:#a63a2b}.b.s{background:#f0ede8;color:#6b665e}
details{margin:6px 0}summary{cursor:pointer;padding:6px 0}
.note{color:#6b665e;font-size:12px;margin-top:6px}
@media (max-width:640px){main{padding:20px 12px}table,thead,tbody,tr,td{display:block}thead{display:none}tr{border-bottom:1px solid #ebe7e0;padding:8px 4px}td{border:0;padding:2px 8px}td::before{content:attr(data-l)"：";color:#8a857c}.tiles .tile{min-width:0;flex:1 1 40%}}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
</style></head><body><main>
<div class="k">Kumi 发布门槛表 · 报告</div>
<h1>${esc(title)}</h1>
<div class="meta">${esc(env.branch)} @ ${esc(env.commit)} · ${esc(env.startedAt)}–${esc(env.finishedAt)} · 模型连接「${esc(env.modelConnection ?? "—")}」${env.model ? `（${esc(env.model)}）` : ""} · 每题 ${env.repeats} 次 · 输入 ${fmt(env.tokens?.input)}（另缓存读 ${fmt(env.tokens?.cacheRead)}）/ 输出 ${fmt(env.tokens?.output)} tokens</div>
<div class="tiles">${tiles.map(([c, v, l]) => `<div class="tile ${c}"><b>${v}</b>${esc(l)}</div>`).join("")}</div>
${s.noMethod ? `<div class="note">红行里有 ${s.noMethod} 行是「测法还没写」（设计里状态为「新」、计划 G4 的自动 / 走查测法尚未实现），同样算红。</div>` : ""}
<h2>红行</h2>
${reds.length ? `<div class="card"><table><thead><tr><th>编号</th><th>行为</th><th>级别</th><th>达标线</th><th>这次</th><th>证据</th></tr></thead><tbody>${reds.map(redRow).join("")}</tbody></table></div>` : `<div class="note">没有红行。</div>`}
<h2>按类别</h2>
<div class="card"><table><thead><tr><th>类别</th><th>行</th><th>绿</th><th>阻塞红</th><th>观察红</th><th></th></tr></thead><tbody>
${cats.map((c) => `<tr><td data-l="类别">${esc(c.id)} ${esc(c.name)}</td><td data-l="行">${c.n}</td><td data-l="绿">${c.g}</td><td data-l="阻塞红">${c.br}</td><td data-l="观察红">${c.wr}</td><td>${c.bar}</td></tr>`).join("")}
</tbody></table></div>
<div class="note">「待功能」的行（D14、E11、O 信任阶梯、P 分享卡片）这次不计。</div>
<h2>全部行</h2>
${Object.entries(categories).map(([id, name]) => `<details><summary>${esc(id)} ${esc(name)}（${rows.filter((r) => r.category === id).length} 行）</summary><div class="card"><table><thead><tr><th>编号</th><th>行为</th><th>测法</th><th>级别</th><th>结果</th><th>这次</th></tr></thead><tbody>${rows.filter((r) => r.category === id).map(allRow).join("")}</tbody></table></div></details>`).join("")}
<h2>环境</h2>
<div class="card"><table><tbody>${Object.entries(env.notes ?? {}).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</tbody></table></div>
</main></body></html>`;
}

const fmt = (n) => (n == null ? "—" : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

export function renderMarkdown(report) {
  const { rows, env, categories } = report;
  const s = summarize(rows);
  const title = s.releasable ? "可以发布" : s.blockRed ? `不能发布：${s.blockRed} 行阻塞未过` : `还不能下结论：${s.notRun} 行未跑`;
  const L = [];
  L.push(`# Kumi 发布门槛表 · 报告`, "", `**${title}**`, "");
  L.push(`${env.branch} @ ${env.commit} · ${env.startedAt}–${env.finishedAt} · 模型连接「${env.modelConnection ?? "—"}」${env.model ? `（${env.model}）` : ""} · 每题 ${env.repeats} 次`);
  L.push(`tokens：输入 ${fmt(env.tokens?.input)}（未命中缓存的部分；另有缓存读 ${fmt(env.tokens?.cacheRead)}、缓存写 ${fmt(env.tokens?.cacheWrite)}）/ 输出 ${fmt(env.tokens?.output)}`, "");
  L.push(`| 阻塞·绿 | 阻塞·红 | 观察·红 | 观察·绿 | 待功能（不计） | 未跑 |`, `|---|---|---|---|---|---|`, `| ${s.blockGreen} | ${s.blockRed} | ${s.watchRed} | ${s.watchGreen} | ${s.pending} | ${s.notRun} |`, "");
  if (s.noMethod) L.push(`红行里 ${s.noMethod} 行是「测法还没写」（设计状态「新」、计划 G4 未实现），同样算红。`, "");
  L.push(`## 按类别`, "", `| 类别 | 行 | 绿 | 阻塞红 | 观察红 |`, `|---|---|---|---|---|`);
  for (const [id, name] of Object.entries(categories)) {
    const rs = rows.filter((r) => r.category === id && r.verdict !== "skip");
    L.push(`| ${id} ${name} | ${rs.length} | ${rs.filter((r) => r.verdict === "green").length} | ${rs.filter((r) => r.verdict === "red" && r.level === "block").length} | ${rs.filter((r) => r.verdict === "red" && r.level === "watch").length} |`);
  }
  const reds = rows.filter((r) => r.verdict === "red").sort((a, b) => (a.level === b.level ? a.id.localeCompare(b.id) : a.level === "block" ? -1 : 1));
  L.push("", `## 红行（${reds.length}）`, "");
  for (const r of reds) {
    L.push(`### ${r.id} ${strip(r.behavior)}（${r.level === "block" ? "阻塞" : "观察"}${r.noMethod ? " · 无测法" : ""}）`);
    L.push(`- 达标线：${strip(r.threshold)}`, `- 这次：${r.actual}`);
    if (r.reason) L.push(`- 原因：${r.reason}`);
    if (r.repro) L.push(`- 复现：${r.repro}`);
    if (r.suspect) L.push(`- 疑似位置：${r.suspect}`);
    if (r.evidence) L.push(`- 证据：${r.evidence}`);
    L.push("");
  }
  L.push(`## 全部行`, "", `| 编号 | 行为 | 测法 | 级别 | 结果 | 这次 |`, `|---|---|---|---|---|---|`);
  for (const r of rows) L.push(`| ${r.id} | ${strip(r.behavior).replace(/\|/g, "／")} | ${strip(r.methodText).replace(/\|/g, "／")} | ${r.level === "block" ? "阻塞" : "观察"} | ${r.verdict === "red" && r.noMethod ? "红·无测法" : VERDICT_TEXT[r.verdict]} | ${String(r.actual ?? "").replace(/\|/g, "／").replace(/\n/g, " ")} |`);
  L.push("", `## 环境`, "");
  for (const [k, v] of Object.entries(env.notes ?? {})) L.push(`- ${k}：${v}`);
  return L.join("\n") + "\n";
}
