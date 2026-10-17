// 第十二轮真实复测（main 9eba07f0，kumi-research/real-tests/r12）：q8「周四 2.00 对 1.97（基本持平…）」——上上周四是 2.73，1.97 是上上周二的数，
// r9 上的「提到某一行的数要来自那一行」没拦住（fix/trust-real-r12）。原因不是「基本持平」被当成跨行说法跳过，而是：
//   1. 那一句把七天都列了（周一 … 周日），按整句的标签放行时，1.97 是这句里写到的周二的数，就算对上了；
//   2. 同一个写法（1.97）在一句里出现两次时，只找了第一次出现的分句（周二那一段）。
// 改成：数所在的分句自己写了标签就只按这一分句的标签对；同一写法按第几次出现找分句。夹具 tests/fixtures/trust/r12-sessions.json。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { numberPool, ungroundedNumbers, type PoolEntry } from "../shared/cards/text-grounding.ts";
import { labelHint } from "../shared/cards/label-pairing.ts";

type Step = { id: string; name: string; args: any; text?: string; isError?: boolean; details?: any };
type Session = { user: string; steps: Step[]; flow: ({ text: string } | { call: string })[] };
const R12 = JSON.parse(readFileSync(new URL("./fixtures/trust/r12-sessions.json", import.meta.url), "utf8")) as Record<string, Session>;

function check(q: string) {
  const s = R12[q];
  const entries: PoolEntry[] = [{ role: "user", text: s.user }];
  const out: ReturnType<typeof ungroundedNumbers> = [];
  for (const f of s.flow) {
    if ("call" in f) {
      const st = s.steps.find((x) => x.id === f.call)!;
      if (!st.isError) entries.push({ role: "tool", tool: st.name, text: st.text, details: st.details });
      continue;
    }
    const n = numberPool(entries);
    out.push(...ungroundedNumbers(f.text, n.pool, n.heads, { rows: n.rows ?? [], free: n.free ?? [] }));
  }
  return out;
}

test("r12 q8：一句列了七天、「周四 2.00 对 1.97」里的 1.97 是周二的数——按这一分句的标签（周四）对，算找不到出处；提醒写明周四那一行上上周是 2.73", () => {
  const got = check("q8");
  assert.deepEqual(got.map((x) => x.raw), ["1.97"]);
  const hint = labelHint(got[0].label!, "zh");
  assert.match(hint, /^1\.97 是 9\/29（周二）的数，不是这句话说的那一行：/);
  assert.match(hint, /10\/1（周四） 是 2\.73/);
  assert.doesNotMatch(hint, /周二）\s是/, "该看的行只有周四");
});

test("r12 q8：同一句里「周二 2.37 对 1.97」那一处是对的，不因为周四那处标错而误报成两处；q7 没有配错行", () => {
  const got = check("q8");
  assert.equal(got.length, 1);
  assert.deepEqual(check("q7"), []);
});
