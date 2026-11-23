// 界面配置资产端到端（server/ui-config、update_ui_config；假模型）：
// - 一句话 → 对比卡（侧栏 / 首页前后）→ 确认前不生效 → 确认 → 当场生效（bootstrap 的 ui、ui_config_updated 事件）→ 撤回 → 回退 → 资产页的版本；
// - 不可改部件：模型怎么传都不出卡，原因交给模型；
// - 权限：成员不能改团队默认（工具、表单、撤回、回退都不行），能改自己的；
// - 合并：团队默认更新后个人改动保留；引用失效时提示一次（记下签名后不再提示）；
// - 分享：同事分享后「用这份界面」把对方的改动复制成自己的。
// sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { TODAY_KINDS } from "../shared/today.ts";

await setupTestDb("ui-config-e2e");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "ui-t", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
let lastDescription = "";
model.setScript("ui-t", (i) => {
  if (!kumiTurn(i)) return { text: "会话" };
  const def = i.toolDefs.find((d: any) => (d.function?.name ?? d.name) === "update_ui_config");
  if (def) lastDescription = def.function?.description ?? def.description ?? "";
  return script(i);
});
type As = { cookie: string } | undefined;
async function start(input: string, as?: As) {
  const sid = (await app.request("/sessions", "POST", {}, as)).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input }, as);
  assert.equal(r.status, 201, r.text);
  return { sessionId: sid as string, runId: r.body.runId as string };
}
/** 别人的运行用别人的登录态等（app.waitRun 只用所有者的） */
async function waitAs(runId: string, as: As) {
  for (let i = 0; i < 1500; i++) {
    const r = await app.request(`/runs/${runId}`, "GET", undefined, as);
    if (r.status !== 200) throw new Error(r.text);
    if (!["running", "awaiting_approval"].includes(r.body.status)) return r.body;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束");
}
const ui = async (as?: As) => (await app.request("/ui-config", "GET", undefined, as)).body;
const sidebarIds = (u: any) => u.sidebar.map((e: any) => e.id);
const CHANGE = {
  scope: "me",
  changes: [
    { op: "add", area: "sidebar", item: "automations" },
    { op: "move", area: "today", item: "pending", position: 1 },
    { op: "remove", area: "today", item: "anomaly" },
  ],
};

test("一句话 → 对比卡 → 确认 → 当场生效 → 撤回 → 回退；资产页列出每一版", async () => {
  script = (i) => (!i.toolResults.length ? { calls: [{ id: "c_ui", name: "update_ui_config", args: CHANGE }] } : { text: "改好了。" });
  const { runId } = await start("自动化我天天看，帮我放回侧栏；首页先放等我处理的，指标异常那块不要了");
  const w = await app.waitRun(runId, (r) => r.status !== "running");
  assert.equal(w.status, "awaiting_approval", w.error);
  // 工具说明里有现在的样子、可选项和不可改的部分
  assert.match(lastDescription, /侧栏能提上来的入口：ontology（本体）/);
  assert.match(lastDescription, /首页「今天」的全部板块/);
  assert.match(lastDescription, /「新会话」「等你处理」、会话列表/);
  const act = w.actions[0];
  assert.equal(act.preview.component, "ui_config");
  const d = act.preview.data;
  assert.equal(d.scope, "me");
  assert.deepEqual(d.before.sidebar.promoted, []);
  assert.deepEqual(d.after.sidebar.promoted, [{ kind: "nav", key: "automations" }]);
  assert.deepEqual(d.after.today.sections, ["pending", "connection", "stock", "site", "rule", "goal", "onsite"]);
  assert.equal(d.nextVersion, 1);
  // 确认前不生效
  assert.deepEqual(sidebarIds(await ui()), []);
  const r = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true });
  assert.equal(r.status, 200, r.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  // 生效：bootstrap 里就是新的界面
  const boot = (await app.request("/bootstrap")).body;
  assert.deepEqual(sidebarIds(boot.ui), ["nav:automations"]);
  assert.deepEqual(boot.ui.effective.today.sections, ["pending", "connection", "stock", "site", "rule", "goal", "onsite"]);
  assert.equal(boot.ui.personal.version, 1);
  assert.equal(boot.ui.personal.customized, true);
  // 前端据此当场换界面、高亮新项、给「撤回」
  const evs = await eventsOfRun(runId, "ui_config_updated");
  assert.equal(evs.length, 1);
  const ev = JSON.parse(evs[0].data as unknown as string);
  assert.equal(ev.scope, "me");
  assert.equal(ev.version, 1);
  assert.ok(ev.added.includes("nav:automations") && ev.added.includes("pending"), JSON.stringify(ev));

  // 「撤回」（底部提示）：回到改之前
  const u = await app.request("/ui-config/undo", "POST", { scope: "me", version: 1 });
  assert.equal(u.status, 200, u.text);
  assert.deepEqual(sidebarIds(u.body), []);
  assert.deepEqual(u.body.effective.today.sections, [...TODAY_KINDS]);
  assert.equal(u.body.personal.version, 2);
  // 过期的「撤回」（中间又改过）不撤
  const stale = await app.request("/ui-config/undo", "POST", { scope: "me", version: 1 });
  assert.equal(stale.status, 409, stale.text);

  // 资产页：当前 v2（撤回），v1 是会话里改的（带会话）
  const assetId = u.body.personal.assetId;
  const view = (await app.request(`/ui-config/assets/${assetId}`)).body;
  assert.equal(view.scope, "me");
  assert.equal(view.mine, true);
  assert.equal(view.version, 2);
  assert.equal(view.note.action, "undo");
  assert.deepEqual(
    view.versions.map((x: any) => [x.version, x.note.action]),
    [[1, "change"]],
  );
  assert.ok(view.versions[0].note.sessionId, "v1 记了来自哪个会话");
  assert.deepEqual(view.versions[0].config.sidebar.promoted, [{ kind: "nav", key: "automations" }]);
  // 资产库里它是一份「界面」资产
  const listed = (await app.request(`/assets?kind=ui_config&flat=1`)).body;
  assert.ok(JSON.stringify(listed).includes(assetId), "资产库能按类型列出");

  // 回退到 v1
  const rv = await app.request(`/ui-config/assets/${assetId}/revert`, "POST", { version: 1 });
  assert.equal(rv.status, 200, rv.text);
  assert.deepEqual(sidebarIds(rv.body), ["nav:automations"]);
  assert.equal(rv.body.personal.version, 3);

  // 会话里说「撤回刚才的界面修改」也行（同一个工具，action=undo，同样出对比卡）
  script = (i) => (!i.toolResults.length ? { calls: [{ id: "c_undo", name: "update_ui_config", args: { scope: "me", action: "undo" } }] } : { text: "撤回了。" });
  const u2 = await start("撤回刚才的界面修改");
  const w2 = await app.waitRun(u2.runId, (x) => x.status !== "running");
  assert.equal(w2.status, "awaiting_approval");
  assert.equal(w2.actions[0].preview.data.action, "undo");
  assert.deepEqual(w2.actions[0].preview.data.after.sidebar.promoted, []);
  await app.request(`/actions/${w2.actions[0].id}/decision`, "POST", { approved: true });
  assert.equal((await app.waitRun(u2.runId)).status, "completed");
  assert.deepEqual(sidebarIds(await ui()), []);
});

test("不可改部件：模型怎么传都不出卡，原因交给模型；不认识的应用同样不出卡", async () => {
  for (const args of [
    { scope: "me", changes: [{ op: "remove", area: "sidebar", item: "new_session" }] },
    { scope: "me", changes: [{ op: "remove", area: "sidebar", item: "nav:pending" }] },
    { scope: "me", changes: [{ op: "move", area: "sidebar", item: "account", position: 1 }] },
    { scope: "me", changes: [{ op: "remove", area: "today", item: "confirm_card" }] },
    { scope: "me", changes: [{ op: "add", area: "sidebar", item: "app:不存在的应用" }] },
    { scope: "me", changes: [{ op: "remove", area: "today", item: "pending" }] },
    { scope: "me", changes: [{ op: "remove", area: "today", item: "connection" }] },
  ]) {
    let reason = "";
    script = (i) => {
      if (!i.toolResults.length) return { calls: [{ id: "c_lock", name: "update_ui_config", args }] };
      reason = i.toolResults[0].content;
      return { text: "这部分由产品保证，改不了。" };
    };
    const { runId } = await start("把新会话按钮藏起来");
    const done = await app.waitRun(runId);
    assert.equal(done.status, "completed", done.error);
    assert.equal(done.actions?.length ?? 0, 0, "不出卡：" + JSON.stringify(args));
    assert.match(reason, /不是侧栏里可以改的项|不是首页「今天」里可以改的项|找不到应用|人必须看到的卡点/, reason);
  }
  assert.deepEqual(sidebarIds(await ui()), []);
});

test("权限：成员不能改团队默认（工具、表单、撤回、回退），能改自己的；团队默认对成员可见", async () => {
  const member = await app.addMember("member", "amy" as never);
  // 工具：scope=team 不出卡
  let reason = "";
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "c_team", name: "update_ui_config", args: { scope: "team", changes: [{ op: "add", area: "sidebar", item: "ontology" }] } }] };
    reason = i.toolResults[0].content;
    return { text: "团队默认要找所有者改。" };
  };
  const { runId } = await start("给全团队的侧栏加上本体", member);
  const done = await waitAs(runId, member);
  assert.equal(done.status, "completed", done.error);
  assert.equal(done.actions?.length ?? 0, 0);
  assert.match(reason, /只有工作空间所有者能改团队默认/);
  // 这位用户的情况（是不是所有者、现在的样子）在被拒的结果里，不在工具说明里：说明对所有人一样（共享会话里换人发消息时工具表不变）
  assert.match(reason, /不是所有者，只能改自己的/);
  assert.doesNotMatch(lastDescription, /所有者，|现在用户的侧栏/);
  // 表单 / 撤回
  const cfg = { sidebar: { promoted: [{ kind: "nav", key: "ontology" }] }, today: { sections: [...TODAY_KINDS] } };
  assert.equal((await app.request("/ui-config", "PUT", { scope: "team", config: cfg }, member)).status, 403);
  assert.equal((await app.request("/ui-config/undo", "POST", { scope: "team" }, member)).status, 403);
  // 所有者改团队默认
  const team = await app.request("/ui-config", "PUT", { scope: "team", config: cfg });
  assert.equal(team.status, 200, team.text);
  assert.equal(team.body.team.version, 1);
  // 成员看得到团队默认、照它生效，但回退不了
  const mu = await ui(member);
  assert.deepEqual(sidebarIds(mu), ["nav:ontology"]);
  assert.equal(mu.canEditTeam, false);
  const tv = await app.request(`/ui-config/assets/${team.body.team.assetId}`, "GET", undefined, member);
  assert.equal(tv.status, 200, tv.text);
  assert.equal(tv.body.canEdit, false);
  assert.equal((await app.request(`/ui-config/assets/${team.body.team.assetId}/revert`, "POST", { version: 1 }, member)).status, 403);
  // 通用资源接口不能借道改界面（连所有者也只走 /ui-config：存成补丁、写改动说明）
  const bad = { kind: "agent", name: "x", data: { sidebar: { promoted: [] }, today: { sections: [] } } };
  assert.equal((await app.request(`/resources/${team.body.team.assetId}`, "PUT", bad)).status, 400);
  assert.equal((await app.request(`/resources/${team.body.team.assetId}/rollback`, "POST", { version: 1 })).status, 400);
  // 成员改自己的
  const mine = await app.request("/ui-config", "PUT", { scope: "me", config: { ...cfg, sidebar: { promoted: [{ kind: "nav", key: "ontology" }, { kind: "nav", key: "automations" }] } } }, member);
  assert.equal(mine.status, 200, mine.text);
  assert.deepEqual(sidebarIds(mine.body), ["nav:ontology", "nav:automations"]);
  // 所有者的界面不受影响（所有者自己的改动已撤回，跟团队默认）
  assert.deepEqual(sidebarIds(await ui()), ["nav:ontology"]);
  // 非法配置（未知键、不可改部件）表单也存不进去
  for (const bad of [{ ...cfg, hidden: ["new_session"] }, { sidebar: { promoted: [{ kind: "nav", key: "account" }] }, today: { sections: [] } }, { ...cfg, today: { sections: TODAY_KINDS.filter((k) => k !== "pending") } }]) {
    const r = await app.request("/ui-config", "PUT", { scope: "me", config: bad }, member);
    assert.equal(r.status, 400, r.text);
  }
});

test("合并：团队默认更新后个人改动保留；引用失效提示一次；分享后同事「用这份界面」", async () => {
  const member = await app.addMember("member", "ben" as never);
  const all = [...TODAY_KINDS];
  // 团队默认：侧栏本体，首页全部
  await app.request("/ui-config", "PUT", { scope: "team", config: { sidebar: { promoted: [{ kind: "nav", key: "ontology" }] }, today: { sections: all } } });
  // 成员：加自动化、去掉「指标异常」、「目标进度」放第一
  const mine = await app.request("/ui-config", "PUT", { scope: "me", config: { sidebar: { promoted: [{ kind: "nav", key: "ontology" }, { kind: "nav", key: "automations" }] }, today: { sections: ["goal", ...all.filter((k) => k !== "anomaly" && k !== "goal")] } } }, member);
  assert.equal(mine.status, 200, mine.text);
  // 所有者更新团队默认：本体换成资产库，首页去掉了「指标异常」和「目标进度」
  await app.request("/ui-config", "PUT", { scope: "team", config: { sidebar: { promoted: [{ kind: "nav", key: "assets" }] }, today: { sections: all.filter((k) => k !== "anomaly" && k !== "goal") } } });
  const after1 = (await app.request("/bootstrap", "GET", undefined, member)).body.ui;
  assert.deepEqual(sidebarIds(after1), ["nav:assets", "nav:automations"], "团队的新默认 + 我加的");
  assert.ok(!after1.effective.today.sections.includes("anomaly"));
  // 「目标进度放第一」引用的项默认里已经没有了：提示一次（「去掉指标异常」结果和本意一样，不提示）
  assert.ok(after1.notice, "有失效提示");
  assert.deepEqual(
    after1.notice.items.map((x: any) => x.id),
    ["goal"],
  );
  const ack = await app.request("/ui-config/notice", "POST", { signature: after1.notice.signature }, member);
  assert.equal(ack.status, 200);
  assert.equal((await app.request("/bootstrap", "GET", undefined, member)).body.ui.notice, undefined, "同一组只提示一次");

  // 分享：成员把自己的界面分享给工作空间，所有者「用这份界面」
  const assetId = after1.personal.assetId;
  assert.equal((await app.request(`/ui-config/assets/${assetId}`)).status, 404, "没分享时别人看不到");
  const sh = await app.request(`/assets/${assetId}/sharing`, "PUT", { visibility: "view" }, member);
  assert.equal(sh.status, 200, sh.text);
  const seen = await app.request(`/ui-config/assets/${assetId}`);
  assert.equal(seen.status, 200, seen.text);
  assert.equal(seen.body.mine, false);
  assert.equal(seen.body.canEdit, false);
  assert.equal((await app.request(`/ui-config/assets/${assetId}/revert`, "POST", { version: 1 })).status, 403, "别人的界面不能回退");
  const used = await app.request(`/ui-config/assets/${assetId}/use`, "POST", {});
  assert.equal(used.status, 200, used.text);
  assert.deepEqual(sidebarIds(used.body), ["nav:assets", "nav:automations"]);
  const view = (await app.request(`/ui-config/assets/${used.body.personal.assetId}`)).body;
  assert.equal(view.note.action, "use");
  assert.equal(view.note.from, "ben");
  // 恢复团队默认
  const reset = await app.request("/ui-config/reset", "POST", {});
  assert.deepEqual(sidebarIds(reset.body), ["nav:assets"]);
  assert.equal(reset.body.personal.customized, false);
});

// P 流 × H 流：产品后来新加的「今天」板块（广告落地页）补进已经存下的团队默认；存下时已经有、所有者去掉的不补回
test("新板块补进旧的团队默认：旧配置（没记 known）读出来带上「广告落地页」；新存的去掉了就不补", async () => {
  const { repo } = await import("../server/db/data-source.ts");
  const { Memberships } = await import("../server/db/entities.ts");
  const { saveUi, effectiveUiConfig } = await import("../server/ui-config/service.ts");
  const { updateAsset } = await import("../server/assets/repo");
  const ownerId = (await repo(Memberships).findOneByOrFail({ workspaceId: app.workspace, role: "owner" })).userId;
  const owner = { workspaceId: app.workspace, userId: ownerId, role: "owner" as const };
  const noSite = { sidebar: { promoted: [] }, today: { sections: ["pending", "connection", "anomaly"] } };
  await saveUi(owner, "team", noSite);
  // 新存的：存下时已经有 site，所有者没放 → 不补
  assert.deepEqual((await effectiveUiConfig(owner)).today.sections.includes("site"), false);
  // 模拟「广告落地页」之前存下的旧团队默认：去掉 known
  const { teamUiInfo } = await import("../server/ui-config/service.ts");
  const team = await teamUiInfo(owner);
  assert.ok(team, "找到团队默认");
  const data = { scope: "team", config: team!.config, note: null };
  await updateAsset({ ...owner, system: true, trusted: true } as never, team!.assetId, { data });
  assert.deepEqual((await effectiveUiConfig(owner)).today.sections, ["pending", "connection", "site", "anomaly", "onsite"]);
});
