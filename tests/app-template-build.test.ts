// 应用模板真实构建（稳定性走查 P2-1）：模板的 vite.config.ts 曾把示例工具界面 ui/tool-view.html 一起构建，
// 它的代码用了 kumi.data.user，应用不用工具界面时发布检查也报缺权限。现在只构建 kumi-app.json 里工具声明的 ui.entry。
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { build } from "vite";
import { undeclaredScopesInCode } from "../server/engine/apps/manifest";

const TEMPLATE = resolve(import.meta.dirname, "../server/engine/builtin-skills/app-creator/templates/vite-ts");

function walk(dir: string, root = dir, out: Record<string, Uint8Array> = {}) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, root, out);
    else out[`/${relative(root, p)}`] = readFileSync(p);
  }
  return out;
}

async function buildTemplate(edit: (m: Record<string, unknown>) => void, files: Record<string, string> = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kumi-tpl-")));
  cpSync(TEMPLATE, dir, { recursive: true });
  symlinkSync(resolve(import.meta.dirname, "../node_modules"), join(dir, "node_modules"));
  const manifest = JSON.parse(readFileSync(join(dir, "kumi-app.json"), "utf8"));
  edit(manifest);
  writeFileSync(join(dir, "kumi-app.json"), JSON.stringify(manifest));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  try {
    await build({ root: dir, configFile: join(dir, "vite.config.ts"), logLevel: "silent" });
    return { manifest, files: walk(join(dir, "dist")) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("模板：没有工具声明界面时不打包示例 ui/tool-view.html，发布检查不会因为它要 data.user", { timeout: 120_000 }, async () => {
  // 模拟走查里的情况：权限里没申请 data.user
  const { manifest, files } = await buildTemplate((m) => {
    m.permissions = (m.permissions as string[]).filter((s) => s !== "data.user");
  });
  assert.ok(files["/index.html"], "应用页要在产物里");
  assert.equal(files["/ui/tool-view.html"], undefined, "没声明工具界面就不该打包示例页面");
  assert.ok(!Object.keys(files).some((p) => /tool-view/.test(p)), `产物里不该有工具界面的代码：${Object.keys(files).join(", ")}`);
  // 模板主页本身用 data.user（草稿），所以只该报 data.user 这一项，与工具界面无关
  assert.deepEqual(undeclaredScopesInCode(files, manifest.permissions, manifest), ["data.user"]);
});

test("模板：工具声明了 ui.entry 时自动构建这个页面", { timeout: 120_000 }, async () => {
  const { manifest, files } = await buildTemplate((m) => {
    m.tools = [{ name: "pick", description: "选一项", parameters: { type: "object", properties: {} }, effect: "read", ui: { entry: "/ui/tool-view.html" } }];
  });
  assert.ok(files["/index.html"]);
  assert.ok(files["/ui/tool-view.html"], "声明了的工具界面要在产物里");
  assert.deepEqual(undeclaredScopesInCode(files, manifest.permissions, manifest), []);
});

test("发布检查认得真实 Vite 产物的引用：应用页不用 data.user、只有工具界面用时，按工具是否声明界面决定要不要报", { timeout: 120_000 }, async () => {
  const tool = { name: "pick", description: "选一项", parameters: { type: "object", properties: {} }, effect: "read", ui: { entry: "/ui/tool-view.html" } };
  // 应用页只读用户信息，和工具界面共用 SDK 与样式（会拆出共用 chunk）
  const main = 'import "./kumi-theme.css";\nimport "./style.css";\nimport { kumi } from "./kumi-sdk.js";\nvoid kumi?.user.get().then((u) => (document.title = u.name));\n';
  const { files } = await buildTemplate(
    (m) => {
      m.permissions = ["user.read"];
      m.tools = [tool];
    },
    { "src/main.ts": main },
  );
  assert.ok(files["/ui/tool-view.html"]);
  assert.deepEqual(undeclaredScopesInCode(files, ["user.read"], { entry: "/", tools: [tool] }), ["data.user"], "声明了界面：界面的代码要查到");
  assert.deepEqual(undeclaredScopesInCode(files, ["user.read"], { entry: "/", tools: [] }), [], "没声明界面、应用页也不引用：不算");
});
