// 资产库 + 附件（不需要模型的部分）：每条 3 次。用法：node assets.mjs [只跑的用例名片段]
import http from "node:http";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { makeCopy, Server, roles, runCase, dbAll, expect, log, sleep, WS } from "./plib.mjs";
import { FILE, sampleFiles, mkFileAsset, replaceFileAsset, closeFixtures, mkPage, mimeOf, sha256, makeCsv, makeXlsx, PNG } from "./assets-lib.mjs";

const ONLY = process.argv[2] || "";
const M = "资产库", MA = "附件";
const dir = makeCopy("assets-1");
const DATA = join(dir, "data");
const DB = join(DATA, "kumi.sqlite");
const srv = new Server(dir);
log("起服务", await srv.start(), srv.base, "pid", srv.pid);
const R = await roles(srv.base);
const o = R.owner;
const run = (mod, name, fn) => (!ONLY || name.includes(ONLY) ? runCase(mod, name, 3, fn, FILE) : null);
const enc = encodeURIComponent;

const list = async (c, qs) => (await c.ok(`/assets?${qs}`)).items;
const uploadsDir = (sid) => join(DATA, "uploads", WS, sid);
const indexOf = (sid) => { try { return JSON.parse(readFileSync(join(uploadsDir(sid), "index.json"), "utf8")); } catch { return []; } };
const filesIn = (d) => (existsSync(d) ? readdirSync(d) : []);
const newSession = async (c = o) => (await c.ok("/sessions", "POST", {})).id;
const upload = (c, sid, name, buf, type) => c.api(`/sessions/${sid}/uploads?name=${enc(name)}`, "POST", new Uint8Array(buf), { headers: { "content-type": type ?? mimeOf(name) } });

/** 原始 http 上传：可中途 abort；返回 { status, body, error } */
function rawUpload(path, headers, { total, chunk = 256 * 1024, abortAfter } = {}) {
  return new Promise((resolve) => {
    const u = new URL(srv.base + "/api" + path);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: "POST", headers: { ...headers, "content-length": String(total) } }, (res) => {
      const bufs = [];
      res.on("data", (d) => bufs.push(d));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(bufs).toString("utf8") }));
      res.on("error", (e) => resolve({ status: res.statusCode, error: String(e) }));
    });
    req.on("error", (e) => resolve({ error: String(e.code || e) }));
    let sent = 0;
    const pump = () => {
      while (sent < total) {
        if (abortAfter !== undefined && sent >= abortAfter) { req.destroy(); return resolve({ aborted: true, sent }); }
        const n = Math.min(chunk, total - sent);
        sent += n;
        if (!req.write(Buffer.alloc(n, 0x61))) return req.once("drain", pump);
      }
      req.end();
    };
    pump();
  });
}

// ============================================================ 资产库

await run(M, "文件资产各类型：登记、列表、下载字节一致、Content-Disposition（中文名）", async (i) => {
  const bad = [];
  const ids = [];
  for (const f of sampleFiles(`t${i}-${Date.now() % 1e6}`)) {
    const a = await mkFileAsset(o, DATA, { fileName: f.fileName, buf: f.buf });
    ids.push(a.id);
    const d = await o.api(`/assets/${a.id}/file`, "GET", undefined, { bytes: true });
    if (d.status !== 200) { bad.push(`${f.ext} 下载 ${d.status}`); continue; }
    if (!d.bytes.equals(f.buf)) bad.push(`${f.ext} 字节不一致 ${d.bytes.length}/${f.buf.length}`);
    const cd = d.headers.get("content-disposition") || "";
    if (cd !== `attachment; filename*=UTF-8''${enc(f.fileName)}`) bad.push(`${f.ext} Content-Disposition=${cd}`);
    if (d.headers.get("content-type") !== mimeOf(f.fileName)) bad.push(`${f.ext} Content-Type=${d.headers.get("content-type")}`);
    if (d.headers.get("x-content-type-options") !== "nosniff") bad.push(`${f.ext} 缺 nosniff`);
    const meta = await o.ok(`/assets/${a.id}?meta=1`);
    if (meta.asset.kind !== "file") bad.push(`${f.ext} kind=${meta.asset.kind}`);
  }
  // 根目录列表里都在
  const items = await list(o, "flat=1&kind=file&limit=200");
  const missing = ids.filter((id) => !items.some((x) => x.id === id));
  if (missing.length) bad.push("列表缺 " + missing.join(","));
  return { ok: !bad.length, detail: bad.join("；") || `9 类均一致`, ids };
});

await run(M, "旧版本下载：?sha= 历史版本可下，别的资产的 sha 读不到", async (i) => {
  const v1 = Buffer.from("版本一 " + i), v2 = Buffer.from("版本二 " + i);
  const a = await mkFileAsset(o, DATA, { fileName: `版本-${i}.txt`, buf: v1 });
  await replaceFileAsset(o, DATA, a.id, { fileName: `版本-${i}.txt`, buf: v2 });
  const cur = await o.api(`/assets/${a.id}/file`, "GET", undefined, { bytes: true });
  const old = await o.api(`/assets/${a.id}/file?sha=${sha256(v1)}`, "GET", undefined, { bytes: true });
  const other = await mkFileAsset(o, DATA, { fileName: `别的-${i}.txt`, buf: Buffer.from("别的内容" + i) });
  const cross = await o.api(`/assets/${a.id}/file?sha=${sha256(Buffer.from("别的内容" + i))}`);
  const vers = await o.ok(`/resources/${a.id}/versions`);
  const ok = cur.bytes.equals(v2) && old.status === 200 && old.bytes.equals(v1) && cross.status === 404 && vers.length === 1;
  return { ok, detail: `当前=${cur.bytes.equals(v2)} 旧版=${old.status}/${old.bytes?.equals?.(v1)} 跨资产 sha=${cross.status} 版本数=${vers.length}`, ids: [a.id, other.id] };
});

await run(M, "页面版本：编辑两次生成 2 个版本，回到 v1 内容恢复且再生成一个版本", async (i) => {
  const p = await mkPage(o, `版本页-${i}`, "<p>第一版</p>");
  await o.ok(`/resources/${p.id}`, "PUT", { kind: "artifact", name: `版本页-${i}`, data: { format: "html", content: "<p>第二版</p>" } });
  await o.ok(`/resources/${p.id}`, "PUT", { kind: "artifact", name: `版本页-${i} 改名`, data: { format: "html", content: "<p>第三版</p>" } });
  const vs = await o.ok(`/resources/${p.id}/versions`);
  const v1 = vs.find((v) => v.data?.content === "<p>第一版</p>");
  expect(vs.length === 2 && v1, `版本数 ${vs.length}：${JSON.stringify(vs.map((v) => [v.version, v.data?.content]))}`);
  const rb = await o.ok(`/resources/${p.id}/rollback`, "POST", { version: v1.version });
  const now = await o.ok(`/assets/${p.id}`);
  const vs2 = await o.ok(`/resources/${p.id}/versions`);
  const ok = now.data.content === "<p>第一版</p>" && rb.name === `版本页-${i}` && vs2.length === 3 && vs2[0].data.content === "<p>第三版</p>";
  // 不存在的版本
  const miss = await o.api(`/resources/${p.id}/rollback`, "POST", { version: 99 });
  return { ok: ok && miss.status === 404, detail: `回滚后内容=${now.data.content} 名=${rb.name} 版本数=${vs2.length} 不存在版本=${miss.status}`, ids: [p.id] };
});

await run(M, "同名：同名同内容 / 同名不同内容的文件资产", async (i) => {
  const name = `重名-${i}.csv`;
  const buf = makeCsv(3).buf;
  const a = await mkFileAsset(o, DATA, { fileName: name, buf });
  const b = await mkFileAsset(o, DATA, { fileName: name, buf });
  const c = await mkFileAsset(o, DATA, { fileName: name, buf: makeCsv(5).buf });
  const hits = (await list(o, `q=${enc(name)}`)).filter((x) => x.name === name);
  const shaFiles = filesIn(join(DATA, "artifacts", WS)).filter((f) => f === sha256(buf));
  // 行为记录：没有命名冲突处理，三份并存、同内容只存一份正文
  return { ok: hits.length === 3 && shaFiles.length === 1 && new Set([a.id, b.id, c.id]).size === 3, detail: `同名资产 ${hits.length} 份并存（无冲突提示 / 无自动改名 / 不成为新版本）；同内容正文 ${shaFiles.length} 份`, ids: [a.id, b.id, c.id] };
});

await run(M, "目录：新建、嵌套、改名（空名 / 超长拒绝）、同名目录", async (i) => {
  const f1 = await o.ok("/assets/folders", "POST", { name: `目录A-${i}` });
  const f2 = await o.ok("/assets/folders", "POST", { name: `子目录-${i}`, parentId: f1.id });
  const dup = await o.api("/assets/folders", "POST", { name: `目录A-${i}` });
  const rn = await o.api(`/assets/${f1.id}`, "PATCH", { name: `目录A 改名-${i}` });
  const empty = await o.api(`/assets/${f1.id}`, "PATCH", { name: "   " });
  const long = await o.api(`/assets/${f1.id}`, "PATCH", { name: "长".repeat(201) });
  const inF1 = await list(o, `parentId=${f1.id}`);
  const anc = (await o.ok(`/assets?parentId=${f2.id}`)).ancestors;
  const badParent = await o.api("/assets/folders", "POST", { name: "x", parentId: "folder_doesnotexist" });
  const ok = rn.status === 200 && rn.body.name === `目录A 改名-${i}` && empty.status === 400 && long.status === 400 && inF1.some((x) => x.id === f2.id) && anc.length >= 1 && badParent.status === 404;
  return { ok, detail: `改名=${rn.status} 空名=${empty.status} 超长=${long.status} 同名目录=${dup.status} 面包屑=${anc.map((x) => x.name).join("/")} 不存在的父目录=${badParent.status}`, ids: [f1.id, f2.id, dup.body?.id] };
});

await run(M, "移动：移进目录、移到自身 / 自己的子目录（拒绝）、移到不存在的目录、移回根目录", async (i) => {
  const f1 = await o.ok("/assets/folders", "POST", { name: `移动A-${i}` });
  const f2 = await o.ok("/assets/folders", "POST", { name: `移动B-${i}`, parentId: f1.id });
  const f3 = await o.ok("/assets/folders", "POST", { name: `移动C-${i}`, parentId: f2.id });
  const p = await mkPage(o, `移动页-${i}`, "<p>x</p>");
  const mv = await o.api(`/assets/${p.id}`, "PATCH", { parentId: f2.id });
  const self = await o.api(`/assets/${f1.id}`, "PATCH", { parentId: f1.id });
  const child = await o.api(`/assets/${f1.id}`, "PATCH", { parentId: f3.id });
  const childDry = await o.api(`/assets/${f1.id}`, "PATCH", { parentId: f3.id, dryRun: true });
  const ghost = await o.api(`/assets/${p.id}`, "PATCH", { parentId: "folder_doesnotexist" });
  const intoPage = await o.api(`/assets/${p.id}`, "PATCH", { parentId: p.id });
  const root = await o.api(`/assets/${p.id}`, "PATCH", { parentId: null });
  const inRoot = await list(o, "limit=200&sort=updated");
  const after = await o.ok(`/assets/${f1.id}?meta=1`);
  const ok = mv.status === 200 && mv.body.parentId === f2.id && self.status === 400 && child.status === 400 && childDry.status === 400 && ghost.status === 404 && intoPage.status === 400 && root.status === 200 && root.body.parentId === null && after.asset.parentId === null && inRoot.some((x) => x.id === p.id);
  return { ok, detail: `移入=${mv.status} 自身=${self.status}「${self.body?.error ?? self.body?.message ?? ""}」 子目录=${child.status} 预演=${childDry.status} 不存在=${ghost.status} 移进页面=${intoPage.status} 回根=${root.status}`, ids: [f1.id, f2.id, f3.id, p.id] };
});

await run(M, "并发移动成环：A→B 与 B→A 同时提交，只能成功一个", async (i) => {
  const a = await o.ok("/assets/folders", "POST", { name: `环A-${i}` });
  const b = await o.ok("/assets/folders", "POST", { name: `环B-${i}` });
  const [x, y] = await Promise.all([o.api(`/assets/${a.id}`, "PATCH", { parentId: b.id }), o.api(`/assets/${b.id}`, "PATCH", { parentId: a.id })]);
  const ra = (await o.ok(`/assets/${a.id}?meta=1`)).asset, rb = (await o.ok(`/assets/${b.id}?meta=1`)).asset;
  const cycle = ra.parentId === b.id && rb.parentId === a.id;
  return { ok: !cycle && [x.status, y.status].filter((s) => s === 200).length === 1, detail: `A→B=${x.status} B→A=${y.status} 结果 A.parent=${ra.parentId === b.id ? "B" : ra.parentId} B.parent=${rb.parentId === a.id ? "A" : rb.parentId}`, ids: [a.id, b.id] };
});

await run(M, "回收站：移入后列表 / 搜索不出现，回收站里有；恢复回原目录", async (i) => {
  const tag = `回收${i}x${Date.now() % 1e5}`;
  const f = await o.ok("/assets/folders", "POST", { name: `回收目录-${tag}` });
  const p = await mkPage(o, `回收页-${tag}`, "<p>x</p>");
  await o.ok(`/assets/${p.id}`, "PATCH", { parentId: f.id });
  const del = await o.api(`/assets/${p.id}`, "DELETE");
  const inFolder = await list(o, `parentId=${f.id}`);
  const search = await list(o, `q=${enc(tag)}`);
  const trash = await list(o, "scope=trash&limit=200");
  const getNormal = await o.api(`/assets/${p.id}`);
  const getTrash = await o.api(`/assets/${p.id}?trash=1`);
  const rs = await o.api(`/assets/${p.id}/restore`, "POST");
  const back = await list(o, `parentId=${f.id}`);
  const ok = del.status === 200 && del.body.purged === false && !inFolder.some((x) => x.id === p.id) && !search.some((x) => x.id === p.id) && trash.some((x) => x.id === p.id) && getNormal.status === 404 && getTrash.status === 200 && rs.status === 200 && back.some((x) => x.id === p.id);
  return { ok, detail: `删=${del.status}/${del.body?.purged} 目录中=${inFolder.some((x) => x.id === p.id)} 搜索中=${search.map((x) => x.name).join("|")} 回收站=${trash.some((x) => x.id === p.id)} 普通读=${getNormal.status} 回收读=${getTrash.status} 恢复=${rs.status} 回原目录=${back.some((x) => x.id === p.id)}`, ids: [f.id, p.id] };
});

await run(M, "回收站：原目录已删 / 已彻底删除时恢复到根目录；目录整体恢复只带回一起删的", async (i) => {
  const f = await o.ok("/assets/folders", "POST", { name: `原目录-${i}` });
  const a = await mkPage(o, `先删的-${i}`, "<p>a</p>");
  const b = await mkPage(o, `跟目录删的-${i}`, "<p>b</p>");
  await o.ok(`/assets/${a.id}`, "PATCH", { parentId: f.id });
  await o.ok(`/assets/${b.id}`, "PATCH", { parentId: f.id });
  await o.ok(`/assets/${a.id}`, "DELETE");
  await o.ok(`/assets/${f.id}`, "DELETE");
  // 目录在回收站时恢复 a：放回根目录
  const ra = await o.api(`/assets/${a.id}/restore`, "POST");
  // 恢复目录：只带回 b
  const rf = await o.api(`/assets/${f.id}/restore`, "POST");
  const inF = await list(o, `parentId=${f.id}`);
  // 再删目录并彻底删除，之前恢复到根目录的 a 不受影响
  const c = await mkPage(o, `后删的-${i}`, "<p>c</p>");
  await o.ok(`/assets/${c.id}`, "PATCH", { parentId: f.id });
  await o.ok(`/assets/${c.id}`, "DELETE");
  await o.ok(`/assets/${f.id}`, "DELETE");
  const pf = await o.api(`/assets/${f.id}?purge=1`, "DELETE");
  const rc = await o.api(`/assets/${c.id}/restore`, "POST");
  const aMeta = await o.ok(`/assets/${a.id}?meta=1`);
  const ok = ra.status === 200 && ra.body.parentId === null && rf.status === 200 && inF.some((x) => x.id === b.id) && !inF.some((x) => x.id === a.id) && pf.status === 200 && aMeta.asset.parentId === null;
  return { ok, detail: `a 恢复=${ra.status} parent=${ra.body?.parentId} 目录恢复=${rf.status} 目录内=${inF.map((x) => x.name).join("|")} 彻底删目录=${pf.status} 目录彻底删后恢复 c=${rc.status}${rc.status === 200 ? " parent=" + rc.body.parentId : ""}`, ids: [f.id, a.id, b.id, c.id] };
});

await run(M, "彻底删除：资产行、明细、版本、授权、路径都清掉；正文文件留待保留期回收", async (i) => {
  const buf = Buffer.from(`彻底删除 ${i} ${Date.now()}`);
  const a = await mkFileAsset(o, DATA, { fileName: `彻删-${i}.txt`, buf });
  const v2 = Buffer.from(`彻底删除 v2 ${i} ${Date.now()}`);
  await replaceFileAsset(o, DATA, a.id, { fileName: `彻删-${i}.txt`, buf: v2 });
  await o.ok(`/assets/${a.id}/sharing`, "PUT", { grants: [{ userId: R.editor.userId, permission: "view" }] });
  const loc = dbAll(DB, "select locatorId from assets where id=?", a.id)[0].locatorId;
  await o.ok(`/assets/${a.id}`, "DELETE");
  const p = await o.api(`/assets/${a.id}?purge=1`, "DELETE");
  const left = {
    assets: dbAll(DB, "select count(*) n from assets where id=?", a.id)[0].n,
    files: dbAll(DB, "select count(*) n from asset_files where id=?", loc)[0].n,
    versions: dbAll(DB, "select count(*) n from asset_versions where assetId=?", a.id)[0].n,
    grants: dbAll(DB, "select count(*) n from asset_grants where assetId=?", a.id)[0].n,
    paths: dbAll(DB, "select count(*) n from asset_paths where assetId=? or ancestorId=?", a.id, a.id)[0].n,
  };
  const bytesLeft = [sha256(buf), sha256(v2)].filter((s) => existsSync(join(DATA, "artifacts", WS, s))).length;
  const dl = await o.api(`/assets/${a.id}/file`);
  const ok = p.status === 200 && Object.values(left).every((n) => n === 0) && dl.status === 404;
  return { ok, detail: `purge=${p.status} 残留=${JSON.stringify(left)} 正文文件仍在=${bytesLeft}/2（保留期任务 7 天后回收未引用正文） 下载=${dl.status}`, ids: [a.id] };
});

await run(M, "重复删除：同一资产连发两次「移到回收站」（双击 / 过期列表）", async (i) => {
  const p = await mkPage(o, `双删-${i}`, "<p>x</p>");
  const first = await o.api(`/assets/${p.id}`, "DELETE");
  const second = await o.api(`/assets/${p.id}`, "DELETE");
  const still = dbAll(DB, "select count(*) n from assets where id=?", p.id)[0].n;
  // 期望：第二次是无操作（仍在回收站，可恢复）；彻底删除应只经 ?purge=1
  return { ok: still === 1, detail: `第一次 purged=${first.body?.purged} 第二次 ${second.status} purged=${second.body?.purged} → 资产${still ? "仍在回收站" : "已被彻底删除（不可恢复）"}`, ids: [p.id] };
});

await run(M, "并发删除：同一资产两个请求同时「移到回收站」", async (i) => {
  const p = await mkPage(o, `并发删-${i}`, "<p>x</p>");
  const rs = await Promise.all([o.api(`/assets/${p.id}`, "DELETE"), o.api(`/assets/${p.id}`, "DELETE")]);
  const still = dbAll(DB, "select count(*) n from assets where id=?", p.id)[0].n;
  return { ok: still === 1, detail: `结果 ${rs.map((r) => `${r.status}/${r.body?.purged}`).join(" ")} → ${still ? "仍在回收站" : "被彻底删除"}`, ids: [p.id] };
});

await run(M, "重复恢复与幂等：恢复两次、改名同值两次、目录重复创建", async (i) => {
  const p = await mkPage(o, `幂等-${i}`, "<p>x</p>");
  await o.ok(`/assets/${p.id}`, "DELETE");
  const r1 = await o.api(`/assets/${p.id}/restore`, "POST");
  const r2 = await o.api(`/assets/${p.id}/restore`, "POST");
  const n1 = await o.api(`/assets/${p.id}`, "PATCH", { name: `幂等改名-${i}` });
  const n2 = await o.api(`/assets/${p.id}`, "PATCH", { name: `幂等改名-${i}` });
  return { ok: r1.status === 200 && r2.status === 200 && n2.status === 200 && n2.body.name === `幂等改名-${i}`, detail: `恢复 ${r1.status}/${r2.status} 改名 ${n1.status}/${n2.status}`, ids: [p.id] };
});

await run(M, "搜索：中文名、英文名（大小写）、描述、文件名、页面正文；回收站里的不出现", async (i) => {
  const tag = `k${i}${Date.now() % 1e5}`;
  const zh = await mkPage(o, `双十一复盘纪要${tag}`, `<p>正文独有词 紫藤萝${tag}</p>`);
  const en = await mkPage(o, `Growth Recap ${tag}`, "<p>hello</p>", `季度回顾说明${tag}`);
  const file = await mkFileAsset(o, DATA, { name: `门店数据 ${tag}`, fileName: `store_raw_${tag}.csv`, buf: makeCsv(2).buf });
  const gone = await mkPage(o, `已删除的复盘${tag}`, "<p>x</p>");
  await o.ok(`/assets/${gone.id}`, "DELETE");
  const q = async (s) => (await list(o, `q=${enc(s)}`)).map((x) => x.id);
  const r = {
    中文: (await q(`复盘纪要${tag}`)).includes(zh.id),
    英文小写: (await q(`growth recap ${tag}`)).includes(en.id),
    描述: (await q(`季度回顾说明${tag}`)).includes(en.id),
    资产名: (await q(`门店数据 ${tag}`)).includes(file.id),
    文件名: (await q(`store_raw_${tag}`)).includes(file.id),
    正文: (await q(`紫藤萝${tag}`)).includes(zh.id),
    回收站不出现: !(await q(`已删除的复盘${tag}`)).includes(gone.id),
    通配符转义: (await q("%")).length >= 0 && !(await q(`_${tag}x`)).length,
  };
  const must = ["中文", "英文小写", "描述", "资产名", "回收站不出现", "通配符转义"];
  return { ok: must.every((k) => r[k]), detail: JSON.stringify(r) + "（文件名 / 正文不在检索范围：server/assets/query.ts:46 只比 name、description）", ids: [zh.id, en.id, file.id, gone.id] };
});

await run(M, "清空回收站：只删确认时已在回收站的、只删自己的", async (i) => {
  const mine = await mkPage(o, `清空-${i}`, "<p>x</p>");
  await o.ok(`/assets/${mine.id}`, "DELETE");
  const others = await mkPage(R.editor, `别人回收-${i}`, "<p>x</p>");
  await R.editor.ok(`/assets/${others.id}`, "DELETE");
  const before = Date.now();
  await sleep(5);
  const late = await mkPage(o, `清空后才删-${i}`, "<p>x</p>");
  await o.ok(`/assets/${late.id}`, "DELETE");
  const cnt = await o.ok(`/assets/trash/count?before=${before}`);
  const r = await o.api(`/assets/trash?before=${before}`, "DELETE");
  const exists = (id) => dbAll(DB, "select count(*) n from assets where id=?", id)[0].n;
  const ok = r.status === 200 && !exists(mine.id) && exists(others.id) && exists(late.id);
  return { ok, detail: `count=${cnt.count} 结果=${JSON.stringify(r.body)} 自己的=${exists(mine.id)} 别人的=${exists(others.id)} 之后删的=${exists(late.id)}`, ids: [mine.id, others.id, late.id] };
});

await run(M, "并发：同一目录里同时新建 5 个目录 / 同时把 5 个资产移进同一目录", async (i) => {
  const f = await o.ok("/assets/folders", "POST", { name: `并发父-${i}` });
  const mk = await Promise.all([1, 2, 3, 4, 5].map((k) => o.api("/assets/folders", "POST", { name: `并发子-${i}-${k}`, parentId: f.id })));
  const pages = await Promise.all([1, 2, 3, 4, 5].map((k) => mkPage(o, `并发页-${i}-${k}`, "<p>x</p>")));
  const mv = await Promise.all(pages.map((p) => o.api(`/assets/${p.id}`, "PATCH", { parentId: f.id })));
  const inF = await list(o, `parentId=${f.id}&limit=50`);
  const paths = dbAll(DB, `select count(*) n from asset_paths where ancestorId=? and depth=1`, f.id)[0].n;
  const ok = mk.every((r) => r.status === 201) && mv.every((r) => r.status === 200) && inF.length === 10 && paths === 10;
  return { ok, detail: `建 ${mk.map((r) => r.status).join(",")} 移 ${mv.map((r) => r.status).join(",")} 目录内 ${inF.length} 闭包 ${paths}`, ids: [f.id] };
});

await run(M, "存到资产库：POST /assets/messages 存会话回答，GET 能查到；重复存同一条", async (i) => {
  // 找一个所有者自己的、带回答的会话（副本里已有）
  const sessions = (await o.ok("/sessions?limit=40")).items.filter((s) => !s.activeRun);
  let pick = null;
  for (const s of sessions) {
    const d = await o.api(`/sessions/${s.id}`);
    const m = (d.body?.messages ?? []).find((x) => x.role === "assistant" && typeof x.content === "string" && x.content.trim().length > 20);
    if (m) { pick = { sid: s.id, entry: m.id }; break; }
  }
  expect(pick, "副本里找不到带回答的会话");
  const a = await o.api("/assets/messages", "POST", { sessionId: pick.sid, entryId: pick.entry, name: `存消息-${i}` });
  const again = await o.api("/assets/messages", "POST", { sessionId: pick.sid, entryId: pick.entry });
  const saved = await o.ok(`/assets/messages?sessionId=${pick.sid}`);
  // 同一条只存一份（产品稳定性审查 M5）：之前存过（前几轮）时返回已有的那份 200，再存也是同一份
  const d = a.status === 201 || a.status === 200 ? await o.ok(`/assets/${a.body.id}`) : null;
  const bad = await o.api("/assets/messages", "POST", { sessionId: pick.sid, entryId: "msg_nope" });
  const otherUser = await R.editor.api("/assets/messages", "POST", { sessionId: pick.sid, entryId: pick.entry });
  const mineCount = saved.filter((x) => x.entryId === pick.entry).length;
  const ok = (a.status === 201 || a.status === 200) && d?.data?.content?.length > 0 && again.status === 200 && again.body?.id === a.body?.id && mineCount === 1 && bad.status === 404 && otherUser.status >= 400;
  return { ok, detail: `存=${a.status} 正文长=${d?.data?.content?.length} 再存同一条=${again.status}（同一份=${again.body?.id === a.body?.id}；同一条现有 ${mineCount} 份资产）不存在的消息=${bad.status} 别人存我的会话=${otherUser.status}`, ids: [pick.sid, a.body?.id, again.body?.id] };
});

await run(M, "顺带（权限）：知道 sha 就能经 POST /resources 登记文件资产读到别人私有文件的正文", async (i) => {
  const secret = Buffer.from(`所有者私有内容 ${i} ${Date.now()}`);
  const a = await mkFileAsset(o, DATA, { fileName: `私有-${i}.txt`, buf: secret });
  const peek = await R.editor.api(`/assets/${a.id}/file`);
  const forged = await R.editor.api("/resources", "POST", { kind: "artifact", name: `借壳-${i}`, data: { format: "file", fileName: "x.txt", mimeType: "text/plain", size: 1, sha: sha256(secret) } });
  const read = forged.status === 201 ? await R.editor.api(`/assets/${forged.body.id}/file`, "GET", undefined, { bytes: true }) : null;
  const leaked = !!read && read.status === 200 && read.bytes.equals(secret);
  return { ok: !leaked, detail: `编辑者直接读=${peek.status} 借壳登记=${forged.status} 借壳读=${read?.status} 读到原文=${leaked}（size 填 1 也被接受）`, ids: [a.id, forged.body?.id] };
});

// ============================================================ 附件

await run(MA, "会话附件：CSV / XLSX / PNG / JPG 上传、下载字节一致、图片预览、非图片不内联", async (i) => {
  const sid = await newSession();
  const files = [{ n: `销售明细-${i}.csv`, b: makeCsv().buf }, { n: `销量-${i}.xlsx`, b: makeXlsx().buf }, { n: `截图-${i}.png`, b: PNG }, { n: `海报 ${i}.jpg`, b: (await import("./assets-lib.mjs")).JPG }];
  const bad = [];
  for (const f of files) {
    const u = await upload(o, sid, f.n, f.b);
    if (u.status !== 201) { bad.push(`${f.n} 上传 ${u.status}`); continue; }
    const d = await o.api(`/sessions/${sid}/uploads/${u.body.id}`, "GET", undefined, { bytes: true });
    if (!d.bytes.equals(f.b)) bad.push(`${f.n} 字节不一致`);
    if (d.headers.get("content-disposition") !== `attachment; filename*=UTF-8''${enc(f.n)}`) bad.push(`${f.n} CD=${d.headers.get("content-disposition")}`);
    const pv = await o.api(`/sessions/${sid}/uploads/${u.body.id}/preview`);
    const img = /png|jpg/.test(f.n);
    if (img ? pv.status !== 200 : pv.status !== 404) bad.push(`${f.n} 预览 ${pv.status}`);
    if (img && pv.headers.get("content-security-policy") !== "sandbox; default-src 'none'") bad.push(`${f.n} 预览缺 CSP`);
  }
  // 别的成员读不到我的会话附件
  const idx = indexOf(sid);
  const peek = await R.editor.api(`/sessions/${sid}/uploads/${idx[0]?.id}`);
  if (peek.status < 400) bad.push(`编辑者读到了所有者会话附件 ${peek.status}`);
  if (idx.length !== 4 || !idx.every((u) => u.pending)) bad.push(`index ${idx.length} 条 pending=${idx.map((u) => !!u.pending)}`);
  return { ok: !bad.length, detail: bad.join("；") || `4 个附件一致；编辑者读 ${peek.status}`, ids: [sid] };
});

await run(MA, "附件解析（read_attachment 同一解析器）：CSV 行数 / 合计、XLSX 行数 / 合计", async () => {
  const tab = await import("/tmp/kumi-stabp/server/engine/tabular.ts");
  const c = makeCsv(), x = makeXlsx();
  const rc = tab.readTable({ name: "a.csv", mimeType: "text/csv", bytes: c.buf }, {});
  const rx = tab.readTable({ name: "a.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: x.buf }, {});
  const sc = rc.rows.reduce((s, r) => s + Number(r["金额"]), 0), sx = rx.rows.reduce((s, r) => s + Number(r["销量"]), 0);
  return { ok: rc.totalRows === c.rows && sc === c.sum && rx.totalRows === x.rows && sx === x.sum, detail: `csv ${rc.totalRows}/${c.rows} 合计 ${sc}/${c.sum}；xlsx ${rx.totalRows}/${x.rows} 合计 ${sx}/${x.sum}` };
});

await run(MA, "附件大小：恰好 20MB 通过；超 1 字节 413 + 提示；超限不留文件；首页上传同样", async (i) => {
  const sid = await newSession();
  const MB20 = 20 * 1024 * 1024;
  const okR = await rawUpload(`/sessions/${sid}/uploads?name=${enc(`大文件-${i}.bin`)}`, { cookie: o.cookie, origin: o.base, "x-workspace-id": WS, "content-type": "application/octet-stream" }, { total: MB20 });
  const before = filesIn(uploadsDir(sid)).length;
  const big = await rawUpload(`/sessions/${sid}/uploads?name=${enc(`超大-${i}.bin`)}`, { cookie: o.cookie, origin: o.base, "x-workspace-id": WS, "content-type": "application/octet-stream", "x-locale": "zh" }, { total: MB20 + 1 });
  const after = filesIn(uploadsDir(sid)).length;
  const home = await rawUpload(`/uploads?name=${enc(`首页超大-${i}.bin`)}`, { cookie: o.cookie, origin: o.base, "x-workspace-id": WS, "content-type": "application/octet-stream", "x-locale": "zh" }, { total: MB20 + 1024 });
  let msg = "";
  try { msg = JSON.parse(big.body).error ?? JSON.parse(big.body).message; } catch { msg = big.body ?? big.error; }
  const ok = okR.status === 201 && big.status === 413 && /20 MB/.test(String(msg)) && after === before && home.status === 413;
  return { ok, detail: `20MB=${okR.status} 20MB+1=${big.status ?? big.error}「${msg}」 文件数 ${before}→${after} 首页超限=${home.status ?? home.error}`, ids: [sid] };
});

await run(MA, "附件上传中途取消：服务端不留半截文件、index 不记、服务仍可用", async (i) => {
  const sid = await newSession();
  await upload(o, sid, `先传一个-${i}.csv`, makeCsv(2).buf);
  const before = { files: filesIn(uploadsDir(sid)).sort(), idx: indexOf(sid).length };
  const r = await rawUpload(`/sessions/${sid}/uploads?name=${enc(`取消-${i}.bin`)}`, { cookie: o.cookie, origin: o.base, "x-workspace-id": WS, "content-type": "application/octet-stream" }, { total: 8 * 1024 * 1024, abortAfter: 3 * 1024 * 1024 });
  await sleep(800);
  const after = { files: filesIn(uploadsDir(sid)).sort(), idx: indexOf(sid).length };
  // 首页上传取消
  const homeDir = join(DATA, "uploads", WS, ".pending", o.userId);
  const hb = filesIn(homeDir).length;
  await rawUpload(`/uploads?name=${enc(`首页取消-${i}.bin`)}`, { cookie: o.cookie, origin: o.base, "x-workspace-id": WS, "content-type": "application/octet-stream" }, { total: 8 * 1024 * 1024, abortAfter: 2 * 1024 * 1024 });
  await sleep(800);
  const ha = filesIn(homeDir).length;
  const health = await o.api("/auth/status");
  const ok = r.aborted && JSON.stringify(before) === JSON.stringify(after) && hb === ha && health.status === 200;
  return { ok, detail: `会话目录 ${before.files.length}→${after.files.length} index ${before.idx}→${after.idx} 首页目录 ${hb}→${ha} 服务=${health.status}`, ids: [sid] };
});

await run(MA, "附件同名：同名同内容 / 同名不同内容上传", async (i) => {
  const sid = await newSession();
  const n = `同名-${i}.csv`;
  const a = await upload(o, sid, n, makeCsv(2).buf);
  const b = await upload(o, sid, n, makeCsv(2).buf);
  const c = await upload(o, sid, n, makeCsv(4).buf);
  const idx = indexOf(sid);
  const sbx = idx.map((u) => u.sandboxName);
  const ok = [a, b, c].every((r) => r.status === 201) && new Set(idx.map((u) => u.id)).size === 3 && new Set(sbx).size === 3;
  return { ok, detail: `3 份都留；显示名=${idx.map((u) => u.name).join("|")} 沙箱名=${sbx.join("|")}`, ids: [sid] };
});

await run(MA, "并发上传 5 个附件：全部 201、index 5 条、id 不重", async (i) => {
  const sid = await newSession();
  const rs = await Promise.all([1, 2, 3, 4, 5].map((k) => upload(o, sid, `并发-${i}-${k}.csv`, makeCsv(k + 1).buf)));
  const idx = indexOf(sid);
  const files = filesIn(uploadsDir(sid)).filter((f) => f.startsWith("up_"));
  const ok = rs.every((r) => r.status === 201) && idx.length === 5 && new Set(idx.map((u) => u.id)).size === 5 && files.length === 5;
  return { ok, detail: `状态 ${rs.map((r) => r.status).join(",")} index=${idx.length} 文件=${files.length}`, ids: [sid] };
});

await run(MA, "待发送上限 32：并发 40 个上传是否越过上限", async (i) => {
  const sid = await newSession();
  const rs = await Promise.all(Array.from({ length: 40 }, (_, k) => upload(o, sid, `上限-${i}-${k}.txt`, Buffer.from("x" + k))));
  const okN = rs.filter((r) => r.status === 201).length;
  const pend = indexOf(sid).filter((u) => u.pending).length;
  const msg = rs.find((r) => r.status === 400)?.body?.error ?? "";
  const seq = await upload(o, sid, `上限-顺序-${i}.txt`, Buffer.from("y"));
  return { ok: pend <= 32, detail: `并发 201 ×${okN}，待发送 ${pend} 条（上限 32）；之后顺序再传一个=${seq.status}「${seq.body?.error ?? ""}」`, ids: [sid] };
});

await run(MA, "删除待发送附件：文件与 index 一起清掉；重复删除 404；空文件拒绝", async (i) => {
  const sid = await newSession();
  const u = await upload(o, sid, `删除-${i}.csv`, makeCsv(2).buf);
  const d1 = await o.api(`/sessions/${sid}/uploads/${u.body.id}`, "DELETE");
  const d2 = await o.api(`/sessions/${sid}/uploads/${u.body.id}`, "DELETE");
  const empty = await upload(o, sid, `空-${i}.csv`, Buffer.alloc(0));
  const left = filesIn(uploadsDir(sid)).filter((f) => f.startsWith("up_")).length;
  return { ok: d1.status === 200 && d2.status === 404 && left === 0 && indexOf(sid).length === 0 && empty.status === 400, detail: `删=${d1.status} 再删=${d2.status} 空文件=${empty.status}「${empty.body?.error ?? ""}」 残留=${left}`, ids: [sid] };
});

await run(MA, "首页附件：上传、列表、预览、建会话认领进新会话（仍待发送）、别人看不到", async (i) => {
  const u = await o.api(`/uploads?name=${enc(`首页-${i}.png`)}`, "POST", new Uint8Array(PNG), { headers: { "content-type": "image/png" } });
  const ls = await o.ok("/uploads");
  const pv = await o.api(`/uploads/${u.body.id}/preview`);
  const peek = await R.editor.api(`/uploads/${u.body.id}/preview`);
  const s = await o.api("/sessions", "POST", { attachments: [u.body.id] });
  const idx = indexOf(s.body.id);
  const ls2 = await o.ok("/uploads");
  const reuse = await o.api("/sessions", "POST", { attachments: [u.body.id] });
  const ok = u.status === 201 && ls.some((x) => x.id === u.body.id) && pv.status === 200 && peek.status === 404 && s.status === 201 && idx.length === 1 && idx[0].pending && !ls2.some((x) => x.id === u.body.id);
  return { ok, detail: `上传=${u.status} 列表=${ls.some((x) => x.id === u.body.id)} 预览=${pv.status} 编辑者预览=${peek.status} 建会话=${s.status} 新会话附件=${idx.length}/${idx[0]?.pending} 首页列表移除=${!ls2.some((x) => x.id === u.body.id)} 再认领同一 id=${reuse.status}`, ids: [s.body?.id] };
});

// ============================================================ 预览（界面）
if (!ONLY || "预览".includes(ONLY) || ONLY === "预览") {
  const { chromium } = await import("playwright-core");
  const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const assets = [];
    for (const f of sampleFiles(`pv${Date.now() % 1e5}`)) assets.push({ ...f, id: (await mkFileAsset(o, DATA, { fileName: f.fileName, buf: f.buf })).id });
    const expectOf = { csv: "text", md: "text", txt: "text", json: "text", png: "image", jpg: "image", pdf: "pdf", xlsx: "other", dat: "other" };
    await runCase(M, "预览（界面）：各类型文件资产详情页的预览", 3, async () => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: "zh-CN" });
      await ctx.addCookies([{ name: o.cookie.split("=")[0], value: o.cookie.split("=").slice(1).join("="), url: srv.base }]);
      await ctx.addInitScript((w) => { localStorage.setItem("kumi-workspace", w); localStorage.setItem("kumi-locale", "zh"); }, WS);
      const page = await ctx.newPage();
      const errs = [];
      page.on("pageerror", (e) => errs.push(String(e)));
      const res = {};
      try {
        for (const a of assets) {
          await page.goto(`${srv.base}/#/assets/${a.id}`);
          let got = "none";
          for (let k = 0; k < 40 && got === "none"; k++) {
            await page.waitForTimeout(250);
            got = await page.evaluate((name) => {
              const t = document.body.innerText;
              if (/不能在页面里预览/.test(t)) return "other";
              if (document.querySelector('object[type="application/pdf"]')) return "pdf";
              const img = [...document.querySelectorAll("img")].find((x) => x.src.startsWith("blob:"));
              if (img) return img.complete && img.naturalWidth > 0 ? "image" : img.complete ? "image-broken" : "none";
              if ([...document.querySelectorAll("pre, code")].some((x) => x.textContent.length > 5)) return "text";
              if (/资产文件不存在|读取资产文件失败/.test(t)) return "error";
              return "none";
            }, a.fileName);
          }
          res[a.ext] = got;
        }
      } finally { await ctx.close(); }
      const wrong = Object.entries(res).filter(([k, v]) => v !== expectOf[k]);
      return { ok: !wrong.length && !errs.length, detail: `${JSON.stringify(res)}${wrong.length ? " 不符：" + JSON.stringify(wrong) : ""}${errs.length ? " 页面错误：" + errs.slice(0, 2).join("|") : ""}` };
    }, FILE);
  } finally { await browser.close(); }
}

closeFixtures();
await srv.stop();
log("完成");
