// 集成详情「⋯ → 复制到其他工作空间」什么时候出现、复制结果的语气（src/features/connections/integrations/model.ts）
import test from "node:test";
import assert from "node:assert/strict";
import { copyCredentialList, copyResultTone, copyTargets } from "../src/features/connections/integrations/model.ts";
import { notificationText, notificationTarget } from "../src/app/notifications.ts";

const ws = (id: string, role: string) => ({ id, name: id, role });

test("只在当前空间是所有者、且还有别的自己是所有者的空间时给候选", () => {
  const all = [ws("a", "owner"), ws("b", "owner"), ws("c", "editor"), ws("d", "member"), ws("e", "viewer")];
  assert.deepEqual(copyTargets(all, ws("a", "owner")).map((w) => w.id), ["b"]);
  assert.deepEqual(copyTargets(all, ws("c", "editor")), [], "当前空间不是所有者：不显示");
  assert.deepEqual(copyTargets([ws("a", "owner")], ws("a", "owner")), [], "只有一个空间：不显示");
  assert.deepEqual(copyTargets([ws("a", "owner"), ws("c", "editor")], ws("a", "owner")), [], "别的空间都不是所有者：不显示");
});

test("复制结果：试连通过 / 没通过 / 没测", () => {
  assert.equal(copyResultTone({ test: { ok: true, message: "" } }), "ok");
  assert.equal(copyResultTone({ test: { ok: false, message: "" } }), "warn");
  assert.equal(copyResultTone({ test: { ok: null, message: "" } }), "neutral");
});

test("复制对话框列出会带走的工作空间凭据类别；没有就不用勾选确认", () => {
  assert.equal(copyCredentialList({ workspace: { kinds: [], headers: 0 } }), null);
  assert.equal(copyCredentialList({ workspace: { kinds: ["token"], headers: 0 } }), "访问令牌");
  assert.equal(copyCredentialList({ workspace: { kinds: ["client_secret", "headers"], headers: 2 } }), "Client Secret、2 个额外请求头");
  assert.equal(copyCredentialList({ workspace: { kinds: ["api_key", "basic", "aws", "headers"], headers: 1 } }), "API Key、用户名和密码、AWS 访问密钥、1 个额外请求头");
});

test("源空间其他所有者收到的通知：写清谁、哪个集成、复制到哪、带没带凭据；点开回到这个集成", () => {
  const n = { kind: "integration_copied" as const, actorName: "Nathan", data: { name: "Meta", wsName: "演示", credentials: true, assetKind: "integration" } };
  assert.equal(notificationText(n), "Nathan 把系统集成「Meta」连同工作空间凭据复制到了自己管理的工作空间「演示」");
  assert.equal(notificationText({ ...n, data: { ...n.data, credentials: false } }), "Nathan 把系统集成「Meta」复制到了自己管理的工作空间「演示」");
  assert.equal(notificationText({ ...n, actorName: "" }), "系统集成「Meta」连同工作空间凭据被复制到了工作空间「演示」");
  assert.deepEqual(notificationTarget({ ...n, assetId: "int_1", assetAvailable: true }), { name: "connections", tab: "integrations", id: "int_1" });
});
