/** 资产库前端逻辑（docs/superpowers/specs/2026-10-07-asset-model-design.md §4）：列表请求、打开方式、删除文案；分享对话框与列表页的渲染。 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  KIND_LABEL,
  KIND_OPTIONS,
  LIBRARY_KINDS,
  LINK_EXPIRY_OPTIONS,
  TRASHABLE,
  appendPage,
  browsing,
  canOfferPublic,
  canTransfer,
  deleteCopy,
  folderOptionsPath,
  moveTargetOptions,
  ROOT_TARGET,
  pushRecentFolder,
  recentFolderIds,
  itemMeta,
  linkUrl,
  listPath,
  openRoute,
  publicLinkNote,
  publicLinksEnabled,
  transferCandidates,
} from "../src/features/assets/library.ts";

const item = (o: any) => ({ id: "a1", kind: "page", name: "方案", description: "", ownerId: "u", ownerName: "张三", visibility: "private", parentId: null, summary: {}, size: 0, permission: "manage", createdAt: 1, updatedAt: 1, deletedAt: null, ...o });

test("listPath：浏览目录按 parentId；搜索与「我的 / 共享 / 回收站」不分目录；类型可以叠加；没选类型时限定资产库类型", () => {
  const all = new URLSearchParams(listPath({ scope: "all", kind: "all", q: "" }).split("?")[1]);
  assert.equal(all.get("kind"), LIBRARY_KINDS.filter((k) => k !== "conversation").join(","), "根目录默认不列会话（K-10）");
  assert.equal(all.get("parentId"), null);
  assert.ok(!LIBRARY_KINDS.includes("provider"), "模型连接不进资产库");
  for (const k of ["mcp", "memory"] as const) assert.ok(LIBRARY_KINDS.includes(k), `${k} 进资产库（spec 治理 §9.2）`);
  assert.ok(!LIBRARY_KINDS.includes("tool"), "工具并进技能，资产库不列（一致性审查附录 A-10 / A-24）");
  const inFolder = new URLSearchParams(listPath({ folderId: "f1", scope: "all", kind: "file", q: "" }).split("?")[1]);
  assert.equal(inFolder.get("parentId"), "f1");
  assert.equal(inFolder.get("kind"), "file");
  assert.equal(all.get("hideAuto"), "1", "「所有类型」不列自动入库的图片");
  assert.equal(inFolder.get("hideAuto"), null, "单选「文件」照常列");
  const search = new URLSearchParams(listPath({ folderId: "f1", scope: "all", kind: "all", q: " 报告 " }).split("?")[1]);
  assert.equal(search.get("q"), "报告");
  assert.equal(search.get("parentId"), null, "搜索看全部");
  const trash = new URLSearchParams(listPath({ folderId: "f1", scope: "trash", kind: "all", q: "" }).split("?")[1]);
  assert.equal(trash.get("scope"), "trash");
  assert.equal(trash.get("parentId"), null);
  assert.equal(browsing({ scope: "all", q: "" }), true);
  assert.equal(browsing({ scope: "mine", q: "" }), false);
});

test("openRoute：目录进目录、应用进应用页、会话进会话、Agent 进编辑器，其余进资产详情", () => {
  assert.deepEqual(openRoute({ id: "f", kind: "folder" }), { name: "assets", folderId: "f" });
  assert.deepEqual(openRoute({ id: "x", kind: "app" }), { name: "app", ref: "res:x" });
  assert.deepEqual(openRoute({ id: "s", kind: "conversation" }), { name: "chat", sessionId: "s" });
  assert.deepEqual(openRoute({ id: "g", kind: "agent" }), { name: "agent", agentId: "g" });
  assert.deepEqual(openRoute({ id: "m", kind: "message" }), { name: "asset", assetId: "m" });
  assert.deepEqual(openRoute({ id: "t", kind: "table" }), { name: "asset", assetId: "t" });
  assert.deepEqual(openRoute({ id: "k", kind: "skill" }), { name: "connections", tab: "skills" });
  assert.deepEqual(openRoute({ id: "w", kind: "tool" }), { name: "connections", tab: "skills" });
  assert.deepEqual(openRoute({ id: "p", kind: "mcp" }), { name: "connections", tab: "mcp" });
  assert.deepEqual(openRoute({ id: "r", kind: "memory" }), { name: "settings", tab: "assistant" });
});

test("MCP、记忆：能按类型筛选、有标签，但不能放进目录、不进回收站；工具并进技能，资产库不再按「工具」筛（附录 A-10）", () => {
  const kinds: string[] = KIND_OPTIONS.map((o) => o.value);
  for (const k of ["mcp", "memory"] as const) {
    assert.ok(kinds.includes(k), k);
    assert.ok(!TRASHABLE.includes(k), `${k} 不能放进目录`);
  }
  assert.ok(!kinds.includes("tool"));
  assert.equal(KIND_LABEL.tool, "工具");
  assert.equal(KIND_LABEL.mcp, "MCP");
  assert.equal(KIND_LABEL.memory, "记忆");
  assert.equal(itemMeta(item({ kind: "mcp" })), "MCP");
});

test("分页：游标带在请求里；接下一页保持服务端顺序（不跨页重排）、按 id 去重", () => {
  const p = new URLSearchParams(listPath({ folderId: "f1", scope: "all", kind: "all", q: "", cursor: "c2" }).split("?")[1]);
  assert.equal(p.get("cursor"), "c2");
  assert.equal(p.get("parentId"), "f1");
  assert.equal(new URLSearchParams(listPath({ scope: "all", kind: "all", q: "" }).split("?")[1]).get("cursor"), null);
  const first = [item({ id: "f", kind: "folder", updatedAt: 1 }), item({ id: "a", updatedAt: 9 })];
  const next = [item({ id: "a", updatedAt: 9 }), item({ id: "b", updatedAt: 50 })];
  assert.deepEqual(appendPage(first as any, next as any).map((i) => i.id), ["f", "a", "b"], "第二页更新的 b 不会被挪到前面");
});

test("移动对话框的目录候选：带路径（父目录 › 子目录）区分同名；最近移动过的排前面；搜索按名称与路径；排除自己", async () => {
  const { loadPinyin } = await import("../shared/match.ts");
  const { comboRows } = await import("../src/components/Combobox.tsx");
  await loadPinyin();
  assert.equal(folderOptionsPath(""), "/assets/folder-options");
  assert.equal(folderOptionsPath(" 草稿 "), "/assets/folder-options?q=%E8%8D%89%E7%A8%BF");
  const folders = [
    { id: "f1", name: "草稿", parentId: "m", path: ["市场部", "2026 Q1"] },
    { id: "f2", name: "草稿", parentId: "s", path: ["销售部"] },
    { id: "m", name: "市场部", parentId: null, path: [] },
    { id: "self", name: "我自己", parentId: null, path: [] },
  ];
  const { options, groups } = moveTargetOptions(folders, { recentIds: ["f2", "gone"], selfId: "self" });
  assert.deepEqual(groups.map((g) => g.key), ["recent", "all"]);
  assert.equal(options[0].value, ROOT_TARGET, "根目录在最前");
  assert.deepEqual(options.filter((o) => o.group === "recent").map((o) => o.value), ["f2"]);
  assert.ok(!options.some((o) => o.value === "self"));
  assert.equal(options.find((o) => o.value === "f1")!.description, "市场部 › 2026 Q1");
  assert.equal(options.filter((o) => o.value === "f2").length, 1, "最近的不在「全部」里重复");
  assert.deepEqual(comboRows(options, "市场部 草稿", groups).items.map((o) => o.value), ["f1"], "按路径搜");
  assert.deepEqual(comboRows(options, "xiaoshou").items.map((o) => o.value), [], "拼音只匹配名称，不匹配路径");
  assert.deepEqual(comboRows(options, "caogao").items.map((o) => o.value).sort(), ["f1", "f2"]);
  const mem = new Map<string, string>();
  const io = { read: (k: string) => mem.get(k) ?? null, write: (k: string, v: string) => void mem.set(k, v), remove: (k: string) => void mem.delete(k) };
  for (const id of ["a", "b", "a", "c", "d", "e", "f"]) pushRecentFolder("ws", id, io);
  assert.deepEqual(recentFolderIds("ws", io), ["f", "e", "d", "c", "a"]);
});

test("链接分享：地址按受众区分；公开链接只给页面 / 文件 / 消息，并且要空间开启", () => {
  assert.equal(linkUrl("workspace", "tok", "https://kumi.example"), "https://kumi.example/#/l/tok");
  assert.equal(linkUrl("public", "tok", "https://kumi.example"), "https://kumi.example/#/s/tok");
  for (const k of ["page", "file", "message"] as const) {
    assert.equal(canOfferPublic(k, true), true, k);
    assert.equal(canOfferPublic(k, false), false, `${k}：空间没开启`);
    assert.match(publicLinkNote(k, false) ?? "", /公开链接未开启/);
    assert.equal(publicLinkNote(k, true), null);
  }
  for (const k of ["app", "agent", "conversation", "folder", "table", "tool"] as const) {
    assert.equal(canOfferPublic(k, true), false, k);
    assert.equal(publicLinkNote(k, false), null, `${k} 本来就不能公开，不提开关`);
  }
  assert.equal(canOfferPublic(undefined, true), false);
  assert.deepEqual(LINK_EXPIRY_OPTIONS.map((o) => o.days), [null, 7, 30, 90]);
  assert.equal(publicLinksEnabled({ sharing: { publicLinks: true } }), true);
  assert.equal(publicLinksEnabled({ sharing: { publicLinks: false } }), false);
  assert.equal(publicLinksEnabled({}), false);
  assert.equal(publicLinksEnabled(undefined), false);
});

test("转移所有权：所有者或工作空间所有者能转；接收人排除当前所有者与查看者", () => {
  assert.equal(canTransfer({ ownerId: "u1" }, { userId: "u1", role: "editor" }), true);
  assert.equal(canTransfer({ ownerId: "u1" }, { userId: "u2", role: "owner" }), true);
  assert.equal(canTransfer({ ownerId: "u1" }, { userId: "u2", role: "editor" }), false);
  const people = [
    { id: "u1", role: "owner" },
    { id: "u2", role: "editor" },
    { id: "u3", role: "viewer" },
    { id: "u4", role: "owner" },
  ];
  assert.deepEqual(transferCandidates(people, "u1").map((p) => p.id), ["u2", "u4"]);
});

test("删除文案：可恢复的类型进回收站（目录说明连同内容）；应用说明先停用；回收站里是彻底删除", () => {
  assert.equal(deleteCopy(item({ kind: "page" })).confirmLabel, "移到回收站");
  assert.match(deleteCopy(item({ kind: "folder" })).description, /目录里的内容一起/);
  assert.match(deleteCopy(item({ kind: "app" })).description, /先停用/);
  assert.equal(deleteCopy(item({ kind: "agent" })).confirmLabel, "删除");
  assert.equal(deleteCopy(item({ kind: "page", deletedAt: 5 })).confirmLabel, "彻底删除");
});

test("itemMeta：类型 + 文件名 / 行数 / 下线状态", () => {
  assert.equal(itemMeta(item({ kind: "file", summary: { fileName: "a.pdf" } })), "文件 · a.pdf");
  assert.equal(itemMeta(item({ kind: "table", summary: { rows: 3 } })), "数据表 · 3 行");
  assert.equal(itemMeta(item({ kind: "app", summary: { unpublishedAt: 1 } })), "应用 · 已停用");
  assert.equal(itemMeta(item({ kind: "message" })), "消息");
});

test("AssistantText：给了 onSave 才显示「存到资产库」", async () => {
  const { AssistantText } = await import("../src/features/conversation/Messages.tsx");
  const base = { markdown: "你好", streaming: false, createdAt: 1, showTokens: false };
  // 按钮带文字（日文评审 #13）；文字包在 span 里，回复窄于 36rem 时只留图标、文字给读屏（第七轮走查）
  assert.match(renderToStaticMarkup(h(AssistantText, { ...base, onSave: () => {} })), /<button[^>]*>.*<span class="[^"]*sr-only[^"]*">存到资产库<\/span><\/button>/);
  assert.doesNotMatch(renderToStaticMarkup(h(AssistantText, base)), /存到资产库/);
  // 存过的：显示「已保存」，不再是「存到资产库」；最后一段回复的「重新生成」在同一行
  const saved = renderToStaticMarkup(h(AssistantText, { ...base, onSave: () => {}, saved: true, onRegenerate: () => {} }));
  assert.match(saved, /已保存/);
  assert.doesNotMatch(saved, /存到资产库/);
  assert.match(saved, /重新生成/);
});

test("公开范围、回收站倒计时、删除确认的固定短标题（日文评审 #4 #12 #14）", async () => {
  const { exposureOf, daysUntilPurge, purgeCountdown, deleteCopy: copy } = await import("../src/features/assets/library.ts");
  assert.deepEqual(exposureOf({ visibility: "private", exposure: "public" }), { label: "有公开链接（任何人可查看）", tone: "warn", exposure: "public" });
  assert.equal(exposureOf({ visibility: "private", exposure: "link" }).label, "知道链接的成员");
  assert.equal(exposureOf({ visibility: "edit", exposure: "members" }).label, "成员可编辑");
  assert.equal(exposureOf({ visibility: "private" }).label, "私有", "服务端没给 exposure 时按可见性");
  const day = 86_400_000;
  assert.equal(daysUntilPurge({ deletedAt: 0, purgeAt: 30 * day }, 2.5 * day), 28);
  assert.equal(daysUntilPurge({ deletedAt: day }, 30.5 * day), 1, "没给 purgeAt 时按 deletedAt + 30 天");
  assert.equal(daysUntilPurge({ deletedAt: 0, purgeAt: day }, 2 * day), 0);
  assert.equal(daysUntilPurge({ deletedAt: null }), null);
  assert.equal(purgeCountdown(3), "3 天后彻底删除");
  const long = "很长的名字".repeat(20);
  for (const c of [copy({ kind: "page", name: long, deletedAt: null }), copy({ kind: "page", name: long, deletedAt: 1 }), copy({ kind: "agent", name: long, deletedAt: null })])
    assert.ok(!c.title.includes(long), "标题里不放名字：" + c.title);
});

test("K-10：资产库默认不列会话（含调试会话）——根目录、「我的」、搜索都不带 conversation；目录里、共享给我、回收站、按类型选会话时照常", async () => {
  const kinds = (o: any) => new URLSearchParams(listPath(o).split("?")[1]).get("kind")!.split(",");
  const without = LIBRARY_KINDS.filter((k) => k !== "conversation");
  assert.deepEqual(kinds({ scope: "all", kind: "all", q: "" }), without);
  assert.deepEqual(kinds({ scope: "mine", kind: "all", q: "" }), without);
  assert.deepEqual(kinds({ folderId: "f1", scope: "all", kind: "all", q: "周报" }), without, "搜索也不带会话");
  assert.deepEqual(kinds({ folderId: "f1", scope: "all", kind: "all", q: "" }), LIBRARY_KINDS, "放进目录的会话是有意整理的，照常列出");
  assert.deepEqual(kinds({ scope: "shared", kind: "all", q: "" }), LIBRARY_KINDS);
  assert.deepEqual(kinds({ scope: "trash", kind: "all", q: "" }), LIBRARY_KINDS);
  assert.deepEqual(kinds({ scope: "all", kind: "conversation", q: "" }), ["conversation"]);
  const { kindOptions } = await import("../src/features/assets/library.ts");
  assert.equal(kindOptions({ scope: "all", q: "" })[0].label, "所有类型（不含会话）");
  assert.equal(kindOptions({ scope: "all", q: "", folderId: "f1" })[0].label, "所有类型");
  assert.ok(kindOptions({ scope: "all", q: "" }).some((o) => o.value === "conversation"), "类型筛选里仍可选会话");
});

test("K-09：「分享」列——单独分享给成员时写人数，不再只写「私有」；「我的权限」可查看 / 可编辑 / 可管理", async () => {
  const { exposureOf, PERMISSION_LABEL } = await import("../src/features/assets/library.ts");
  assert.equal(exposureOf({ visibility: "private", exposure: "private", grants: 2 }).label, "分享给 2 位成员");
  assert.equal(exposureOf({ visibility: "private", exposure: "private", grants: 1 }).label, "分享给 1 位成员");
  assert.equal(exposureOf({ visibility: "private", exposure: "private", grants: 0 }).label, "私有");
  assert.equal(exposureOf({ visibility: "private", exposure: "folder", grants: 2 }).label, "跟随目录，另分享给 2 位成员");
  assert.equal(exposureOf({ visibility: "private", exposure: "folder" }).label, "跟随目录");
  assert.equal(exposureOf({ visibility: "view", exposure: "members", grants: 3 }).label, "成员可查看", "全体成员已经能看，不再写人数");
  assert.deepEqual([PERMISSION_LABEL.view, PERMISSION_LABEL.edit, PERMISSION_LABEL.manage], ["可查看", "可编辑", "可管理"]);
});

test("K-33：消息资产不显示字节数，显示来源 Agent；其余类型照常带大小", async () => {
  const { itemMetaLine } = await import("../src/features/assets/library.ts");
  const names = (id: string) => (id === "agent_1" ? "周报助手" : undefined);
  assert.equal(itemMetaLine(item({ kind: "message", size: 300, summary: { agentId: "agent_1" } }), names), "消息 · 来自 周报助手");
  assert.equal(itemMetaLine(item({ kind: "message", size: 300, summary: { agentId: "gone" } }), names), "消息");
  assert.equal(itemMetaLine(item({ kind: "file", size: 2048, summary: { fileName: "a.pdf" } }), names), "文件 · a.pdf · 2.0 KB");
});

test("K-33：存到资产库默认放进上次移入的目录（记在本机）；目录失效时退回根目录", async () => {
  const { rememberFolder, lastFolder, forgetFolder } = await import("../src/features/assets/library.ts");
  const store = new Map<string, string>();
  const io = { read: (k: string) => store.get(k) ?? null, write: (k: string, v: string) => void store.set(k, v), remove: (k: string) => void store.delete(k) };
  assert.equal(lastFolder("ws1", io), null);
  rememberFolder("ws1", { id: "f1", name: "营销周报" }, io);
  assert.deepEqual(lastFolder("ws1", io), { id: "f1", name: "营销周报" });
  assert.equal(lastFolder("ws2", io), null, "按工作空间分开");
  rememberFolder("ws1", null, io);
  assert.equal(lastFolder("ws1", io), null, "移回根目录就不再默认放进目录");
  rememberFolder("ws1", { id: "f2", name: "x" }, io);
  forgetFolder("ws1", io);
  assert.equal(lastFolder("ws1", io), null);
});

test("资产库排序：最近更新（默认，不带参数）/ 名称 / 大小交给服务端；翻页带着同一个排序", async () => {
  const { LIBRARY_SORTS } = await import("../src/features/assets/library.ts");
  assert.deepEqual(LIBRARY_SORTS.map((s: any) => s.value), ["updated", "name", "size"]);
  const p = (sort: any, cursor?: string) => new URLSearchParams(listPath({ scope: "all", kind: "all", q: "", sort, cursor }).split("?")[1]);
  assert.equal(p("updated").get("sort"), null);
  assert.equal(p("name").get("sort"), "name");
  assert.equal(p("size", "c1").get("sort"), "size");
  assert.equal(p("size", "c1").get("cursor"), "c1");
});

test("本体（公共本体、场景）：能按类型筛选；删除进回收站但要先确认（对象和关系一起删除）；点开去本体页", async () => {
  const { trashWithoutConfirm } = await import("../src/features/assets/library.ts");
  assert.ok(KIND_OPTIONS.some((o) => o.value === "ontology"));
  assert.ok(LIBRARY_KINDS.includes("ontology"));
  assert.ok(TRASHABLE.includes("ontology"));
  assert.equal(trashWithoutConfirm({ kind: "ontology" }), false, "本体删除不能不问就删");
  assert.match(deleteCopy({ kind: "ontology", name: "大促复盘", deletedAt: null }).description, /对象和关系一起删除/);
  assert.deepEqual(openRoute({ id: "ontology_1", kind: "ontology" }), { name: "ontologyScene", id: "ontology_1" });
});

test("folderMissing：浏览目录时 404 = 目录不存在（显示「找不到这个目录」+ 回到资产库），其他错误照常重试（稳定性 M20）", async () => {
  const { folderMissing } = await import("../src/features/assets/library.ts");
  const notFound = Object.assign(new Error("找不到这个目录"), { status: 404 });
  assert.equal(folderMissing(notFound, { folderId: "folder_x", scope: "all", q: "" }), true);
  assert.equal(folderMissing(notFound, { scope: "all", q: "" }), false, "根目录没有「目录不存在」");
  assert.equal(folderMissing(notFound, { folderId: "folder_x", scope: "all", q: "报告" }), false, "搜索不按目录");
  assert.equal(folderMissing(Object.assign(new Error("x"), { status: 500 }), { folderId: "folder_x", scope: "all", q: "" }), false);
});
