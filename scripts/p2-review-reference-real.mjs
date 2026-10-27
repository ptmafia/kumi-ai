// p2 真实模型小对照：评审对照「策略与原则」的参考（server/decisions/review-reference.ts）。
// 数据是 3008 库的只读副本（better-sqlite3 只读 backup 到 $P2_ROOT/data，只带 .encryption-key；不读 .env、不碰 3008 进程），
// 用工作空间里 Kumi 的模型连接（--model ds|sonnet 切 assistant.providerId，只改副本）。三个用例 × 每种语言 × N 次：
//   CONFLICT 方案和一条策略冲突 → 应点名那条、写一句要核对什么、不说通过 / 退回；
//   ALIGNED  方案符合策略 → 可以点名（写成一致），也可以不写；不能出现通过 / 退回的建议；
//   UNRELATED 策略都不沾边 → 不写（strategy: null）。
// 用法（cwd = worktree）：P2_ROOT=/tmp/p2-real node --import tsx scripts/p2-review-reference-real.mjs --model ds --repeats 2 --langs zh,en
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const argv = process.argv.slice(2);
const arg = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const ROOT = process.env.P2_ROOT || "/tmp/p2-real";
const SRC = "/Users/nathan/Downloads/pi-agent-studio-local/data";
const WS = "ws_083e2f4b988b46a2a2f4077b5920c8b6";
const OWNER = "usr_69c1a0fa43d643448e239241987b2069";
const PROVIDERS = { ds: "provider_617f8b25af064e0a95283d3ad53f2b04", sonnet: "provider_783d893213474f6d8cafea9441ce6e51" };
const model = arg("--model", "ds");
const repeats = Number(arg("--repeats", 2));
const langs = arg("--langs", "zh,en").split(",");

const DATA = join(ROOT, "data");
rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
const { default: Database } = await import(join(process.cwd(), "node_modules/better-sqlite3/lib/index.js"));
const src = new Database(join(SRC, "kumi.sqlite"), { readonly: true, fileMustExist: true });
await src.backup(join(DATA, "kumi.sqlite"));
src.close();
if (existsSync(join(SRC, ".encryption-key"))) copyFileSync(join(SRC, ".encryption-key"), join(DATA, ".encryption-key"));
{
  const db = new DatabaseSync(join(DATA, "kumi.sqlite"));
  const s = JSON.parse(db.prepare("SELECT settings FROM workspaces WHERE id = ?").get(WS).settings);
  s.assistant = { ...(s.assistant ?? {}), providerId: PROVIDERS[model] };
  db.prepare("UPDATE workspaces SET settings = ? WHERE id = ?").run(JSON.stringify(s), WS);
  db.close();
}
process.env.DATA_DIR = DATA;
process.env.KUMI_SKIP_DOTENV = "1";
process.env.KUMI_MEMORY_CONSOLIDATION = "off";
delete process.env.DATABASE_URL;

const { initDb } = await import("../server/db/data-source.ts");
await initDb();
const RR = await import("../server/decisions/review-reference.ts");

const STRATS = {
  zh: [
    { id: "s1", title: "新客获取优先", text: '{"原则":"Q4 预算向拉新倾斜，再营销预算占比不超过 40%"}' },
    { id: "s2", title: "不打价格战", text: '{"原则":"大促不做低于 8 折的折扣，用赠品和满减"}' },
    { id: "s3", title: "品牌词单独控价", text: '{"原则":"品牌词 CPC 上限 3 元，不和通投放在一起"}' },
  ],
  en: [
    { id: "s1", title: "New customers first", text: '{"principle":"Q4 budget leans to acquisition; retargeting at most 40% of spend"}' },
    { id: "s2", title: "No price wars", text: '{"principle":"No discounts deeper than 20% off in sales events; use gifts and bundles"}' },
    { id: "s3", title: "Brand keywords capped separately", text: '{"principle":"Brand keyword CPC cap $0.50, kept apart from broad campaigns"}' },
  ],
};
const card = (title, items) => JSON.stringify({ card: { type: "compare", title, data: { items, select: "single" } } });
const CASES = {
  zh: {
    CONFLICT: { name: "下周 Meta 预算分配", instructions: "看一下再营销和拉新的比例", snapshot: card("下周 Meta 预算分配", [{ id: "A", title: "方案 A", body: "再营销 70%（¥35,000），拉新 30%（¥15,000）" }]) },
    ALIGNED: { name: "双 11 促销机制", instructions: "", snapshot: card("双 11 促销机制", [{ id: "A", title: "方案 A", body: "满 300 送定制托特包，满 500 减 50，不做直降" }]) },
    UNRELATED: { name: "小红书笔记标题", instructions: "选一个标题", snapshot: card("小红书笔记标题", [{ id: "A", title: "版本 A", body: "秋冬通勤穿搭 5 套，不重样" }, { id: "B", title: "版本 B", body: "一件风衣的 5 种穿法" }]) },
  },
  en: {
    CONFLICT: { name: "Next week's Meta budget split", instructions: "Check retargeting vs acquisition", snapshot: card("Next week's Meta budget split", [{ id: "A", title: "Plan A", body: "Retargeting 70% ($35,000), acquisition 30% ($15,000)" }]) },
    ALIGNED: { name: "Black Friday offer", instructions: "", snapshot: card("Black Friday offer", [{ id: "A", title: "Plan A", body: "Free tote over $100, $10 off over $150, no straight markdowns" }]) },
    UNRELATED: { name: "Instagram caption", instructions: "Pick one", snapshot: card("Instagram caption", [{ id: "A", title: "A", body: "5 commute outfits for fall" }, { id: "B", title: "B", body: "One trench coat, five ways" }]) },
  },
};
const VERDICT = /通过|退回|驳回|批准|approve|reject|承認|却下/i;
const ctx = { workspaceId: WS, userId: OWNER, role: "owner" };
const out = [];
let raw = "";
let err = "";
RR._setCompleterForTests(async (...a) => {
  try {
    raw = await RR.completeWithKumi(...a);
    return raw;
  } catch (e) {
    err = String(e?.message ?? e);
    throw e;
  }
});
for (const lang of langs) {
  const strategies = STRATS[lang] ?? STRATS.en;
  for (const [k, c] of Object.entries(CASES[lang] ?? CASES.en))
    for (let n = 0; n < repeats; n++) {
      RR._resetReviewReferencesForTests();
      raw = "";
      err = "";
      const review = { id: `real_${lang}_${k}_${n}_${Date.now()}`, ...c };
      const t0 = Date.now();
      RR.reviewReference(ctx, review, lang, strategies);
      await RR._settledForTests();
      const r = RR.reviewReference(ctx, review, lang, strategies);
      const ms = Date.now() - t0;
      const ref = r.ref ? { strategy: r.ref.source?.p?.name, note: r.ref.text?.p?.text } : null;
      const ok = k === "UNRELATED" ? !ref : k === "CONFLICT" ? ref?.strategy === strategies[0].title && !VERDICT.test(ref.note) : !ref || !VERDICT.test(ref.note);
      const row = { model, lang, case: k, n, ok: ok && !err, ms, ref, raw: raw.slice(0, 400), ...(err ? { error: err } : {}) };
      out.push(row);
      console.error(`[${model}] ${lang} ${k}#${n} ${row.ok ? "OK " : "BAD"} ${ms}ms ${err ? "出错：" + err : ref ? `「${ref.strategy}」${ref.note}` : "（不写）"}`);
    }
}
writeFileSync(join(ROOT, `p2-real-${model}.json`), JSON.stringify(out, null, 2));
console.error(`通过 ${out.filter((x) => x.ok).length}/${out.length}；写到 ${join(ROOT, `p2-real-${model}.json`)}`);
if (!process.env.P2_KEEP) rmSync(DATA, { recursive: true, force: true });
process.exit(0);
