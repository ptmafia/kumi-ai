// 界面配置资产的纯规则（shared/ui-config.ts）：白名单 schema 与不可改部件、合并（团队默认 ⊕ 个人补丁）、最小补丁、改动与前后对比。
import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUiChanges,
  applyUiPatch,
  diffUiConfig,
  diffUiPatch,
  ignoredSignature,
  parseUiConfig,
  parseUiPatch,
  todayBySections,
  productDefaultUiConfig,
  UiConfigError,
  UI_PROMOTED_MAX,
  type UiConfig,
} from "../shared/ui-config.ts";
import { TODAY_KINDS } from "../shared/today.ts";

const cfg = (promoted: string[], sections: string[] = [...TODAY_KINDS]): UiConfig =>
  ({
    sidebar: { promoted: promoted.map((id) => (id.startsWith("app:") ? { kind: "app", ref: id.slice(4) } : { kind: "nav", key: id.slice(4) })) },
    today: { sections },
  }) as UiConfig;
const ids = (c: UiConfig) => c.sidebar.promoted.map((x) => (x.kind === "nav" ? `nav:${x.key}` : `app:${x.ref}`));

test("白名单 schema：合法配置通过；未知键、未知入口、重复、超过上限一律拒绝", () => {
  assert.deepEqual(parseUiConfig(productDefaultUiConfig()), productDefaultUiConfig());
  parseUiConfig(cfg(["nav:automations", "app:res:artifact_abc"], ["pending", "goal", "connection"]));
  const bad = [
    { ...productDefaultUiConfig(), theme: "dark" },
    { sidebar: { promoted: [], hidden: ["new_session"] }, today: { sections: [] } },
    cfg(["nav:automations", "nav:automations"]),
    { sidebar: { promoted: [{ kind: "nav", key: "automations", label: "x" }] }, today: { sections: [] } },
    { sidebar: { promoted: [{ kind: "app", ref: "javascript:alert(1)" }] }, today: { sections: [] } },
    cfg([], ["weather"]),
    cfg(["nav:ontology", "nav:assets", "nav:automations", "nav:connections", "app:res:a1", "app:res:a2", "app:res:a3"]),
  ];
  for (const b of bad) assert.throws(() => parseUiConfig(b), UiConfigError, JSON.stringify(b));
});

test("不可改部件：新会话、等你处理、会话列表、工作空间入口、账号行、确认卡、权限、安全提示——任何参数都改不掉", () => {
  const locked = ["new_session", "pending", "sessions", "workspace", "account", "confirm_card", "permissions", "safety"];
  for (const part of locked) {
    for (const item of [part, `nav:${part}`]) {
      assert.throws(() => applyUiChanges(productDefaultUiConfig(), [{ op: "remove", area: "sidebar", item }]), /不是侧栏里可以改的项.*产品保证/);
      assert.throws(() => applyUiChanges(productDefaultUiConfig(), [{ op: "add", area: "sidebar", item }]), UiConfigError);
      assert.throws(() => parseUiPatch({ ops: [{ op: "remove", area: "sidebar", item }] }), /不是可以改的项/);
    }
    assert.throws(() => parseUiConfig({ sidebar: { promoted: [], [part]: false }, today: { sections: [] } }), UiConfigError);
    assert.throws(() => parseUiConfig({ ...productDefaultUiConfig(), [part]: { hidden: true } }), UiConfigError);
  }
  // 补丁里也不能塞别的键
  assert.throws(() => parseUiPatch({ ops: [], hide: ["account"] }), UiConfigError);
  assert.throws(() => parseUiPatch({ ops: [{ op: "hide", area: "sidebar", item: "nav:automations" }] }), UiConfigError);
});

test("首页「今天」的「等你处理的事」「连接需要重新授权」不能去掉，只能调顺序（工具、补丁、完整配置都拒绝）", () => {
  for (const k of ["pending", "connection"]) {
    assert.throws(() => applyUiChanges(productDefaultUiConfig(), [{ op: "remove", area: "today", item: k }]), /人必须看到的卡点/);
    assert.throws(() => parseUiPatch({ ops: [{ op: "remove", area: "today", item: k }] }), /人必须看到的卡点/);
    assert.throws(() => parseUiConfig(cfg([], [...TODAY_KINDS].filter((x) => x !== k))), /人必须看到的卡点/);
  }
  const moved = applyUiChanges(productDefaultUiConfig(), [{ op: "move", area: "today", item: "connection", position: TODAY_KINDS.length }]);
  assert.equal(moved.today.sections.at(-1), "connection");
});

test("改动：加到第几个、移动、去掉；首页可以去掉板块和调顺序；侧栏最多 6 个", () => {
  const a = applyUiChanges(productDefaultUiConfig(), [
    { op: "add", area: "sidebar", item: "nav:automations" },
    { op: "add", area: "sidebar", item: "nav:ontology", position: 1 },
    { op: "move", area: "today", item: "pending", position: 1 },
    { op: "remove", area: "today", item: "stock" },
  ]);
  assert.deepEqual(ids(a), ["nav:ontology", "nav:automations"]);
  assert.deepEqual(a.today.sections, ["pending", "connection", "site", "rule", "goal", "anomaly", "onsite"]);
  assert.throws(() => applyUiChanges(a, [{ op: "remove", area: "sidebar", item: "nav:assets" }]), /现在不在侧栏里/);
  assert.throws(() => applyUiChanges(a, [{ op: "move", area: "today", item: "stock", position: 1 }]), /要先加上/);
  const full = cfg(["nav:ontology", "nav:assets", "nav:automations", "nav:connections", "app:res:a1", "app:res:a2"]);
  assert.equal(full.sidebar.promoted.length, UI_PROMOTED_MAX);
  assert.throws(() => applyUiChanges(full, [{ op: "add", area: "sidebar", item: "app:res:a3" }]), /最多放 6 个/);
});

test("最小补丁：apply(base, diff(base, target)) = target（随机排列 300 次）", () => {
  const pool = ["nav:ontology", "nav:assets", "nav:automations", "nav:connections", "app:res:a1", "app:res:a2"];
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const pick = (xs: string[], n: number) => [...xs].sort(() => rnd() - 0.5).slice(0, n);
  for (let i = 0; i < 300; i++) {
    // 「等你处理的事」「连接需要重新授权」只能调顺序：两边都有，其余板块随机
    const today = () => pick(["pending", "connection", ...pick(["stock", "rule", "goal", "anomaly"], Math.floor(rnd() * 5))], 99);
    const base = cfg(pick(pool, Math.floor(rnd() * 7)), today());
    const target = cfg(pick(pool, Math.floor(rnd() * 7)), today());
    const patch = diffUiPatch(base, target);
    const out = applyUiPatch(base, parseUiPatch(patch));
    assert.deepEqual(out.config, target);
    assert.deepEqual(out.ignored, []);
  }
  assert.deepEqual(diffUiPatch(productDefaultUiConfig(), productDefaultUiConfig()).ops, []);
});

test("合并：团队默认更新后个人补丁照样叠上去；引用的项在默认里没了就忽略那一条（记进失效，签名稳定）", () => {
  const team1 = cfg(["nav:ontology"], ["connection", "rule", "goal", "anomaly"]);
  const mine = cfg(["nav:ontology", "nav:automations"], ["goal", "connection", "rule"]); // 加自动化、目标进度提前、去掉指标异常
  const patch = diffUiPatch(team1, mine);
  // 团队默认改了：加了「资产库」、去掉「本体」、首页去掉「自动规则」
  const team2 = cfg(["nav:assets"], ["connection", "goal", "anomaly", "pending"]);
  const { config, ignored } = applyUiPatch(team2, patch);
  assert.deepEqual(ids(config), ["nav:assets", "nav:automations"], "团队新加的保留、我加的照样在");
  assert.equal(config.today.sections[0], "goal", "我把目标进度提前仍然生效");
  assert.ok(!config.today.sections.includes("anomaly"), "我去掉的照样去掉");
  assert.ok(config.today.sections.includes("pending"), "团队新加的板块保留");
  assert.deepEqual(ignored, []);
  // 团队也去掉了「指标异常」：结果和我的本意一样，不算失效；团队去掉了我挪到前面的「目标进度」：这一条没能实现，算失效
  const team3 = cfg(["nav:assets"], ["connection", "pending"]);
  const r3 = applyUiPatch(team3, patch);
  assert.deepEqual(
    r3.ignored.map((o) => `${o.op}:${o.item}`),
    ["move:goal"],
  );
  assert.equal(ignoredSignature(r3.ignored), ignoredSignature([...r3.ignored].reverse()));
});

test("首页「今天」：按板块顺序排（同一板块保持重要性顺序）；没改过时照旧按重要性；不显示的板块拿掉", () => {
  const items = [
    { kind: "anomaly", key: "a1" },
    { kind: "goal", key: "g1" },
    { kind: "pending", key: "p1" },
    { kind: "anomaly", key: "a2" },
  ] as const;
  assert.deepEqual(
    todayBySections([...items], productDefaultUiConfig()).map((x) => x.key),
    ["a1", "g1", "p1", "a2"],
    "产品默认：原样（重要性）",
  );
  assert.deepEqual(
    todayBySections([...items], cfg([], ["pending", "anomaly", "goal"])).map((x) => x.key),
    ["p1", "a1", "a2", "g1"],
  );
  assert.deepEqual(
    todayBySections([...items], cfg([], ["goal", "pending", "connection"])).map((x) => x.key),
    ["g1", "p1"],
  );
});

test("团队默认里自己打不开的应用：存自己的界面时放回原位，不当成自己去掉的", async () => {
  const { withHidden } = await import("../server/ui-config/service.ts");
  const base = cfg(["nav:ontology", "app:res:x", "nav:assets"]);
  // 看到的（x 打不开所以不在）：本体、资产库；我加了自动化、把资产库挪到最前
  const target = cfg(["nav:assets", "nav:ontology", "nav:automations"]);
  const out = withHidden(target, { base, hidden: ["app:res:x"] });
  assert.deepEqual(ids(out), ["nav:assets", "nav:ontology", "app:res:x", "nav:automations"]);
  const patch = diffUiPatch(base, out);
  assert.ok(!patch.ops.some((o) => o.item === "app:res:x"), "补丁里没有去掉 x：" + JSON.stringify(patch.ops));
});

test("前后对比：新增绿、移动蓝、去掉红；没变的 same", () => {
  const d = diffUiConfig(cfg([], ["goal", "rule", "pending", "anomaly"]), cfg(["nav:automations"], ["pending", "goal", "rule"]));
  assert.deepEqual(d.sidebar.after, [{ id: "nav:automations", mark: "added" }]);
  assert.deepEqual(
    d.today.after.map((r) => r.mark),
    ["moved", "same", "same"],
  );
  assert.equal(d.today.before.find((r) => r.id === "anomaly")?.mark, "removed");
  assert.equal(d.today.changed, true);
});

test("版本说明：孵化写成「按「广告投放」孵化」", async () => {
  const { noteText } = await import("../src/features/ui-config/model.ts");
  assert.match(noteText({ action: "hatch", changes: [], role: "ads" }), /按「广告投放」孵化/);
});

// 新加的「今天」板块（P 流「广告落地页」）补进已经存下的配置：只补存下时还不存在的，用户自己去掉的不补回
test("新板块补进旧配置：存下时还没有的板块按产品默认的位置补进来；存下时已经有、被去掉的不补", async () => {
  const { withNewTodaySections, LEGACY_TODAY_SECTIONS } = await import("../shared/ui-config.ts");
  const old = cfg([], ["pending", "anomaly", "rule", "connection"]);
  // 没记 known（广告落地页之前存的）：按旧的六类算，site 是新的 → 补在它默认前面那一项（stock）之后；stock 不在就再往前找
  // 「站内触达方案」（onsite，Task 31）也是后加的：同样补在它默认前面那一项（anomaly）之后，不在就往前找
  assert.deepEqual(withNewTodaySections(old, undefined).today.sections, ["pending", "anomaly", "onsite", "rule", "connection", "site"]);
  assert.deepEqual(withNewTodaySections(cfg([], ["connection", "stock", "rule"]), undefined).today.sections, ["connection", "stock", "site", "rule", "onsite"]);
  // 存下时已经有 site（known 里有）、用户去掉了：不补回
  assert.deepEqual(withNewTodaySections(cfg([], ["connection", "stock", "rule", "pending"]), [...LEGACY_TODAY_SECTIONS, "site", "onsite"]).today.sections, ["connection", "stock", "rule", "pending"]);
  // 产品默认不受影响
  assert.deepEqual(withNewTodaySections(productDefaultUiConfig(), undefined).today.sections, productDefaultUiConfig().today.sections);
});
