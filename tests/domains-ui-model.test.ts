// 域名界面的纯函数（src/features/domains/model.ts；计划 Task 7）：状态文案与下一步、按域名推荐档案、复制格与完整名，
// 另测添加时的即时校验、按档案分组、逐条检测与证书阶段、同形字显示。
import test from "node:test";
import assert from "node:assert/strict";
import {
  certPhase,
  checkHostInput,
  DOMAIN_HELP_ANCHORS,
  helpAnchorOf,
  copyCells,
  coverageOf,
  displayHost,
  groupDomains,
  hostMeta,
  recordChecks,
  setupSteps,
  statusCopy,
  suggestProfile,
  UNBOUND,
  viewChanged,
} from "../src/features/domains/model.ts";
import { readFileSync } from "node:fs";
import type { DomainListItem, DomainView } from "../shared/domains/api.ts";

const item = (over: Partial<DomainListItem> = {}): DomainListItem => ({
  redirectHost: null,
  id: "domain_1",
  host: "lp.brand.co.uk",
  unicode: "lp.brand.co.uk",
  status: "dns_pending",
  profileAssetId: "p_uk",
  ptengineReg: "covered",
  lastCheckCode: null,
  activeAt: null,
  pages: 0,
  permission: "manage",
  createdAt: 1_000,
  checkAt: null,
  checkDetail: null,
  nextAction: "set_dns",
  expiresAt: null,
  ...over,
});

test("status to copy and next action", () => {
  // 等待 DNS：逐条摘要 + 看接入指引
  const pending = statusCopy(item({ checkDetail: { ownership: "found", cname: "missing", cnameValue: null, a: [] } }));
  assert.equal(pending.label, "等待 DNS 设置");
  assert.equal(pending.hint, "TXT 已检测到 · CNAME 还没检测到");
  assert.deepEqual(pending.action, { kind: "guide", label: "看接入指引" });
  assert.equal(pending.tone, "neutral");
  // 还没检测过：不写逐条结果
  assert.equal(statusCopy(item()).hint, "Kumi 会自动检测");
  // 签发中：不给动作
  const issuing = statusCopy(item({ status: "issuing", nextAction: "wait" }));
  assert.equal(issuing.tone, "info");
  assert.equal(issuing.action, null);
  // 已连接：没档案且有能编辑的档案时给「归到一个档案」；有档案时没有动作
  assert.equal(statusCopy(item({ status: "active", nextAction: "publish" })).action, null);
  assert.equal(statusCopy(item({ status: "active", nextAction: "publish", profileAssetId: null }), { hasProfiles: true }).action?.kind, "bind_profile");
  assert.equal(statusCopy(item({ status: "active", nextAction: "publish", profileAssetId: null }), { hasProfiles: false }).action, null);
  // 需要处理：按结果码给原因，按服务端 nextAction 给动作
  const moved = statusCopy(item({ status: "attention", lastCheckCode: "CNAME_WRONG_TARGET", nextAction: "fix_dns" }));
  assert.equal(`${moved.label} · ${moved.reason}`, "需要处理 · CNAME 不再指向 Kumi");
  // 「怎么修 / 怎么解除」带帮助站锚点（配了帮助站时跳那一节，没配时打开接入指引）
  assert.deepEqual(moved.action, { kind: "guide", label: "怎么修", help: "cname-wrong-target" });
  const expiredCert = statusCopy(item({ status: "attention", lastCheckCode: "SSL_EXPIRED", nextAction: "reissue" }));
  assert.equal(expiredCert.reason, "证书已过期");
  assert.equal(expiredCert.action?.kind, "reissue");
  // 只能查看的人看不到「重新签发」
  assert.equal(statusCopy(item({ status: "attention", lastCheckCode: "SSL_FAILED", nextAction: "reissue" }), { canEdit: false }).action, null);
  const caa = statusCopy(item({ status: "attention", lastCheckCode: "CAA_BLOCKED", nextAction: "reissue" }));
  assert.equal(caa.reason, "证书签发失败");
  assert.equal(caa.action?.label, "看要加的值");
  assert.equal(statusCopy(item({ status: "attention", lastCheckCode: "HOSTNAME_BLOCKED", nextAction: "contact_support" })).action, null);
  assert.deepEqual(statusCopy(item({ status: "attention", lastCheckCode: "HOSTNAME_TAKEN_KUMI", nextAction: "resolve_conflict" })).action, { kind: "guide", label: "怎么解除", help: "hostname-taken" });
  // 签发中但 CNAME 指向别处：结果码还没写上时也跳 CNAME 那一节
  const wrong = statusCopy(item({ status: "issuing", nextAction: "wait", checkDetail: { ownership: "found", cname: "wrong_target", cnameValue: "old.example.net", a: [] } }));
  assert.deepEqual(wrong.action, { kind: "guide", label: "怎么解除", help: "cname-wrong-target" });
  // 「看接入指引」不带锚点
  assert.equal(pending.action?.help, undefined);
  // 还没连上就被别的工作空间认领：按问题说（红点），不再写「等待」
  const taken = statusCopy(item({ lastCheckCode: "HOSTNAME_TAKEN_KUMI" }));
  assert.equal(taken.tone, "err");
  assert.equal(taken.reason, "已被另一个 Kumi 工作空间使用");
  // 已过期：重新开始
  const expired = statusCopy(item({ status: "expired", nextAction: "restart" }));
  assert.equal(expired.reason, "7 天内没完成验证");
  assert.equal(expired.action?.kind, "restart");
});

test("profile suggestion by registrable domain", () => {
  const profiles = [
    { id: "p_uk", name: "英国站", domains: ["brand.co.uk", "brandstore.com"], editable: true },
    { id: "p_jp", name: "日本站", domains: ["https://brand.jp"], editable: true },
    { id: "p_us", name: "美国站", domains: ["www.brand.com"], editable: true },
    { id: "p_view", name: "只读", domains: ["readonly.com"], editable: false },
  ];
  assert.equal(suggestProfile("lp.brand.co.uk", profiles), "p_uk");
  assert.equal(suggestProfile("spring.brandstore.com", profiles), "p_uk");
  assert.equal(suggestProfile("sale.brand.jp", profiles), "p_jp", "https:// 前缀与 SDK 同口径");
  assert.equal(suggestProfile("lp.brand.com", profiles), "p_us", "档案只登记了 www. 时按同一个主域推荐");
  assert.equal(suggestProfile("lp.readonly.com", profiles), null, "只读档案不推荐");
  assert.equal(suggestProfile("try.example.com", profiles), null);
  // brand.com.cn 不是 brand.com 的子域
  assert.equal(suggestProfile("lp.brand.com.cn", profiles), null);
  // 两个档案一样匹配时不猜
  assert.equal(suggestProfile("lp.brand.co.uk", [...profiles, { id: "p_uk_old", name: "英国站 · 旧版", domains: ["brand.co.uk"], editable: true }]), null);
  // 更具体的采集域名胜出
  assert.equal(suggestProfile("a.shop.brand.co.uk", [...profiles, { id: "p_shop", name: "商店", domains: ["shop.brand.co.uk"], editable: true }]), "p_shop");
  // 添加前的 Ptengine 采集预判
  assert.deepEqual(coverageOf("lp.brand.co.uk", ["brand.co.uk"]), { covered: true, domain: "brand.co.uk" });
  assert.deepEqual(coverageOf("lp.brand.co.uk", ["http://brand.co.uk"]), { covered: false }, "http:// 开头的不算（SDK 同口径）");
  assert.deepEqual(coverageOf("lp.brand.com", ["www.brand.com"]), { covered: false });
});

test("copy cells full names", () => {
  const rows = copyCells([
    { type: "TXT", name: "_kumi-verify.spring.brandstore.com", hostLabel: "_kumi-verify.spring", value: "kumi-verify=8c1f2a9d0000000000000000000000ff", purpose: "verify" as const },
    { type: "CNAME", name: "spring.brandstore.com", hostLabel: "spring", value: "domains.kumi-apps.io", purpose: "cname" as const },
  ]);
  assert.equal(rows.length, 2);
  // 主机记录：显示与复制都是「主机记录」，悬停看完整记录名
  assert.equal(rows[0].host.display, "_kumi-verify.spring");
  assert.equal(rows[0].host.copy, "_kumi-verify.spring");
  assert.match(rows[0].host.title, /_kumi-verify\.spring\.brandstore\.com/);
  assert.match(rows[1].host.title, /spring\.brandstore\.com/);
  // 记录值：全文（不截断），复制与悬停一致
  assert.equal(rows[0].value.display, "kumi-verify=8c1f2a9d0000000000000000000000ff");
  assert.equal(rows[0].value.copy, rows[0].value.title);
  assert.equal(rows[1].value.copy, "domains.kumi-apps.io");
  assert.deepEqual(rows.map((r) => r.purpose), ["证明所有权", "指向 Kumi"]);
  // 根域名的主机记录是 @
  assert.equal(copyCells([{ type: "CNAME", name: "brand.com", hostLabel: "@", value: "x.example", purpose: "cname" as const }])[0].host.copy, "@");
});

test("host input instant validation", () => {
  const rules = { reserved: ["kumi-apps.io", "kumi.example.com"] };
  assert.deepEqual(checkHostInput("", rules), { state: "empty" });
  const url = checkHostInput("https://LP.Brand.co.uk/spring?x=1", rules);
  assert.equal(url.state, "ok");
  assert.ok(url.state === "ok" && url.ascii === "lp.brand.co.uk" && url.cleaned);
  const plain = checkHostInput("lp.brand.co.uk", rules);
  assert.ok(plain.state === "ok" && !plain.cleaned && !plain.punycode);
  const reserved = checkHostInput("mypage.kumi-apps.io", rules);
  assert.ok(reserved.state === "error" && /Kumi 提供的地址/.test(reserved.message));
  assert.ok(checkHostInput("1.2.3.4", rules).state === "error");
  assert.ok(checkHostInput("*.brand.com", rules).state === "error");
  assert.ok(checkHostInput("lp.brand.com:8080", rules).state === "error");
  // 中文域名：两种写法
  const idn = checkHostInput("春.ブランド.jp", rules);
  assert.ok(idn.state === "ok" && idn.punycode && idn.ascii.startsWith("xn--"));
  // 非拉丁字母的顶级域单独说明
  const idnTld = checkHostInput("lp.例子.中国", rules);
  assert.ok(idnTld.state === "error" && /顶级域/.test(idnTld.message));
  // 本地云：*.localhost 只在规则放行时可用
  assert.ok(checkHostInput("lp.brand.localhost", rules).state === "error");
  assert.ok(checkHostInput("lp.brand.localhost", { allowLocalhost: true }).state === "ok");
});

test("homograph hosts are shown as punycode", () => {
  // 拉丁 + 西里尔混写（а 是西里尔字母）
  const mixed = displayHost(new URL("http://аpple.com/").hostname);
  assert.equal(mixed.homograph, true);
  assert.ok(mixed.primary.startsWith("xn--"));
  const jp = displayHost(new URL("http://春.jp/").hostname);
  assert.equal(jp.homograph, false);
  assert.equal(jp.primary, "春.jp");
  assert.ok(jp.secondary?.startsWith("xn--"));
  assert.deepEqual(displayHost("lp.brand.com"), { primary: "lp.brand.com", secondary: null, homograph: false });
});

test("group by profile, search and filters", () => {
  const profiles = [
    { id: "p_uk", name: "英国站", domains: ["brand.co.uk"] },
    { id: "p_jp", name: "日本站", domains: ["brand.jp"] },
  ];
  const items = [
    item({ id: "a", host: "lp.brand.co.uk", status: "active" }),
    item({ id: "b", host: "go.brand.co.uk", status: "attention", lastCheckCode: "CNAME_NOT_FOUND", nextAction: "fix_dns" }),
    item({ id: "c", host: "sale.brand.jp", profileAssetId: "p_jp", status: "issuing" }),
    item({ id: "d", host: "try.example.com", profileAssetId: null, status: "active" }),
    item({ id: "e", host: "x.hidden.com", profileAssetId: "p_gone", status: "expired" }),
  ];
  const all = groupDomains(items, profiles, { q: "", profile: "all", status: "all", lang: "zh" });
  assert.equal(all.showHeaders, true);
  assert.equal(all.shown, 5);
  assert.equal(all.groups.at(-1)?.key, UNBOUND, "未归属的一组放最后");
  assert.deepEqual(all.groups.find((g) => g.key === "p_uk")?.items.map((d) => d.id), ["a", "b"]);
  assert.equal(all.groups.find((g) => g.key === "hidden:p_gone")?.name, "看不到的档案");
  // 搜索主机名与档案名
  assert.equal(groupDomains(items, profiles, { q: "日本", profile: "all", status: "all", lang: "zh" }).shown, 1);
  assert.equal(groupDomains(items, profiles, { q: "GO.", profile: "all", status: "all", lang: "zh" }).shown, 1);
  // 状态筛选：需要处理 / 接入中
  assert.deepEqual(groupDomains(items, profiles, { q: "", profile: "all", status: "attention", lang: "zh" }).groups.flatMap((g) => g.items.map((d) => d.id)), ["b"]);
  assert.deepEqual(groupDomains(items, profiles, { q: "", profile: "all", status: "connecting", lang: "zh" }).groups.flatMap((g) => g.items.map((d) => d.id)), ["c"]);
  // 筛到一个档案时不出组标题；只有一个档案时也不分组
  assert.equal(groupDomains(items, profiles, { q: "", profile: "p_uk", status: "all", lang: "zh" }).showHeaders, false);
  assert.equal(groupDomains(items.slice(0, 2), profiles, { q: "", profile: "all", status: "all", lang: "zh" }).showHeaders, false);
});

test("record checks, cert phase and host meta", () => {
  const records = [
    { type: "TXT" as const, name: "_kumi-verify.lp.brand.com", hostLabel: "_kumi-verify.lp", value: "kumi-verify=abc", purpose: "verify" as const },
    { type: "CNAME" as const, name: "lp.brand.com", hostLabel: "lp", value: "domains.kumi-apps.io", purpose: "cname" as const },
  ];
  const view = (over: Partial<DomainView>): Pick<DomainView, "status" | "check" | "ownershipAt" | "records"> => ({ status: "dns_pending", check: { at: null, code: null, detail: null }, ownershipAt: null, records, ...over });
  assert.equal(recordChecks(view({})).TXT.label, "还没检测");
  const wrong = recordChecks(view({ check: { at: 1, code: "CNAME_WRONG_TARGET", detail: { ownership: "found", cname: "wrong_target", cnameValue: "pageserver.ptengine.com", a: [] } } }));
  assert.equal(wrong.TXT.label, "已检测到");
  assert.equal(wrong.CNAME.label, "指向了别处");
  assert.match(wrong.CNAME.note ?? "", /pageserver\.ptengine\.com.*domains\.kumi-apps\.io/);
  assert.equal(recordChecks(view({ check: { at: 1, code: null, detail: { ownership: "mismatch", cname: "a_record", cnameValue: null, a: ["1.2.3.4"] } } })).TXT.label, "值不一致");
  assert.equal(recordChecks(view({ status: "active", check: { at: 1, code: null, detail: null }, ownershipAt: 1 })).CNAME.label, "已检测到");
  assert.equal(certPhase({ status: "issuing", check: { at: 1, code: null, detail: null } }), "issuing");
  assert.equal(certPhase({ status: "active", check: { at: 1, code: null, detail: null } }), "ready");
  assert.equal(certPhase({ status: "attention", check: { at: 1, code: "CAA_BLOCKED", detail: null } }), "caa");
  // 进度：CNAME 被改走卡在「指向 Kumi」，证书问题卡在「签发证书」
  assert.deepEqual(setupSteps({ status: "attention", ownershipAt: 1, check: { at: 1, code: "CNAME_WRONG_TARGET", detail: null } }), { done: 1, failed: true });
  assert.deepEqual(setupSteps({ status: "attention", ownershipAt: 1, check: { at: 1, code: "SSL_FAILED", detail: null } }), { done: 2, failed: true });
  assert.equal(certPhase({ status: "attention", check: { at: 1, code: "SSL_FAILED", detail: null } }), "failed");
  assert.equal(certPhase({ status: "attention", check: { at: 1, code: "CNAME_NOT_FOUND", detail: null } }), null);
  assert.equal(certPhase({ status: "dns_pending", check: { at: null, code: null, detail: null } }), null);
  const fmt = { day: () => "11-02", ago: () => "2 分钟前", time: () => "08:12" };
  const now = 10 * 86_400_000;
  assert.equal(hostMeta({ status: "active", activeAt: 1, createdAt: 1, checkAt: 1, expiresAt: null }, fmt, now), "11-02 起可用");
  assert.equal(hostMeta({ status: "dns_pending", activeAt: null, createdAt: 1, checkAt: null, expiresAt: now + 6 * 86_400_000 }, fmt, now), "2 分钟前添加 · 还剩 6 天");
  assert.equal(hostMeta({ status: "attention", activeAt: 1, createdAt: 1, checkAt: 2, expiresAt: null }, fmt, now), "最近检测 08:12");
});

test("issuing waiting for CNAME and significant view changes", () => {
  const wrong = statusCopy(item({ status: "issuing", nextAction: "wait", lastCheckCode: "CNAME_WRONG_TARGET", checkDetail: { ownership: "found", cname: "wrong_target", cnameValue: "x.example", a: [] } }));
  assert.equal(wrong.label, "等待 CNAME");
  assert.equal(wrong.action?.label, "怎么解除");
  assert.equal(statusCopy(item({ status: "issuing", nextAction: "wait", checkDetail: { ownership: "found", cname: "missing", cnameValue: null, a: [] } })).label, "等待 CNAME");
  assert.equal(statusCopy(item({ status: "issuing", nextAction: "wait", checkDetail: { ownership: "found", cname: "ok", cnameValue: null, a: [] } })).label, "证书签发中");
  const v = { status: "dns_pending" as const, check: { at: 1, code: "OWNERSHIP_NOT_FOUND" as const, detail: null }, ptengineReg: "covered" as const, profile: { id: "p", name: "x" } };
  assert.equal(viewChanged(v, { ...v, check: { ...v.check, at: 2 } }), false, "只是又检测了一次（时间变了）不算");
  assert.equal(viewChanged(v, { ...v, status: "issuing" }), true);
  assert.equal(viewChanged(v, { ...v, check: { ...v.check, code: null } }), true);
  assert.equal(viewChanged(v, { ...v, profile: null }), true);
});

test("add dialog: only the footer primary button submits the domain form", () => {
  // <Button> 默认 type="button"（全仓约束见 tests/form-buttons.test.ts）；「先导入档案」「重试」不会把域名提交出去。
  // 底栏主按钮两种（添加 / 已存在时「打开它的接入指引」）互斥，都是表单的提交按钮：回车与点它一致
  const src = readFileSync(new URL("../src/features/domains/AddDomainDialog.tsx", import.meta.url), "utf8");
  const submits = [...src.matchAll(/<Button\b[^>]*type="submit"[^>]*>/g)].map((m) => m[0]);
  assert.equal(submits.length, 2);
  for (const s of submits) assert.match(s, /form="add-domain-form"/);
  assert.ok(submits.some((s) => s.includes("data-add-domain-submit")) && submits.some((s) => s.includes("data-add-domain-open-existing")));
  assert.match(src, /if \(existing\) void openExisting\(existing\.id\);\s*else void submit\(\);/);
});

test("help anchors by reason code exist on the help page in all three languages", () => {
  const cases: [Partial<DomainListItem>, string | null][] = [
    [{ status: "attention", lastCheckCode: "CNAME_WRONG_TARGET", nextAction: "fix_dns" }, "cname-wrong-target"],
    [{ status: "attention", lastCheckCode: "CNAME_NOT_FOUND", nextAction: "fix_dns" }, "cname-wrong-target"],
    [{ status: "attention", lastCheckCode: "HOSTNAME_TAKEN_EXTERNAL", nextAction: "fix_dns" }, "cname-wrong-target"],
    [{ lastCheckCode: "HOSTNAME_TAKEN_KUMI", nextAction: "resolve_conflict" }, "hostname-taken"],
    [{ lastCheckCode: "HOSTNAME_REJECTED", nextAction: "resolve_conflict" }, "hostname-rejected"],
    [{ status: "attention", lastCheckCode: "SSL_FAILED", nextAction: "reissue" }, "cert-failed"],
    [{ status: "attention", lastCheckCode: "CAA_BLOCKED", nextAction: "reissue" }, "caa-blocked"],
    [{ status: "attention", lastCheckCode: "SSL_EXPIRED", nextAction: "reissue" }, "cert-expired"],
    [{ status: "attention", lastCheckCode: "OWNERSHIP_MISMATCH", nextAction: "set_dns" }, "ownership"],
    [{ status: "attention", lastCheckCode: "HOSTNAME_BLOCKED", nextAction: "contact_support" }, "hostname-blocked"],
    [{ status: "expired", nextAction: "restart" }, "expired"],
    [{ lastCheckCode: "CF_UNAVAILABLE" }, null],
    [{}, null],
  ];
  for (const [over, want] of cases) assert.equal(helpAnchorOf(item(over)), want, JSON.stringify(over));
  for (const lang of ["zh", "en", "ja"]) {
    const page = readFileSync(new URL(`../help/src/content/docs/${lang}/troubleshoot/domains.mdx`, import.meta.url), "utf8");
    for (const a of DOMAIN_HELP_ANCHORS) assert.ok(page.includes(`<Anchor id="${a}" />`), `${lang} 缺锚点 ${a}`);
  }
});

test("help links follow the configured help site and UI language; profile trash block parses 409 details", async () => {
  const { helpHref, setHelpBase } = await import("../src/lib/help.ts");
  const { profileDomainsBlock } = await import("../src/features/domains/ProfileTrashDialog.tsx");
  setHelpBase(null);
  assert.equal(helpHref("troubleshoot/domains", "hostname-taken"), null, "没配帮助站时不给链接（退回接入指引）");
  setHelpBase("https://help.example.com/");
  assert.equal(helpHref("troubleshoot/domains", "hostname-taken"), "https://help.example.com/zh/troubleshoot/domains/#hostname-taken");
  setHelpBase("javascript:alert(1)");
  assert.equal(helpHref("troubleshoot/domains"), null);
  setHelpBase(null);
  const err = Object.assign(new Error("x"), { code: "profile_has_domains", details: { domains: [{ id: "d1", name: "lp.brand.com" }, { bad: true }] } });
  assert.deepEqual(profileDomainsBlock(err, { id: "p1", name: "Brand" }), { profile: { id: "p1", name: "Brand" }, domains: [{ id: "d1", name: "lp.brand.com" }] });
  assert.equal(profileDomainsBlock(Object.assign(new Error("y"), { code: "profile_in_use" }), { id: "p1", name: "Brand" }), null);
});
