// 产品稳定性审查 · 本体浏览（组 evals-ontology）：指标试算核对种子、列表 / 详情 / 对象、规则、版本历史、45 类型规模接口耗时。
// 用法：cd /tmp/kumi-stabp/scripts/stability/product && node --import tsx eo-onto.mjs（不用模型）
// 结束时把 45 / 4 类型场景的 id 写进 /tmp/stab-product/eo-onto/ids.json，给 eo-ui.mjs 用（服务留着由 eo-ui 起）。
import { makeCopy, Server, roles, runCase, log, sleep, expect, seed, record, PROOT } from "./plib.mjs";
import { scaleDef, smallDef } from "./eo-defs.mjs";
import { writeFileSync } from "node:fs";

const FILE = `${PROOT}/runs-evals-ontology.jsonl`;
const M = "ontology";
const S = seed();
const X = S.expected;
const dir = makeCopy("eo-onto");
const srv = new Server(dir);
log("起服务", await srv.start(), srv.base, "pid", srv.pid);
const R = await roles(srv.base);
const O = R.owner;
const D11 = S.ontologies["双 11 投放"].id, P618 = S.ontologies["618 投放"].id, PTS = S.ontologies["会员积分"].id;
const near = (a, b, d = 2) => typeof a === "number" && Math.abs(Number(a.toFixed(d)) - b) < 10 ** -d / 2 + 1e-9;

// ───────── O1 指标试算核对种子 ─────────
await runCase(M, "O1 指标试算：双 11 / 618 / 会员积分 种子期望逐一比对", 3, async () => {
  const bad = [];
  const got = [];
  const tr = async (ont, metric, period, groupBy) => {
    const r = await O.api(`/ontology/metrics/${metric}/try`, "POST", { ontology: ont, period, ...(groupBy ? { groupBy } : {}) });
    if (r.status !== 200) bad.push(`${metric} → ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    return r.body;
  };
  const cmp = (label, v, want, d = 2) => { got.push(`${label}=${typeof v === "number" ? +v.toFixed(d) : v}`); if (!near(v, want, d)) bad.push(`${label} 期望 ${want} 实际 ${v}`); };
  const d11 = { from: "2025-11-01", to: "2025-11-11" };
  const pl = (rows, p) => rows?.find((x) => Object.values(x.group)[0] === p)?.value;
  let r = await tr(D11, "d11_spend", d11, ["double11.campaign.platform"]);
  cmp("双11花费", r?.total?.value, X.double11.all.spend, 0); cmp("双11 Meta 花费", pl(r?.rows, "meta"), X.double11.meta.spend, 0); cmp("双11 Google 花费", pl(r?.rows, "google_ads"), X.double11.google.spend, 0);
  r = await tr(D11, "d11_platform_roas", d11, ["double11.campaign.platform"]);
  cmp("双11平台ROAS", r?.total?.value, X.double11.all.platformRoas); cmp("Meta平台ROAS", pl(r?.rows, "meta"), X.double11.meta.platformRoas); cmp("Google平台ROAS", pl(r?.rows, "google_ads"), X.double11.google.platformRoas);
  r = await tr(D11, "d11_attributed_roas", d11, ["double11.campaign.platform"]);
  cmp("双11归因ROAS", r?.total?.value, X.double11.all.attributedRoas); cmp("Meta归因ROAS", pl(r?.rows, "meta"), X.double11.meta.attributedRoas); cmp("Google归因ROAS", pl(r?.rows, "google_ads"), X.double11.google.attributedRoas);
  const p618 = { from: "2026-06-01", to: "2026-06-18" };
  r = await tr(P618, "p618_spend", p618, ["promo618.campaign.platform"]);
  cmp("618花费", r?.total?.value, X.promo618.all.spend, 0); cmp("618 Meta 花费", pl(r?.rows, "meta"), X.promo618.meta.spend, 0); cmp("618 Google 花费", pl(r?.rows, "google_ads"), X.promo618.google.spend, 0);
  r = await tr(P618, "p618_platform_roas", p618, ["promo618.campaign.platform"]);
  cmp("618平台ROAS", r?.total?.value, X.promo618.all.platformRoas); cmp("618 Meta ROAS", pl(r?.rows, "meta"), X.promo618.meta.platformRoas); cmp("618 Google ROAS", pl(r?.rows, "google_ads"), X.promo618.google.platformRoas);
  const pm = X.points.month;
  const lv = ["points.member.level"];
  const reg = async (m) => pl((await tr(PTS, m, pm, lv))?.rows, "普通");
  cmp("普通会员人均订单（÷有订单）", await reg("pts_avg_order_per_buyer"), X.points.regular.avgOrderPerBuyer);
  cmp("普通会员人均订单（÷全部）", await reg("pts_avg_order_per_member"), X.points.regular.avgOrderPerMember);
  cmp("普通会员人均兑换（÷有兑换）", await reg("pts_avg_redeem_per_redeemer"), X.points.regular.avgRedeemPerRedeemer);
  cmp("普通会员人均兑换（÷全部）", await reg("pts_avg_redeem_per_member"), X.points.regular.avgRedeemPerMember);
  cmp("普通会员订单金额", await reg("pts_order_amount_total"), X.points.regular.orderAmount, 0);
  // 错误输入：不存在的指标、期间格式错
  const e1 = await O.api(`/ontology/metrics/no_such_metric/try`, "POST", { ontology: D11, period: d11 });
  if (e1.status < 400 || e1.status >= 500 || !e1.body?.error) bad.push(`不存在的指标 → ${e1.status} ${JSON.stringify(e1.body).slice(0, 120)}`);
  const e2 = await O.api(`/ontology/metrics/d11_spend/try`, "POST", { ontology: D11, period: { from: "2025/11/01", to: "x" } });
  if (e2.status !== 400) bad.push(`期间格式错 → ${e2.status}`);
  const e3 = await O.api(`/ontology/metrics/d11_spend/try`, "POST", { ontology: D11, period: { from: "2025-11-11", to: "2025-11-01" } });
  got.push(`倒置期间→${e3.status}${e3.status === 200 ? " total=" + e3.body?.total?.value : " " + (e3.body?.error ?? "")}`);
  const v = await R.viewer.api(`/ontology/metrics/d11_spend/try`, "POST", { ontology: D11, period: d11 });
  got.push(`viewer 试算→${v.status}`);
  return { ok: !bad.length, detail: (bad.join("；") || "") + " | " + got.join(" ") + ` | e1=${e1.body?.error}` };
}, FILE);

// ───────── O2 列表 / 详情 / 对象 ─────────
await runCase(M, "O2 本体列表、详情、对象列表与对象详情（双 11）、角色可见", 3, async () => {
  const bad = [];
  const ov = await O.ok("/ontology");
  if (!ov.scenarios?.some((s) => s.id === D11) || !ov.core) bad.push("总览缺公共本体或双 11");
  const d = await O.ok(`/ontology/${D11}`);
  const def = d.data.published;
  if (def?.types?.length !== 2 || def.metrics.length !== 3) bad.push("双 11 详情类型 / 指标数不对");
  const list = await O.ok(`/ontology/objects/double11.campaign?limit=50`);
  if (list.rows?.length !== X.double11.campaigns) bad.push(`双 11 广告活动 ${list.rows?.length} 个，期望 ${X.double11.campaigns}`);
  const first = list.rows?.[0];
  const oid = first?._oid ?? first?.oid ?? first?.id;
  const one = await O.api(`/ontology/objects/double11.campaign/${oid}`);
  if (one.status !== 200) bad.push(`对象详情 ${oid} → ${one.status}`);
  const rel = await O.api(`/ontology/objects/double11.campaign/${oid}/related`);
  if (rel.status !== 200) bad.push(`对象关系 → ${rel.status}`);
  const relN = rel.body?.groups?.reduce((n, g) => n + (g.items?.length ?? g.total ?? 0), 0);
  const ver = await O.api(`/ontology/objects/double11.campaign/${oid}/versions`);
  if (ver.status !== 200) bad.push(`对象版本 → ${ver.status}`);
  // 分页：limit 5 翻完应该是 20 个不重复
  const seen = new Set();
  let cur = null, pages = 0;
  do { const p = await O.ok(`/ontology/objects/double11.campaign?limit=5${cur ? "&cursor=" + encodeURIComponent(cur) : ""}`); p.rows.forEach((x) => seen.add(x._oid ?? x.id)); cur = p.nextCursor; pages++; } while (cur && pages < 10);
  if (seen.size !== X.double11.campaigns) bad.push(`翻页得到 ${seen.size} 个不重复对象（${pages} 页）`);
  const nf = await O.api(`/ontology/objects/double11.campaign/obj_nonexistent`);
  if (nf.status !== 404) bad.push(`不存在的对象 → ${nf.status}`);
  for (const role of ["editor", "member", "viewer"]) {
    const r = await R[role].api(`/ontology/objects/double11.campaign?limit=5`);
    const dd = await R[role].api(`/ontology/${D11}`);
    if (r.status !== 200 || dd.status !== 200) bad.push(`${role} 看对象 ${r.status} / 看详情 ${dd.status}`);
  }
  const vw = await R.viewer.api(`/ontology/objects/double11.campaign`, "POST", { value: { platform: "meta", external_id: "x", name: "越权" } });
  if (vw.status !== 403) bad.push(`viewer 新建对象 → ${vw.status}`);
  return { ok: !bad.length, detail: (bad.join("；") || "") + ` | 关系 ${rel.body?.groups?.length} 组 ${relN} 项，对象字段 ${Object.keys(first ?? {}).slice(0, 8).join(",")}`, ids: { oid } };
}, FILE);

// ───────── O3 规则 ─────────
await runCase(M, "O3 规则列表（自动规则 + 验证规则违反数）、角色可见", 3, async () => {
  const bad = [];
  const r = await O.ok(`/ontology/${D11}/rules`);
  const rule = r.rules?.find((x) => x.id === S.rules["ROAS 连续 3 天低于 1.5"]);
  if (!rule) bad.push("双 11 的自动规则不在列表里");
  else if (!rule.sentence || /[a-z_]+\.[a-z_]+|daysInRow/.test(rule.sentence)) bad.push("规则句子露出技术标识：" + rule.sentence);
  const runs = await O.api(`/ontology/rules/${rule?.id}/runs`);
  if (runs.status !== 200) bad.push("规则运行记录 → " + runs.status);
  const v = await O.api(`/ontology/${D11}/violations`);
  if (v.status !== 200) bad.push("验证规则违反数 → " + v.status);
  for (const role of ["member", "viewer"]) {
    const x = await R[role].api(`/ontology/${D11}/rules`);
    if (x.status !== 200) bad.push(`${role} 看规则 → ${x.status}`);
    else if (x.body.rules?.some((y) => y.canManage)) bad.push(`${role} 看到 canManage=true`);
  }
  const p = await R.viewer.api(`/ontology/rules/${rule?.id}`, "PATCH", { status: "paused" });
  if (p.status < 400) bad.push(`viewer 暂停规则 → ${p.status}`);
  return { ok: !bad.length, detail: (bad.join("；") || "") + ` | 规则 ${r.rules?.length} 条：「${rule?.sentence}」；运行记录 ${runs.body?.runs?.length}` };
}, FILE);

// ───────── O4 版本历史：看旧版本、对比、回滚 ─────────
await runCase(M, "O4 版本历史：发布 v1→v2、看旧版本、对比、回滚（含草稿有改动时回滚）", 3, async (i) => {
  const bad = [];
  const slug = `ver${i}_${Date.now() % 100000}`;
  const sc = await O.ok("/ontology/scenarios", "POST", { name: `版本测试 ${i}`, slug });
  const def1 = smallDef(slug);
  let d = await O.ok(`/ontology/${sc.id}/import`, "POST", { definition: def1, expectedDraftHash: sc.data.draftHash });
  d = await O.ok(`/ontology/${sc.id}/publish`, "POST", { expectedDraftHash: d.data.draftHash });
  const def2 = structuredClone(def1);
  def2.metrics = def2.metrics.slice(0, 3);
  def2.types[0].title = "改过的类型名";
  d = await O.ok(`/ontology/${sc.id}/import`, "POST", { definition: def2, expectedDraftHash: d.data.draftHash });
  d = await O.ok(`/ontology/${sc.id}/publish`, "POST", { expectedDraftHash: d.data.draftHash });
  const vs = await O.ok(`/ontology/${sc.id}/versions`);
  if (vs.length !== 2 || vs[0].v !== 2) bad.push("版本列表 " + JSON.stringify(vs.map((x) => x.v)));
  const e1 = await O.ok(`/ontology/${sc.id}/export?v=1`);
  const e2 = await O.ok(`/ontology/${sc.id}/export?v=2`);
  if (e1.definition.metrics.length !== def1.metrics.length || e2.definition.metrics.length !== 3) bad.push(`旧版本内容不对 v1 指标 ${e1.definition.metrics.length} v2 ${e2.definition.metrics.length}`);
  if (e1.definition.types[0].title === "改过的类型名") bad.push("v1 导出里出现了 v2 的改动");
  const e9 = await O.api(`/ontology/${sc.id}/export?v=9`);
  if (e9.status !== 404) bad.push("不存在的版本 → " + e9.status);
  // 第 3 次：草稿有没发布的改动时回滚
  if (i === 3) {
    const def3 = structuredClone(def2);
    def3.types[1].title = "草稿里没发布的改动";
    d = await O.ok(`/ontology/${sc.id}/import`, "POST", { definition: def3, expectedDraftHash: d.data.draftHash });
  }
  const rb = await O.api(`/ontology/${sc.id}/rollback`, "POST", { v: 1 });
  if (rb.status !== 200 || rb.body.v !== 3) bad.push(`回滚 → ${rb.status} v=${rb.body?.v} ${JSON.stringify(rb.body).slice(0, 160)}`);
  const vs2 = await O.ok(`/ontology/${sc.id}/versions`);
  if (vs2[0]?.kind !== "rollback" || vs2[0]?.definitionHash !== vs.find((x) => x.v === 1)?.definitionHash) bad.push(`回滚版本 ${JSON.stringify(vs2[0])} 与 v1 哈希不同（v1 ${vs.find((x) => x.v === 1)?.definitionHash}）`);
  const now = await O.ok(`/ontology/${sc.id}`);
  const draftTitle1 = now.data.draft?.types?.[1]?.title;
  const pubMetrics = now.data.published?.metrics?.length;
  if (pubMetrics !== def1.metrics.length) bad.push(`回滚后已发布指标 ${pubMetrics} 期望 ${def1.metrics.length}`);
  const tm = def1.metrics.find((m) => !def2.metrics.some((x) => x.name === m.name));
  const t = await O.api(`/ontology/metrics/${tm.name}/try`, "POST", { ontology: sc.id, period: "last_30_days" });
  if (t.status !== 200) bad.push(`回滚后 v1 才有的指标 ${tm.name} 试算 → ${t.status} ${JSON.stringify(t.body).slice(0, 120)}`);
  const vv = await R.viewer.api(`/ontology/${sc.id}/rollback`, "POST", { v: 2 });
  if (vv.status !== 403 && vv.status !== 404) bad.push("viewer 回滚 → " + vv.status);
  return { ok: !bad.length, detail: (bad.join("；") || "") + ` | 回滚后草稿第 2 个类型名「${draftTitle1}」${i === 3 ? "（回滚前草稿改成了「草稿里没发布的改动」）" : ""}`, ids: { ontologyId: sc.id } };
}, FILE);

// ───────── O5 规模：45 类型 vs 4 类型 ─────────
const ids = {};
for (const [key, slug, def] of [["scale", "scale45", scaleDef("scale45", { native: true })], ["small", "small4", smallDef("small4")]]) {
  const sc = await O.ok("/ontology/scenarios", "POST", { name: key === "scale" ? "45 类型规模场景" : "4 类型小场景", slug, description: key === "scale" ? "稳定性审查造的 45 个对象类型、55 条关系、120 个指标、15 条验证规则的场景本体。" : "对照用的 4 个类型的小场景。" });
  const imp = await O.ok(`/ontology/${sc.id}/import`, "POST", { definition: def, expectedDraftHash: sc.data.draftHash });
  const pub = await O.ok(`/ontology/${sc.id}/publish`, "POST", { expectedDraftHash: imp.data.draftHash });
  ids[key] = { id: sc.id, slug, types: def.types.length, links: def.links.length, metrics: def.metrics.length, constraints: def.constraints.length, firstType: def.types[0].name };
  // 第一个类型放 30 个对象（含 2 个金额为负，验证规则违反）
  for (let k = 0; k < 30; k++) await O.ok(`/ontology/objects/${def.types[0].name}`, "POST", { value: { code: `C${k}`, name: `${def.types[0].title} ${k + 1}`, amount: k === 3 || k === 7 ? -5 : k * 10 } }).catch((e) => log("建对象", e.message.slice(0, 200)));
  log("建好", key, JSON.stringify(ids[key]), "v", pub.v);
}
writeFileSync(`${PROOT}/eo-onto-ids.json`, JSON.stringify({ ...ids, base: srv.base }, null, 1));

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
const ENDPOINTS = (o) => [
  ["总览列表 GET /ontology", "/ontology"],
  ["详情（地图 / 摘要 / 概览数据）GET /ontology/:id", `/ontology/${o.id}`],
  ["版本 GET /ontology/:id/versions", `/ontology/${o.id}/versions`],
  ["规则 GET /ontology/:id/rules", `/ontology/${o.id}/rules`],
  ["验证规则违反 GET /ontology/:id/violations", `/ontology/${o.id}/violations`],
  ["发布检查 GET /ontology/:id/publish-check", `/ontology/${o.id}/publish-check`],
  ["对象列表 GET /ontology/objects/:type", `/ontology/objects/${o.firstType}?limit=50`],
  ["导出 GET /ontology/:id/export", `/ontology/${o.id}/export`],
];
const perf = {};
await runCase(M, "O5 规模接口耗时：45 类型 vs 4 类型（每接口 10 次）", 3, async (i) => {
  const lines = [];
  const bad = [];
  for (const key of ["scale", "small"]) {
    for (const [label, path] of ENDPOINTS(ids[key])) {
      const ms = [];
      let size = 0, status = 0;
      for (let k = 0; k < 10; k++) { const t0 = performance.now(); const r = await O.api(path); ms.push(performance.now() - t0); size = r.bytes.length; status = r.status; }
      if (status !== 200) bad.push(`${key} ${label} → ${status}`);
      const k2 = `${key}|${label}`;
      (perf[k2] ??= { ms: [], size }).ms.push(...ms);
      lines.push(`${key} ${label}: P50 ${pct(ms, 50).toFixed(0)}ms P95 ${pct(ms, 95).toFixed(0)}ms ${(size / 1024).toFixed(1)}KB`);
    }
  }
  const v = await O.ok(`/ontology/${ids.scale.id}/violations`);
  const neg = v.constraints?.find((c) => c.on === ids.scale.firstType);
  if (!neg || neg.count !== 2) bad.push(`45 类型第一个类型的「金额不能为负」违反数 ${neg?.count}，期望 2`);
  const det = await O.ok(`/ontology/${ids.scale.id}`);
  if (det.data.published.types.length !== 45) bad.push("详情里类型数 " + det.data.published.types.length);
  if (i === 3) for (const [k, x] of Object.entries(perf)) record({ module: M, case: "O5 汇总（30 次）", iter: 0, ok: true, ms: 0, detail: `${k}: P50 ${pct(x.ms, 50).toFixed(0)}ms P95 ${pct(x.ms, 95).toFixed(0)}ms ${(x.size / 1024).toFixed(1)}KB` }, FILE);
  return { ok: !bad.length, detail: (bad.join("；") || "") + " | " + lines.join("；") };
}, FILE);

log("O 全部完成；服务保留给 UI 用例：", srv.base, "pid", srv.pid);
writeFileSync(`${PROOT}/eo-onto-ids.json`, JSON.stringify({ ...ids, base: srv.base, pid: srv.pid }, null, 1));
if (process.env.KEEP !== "1") await srv.stop();
else { log("KEEP=1：服务保持运行，Ctrl-C / kill 结束"); await new Promise(() => {}); }
