import test from "node:test";
import assert from "node:assert/strict";
import {
  DRAFT_KEYS,
  FIELD_LABEL,
  danglingRefs,
  hiddenRefsOf,
  draftFromConfig,
  draftFromResource,
  draftToPayload,
  firstErrorField,
  isDirty,
  newAgentDraft,
  normalizeAgent,
  NUMBER_FIELDS,
  toSavePayload,
  validateAgent,
  visibleErrors,
} from "../src/features/agents/model.ts";
import { conflictLabels, rebaseDraft } from "../src/features/agents/merge.ts";

const res = (data: any, name = "落地页诊断助手") => ({ id: "agent_1", kind: "agent", name, data, updatedAt: 1 }) as any;
const valid = () => draftFromConfig("落地页诊断助手", { prompt: "你是助手" });
const resources = [
  { id: "skill_1", kind: "skill" },
  { id: "tool_1", kind: "tool" },
  { id: "mcp_1", kind: "mcp" },
  { id: "agent_2", kind: "agent" },
  { id: "prov_1", kind: "provider" },
] as any[];

test("normalizeAgent：缺省字段补成与服务端 agentSchema 相同的默认值", () => {
  assert.deepEqual(normalizeAgent({ prompt: "p" } as any), {
    description: "",
    prompt: "p",
    color: "blue",
    providerId: "demo",
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [],
    integrationIds: [],
    ontology: { ids: [], actions: [] },
    memoryEnabled: true,
    memoryWrite: false,
    artifactEnabled: true,
    sandboxTools: false,
    sandboxConfirm: false,
    skillCreator: false,
    appCreator: false,
    integrationCreator: false,
    ontologyCreator: false,
    tableWrite: false,
    workspaceAssets: true,
    soloMode: false,
    interactiveUi: true,
    maxTurns: 200,
    maxTokens: 4096,
    timeoutSeconds: 21600,
    approvalTimeoutSeconds: 1800,
    autoApprove: [],
    subAgentIds: [],
    reasoningLevel: "off",
    temperature: null,
    starters: [],
    promptTemplates: [],
    status: "draft",
  });
});

test("温度默认不设（走查 11 X1）：草稿里是空串，留空通过校验、保存为 null；填了照存；老数据的数值原样读出", () => {
  const blank = draftFromResource(res({ prompt: "p" }));
  assert.equal(blank.temperature, "");
  assert.equal(validateAgent({ ...blank, name: "A" }).temperature, undefined);
  assert.equal(draftToPayload({ ...blank, name: "A" }).data.temperature, null);
  assert.equal(draftToPayload({ ...blank, name: "A", temperature: "0.7" }).data.temperature, 0.7);
  assert.equal(normalizeAgent({ temperature: 0.3 } as any).temperature, 0.3);
});

test("normalizeAgent：artifactEnabled 用 !== false 读取——显式 false 保留，缺省视为开启（基线 §0）", () => {
  assert.equal(normalizeAgent({ artifactEnabled: false } as any).artifactEnabled, false);
  assert.equal(normalizeAgent({} as any).artifactEnabled, true);
  assert.equal(normalizeAgent({ memoryEnabled: false } as any).memoryEnabled, false);
  assert.equal(normalizeAgent(undefined).prompt, "");
});

test("normalizeAgent：丢掉未知键，非法的枚举值与非数字回落到默认值", () => {
  const n = normalizeAgent({ prompt: "p", bogus: 1, color: "red", reasoningLevel: "ultra", status: "x", maxTurns: "20", autoApprove: null } as any);
  assert.equal("bogus" in n, false);
  assert.equal(n.color, "blue");
  assert.equal(n.reasoningLevel, "off");
  assert.equal(n.status, "draft");
  assert.equal(n.maxTurns, 200, "非数字回落到默认值（200）");
  assert.deepEqual(n.autoApprove, []);
});

test("draftFromResource：数字字段转成文本；字段集合与 DRAFT_KEYS 完全一致", () => {
  const d = draftFromResource(res({ prompt: "p", maxTurns: 8, temperature: 0.5 }));
  assert.equal(d.name, "落地页诊断助手");
  assert.equal(d.maxTurns, "8");
  assert.equal(d.temperature, "0.5");
  assert.deepEqual(Object.keys(d).sort(), [...DRAFT_KEYS].sort());
  assert.equal(newAgentDraft().name, "");
  assert.equal(newAgentDraft().prompt, "", "新建的指令是空的，空着不能创建（spec 2026-10-09-agent-create §0.3）");
});

test("isDirty：老数据缺 artifactEnabled / starters / autoApprove / subAgentIds 等键，与写明默认值的同一份配置比较不算改动", () => {
  const missing = draftFromResource(res({ prompt: "p", color: "violet" }));
  const explicit = draftFromResource(
    res({ prompt: "p", color: "violet", artifactEnabled: true, starters: [], autoApprove: [], subAgentIds: [], reasoningLevel: "off", approvalTimeoutSeconds: 1800 }),
  );
  assert.equal(isDirty(missing, explicit), false);
  assert.equal(isDirty(missing, { ...missing, description: "新描述" }), true);
});

test("FIELD_LABEL：字段名的唯一来源，与表单上的标签一致（单位和「可选」不写进字段名）", () => {
  assert.equal(FIELD_LABEL.prompt, "指令");
  assert.equal(FIELD_LABEL.description, "一句话介绍");
  assert.equal(FIELD_LABEL.avatar, "头像");
  assert.equal(FIELD_LABEL.timeoutSeconds, "运行超时");
  assert.equal(FIELD_LABEL.approvalTimeoutSeconds, "确认超时");
  assert.equal(FIELD_LABEL.memoryWrite, "保存记忆");
  assert.equal(FIELD_LABEL.model, "模型名称");
  // 设置清晰度走查：不露 Temperature / tokens 这类术语
  assert.equal(FIELD_LABEL.temperature, "温度");
  assert.equal(FIELD_LABEL.maxTokens, "最大回复长度");
  assert.equal(FIELD_LABEL.reasoningLevel, "思考等级");
});

test("isDirty：名称首尾空白、空的开场问题、数字写法差异（12 与 12.0）都不算改动", () => {
  const base = { ...valid(), maxTurns: "12" };
  assert.equal(isDirty(base, { ...base, name: "  落地页诊断助手 " }), false);
  assert.equal(isDirty(base, { ...base, starters: ["", "  "] }), false);
  assert.equal(isDirty(base, { ...base, maxTurns: "12.0" }), false);
});

test("isDirty：id 列表按集合比较——取消再勾选同一项不算改动，增删算改动（裁定 M2-8）", () => {
  const base = draftFromConfig("A", { prompt: "p", toolIds: ["tool_a", "tool_b"] });
  assert.equal(isDirty(base, { ...base, toolIds: ["tool_b", "tool_a"] }), false);
  assert.equal(isDirty(base, { ...base, toolIds: ["tool_a"] }), true);
});

test("isDirty：数字框清空或填成非数字算改动", () => {
  const base = valid();
  assert.equal(isDirty(base, { ...base, maxTurns: "" }), true);
  assert.equal(isDirty(base, { ...base, maxTurns: "abc" }), true);
});

test("draftToPayload：名称去首尾空白、丢掉空的开场问题并去空白、数字转回 number；切回演示模型后模型名覆盖照样保存", () => {
  const d = { ...valid(), name: " A ", starters: [" 诊断漏斗 ", ""], maxTurns: " 20 ", temperature: "0.7", providerId: "demo", model: "gpt-5-mini" };
  const p = draftToPayload(d);
  assert.equal(p.name, "A");
  assert.deepEqual(p.data.starters, ["诊断漏斗"]);
  assert.equal(p.data.maxTurns, 20);
  assert.equal(p.data.temperature, 0.7);
  assert.equal(p.data.model, "gpt-5-mini");
  assert.equal("name" in p.data, false);
});

test("validateAgent：名称和提示词必填（只有空白也不行），长度上限与服务端一致", () => {
  assert.deepEqual(validateAgent(valid()), {});
  const e = validateAgent({ ...valid(), name: "   ", prompt: " \n " });
  assert.equal(e.name, "请输入 Agent 名称");
  assert.equal(e.prompt, "写一句话说明它负责做什么");
  assert.equal(validateAgent({ ...valid(), name: "名".repeat(81) }).name, "名称最多 80 个字");
  assert.equal(validateAgent({ ...valid(), name: " " + "名".repeat(80) + " " }).name, undefined);
  assert.equal(validateAgent({ ...valid(), description: "字".repeat(601) }).description, "一句话介绍最多 600 个字");
  assert.equal(validateAgent({ ...valid(), prompt: "字".repeat(40001) }).prompt, "「指令」最多 40000 个字");
  assert.equal(validateAgent({ ...valid(), model: "m".repeat(201) }).model, "模型名称最多 200 个字");
});

test("validateAgent：数字字段的空值、非数字、小数（整数字段）、超出范围都报错并写明范围", () => {
  for (const v of ["", "abc", "12.5", "0", "201", "-1"])
    assert.equal(validateAgent({ ...valid(), maxTurns: v }).maxTurns, "请填写 1–200 之间的整数", `maxTurns=${JSON.stringify(v)}`);
  assert.equal(validateAgent({ ...valid(), maxTurns: " 200 " }).maxTurns, undefined);
  // Chrome 的数字框允许"12.0"：整数字段接受整数值的小数写法，与 isDirty 的判断一致，保存时写成 12
  assert.equal(validateAgent({ ...valid(), maxTurns: "12.0" }).maxTurns, undefined);
  assert.equal(draftToPayload({ ...valid(), maxTurns: "12.0" }).data.maxTurns, 12);
  assert.equal(validateAgent({ ...valid(), maxTokens: "255" }).maxTokens, "请填写 256–32000 之间的整数");
  // 时长字段按分钟填（数据里是秒）：报错写分钟
  assert.equal(validateAgent({ ...valid(), timeoutSeconds: "21601" }).timeoutSeconds, "请填写 0.25–360 之间的分钟数");
  assert.equal(validateAgent({ ...valid(), timeoutSeconds: "21600" }).timeoutSeconds, undefined);
  assert.equal(validateAgent({ ...valid(), approvalTimeoutSeconds: "29" }).approvalTimeoutSeconds, "请填写 0.5–60 之间的分钟数");
  assert.equal(validateAgent({ ...valid(), temperature: "2.1" }).temperature, "请填写 0–2 之间的数值");
  assert.equal(validateAgent({ ...valid(), temperature: "0" }).temperature, undefined);
  assert.equal(validateAgent({ ...valid(), temperature: ".5" }).temperature, undefined);
});

test("validateAgent：开场问题每条最多 120 字、最多 4 条（空行不计）", () => {
  const e = validateAgent({ ...valid(), starters: ["好", "字".repeat(121)] });
  assert.equal(e["starters.1"], "每条最多 120 个字");
  assert.equal(validateAgent({ ...valid(), starters: ["1", "2", "3", "4", "5"] }).starters, "开场问题最多 4 条");
  assert.equal(validateAgent({ ...valid(), starters: ["1", "2", "3", "4", ""] }).starters, undefined);
});

test("validateAgent：id 列表超过上限报错；传入 resources 时检查所选模型连接是否还在", () => {
  const many = Array.from({ length: 6 }, (_, i) => `agent_${i}`);
  assert.equal(validateAgent({ ...valid(), subAgentIds: many }).subAgentIds, "最多选 5 个子 Agent");
  assert.equal(validateAgent({ ...valid(), skillIds: Array(31).fill("s") }).skillIds, "最多选 30 个技能");
  assert.equal(validateAgent({ ...valid(), providerId: "prov_gone" }).providerId, undefined);
  assert.equal(validateAgent({ ...valid(), providerId: "prov_gone" }, { resources }).providerId, "所选的模型连接已被删除，请重新选择");
  assert.equal(validateAgent({ ...valid(), providerId: "prov_1" }, { resources }).providerId, undefined);
});

test("firstErrorField：按页面顺序返回第一个出错的字段（开场问题取出错的那一行）", () => {
  assert.equal(firstErrorField({ prompt: "x", name: "y" }), "name");
  assert.equal(firstErrorField({ temperature: "x", prompt: "y" }), "prompt");
  assert.equal(firstErrorField({ "starters.2": "x", "starters.0": "y", providerId: "z" }), "starters.0");
  assert.equal(firstErrorField({ "promptTemplates.1.name": "x", "promptTemplates.0.content": "y" }), "promptTemplates.0.content", "子字段也能定位");
  assert.equal(firstErrorField({ maxTokens: "x", maxTurns: "y" }), "maxTurns");
  assert.equal(firstErrorField({}), null);
});

test("visibleErrors：提交前只显示失焦过的字段，提交后全部显示", () => {
  const errors = { name: "a", maxTurns: "b" };
  assert.deepEqual(visibleErrors(errors, new Set(), false), {});
  assert.deepEqual(visibleErrors(errors, new Set(["maxTurns"]), false), { maxTurns: "b" });
  assert.deepEqual(visibleErrors(errors, new Set(), true), errors);
});

test("danglingRefs / toSavePayload：已删除的引用在保存时去掉（基线 §8.1：子 Agent 被删后父 Agent 原样保存会 404）", () => {
  const d = draftFromConfig("A", {
    prompt: "p",
    skillIds: ["skill_1", "skill_gone"],
    toolIds: ["tool_1"],
    mcpIds: ["mcp_gone"],
    subAgentIds: ["agent_2", "agent_gone"],
  });
  assert.deepEqual(danglingRefs(d, resources), [
    { key: "skillIds", id: "skill_gone" },
    { key: "mcpIds", id: "mcp_gone" },
    { key: "subAgentIds", id: "agent_gone" },
  ]);
  const p = toSavePayload(d, resources);
  assert.deepEqual(p.data.skillIds, ["skill_1"]);
  assert.deepEqual(p.data.mcpIds, []);
  assert.deepEqual(p.data.subAgentIds, ["agent_2"]);
  // kind 不对也算失效：把一个工具 id 填进 skillIds
  assert.deepEqual(danglingRefs(draftFromConfig("A", { prompt: "p", skillIds: ["tool_1"] }), resources), [{ key: "skillIds", id: "tool_1" }]);
});

test("rebaseDraft：本地没改的字段取最新值，本地改了而别处没改的保留本地值；adopted 列出取了新值的字段", () => {
  const base = valid();
  const r = rebaseDraft(base, { ...base, description: "本地改的描述" }, { ...base, prompt: "别处改的提示词" });
  assert.equal(r.draft.description, "本地改的描述");
  assert.equal(r.draft.prompt, "别处改的提示词");
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.adopted, ["prompt"]);
  assert.deepEqual(rebaseDraft(base, base, base).adopted, []);
});

test("rebaseDraft：两边都改了同一个字段且结果不同，记为冲突并保留本地值", () => {
  const base = valid();
  const r = rebaseDraft(base, { ...base, description: "A 的描述" }, { ...base, description: "B 的描述" });
  assert.equal(r.draft.description, "A 的描述");
  assert.deepEqual(r.conflicts, ["description"]);
  assert.equal(conflictLabels(r.conflicts), "「一句话介绍」");
});

test("rebaseDraft：两边改成了同样的值，不算冲突", () => {
  const base = valid();
  assert.deepEqual(rebaseDraft(base, { ...base, maxTurns: "20" }, { ...base, maxTurns: "20.0" }).conflicts, []);
});

test("rebaseDraft：调试栏勾了「以后自动允许」让服务端多了一条白名单，本地没动白名单——合并进来，不算冲突", () => {
  const base = valid();
  const r = rebaseDraft(base, { ...base, prompt: "本地改的提示词" }, { ...base, autoApprove: ["tool_abc"] });
  assert.deepEqual(r.draft.autoApprove, ["tool_abc"]);
  assert.equal(r.draft.prompt, "本地改的提示词");
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.adopted, ["autoApprove"]);
});

test("rebaseDraft：id 列表按集合做三方合并——本地点了「恢复询问」、同时调试栏勾了「以后自动允许」，两边的改动都保留、不算冲突", () => {
  const base = draftFromConfig("A", { prompt: "p", autoApprove: ["tool_a", "tool_c"] });
  const draft = { ...base, autoApprove: ["tool_c"] }; // 本地：tool_a 恢复询问
  const latest = { ...base, autoApprove: ["tool_a", "tool_c", "tool_b"] }; // 别处：tool_b 以后自动允许
  const r = rebaseDraft(base, draft, latest);
  assert.deepEqual([...r.draft.autoApprove].sort(), ["tool_b", "tool_c"]);
  assert.deepEqual(r.conflicts, []);
  // 别处删掉的、本地没动的，也照别处删掉
  const r2 = rebaseDraft(base, { ...base, autoApprove: ["tool_a", "tool_c", "tool_d"] }, { ...base, autoApprove: ["tool_a"] });
  assert.deepEqual([...r2.draft.autoApprove].sort(), ["tool_a", "tool_d"]);
  assert.deepEqual(r2.conflicts, []);
});

test("rebaseDraft：两边各自新增了同一个 id，合并结果里只出现一次", () => {
  const base = draftFromConfig("A", { prompt: "p", skillIds: ["skill_1"] });
  const both = { ...base, skillIds: ["skill_1", "skill_new"] };
  const r = rebaseDraft(base, both, { ...both });
  assert.deepEqual([...r.draft.skillIds].sort(), ["skill_1", "skill_new"]);
  assert.deepEqual(r.conflicts, []);
});

test("rebaseDraft（终审 Minor 3）：刚点「添加开场问题」留下的空行遇到一次合并（调试栏勾了「以后自动允许」），这一行不能消失", () => {
  const base = draftFromConfig("A", { prompt: "p", starters: ["问题一"] });
  const draft = { ...base, starters: ["问题一", ""] };
  const r = rebaseDraft(base, draft, { ...base, autoApprove: ["tool_x"] });
  assert.deepEqual(r.draft.starters, ["问题一", ""]);
  assert.deepEqual(r.draft.autoApprove, ["tool_x"]);
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.adopted, ["autoApprove"]);
});

test("rebaseDraft（终审 Minor 3）：本地只改了写法（名称末尾的空格、数字写成 12.）——别处没改就保留本地原样；别处改了就取别处的新值，不算冲突", () => {
  const base = draftFromConfig("A", { prompt: "p", maxTurns: 12 });
  const draft = { ...base, name: "A ", maxTurns: "12." };
  const kept = rebaseDraft(base, draft, { ...base, prompt: "别处改的提示词" });
  assert.equal(kept.draft.name, "A ");
  assert.equal(kept.draft.maxTurns, "12.");
  assert.deepEqual(kept.adopted, ["prompt"]);
  const taken = rebaseDraft(base, draft, { ...base, name: "B", maxTurns: "20" });
  assert.equal(taken.draft.name, "B");
  assert.equal(taken.draft.maxTurns, "20");
  assert.deepEqual(taken.conflicts, [], "本地没有实质改动，不能因为写法不同就把别处的修改当成冲突");
});

test("validateAgent：提示词模板——名字只能小写字母数字 - _ 且 ≤40、正文必填 ≤4000、最多 20 条、名字不能重复", () => {
  const withTemplates = (promptTemplates: any[]) => ({ ...valid(), promptTemplates });
  assert.equal(validateAgent(withTemplates([{ name: "weekly", content: "x" }])).promptTemplates, undefined);
  assert.match(validateAgent(withTemplates([{ name: "Weekly Report", content: "x" }]))["promptTemplates.0.name"]!, /小写字母/);
  assert.match(validateAgent(withTemplates([{ name: "weekly", content: "" }]))["promptTemplates.0.content"]!, /正文/);
  assert.match(validateAgent(withTemplates([{ name: "weekly", content: "x".repeat(4001) }]))["promptTemplates.0.content"]!, /4000/);
  assert.match(validateAgent(withTemplates([{ name: "a", content: "x" }, { name: "a", content: "y" }]))["promptTemplates.1.name"]!, /重复/);
  assert.match(validateAgent(withTemplates(Array.from({ length: 21 }, (_, i) => ({ name: "t" + i, content: "x" })))).promptTemplates!, /20/);
  // 名字与正文都为空的行是"还没填的空行"，保存时丢掉，不报错
  assert.equal(Object.keys(validateAgent(withTemplates([{ name: "", content: "" }]))).some((k) => k.startsWith("promptTemplates")), false);
});

test("draftToPayload / isDirty：提示词模板去掉空行、名字去空白；只是多了一个空行不算改动", () => {
  const base = draftFromResource(res({ prompt: "p", promptTemplates: [{ name: "weekly", content: "x" }] }));
  const withBlank = { ...base, promptTemplates: [...base.promptTemplates, { name: "", content: "" }] };
  assert.equal(isDirty(base, withBlank), false);
  const p = draftToPayload({ ...withBlank, promptTemplates: [{ name: " weekly ", content: "x" }, { name: "", content: "" }] });
  assert.deepEqual(p.data.promptTemplates, [{ name: "weekly", content: "x" }]);
});

test("Phase 9：normalizeAgent 把缺失的 sandboxTools 读成 false（默认关），DRAFT_KEYS 与 FIELD_LABEL 都有这个字段", () => {
  assert.equal(normalizeAgent({}).sandboxTools, false);
  assert.equal(normalizeAgent({ sandboxTools: true } as any).sandboxTools, true);
  assert.ok((DRAFT_KEYS as readonly string[]).includes("sandboxTools"));
  assert.equal((FIELD_LABEL as Record<string, string>).sandboxTools, "代码执行");
});

test("skillCreator：缺失读成 false（默认关），DRAFT_KEYS 与 FIELD_LABEL 都有这个字段", () => {
  assert.equal(normalizeAgent({}).skillCreator, false);
  assert.equal(normalizeAgent({ skillCreator: true } as any).skillCreator, true);
  assert.ok((DRAFT_KEYS as readonly string[]).includes("skillCreator"));
  assert.equal((FIELD_LABEL as Record<string, string>).skillCreator, "技能构建");
});

test("Solo：normalizeAgent 缺失读成 false；字段与标签齐全；数字范围放宽到 200 轮 / 21600 秒（6 小时）", () => {
  assert.equal(normalizeAgent({}).soloMode, false);
  assert.equal(normalizeAgent({ soloMode: true } as any).soloMode, true);
  assert.ok((DRAFT_KEYS as readonly string[]).includes("soloMode"));
  assert.equal((FIELD_LABEL as Record<string, string>).soloMode, "自动运行");
  assert.equal(NUMBER_FIELDS.maxTurns.max, 200);
  assert.equal(NUMBER_FIELDS.timeoutSeconds.max, 21600);
});

test("hiddenRefs：绑定着、但在我看不到的目录里的不算已删除，保存时保留（目录权限终审 I1）", () => {
  const d = draftFromConfig("A", { prompt: "p", skillIds: ["skill_1", "skill_hidden", "skill_gone"] });
  const withHidden = [...resources, { id: "agent_x", kind: "agent", name: "X", data: {}, hiddenRefs: ["skill_hidden"] } as any];
  assert.deepEqual(danglingRefs(d, withHidden), [{ key: "skillIds", id: "skill_gone" }]);
  assert.deepEqual(hiddenRefsOf(d, withHidden), [{ key: "skillIds", id: "skill_hidden" }]);
  assert.deepEqual(toSavePayload(d, withHidden).data.skillIds, ["skill_1", "skill_hidden"]);
});

test("系统集成：integrationIds 缺失读成 []、上限 10、字段与标签齐全；integrationCreator 缺失读成 false", () => {
  assert.deepEqual(normalizeAgent({}).integrationIds, []);
  assert.deepEqual(normalizeAgent({ integrationIds: ["int_1", 3] } as any).integrationIds, ["int_1"]);
  assert.equal(normalizeAgent({}).integrationCreator, false);
  assert.equal(normalizeAgent({ integrationCreator: true } as any).integrationCreator, true);
  for (const k of ["integrationIds", "integrationCreator"]) assert.ok((DRAFT_KEYS as readonly string[]).includes(k), k);
  assert.equal((FIELD_LABEL as Record<string, string>).integrationIds, "系统集成");
  assert.equal((FIELD_LABEL as Record<string, string>).integrationCreator, "集成构建");
  const ok = { ...valid(), integrationIds: Array.from({ length: 10 }, (_, i) => `int_${i}`) };
  assert.equal(validateAgent(ok).integrationIds, undefined);
  assert.equal(validateAgent({ ...ok, integrationIds: [...ok.integrationIds, "int_x"] }).integrationIds, "最多选 10 个系统集成");
  // 按集合比较：换了顺序不算改动
  const a = draftFromConfig("A", { prompt: "p", integrationIds: ["int_1", "int_2"] });
  assert.equal(isDirty(a, { ...a, integrationIds: ["int_2", "int_1"] }), false);
  assert.equal(isDirty(a, { ...a, integrationIds: ["int_1"] }), true);
});

test("系统集成：已删除的集成在保存时去掉，看不到的（在别人的目录里）保留；kind 不对也算已删除", () => {
  const withInt = [...resources, { id: "int_1", kind: "integration" }, { id: "agent_x", kind: "agent", name: "X", data: {}, hiddenRefs: ["int_hidden"] }] as any[];
  const d = draftFromConfig("A", { prompt: "p", integrationIds: ["int_1", "int_hidden", "int_gone", "tool_1"] });
  assert.deepEqual(danglingRefs(d, withInt), [
    { key: "integrationIds", id: "int_gone" },
    { key: "integrationIds", id: "tool_1" },
  ]);
  assert.deepEqual(hiddenRefsOf(d, withInt), [{ key: "integrationIds", id: "int_hidden" }]);
  assert.deepEqual(toSavePayload(d, withInt).data.integrationIds, ["int_1", "int_hidden"]);
});

test("本体绑定（M1-7）：老数据补成空绑定、形状不对的丢掉；草稿往返；id / 动作按集合比较；删掉的本体保存时去掉、看不到的保留；上限", () => {
  assert.deepEqual(normalizeAgent({ prompt: "p" } as any).ontology, { ids: [], actions: [] });
  assert.deepEqual(normalizeAgent({ ontology: { ids: ["ontology_a", 3], actions: "x" } } as any).ontology, { ids: ["ontology_a"], actions: [] });
  assert.equal(FIELD_LABEL.ontology, "本体");
  assert.ok(DRAFT_KEYS.indexOf("ontology") === DRAFT_KEYS.indexOf("integrationIds") + 1, "在能力页签、系统集成之后");

  const d = draftFromConfig("A", { prompt: "p", ontology: { ids: ["ontology_a", "ontology_b"], actions: ["promo.tag"] } });
  assert.deepEqual(draftToPayload(d).data.ontology, { ids: ["ontology_a", "ontology_b"], actions: ["promo.tag"] });
  assert.equal(isDirty(d, { ...d, ontology: { ids: ["ontology_b", "ontology_a"], actions: ["promo.tag"] } }), false, "换顺序不算改动");
  assert.equal(isDirty(d, { ...d, ontology: { ids: ["ontology_a", "ontology_b"], actions: [] } }), true);

  const res2 = [...resources, { id: "ontology_a", kind: "ontology" }, { id: "agent_x", kind: "agent", hiddenRefs: ["ontology_hidden"] }] as any[];
  const withHidden = { ...d, ontology: { ids: ["ontology_a", "ontology_gone", "ontology_hidden"], actions: ["promo.tag"] } };
  assert.deepEqual(toSavePayload(withHidden, res2).data.ontology, { ids: ["ontology_a", "ontology_hidden"], actions: ["promo.tag"] });

  const many = { ...valid(), ontology: { ids: ["a", "b", "c", "d", "e", "f"], actions: [] } };
  assert.equal(validateAgent(many).ontology, "最多绑定 5 个本体");
  assert.equal(firstErrorField(validateAgent(many)), "ontology");
});
