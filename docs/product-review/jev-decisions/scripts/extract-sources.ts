// 从协调方指定的来源收集真实问法与回答（不读 data/sessions、不读 messages 表）：
//   ~/Downloads/kumi-research/real-tests/r9–r13（rec-*.json：问题、回答、卡片、我替你做的选择；session-*.json：工具调用数、耗时）
//   ~/Downloads/kumi-research/jobs-review/logs/*.log（ASK / ANSWER）
//   scripts/stability/cases.mjs（input / pre）、server/evals/golden/*.json（input）
// 输出 data/sources.json（只含问法、回答与卡片文字，不含会话 id 以外的账号信息）。
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { homedir } from "node:os";

const ROOT = new URL("../../../../", import.meta.url).pathname;
const OUT = new URL("../results/sources.json", import.meta.url).pathname;
const RESEARCH = join(homedir(), "Downloads/kumi-research");

type Q = { text: string; src: string; ms?: number; firstCardMs?: number; toolCalls?: number; turns?: number; fast?: boolean; ungrounded?: number; timeout?: boolean };
type A = { q: string; answer: string; cards: string[]; assumptions: string; src: string };
const questions: Q[] = [];
const answers: A[] = [];

function walk(d: string, f: (p: string) => void) {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) {
      if (!/^(shots|video|ux-shots)$/.test(n)) walk(p, f);
    } else f(p);
  }
}

// real-tests
walk(join(RESEARCH, "real-tests"), (p) => {
  const m = /\/(r\d+)(?:\/(\w+))?\/rec-(\w+)\.json$/.exec(p);
  if (!m) return;
  const x = JSON.parse(readFileSync(p, "utf8"));
  const src = `real-tests/${m[1]}${m[2] ? "/" + m[2] : ""}/${m[3]}`;
  let toolCalls: number | undefined, turns: number | undefined;
  try {
    const s = JSON.parse(readFileSync(p.replace("/rec-", "/session-"), "utf8"));
    const run = (s.runs ?? []).at(-1);
    toolCalls = run?.toolCalls;
    turns = run?.turns;
  } catch {}
  questions.push({ text: x.text, src, ms: x.ms, firstCardMs: x.firstCardMs, toolCalls, turns, fast: !!x.fast?.length, ungrounded: x.ungrounded?.length ?? 0, timeout: !!x.timeout });
  if (x.answer) answers.push({ q: x.text, answer: x.answer, cards: (x.cards ?? []).map((c: { head: string }) => c.head), assumptions: (x.assumptions ?? []).join(" || "), src });
});

// jobs-review 日志
const logs = join(RESEARCH, "jobs-review/logs");
for (const n of readdirSync(logs).filter((n) => n.endsWith(".log"))) {
  const lines = readFileSync(join(logs, n), "utf8").split("\n").filter((l) => !/poll apiRequestContext/.test(l));
  let q: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const ask = /\] ASK \[[^\]]*\] sid=\S+: (.*)$/.exec(lines[i]);
    if (ask) {
      q = ask[1].trim();
      questions.push({ text: q, src: `jobs-review/${n}` });
      continue;
    }
    if (/\] ANSWER:\s*$/.test(lines[i])) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^\[\d\d:\d\d:\d\d/.test(lines[i]); i++) body.push(lines[i]);
      i--;
      const answer = body.join("\n").trim();
      if (answer) answers.push({ q: q ?? "", answer, cards: [], assumptions: "", src: `jobs-review/${n}` });
    }
  }
}

// 稳定性用例与门槛金标
const cases = readFileSync(join(ROOT, "scripts/stability/cases.mjs"), "utf8");
for (const m of cases.matchAll(/\b(input|pre): "((?:[^"\\]|\\.)*)"/g)) questions.push({ text: JSON.parse(`"${m[2]}"`), src: `stability/cases.mjs:${m[1]}` });
const golden = join(ROOT, "server/evals/golden");
for (const n of readdirSync(golden)) {
  const x = JSON.parse(readFileSync(join(golden, n), "utf8"));
  for (const c of x.cases ?? x) if (typeof c.input === "string") questions.push({ text: c.input, src: `golden/${n}:${c.id ?? ""}` });
}

writeFileSync(OUT, JSON.stringify({ questions, answers }, null, 1));
const uniq = new Set(questions.map((q) => q.text));
console.log({ questions: questions.length, unique: uniq.size, answers: answers.length, out: relative(ROOT, OUT) });
