import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SETTINGS_LABEL, resolveSettingsTab, visibleSettingsTabs } from "../src/features/settings/nav.ts";
import {
  BASE_URL,
  canSubmitProvider,
  contextLabel,
  providerDraftFrom,
  providerPills,
  testFailureText,
  testSuccessText,
  toProviderPayload,
  validateProvider,
  withModel,
  withProtocol,
} from "../src/features/settings/providers/providerForm.ts";
import * as providerFormModule from "../src/features/settings/providers/providerForm.ts";
import { ProviderFields } from "../src/features/settings/providers/ProviderFields.tsx";
import { sandboxPayload, validateSandboxForm } from "../src/features/settings/sandboxForm.ts";
import { SandboxFields } from "../src/features/settings/SandboxFields.tsx";

const provider = (data: any = {}, extra: any = {}) =>
  ({ id: "provider_1", kind: "provider", name: "团队默认模型", workspaceId: "w", hasSecret: true, createdAt: 1, updatedAt: 1, data: { protocol: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-5", contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: true, supportsImages: false, maxRetries: 2, ...data }, ...extra }) as any;

test("visibleSettingsTabs / resolveSettingsTab：非所有者只看得到模型连接、用量和数据与存储，访问其他子页回到模型连接（spec §12.1；计费设计 7.2）", () => {
  assert.deepEqual(visibleSettingsTabs("owner"), ["models", "members", "billing", "usage", "api-keys", "sandbox", "publish", "sharing", "audit", "data"]);
  assert.deepEqual(visibleSettingsTabs("editor"), ["models", "usage", "data"]);
  assert.deepEqual(visibleSettingsTabs("viewer"), ["models", "usage", "data"]);
  assert.equal(resolveSettingsTab("billing", "editor"), "models");
  assert.equal(resolveSettingsTab("usage", "member"), "usage");
  assert.equal(resolveSettingsTab("members", "viewer"), "models");
  assert.equal(resolveSettingsTab("audit", "editor"), "models");
  assert.equal(resolveSettingsTab("data", "viewer"), "data");
  assert.equal(resolveSettingsTab("audit", "owner"), "audit");
  assert.equal(SETTINGS_LABEL["api-keys"], "API Key");
});

test("providerPills：协议、API Key 状态、推理模型 / 看图片能力、上下文（spec §12.2 新增后两项；术语标签带悬停说明）", () => {
  assert.deepEqual(providerPills(provider()).map((p) => [p.tone, p.label]), [
    ["neutral", "OpenAI 兼容"],
    ["ok", "API Key 已保存"],
    ["neutral", "推理模型"],
    ["neutral", "128k 上下文"],
  ]);
  assert.deepEqual(providerPills(provider({ protocol: "openrouter", supportsReasoning: false, supportsImages: true, contextWindow: 200000 }, { hasSecret: false })).map((p) => p.label), [
    "OpenRouter",
    "还没填 API Key",
    "能看图片",
    "200k 上下文",
  ]);
  assert.equal(contextLabel(1048576), "1049k 上下文");
  assert.ok(providerPills(provider()).filter((p) => /推理模型|上下文/.test(p.label)).every((p) => p.title), "术语标签有悬停说明");
});

test("withProtocol：只有新建时切换协议会覆盖 Base URL（基线 §6）", () => {
  const d = providerDraftFrom(null);
  assert.equal(d.baseUrl, BASE_URL.openai);
  assert.equal(withProtocol(d, "anthropic", true).baseUrl, "https://api.anthropic.com");
  assert.equal(withProtocol(d, "openrouter", true).baseUrl, "https://openrouter.ai/api/v1");
  assert.equal(withProtocol(providerDraftFrom(provider()), "anthropic", false).baseUrl, "https://api.openai.com/v1");
});

test("withModel：OpenRouter 下精确匹配目录里的 id 时自动填上下文窗口；其他协议或没匹配到不动", () => {
  const catalogue = [{ id: "anthropic/claude-sonnet-4.5", name: "Claude", contextWindow: 200000 }];
  const or = { ...providerDraftFrom(null), protocol: "openrouter" as const };
  assert.equal(withModel(or, "anthropic/claude-sonnet-4.5", catalogue).contextWindow, "200000");
  assert.equal(withModel(or, "anthropic/claude", catalogue).contextWindow, "128000");
  assert.equal(withModel(providerDraftFrom(null), "anthropic/claude-sonnet-4.5", catalogue).contextWindow, "128000");
});

test("validateProvider：与 providerSchema 一致；没有已存密钥时 API Key 必填；清空的数字是错误而不是 0", () => {
  const fresh = providerDraftFrom(null);
  assert.deepEqual(Object.keys(validateProvider(fresh, { hasSecret: false })).sort(), ["model", "name", "secret"]);
  const ok = { ...fresh, name: "默认", model: "gpt-5", secret: "sk" };
  assert.deepEqual(validateProvider(ok, { hasSecret: false }), {});
  assert.deepEqual(validateProvider({ ...ok, secret: "" }, { hasSecret: true }), {});
  assert.equal(validateProvider({ ...ok, contextWindow: "" }, { hasSecret: true }).contextWindow, "请输入 4096 到 2000000 之间的整数");
  assert.equal(validateProvider({ ...ok, contextWindow: "4095" }, { hasSecret: true }).contextWindow, "请输入 4096 到 2000000 之间的整数");
  assert.equal(validateProvider({ ...ok, maxRetries: "6" }, { hasSecret: true }).maxRetries, "请输入 0 到 5 之间的整数");
  assert.equal(validateProvider({ ...ok, inputCost: "0.25" }, { hasSecret: true }).inputCost, undefined);
  assert.equal(validateProvider({ ...ok, baseUrl: "api.openai.com" }, { hasSecret: true }).baseUrl, "Base URL 要以 http:// 或 https:// 开头");
});

test("toProviderPayload：数字转回数字；API Key 留空不发送", () => {
  const body = toProviderPayload({ ...providerDraftFrom(provider()), inputCost: "0.25" });
  assert.equal(body.data.contextWindow, 128000);
  assert.equal(body.data.inputCost, 0.25);
  assert.equal("secret" in body, false);
  assert.equal(toProviderPayload({ ...providerDraftFrom(provider()), secret: " sk-new " }).secret, "sk-new");
});

test("canSubmitProvider：没打开（含退场动画）、只读、忙碌中、或已有连接但没有改动时不能提交（补充要求：提交门槛，参考 canSubmitConnection）", () => {
  assert.equal(canSubmitProvider({ deletedElsewhere: false, readOnly: true, busy: false, open: true, hasResource: false, dirty: true }), false);
  assert.equal(canSubmitProvider({ deletedElsewhere: false, readOnly: false, busy: true, open: true, hasResource: false, dirty: true }), false);
  assert.equal(canSubmitProvider({ deletedElsewhere: false, readOnly: false, busy: false, open: true, hasResource: true, dirty: false }), false);
  assert.equal(canSubmitProvider({ deletedElsewhere: false, readOnly: false, busy: false, open: true, hasResource: true, dirty: true }), true);
  assert.equal(canSubmitProvider({ deletedElsewhere: false, readOnly: false, busy: false, open: true, hasResource: false, dirty: false }), true, "新建时没有已存连接，允许提交");
  assert.equal(
    canSubmitProvider({ deletedElsewhere: false, readOnly: false, busy: false, open: false, hasResource: false, dirty: false }),
    false,
    "抽屉已关闭（含退场动画期间）时，哪怕是新建也不能再提交",
  );
  // 终审 I1：这条模型连接在别处被删掉了，抽屉留着草稿，但不能再提交（照记忆抽屉的 canSubmitMemory）
  assert.equal(canSubmitProvider({ deletedElsewhere: true, readOnly: false, busy: false, open: true, hasResource: false, dirty: true }), false);
});

test("测试结果文案：成功只给一句结论，回复原文在抽屉里展开看（走查 K-04）", () => {
  assert.equal(testSuccessText("O".repeat(100)), "连接成功，模型可以正常回答");
  assert.equal(testFailureText("请先保存模型 API Key"), "连接测试失败：请先保存模型 API Key，请检查 Base URL、API Key 与网络连通性");
});

const fields = (over: any = {}) =>
  renderToStaticMarkup(h(ProviderFields, { draft: providerDraftFrom(provider()), errors: {}, onChange() {}, isNew: false, hasSecret: true, readOnly: false, catalogue: [], ...over }));

test("ProviderFields（所有者）：已有密钥时 API Key 可留空；OpenRouter 下有模型目录 datalist", () => {
  assert.match(fields(), /密钥已保存，留空则不变。/);
  const or = fields({ draft: { ...providerDraftFrom(provider()), protocol: "openrouter" }, catalogue: [{ id: "openai/gpt-5", name: "GPT-5", contextWindow: 400000 }] });
  assert.match(or, /<datalist id="openrouter-models"><option value="openai\/gpt-5">GPT-5<\/option><\/datalist>/);
  assert.match(or, /list="openrouter-models"/);
});

test("ProviderFields（只读）：输入框 readOnly，不显示 API Key 输入框，下拉和勾选框带 aria-disabled", () => {
  const html = fields({ readOnly: true });
  assert.match(html, /<input[^>]*id="provider-name"[^>]*readOnly=""/);
  assert.doesNotMatch(html, /id="provider-secret"/);
  assert.match(html, /API Key 已加密保存。/);
  assert.match(html, /role="combobox"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*role="combobox"/);
  const boxes = html.match(/<button[^>]*role="checkbox"[^>]*>/g) ?? [];
  assert.equal(boxes.length, 2, "推理、图片两个能力勾选框");
  for (const box of boxes) assert.match(box, /aria-disabled="true"/);
});

// ---- 第三部分 Task 2：内置目录（protocol builtin）----
const builtinCatalogFixture = [
  { id: "anthropic", name: "Anthropic", models: [{ id: "claude-x", name: "Claude X", api: "anthropic-messages", contextWindow: 1000000, maxTokens: 128000, reasoning: true, input: ["text", "image"], cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 } }] },
  { id: "openai", name: "OpenAI", models: [{ id: "gpt-x", name: "GPT X", api: "openai-responses", contextWindow: 400000, maxTokens: 32000, reasoning: false, input: ["text"], cost: { input: 2, output: 8, cacheRead: 0, cacheWrite: 0 } }] },
];

test("withBuiltinModel：选中目录模型后自动填 model / contextWindow / 价格 / 能力；换 provider 时清空模型", () => {
  const { withBuiltinModel, withProtocol } = providerFormModule;
  const d = withProtocol(providerDraftFrom(null), "builtin", true);
  assert.equal(d.protocol, "builtin");
  assert.equal(d.baseUrl, "", "内置目录不需要 Base URL");
  const picked = withBuiltinModel(d, "anthropic", "claude-x", builtinCatalogFixture as any);
  assert.equal(picked.builtinProvider, "anthropic");
  assert.equal(picked.model, "claude-x");
  assert.equal(picked.contextWindow, "1000000");
  assert.equal(picked.inputCost, "10");
  assert.equal(picked.outputCost, "50");
  assert.equal(picked.supportsReasoning, true);
  assert.equal(picked.supportsImages, true);
  const switched = withBuiltinModel(picked, "openai", "", builtinCatalogFixture as any);
  assert.equal(switched.builtinProvider, "openai");
  assert.equal(switched.model, "", "换 provider 后模型清空");
});

test("validateProvider（builtin）：不校验 Base URL，必须选 provider 与模型；toProviderPayload 带 builtinProvider", () => {
  const { withBuiltinModel, withProtocol } = providerFormModule;
  const d = { ...withProtocol(providerDraftFrom(null), "builtin", true), name: "内置", secret: "k" };
  const errs = validateProvider(d, { hasSecret: false });
  assert.equal(errs.baseUrl, undefined);
  assert.ok(errs.builtinProvider, "没选 provider 要报错");
  const ok = withBuiltinModel(d, "openai", "gpt-x", builtinCatalogFixture as any);
  assert.deepEqual(validateProvider(ok, { hasSecret: false }), {});
  const body = toProviderPayload(ok);
  assert.equal(body.data.protocol, "builtin");
  assert.equal(body.data.builtinProvider, "openai");
  assert.equal(body.data.model, "gpt-x");
  assert.equal(body.data.baseUrl, "");
});

test("ProviderFields（builtin）：显示目录 provider 与模型两个下拉，不显示 Base URL", () => {
  const { withProtocol } = providerFormModule;
  const html = renderToStaticMarkup(
    h(ProviderFields, {
      draft: { ...withProtocol(providerDraftFrom(null), "builtin", true), builtinProvider: "anthropic", model: "claude-x" },
      errors: {},
      onChange() {},
      isNew: true,
      hasSecret: false,
      readOnly: false,
      catalogue: [],
      builtinCatalog: builtinCatalogFixture as any,
    }),
  );
  assert.match(html, /provider-builtin-provider/);
  assert.match(html, /provider-builtin-model/);
  assert.doesNotMatch(html, /id="provider-baseurl"/);
  assert.doesNotMatch(html, /id="provider-model"/, "内置目录下不再有手填模型 ID 的输入框");
});

test("providerPills（builtin）：协议标签写明内置目录里的 provider", () => {
  const pills = providerPills({ id: "p", kind: "provider", name: "x", hasSecret: true, data: { protocol: "builtin", builtinProvider: "anthropic", contextWindow: 1000000 } } as any);
  assert.ok(pills.some((p) => /内置服务商.*anthropic/.test(p.label)));
});

test("sandboxForm：E2B 模式只要 API Key（已存密钥时可留空）；外部模式 URL 必须是 http(s)；payload 只带本模式的字段", () => {
  assert.equal(validateSandboxForm({ mode: "e2b", key: "", url: "", template: "" }, { hasKey: false }), "请填写 E2B API Key");
  assert.equal(validateSandboxForm({ mode: "e2b", key: "", url: "", template: "" }, { hasKey: true }), null);
  assert.equal(validateSandboxForm({ mode: "external", key: "", url: "ftp://x", template: "" }, { hasKey: false }), "URL 要以 http:// 或 https:// 开头；留空表示不使用执行服务");
  assert.equal(validateSandboxForm({ mode: "external", key: "", url: "", template: "" }, { hasKey: false }), null);
  assert.deepEqual(sandboxPayload({ mode: "e2b", key: "k", url: "http://ignored", template: " base " }), { sandboxMode: "e2b", e2bTemplate: "base", sandboxKey: "k" });
  assert.deepEqual(sandboxPayload({ mode: "external", key: "", url: " https://s.example/execute ", template: "x" }), { sandboxMode: "external", sandboxUrl: "https://s.example/execute" });
});

test("SandboxFields：E2B 模式显示 API Key 与模板输入；外部模式显示 URL 与 Token；两个模式都在切换控件里", () => {
  const e2b = renderToStaticMarkup(h(SandboxFields, { form: { mode: "e2b", key: "", url: "", template: "" }, hasKey: false, cloudflareAvailable: false, error: null, onChange: () => {} }));
  assert.match(e2b, /E2B API Key/);
  assert.match(e2b, /E2B 模板/);
  assert.doesNotMatch(e2b, /执行服务地址/);
  const external = renderToStaticMarkup(h(SandboxFields, { form: { mode: "external", key: "", url: "https://s.example/execute", template: "" }, hasKey: true, cloudflareAvailable: false, error: null, onChange: () => {} }));
  assert.match(external, /执行服务地址/);
  assert.match(external, /访问令牌/);
  assert.match(external, /密钥已保存/);
  assert.match(external, /E2B（自带 API Key）/);
  assert.match(external, /自建执行服务/);
});

// ---- Cloudflare 执行服务与应用发布：平台内置，工作空间只选 / 只开关 ----
test("sandboxForm：Cloudflare 模式（平台内置）不需要填写任何字段；payload 只有模式", () => {
  const f = { mode: "cloudflare" as const, key: "", url: "", template: "" };
  assert.equal(validateSandboxForm(f, { hasKey: false }), null);
  assert.deepEqual(sandboxPayload({ ...f, url: "https://ignored/", key: "ignored" }), { sandboxMode: "cloudflare" });
});

test("SandboxFields（K-22）：平台开通了托管执行服务时默认就是它——显示「已开启 · 平台托管」，自带 E2B / 自建收进「高级」；平台没开通时不提托管", () => {
  const off = renderToStaticMarkup(h(SandboxFields, { form: { mode: "e2b", key: "", url: "", template: "" }, hasKey: false, cloudflareAvailable: false, error: null, onChange: () => {} }));
  assert.doesNotMatch(off, /Cloudflare|平台托管/);
  const html = renderToStaticMarkup(h(SandboxFields, { form: { mode: "cloudflare", key: "", url: "", template: "" }, hasKey: false, cloudflareAvailable: true, error: null, onChange: () => {} }));
  assert.match(html, /已开启 · 平台托管的执行环境/);
  assert.match(html, /不用配置/);
  assert.doesNotMatch(html, /容器|Node 22|Python 3/, "不写实现细节");
  assert.match(html, /高级：使用自己的执行服务/);
  assert.doesNotMatch(html, /E2B（自带 API Key）|自建执行服务/, "高级选项默认收起");
  assert.doesNotMatch(html, /桥接 Worker 地址|Token|预览域名|<input|docs\/SANDBOX\.md/);
  // 已经在用自带 E2B / 自建的：高级展开，并能改回平台托管
  const own = renderToStaticMarkup(h(SandboxFields, { form: { mode: "external", key: "", url: "https://s.example/x", template: "" }, hasKey: true, cloudflareAvailable: true, error: null, onChange: () => {} }));
  assert.match(own, /改用平台托管/);
  assert.match(own, /E2B（自带 API Key）/);
  assert.match(own, /自建执行服务/);
  assert.match(own, /执行服务地址/);
});

test("PublishToggle：平台已开通时是一个开关；没开通时说明需要服务端配置，不给开关；不出现任何凭据输入", async () => {
  const { PublishToggle } = await import("../src/features/settings/PublishFields.tsx");
  const on = renderToStaticMarkup(h(PublishToggle, { available: true, enabled: true, busy: false, onChange: () => {} }));
  assert.match(on, /启用应用发布/);
  assert.match(on, /role="switch"/);
  assert.match(on, /aria-checked="true"/);
  assert.doesNotMatch(on, /type="(text|password|url)"|令牌|Account ID/);
  const off = renderToStaticMarkup(h(PublishToggle, { available: false, enabled: false, busy: false, onChange: () => {} }));
  assert.doesNotMatch(off, /role="switch"/);
  assert.match(off, /还没有开通/);
});

test("设置导航：所有者多了「应用发布」，执行服务页改名", () => {
  assert.ok(visibleSettingsTabs("owner").includes("publish"));
  assert.equal(SETTINGS_LABEL.publish, "应用发布");
  assert.equal(SETTINGS_LABEL.sandbox, "执行服务");
  assert.ok(!visibleSettingsTabs("editor").includes("publish"));
});

test("日文评审 C 组：数字千分位显示、公开链接开关的确认说法、改密码表单校验", async () => {
  const { formatNumberText } = await import("../src/features/settings/providers/ProviderFields.tsx");
  assert.equal(formatNumberText("128000"), "128,000");
  assert.equal(formatNumberText("2.5"), "2.5");
  assert.equal(formatNumberText("abc"), "abc", "不是数字时原样显示，交给校验");
  const { publicLinksConfirm } = await import("../src/features/settings/SharingPage.tsx");
  assert.equal(publicLinksConfirm(true, 3).tone, "primary");
  assert.match(publicLinksConfirm(false, 3).description, /现有的 3 个公开链接会立即失效/);
  assert.match(publicLinksConfirm(false, 0).description, /目前没有有效的公开链接/);
  assert.equal(publicLinksConfirm(false, 1).tone, "danger");
  const { validatePassword } = await import("../src/app/AccountDialog.tsx");
  assert.deepEqual(validatePassword({ current: "old-password-1", next: "new-password-2", confirm: "new-password-2" }), {});
  assert.ok(validatePassword({ current: "", next: "short", confirm: "" }).current);
  assert.ok(validatePassword({ current: "x", next: "short", confirm: "short" }).next);
  assert.ok(validatePassword({ current: "x", next: "new-password-2", confirm: "other" }).confirm);
});
