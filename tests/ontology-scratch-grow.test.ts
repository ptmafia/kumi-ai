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
  // 三行的 1 / 2 / 3 从值上看不出是编号（也可能是数量）：由模型声明 role:"identifier"（WP11，不按「编号」这个列名认）
  const g = growType({ table: t2, name: "visit", title: "拜访", sourceLabel: "f.csv", locale: "zh", linkTargets: [target], columns: [{ column: "备注", skip: true }, { column: "编号", name: "visit_no", title: "拜访编号", role: "identifier" }] });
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

test("按出现频次与非空率定结构（Semantica 建议 5）：行太少不单独建类型；非空率 100% 设必填、≥95% 建议必填；<50% 设可选并写明", () => {
  // 20 行：编号、名称全满；城市 19/20（95%）；备注 6/20（30%）
  const lines = Array.from({ length: 20 }, (_, i) => `S${i + 1},门店${i + 1},${i === 0 ? "" : "上海"},${i < 6 ? "旗舰" : ""}`);
  const stores = csv(["编号,名称,城市,备注", ...lines].join("\n"));
  const g = growType({ table: stores, name: "store", title: "门店", sourceLabel: "门店.csv", locale: "zh" });
  const grown = (c: string) => g.properties.find((p) => p.column === c)!;
  const prop = (c: string) => g.type.properties.find((p) => p.name === grown(c).property)!;
  assert.equal(prop("编号").required, true, "编号全满：必填");
  assert.equal(prop("名称").required, true, "名称全满：必填");
  assert.equal(prop("城市").required, undefined, "95%：只建议必填（导入时空着的 1 行不会被拒）");
  assert.equal(grown("城市").fill, 0.95);
  assert.ok(grown("城市").why.some((w) => w.message === "「{column}」有 {pct} 的行有值：建议设为必填，先把空着的 {empty} 行补上"), JSON.stringify(grown("城市").why));
  assert.equal(prop("备注").required, undefined);
  assert.equal(grown("备注").sparse, true);
  assert.equal(grown("备注").fill, 0.3);
  assert.ok(grown("备注").why.some((w) => w.message === "「{column}」只有 {pct} 的行有值：设为可选，不当名字、时间或关系用"));
  assert.match(prop("备注").description!, /只有 30% 的行有值/);
  assert.equal(g.tooFew, undefined);
  assert.equal(g.changes.length, 1);

  // 稀疏的列不当名字、时间
  const sparseTitle = csv(["编号,名称,发布日期", ...Array.from({ length: 10 }, (_, i) => `N${i},${i < 3 ? `笔记${i}` : ""},${i < 2 ? "2026-09-0" + (i + 1) : ""}`)].join("\n"));
  const g2 = growType({ table: sparseTitle, name: "note", title: "笔记", sourceLabel: "n.csv", locale: "zh" });
  assert.equal(g2.type.titleProperty, g2.properties.find((p) => p.column === "编号")!.property, "名称只有 30% 有值，不当名字");
  assert.equal(g2.type.kind, "entity", "发布日期只有 20% 有值，不按它算时间");

  // 行太少：不单独建类型（不给变更），建议并进已有类型或忽略；用户确认要建时 allowFewRows
  const two = csv(`编号,名称
A,甲
B,乙`);
  const few = growType({ table: two, name: "region", title: "大区", sourceLabel: "r.csv", locale: "zh" });
  assert.deepEqual(few.tooFew, { rows: 2, min: 3 });
  assert.deepEqual(few.changes, []);
  assert.ok(few.notes.some((n) => n.message === "「{file}」只有 {rows} 行，太少，先不单独建类型：可以并进已有类型当属性，或者先不放"));
  const forced = growType({ table: two, name: "region", title: "大区", sourceLabel: "r.csv", locale: "zh", allowFewRows: true });
  assert.equal(forced.tooFew, undefined);
  assert.equal(forced.changes.length, 1);
  // 平台样本是一页，不是全部：不按行数拦
  const one = growType({ records: [{ id: "a1", name: "账户" }], name: "ad_account", title: "广告账户", sourceLabel: "x · list", locale: "zh", origin: "source", source: { integration: "x", action: "list", items: "/data" } });
  assert.equal(one.tooFew, undefined);
  assert.equal(one.changes.length, 1);
});
