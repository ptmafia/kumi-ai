// 演示主线缺陷 6：Meta 账户的 account_currency 是 USD，Kumi 核对样本写成「¥8,614.03」。
// 修：取样结果与指标结果带币种（sample_source 的 currency、compute_metric 的 currency），提示词写明按数据币种写，
// 运行保护对回答里的金额写法与数据币种不符时补一轮重写（复用 grounding 的重写提醒）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { noteComputed, noteCurrencies, currencyMismatch, rowCurrencies, resultCurrencies } = await import("../server/ontology/grounding.ts");
const { currencyReminder } = await import("../shared/run-guard.ts");

test("取样行里的币种列认得出（account_currency / currency / currencyCode）", () => {
  assert.deepEqual(rowCurrencies([{ campaign_id: "1", spend: "12.3", account_currency: "USD" }, { account_currency: "usd" }]), ["USD"]);
  assert.deepEqual(rowCurrencies([{ currencyCode: "JPY" }, { currency: "EUR" }]).sort(), ["EUR", "JPY"]);
  assert.deepEqual(rowCurrencies([{ name: "x" }]), []);
  assert.deepEqual(resultCurrencies({ metric: { name: "spend" }, total: { value: 1 }, currency: "USD" }), ["USD"]);
  assert.deepEqual(resultCurrencies({ totals: [{ value: 1, currency: "USD" }, { value: 2, currency: "JPY" }] }).sort(), ["JPY", "USD"]);
});

test("数据是 USD：回答写 ¥ / 元 要重写；写 $ 或 USD 不提醒；没取过数不核对", () => {
  const run = "run_currency_1";
  assert.equal(currencyMismatch("今天花了 ¥8,614.03", run), null, "没取过数");
  noteCurrencies(run, ["USD"]);
  assert.deepEqual(currencyMismatch("样本核对：花费 ¥8,614.03，ROAS 2.1", run)?.data, ["USD"]);
  assert.ok(currencyMismatch("今天一共花了 8614.03 元", run));
  assert.ok(currencyMismatch("合计约 0.86 万元", run));
  assert.equal(currencyMismatch("今天花了 $8,614.03（Meta 平台口径）", run), null);
  assert.equal(currencyMismatch("今天花了 8,614.03 USD", run), null);
  assert.equal(currencyMismatch("ROAS（平台口径）2.26，比上周高", run), null);
});

test("compute_metric 的结果带币种：JPY 数据写 ¥ 不提醒，写 $ 提醒", () => {
  const run = "run_currency_2";
  noteComputed(run, { metric: { name: "spend", title: "花费" }, total: { value: 120000 }, currency: "JPY", rows: [] });
  assert.equal(currencyMismatch("今天花了 ¥120,000", run), null);
  assert.ok(currencyMismatch("今天花了 $120,000", run));
});

test("提醒按用户的语言写明数据币种；提示词与取样工具接上", () => {
  assert.match(currencyReminder("zh", { data: ["USD"], wrong: ["¥"] }), /USD.*「¥」/);
  assert.match(currencyReminder("en", { data: ["USD"], wrong: ["¥"] }), /in USD/);
  assert.match(currencyReminder("ja", { data: ["USD"], wrong: ["¥"] }), /USD/);
  const kumi = readFileSync(new URL("../server/engine/kumi.ts", import.meta.url), "utf8");
  assert.match(kumi, /金额按数据里的币种写/);
  // 运行保护的币种核对（质量把关管线的一项检查，server/engine/quality/checks/facts.ts）
  const guard = readFileSync(new URL("../server/engine/quality/checks/facts.ts", import.meta.url), "utf8");
  assert.match(guard, /currencyMismatch\(humanText\(x\.answer\), x\.rec\.runId\)/);
  const builder = readFileSync(new URL("../server/ontology/builder-tools.ts", import.meta.url), "utf8");
  assert.match(builder, /noteCurrencies\(t\.runId, currencies\)/);
});
