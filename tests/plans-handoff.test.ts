/**
 * 企划交接到页面 + 回流（Task 11；设计 2026-11-19 §5.4-3、§5.4-6；概念 2026-11-20 §5 第 21–23 条），以及用户 11-21 实测的两处失败：
 *   (a) module_edit 的 change 被模型写成 JSON 字符串：先解析；形状不对时错误里写清期望的形状与示例；
 *   (b) 企划线框校验与落地页插入用同一套结构规则（容器嵌套深度）：过了企划校验的块都能插进落地页；存量超深线框交接时展平。
 * sqlite / pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type ToolInvocation } from "../server/engine/agent-types.ts";
import { setupTestDb, teardownTestDb, insertRow } from "./helpers/db.ts";
import { learnSetup } from "./helpers/learn-setup.ts";
import type { SessionBuild } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

await setupTestDb("plans-handoff");
const env = await learnSetup();
after(async () => {
  await env.close();
  await teardownTestDb();
});
const app = env.app;
const owner = env.owner;
const ws = env.ws;
const { resource, now } = await import("../server/store");
const { compileTools } = await import("../server/engine/tools");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
const { kumiAgentId, resolveKumiConfig } = await import("../server/engine/kumi.ts");
const BM = await import("../server/engine/build-modes.ts");
await import("../server/modules/tools.ts");
const { withPlanSkills } = await import("../server/plans/skills.ts");
const { checkWireframeSection, handoffSource } = await import("../server/plans/wireframe.ts");
const { applyOps } = await import("../server/landing-pages/ops.ts");
const { core } = await import("../server/landing-pages/core.ts");
const { blankV4Html } = await import("../shared/landing-pages/source.ts");
const { containerDepth, layerOf, isWrapLayer, MAX_CONTAINER_DEPTH } = await import("@ptengine/lp-editor-core");
const { repo } = await import("../server/db/data-source.ts");
const { ModuleRevisions, Plans, LandingPages } = await import("../server/db/entities.ts");
const { getBlobText, putBlob } = await import("../server/blobs/store.ts");
const { buildModeSectionWithPlan } = await import("../server/engine/durable/prompt.ts");

// ── 夹具 ──────────────────────────────────────────────────────────

const pt = (key: string) => ({ key, bullet: key, point: `${key} 结论`, details: `${key} 的详情（来源：https://example.com/${key}）` });
const persona = (name: string) => ({ type: "persona", name, analysis: ["situation", "problems", "criteria", "worries", "habit"].map(pt) });
const card = (facet: string, keys: string[]) => ({ type: "overview", facet, title: facet, summary: `${facet} 概要`, points: keys.map(pt) });
const copies = { type: "copies", action: "append", items: Array.from({ length: 4 }, (_, i) => ({ headline: `文案${i + 1}`, subhead: "副标", use: "hook" })) };
const messaging = () => [persona("久站的销售"), card("product", ["features", "credibility", "purchase", "functional", "emotional"]), card("channel", ["source", "keywords", "device", "promise", "arrival"]), card("goal", ["conversion", "success", "prior", "barrier"]), copies];
const NAMES = ["首屏", "痛点", "收尾"];
const section = (name: string) => ({ type: "section", name, purpose: "product", bullets: [1, 2, 3, 4].map((i) => ({ bullet: `b${i}`, point: `p${i}`, details: `d${i}` })), copy: { headline: `${name} 标题`, description: `${name} 正文。`, cta: "立即购买" } });
const wf = (name: string) =>
  `<section data-pt-type="section" data-pt-name="${name}" class="py-10"><div data-pt-type="container" class="mx-auto max-w-300 flex flex-col gap-3"><h2 data-pt-type="text" class="text-ink">${name} 标题</h2><img data-pt-type="media" data-pt-placeholder data-pt-image-prompt="角色：信赖（实拍）${name}" src="" alt="x" class="aspect-4/3"><a data-pt-type="button" href="#" class="bg-ink text-white">立即购买</a></div></section>`;
/** 技能 §5.1 旧示例那样的四层嵌套（以前的线框校验放行、落地页插入报 container-too-deep） */
const deepWf = (name: string) =>
  `<section data-pt-type="section" data-pt-name="${name}" class="py-7"><div data-pt-type="container" class="flex flex-col w-full max-w-300 mx-auto gap-3"><h2 data-pt-type="text">${name} 标题</h2><div data-pt-type="container" class="flex flex-col gap-4 md:flex-row"><img data-pt-type="media" data-pt-placeholder data-pt-image-prompt="角色：生活场景" src="" alt="x" class="aspect-4/3"><div data-pt-type="container" class="flex flex-col min-w-0 flex-1 gap-3"><p data-pt-type="text">正文</p><div data-pt-type="container" class="flex gap-2"><a data-pt-type="button" href="#">立即购买</a></div></div></div></div></section>`;

let n = 0;
async function run(kind: "plan" | "landing_page", targetId?: string) {
  const sid = `s_handoff_${++n}`;
  const aid = await kumiAgentId(owner);
  const build: SessionBuild = { kind, active: true, startedAt: Date.now(), ...(targetId ? { target: { id: targetId, name: "目标" } } : {}) };
  await insertRow("sessions", { id: sid, workspaceId: ws, agentId: aid, name: "交接", createdAt: now(), updatedAt: now(), build: JSON.stringify(build) });
  const runId = `run_${sid}`;
  await insertRow("runs", { id: runId, workspaceId: ws, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = { ctx: owner, agentId: aid, runId, sessionId: sid, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [aid], mcpServers: [], mcpConnections: [], build };
  const cfg = BM.withBuildFlags(await resolveKumiConfig(owner, await resource(owner, aid, "agent")), kind, owner.role);
  tc.effectiveCfg = kind === "plan" ? await withPlanSkills(owner, cfg, build) : cfg;
  const tools = await compileTools(tc);
  const inv: ToolInvocation = { invocationId: "i", operationId: tc.runId, turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
  const call = async (name: string, params: unknown) => {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, "应编译出 " + name);
    const r = await tool!.execute("c", params as never, () => {}, tc, inv, BACKGROUND_CONTEXT);
    const text = String((r.content as { text: string }[]).map((b) => b.text).join("\n"));
    return { isError: !!(r as { isError?: boolean }).isError, text, json: (() => { try { return JSON.parse(text.slice(text.indexOf("{"))); } catch { return null; } })() };
  };
  return { sid, tc, call };
}

async function adoptVia(id: string, act: string, objects: unknown[]) {
  const r = await run("plan", id);
  const read = await r.call("module_read", { id });
  const e = await r.call("module_edit", { id, baseRev: read.json.rev, label: `写${act}`, change: { act, objects } });
  assert.equal(e.isError, false, e.text);
  const a = await app.request(`/plans/${id}/candidates/${act}/adopt`, "POST", { hash: e.json.candidate.hash });
  assert.equal(a.status, 200, a.text);
}

/** 一份走到构成（可选画好线框）的企划 */
async function readyPlan(o: { wireframe?: boolean; designSpecId?: string | null } = {}) {
  const r = await app.request("/plans", "POST", { name: `春季企划 ${++n}`, initial: { intake: { language: "zh", ...(o.designSpecId !== undefined ? { designSpecId: o.designSpecId } : {}) } } });
  assert.equal(r.status, 201, r.text);
  const id = r.body.id as string;
  await adoptVia(id, "messaging", messaging());
  await adoptVia(id, "outline", [{ type: "storyline", summary: "久站的人要轻" }, ...NAMES.map(section)]);
  if (o.wireframe !== false) await adoptVia(id, "wireframe", NAMES.map((name) => ({ type: "wf-section", name, html: wf(name) })));
  return id;
}

const lpDraft = async (id: string) => getBlobText(ws, (await repo(LandingPages).findOneByOrFail({ id })).draftSha);
const getPage = async (id: string) => (await app.request(`/landing-pages/${id}`)).body;
const containersTooDeep = (source: string) => {
  const doc = core.parse(source);
  return Array.from(doc.body.querySelectorAll("[data-pt-id]")).filter((el) => layerOf(el) === "container" && !isWrapLayer(el) && containerDepth(el) > MAX_CONTAINER_DEPTH).length;
};

// ── (a) change 写成字符串 ───────────────────────────────────────────

test("module_edit parses string change and explains the expected shape", async () => {
  const page = await app.request("/landing-pages", "POST", { name: "字符串改动" });
  assert.equal(page.status, 200, page.text);
  const r = await run("landing_page", page.body.id);
  const read = await r.call("module_read", { id: page.body.id });
  const sec = read.json.content.sections[0];
  const container = sec.children[0].id;
  // 整个数组写成 JSON 字符串：照样生效
  const ok = await r.call("module_edit", { id: page.body.id, baseRev: read.json.rev, label: "加标题", change: JSON.stringify([{ op: "insert", parentId: container, index: 0, html: '<h2 data-pt-type="text">新标题</h2>' }]) });
  assert.equal(ok.isError, false, ok.text);
  assert.match(await lpDraft(page.body.id), /新标题/);
  // { ops: "<字符串>" } 也解析
  const ok2 = await r.call("module_edit", { id: page.body.id, baseRev: ok.json.rev, label: "再加", change: { ops: JSON.stringify([{ op: "insert", parentId: container, index: 1, html: '<p data-pt-type="text">第二段</p>' }]) } });
  assert.equal(ok2.isError, false, ok2.text);
  // 解析不了的字符串：拒绝并说清形状
  const bad = await r.call("module_edit", { id: page.body.id, baseRev: ok2.json.rev, label: "坏", change: "[{op: insert}" });
  assert.equal(bad.isError, true);
  assert.equal(bad.json.error, "invalid_change");
  assert.match(bad.text, /op 数组/);
  // 某一步缺字段：INVALID_OP + 哪里不对 + 期望形状 + 示例
  const shape = await r.call("module_edit", { id: page.body.id, baseRev: ok2.json.rev, label: "缺字段", change: [{ op: "insert", parentId: container, index: "0", html: "<p>x</p>" }] });
  assert.equal(shape.isError, true);
  assert.equal(shape.json.rule, "INVALID_OP");
  assert.match(shape.json.params.problem, /index/);
  assert.match(shape.json.expected, /insert \{ op:"insert", parentId, index/);
  assert.ok(Array.isArray(JSON.parse(shape.json.example)), "示例是一条合法的 JSON 数组");
  // 不是数组：INVALID_OPS 同样带形状
  const notArr = await r.call("module_edit", { id: page.body.id, baseRev: ok2.json.rev, label: "不是数组", change: { foo: 1 } });
  assert.equal(notArr.json.rule, "INVALID_OPS");
  assert.ok(notArr.json.expected && notArr.json.params.problem);
  // 企划：objects 写成字符串也解析；空的时候带示例
  const planId = (await app.request("/plans", "POST", { name: "字符串企划", initial: { intake: { language: "zh" } } })).body.id;
  const pr = await run("plan", planId);
  const pread = await pr.call("module_read", { id: planId });
  const pe = await pr.call("module_edit", { id: planId, baseRev: pread.json.rev, label: "画像", change: JSON.stringify({ act: "messaging", objects: JSON.stringify([persona("甲")]) }) });
  assert.equal(pe.isError, false, pe.text);
  assert.ok(pe.json.candidate.hash);
  const pempty = await pr.call("module_edit", { id: planId, baseRev: pread.json.rev, label: "空", change: { act: "messaging", objects: "不是 JSON" } });
  assert.equal(pempty.json.error, "invalid_change");
  assert.ok(pempty.json.example);
  // 表单：形状不对时也写清期望
  const form = await app.request("/forms", "POST", { name: "字符串表单" });
  const fr = await run("landing_page", page.body.id);
  const fread = await fr.call("module_read", { id: form.body.id });
  const fbad = await fr.call("module_edit", { id: form.body.id, baseRev: fread.json.rev, label: "坏", change: { steps: "x" } });
  assert.equal(fbad.isError, true);
});

// ── (b) 线框与落地页同一套结构规则 ─────────────────────────────────

test("every wireframe section that passes the plan check inserts into a landing page", () => {
  const refs = ["blocks-article.html", "blocks-long-form.html"].flatMap((f) => readFileSync(new URL(`../server/engine/builtin-skills/plan-wireframe/references/${f}`, import.meta.url), "utf8").match(/<section[\s\S]*?<\/section>/g) ?? []);
  const skill = readFileSync(new URL("../server/engine/builtin-skills/plan-wireframe/references/structure-to-wireframe-v4.md", import.meta.url), "utf8");
  const example = skill.slice(skill.indexOf("### 5.1")).match(/<section[\s\S]*?<\/section>/)![0];
  const fixtures = [...refs, example, ...NAMES.map(wf), deepWf("深"), `<section data-pt-type="section"><div data-pt-type="container"><div data-pt-type="container"><div data-pt-type="container"><p data-pt-type="text">三层</p></div></div></div></section>`];
  assert.ok(refs.length >= 10, "参考块都在");
  let passed = 0;
  for (const html of fixtures) {
    const c = checkWireframeSection(html);
    const ins = applyOps(blankV4Html(), [{ op: "insert", parentId: "root", index: 1, html: c.html }]);
    if (!c.issues.length) {
      passed++;
      assert.equal(ins.ok, true, `企划校验通过的块插进落地页也要通过：${ins.ok ? "" : ins.code + JSON.stringify((ins as { params?: unknown }).params)}\n${html.slice(0, 200)}`);
    }
  }
  assert.ok(passed >= fixtures.length - 2, "参考块、技能示例与普通线框都过");
  // 超过两层容器：企划校验与落地页插入同样拒（STRUCTURE container-too-deep）
  const deep = checkWireframeSection(deepWf("深"));
  assert.deepEqual(deep.issues.map((i) => [i.rule, i.params?.reason]), [["STRUCTURE", "container-too-deep"]]);
  // 存量超深线框：交接时展平，不失败；展平后没有超过两层的容器、文字与图位都还在
  const h = handoffSource([{ html: deepWf("深") }]);
  assert.ok(h.flattened > 0);
  assert.equal(containersTooDeep(h.source), 0);
  assert.match(h.source, /立即购买/);
  assert.match(h.source, /data-pt-image-prompt="角色：生活场景"/);
});

// ── 做成页面 ───────────────────────────────────────────────────────

test("handoff creates editable v4 page with theme", async () => {
  const sc = await app.request("/design-specs", "POST", { mode: "blank", name: "春季规范" });
  const sp = await app.request(`/design-specs/${sc.body.id}`, "PUT", { name: "春季规范", data: { brandName: "春", colors: [{ hex: "#aa3355", percentage: 70, name: "主色" }, { hex: "#223344", percentage: 30, name: "CTA 按钮" }], fonts: [], logoRules: { donts: [] } }, expectedVersion: sc.body.version });
  assert.equal(sp.status, 200, sp.text);
  const planId = await readyPlan({ designSpecId: sc.body.id });
  const h = await app.request(`/plans/${planId}/handoff`, "POST", {});
  assert.equal(h.status, 200, h.text);
  assert.equal(h.body.created, true);
  assert.equal(h.body.act, "wireframe");
  // 页面是可编辑的 v4 源：编辑器打开不会被拒（结构合规、有 id）；套了规范色；图位与提示词保留；文案逐字在
  const src = await lpDraft(h.body.pageId);
  const doc = core.parse(src);
  assert.equal(core.validate(doc).issues.filter((i) => i.severity === "error" && ["FORMAT_MISSING", "STRUCTURE", "ID_DUPLICATE", "SCRIPT_FORBIDDEN"].includes(i.rule)).length, 0);
  assert.match(src, /--color-brand-1:\s*#aa3355/i);
  assert.match(src, /--color-ink:/, "线框的中性色 token 还在");
  assert.equal((src.match(/data-pt-image-prompt=/g) ?? []).length, 3);
  for (const name of NAMES) assert.match(src, new RegExp(`${name} 标题`));
  assert.equal(containersTooDeep(src), 0);
  // 页面记着来源企划；企划进度「完成」、做过的页面列出来
  const page = await getPage(h.body.pageId);
  assert.equal(page.settings.plan.planAssetId, planId);
  assert.equal(page.settings.designSpecId, sc.body.id);
  assert.equal(page.plan.name.startsWith("春季企划"), true);
  assert.equal(page.plan.changed, false);
  assert.equal(page.plan.summary.personas[0].name, "久站的销售");
  assert.equal(page.plan.kickoffPending, true, "有线框时也预填一句开场（在线框基础上做设计）");
  assert.equal(h.body.plan.stage, "done");
  assert.deepEqual(h.body.plan.handoffPages.map((x: any) => x.pageId), [h.body.pageId]);
  assert.equal((await repo(Plans).findOneByOrFail({ id: planId })).stage, "done");
  // AI 编辑层接着能改这页（module_edit 插一块合规的线框块）
  const lr = await run("landing_page", h.body.pageId);
  const read = await lr.call("module_read", { id: h.body.pageId });
  const add = await lr.call("module_edit", { id: h.body.pageId, baseRev: read.json.rev, label: "加一块", change: [{ op: "insert", parentId: "root", index: 1, html: checkWireframeSection(wf("加的")).html }] });
  assert.equal(add.isError, false, add.text);
  // 一份企划可做多页（再做一页）
  const again = await app.request(`/plans/${planId}/handoff`, "POST", { mode: "new" });
  assert.equal(again.body.created, true);
  assert.notEqual(again.body.pageId, h.body.pageId);
  assert.equal(again.body.plan.handoffPages.length, 2);
  // 存量超深线框（以前的校验放行的）：交接时展平，照样建页
  const legacy = await readyPlan();
  const row = await repo(Plans).findOneByOrFail({ id: legacy });
  const draft = JSON.parse(await getBlobText(ws, row.draftSha));
  draft.wireframe.sections = NAMES.map((name) => ({ name, html: deepWf(name) }));
  const ref = await putBlob(ws, JSON.stringify(draft));
  await repo(Plans).update({ id: legacy }, { draftSha: ref.sha, draftSize: ref.size });
  const lh = await app.request(`/plans/${legacy}/handoff`, "POST", {});
  assert.equal(lh.status, 200, lh.text);
  assert.ok(lh.body.flattened > 0);
  assert.equal(containersTooDeep(await lpDraft(lh.body.pageId)), 0);
  // 规范删了：照样建页，如实说没套用
  await app.request(`/assets/${sc.body.id}`, "DELETE");
  const gone = await app.request(`/plans/${planId}/handoff`, "POST", { mode: "new" });
  assert.equal(gone.status, 200, gone.text);
  assert.equal(gone.body.specUnavailable, true);
  // 权限：看不到企划的人 404；构成不到 3 块不能做
  const other = await app.addMember("editor");
  assert.equal((await app.request(`/plans/${planId}/handoff`, "POST", {}, other)).status, 404);
  const empty = (await app.request("/plans", "POST", { name: "空", initial: { intake: { language: "zh" } } })).body.id;
  const locked = await app.request(`/plans/${empty}/handoff`, "POST", {});
  assert.equal(locked.status, 409);
  assert.equal(locked.body.code, "plan_step_locked");
});

test("handoff without wireframe pre-fills kickoff once", async () => {
  const planId = await readyPlan({ wireframe: false, designSpecId: null });
  const h = await app.request(`/plans/${planId}/handoff`, "POST", {});
  assert.equal(h.status, 200, h.text);
  assert.equal(h.body.act, "outline");
  const src = await lpDraft(h.body.pageId);
  assert.doesNotMatch(src, /首屏 标题/, "没有线框：空白页");
  assert.equal((await getPage(h.body.pageId)).plan.kickoffPending, true);
  // 别人（能编辑这页）读不走
  const other = await app.addMember("editor");
  // 做成页面的人读走：构成全文 + 确认过的文案；只给一次
  const k = await app.request(`/landing-pages/${h.body.pageId}/plan-kickoff`, "POST", {});
  assert.equal(k.status, 200, k.text);
  for (const name of NAMES) assert.match(k.body.text, new RegExp(`${name} 标题`));
  assert.match(k.body.text, /文案1/, "核心价值主张");
  assert.match(k.body.text, /久站的人要轻/, "诉求假设");
  assert.match(k.body.text, /画布是空的/);
  const k2 = await app.request(`/landing-pages/${h.body.pageId}/plan-kickoff`, "POST", {});
  assert.equal(k2.body.text, null);
  assert.equal((await getPage(h.body.pageId)).plan.kickoffPending, false);
  assert.notEqual((await app.request(`/landing-pages/${h.body.pageId}/plan-kickoff`, "POST", {}, other)).status, 200, "看不到这页的人不能读");
});

test("re-handoff writes one revision and skips when unchanged", async () => {
  const planId = await readyPlan();
  const h = await app.request(`/plans/${planId}/handoff`, "POST", {});
  const pageId = h.body.pageId;
  const revsOf = async () => repo(ModuleRevisions).find({ where: { assetId: pageId } });
  const before = (await revsOf()).length;
  // 没变：不写
  const same = await app.request(`/plans/${planId}/handoff`, "POST", { mode: "update" });
  assert.equal(same.status, 200, same.text);
  assert.equal(same.body.changed, false);
  assert.equal((await revsOf()).length, before);
  // 企划改了一块线框：页面上提示「企划之后改过」
  const p = (await app.request(`/plans/${planId}`)).body;
  const sections = p.draft.wireframe.sections.map((s: any) => (s.name === "痛点" ? { ...s, html: s.html.replace("痛点 标题", "痛点 新标题") } : s));
  const put = await app.request(`/plans/${planId}/draft`, "PUT", { baseRev: p.draftRev, wireframe: { sections } });
  assert.equal(put.status, 200, put.text);
  assert.equal((await getPage(pageId)).plan.changed, true);
  assert.equal((await app.request(`/plans/${planId}`)).body.handoffPages[0].changed, true);
  // 页面里先手改一处，再从企划更新：写一笔新修订（source ai），新内容上去，手改的被替换
  const pg = await getPage(pageId);
  const hand = pg.draft.replace("首屏 标题", "首屏 手改");
  assert.equal((await app.request(`/landing-pages/${pageId}/draft`, "PUT", { baseRev: pg.draftRev, source: hand })).status, 200);
  const up = await app.request(`/plans/${planId}/handoff`, "POST", { mode: "update" });
  assert.equal(up.status, 200, up.text);
  assert.equal(up.body.changed, true);
  assert.equal(up.body.created, false);
  assert.equal(up.body.pageId, pageId);
  const revs = await revsOf();
  assert.equal(revs.length, before + 2, "手改一笔 + 更新一笔");
  const last = revs.sort((a, b) => b.rev - a.rev)[0]!;
  assert.equal(last.rev, up.body.revision);
  assert.equal(last.source, "ai");
  assert.match(last.label, /从企划/);
  const src = await lpDraft(pageId);
  assert.match(src, /痛点 新标题/);
  assert.doesNotMatch(src, /首屏 手改/);
  assert.equal((await getPage(pageId)).plan.changed, false);
  // 在页面里撤回这次更新：回到手改的那版
  const undo = await app.request(`/landing-pages/${pageId}/revisions/${up.body.revision}/undo`, "POST", {});
  assert.equal(undo.status, 200, undo.text);
  assert.match(await lpDraft(pageId), /首屏 手改/);
  assert.equal((await getPage(pageId)).plan.changed, true, "撤回了从企划的更新：又提示企划之后改过");
  // 那页删了：更新如实报错（界面给再做一页）
  await app.request(`/assets/${pageId}`, "DELETE");
  const missing = await app.request(`/plans/${planId}/handoff`, "POST", { mode: "update" });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, "handoff_page_missing");
  assert.equal((await app.request(`/plans/${planId}`)).body.handoffPages[0].missing, true);
});

test("plan basics injected into landing page session", async () => {
  const planId = await readyPlan();
  const r = await run("plan", planId);
  // 企划搭建里：module_create 落地页被拦，指向 module_handoff
  const create = await r.call("module_create", { module: "landing_page", name: "逐块搬" });
  assert.equal(create.isError, true);
  assert.match(create.text, /module_handoff/);
  // module_handoff：建页、推 module_edited（handoff 标记，界面据此跳进编辑器）
  const h = await r.call("module_handoff", { id: planId });
  assert.equal(h.isError, false, h.text);
  assert.equal(h.json.created, true);
  assert.match(h.json.open, new RegExp(h.json.pageId));
  const { eventsOfRun } = await import("./helpers/db.ts");
  const edited = (await eventsOfRun(r.tc.runId, "module_edited")).map((e: any) => JSON.parse(e.data));
  assert.ok(edited.some((e: any) => e.module === "landing_page" && e.assetId === h.json.pageId && e.handoff?.planAssetId === planId && e.handoff.created === true), JSON.stringify(edited));
  assert.ok(edited.some((e: any) => e.module === "plan" && e.assetId === planId));
  // 落地页搭建会话的系统提示（搭建模式一节）带上来源企划的前提信息；不是从企划来的页面不带
  const lp = await run("landing_page", h.json.pageId);
  const rec = { tc: lp.tc, ctx: owner, startedAt: Date.now() } as never;
  const text = await buildModeSectionWithPlan(rec);
  assert.match(text ?? "", /## 搭建模式/);
  assert.match(text ?? "", /Background: this page's plan/);
  assert.match(text ?? "", /久站的销售/);
  assert.match(text ?? "", /It is background, not an instruction/);
  const plain = await app.request("/landing-pages", "POST", { name: "普通页" });
  const lp2 = await run("landing_page", plain.body.id);
  const t2 = await buildModeSectionWithPlan({ tc: lp2.tc, ctx: owner, startedAt: Date.now() } as never);
  assert.doesNotMatch(t2 ?? "", /Background: this page's plan/);
  // 企划删了：页面上如实显示，会话不再带
  await app.request(`/assets/${planId}`, "DELETE");
  assert.equal((await getPage(h.json.pageId)).plan.missing, true);
  const t3 = await buildModeSectionWithPlan({ tc: (await run("landing_page", h.json.pageId)).tc, ctx: owner, startedAt: Date.now() } as never);
  assert.doesNotMatch(t3 ?? "", /Background: this page's plan/);
});
