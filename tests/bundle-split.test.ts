/**
 * 前端按路由拆包、译文字典按语言拆分（规模化审查 S-84）：
 * - 前端构建里 shared/i18n/index.ts 的字典换成按需加载的 src/lib/i18nDicts.ts（别的文件引用同名路径不受影响）；
 * - 入口 main.tsx 只装字典再加载应用本体；RouteView 的页面都是 lazy（首页除外）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { kumiLocaleSplit } from "../vite.config.ts";

test("kumiLocaleSplit：只替换 shared/i18n/index.ts 引用的 ./locales/index.ts", () => {
  const p: any = kumiLocaleSplit();
  assert.match(String(p.resolveId("./locales/index.ts", "/repo/shared/i18n/index.ts")), /src\/lib\/i18nDicts\.ts$/);
  assert.equal(p.resolveId("./locales/index.ts", "/repo/tests/x.ts"), null);
  assert.equal(p.resolveId("./other.ts", "/repo/shared/i18n/index.ts"), null);
});

test("入口不静态引用应用本体；页面按路由懒加载（首页随入口）", () => {
  const main = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(main, /from "\.\/app\/App"/);
  assert.match(main, /import\("\.\/boot"\)/);
  const rv = readFileSync(new URL("../src/app/RouteView.tsx", import.meta.url), "utf8");
  for (const p of ["ConversationPage", "AgentEditorPage", "SettingsPage", "EvalsPage", "AssetsPage", "SessionsPage", "OntologyPage", "OntologyDetailPage"]) assert.match(rv, new RegExp(`const ${p} = page\\(\\(\\) => import\\(`), p);
  assert.match(rv, /import \{ HomePage \} from "@\/features\/home\/HomePage"/);
});
