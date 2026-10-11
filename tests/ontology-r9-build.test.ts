// 真实模型走查 9（阻断 2、严重 2、严重 6）的纯函数部分：
// - 构建进度按会话存：不同会话互不覆盖，新会话「接着完善」从最近一次接着；
// - 基准问题默认追加（同一句话是改），整套替换 / 删题算出会删掉哪些；
// - 验证规则的 check 恒为真被拒；
// - 收尾链接（本体页、待处理、发布、绑定到 Agent）；公共本体里「别的业务」。
import test from "node:test";
import assert from "node:assert/strict";
import { mergeSessionBuild, sessionBuildState } from "../shared/ontology/build/progress.ts";
import { constantCheck, shapeProblems } from "../shared/ontology/structure-check.ts";
import { emptyDef } from "../shared/ontology/types.ts";
import { mergeBenchmarkCases } from "../server/ontology/benchmark.ts";
import { ontologyLinks, otherBusinessTypes, wrapUpText } from "../server/ontology/build/links.ts";

test("构建进度按会话存：另一个会话从头开始不覆盖这个会话；新会话从第 2 步以后接着最近一次", () => {
  let b = mergeSessionBuild(undefined, { step: 3, path: "scratch", decisions: [{ id: "a", title: "门店怎么建", choice: "按门店名" }] }, { at: 1, sessionId: "s1" }).build;
  b = mergeSessionBuild(b, { step: 1, path: "scratch", decisions: [{ id: "b", title: "社群怎么建" }] }, { at: 2, sessionId: "s2" }).build;
  assert.equal(sessionBuildState(b, "s1")!.step, 3, "s1 的进度还在");
  assert.deepEqual(sessionBuildState(b, "s1")!.decisions.map((d) => d.id), ["a"]);
  assert.equal(sessionBuildState(b, "s2")!.step, 1);
  assert.deepEqual(sessionBuildState(b, "s2")!.decisions.map((d) => d.id), ["b"], "s2 没带上 s1 的决定");
  assert.equal(sessionBuildState(b)!.sessionId, "s2", "顶层是最近一次");
  // 新会话说「接着完善」（第 2 步以后）：从最近一次接着
  const c = mergeSessionBuild(b, { step: 4 }, { at: 3, sessionId: "s3" }).state;
  assert.equal(c.path, "scratch");
  assert.deepEqual(c.decisions.map((d) => d.id), ["b"]);
  // 没有自己那份的会话读到最近一次
  assert.equal(sessionBuildState(b, "s9")!.sessionId, "s2");
});

test("基准问题默认追加：同 id 或同一句话是改；replace 删掉不在这次里的，remove 删指定的", () => {
  const old = [
    { id: "c1", input: "粉丝最多的达人是谁" },
    { id: "c2", input: "小红书上有几个达人" },
  ];
  const add = mergeBenchmarkCases(old, [{ input: "上个月各城市门店活动的成交金额" }, { input: "粉丝最多的达人是谁？", ontologyRefs: { types: ["influencer"], metrics: [] } }]);
  assert.equal(add.cases.length, 3);
  assert.equal(add.added, 1);
  assert.equal(add.updated, 1);
  assert.equal(add.removed.length, 0);
  assert.equal(add.cases[0].id, "c1", "改的那道保留 id");
  const rep = mergeBenchmarkCases(old, [{ input: "上个月各城市门店活动的成交金额" }], { replace: true });
  assert.deepEqual(rep.removed.map((c) => c.id), ["c1", "c2"]);
  assert.equal(rep.cases.length, 1);
  const rm = mergeBenchmarkCases(old, [], { remove: ["c2"] });
  assert.deepEqual(rm.cases.map((c) => c.id), ["c1"]);
  assert.deepEqual(mergeBenchmarkCases(old, [], { remove: ["小红书上有几个达人"] }).removed.map((c) => c.id), ["c2"], "按原话删");
});

test("验证规则的 check 恒为真 / 恒为假被拒，改法指向说明或度量 filter", () => {
  for (const c of ["true", "1 == 1", "!false", "'a' == 'a'"]) assert.ok(constantCheck(c), c);
  for (const c of ["cost >= 0", "!(display_name in ['路人甲'])"]) assert.ok(!constantCheck(c), c);
  const after = { ...emptyDef(), constraints: [{ name: "unmatched_kept", on: "collaboration", check: "true", severity: "warn" as const, message: "对不上的保留", description: "对不上的保留" }] };
  const p = shapeProblems(emptyDef(), after);
  assert.equal(p.length, 1);
  assert.match(p[0].problem, /不检查任何数据/);
  assert.match(p[0].fix, /写进关系或类型的说明/);
});

test("收尾链接：本体页、待处理、发布、绑定到 Agent（就地选择框）；公共本体里别的业务", () => {
  const core = ontologyLinks({ id: "ontology_x", layer: "core" });
  assert.equal(core.ontology, "#/ontology/core");
  assert.equal(core.bind, "#/ontology/core?open=bind");
  assert.equal(ontologyLinks({ id: "ontology_s", layer: "scenario" }).publish, "#/ontology/ontology_s?open=publish");
  assert.match(core.markdown, /^\[打开本体\]\(#\/ontology\/core\) · \[去待处理\]\(#\/ontology\/core\?open=pending\) · \[去发布\]\(#\/ontology\/core\?open=publish\) · \[绑定到 Agent\]\(#\/ontology\/core\?open=bind\)$/);
  assert.match(wrapUpText({ id: "ontology_x", layer: "core" }), /不要说「我不能替你创建 Agent」/);
  const def = {
    ...emptyDef(),
    types: [
      { name: "influencer", title: "达人", origin: "native" },
      { name: "store", title: "门店", origin: "native" },
      { name: "meta_campaign", title: "Meta 广告活动", origin: "source" },
    ],
    build: { scratch: { imports: [{ type: "store", sessionId: "s1", file: "up_1" }] } },
  } as never;
  assert.deepEqual(otherBusinessTypes(def, "s1").map((x) => x.title), ["达人"], "这个会话长出来的、来自集成的不算");
  assert.deepEqual(otherBusinessTypes(def, "s2").map((x) => x.title), ["达人", "门店"]);
});
