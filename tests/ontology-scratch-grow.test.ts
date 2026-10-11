// 没有模板时从数据「长出」类型（计划 M2-11）：纯函数。属性、类型、主键、个人信息、业务说明初稿、关系（按覆盖率）、
// 分页建议。打分全部复用 M2-3 的 profileTable / suggestColumnMapping / checkMapping / scoreLinks。
import test from "node:test";
import assert from "node:assert/strict";
import { growType, propertyNameOf, suggestPaging, linkTargetFromTable } from "../shared/ontology/build/grow-type.ts";
import { validateDef } from "../shared/ontology/validate.ts";
import { emptyDef } from "../shared/ontology/types.ts";

const csv = (text: string) => {
  const [head, ...lines] = text.trim().split("\n");
  const columns = head.split(",");
  return { columns, rows: lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [columns[i], v === "" ? null : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v]))) };
};

const KOLS = csv(`昵称,平台,粉丝数,报价,联系人微信
小美,小红书,120000,8000,wx_mei01
阿强,抖音,350000,15000,wx_qiang
桃子,小红书,56000,3000,wx_taozi
大熊,B站,89000,6000,wx_bear
柚子,小红书,23000,1500,wx_youzi
橙子,抖音,410000,18000,wx_orange`);

const COLLABS = csv(`达人,活动,发布日期,曝光,互动,费用
小美,秋季上新,2026-09-03,52000,2600,8000
阿强,秋季上新,2026-09-05,180000,5400,15000
桃子,秋季上新,2026-09-08,21000,1300,3000
小美,中秋礼盒,2026-09-15,61000,3050,8000
大熊,中秋礼盒,2026-09-18,40000,1600,6000
路人,中秋礼盒,2026-09-20,9000,200,500`);

test("达人名单 → 达人：属性类型、选项、主键、标题、个人信息、业务说明初稿", () => {
  const g = growType({ table: KOLS, name: "influencer", title: "达人", sourceLabel: "达人名单.csv", currency: "CNY", locale: "zh" });
  const t = g.type;
  assert.equal(t.origin, "native");
  assert.equal(t.storage, "stored");
  assert.equal(t.kind, "entity");
  const byCol = Object.fromEntries(g.properties.map((p) => [p.column, p]));
  assert.equal(byCol["昵称"].property, "display_name");
  assert.equal(byCol["平台"].property, "platform");
  const platform = t.properties.find((p) => p.name === "platform")!;
  assert.equal(platform.type, "single_select");
  assert.deepEqual(platform.options!.map((o) => o.value).sort(), ["B站", "小红书", "抖音"].sort());
  assert.equal(t.properties.find((p) => p.name === "followers")!.type, "number");
  const quote = t.properties.find((p) => p.name === "quote_price")!;
  assert.equal(quote.type, "currency");
  assert.equal(quote.currency, "CNY");
  const wx = t.properties.find((p) => p.name === "contact_wechat")!;
  assert.equal(wx.pii, "contact", "联系人微信是个人信息");
  assert.ok(g.properties.find((p) => p.column === "联系人微信")!.why.length > 0, "每个判断带依据");
  assert.deepEqual(t.primaryKey, ["display_name"]);
  assert.equal(t.titleProperty, "display_name");
  assert.match(g.primaryKey.why.message, /每一行都不一样/);
  // 每一样都有业务说明
  assert.ok(t.description && /达人名单\.csv/.test(t.description), t.description);
  for (const p of t.properties) assert.ok(p.description && p.description.length > 4, p.name);
  assert.match(wx.description!, /个人信息/);
  // 映射：列 → 属性；能过 M2-3 的 checkMapping；能过 validateDef（个人信息要所有者同意才算过）
  assert.deepEqual(g.mapping, { 昵称: "display_name", 平台: "platform", 粉丝数: "followers", 报价: "quote_price", 联系人微信: "contact_wechat" });
  assert.deepEqual(g.mappingProblems, []);
  const issues = validateDef({ ...emptyDef(), types: [t] }, { layer: "core", slug: "core", piiConsented: () => true });
  assert.deepEqual(issues.filter((i) => i.severity === "error"), []);
  assert.equal(g.changes.length, 1);
  assert.equal(g.changes[0].kind, "type");
  assert.equal(g.changes[0].op, "add");
  assert.ok(g.changes[0].reason);
});

test("合作记录 → 合作：事件类型、组合主键、按覆盖率识别和达人的关系", () => {
  const target = linkTargetFromTable(KOLS, { type: "influencer", title: "达人", key: "display_name", keyTitle: "昵称", column: "昵称", primaryKey: ["display_name"] });
  const g = growType({ table: COLLABS, name: "collaboration", title: "合作", sourceLabel: "合作记录.xlsx", currency: "CNY", locale: "zh", linkTargets: [target] });
  const t = g.type;
  assert.equal(t.kind, "event");
  assert.equal(t.timeProperty, "publish_date");
  assert.equal(t.properties.find((p) => p.name === "publish_date")!.type, "date");
  assert.equal(t.properties.find((p) => p.name === "cost")!.type, "currency");
  assert.equal(t.properties.find((p) => p.name === "engagements")!.type, "number");
  // 事件类数据的组合主键带上日期：同一个达人同一个活动换个日子再合作不会覆盖（走查 10）
  assert.deepEqual(t.primaryKey, ["influencer", "campaign", "publish_date"]);
  assert.match(g.primaryKey.why.message, /合起来/);
  // 关系：「达人」列 5/6 对上达人的昵称
  assert.equal(g.links.length, 1);
  const l = g.links[0];
  assert.equal(l.to, "influencer");
  assert.equal(l.coverage, 0.8333);
  assert.ok(l.link);
  assert.deepEqual(l.link!.foreignKey, { from: ["influencer"], to: ["display_name"] });
  assert.equal(l.link!.cardinality, "many_to_one");
  assert.match(l.link!.description!, /83\.3%/);
  assert.ok(g.changes.some((c) => c.kind === "link" && c.op === "add"));
  const issues = validateDef({ ...emptyDef(), types: [growType({ table: KOLS, name: "influencer", title: "达人", sourceLabel: "x", locale: "zh" }).type, t], links: [l.link!] }, { layer: "core", slug: "core", piiConsented: () => true });
  assert.deepEqual(issues.filter((i) => i.severity === "error"), []);
});

test("覆盖率低不建关系；敏感列跳过；按你的要求改名、跳过、指定主键", () => {
  const target = { type: "influencer", title: "达人", key: "display_name", keyTitle: "昵称", primaryKey: ["display_name"], values: ["甲", "乙"] };
  const t2 = csv(`编号,达人,健康状况,备注
1,丙,良好,a
2,丁,良好,b
3,甲,一般,c`);
  const g = growType({ table: t2, name: "visit", title: "拜访", sourceLabel: "f.csv", locale: "zh", linkTargets: [target], columns: [{ column: "备注", skip: true }, { column: "编号", name: "visit_no", title: "拜访编号" }] });
  assert.equal(g.links[0].link, undefined, "只对上 1/3，不建");
  assert.match(g.links[0].why.message, /先不建/);
  assert.ok(g.skipped.some((s) => s.column === "健康状况"));
  assert.ok(g.skipped.some((s) => s.column === "备注"));
  assert.ok(!g.type.properties.some((p) => /health/.test(p.name)));
  assert.equal(g.type.properties.find((p) => p.name === "visit_no")!.title, "拜访编号");
  assert.deepEqual(g.type.primaryKey, ["visit_no"]);
  const g2 = growType({ table: t2, name: "visit", title: "拜访", sourceLabel: "f.csv", locale: "zh", primaryKey: ["达人"] });
  assert.deepEqual(g2.type.primaryKey, ["influencer"]);
});

test("没有能区分每一条的列：自动编号；英文说明", () => {
  const t = csv(`城市,金额
上海,1
上海,1`);
  const g = growType({ table: t, name: "sale", title: "Sale", sourceLabel: "s.csv", locale: "en" });
  assert.deepEqual(g.type.primaryKey, ["_auto"]);
  assert.match(g.type.description!, /s\.csv/);
  assert.doesNotMatch(g.type.description!, /[\u4e00-\u9fff]/, g.type.description);
});

test("平台样本（JSON Pointer 路径）→ 来源类型：map、分页建议", () => {
  const records = [
    { note_id: "n1", title: "秋季穿搭", author: { nickname: "小美" }, stats: { liked_count: 120, collected_count: 30 }, published_at: "2026-09-03T10:00:00Z", tags: ["穿搭"] },
    { note_id: "n2", title: "中秋礼盒开箱", author: { nickname: "桃子" }, stats: { liked_count: 80, collected_count: 12 }, published_at: "2026-09-15T08:00:00Z", tags: ["中秋"] },
    { note_id: "n3", title: "护肤", author: { nickname: "小美" }, stats: { liked_count: 300, collected_count: 90 }, published_at: "2026-09-20T09:00:00Z", tags: [] },
  ];
  const g = growType({ records, name: "xhs_note", title: "小红书笔记", sourceLabel: "小红书 · list_notes", locale: "zh", origin: "source", source: { integration: "xhs", action: "list_notes", items: "/data/notes", input: { page_size: 20 } } });
  const t = g.type;
  assert.equal(t.origin, "source");
  assert.equal(t.storage, "live");
  assert.equal(t.kind, "event");
  assert.equal(t.timeProperty, "published_at");
  assert.deepEqual(t.primaryKey, ["note_id"]);
  const src = t.sources![0];
  assert.equal(src.items, "/data/notes");
  assert.equal(src.map.author_nickname, "/author/nickname");
  assert.equal(src.map.stats_liked_count, "/stats/liked_count");
  assert.equal(t.properties.find((p) => p.name === "stats_liked_count")!.type, "number");
  assert.ok(g.mapped.length === 3 && g.mapped[0].note_id === "n1", "映射后的值（验证用）");
  assert.equal(propertyNameOf("/author/nickname"), "author_nickname");
  assert.equal(propertyNameOf("likedCount"), "liked_count");
  assert.equal(propertyNameOf("日期"), "record_date");

  const pg = suggestPaging({ "/data/cursor": "string", "/data/has_more": "boolean" }, ["cursor", "page_size", "keyword"], { page_size: 20 });
  assert.deepEqual(pg.page, { style: "cursor", param: "/cursor", next: "/data/cursor", hasNext: "/data/has_more", size: { param: "/page_size", value: 20 } });
  assert.match(pg.why.message, /游标/);
  const off = suggestPaging({ "/total": "number" }, ["offset", "limit"], {});
  assert.equal(off.page.style, "offset");
  const pageNo = suggestPaging({ "/page": "number", "/total_pages": "number" }, ["page", "per_page"], {});
  assert.equal(pageNo.page.style, "page");
  assert.equal(suggestPaging({}, ["q"], {}).page.style, "none");
});
