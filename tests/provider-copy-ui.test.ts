// 模型连接「复制到其他工作空间」的界面逻辑（src/features/settings/providers/copyModel.ts、CopyProviderDialog.tsx）与通知文案
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { copyProviderTone, copyTargets, madeDefaultText, onlySource, parseSourceValue, sourceValue } from "../src/features/settings/providers/copyModel.ts";
import { notificationText, notificationTarget } from "../src/app/notifications.ts";

const ws = (id: string, role: string) => ({ id, name: id, role });

test("「⋯ → 复制到其他工作空间」与「从其他工作空间复制」：只在当前空间是所有者、且还有别的自己是所有者的空间时出现", () => {
  const all = [ws("a", "owner"), ws("b", "owner"), ws("c", "editor")];
  assert.deepEqual(copyTargets(all, ws("a", "owner")).map((w) => w.id), ["b"]);
  assert.deepEqual(copyTargets(all, ws("c", "editor")), []);
  assert.deepEqual(copyTargets([ws("a", "owner")], ws("a", "owner")), []);
  const page = readFileSync(new URL("../src/features/settings/providers/ProvidersPage.tsx", import.meta.url), "utf8");
  assert.match(page, /targets\.length \? \[\{ key: "copy", label: t\("复制到其他工作空间"\)/, "列表行的 ⋯ 按候选显示");
  // Kumi 模型那一行的 ⋯ 只有「设为默认模型」
  const kumiRow = page.slice(page.indexOf("providers.filter(isKumiProvider)"), page.indexOf("providers.filter((p) => !isKumiProvider(p))"));
  assert.ok(!kumiRow.includes("复制到其他工作空间"), "平台托管的 Kumi 模型不给复制");
  const drawer = readFileSync(new URL("../src/features/settings/providers/ProviderDrawer.tsx", import.meta.url), "utf8");
  assert.match(drawer, /existing && !dirty && !deletedElsewhere && copyTargets\.length > 0/, "详情：已保存、没有改动时才有 ⋯");
});

test("来源下拉的值：工作空间 + 连接，能拆回来；只有一个候选时直接选中", () => {
  const v = sourceValue("ws_a", "prv_1");
  assert.deepEqual(parseSourceValue(v), { workspaceId: "ws_a", providerId: "prv_1" });
  assert.equal(parseSourceValue(""), null);
  assert.equal(parseSourceValue("ws_a/"), null);
  const one = [{ workspaceId: "ws_a", workspaceName: "A", providers: [{ id: "p1", name: "x", inUse: true, hasSecret: true }] }];
  assert.equal(onlySource(one), "ws_a/p1");
  assert.equal(onlySource([...one, { workspaceId: "ws_b", workspaceName: "B", providers: [{ id: "p2", name: "y", inUse: false, hasSecret: true }] }]), "");
  assert.equal(onlySource([]), "");
});

test("复制结果：试连通过 / 没通过 / 没测；设为默认的那一句", () => {
  assert.equal(copyProviderTone({ test: { ok: true, message: "" } }), "ok");
  assert.equal(copyProviderTone({ test: { ok: false, message: "" } }), "warn");
  assert.equal(copyProviderTone({ test: { ok: null, message: "" } }), "neutral");
  assert.equal(madeDefaultText({ madeDefault: true, workspaceName: "演示" }), "已设为「演示」的默认模型，Kumi 会用它回答。");
  assert.equal(madeDefaultText({ madeDefault: false, workspaceName: "演示" }), null);
  const dialog = readFileSync(new URL("../src/features/settings/providers/CopyProviderDialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /useState\(true\)/, "「设为默认」默认勾上");
});

test("源空间其他所有者收到的通知：谁、哪个模型连接、复制到哪、带没带 API Key；点开回到模型连接", () => {
  const n = { kind: "provider_copied" as const, actorName: "Nathan", data: { name: "OpenAI", wsName: "演示", credentials: true, assetKind: "provider" } };
  assert.equal(notificationText(n), "Nathan 把模型连接「OpenAI」连同 API Key 复制到了自己管理的工作空间「演示」");
  assert.equal(notificationText({ ...n, data: { ...n.data, credentials: false } }), "Nathan 把模型连接「OpenAI」复制到了自己管理的工作空间「演示」");
  assert.equal(notificationText({ ...n, actorName: "" }), "模型连接「OpenAI」连同 API Key 被复制到了工作空间「演示」");
  assert.deepEqual(notificationTarget({ ...n, assetId: "prv_1", assetAvailable: true }), { name: "settings", tab: "models" });
});
