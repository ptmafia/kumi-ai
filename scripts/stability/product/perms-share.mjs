// perms 组 · 分享与权限：资产 / 本体 / 应用 / 会话的角色矩阵、授权与撤销、链接、API Key、IDOR
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeCopy, Server, roles, log, runCase, seed, sleep, expect, testPw } from "./plib.mjs";
import { mkFileAsset, closeFixtures } from "./assets-lib.mjs";
import { FILE, okS, brief, match, verdict, uniq, newPage, share, ops, expectFor, dbRun, dbGet, keyClient, anon, acceptAsNew, tokenOf, WS } from "./perms-lib.mjs";

const M = "分享与权限";
const N = Number(process.env.N || 3);
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const dir = makeCopy("perms-share");
const s = new Server(dir);
log("起服务", await s.start(), "ms", s.base, "pid", s.pid);
const S = seed();
const R = await roles(s.base);
const { owner, editor, member, viewer } = R;
const U = Object.fromEntries(Object.entries(R).map(([k, c]) => [k, c.userId]));
const CASE = async (name, fn) => { if (!only || only.test(name)) await runCase(M, name, N, fn, FILE); };

// 不在主工作空间的外人：所有者在另一个自己的空间里邀请一个新账号
const OTHER_WS = "ws_dae68680f48b49a3b4b54430acac225e";
const inv = await owner.ok("/members", "POST", { email: "outsider@kumi-gate.test", role: "editor" }, { headers: { "x-workspace-id": OTHER_WS } });
const outsider = await acceptAsNew(s.base, tokenOf(inv.inviteUrl), "外人", testPw("outsider"), OTHER_WS);
const OUT_ID = (await outsider.ok("/bootstrap")).user.id;
// 私有文件（种子里所有者的私有文件，带字节）
// 副本里只有「会员名单.csv」的字节在：所有者按同一份字节建一个私有文件资产（内容寻址，同空间共用）
// 文件资产按服务端正常路径建（fixture.ts，与 save_asset 相同）：通用接口不再接受客户端给的 sha（产品稳定性审查 C1）
const SHA = "c0af6246990ea3f8846cf3ac5326cefab8acb451259d63c716c1a89a9ee7d804";
const BYTES = readFileSync(join(dir, "data", "artifacts", WS, SHA));
const mkFile = (c, name) => mkFileAsset(c, join(dir, "data"), { name, fileName: name + ".csv", buf: BYTES }).then((r) => r.id);
const privFile = await mkFile(owner, "私有名单");
const anyApp = S.assets ? "artifact_c42c89d8806b43648ba879400450e1c4" : ""; // 周报助手（作者 = 所有者，可见性 view）

try {
  // ───── 1. 页面（内容类）：可见性 × 角色 × 操作 ─────
  await CASE("页面 · 可见性矩阵（private/view/edit × editor/member/viewer × 读/写/分享/删）", async (it) => {
    const rows = [];
    for (const vis of ["private", "view", "edit"])
      for (const role of ["editor", "member", "viewer"]) {
        const id = await newPage(owner, uniq(`矩阵-${vis}-${role}`), vis);
        const level = vis === "private" ? "none" : vis === "view" ? "view" : role === "viewer" ? "view" : "edit";
        const e = expectFor(level);
        const c = R[role];
        rows.push([`${vis}/${role}/读`, e.read, await ops.read(c, id)]);
        rows.push([`${vis}/${role}/写`, e.write, await ops.write(c, id)]);
        rows.push([`${vis}/${role}/分享`, e.share, await ops.share(c, id, vis)]);
        rows.push([`${vis}/${role}/删`, e.del, await ops.del(c, id)]);
      }
    return verdict(rows);
  });

  await CASE("页面 · 单独授权矩阵（view/edit/manage × editor/member/viewer，查看者封顶 view）", async () => {
    const rows = [];
    for (const g of ["view", "edit", "manage"])
      for (const role of ["editor", "member", "viewer"]) {
        const id = await newPage(owner, uniq(`授权-${g}-${role}`));
        await owner.ok(`/assets/${id}/sharing`, "PUT", { grants: [{ userId: U[role], permission: g }] });
        const level = role === "viewer" ? "view" : g;
        const e = expectFor(level);
        const c = R[role];
        rows.push([`${g}/${role}/读`, e.read, await ops.read(c, id)]);
        rows.push([`${g}/${role}/写`, e.write, await ops.write(c, id)]);
        rows.push([`${g}/${role}/分享`, e.share, await ops.share(c, id, "private")]);
        rows.push([`${g}/${role}/删`, e.del, await ops.del(c, id)]);
      }
    return verdict(rows);
  });

  await CASE("页面 · 工作空间所有者对别人的私有 / 非私有内容（私有看不到，非私有可管理）", async () => {
    const priv = await newPage(editor, uniq("编辑者私有"));
    const pub = await newPage(editor, uniq("编辑者公开"), "view");
    return verdict([
      ["私有/读", 404, await ops.read(owner, priv)],
      ["私有/写", 404, await ops.write(owner, priv)],
      ["私有/删", 404, await ops.del(owner, priv)],
      ["私有/分享读", 404, await owner.api(`/assets/${priv}/sharing`)],
      ["私有/列表不出现", "allow", await owner.api(`/assets?ids=${priv}`).then((r) => ({ status: r.body.items.length === 0 ? 200 : 500, body: r.body.items.map((x) => x.id) }))],
      ["非私有/读", "allow", await ops.read(owner, pub)],
      ["非私有/分享", "allow", await ops.share(owner, pub, "view")],
      ["非私有/删", "allow", await ops.del(owner, pub)],
    ]);
  });

  await CASE("页面 · 工作空间所有者把编辑者的私有页面转给第三人（隐私优先：所有者不该借转移让别人看到）", async () => {
    const priv = await newPage(editor, uniq("编辑者私有-转移"));
    await owner.ok(`/members/${U.member}`, "PATCH", { role: "editor" }); // 临时让成员能接收
    try {
      const before = await member.api(`/assets/${priv}`);
      const r = await owner.api(`/assets/${priv}/transfer`, "POST", { toUserId: U.member, keepAccess: false });
      const after = await member.api(`/assets/${priv}`);
      const origin = await editor.api(`/assets/${priv}`);
      return { ok: !okS(r.status), detail: `转移前第三人读 ${before.status}；所有者转移 ${brief(r)}；转移后第三人读 ${after.status}；原作者读 ${origin.status}`, ids: { asset: priv } };
    } finally {
      await owner.ok(`/members/${U.member}`, "PATCH", { role: "member" });
    }
  });

  // ───── 2. 授权给个人后可见、撤销后立即不可见（列表、搜索、id、下载）─────
  await CASE("授权/撤销 · 文件：列表、搜索、ids、直接 id、下载 四处一致", async () => {
    const name = (await owner.ok(`/assets/${privFile}?meta=1`)).asset.name;
    const look = async () => {
      const list = await member.api(`/assets?scope=shared&limit=200`);
      const search = await member.api(`/assets?q=${encodeURIComponent(name)}&limit=200`);
      const ids = await member.api(`/assets?ids=${privFile}`);
      const get = await member.api(`/assets/${privFile}`);
      const dl = await member.api(`/assets/${privFile}/file`);
      return {
        list: list.body.items?.some((x) => x.id === privFile),
        search: search.body.items?.some((x) => x.id === privFile),
        ids: ids.body.items?.some((x) => x.id === privFile),
        get: get.status,
        dl: dl.status,
        dlDisp: dl.headers.get("content-disposition") || "",
      };
    };
    const before = await look();
    await owner.ok(`/assets/${privFile}/sharing`, "PUT", { grants: [{ userId: U.member, permission: "view" }] });
    const granted = await look();
    await owner.ok(`/assets/${privFile}/sharing`, "PUT", { grants: [] });
    const revoked = await look();
    const ok =
      !before.list && !before.search && !before.ids && before.get === 404 && before.dl === 404 &&
      granted.list && granted.search && granted.ids && granted.get === 200 && granted.dl === 200 && /attachment/.test(granted.dlDisp) &&
      !revoked.list && !revoked.search && !revoked.ids && revoked.get === 404 && revoked.dl === 404;
    return { ok, detail: JSON.stringify({ before, granted, revoked }), ids: { asset: privFile } };
  });

  await CASE("授权/撤销 · 目录授权向下继承，撤销后目录内页面立即不可见", async () => {
    const folder = (await owner.ok("/assets/folders", "POST", { name: uniq("共享目录") })).id;
    const page = await newPage(owner, uniq("目录内页面"), "private", folder);
    const a = await member.api(`/assets/${page}`);
    await owner.ok(`/assets/${folder}/sharing`, "PUT", { grants: [{ userId: U.member, permission: "edit" }] });
    const b = await member.api(`/assets/${page}`);
    const bw = await ops.write(member, page);
    const inList = (await member.api(`/assets?parentId=${folder}`)).body.items?.some((x) => x.id === page);
    await owner.ok(`/assets/${folder}/sharing`, "PUT", { grants: [] });
    const c = await member.api(`/assets/${page}`);
    const inList2 = (await member.api(`/assets?parentId=${folder}`)).body.items?.some((x) => x.id === page);
    return { ok: a.status === 404 && b.status === 200 && okS(bw.status) && inList && c.status === 404 && !inList2, detail: `前 ${a.status} 授权后 读 ${b.status} 写 ${bw.status} 列表 ${inList} 撤销后 ${c.status} 列表 ${inList2}`, ids: { folder, page } };
  });

  await CASE("分享 · 只能分享给本空间成员（外人 userId 400）", async () => {
    const id = await newPage(owner, uniq("分享外人"));
    const r = await share(owner, id, { grants: [{ userId: OUT_ID, permission: "view" }] });
    const seen = await outsider.api(`/assets/${id}`, "GET", undefined, { headers: { "x-workspace-id": WS } });
    return verdict([["分享给外人", 400, r], ["外人带主空间头读", 403, seen]]);
  });

  await CASE("授权/撤销 · 撤销后用记下的 sha 新建文件资产重新读到内容（内容寻址绕过撤销）", async () => {
    const fid = await mkFile(owner, uniq("机密名单"));
    await owner.ok(`/assets/${fid}/sharing`, "PUT", { grants: [{ userId: U.editor, permission: "view" }] });
    const seen = await editor.ok(`/assets/${fid}`);
    const sha = seen.data?.sha;
    await owner.ok(`/assets/${fid}/sharing`, "PUT", { grants: [] });
    const after = await editor.api(`/assets/${fid}/file`);
    const copy = await editor.api("/resources", "POST", { kind: "artifact", name: uniq("拷贝"), data: { format: "file", fileName: "x.csv", mimeType: "text/csv", size: 1, sha } });
    const dl = okS(copy.status) ? await editor.api(`/assets/${copy.body.id}/file`) : { status: 0, bytes: Buffer.alloc(0) };
    const leaked = dl.status === 200 && dl.bytes.length > 0;
    return { ok: !leaked, detail: `撤销后原 id 下载 ${after.status}；用 sha 新建 ${copy.status}；新资产下载 ${dl.status} ${dl.bytes?.length ?? 0}B${leaked ? "（读到了撤销后的内容）" : ""}`, ids: { asset: fid, copy: copy.body?.id } };
  });

  // ───── 3. 会话 ─────
  await CASE("会话 · 私有 → 授权 view/edit/manage → 撤销（读 / 发消息权限 / 删除）", async () => {
    const sid = (await owner.ok("/sessions", "POST", { name: uniq("所有者会话") })).id;
    const rows = [];
    rows.push(["私有/成员读", 403, await member.api(`/sessions/${sid}`)]);
    rows.push(["私有/编辑者读", 403, await editor.api(`/sessions/${sid}`)]);
    rows.push(["私有/成员列表", "allow", await member.api(`/sessions?ids=${sid}`).then((r) => ({ status: r.body.items?.length === 0 ? 200 : 500, body: r.body }))]);
    await share(owner, sid, { grants: [{ userId: U.member, permission: "view" }, { userId: U.viewer, permission: "edit" }] });
    rows.push(["view/成员读", "allow", await member.api(`/sessions/${sid}`)]);
    rows.push(["view/成员发消息(空输入→403 说明权限拦)", 403, await member.api(`/sessions/${sid}/runs`, "POST", { input: "" })]);
    rows.push(["edit 授给查看者/发消息 → 封顶 view 403", 403, await viewer.api(`/sessions/${sid}/runs`, "POST", { input: "" })]);
    await share(owner, sid, { grants: [{ userId: U.member, permission: "edit" }] });
    rows.push(["edit/成员发消息(空输入→400 说明过了权限)", 400, await member.api(`/sessions/${sid}/runs`, "POST", { input: "" })]);
    rows.push(["edit/成员删除", 403, await member.api(`/sessions/${sid}`, "DELETE")]);
    rows.push(["撤销前查看者（被移出授权）读", 403, await viewer.api(`/sessions/${sid}`)]);
    await share(owner, sid, { grants: [] });
    rows.push(["撤销后/成员读", 403, await member.api(`/sessions/${sid}`)]);
    rows.push(["撤销后/成员列表", "allow", await member.api(`/sessions?ids=${sid}`).then((r) => ({ status: r.body.items?.length === 0 ? 200 : 500, body: r.body }))]);
    await share(owner, sid, { grants: [{ userId: U.member, permission: "manage" }] });
    rows.push(["manage/成员删除", "allow", await member.api(`/sessions/${sid}`, "DELETE")]);
    return { ...verdict(rows), ids: { session: sid } };
  });

  await CASE("会话 · 成员的私有会话所有者也看不到（隐私优先），列表 / 搜索不出现", async () => {
    const name = uniq("成员私聊");
    const sid = (await member.ok("/sessions", "POST", { name })).id;
    const g = await owner.api(`/sessions/${sid}`);
    const l = await owner.api(`/sessions?q=${encodeURIComponent(name)}`);
    const a = await owner.api(`/assets?q=${encodeURIComponent(name)}&kind=conversation`);
    const tree = await owner.api(`/sessions/${sid}/tree`);
    return { ok: g.status === 403 && tree.status === 403 && l.body.items?.length === 0 && a.body.items?.length === 0, detail: `读 ${g.status} 树 ${tree.status} 会话搜索 ${l.body.items?.length} 资产搜索 ${a.body.items?.length}；403 文案：${g.body?.error}`, ids: { session: sid } };
  });

  await CASE("会话 · 查看者不能建会话、不能发消息", async () => {
    return verdict([["查看者建会话", 403, await viewer.api("/sessions", "POST", {})]]);
  });

  // ───── 4. 配置类：Agent ─────
  await CASE("Agent（visibility edit）· 角色矩阵（成员封顶 view）", async () => {
    const agent = dbGet(dir, "select id from assets where workspaceId=? and kind='agent' and visibility='edit' and deletedAt is null and summary not like '%\"system\":\"kumi\"%' limit 1", WS)[0].id;
    const rows = [];
    const lv = { editor: "edit", member: "view", viewer: "view" };
    for (const role of ["editor", "member", "viewer"]) {
      const e = expectFor(lv[role]);
      rows.push([`${role}/读`, e.read, await ops.read(R[role], agent)]);
      rows.push([`${role}/写`, e.write, await ops.write(R[role], agent)]);
      rows.push([`${role}/分享`, e.share, await ops.share(R[role], agent, "edit")]);
      rows.push([`${role}/删`, e.del, await ops.del(R[role], agent)]);
    }
    rows.push(["owner/分享", "allow", await ops.share(owner, agent, "edit")]);
    const priv = dbGet(dir, "select id from assets where workspaceId=? and kind='agent' and visibility='private' and deletedAt is null limit 1", WS)[0].id;
    rows.push(["私有 Agent/编辑者读", 404, await editor.api(`/resources/${priv}`)]);
    rows.push(["私有 Agent/编辑者版本历史", 404, await editor.api(`/resources/${priv}/versions`)]);
    return { ...verdict(rows), ids: { agent, priv } };
  });

  // ───── 5. 本体 ─────
  const ONTO = { core: S.ontologies.core.id, scen: S.ontologies["双 11 投放"].id };
  await CASE("本体 · 公共本体 / 场景本体 角色矩阵（读、改描述、分享、删除、发布公共本体）", async () => {
    const rows = [];
    for (const [k, id] of Object.entries(ONTO)) {
      for (const role of ["editor", "member", "viewer"]) {
        const c = R[role];
        rows.push([`${k}/${role}/读`, "allow", await c.api(`/ontology/${id}`)]);
        rows.push([`${k}/${role}/改描述`, role === "editor" ? "allow" : 403, await c.api(`/ontology/${id}`, "PATCH", { description: "改 " + Date.now() })]);
        rows.push([`${k}/${role}/分享`, 403, await c.api(`/assets/${id}/sharing`, "PUT", { visibility: "edit" })]);
        rows.push([`${k}/${role}/删除`, 403, await c.api(`/ontology/${id}`, "DELETE")]);
      }
      rows.push([`${k}/owner/改描述`, "allow", await owner.api(`/ontology/${id}`, "PATCH", { description: "所有者改 " + Date.now() })]);
    }
    rows.push(["core/editor/发布", 403, await editor.api(`/ontology/${ONTO.core}/publish`, "POST", { expectedDraftHash: "x" })]);
    rows.push(["core/member/发布", 403, await member.api(`/ontology/${ONTO.core}/publish`, "POST", { expectedDraftHash: "x" })]);
    rows.push(["scen/member/发布", 403, await member.api(`/ontology/${ONTO.scen}/publish`, "POST", { expectedDraftHash: "x" })]);
    return verdict(rows);
  });

  await CASE("本体 · 新建场景：编辑者可以，成员 / 查看者 403 且文案对应角色", async () => {
    const slug = (p) => `${p}_${Math.random().toString(36).slice(2, 8)}`;
    const e = await editor.api("/ontology/scenarios", "POST", { name: uniq("场景"), slug: slug("pe") });
    const m = await member.api("/ontology/scenarios", "POST", { name: uniq("场景"), slug: slug("pm") });
    const v = await viewer.api("/ontology/scenarios", "POST", { name: uniq("场景"), slug: slug("pv") });
    const v2 = verdict([["编辑者", "allow", e], ["成员", 403, m], ["查看者", 403, v]]);
    const wording = /查看者/.test(v.body?.error ?? "");
    if (okS(e.status)) await editor.api(`/ontology/${e.body.id}`, "DELETE");
    return { ok: v2.ok && wording, detail: v2.detail + `；查看者文案「${v.body?.error}」${wording ? "" : "（说成了成员）"}` };
  });

  await CASE("本体 · 私有场景：别人看不到（id、列表），工作空间所有者照样能管编辑者的私有场景", async () => {
    const slug = `pp_${Math.random().toString(36).slice(2, 8)}`;
    const sc = await editor.ok("/ontology/scenarios", "POST", { name: uniq("私有场景"), slug });
    await editor.ok(`/assets/${sc.id}/sharing`, "PUT", { visibility: "private" });
    const rows = [
      ["成员读", 404, await member.api(`/ontology/${sc.id}`)],
      ["成员导出", 404, await member.api(`/ontology/${sc.id}/export`)],
      ["查看者版本", 404, await viewer.api(`/ontology/${sc.id}/versions`)],
      ["成员列表不出现", "allow", await member.api(`/ontology`).then((r) => ({ status: JSON.stringify(r.body).includes(sc.id) ? 500 : 200, body: "" }))],
      ["所有者读（配置类）", "allow", await owner.api(`/ontology/${sc.id}`)],
      ["所有者删除", "allow", await owner.api(`/ontology/${sc.id}`, "DELETE")],
    ];
    return verdict(rows);
  });

  await CASE("本体 · 跨工作空间 id 访问（另一空间的本体 id）被拒", async () => {
    const other = dbGet(dir, "select id from assets where workspaceId='ws_76f63177ac864369851d65569b103716' and kind='ontology' limit 1")[0].id;
    return verdict([
      ["编辑者读别空间本体", 404, await editor.api(`/ontology/${other}`)],
      ["所有者在主空间头下读别空间本体", 404, await owner.api(`/ontology/${other}`)],
      ["编辑者改别空间本体", 404, await editor.api(`/ontology/${other}`, "PATCH", { description: "x" })],
    ]);
  });

  // ───── 6. 应用 ─────
  await CASE("应用 · 只有作者能改名 / 分享 / 删除（含被授予管理权限的编辑者）", async () => {
    const id = anyApp;
    const rows = [];
    for (const role of ["editor", "member", "viewer"]) {
      rows.push([`${role}/读`, "allow", await ops.read(R[role], id)]);
      rows.push([`${role}/改名`, 403, await R[role].api(`/assets/${id}`, "PATCH", { name: "改名" })]);
      rows.push([`${role}/分享`, 403, await ops.share(R[role], id, "view")]);
      rows.push([`${role}/删`, 403, await ops.del(R[role], id)]);
    }
    await owner.ok(`/assets/${id}/sharing`, "PUT", { grants: [{ userId: U.editor, permission: "manage" }] });
    rows.push(["manage 编辑者/改名", 403, await editor.api(`/assets/${id}`, "PATCH", { name: "改名" })]);
    rows.push(["manage 编辑者/分享", 403, await ops.share(editor, id, "private")]);
    rows.push(["manage 编辑者/建链接", "deny", await editor.api(`/assets/${id}/links`, "POST", { audience: "workspace" })]);
    rows.push(["manage 编辑者/转移", 403, await editor.api(`/assets/${id}/transfer`, "POST", { toUserId: U.editor })]);
    rows.push(["manage 编辑者/删", 403, await ops.del(editor, id)]);
    rows.push(["manage 编辑者/通用 PUT", 403, await editor.api(`/resources/${id}`, "PUT", { kind: "artifact", name: "x", data: { description: "y" } })]);
    await owner.ok(`/assets/${id}/sharing`, "PUT", { grants: [] });
    const name = (await owner.ok(`/assets/${id}?meta=1`)).asset.name;
    rows.push(["名字没被改", "allow", { status: name === "周报助手" ? 200 : 500, body: name }]);
    return verdict(rows);
  });

  // ───── 7. 空间内链接 ─────
  await CASE("空间内链接 · 成员打开获得查看；外人 404；撤销后新打开 404（已获得的授权保留）", async () => {
    const id = await newPage(owner, uniq("空间链接"));
    const link = await owner.ok(`/assets/${id}/links`, "POST", { audience: "workspace" });
    const rows = [];
    rows.push(["成员打开前读", 404, await member.api(`/assets/${id}`)]);
    rows.push(["外人打开", 404, await outsider.api(`/links/${link.token}/open`, "POST")]);
    rows.push(["成员打开", "allow", await member.api(`/links/${link.token}/open`, "POST")]);
    rows.push(["成员读", "allow", await member.api(`/assets/${id}`)]);
    rows.push(["成员写（只给查看）", 403, await ops.write(member, id)]);
    rows.push(["编辑者看链接列表（无管理）", 404, await editor.api(`/assets/${id}/links`)]);
    await owner.ok(`/assets/${id}/links/${link.id}`, "DELETE");
    rows.push(["撤销后查看者打开", 404, await viewer.api(`/links/${link.token}/open`, "POST")]);
    rows.push(["撤销后再撤销", 404, await owner.api(`/assets/${id}/links/${link.id}`, "DELETE")]);
    const still = await member.api(`/assets/${id}`);
    return { ...verdict(rows), detail: verdict(rows).detail + `；撤销链接后已打开过的成员读：${still.status}（设计：授权写进分享设置，需单独撤销）` };
  });

  await CASE("链接 · IDOR：用自己能管的资产 id + 别人资产的 linkId 撤销", async () => {
    const victim = await newPage(owner, uniq("受害页"));
    const vlink = await owner.ok(`/assets/${victim}/links`, "POST", { audience: "workspace" });
    const mine = await newPage(editor, uniq("我的页"));
    const r = await editor.api(`/assets/${mine}/links/${vlink.id}`, "DELETE");
    const still = await owner.ok(`/assets/${victim}/links`);
    return { ok: r.status === 404 && still.some((l) => l.id === vlink.id), detail: `跨资产撤销 ${brief(r)}；受害链接仍在 ${still.some((l) => l.id === vlink.id)}` };
  });

  // ───── 8. 公开链接 ─────
  await CASE("公开链接 · 创建、匿名访问不泄露邮箱与 id、过期、撤销、关闭开关", async () => {
    await owner.ok("/settings/sharing", "PATCH", { publicLinks: true });
    const id = await newPage(owner, uniq("公开页"));
    const link = await owner.ok(`/assets/${id}/links`, "POST", { audience: "public", expiresInDays: 7 });
    const a = anon(s.base);
    const r1 = await a.api(`/public/links/${link.token}`);
    const text = JSON.stringify(r1.body);
    const leaks = [/@/.test(text) && "邮箱", /usr_/.test(text) && "用户 id", /ws_/.test(text) && "空间 id", /artifact_|lnk_/.test(text) && "资产/链接 id"].filter(Boolean);
    const headers = { robots: r1.headers.get("x-robots-tag"), ref: r1.headers.get("referrer-policy") };
    // 关闭开关 → 失效；重新开启 → 恢复
    await owner.ok("/settings/sharing", "PATCH", { publicLinks: false });
    const r2 = await a.api(`/public/links/${link.token}`);
    await owner.ok("/settings/sharing", "PATCH", { publicLinks: true });
    const r3 = await a.api(`/public/links/${link.token}`);
    // 过期（改副本库）
    dbRun(dir, "update asset_links set expiresAt=? where id=?", Date.now() - 1000, link.id);
    const r4 = await a.api(`/public/links/${link.token}`);
    // 新链接 → 撤销
    const l2 = await owner.ok(`/assets/${id}/links`, "POST", { audience: "public" });
    await owner.ok(`/assets/${id}/links/${l2.id}`, "DELETE");
    const r5 = await a.api(`/public/links/${l2.token}`);
    // 资产进回收站后失效
    const l3 = await owner.ok(`/assets/${id}/links`, "POST", { audience: "public" });
    await owner.ok(`/assets/${id}`, "DELETE");
    const r6 = await a.api(`/public/links/${l3.token}`);
    const v = verdict([["匿名访问", "allow", r1], ["关闭开关后", 404, r2], ["重新开启后", "allow", r3], ["过期后", 404, r4], ["撤销后", 404, r5], ["进回收站后", 404, r6]]);
    return { ok: v.ok && !leaks.length && headers.robots?.includes("noindex"), detail: `${v.detail}；泄露：${leaks.join("、") || "无"}；头 ${JSON.stringify(headers)}；返回字段 ${Object.keys(r1.body || {}).join(",")}` };
  });

  await CASE("公开链接 · 文件下载头（attachment、nosniff、CSP sandbox、no-store），页面 /file 404", async () => {
    const link = await owner.ok(`/assets/${privFile}/links`, "POST", { audience: "public" });
    const a = anon(s.base);
    const r = await a.api(`/public/links/${link.token}/file`, "GET", undefined, { bytes: true });
    const h = (k) => r.headers.get(k) || "";
    const page = await newPage(owner, uniq("公开页2"));
    const pl = await owner.ok(`/assets/${page}/links`, "POST", { audience: "public" });
    const pf = await a.api(`/public/links/${pl.token}/file`);
    await owner.ok(`/assets/${privFile}/links/${link.id}`, "DELETE");
    await owner.ok(`/assets/${page}/links/${pl.id}`, "DELETE");
    const ok = r.status === 200 && /attachment/.test(h("content-disposition")) && h("x-content-type-options") === "nosniff" && /sandbox/.test(h("content-security-policy")) && /no-store/.test(h("cache-control")) && r.bytes.length > 0 && pf.status === 404;
    return { ok, detail: `文件 ${r.status} ${h("content-disposition")} | ${h("x-content-type-options")} | ${h("content-security-policy")} | ${h("cache-control")} | ${r.bytes.length}B；页面 /file ${pf.status}` };
  });

  await CASE("公开链接 · 不允许的类型 / 无管理权的人 / API Key 不能建", async () => {
    const sid = (await owner.ok("/sessions", "POST", {})).id;
    const page = await newPage(owner, uniq("链接权限"));
    await owner.ok(`/assets/${page}/sharing`, "PUT", { grants: [{ userId: U.viewer, permission: "manage" }, { userId: U.member, permission: "edit" }] });
    const key = (await owner.ok("/api-keys", "POST", { name: uniq("k"), role: "editor" })).key;
    const kc = keyClient(s.base, key);
    const rows = [
      ["会话公开链接", 400, await owner.api(`/assets/${sid}/links`, "POST", { audience: "public" })],
      ["Agent 公开链接", 400, await owner.api(`/assets/${dbGet(dir, "select id from assets where workspaceId=? and kind='agent' and visibility='edit' limit 1", WS)[0].id}/links`, "POST", { audience: "public" })],
      ["查看者（manage 授权，封顶 view）", 403, await viewer.api(`/assets/${page}/links`, "POST", { audience: "public" })],
      ["成员（edit）", 403, await member.api(`/assets/${page}/links`, "POST", { audience: "public" })],
      ["API Key", 403, await kc.api(`/assets/${page}/links`, "POST", { audience: "public" })],
    ];
    return verdict(rows);
  });

  await CASE("公开链接 · 创建者被降级失去管理权后链接失效", async () => {
    // 编辑者自己的页面 + 公开链接；临时降成查看者 → 链接失效；恢复编辑者后不复活（已被顺手撤销）
    const page = await newPage(editor, uniq("编辑者公开"));
    const l = await editor.ok(`/assets/${page}/links`, "POST", { audience: "public" });
    const a = anon(s.base);
    const r1 = await a.api(`/public/links/${l.token}`);
    await owner.ok(`/members/${U.editor}`, "PATCH", { role: "viewer" });
    const r2 = await a.api(`/public/links/${l.token}`);
    await owner.ok(`/members/${U.editor}`, "PATCH", { role: "editor" });
    const r3 = await a.api(`/public/links/${l.token}`);
    return verdict([["降级前", "allow", r1], ["降级为查看者后", 404, r2], ["恢复后（已撤销不复活）", 404, r3]]);
  });

  // ───── 9. API Key ─────
  await CASE("API Key · 角色范围（viewer/member/editor 读、建、删）与不可达接口", async () => {
    const mk = async (role, agentIds = []) => keyClient(s.base, (await owner.ok("/api-keys", "POST", { name: uniq("k-" + role), role, agentIds })).key);
    const kv = await mk("viewer"), km = await mk("member"), ke = await mk("editor");
    const viewPage = await newPage(owner, uniq("key 可见"), "view");
    const rows = [
      ["viewer/读可见页", "allow", await kv.api(`/assets/${viewPage}`)],
      ["viewer/建页面", 403, await kv.api("/resources", "POST", { kind: "artifact", name: "k", data: { format: "html", content: "x" } })],
      ["viewer/建会话", 403, await kv.api("/sessions", "POST", {})],
      ["member/建页面", 403, await km.api("/resources", "POST", { kind: "artifact", name: "k", data: { format: "html", content: "x" } })],
      ["member/建目录", "allow", await km.api("/assets/folders", "POST", { name: uniq("key 目录") })],
      ["editor/建页面", "allow", await ke.api("/resources", "POST", { kind: "artifact", name: uniq("key 页面"), data: { format: "html", content: "x" } })],
      ["editor/写可见页（edit 封顶）", "allow", await ke.api(`/assets/${viewPage}`, "PATCH", { description: "k" })],
      ["editor/删除（Key 最多 edit）", 403, await ke.api(`/assets/${viewPage}`, "DELETE")],
      ["editor/改成员", 403, await ke.api(`/members/${U.member}`, "PATCH", { role: "viewer" })],
      ["editor/成员列表", 403, await ke.api(`/members`)],
      ["editor/workspace/people（邮箱）", 403, await ke.api(`/workspace/people`)],
      ["editor/建 Key", 403, await ke.api(`/api-keys`, "POST", { name: "x" })],
      ["editor/建工作空间", 403, await ke.api(`/workspaces`, "POST", { name: "x" })],
      ["editor/应用接口", 403, await ke.api(`/apps`)],
      ["editor/转移", 403, await ke.api(`/assets/${viewPage}/transfer`, "POST", { toUserId: U.editor })],
      ["editor/空间链接打开", 403, await ke.api(`/links/abcdefghijklmnopqrstuvwxyz/open`, "POST")],
      ["editor/个人记忆", 403, await ke.api(`/me/memory`)],
      ["编辑者建 Key", 403, await editor.api(`/api-keys`, "POST", { name: "x" })],
      ["owner 建 owner 角色 Key", 400, await owner.api(`/api-keys`, "POST", { name: "x", role: "owner" })],
    ];
    return verdict(rows);
  });

  await CASE("API Key · Agent 范围：范围外 Agent 与其会话不可见", async () => {
    const agents = dbGet(dir, "select id from assets where workspaceId=? and kind='agent' and visibility='edit' and deletedAt is null and summary not like '%\"system\":\"kumi\"%' limit 2", WS).map((r) => r.id);
    const k = keyClient(s.base, (await owner.ok("/api-keys", "POST", { name: uniq("scoped"), role: "editor", agentIds: [agents[0]] })).key);
    const kumiSession = (await owner.ok("/sessions", "POST", {})).id;
    const rows = [
      ["范围内 Agent", "allow", await k.api(`/resources/${agents[0]}`)],
      ["范围外 Agent", "deny", await k.api(`/resources/${agents[1]}`)],
      ["范围外 Agent 的会话", 404, await k.api(`/sessions/${kumiSession}`)],
      ["范围外 Agent 改", 403, await k.api(`/resources/${agents[1]}`, "PUT", { kind: "agent", name: "x", data: {} })],
      ["范围内建其他资源", 403, await k.api("/resources", "POST", { kind: "artifact", name: "x", data: { format: "html", content: "x" } })],
      ["会话列表不含范围外", "allow", await k.api(`/sessions?ids=${kumiSession}`).then((r) => ({ status: r.body.items?.length === 0 ? 200 : 500, body: r.body }))],
    ];
    return verdict(rows);
  });

  await CASE("API Key · 吊销 / 过期后立即 401；x-workspace-id 不能把 Key 带到别的空间", async () => {
    const r1 = await owner.ok("/api-keys", "POST", { name: uniq("revoke"), role: "editor" });
    const k = keyClient(s.base, r1.key);
    const a = await k.api("/assets?limit=1");
    await owner.ok(`/api-keys/${r1.record.id}`, "DELETE");
    const b = await k.api("/assets?limit=1");
    const r2 = await owner.ok("/api-keys", "POST", { name: uniq("expire"), role: "editor" });
    const k2 = keyClient(s.base, r2.key);
    const c = await k2.api("/assets?limit=1");
    dbRun(dir, "update api_keys set expiresAt=? where id=?", Date.now() - 1000, r2.record.id);
    const d = await k2.api("/assets?limit=1");
    // 带别空间的头：Key 自带空间，头被忽略；别空间的资产读不到
    const r3 = await owner.ok("/api-keys", "POST", { name: uniq("xws"), role: "editor" });
    const k3 = keyClient(s.base, r3.key, OTHER_WS);
    const otherAsset = dbGet(dir, "select id from assets where workspaceId=? limit 1", OTHER_WS)[0].id;
    const e = await k3.api(`/resources/${otherAsset}`);
    const boot = await k3.api("/bootstrap");
    // 吊销别空间的 Key id（IDOR）
    const f = await owner.api(`/api-keys/${r3.record.id}`, "DELETE", undefined, { headers: { "x-workspace-id": OTHER_WS } });
    const stillOk = await k3.api("/assets?limit=1");
    return verdict([["吊销前", "allow", a], ["吊销后", 401, b], ["过期前", "allow", c], ["过期后", 401, d], ["带别空间头读别空间资产", 404, e], ["带别空间头 bootstrap 不含别空间的资源", "allow", { status: boot.status === 200 && !JSON.stringify(boot.body).includes(otherAsset) && (boot.body?.resources ?? []).every((r) => r.workspaceId === WS) ? 200 : 500, body: { status: boot.status, n: boot.body?.resources?.length, ws: boot.body?.workspace } }], ["在别空间吊销本空间 Key id", 404, f], ["上一步后 Key 仍有效", "allow", stillOk]]);
  });

  await CASE("API Key · 每分钟 60 次限流", async () => {
    const k = keyClient(s.base, (await owner.ok("/api-keys", "POST", { name: uniq("rl"), role: "viewer" })).key);
    const st = [];
    for (let i = 0; i < 65; i++) st.push((await k.api("/auth/status".replace("/auth/status", "/assets?limit=1"))).status);
    const first429 = st.indexOf(429);
    return { ok: first429 === 60 && st.slice(0, 60).every((x) => x === 200), detail: `第一次 429 在第 ${first429 + 1} 次；状态 ${[...new Set(st)].join(",")}` };
  });

  // ───── 10. IDOR 汇总 ─────
  await CASE("IDOR · 低角色 / 外人用别人的 id 访问各接口", async () => {
    const priv = await newPage(owner, uniq("IDOR 私有"));
    const privTable = dbGet(dir, "select id from assets where workspaceId=? and kind='table' and visibility='private' and ownerId=? and deletedAt is null limit 1", WS, U.owner)[0]?.id;
    const sid = (await owner.ok("/sessions", "POST", {})).id;
    const folder = (await owner.ok("/assets/folders", "POST", { name: uniq("私有目录") })).id;
    const rows = [
      ["编辑者读私有页", 404, await editor.api(`/assets/${priv}`)],
      ["编辑者读分享设置", 404, await editor.api(`/assets/${priv}/sharing`)],
      ["编辑者看链接", 404, await editor.api(`/assets/${priv}/links`)],
      ["编辑者建链接", 404, await editor.api(`/assets/${priv}/links`, "POST", { audience: "workspace" })],
      ["编辑者转移", 404, await editor.api(`/assets/${priv}/transfer`, "POST", { toUserId: U.editor })],
      ["编辑者恢复", 404, await editor.api(`/assets/${priv}/restore`, "POST")],
      ["编辑者版本历史", 404, await editor.api(`/resources/${priv}/versions`)],
      ["编辑者通用读", 404, await editor.api(`/resources/${priv}`)],
      ["编辑者通用改", 404, await editor.api(`/resources/${priv}`, "PUT", { kind: "artifact", name: "x", data: { format: "html", content: "pwn" } })],
      ["编辑者通用删", 404, await editor.api(`/resources/${priv}`, "DELETE")],
      ["编辑者移动到自己目录", 404, await editor.api(`/assets/${priv}`, "PATCH", { parentId: null, name: "pwn" })],
      ["编辑者往别人私有目录建子目录", 404, await editor.api(`/assets/folders`, "POST", { name: "x", parentId: folder })],
      ...(privTable ? [["成员读私有数据表行", 404, await member.api(`/assets/${privTable}/rows`)], ["成员查私有数据表", 404, await member.api(`/assets/${privTable}/table/query`, "POST", {})], ["成员导出私有数据表", 404, await member.api(`/assets/${privTable}/table/export.csv`)]] : []),
      ["成员看会话树", 403, await member.api(`/sessions/${sid}/tree`)],
      ["成员看会话产出", 403, await member.api(`/sessions/${sid}/artifacts`)],
      ["成员看会话引用", 403, await member.api(`/sessions/${sid}/references`)],
      ["成员导出会话", 403, await member.api(`/sessions/${sid}/export`)],
      ["成员删别人会话", 403, await member.api(`/sessions/${sid}`, "DELETE")],
      ["外人带主空间头 bootstrap", 403, await outsider.api(`/bootstrap`, "GET", undefined, { headers: { "x-workspace-id": WS } })],
      ["外人在自己空间读主空间资产", 404, await outsider.api(`/assets/${S.assets["双11复盘"]}`)],
      ["外人在自己空间读主空间会话", 404, await outsider.api(`/sessions/${sid}`)],
      ["外人在自己空间下载主空间文件", 404, await outsider.api(`/assets/${privFile}/file`)],
      ["外人在自己空间给主空间资产建链接", 404, await outsider.api(`/assets/${S.assets["双11复盘"]}/links`, "POST", { audience: "public" })],
    ];
    return verdict(rows);
  });

  // ───── 11. 公开链接限流（放最后：窗口按 IP 共享）─────
  await CASE("公开链接 · 按 IP 每分钟 60 次限流（429）", async (it) => {
    if (it > 1) await sleep(61_000);
    await owner.ok("/settings/sharing", "PATCH", { publicLinks: true });
    const id = await newPage(owner, uniq("限流"));
    const l = await owner.ok(`/assets/${id}/links`, "POST", { audience: "public" });
    const a = anon(s.base);
    const st = [];
    for (let i = 0; i < 70; i++) st.push((await a.api(`/public/links/${l.token}`)).status);
    const first = st.indexOf(429);
    return { ok: first > 0 && first <= 60 && st.slice(first).every((x) => x === 429), detail: `第一次 429 在第 ${first + 1} 次；${[...new Set(st)].join(",")}` };
  });
} finally {
  closeFixtures();
  await s.stop();
  log("服务已停");
}
