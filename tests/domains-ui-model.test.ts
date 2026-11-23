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
  checkSummary,
  coverageOf,
  needsPolling,
  pendingRows,
  redirectTargets,
  routingErrorField,
  statusInputOf,
  stepNames,
  displayHost,
  groupDomains,
  hasSetupConflict,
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
  validation: "http",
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
  const pending = statusCopy(item({ checkAt: 1, checkDetail: { ownership: "found", cname: "missing", cnameValue: null, a: [] } }));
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
  // 签发中、CNAME 已指向 Kumi 却被别的平台占用（第 1 期验收走查）：红点 +「怎么解除」到帮助站那一节，「需要处理」筛选里算上
  const ext = statusCopy(item({ status: "issuing", lastCheckCode: "HOSTNAME_TAKEN_EXTERNAL", nextAction: "resolve_conflict", checkDetail: { ownership: "found", cname: "ok", cnameValue: "domains.kumi.dev", a: [] } }));
  assert.equal(ext.tone, "err");
  assert.equal(ext.reason, "正在别的平台上使用");
  assert.deepEqual(ext.action, { kind: "guide", label: "怎么解除", help: "hostname-taken-external" });
  const extView = { status: "issuing" as const, ownershipAt: 1, validation: "http" as const, check: { at: 1, code: "HOSTNAME_TAKEN_EXTERNAL" as const, detail: { ownership: "found" as const, cname: "ok" as const, cnameValue: "domains.kumi.dev", a: [] } } };
  assert.deepEqual(setupSteps(extView), { done: 2, failed: true });
  assert.equal(certPhase(extView), null, "有专门的说明块，不再写「签发中」");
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
  assert.deepEqual(rows.map((r) => r.purposeLabel), ["证明所有权", "指向 Kumi"]);
  assert.deepEqual(rows.map((r) => r.afterCert), [false, false]);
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
  // 签发中但被别的平台占用：算「需要处理」，不算「接入中」
  const ext = [...items, item({ id: "e", host: "shop.brand.jp", profileAssetId: "p_jp", status: "issuing", lastCheckCode: "HOSTNAME_TAKEN_EXTERNAL", nextAction: "resolve_conflict" })];
  assert.deepEqual(groupDomains(ext, profiles, { q: "", profile: "all", status: "attention", lang: "zh" }).groups.flatMap((g) => g.items.map((d) => d.id)).sort(), ["b", "e"]);
  assert.ok(!groupDomains(ext, profiles, { q: "", profile: "all", status: "connecting", lang: "zh" }).groups.flatMap((g) => g.items.map((d) => d.id)).includes("e"));
  // 发布页地址区「接入中」那几行用同一个判断：卡在冲突上的不列（等不来已连接）
  assert.equal(hasSetupConflict({ status: "issuing", lastCheckCode: "HOSTNAME_TAKEN_EXTERNAL" }), true);
  assert.equal(hasSetupConflict({ status: "dns_pending", lastCheckCode: "HOSTNAME_TAKEN_KUMI" }), true);
  assert.equal(hasSetupConflict({ status: "dns_pending", lastCheckCode: "OWNERSHIP_NOT_FOUND" }), false);
  assert.equal(hasSetupConflict({ status: "issuing", lastCheckCode: null }), false);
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
  const view = (over: Partial<DomainView>): Pick<DomainView, "status" | "check" | "ownershipAt" | "records" | "validation"> => ({ status: "dns_pending", check: { at: null, code: null, detail: null }, ownershipAt: null, records, validation: "http", ...over });
  assert.equal(recordChecks(view({})).verify.label, "还没检测");
  const wrong = recordChecks(view({ check: { at: 1, code: "CNAME_WRONG_TARGET", detail: { ownership: "found", cname: "wrong_target", cnameValue: "pageserver.ptengine.com", a: [] } } }));
  assert.equal(wrong.verify.label, "已检测到");
  assert.equal(wrong.cname.label, "指向了别处");
  assert.match(wrong.cname.note ?? "", /pageserver\.ptengine\.com.*domains\.kumi-apps\.io/);
  assert.equal(recordChecks(view({ check: { at: 1, code: null, detail: { ownership: "mismatch", cname: "a_record", cnameValue: null, a: ["1.2.3.4"] } } })).verify.label, "值不一致");
  assert.equal(recordChecks(view({ status: "active", check: { at: 1, code: null, detail: null }, ownershipAt: 1 })).cname.label, "已检测到");
  assert.equal(certPhase({ status: "issuing", check: { at: 1, code: null, detail: null } }), "issuing");
  assert.equal(certPhase({ status: "active", check: { at: 1, code: null, detail: null } }), "ready");
  assert.equal(certPhase({ status: "attention", check: { at: 1, code: "CAA_BLOCKED", detail: null } }), "caa");
  // 进度：CNAME 被改走卡在「指向 Kumi」，证书问题卡在「签发证书」
  assert.deepEqual(setupSteps({ status: "attention", validation: "http", ownershipAt: 1, check: { at: 1, code: "CNAME_WRONG_TARGET", detail: null } }), { done: 1, failed: true });
  assert.deepEqual(setupSteps({ status: "attention", validation: "http", ownershipAt: 1, check: { at: 1, code: "SSL_FAILED", detail: null } }), { done: 2, failed: true });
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
    [{ status: "issuing", lastCheckCode: "HOSTNAME_TAKEN_EXTERNAL", nextAction: "resolve_conflict" }, "hostname-taken-external"],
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

test("prevalidation: two-step records, pending placeholders, cert ready and unsupported（C3）", () => {
  const verify = { type: "TXT" as const, name: "_kumi-verify.www.brand.com", hostLabel: "_kumi-verify.www", value: "kumi-verify=abc", purpose: "verify" as const };
  const cname = { type: "CNAME" as const, name: "www.brand.com", hostLabel: "www", value: "domains.kumi-apps.io", purpose: "cname" as const, afterCert: true as const };
  const own = { type: "TXT" as const, name: "_cf-custom-hostname.www.brand.com", hostLabel: "_cf-custom-hostname.www", value: "uuid-1", purpose: "cf_ownership" as const };
  const ssl = { type: "TXT" as const, name: "_acme-challenge.www.brand.com", hostLabel: "_acme-challenge.www", value: "tok-1", purpose: "ssl" as const };
  type V = Pick<DomainView, "status" | "check" | "ownershipAt" | "records" | "validation" | "pendingRecords">;
  const base: V = { status: "dns_pending", check: { at: 1, code: "OWNERSHIP_NOT_FOUND", detail: { ownership: "missing", cname: "wrong_target", cnameValue: "old.shop.example", a: [] } }, ownershipAt: null, records: [verify, cname], validation: "txt", pendingRecords: ["cf_ownership", "ssl"] };

  // 认领前：只有 Kumi 的 TXT 与「证书签好后再切」的 CNAME；两条预验证 TXT 写「验证所有权后给出」
  assert.deepEqual(pendingRows(base).map((r) => [r.purpose, r.label, r.waiting]), [["cf_ownership", "验证所有权后给出", true], ["ssl", "验证所有权后给出", true]]);
  const c0 = recordChecks(base);
  assert.equal(c0.cname.label, "证书签好后再切", "预验证时 CNAME 指向别处是正常的，不报「指向了别处」");
  assert.equal(c0.cname.tone, "neutral");
  assert.deepEqual(copyCells(base.records).map((r) => r.afterCert), [false, true]);
  assert.deepEqual(stepNames("txt"), ["证明所有权", "签发证书", "切换 CNAME"]);
  assert.deepEqual(setupSteps(base), { done: 0, failed: false });
  // 列表：预验证时不说「CNAME 指向了别处」，提醒先别改
  assert.equal(checkSummary(base.check.detail, "txt"), "TXT 还没检测到 · 网站照常访问，先别改 CNAME");
  assert.equal(statusCopy(item({ checkAt: 1, validation: "txt", lastCheckCode: "OWNERSHIP_NOT_FOUND", checkDetail: base.check.detail })).hint, "TXT 还没检测到 · 网站照常访问，先别改 CNAME");
  // 还没检测过（只有添加前看到的 DNS）：列表不出逐条摘要，记录表一律「还没检测」
  assert.equal(statusCopy(item({ checkAt: null, validation: "txt", checkDetail: base.check.detail })).hint, "Kumi 会自动检测");
  assert.equal(recordChecks({ ...base, status: "dns_pending", check: { at: null, code: null, detail: { ownership: "mismatch", cname: "wrong_target", cnameValue: "x", a: [] } }, validation: "http" }).verify.label, "还没检测");
  // 检测服务暂时不通：预验证签发中也先说这个
  const busy = statusCopy(item({ status: "issuing", validation: "txt", lastCheckCode: "CF_UNAVAILABLE", nextAction: "wait" }));
  assert.equal(busy.hint, "检测服务暂时不通，Kumi 会自动重试");
  assert.equal(busy.label, "证书签发中");

  // 认领后：主机名的 TXT 出现，证书的 TXT「生成中」
  const claimed: V = { ...base, status: "issuing", ownershipAt: 2, check: { ...base.check, code: "CF_OWNERSHIP_PENDING" }, records: [verify, own, cname], pendingRecords: ["ssl"] };
  assert.deepEqual(pendingRows(claimed).map((r) => [r.purpose, r.label]), [["ssl", "生成中"]]);
  const c1 = recordChecks(claimed);
  assert.equal(c1.verify.label, "已检测到");
  assert.equal(c1.cf_ownership.label, "还没检测到");
  assert.equal(c1.ssl.label, "等上一条通过");
  assert.deepEqual(setupSteps(claimed), { done: 1, failed: false });
  assert.equal(certPhase(claimed), null, "预验证等 TXT 时不说「证书签发中，https 可能报错」");
  const issuingCopy = statusCopy(item({ status: "issuing", validation: "txt", lastCheckCode: "CF_OWNERSHIP_PENDING", nextAction: "set_dns", checkDetail: base.check.detail }));
  assert.equal(issuingCopy.label, "等待 TXT 验证");
  assert.equal(issuingCopy.action?.help, "prevalidation");
  // 主机名的 TXT 通过、证书的 TXT 还没
  const sslWait = recordChecks({ ...claimed, check: { ...claimed.check, code: "SSL_TXT_PENDING" }, records: [verify, own, ssl, cname] });
  assert.equal(sslWait.cf_ownership.label, "已检测到");
  assert.equal(sslWait.ssl.label, "还没检测到");

  // 证书已签好：CNAME「现在切换」，进度到第 3 步；列表与指引都轮询（等客户切过来）
  const ready: V = { ...claimed, status: "cert_ready", check: { ...claimed.check, code: "CNAME_SWITCH_PENDING" }, records: [verify, own, ssl, cname], pendingRecords: [] };
  const c2 = recordChecks(ready);
  assert.equal(c2.cname.label, "现在切换");
  assert.equal(c2.cf_ownership.label, "已检测到");
  assert.equal(c2.ssl.label, "已检测到");
  assert.deepEqual(setupSteps(ready), { done: 2, failed: false });
  assert.equal(needsPolling([{ status: "cert_ready" }]), true);
  const readyCopy = statusCopy(item({ status: "cert_ready", validation: "txt", lastCheckCode: "CNAME_SWITCH_PENDING", nextAction: "switch_cname" }));
  assert.equal(readyCopy.label, "证书已就绪，待切换 CNAME");
  assert.match(readyCopy.hint ?? "", /不会中断访问/);
  assert.equal(groupDomains([item({ status: "cert_ready", nextAction: "switch_cname" })], [], { q: "", profile: "all", status: "connecting", lang: "zh" }).shown, 1, "证书已就绪算「接入中」");
  // 切过去之后
  assert.equal(recordChecks({ ...ready, status: "active", check: { at: 3, code: null, detail: { ownership: "found", cname: "ok", cnameValue: null, a: [] } } }).cname.label, "已检测到");

  // 不能预验证（客户自己的 DNS 区）：已改成直接切 CNAME（http），列表与指引都引导直接切
  const unsupported = statusCopy(item({ status: "issuing", validation: "http", lastCheckCode: "PREVALIDATION_UNSUPPORTED", nextAction: "set_dns", checkDetail: base.check.detail }));
  assert.equal(unsupported.label, "等待 CNAME");
  assert.equal(unsupported.tone, "warn");
  assert.match(unsupported.hint ?? "", /直接把 CNAME 切到 Kumi/);
  assert.doesNotMatch(unsupported.hint ?? "", /预验证/, "用户可见处统一说「提前签发证书」");
  assert.equal(unsupported.action?.help, "prevalidation-unsupported");
  assert.equal(certPhase({ status: "issuing", check: { at: 1, code: "PREVALIDATION_UNSUPPORTED", detail: null } }), null);
  assert.deepEqual(setupSteps({ status: "issuing", validation: "http", ownershipAt: 1, check: { at: 1, code: "PREVALIDATION_UNSUPPORTED", detail: base.check.detail } }), { done: 1, failed: false });
  // 子域名上查到 A 记录：是原来的网站，要换成 CNAME（根域名才说「CNAME 拉平」）
  const aRec = { status: "issuing" as const, check: { at: 1, code: "PREVALIDATION_UNSUPPORTED" as const, detail: { ownership: "found" as const, cname: "a_record" as const, cnameValue: null, a: ["203.0.113.10"] } }, ownershipAt: 1, records: [verify, { ...cname, afterCert: undefined }], validation: "http" as const };
  assert.match(recordChecks({ ...aRec, isApex: false }).cname.note ?? "", /203\.0\.113\.10.*换成上面这条 CNAME/);
  assert.match(recordChecks({ ...aRec, isApex: true }).cname.note ?? "", /CNAME 拉平/);
  // http 方式没有占位行
  assert.deepEqual(pendingRows({ pendingRecords: [], ownershipAt: null }), []);
});

test("redirect targets, routing errors and redirecting status（C2 / C4）", () => {
  const list = [
    item({ id: "d_apex", host: "brand.com", unicode: "brand.com", status: "active" }),
    item({ id: "d_www", host: "www.brand.com", unicode: "www.brand.com", status: "active" }),
    item({ id: "d_go", host: "go.brand.com", unicode: "go.brand.com", status: "active", redirectHost: "brand.com" }),
    item({ id: "d_new", host: "new.brand.com", unicode: "new.brand.com", status: "issuing" }),
    item({ id: "d_ready", host: "old.brand.com", unicode: "old.brand.com", status: "cert_ready" }),
  ];
  // 只能选：别的、已连接、自己不再跳转的
  assert.deepEqual(redirectTargets(list, "d_www").map((o) => o.host), ["brand.com"]);
  assert.deepEqual(redirectTargets(list, "d_apex").map((o) => o.host), ["www.brand.com"]);
  assert.deepEqual(redirectTargets([list[0]], "d_apex"), []);
  // 错误码就地写在哪一行
  assert.equal(routingErrorField("domain_redirect_chain"), "redirect");
  assert.equal(routingErrorField("domain_redirected_here"), "redirect");
  assert.equal(routingErrorField("domain_has_pages"), "redirect");
  assert.equal(routingErrorField("domain_not_found_page_invalid"), "notFound");
  assert.equal(routingErrorField("domain_redirects"), "notFound");
  assert.equal(routingErrorField("forbidden"), null);
  // 列表：跳转中的域名写「跳转到 …」
  assert.equal(statusCopy(list[2]).hint, "跳转到 brand.com");
  assert.equal(statusCopy(list[2]).label, "已连接");
  // 详情 → 状态输入带上跳转与验证方式
  const input = statusInputOf({ status: "active", check: { at: 1, code: null, detail: null }, nextAction: "redirecting", profile: null, redirectHost: "brand.com", validation: "txt" });
  assert.equal(input.redirectHost, "brand.com");
  assert.equal(input.validation, "txt");
  assert.equal(input.profileAssetId, null);
});
