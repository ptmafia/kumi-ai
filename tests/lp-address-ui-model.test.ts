// 发布页「地址」行的纯函数（src/features/landing-pages/publish/addressModel.ts；计划 2026-11-22-ptengine-native Task 8）：
// 域名下拉分组（可用 / 接入中）、路径的实时规范化与报错、换地址时旧地址怎么处理（按旧地址是哪一种）、企划交接后的默认域名。
import test from "node:test";
import assert from "node:assert/strict";
import { addressPicker, oldAddressCopy, PATH_ERROR, pathHolder, pathPreview, planDefaultDomain, slugCoolingCopy } from "../src/features/landing-pages/publish/addressModel.ts";
import type { DomainListItem } from "../shared/domains/api.ts";
import { HTTPS_EDGE } from "../shared/domains/path.ts";

const item = (over: Partial<DomainListItem>): DomainListItem => ({
  redirectHost: null,
  validation: "http",
  id: "domain_x",
  host: "lp.brand.co.uk",
  unicode: "lp.brand.co.uk",
  status: "active",
  profileAssetId: "p_uk",
  ptengineReg: "covered",
  lastCheckCode: null,
  activeAt: 1,
  pages: 0,
  permission: "edit",
  createdAt: 1,
  checkAt: 1,
  checkDetail: null,
  nextAction: "publish",
  expiresAt: null,
  ...over,
});

test("address picker groups usable and pending", () => {
  const items = [
    item({ id: "domain_b", host: "offer.brandstore.com", unicode: "offer.brandstore.com" }),
    item({ id: "domain_a", host: "lp.brand.co.uk" }),
    item({ id: "domain_p", host: "campaign.brand.co.uk", unicode: "campaign.brand.co.uk", status: "dns_pending", nextAction: "set_dns", activeAt: null }),
    item({ id: "domain_i", host: "spring.brand.co.uk", unicode: "spring.brand.co.uk", status: "issuing", nextAction: "wait", activeAt: null }),
    item({ id: "domain_e", host: "old.brand.co.uk", unicode: "old.brand.co.uk", status: "expired", nextAction: "restart" }),
    item({ id: "domain_t", host: "go.brand.co.uk", unicode: "go.brand.co.uk", status: "attention", lastCheckCode: "CNAME_NOT_FOUND", nextAction: "fix_dns" }),
    item({ id: "domain_k", host: "xn--fsq.brand.jp", unicode: "例.brand.jp", status: "attention", lastCheckCode: "HOSTNAME_BLOCKED", nextAction: "contact_support" }),
  ];
  const g = addressPicker(items, null);
  // 可用的按显示名排序；接入中的置灰带状态；已过期的不列
  assert.deepEqual(g.usable.map((o) => o.id), ["domain_a", "domain_b"]);
  assert.deepEqual(g.pending.map((o) => o.id).sort(), ["domain_i", "domain_k", "domain_p", "domain_t"]);
  assert.ok(g.usable.every((o) => o.usable) && g.pending.every((o) => !o.usable));
  assert.equal(g.pending.find((o) => o.id === "domain_p")!.status, "等待 DNS 设置");
  assert.ok(![...g.usable, ...g.pending].some((o) => o.id === "domain_e"), "已过期的不列");
  // 显示名：IDN 显示 Unicode（非同形字混写）
  assert.equal(g.pending.find((o) => o.id === "domain_k")!.label, "例.brand.jp");
  // 页面现在就在这个「需要处理」的域名上：同址重发放行，算可用；被封禁的除外
  const cur = addressPicker(items, "domain_t");
  assert.ok(cur.usable.some((o) => o.id === "domain_t"));
  assert.ok(!addressPicker(items, "domain_k").usable.some((o) => o.id === "domain_k"));
  // 企划交接：企划引用的档案下只有一个可用域名时默认选它；两个或没有时不预选；接入中的不算
  assert.equal(planDefaultDomain(items, ["p_jp"]), null);
  assert.equal(planDefaultDomain([items[0], items[2]], ["p_uk"])!.id, "domain_b");
  assert.equal(planDefaultDomain(items, ["p_uk"]), null, "同一档案下两个可用域名：不猜");
  assert.equal(planDefaultDomain(items, []), null);
});

test("path preview and errors", () => {
  // 规范化：补开头的 /、合并重复的 /、去掉结尾的 /；写法和规范化后不同时提示「会保存为」
  const a = pathPreview("lp.brand.co.uk", "Spring//trial/", HTTPS_EDGE);
  assert.deepEqual({ path: a.path, url: a.url, normalized: a.normalized, error: a.error, root: a.root }, { path: "/Spring/trial", url: "https://lp.brand.co.uk/Spring/trial/", normalized: true, error: null, root: false });
  const b = pathPreview("lp.brand.co.uk", "trial", HTTPS_EDGE);
  assert.equal(b.normalized, false, "只是没写开头的 / 不算");
  assert.equal(b.url, "https://lp.brand.co.uk/trial/");
  // 留空 = 根路径
  const r = pathPreview("lp.brand.co.uk", "  ", HTTPS_EDGE);
  assert.deepEqual([r.path, r.url, r.root, r.normalized], ["/", "https://lp.brand.co.uk/", true, false]);
  // 本地云：完整地址用本地边缘的协议与端口（GET /api/domains 的 edge），不写死 https
  assert.equal(pathPreview("lp.brand.localhost", "spring", { protocol: "http:", port: "8858" }).url, "http://lp.brand.localhost:8858/spring/");
  // 非法字符、保留首段、太长
  assert.equal(pathPreview("lp.brand.co.uk", "春のセール", HTTPS_EDGE).error, "invalid");
  assert.equal(pathPreview("lp.brand.co.uk", "__kumi/x", HTTPS_EDGE).error, "reserved");
  assert.equal(pathPreview("lp.brand.co.uk", ".well-known/acme", HTTPS_EDGE).error, "reserved");
  assert.equal(pathPreview("lp.brand.co.uk", "a".repeat(300), HTTPS_EDGE).error, "too_long");
  assert.equal(PATH_ERROR.invalid(), "路径只能用英文字母、数字、- _ /");
  assert.match(PATH_ERROR.reserved(), /__kumi 和 \.well-known/);
  // 占用：看得到的在线页面（自己不算；根路径存 "/" 或空都认）
  const pages = [
    { id: "lp_1", name: "CICA 试用装 · 旧版", path: "/trial", url: "https://lp.brand.co.uk/trial/" },
    { id: "lp_2", name: "首页", path: "/", url: "https://lp.brand.co.uk/" },
  ];
  assert.equal(pathHolder("/trial", pages, "lp_9")!.name, "CICA 试用装 · 旧版");
  assert.equal(pathHolder("/trial", pages, "lp_1"), null, "自己占着不算");
  assert.equal(pathHolder("/", pages, "lp_9")!.id, "lp_2");
  assert.equal(pathHolder("/summer", pages, "lp_9"), null);
});

test("change address confirm copy by old host", () => {
  const dom = { kind: "domain" as const, url: "https://lp.brand.co.uk/trial/" };
  // Kumi 托管的 /s/ → 客户域名：自动跳转，不危险
  const k = oldAddressCopy({ kind: "kumi", url: "https://kumi.example/s/cica-trial/" }, dom);
  assert.equal(k.breaks, false);
  assert.match(k.text, /^https:\/\/kumi\.example\/s\/cica-trial\/ 自动跳转到新地址/);
  // 应用发布地址 → 客户域名：旧地址 301 到新地址（批次 2 A1），搜索引擎的收录并过去
  const e = oldAddressCopy({ kind: "edge", url: "https://lp-cica.apps.example/" }, dom);
  assert.equal(e.breaks, false);
  assert.match(e.text, /原来的应用发布地址 https:\/\/lp-cica\.apps\.example\/ 自动跳转到新地址/);
  // 客户域名上的旧地址（换域名 / 换路径 / 回到 Kumi 地址）：1 分钟内 404，危险
  for (const to of [{ kind: "domain" as const, url: "https://offer.brandstore.com/" }, { kind: "kumi" as const, url: "https://kumi.example/s/cica-trial/" }]) {
    const d = oldAddressCopy(dom, to);
    assert.equal(d.breaks, true);
    assert.match(d.text, /https:\/\/lp\.brand\.co\.uk\/trial\/ 1 分钟内停止访问（打开是 404）/);
  }
  // Kumi 地址之间改名字：旧地址马上打不开
  const s = oldAddressCopy({ kind: "kumi", url: "https://kumi.example/s/a/" }, { kind: "kumi", url: "https://kumi.example/s/b/" });
  assert.equal(s.breaks, true);
  assert.match(s.text, /马上打不开/);
});

test("redirecting and cert-ready domains are not selectable; slug cooling countdown copy", () => {
  const items = [
    item({ id: "domain_apex", host: "brand.co.uk", unicode: "brand.co.uk" }),
    item({ id: "domain_www", host: "www.brand.co.uk", unicode: "www.brand.co.uk", redirectHost: "brand.co.uk", nextAction: "redirecting" }),
    item({ id: "domain_ready", host: "shop.brand.co.uk", unicode: "shop.brand.co.uk", status: "cert_ready", nextAction: "switch_cname", activeAt: null }),
  ];
  const g = addressPicker(items, null);
  assert.deepEqual(g.usable.map((o) => o.id), ["domain_apex"]);
  // C2：设了跳转的置灰、写跳到哪（发上去会被 lp_domain_redirects 拒）
  const www = g.pending.find((o) => o.id === "domain_www")!;
  assert.equal(www.status, "跳转到 brand.co.uk");
  assert.equal(www.usable, false);
  // 页面原来就在这个域名上也不放行（整域 301，页面打不开）
  assert.ok(!addressPicker(items, "domain_www").usable.some((o) => o.id === "domain_www"));
  // C3：证书已就绪、等切 CNAME 的还不能发
  assert.equal(g.pending.find((o) => o.id === "domain_ready")!.status, "证书已就绪，待切换 CNAME");
  // slug 冷却：按剩余秒数写，到 0 不再提示
  assert.equal(slugCoolingCopy(42), "这个名字刚被别的页面释放，42 秒后可用（各地缓存的旧地址要先过期）");
  assert.equal(slugCoolingCopy(0), null);
});
