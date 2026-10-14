// 搭建会话的名字与列表标签用搭建对象的名字（效果图 04：页头「DTC 投放」、侧栏「搭建 · DTC 投放」；走查 walk-final3）：
//   - 公共本体的默认名（「公共本体」）不当搭建对象的名字；update_build_progress / start_build 写了业务名（name）就用它；
//   - 会话名跟着改成搭建对象的名字（不是第一句话）；用户自己改过会话名就不再动；
//   - 首页「新建应用」发出第一条：应用名去掉入口预填（「帮我新建一个应用：」）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("kumi-build-naming");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const { buildRequestTitle } = await import("../shared/session-title.ts");

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "naming", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
assert.equal((await app.request("/settings/assistant", "PUT", { providerId: p.body.id })).status, 200);
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("naming", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "搭一个分析投放的本体" }));

const send = async (sid: string, input: string) => {
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", done.error);
};
const sessionOf = async (sid: string) => (await app.request(`/sessions/${sid}`)).body.session;

test("buildRequestTitle：去掉入口预填（三语），剩下的就是要做的东西；只有预填时为空", () => {
  assert.equal(buildRequestTitle("帮我新建一个应用：团队周报收集页"), "团队周报收集页");
  assert.equal(buildRequestTitle("Help me create a new app: weekly report form"), "weekly report form");
  assert.equal(buildRequestTitle("新しいアプリを作成したい：週報フォーム"), "週報フォーム");
  assert.equal(buildRequestTitle("帮我新建一个应用"), "");
  assert.equal(buildRequestTitle("做一个客户回访表"), "做一个客户回访表");
});

test("本体搭建：默认名「公共本体」不当名字；写了业务名后页头名、会话名、列表标签都是它", async () => {
  let n = 0;
  script = (i) => {
    n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "c1", name: "update_build_progress", args: { step: 1 } }] };
    if (n === 1) return { calls: [{ id: "c2", name: "update_build_progress", args: { step: 2, name: "DTC 投放" } }] };
    if (n === 2) return { calls: [{ id: "c3", name: "update_build_progress", args: { step: 4 } }] };
    return { text: "好" };
  };
  const sid = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id as string;
  await send(sid, "帮我搭一个分析投放的本体");
  const s = await sessionOf(sid);
  assert.equal(s.build.target.name, "DTC 投放", "后面没写名字的进度不会改回「公共本体」");
  assert.equal(s.build.step, 3);
  assert.equal(s.name, "DTC 投放", "会话名是搭建对象的名字，不是第一句话");
  const list = (await app.request("/sessions")).body;
  const item = (list.items ?? list.sessions ?? list).find((x: any) => x.id === sid);
  assert.equal(item.build.target.name, "DTC 投放");
  assert.equal(item.name, "DTC 投放");
});

test("start_build 写成「公共本体」也不当名字；用户自己改过会话名后不再跟着改", async () => {
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "s1", name: "start_build", args: { kind: "ontology", name: "公共本体" } }] };
    return { text: "好" };
  };
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(sid, "帮我完善一下本体");
  let s = await sessionOf(sid);
  assert.equal(s.build.kind, "ontology");
  assert.equal(s.build.target?.name, undefined);
  assert.notEqual(s.name, "公共本体");
  assert.equal((await app.request(`/sessions/${sid}`, "PATCH", { name: "我的投放复盘" })).status, 200);
  script = (i) => (i.toolResults.length === 0 ? { calls: [{ id: "u1", name: "update_build_progress", args: { step: 2, name: "618 复盘" } }] } : { text: "好" });
  await send(sid, "接着来");
  s = await sessionOf(sid);
  assert.equal(s.build.target.name, "618 复盘", "列表标签照样用搭建对象");
  assert.equal(s.name, "我的投放复盘", "用户改过的会话名不动");
});
