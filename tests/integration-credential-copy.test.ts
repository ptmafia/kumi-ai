// 集成抽屉的凭据说明按集成实际的读写范围写（走查 8：只读的 Meta 集成写着「用这个账号读写数据」）。
import test from "node:test";
import assert from "node:assert/strict";
import { credentialUseLine, readOnlyHint } from "../src/features/connections/integrations/model.ts";

const read = { name: "list_ad_accounts", effect: "read" } as never;
const write = { name: "update_budget", effect: "write" } as never;

test("只读集成写「读取」并提示只给读权限；有写动作写「读写」", () => {
  assert.equal(credentialUseLine([read]), "所有成员的 Agent 和应用都用这个账号读取数据（这个集成只读，不会改平台上的东西）。");
  assert.equal(credentialUseLine([read, write]), "所有成员的 Agent 和应用都用这个账号读写数据。");
  assert.equal(credentialUseLine([]), "所有成员的 Agent 和应用都用这个账号调用这个集成。");
  assert.equal(readOnlyHint([read]), "这个集成只读：生成令牌时给只读权限就够了。");
  assert.equal(readOnlyHint([read, write]), null);
  assert.equal(readOnlyHint([]), null);
});
