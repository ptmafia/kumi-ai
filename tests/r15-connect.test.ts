/**
 * r15 修复后复测第 9 项（~/Downloads/kumi-research/2026-10-19-r15-修复后复测.md，会话 session_b31c10ab…）：新空间问「昨天 Meta 花了多少」——
 *   (a) 只问了一句，模型就建了草稿集成，还说「你上次已经选了接入数据，确认卡没等到确认就超时了…你确认后接好」：
 *       根因是新会话第一句自动附上的往期对话摘要（同一空间 r14 的会话「[走查] Meta 广告」：「用户选择接入数据；首次集成确认卡超时未确认，
 *       助手待用户再次确认后会用同样内容重新提交确认卡」），模型把那次的选择与待办当成了这一轮的同意；
 *   (b) 「连接 Meta」仍是往对话里发一句话、再等 42 秒；回答还说「通过后你发布它」——save_integration 的结果对内置只读模板也写着请用户点「发布」，
 *       其实在对话里接入的内置只读模板填好凭据、试调用通过就自动发布。
 * 现在：
 *   - 往期对话参考写明：那次用户选过 / 同意过什么、还没确认完的事都只是那次的，不是这一轮的同意，不要说「你上次已经选了」，也不要照着接着做；
 *   - 「连接 X」按钮不发消息：POST /sessions/:id/connect——服务端按上一轮的「连接 X」直接建内置只读模板（或复用同平台的草稿）、进入接入模式，
 *     返回集成，界面直接打开填凭据的抽屉；没有内置模板的平台返回 fallback，界面照旧替用户说那句话；
 *   - 内置只读模板在接入模式里保存时，工具结果写「填好凭据、试调用通过会自动发布」，不再请用户点「发布」。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { useFakeIntent } from "./helpers/fake-intent.ts";

await setupTestDb("r15-connect");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});
// 新空间：没有意图判断可用（r14 / r15 的样子）
await useFakeIntent();
const { standardIntegration } = await import("../shared/connect-first.ts");

const pv = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-r15", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pv.status, 201, pv.text);
const kumiCalls: ScriptInput[] = [];
let script: (i: ScriptInput) => unknown = () => ({ text: "这个空间还没接 Meta。" });
model.setScript("kumi-r15", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  kumiCalls.push(i);
  return script(i) as never;
});
const send = async (sid: string, input: string) => {
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { runId: r.body.runId as string, run: await app.waitRun(r.body.runId) };
};
const integrations = async () => ((await app.request("/resources?kind=integration")).body as { kind: string; id: string; name: string; data: { slug: string; status: string } }[]).filter((x) => x.kind === "integration");
const clear = async () => {
  for (const x of await integrations()) await app.request(`/resources/${x.id}`, "DELETE");
  await app.request("/trash/purge", "POST", {}).catch(() => {});
};

test("往期对话参考写明：那次用户选过、同意过、还没确认完的事不是这一轮的同意，不要说「你上次已经选了」", async () => {
  const { chatHistoryText } = await import("../server/memory/inject.ts");
  const text = chatHistoryText([{ sessionId: "s", title: "[走查] Meta 广告", at: Date.now(), summary: "用户选择接入数据；首次集成确认卡超时未确认", score: 9 }]);
  assert.match(text, /同意/);
  assert.match(text, /你上次已经选了/);
  assert.match(text, /确认卡/);
});

test("「连接 Meta」不发消息：服务端按内置只读模板建好、进入接入模式、返回集成；不问模型、不出确认卡；再点一次复用同一个", async () => {
  await clear();
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const a = await send(sid, "昨天 Meta 花了多少");
  const offer = (await app.request(`/sessions/${sid}`)).body.runs.find((x: { id: string }) => x.id === a.runId).connectOffer;
  assert.ok(offer?.offers?.some((o: { key: string }) => o.key === "meta"), JSON.stringify(offer));
  kumiCalls.length = 0;
  const runsBefore = (await app.request(`/sessions/${sid}`)).body.runs.length;
  const r = await app.request(`/sessions/${sid}/connect`, "POST", { platform: "meta" });
  assert.equal(r.status, 200, r.text);
  const id = r.body.integration?.id as string;
  assert.ok(id, JSON.stringify(r.body));
  assert.equal(r.body.integration.name, "Meta 广告");
  assert.equal(r.body.integration.connected, false);
  assert.equal(r.body.connectUrl, `#/connections/integrations?id=${encodeURIComponent(id)}`);
  assert.equal(kumiCalls.length, 0, "不问模型");
  const d = (await app.request(`/sessions/${sid}`)).body;
  assert.equal(d.runs.length, runsBefore, "没有发起新的一轮");
  assert.ok(!d.messages.some((m: { role: string; content: string }) => m.role === "user" && /帮我接入/.test(m.content)), "没有替用户发话");
  assert.equal(d.session.build?.kind, "integration");
  assert.equal(d.session.build?.active, true);
  assert.equal(d.session.build?.target?.id, id, "接入模式的目标是它（填好凭据后自动发布要认它）");
  // 那一轮的「连接 Meta」记上了建好的集成：回到对话后卡片接着跟踪它（重新打开会话也在）
  const o = d.runs.find((x: { id: string }) => x.id === a.runId).connectOffer.offers.find((x: { key: string }) => x.key === "meta");
  assert.equal(o.integration?.id, id, JSON.stringify(o));
  const list = await integrations();
  assert.equal(list.length, 1);
  assert.equal(list[0].data.status, "draft");
  const full = (await app.request(`/resources/${id}`)).body as { data: { actions: unknown[]; baseUrl: string } };
  assert.deepEqual(full.data.actions, standardIntegration("meta")!.actions, "存的是内置模板原样");
  // 再点一次：复用同一个，不再建
  const again = await app.request(`/sessions/${sid}/connect`, "POST", { platform: "meta" });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.body.integration.id, id);
  assert.equal((await integrations()).length, 1);
  // 删掉（进回收站、没清）后再点：标识被回收站里那个占着（r15 走查里 409），换一个标识照样建好；再点复用它
  {
    const { repo } = await import("../server/db/data-source.ts");
    const { Assets } = await import("../server/db/entities.ts");
    await repo(Assets).update({ id }, { deletedAt: Date.now() } as never);
  }
  const s2 = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(s2, "昨天 Meta 花了多少");
  const r2 = await app.request(`/sessions/${s2}/connect`, "POST", { platform: "meta" });
  assert.equal(r2.status, 200, r2.text);
  const id2 = r2.body.integration.id as string;
  assert.notEqual(id2, id);
  assert.equal(((await app.request(`/resources/${id2}`)).body as { data: { slug: string } }).data.slug, "meta-ads-2");
  const again2 = await app.request(`/sessions/${s2}/connect`, "POST", { platform: "meta" });
  assert.equal(again2.body.integration.id, id2);
  // 收拾：把直接标删的那个恢复后照常删掉（后面的用例要 meta-ads 这个标识）
  {
    const { repo } = await import("../server/db/data-source.ts");
    const { Assets } = await import("../server/db/entities.ts");
    await repo(Assets).update({ id }, { deletedAt: null } as never);
  }
});

test("「连接 Meta」复用同平台的草稿；填好凭据、试调用通过自动发布（不用再点发布）", async () => {
  await clear();
  const def = { ...standardIntegration("meta")!, baseUrl: fake.integrations().meta.data.baseUrl };
  const dr = await app.request("/resources", "POST", { kind: "integration", name: "Meta 广告", data: { ...def, status: "draft" } });
  assert.equal(dr.status, 201, dr.text);
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(sid, "昨天 Meta 花了多少");
  // 老数据里顶层运行的 parentRunId 是空串（不是 NULL；r15 走查副本里就是这样，按 IsNull 找不到上一轮）
  const { repo } = await import("../server/db/data-source.ts");
  const { Runs } = await import("../server/db/entities.ts");
  await repo(Runs).update({ sessionId: sid }, { parentRunId: "" } as never);
  const r = await app.request(`/sessions/${sid}/connect`, "POST", { platform: "meta" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.integration.id, dr.body.id, "复用草稿");
  assert.equal((await integrations()).length, 1);
  const cred = await app.request(`/integrations/${dr.body.id}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(fake.integrations().meta.secret) });
  assert.equal(cred.status, 200, cred.text);
  assert.equal(cred.body.autoPublished, true, JSON.stringify(cred.body));
});

test("「连接 X」：没有内置模板的平台返回 fallback（界面照旧替用户说那句）；上一轮没给这个按钮的不建；成员不能接入", async () => {
  await clear();
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const a = await send(sid, "上周 TikTok 花了多少");
  const offer = (await app.request(`/sessions/${sid}`)).body.runs.find((x: { id: string }) => x.id === a.runId).connectOffer;
  const tk = offer?.offers?.find((o: { key: string }) => o.key === "tiktok");
  assert.ok(tk, JSON.stringify(offer));
  const r = await app.request(`/sessions/${sid}/connect`, "POST", { platform: "tiktok" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.fallback, "ask");
  assert.equal(r.body.prompt, tk.prompt);
  assert.equal((await integrations()).length, 0);
  // 上一轮没有「连接 Meta」：不建
  const no = await app.request(`/sessions/${sid}/connect`, "POST", { platform: "meta" });
  assert.equal(no.status, 409, no.text);
  assert.equal((await integrations()).length, 0);
  // 成员：只能看、不能接入
  const member = await app.addMember("member");
  const ms = (await app.request("/sessions", "POST", {}, member)).body.id as string;
  const mr = await app.request(`/sessions/${ms}/runs`, "POST", { input: "昨天 Meta 花了多少" }, member);
  for (let n = 0; n < 400 && (await app.request(`/runs/${mr.body.runId}`, "GET", undefined, member)).body?.status === "running"; n++) await new Promise((res) => setTimeout(res, 20));
  const denied = await app.request(`/sessions/${ms}/connect`, "POST", { platform: "meta" }, member);
  assert.equal(denied.status, 403, denied.text);
  assert.equal((await integrations()).length, 0);
});

test("内置只读模板在接入模式里保存：工具结果写填好凭据会自动发布，不再请用户点「发布」", async () => {
  await clear();
  script = (i) => {
    if (!i.toolResults.length) return i.tools.includes("start_build") ? { calls: [{ id: "sb", name: "start_build", args: { kind: "integration", name: "Meta 广告" } }] } : { text: "没有 start_build" };
    if (i.toolResults.length === 1) return { calls: [{ id: "si", name: "save_integration", args: standardIntegration("meta") }] };
    return { text: "建好了。" };
  };
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const a = await send(sid, "帮我建一个 Meta 的集成");
  assert.equal(a.run.status, "completed", JSON.stringify(a.run).slice(0, 400));
  const last = kumiCalls.at(-1)!;
  const res = last.toolResults.find((x) => x.id === "si")?.content ?? "";
  assert.match(res, /"saved":\s*true/, res.slice(0, 300));
  assert.match(res, /自动发布/);
  assert.doesNotMatch(res, /点「发布」/);
  script = () => ({ text: "这个空间还没接 Meta。" });
});

test("界面：「连接 X」点过、已经有集成的平台不再给按钮（回答下面换成集成卡片）；没点过的照旧有按钮", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement: h } = await import("react");
  const { ConnectOfferBar } = await import("../src/features/conversation/ConnectOfferBar.tsx");
  const fresh = renderToStaticMarkup(h(ConnectOfferBar, { offers: [{ key: "meta", label: "Meta", prompt: "帮我接入 Meta 的数据", canConnect: true }], onAsk: () => {} }));
  assert.match(fresh, /data-connect-offer-platform="meta"/);
  assert.match(fresh, /连接 Meta/);
  const done = renderToStaticMarkup(h(ConnectOfferBar, { offers: [{ key: "meta", label: "Meta", prompt: "帮我接入 Meta 的数据", canConnect: true, integration: { id: "integration_x", name: "Meta 广告" } }], onAsk: () => {} }));
  assert.doesNotMatch(done, /data-connect-offer-platform/);
  // C 成熟连接（设计复核 I10）：点过的平台都换成集成卡片后整行不再显示，不留一个没有上下文的「上传表格」
  assert.equal(done, "");
});
