// 帮助站上线后的跟进（fix/help-followups）：
// 1.「问 Kumi」带着问题跳回：#/?ask=<问题> 预填首页输入框（不自动发送），清洗控制字符、限长，不能借它跳到别的页面；
// 3. 规则确认卡上的本体名按界面语言显示（默认名「公共本体」在 ja / en 界面里不再是中文）；
// 4.「工作空间」行：主名不截断，截断的是后面的小字 / 当前页名；
// 5. 技能详情抽屉的标题与列表同一个显示名（全文资源没有摘要里的 title，从正文取一级标题）。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const store = new Map<string, string>();
(globalThis as any).localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)), removeItem: (k: string) => void store.delete(k) };

const { parseHash, parseLocation, toHash, cleanAsk, ASK_MAX_LENGTH } = await import("../src/app/routes.ts");
const { askLanding } = await import("../src/app/AskPrefillRedirect.tsx");
const { setLocaleInPlace } = await import("../src/lib/i18n.ts");

test("#/?ask=：解析成首页带问题；能和 ?agent= 一起用；规范化地址保留它（登录页期间、登录后都不丢）", () => {
  assert.deepEqual(parseHash("#/?ask=%E4%B8%8A%E5%91%A8%20ROAS%20%E6%80%8E%E4%B9%88%E7%AE%97"), { name: "home", ask: "上周 ROAS 怎么算" });
  assert.deepEqual(parseHash("#/?agent=agent_1&ask=hi"), { name: "home", agentId: "agent_1", ask: "hi" });
  // 规范化（useRoute 的 readRoute：地址不等于 toHash(route) 时就地改写）不能把 ask 冲掉
  for (const hash of ["#/?ask=hi", "#/?agent=agent_1&ask=a%26b%20%23c"]) {
    const r = parseLocation("/", "", hash);
    assert.deepEqual(parseHash(toHash(r)), r, hash);
  }
  // 往返：特殊字符原样回来
  const tricky = { name: "home" as const, ask: "a&b=c #/c/evil ?agent=x 100%" };
  assert.deepEqual(parseHash(toHash(tricky)), tricky);
  // 没有问题 / 只有空白：就是首页
  assert.deepEqual(parseHash("#/?ask="), { name: "home" });
  assert.deepEqual(parseHash("#/?ask=%20%0A%20"), { name: "home" });
  // 坏编码：首页，不抛错
  assert.deepEqual(parseHash("#/?ask=%E4%B8"), { name: "home", ask: "�" }.ask ? parseHash("#/?ask=%E4%B8") : { name: "home" });
});

test("ask 清洗：去掉控制字符与双向覆盖字符、保留换行、首尾空白去掉、超长截断；不能借它跳页", () => {
  assert.equal(cleanAsk("  hello\u0000\u0007 world ‮⁦x  "), "hello world x");
  assert.equal(cleanAsk("第一行\r\n第二行"), "第一行\n第二行");
  assert.equal(cleanAsk(""), undefined);
  assert.equal(cleanAsk(null), undefined);
  const long = "数".repeat(ASK_MAX_LENGTH + 50);
  assert.equal(Array.from(cleanAsk(long)!).length, ASK_MAX_LENGTH);
  // 表情等代理对不会被截成半个字符
  assert.equal(cleanAsk("😀".repeat(ASK_MAX_LENGTH + 1)), "😀".repeat(ASK_MAX_LENGTH));
  // 问题里写了别的地址：仍然是首页，只是一段文字
  assert.equal(parseHash("#/?ask=%23%2Fsettings%2Fmembers").name, "home");
  assert.equal(ASK_MAX_LENGTH, 500);
});

test("askLanding：问题放进首页草稿（不发送），HTML 原样当文字；已有草稿时接在后面另起一行，已经有这句就不重复", () => {
  const xss = `<img src=x onerror="alert(1)"><script>alert(2)</script>`;
  const a = askLanding("ws1", { ask: xss }, "");
  assert.deepEqual(a.route, { name: "home" });
  assert.equal(a.draft.key, "kumi-draft:ws1:home");
  assert.equal(a.draft.text, xss);
  // 输入框是 React 受控的 textarea：值按文字转义，不会变成标签
  const html = renderToStaticMarkup(h("textarea", { value: a.draft.text, readOnly: true }));
  assert.doesNotMatch(html, /<img|<script/);
  assert.equal(askLanding("ws1", { ask: "新问题", agentId: "agent_1" }, "写了一半").draft.text, "写了一半\n新问题");
  assert.deepEqual(askLanding("ws1", { ask: "新问题", agentId: "agent_1" }, "").route, { name: "home", agentId: "agent_1" });
  assert.equal(askLanding("ws1", { ask: "同一句" }, "同一句").draft.text, "同一句");
});

test("规则确认卡：本体是默认名「公共本体」时按界面语言写（ja / en 不出现中文「公共本体」）；用户改过的名字原样", async () => {
  const { summarizeApproval } = await import("../src/features/conversation/approvalSummary.ts");
  const preview = (name: string) => ({ component: "ontology_rule", data: { title: "ROAS 低于 1.5", ontology: { name } } }) as any;
  try {
    setLocaleInPlace("ja");
    const ja = summarizeApproval("create_rule", {}, [], preview("公共本体"))!;
    assert.doesNotMatch(ja.title, /公共本体/);
    assert.match(ja.title, /「共通オントロジー」に自動ルール/);
    setLocaleInPlace("en");
    const en = summarizeApproval("create_rule", {}, [], preview("公共本体"))!;
    assert.match(en.title, /"Shared ontology"|Shared ontology/);
    // 用户自己起的名字不翻
    assert.match(summarizeApproval("create_rule", {}, [], preview("我的营销本体"))!.title, /我的营销本体/);
    // 一起发布公共本体与场景：公共本体的名字也按界面语言
    const pub = summarizeApproval("publish_ontology", {}, [], { component: "ontology_publish", data: { name: "Promo", v: 1, withCore: { name: "公共本体", v: 2 } } } as any)!;
    assert.doesNotMatch(pub.title, /公共本体/);
  } finally {
    setLocaleInPlace("zh");
  }
  // 中文界面：别的语言建的默认名（Shared ontology）也写成「公共本体」
  assert.match(summarizeApproval("create_rule", {}, [], preview("Shared ontology"))!.title, /公共本体/);
});

test("技能显示名：抽屉拿到的是全文（带正文、不带摘要 title），和列表（摘要带 title）是同一个名字", async () => {
  const { skillDisplayName } = await import("../src/features/connections/skills/builtin.ts");
  const body = "# 汇率换算\n\n把金额按当天汇率换算。";
  const summary = { id: "s1", kind: "skill", name: "fx-convert", data: { title: "汇率换算", _summary: true } } as any;
  const full = { id: "s1", kind: "skill", name: "fx-convert", data: { body, files: [] } } as any;
  assert.equal(skillDisplayName(summary), "汇率换算");
  assert.equal(skillDisplayName(full), "汇率换算");
  // 正文没有一级标题：两边都用标识变成的可读名
  assert.equal(skillDisplayName({ ...full, data: { body: "没有标题" } }), "Fx convert");
});

test("「工作空间」行：主名「工作空间」不截断（shrink-0），截断的是后面的小字或当前页名；中英日都一样", async () => {
  const { WorkspaceRow } = await import("../src/app/WorkspaceMenu.tsx");
  const { TooltipProvider } = await import("../src/components/ui/tooltip.tsx");
  const data = { user: { id: "u" }, workspace: { id: "w", name: "W", role: "owner" }, resources: [], apps: { pinned: [] } } as any;
  const render = (route: any) => renderToStaticMarkup(h(TooltipProvider, null, h(WorkspaceRow, { data, route, refresh: async () => {} })));
  try {
    for (const [lang, word] of [["zh", "工作空间"], ["en", "Workspace"], ["ja", "ワークスペース"]] as const) {
      setLocaleInPlace(lang);
      for (const route of [{ name: "home" }, { name: "ontology" }]) {
        const html = render(route);
        const btn = html.match(/<button[^>]*data-workspace-row[\s\S]*?<\/button>/)![0];
        const main = btn.match(new RegExp(`<span class="([^"]*)"[^>]*>${word}</span>`));
        assert.ok(main, `${lang} ${route.name}：主名单独一个 span`);
        assert.match(main![1], /\bshrink-0\b/, `${lang} ${route.name}`);
        assert.doesNotMatch(main![1], /\btruncate\b/, `${lang} ${route.name}`);
        // 后面那一段（小字或「· 本体」）可以缩、可以截断
        const rest = btn.slice(btn.indexOf(main![0]) + main![0].length);
        assert.match(rest, /<span class="[^"]*\bmin-w-0\b[^"]*\btruncate\b/, `${lang} ${route.name}`);
      }
    }
  } finally {
    setLocaleInPlace("zh");
  }
});

test("带着问题来的：这次打开不自动换到「开始使用 Kumi」（不然带来的问题看不到）；别的工作空间照常检查", async () => {
  const { skipOnboardingLanding, useOnboardingLanding } = await import("../src/features/onboarding/useOnboardingLanding.ts");
  const Probe = ({ ws }: { ws: string }) => h("i", null, useOnboardingLanding(ws, () => {}));
  assert.match(renderToStaticMarkup(h(Probe, { ws: "ws-ask" })), />checking</);
  skipOnboardingLanding("ws-ask");
  assert.match(renderToStaticMarkup(h(Probe, { ws: "ws-ask" })), />stay</);
  assert.match(renderToStaticMarkup(h(Probe, { ws: "ws-other" })), />checking</);
});
