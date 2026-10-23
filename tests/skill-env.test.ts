/**
 * 技能的环境变量（feat/skill-env）：声明解析、加密存储不回明文、只注入给声明的技能脚本（bash 与其他技能拿不到）、
 * 第一次带变量执行强制确认并记住、缺变量的结构化下一步、输出打码、权限（工作空间共用的值只有所有者能改）。
 * 端到端：Kumi 会话 + 假模型 + 假执行服务（tests/helpers/fake-sandbox.ts）走一遍「缺变量 → 填写 → 确认 → 脚本拿到变量 → 输出打码」。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";
import type { ToolInvocation } from "../server/engine/agent-types.ts";
import type { ToolContext } from "../server/engine/tools.ts";

await setupTestDb("skill-env");
await import("../server/assets/hooks");
const { startFakeSandbox } = await import("./helpers/fake-sandbox.ts");
const sbx = await startFakeSandbox({ token: "tok" });
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await sbx.stop();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, SkillEnvValues, Events, Actions, Runs, Workspaces } =
  await import("../server/db/entities.ts");
const { parseDeclaredEnv } = await import("../shared/skill-env.ts");
const { skillEnvValues } = await import("../server/skill-env.ts");
const { compileTools, toolNeedsApproval } = await import(
  "../server/engine/tools.ts"
);
const { prepareSandbox } = await import("../server/engine/sandbox.ts");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
const { collectWorkspaceSecrets, maskKnownValues } = await import(
  "../server/redact.ts"
);
const { nextsInResult } = await import("../shared/ontology/step-next.ts");
const { resource, addResource, now } = await import("../server/store.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({
  workspaceId: ws,
  role: "owner",
});
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
const M = await app.addMember("member");
const E = await app.addMember("editor");
const V = await app.addMember("viewer");
const userOf = async (as: { cookie: string }) =>
  (await app.request("/bootstrap", "GET", undefined, as)).body.user
    .id as string;
const memberId = await userOf(M);
const editorId = await userOf(E);
const ctxM: Ctx = { workspaceId: ws, userId: memberId, role: "member" };
const ctxE: Ctx = { workspaceId: ws, userId: editorId, role: "editor" };

const KEY_WS = "ws-demo-key-1234567890-SHARED";
const KEY_MEMBER = "member-demo-key-0987654321-OWN";

const upload = async (files: Record<string, string>, root: string) => {
  const zip = zipSync(
    Object.fromEntries(
      Object.entries(files).map(([p, c]) => [`${root}/${p}`, strToU8(c)]),
    ),
  );
  return app.request("/skills", "POST", {
    filename: `${root}.zip`,
    base64: Buffer.from(zip).toString("base64"),
  });
};
const envSkillMd = (env: string) =>
  `---\nname: env-skill\ndescription: 用环境变量调第三方 SDK 的技能\nmetadata:\n  env: ${env}\n---\n先 load_skill，再 run_skill_script scripts/show.sh。\n`;

// 所有准备（上传技能、建 Agent 与会话）都在第一个 test() 之前做完：node:test 在顶层还在 await 时可能先跑完已登记的测试、
// 以为没有别的测试了就执行 after()（关库、停服务），pg 上下一次查询就是 Connection terminated。

const envSkill = await upload(
  {
    "SKILL.md": envSkillMd('"DEMO_API_KEY, DEMO_REGION"'),
    // 脚本把拿到的值打印出来：输出里要被遮掉
    "scripts/show.sh":
      'echo "key=$DEMO_API_KEY region=$DEMO_REGION skill=$SKILL_NAME"\n',
  },
  "env-skill",
);
assert.equal(envSkill.status, 201, envSkill.text);
const envSkillId: string = envSkill.body.id;
const otherSkill = await upload(
  {
    "SKILL.md":
      "---\nname: other-skill\ndescription: 没声明环境变量的技能\n---\n正文\n",
    "scripts/show.sh":
      'echo "other key=[$DEMO_API_KEY] region=[$DEMO_REGION]"\n',
  },
  "other-skill",
);
assert.equal(otherSkill.status, 201, otherSkill.text);


// ---- 引擎：只注入给声明的技能脚本、确认与记住、缺变量的下一步 ----

const agent = await addResource(owner, "agent", "环境变量 Agent", {
  description: "",
  prompt: "测试",
  color: "blue",
  providerId: "demo",
  model: "",
  skillIds: [envSkillId, otherSkill.body.id],
  toolIds: [],
  mcpIds: [],
  memoryEnabled: false,
  memoryWrite: false,
  artifactEnabled: false,
  maxTurns: 12,
  maxTokens: 4096,
  timeoutSeconds: 180,
  approvalTimeoutSeconds: 300,
  autoApprove: [],
  subAgentIds: [],
  reasoningLevel: "off",
  temperature: 0.3,
  starters: [],
  promptTemplates: [],
  sandboxTools: true,
  status: "ready",
} as any);
// 会话按人：成员、编辑者各自的会话（check() 复核会话属于调用者）
const sessionOf = async (as: { cookie: string }) => {
  const s = await app.request("/sessions", "POST", {}, as);
  assert.equal(s.status, 201, s.text);
  return s.body.id as string;
};
const sessions = new Map<string, string>([
  [memberId, await sessionOf(M)],
  [editorId, await sessionOf(E)],
]);
for (const sid of sessions.values())
  await repo(Runs).insert({
    id: `run_env_${sid}`,
    workspaceId: ws,
    sessionId: sid,
    status: "running",
    mode: "live",
    snapshot: "{}",
    createdAt: now(),
  } as any);
const invocation: ToolInvocation = {
  invocationId: "inv",
  operationId: "run_env",
  turnId: "turn",
  getMemo: async () => undefined,
  setMemo: async () => {},
};
const tcFor = async (ctx: Ctx): Promise<ToolContext> => ({
  ctx: { ...ctx, trusted: true } as any,
  agentId: agent.id,
  runId: `run_env_${sessions.get(ctx.userId)}`,
  sessionId: sessions.get(ctx.userId)!,
  skills: [
    await resource(ctx, envSkillId, "skill"),
    await resource(ctx, otherSkill.body.id, "skill"),
  ] as any,
  activated: new Map([
    [envSkillId, "loaded"],
    [otherSkill.body.id, "loaded"],
  ]) as any,
  labels: new Map(),
  approvalPolicy: new Map(),
  idempotent: new Map(),
  depth: 0,
  chain: [agent.id],
  mcpServers: [],
  mcpConnections: [],
});
const textOf = (r: any) =>
  (r.content as any[]).map((c) => c.text ?? "").join("");
const args = { name: "env-skill", path: "scripts/show.sh", arguments: [] };


test("声明解析：metadata.env 是逗号 / 空格分开的字符串；写成列表、不合规的名字、系统变量都在上传时拒绝", async () => {
  assert.deepEqual(
    parseDeclaredEnv({ env: "OPENAI_API_KEY, SERPAPI_KEY  OPENAI_API_KEY" })
      .names,
    ["OPENAI_API_KEY", "SERPAPI_KEY"],
  );
  assert.deepEqual(parseDeclaredEnv({ version: "1.0" }).names, []);
  assert.deepEqual(parseDeclaredEnv(undefined).names, []);
  assert.ok(parseDeclaredEnv({ env: ["A_KEY"] }).error);
  assert.ok(parseDeclaredEnv({ env: "openai_key" }).error);
  assert.ok(parseDeclaredEnv({ env: "1KEY" }).error);
  for (const sys of [
    "PATH",
    "HOME",
    "LD_PRELOAD",
    "SKILL_NAME",
    "NODE_OPTIONS",
  ])
    assert.ok(parseDeclaredEnv({ env: sys }).error, sys);

  const list = await upload(
    {
      "SKILL.md": envSkillMd("\n    - DEMO_API_KEY"),
      "scripts/show.sh": "echo hi\n",
    },
    "env-skill",
  );
  assert.equal(list.status, 400, list.text);
  assert.match(list.text, /metadata\.env/);
  const reserved = await upload(
    { "SKILL.md": envSkillMd('"PATH"'), "scripts/show.sh": "echo hi\n" },
    "env-skill",
  );
  assert.equal(reserved.status, 400, reserved.text);
  const lower = await upload(
    { "SKILL.md": envSkillMd('"demo_key"'), "scripts/show.sh": "echo hi\n" },
    "env-skill",
  );
  assert.equal(lower.status, 400, lower.text);
});

test("存储：值加密保存，读取接口永不返回明文；工作空间共用的值只有所有者能写 / 删，个人的值成员自己写，查看者不行", async () => {
  const empty = await app.request(
    `/skills/${envSkillId}/env`,
    "GET",
    undefined,
    M,
  );
  assert.equal(empty.status, 200, empty.text);
  assert.deepEqual(
    empty.body.vars.map((v: any) => v.name),
    ["DEMO_API_KEY", "DEMO_REGION"],
  );
  assert.equal(empty.body.vars[0].workspace, null);
  assert.equal(empty.body.canEditWorkspace, false);

  const set = await app.request(
    `/skills/${envSkillId}/env/DEMO_API_KEY`,
    "PUT",
    { scope: "workspace", value: `  ${KEY_WS}\n` },
  );
  assert.equal(set.status, 200, set.text);
  assert.ok(!set.text.includes(KEY_WS), "写入的响应不带值");
  assert.equal(set.body.vars[0].workspace.updatedBy.id, owner.userId);
  assert.equal(set.body.canEditWorkspace, true);
  const row = await repo(SkillEnvValues).findOneByOrFail({
    skillId: envSkillId,
    name: "DEMO_API_KEY",
    userId: "",
  });
  assert.ok(!row.secret.includes(KEY_WS), "库里是密文");

  assert.equal(
    (
      await app.request(
        `/skills/${envSkillId}/env/DEMO_API_KEY`,
        "PUT",
        { scope: "workspace", value: "x-member-try-123" },
        M,
      )
    ).status,
    403,
    "成员不能改工作空间共用的值",
  );
  assert.equal(
    (
      await app.request(
        `/skills/${envSkillId}/env/DEMO_API_KEY`,
        "PUT",
        { scope: "workspace", value: "x-editor-try-123" },
        E,
      )
    ).status,
    403,
    "编辑者也不能（同系统集成全空间凭据：只有所有者）",
  );
  assert.equal(
    (
      await app.request(
        `/skills/${envSkillId}/env/DEMO_API_KEY?scope=workspace`,
        "DELETE",
        undefined,
        M,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await app.request(
        `/skills/${envSkillId}/env/DEMO_API_KEY`,
        "PUT",
        { scope: "user", value: "viewer-key-12345678" },
        V,
      )
    ).status,
    403,
    "查看者不能填",
  );
  assert.equal(
    (
      await app.request(
        `/skills/${envSkillId}/env/NOT_DECLARED`,
        "PUT",
        { scope: "user", value: "abc12345678" },
        M,
      )
    ).status,
    400,
    "没声明的变量不能填",
  );
  assert.equal(
    (
      await app.request(
        `/skills/${envSkillId}/env/DEMO_API_KEY`,
        "PUT",
        { scope: "user", value: "   " },
        M,
      )
    ).status,
    400,
    "空值不行",
  );

  const own = await app.request(
    `/skills/${envSkillId}/env/DEMO_API_KEY`,
    "PUT",
    { scope: "user", value: KEY_MEMBER },
    M,
  );
  assert.equal(own.status, 200, own.text);
  const seen = await app.request(
    `/skills/${envSkillId}/env`,
    "GET",
    undefined,
    M,
  );
  assert.ok(
    !seen.text.includes(KEY_MEMBER) && !seen.text.includes(KEY_WS),
    "状态里没有任何值",
  );
  assert.ok(
    seen.body.vars[0].user && seen.body.vars[0].workspace,
    "共用、个人都显示已设置",
  );
  // 别人看不到成员个人的值有没有设置
  const asEditor = await app.request(
    `/skills/${envSkillId}/env`,
    "GET",
    undefined,
    E,
  );
  assert.equal(asEditor.body.vars[0].user, null);
});

test("取值：个人的值优先，没有个人的值时用工作空间共用的；只取技能声明的变量", async () => {
  const m = await skillEnvValues(
    ctxM,
    (await resource(ctxM, envSkillId, "skill")) as any,
  );
  assert.equal(m.values.DEMO_API_KEY, KEY_MEMBER);
  assert.deepEqual(m.missing, ["DEMO_REGION"]);
  const e = await skillEnvValues(
    ctxE,
    (await resource(ctxE, envSkillId, "skill")) as any,
  );
  assert.equal(e.values.DEMO_API_KEY, KEY_WS);
});

test("打码：环境变量的值进工作空间的已知密钥集合；maskKnownValues 遮原文与编码形式", async () => {
  const secrets = await collectWorkspaceSecrets(ws);
  assert.ok(secrets.includes(KEY_WS) && secrets.includes(KEY_MEMBER));
  const masked = maskKnownValues(
    `a=${KEY_WS} b=${Buffer.from(KEY_WS).toString("base64")} c=${encodeURIComponent(KEY_WS)}`,
    [KEY_WS],
  );
  assert.ok(
    !masked.includes(KEY_WS) &&
      !masked.includes(Buffer.from(KEY_WS).toString("base64")),
    masked,
  );
});

test("缺变量：不出确认卡，执行时不跑脚本、回结构化的下一步（skill_env + 缺的变量名）", async () => {
  const tc = await tcFor(ctxM);
  const tools = await compileTools(tc);
  assert.equal(
    await toolNeedsApproval(tc, "run_skill_script", args),
    false,
    "缺变量时不让人确认一个注定失败的调用",
  );
  assert.equal(
    await toolNeedsApproval(tc, "run_skill_script", {
      ...args,
      name: "other-skill",
    }),
    true,
    "没声明变量的技能照旧每次确认",
  );
  sbx.requests.length = 0;
  const err = await tools
    .find((t) => t.name === "run_skill_script")!
    .execute("c0", args, () => {}, tc, invocation, BACKGROUND_CONTEXT)
    .then(
      () => null,
      (e: Error) => e,
    );
  assert.ok(err, "应当报错");
  assert.deepEqual(nextsInResult(err!.message), [
    {
      kind: "skill_env",
      skillId: envSkillId,
      skill: "env-skill",
      title: "Env skill",
      missing: ["DEMO_REGION"],
    },
  ]);
  assert.ok(!err!.message.includes(KEY_MEMBER));
  assert.equal(
    sbx.requests.filter((r) => r.path === "/env/exec").length,
    0,
    "没有执行脚本",
  );
});

test("注入：只给声明了变量的技能脚本，输出里的值遮掉；bash 与其他技能的脚本拿不到；第一次强制确认、确认后记住", async () => {
  assert.equal(
    (
      await app.request(`/skills/${envSkillId}/env/DEMO_REGION`, "PUT", {
        scope: "workspace",
        value: "region-eu-west-1",
      })
    ).status,
    200,
  );
  const tc = await tcFor(ctxM);
  const setup = await prepareSandbox(ctxM, tc.sessionId, tc.skills as any);
  assert.ok("env" in setup, JSON.stringify(setup));
  tc.env = (setup as any).env;
  const tools = await compileTools(tc);
  assert.equal(await toolNeedsApproval(tc, "run_skill_script", args), true);
  assert.equal(
    await tc.forced!.get("run_skill_script")!(args),
    "技能脚本第一次拿到环境变量",
    "第一次：强制确认（Solo、免确认名单都不放行）",
  );
  assert.deepEqual(await tc.approvalNotices!.get("run_skill_script")!(args), {
    code: "skill_env",
    vars: ["DEMO_API_KEY", "DEMO_REGION"],
  });
  assert.equal(
    await tc.forced!.get("run_skill_script")!({ ...args, name: "other-skill" }),
    null,
    "没声明变量的技能不强制",
  );

  sbx.requests.length = 0;
  const run = tools.find((t) => t.name === "run_skill_script")!;
  const r = await run.execute(
    "c1",
    args,
    () => {},
    tc,
    invocation,
    BACKGROUND_CONTEXT,
  );
  const out = textOf(r);
  assert.match(out, /skill=env-skill/);
  assert.match(out, /region=\[已隐藏\]/, out);
  assert.ok(
    !out.includes(KEY_MEMBER) && !out.includes("region-eu-west-1"),
    "交给模型的输出里没有值：" + out,
  );
  assert.match(out, /已把 DEMO_API_KEY、DEMO_REGION 交给这次脚本执行/);
  const execs = sbx.requests.filter((x) => x.path === "/env/exec");
  assert.equal(execs.length, 1);
  assert.deepEqual(
    execs[0].body.env,
    {
      DEMO_API_KEY: KEY_MEMBER,
      DEMO_REGION: "region-eu-west-1",
      SKILL_NAME: "env-skill",
    },
    "个人的值优先、共用的值补上",
  );

  // 确认过一次：同一技能同一组变量不再强制（之后按平常的规则：run_skill_script 照旧需要确认）
  assert.equal(await tc.forced!.get("run_skill_script")!(args), null);
  assert.equal(await tc.approvalNotices!.get("run_skill_script")!(args), null);
  // 别人（编辑者）第一次用：照样要确认
  const tcE = await tcFor(ctxE);
  await compileTools(tcE);
  assert.equal(
    await tcE.forced!.get("run_skill_script")!(args),
    "技能脚本第一次拿到环境变量",
  );

  // bash 与其他技能的脚本拿不到
  sbx.requests.length = 0;
  const bash = await tools
    .find((t) => t.name === "bash")!
    .execute(
      "c2",
      { command: 'echo "bash=[$DEMO_API_KEY][$DEMO_REGION]"' },
      () => {},
      tc,
      invocation,
      BACKGROUND_CONTEXT,
    );
  assert.match(textOf(bash), /bash=\[\]\[\]/);
  const other = await run.execute(
    "c3",
    { ...args, name: "other-skill" },
    () => {},
    tc,
    invocation,
    BACKGROUND_CONTEXT,
  );
  assert.match(textOf(other), /other key=\[\] region=\[\]/);
  for (const x of sbx.requests.filter((q) => q.path === "/env/exec"))
    assert.ok(
      !JSON.stringify(x.body).includes(KEY_MEMBER) &&
        !JSON.stringify(x.body).includes("region-eu-west-1"),
      JSON.stringify(x.body.env),
    );
});

test("给模型的说明：技能目录与 load_skill 结果写明只能用 run_skill_script 执行（bash 读不到）；没声明的技能不变", async () => {
  const { skillMetadata } = await import("../server/engine/skills-resources.ts");
  const env = (await resource(ctxM, envSkillId, "skill")) as any;
  const other = (await resource(ctxM, otherSkill.body.id, "skill")) as any;
  assert.match(skillMetadata(env).description, /DEMO_API_KEY、DEMO_REGION.*run_skill_script.*bash 里读不到/);
  assert.equal(skillMetadata(other).description, other.data.description);
  const tc = await tcFor(ctxM);
  const tools = await compileTools(tc);
  const loaded = JSON.parse(textOf(await tools.find((t) => t.name === "load_skill")!.execute("ls", { name: "env-skill" }, () => {}, tc, invocation, BACKGROUND_CONTEXT)).replace(/^\[step:[^\]]+\]\s*/, ""));
  assert.match(loaded.env, /run_skill_script/);
});

test("还没加载的技能：不出确认卡、不强制（执行时报「请先加载这个技能」），加载后照常", async () => {
  const tc = await tcFor(ctxE);
  tc.activated = new Map() as any;
  await compileTools(tc);
  assert.equal(await toolNeedsApproval(tc, "run_skill_script", args), false);
  assert.equal(await tc.forced!.get("run_skill_script")!(args), null);
  tc.activated.set(envSkillId, "loaded" as any);
  assert.equal(await toolNeedsApproval(tc, "run_skill_script", args), true);
});

test("记住的是「技能内容 + 变量名」：技能换了脚本（内容摘要变了）要再确认一次", async () => {
  const tc = await tcFor(ctxM);
  await compileTools(tc);
  assert.equal(await tc.forced!.get("run_skill_script")!(args), null);
  const s = tc.skills[0] as any;
  tc.skills[0] = { ...s, data: { ...s.data, digest: "changed" } };
  assert.equal(
    await tc.forced!.get("run_skill_script")!(args),
    "技能脚本第一次拿到环境变量",
  );
});

// ---- 端到端：Kumi 会话里缺变量 → 填写 → 确认 → 脚本拿到变量 → 输出打码 ----

test("端到端（假模型 + 假执行服务）：缺变量回下一步 → 填写 → 第一次确认卡写明变量 → 脚本拿到变量、记录里打码 → 再跑不再提示变量", async () => {
  const provider = await app.request("/resources", "POST", {
    kind: "provider",
    name: "测试模型",
    data: {
      protocol: "openai",
      baseUrl: model.base,
      model: "env-kumi",
      contextWindow: 32000,
      maxRetries: 0,
    },
    secret: "k",
  });
  assert.equal(provider.status, 201, provider.text);
  const row = await repo(Workspaces).findOneByOrFail({ id: ws });
  const st = JSON.parse(row.settings || "{}");
  await repo(Workspaces).update(
    { id: ws },
    {
      settings: JSON.stringify({
        ...st,
        assistant: { ...st.assistant, providerId: provider.body.id },
      }),
    },
  );
  // 换一个全新的人（还没填、没同意过）：编辑者，只有共用的 DEMO_API_KEY；先删掉共用的 DEMO_REGION
  assert.equal(
    (
      await app.request(
        `/skills/${envSkillId}/env/DEMO_REGION?scope=workspace`,
        "DELETE",
      )
    ).status,
    200,
  );
  const toolText: string[] = [];
  model.setScript("env-kumi", (i) => {
    if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
    const n = i.toolResults.length;
    if (n) toolText.push(i.toolResults[n - 1].content);
    if (n === 0)
      return {
        calls: [{ id: "l1", name: "load_skill", args: { name: "env-skill" } }],
      };
    if (n === 1)
      return { calls: [{ id: "r1", name: "run_skill_script", args }] };
    return { text: "好了" };
  });
  const runOnce = async () => {
    const s = await app.request("/sessions", "POST", {}, E);
    assert.equal(s.status, 201, s.text);
    const r = await app.request(
      `/sessions/${s.body.id}/runs`,
      "POST",
      { input: "跑一下技能脚本" },
      E,
    );
    assert.equal(r.status, 201, r.text);
    return r.body.runId as string;
  };
  const waitRunRow = async (runId: string) => {
    for (let n = 0; n < 1500; n++) {
      const row = await repo(Runs).findOneBy({ id: runId });
      if (
        row &&
        !["running", "awaiting_approval", "queued"].includes(row.status)
      )
        return row;
      await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error("运行没有结束");
  };
  const approvalOf = async (runId: string) => {
    for (let n = 0; n < 1500; n++) {
      const ev = await repo(Events).findOne({
        where: { runId, type: "approval_required" },
      });
      if (ev) return JSON.parse(ev.data);
      const run = await repo(Runs).findOneBy({ id: runId });
      if (
        run &&
        !["running", "awaiting_approval", "queued"].includes(run.status)
      )
        return null;
      await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error("没有等到确认卡或运行结束");
  };

  // 1. 缺变量：不出确认卡，工具结果里是结构化的下一步
  toolText.length = 0;
  const r1 = await runOnce();
  assert.equal(await approvalOf(r1), null, "缺变量时没有确认卡");
  await waitRunRow(r1);
  const miss = toolText.find((x) => x.includes("skill_env"));
  assert.ok(miss, toolText.join("\n---\n"));
  assert.deepEqual(nextsInResult(miss!), [
    {
      kind: "skill_env",
      skillId: envSkillId,
      skill: "env-skill",
      title: "Env skill",
      missing: ["DEMO_REGION"],
    },
  ]);

  // 2. 填写（编辑者自己的值）
  assert.equal(
    (
      await app.request(
        `/skills/${envSkillId}/env/DEMO_REGION`,
        "PUT",
        { scope: "user", value: "editor-region-ap-northeast-1" },
        E,
      )
    ).status,
    200,
  );

  // 3. 第一次带着变量执行：确认卡写明会拿到哪些变量、不给「以后自动执行」
  toolText.length = 0;
  const r2 = await runOnce();
  const card = await approvalOf(r2);
  assert.ok(card, "应当出确认卡");
  assert.equal(card.tool, "run_skill_script");
  assert.equal(card.notice, "skill_env");
  assert.deepEqual(card.noticeVars, ["DEMO_API_KEY", "DEMO_REGION"]);
  assert.equal(card.alwaysAsk, true);
  assert.equal(
    (
      await app.request(
        `/actions/${card.actionId}/decision`,
        "POST",
        { approved: true },
        E,
      )
    ).status,
    200,
  );
  const done = await waitRunRow(r2);
  assert.equal(done.status, "completed", JSON.stringify(done).slice(0, 400));
  const out = toolText.join("\n");
  assert.match(out, /key=\[已隐藏\] region=\[已隐藏\] skill=env-skill/, out);
  // 4. 运行记录（事件、确认记录）里也没有值
  const evs = await repo(Events).find({ where: { runId: r2 } });
  const all =
    JSON.stringify(evs) +
    JSON.stringify(await repo(Actions).find({ where: { runId: r2 } }));
  assert.ok(
    !all.includes(KEY_WS) && !all.includes("editor-region-ap-northeast-1"),
    "运行记录里没有值",
  );

  // 5. 再跑：确认卡还在（run_skill_script 平常就要确认），但不再写环境变量的说明
  const r3 = await runOnce();
  const card3 = await approvalOf(r3);
  assert.ok(card3);
  assert.equal(card3.notice, undefined);
  assert.equal(
    (
      await app.request(
        `/actions/${card3.actionId}/decision`,
        "POST",
        { approved: false, reason: "不用了" },
        E,
      )
    ).status,
    200,
  );
  await waitRunRow(r3);
});
