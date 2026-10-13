// Kumi 发布门槛表跑表脚本（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.3.3）。
// 门槛表定义：server/evals/gate.ts（GATE_ROWS，147 行）。
//
//   node scripts/release-gate.mjs [--only A03,B05] [--category D] [--repeats 3] [--locale zh,en,ja]
//                                  [--skip-real] [--skip-auto] [--skip-walk] [--skip-perf] [--no-pg] [--no-build]
//                                  [--repeat-only 3] [--src <已有快照目录>] [--out <输出目录>] [--max-input 9000000] [--concurrency 4] [--record]
//
// 1. 快照：把 HEAD 导出到 <out>/src（git archive），node_modules 软链到仓库的——门槛跑的是提交，不受工作区里别人未提交的改动影响；
//    然后在快照里 npm run build（生产构建）。
// 2. 自动行：node --test 跑 source 里的测试文件（sqlite + pg），按 TAP 里的测试名判定。
// 3. 走查行：在快照里跑对应走查脚本（浏览器、生产构建），退出码 0 且（有 check 时）输出里有断言标签算过。
// 4. 性能行：scripts/gate/perf.mjs（假模型、sqlite）。
// 5. 真实行：拷 3008 库的数据目录副本（GATE_DATA_SOURCE，默认 /Users/nathan/Downloads/pi-agent-studio-local/data，只读复制）、
//    起假平台、迁移、跑种子 scripts/gate/seed.ts、随机端口起服务，用工作空间默认的模型连接每题跑 --repeats 次（scripts/gate/real.mjs）。
//    登录密码只从环境变量 WALK_PASSWORD 读，不写进任何文件。输入 tokens 到 --max-input 的 90% 时停下，剩下的记「未跑：预算」。
// 6. 报告：<out>/report.{html,md,json}，并复制到 /tmp/kumi-gate/report.{html,md,json}；--record 时在 docs/product-review/release-gates.md 追加一行。
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");


function args() {
  const a = process.argv.slice(2);
  const get = (k) => {
    const i = a.indexOf(k);
    return i >= 0 ? a[i + 1] : undefined;
  };
  const has = (k) => a.includes(k);
  return {
    only: get("--only")?.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean),
    category: get("--category")?.split(",").map((s) => s.trim().toUpperCase()),
    repeats: Number(get("--repeats") ?? process.env.GATE_REPEATS ?? 3),
    locales: get("--locale")?.split(","),
    skipReal: has("--skip-real"),
    skipAuto: has("--skip-auto"),
    skipWalk: has("--skip-walk"),
    skipPerf: has("--skip-perf"),
    noPg: has("--no-pg"),
    noBuild: has("--no-build"),
    src: get("--src"),
    out: get("--out"),
    maxInput: Number(get("--max-input") ?? 9_000_000),
    concurrency: Number(get("--concurrency") ?? 4),
    record: has("--record"),
    merge: get("--merge"),
    repeatOnly: get("--repeat-only") ? Number(get("--repeat-only")) : undefined,
    pgUrl: get("--pg") ?? process.env.GATE_PG_URL ?? "postgres://postgres:postgres@127.0.0.1:5433/kumi_gate1",
    dataSource: process.env.GATE_DATA_SOURCE ?? "/Users/nathan/Downloads/pi-agent-studio-local/data",
  };
}

const log = (...s) => console.error(`[${new Date().toLocaleTimeString("zh-CN", { hour12: false })}]`, ...s);
const sh = (cmd, argv, o = {}) => execFileSync(cmd, argv, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...o });

/** 跑一个子进程，收集输出（不抛错） */
function run(cmd, argv, o = {}) {
  return new Promise((res) => {
    const t0 = Date.now();
    const c = spawn(cmd, argv, { ...o, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    const timer = o.timeoutMs ? setTimeout(() => c.kill("SIGKILL"), o.timeoutMs) : null;
    c.on("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      res({ code, signal, out, ms: Date.now() - t0 });
    });
  });
}

async function pool(items, n, fn) {
  let i = 0;
  const out = new Array(items.length);
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k], k);
    }
  }));
  return out;
}

/** node --test 的 TAP：每个测试（含嵌套）的名字与是否通过 */
export function parseTap(out) {
  const tests = [];
  for (const line of out.split("\n")) {
    const m = /^(\s*)(not ok|ok) \d+ - (.*?)(?:\s+#\s*(SKIP|TODO)\b\s*(.*))?$/.exec(line);
    if (m) tests.push({ name: m[3].trim(), ok: m[2] === "ok", skipped: m[4] === "SKIP", todo: m[4] === "TODO" ? m[5] || "todo" : undefined, depth: m[1].length / 4 });
  }
  return tests;
}

async function freePort() {
  const p = createServer();
  await new Promise((r) => p.listen(0, "127.0.0.1", r));
  const port = p.address().port;
  await new Promise((r) => p.close(r));
  return port;
}

async function main() {
  const A = args();
  const { GATE_ROWS, GATE_CATEGORIES } = await import(join(REPO, "server/evals/gate.ts"));
  const commit = sh("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO }).trim();
  const branch = sh("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: REPO }).trim();
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "").replace(/^(\d{8})/, "$1-");
  const OUT = resolve(A.out ?? `/tmp/kumi-gate/${stamp}-${commit}`);
  mkdirSync(OUT, { recursive: true });
  const startedAt = new Date();
  let typecheck = "没跑（没有构建）";

  // 选行：--only / --category；待功能的行不跑（记「跳过」）
  const selected = GATE_ROWS.filter((r) => (!A.only || A.only.includes(r.id)) && (!A.category || A.category.includes(r.category)));
  const results = new Map(); // id → { parts: [{ kind, pass|null, actual, evidence, reason }] }
  const part = (id, p) => {
    if (!results.has(id)) results.set(id, []);
    results.get(id).push(p);
  };
  const active = selected.filter((r) => r.status !== "pending");
  const sourcesOf = (kind) => active.flatMap((r) => r.source.filter((s) => s.kind === kind).map((s) => ({ row: r, s })));

  // ---- 1. 快照 + 构建
  let SRC = A.src ? resolve(A.src) : join(OUT, "src");
  const needBuild = (!A.skipWalk && sourcesOf("walk").length) || (!A.skipReal && sourcesOf("real").length) || (!A.skipPerf && sourcesOf("perf").length);
  if (!A.src) {
    log("快照 HEAD →", SRC);
    rmSync(SRC, { recursive: true, force: true });
    mkdirSync(SRC, { recursive: true });
    sh("bash", ["-c", `git -C "${REPO}" archive HEAD | tar -x -C "${SRC}"`]);
    symlinkSync(join(REPO, "node_modules"), join(SRC, "node_modules"));
  }
  if (needBuild && !A.noBuild && !existsSync(join(SRC, "dist/server.js"))) {
    // 生产构建 = npm run build 去掉开头的 tsc：类型检查单独跑、结果写进报告环境，不让测试文件的类型错误挡住整次跑表
    log("生产构建（vite + esbuild，同 npm run build）…");
    const env = { ...process.env, KUMI_SKIP_DOTENV: "1" };
    const steps = [
      ["npx", ["vite", "build"]],
      ["npx", ["esbuild", "server/index.ts", "--bundle", "--platform=node", "--format=esm", "--packages=external", "--outfile=dist/server.js"]],
      ["npx", ["esbuild", "server/migrate.ts", "--bundle", "--platform=node", "--format=esm", "--packages=external", "--outfile=dist/migrate.js"]],
    ];
    let logText = "";
    for (const [cmd, argv] of steps) {
      const b = await run(cmd, argv, { cwd: SRC, env });
      logText += `$ ${cmd} ${argv.join(" ")}\n${b.out}\n`;
      if (b.code !== 0) {
        writeFileSync(join(OUT, "build.log"), logText);
        throw new Error("构建失败，见 " + join(OUT, "build.log"));
      }
    }
    writeFileSync(join(OUT, "build.log"), logText);
    const tc = await run("npx", ["tsc", "--noEmit"], { cwd: SRC, env });
    writeFileSync(join(OUT, "tsc.log"), tc.out);
    typecheck = tc.code === 0 ? "通过" : `${(tc.out.match(/error TS/g) ?? []).length} 个错误（见 ${join(OUT, "tsc.log")}）`;
    log("类型检查：" + typecheck);
  }

  // ---- 2. 自动行（测试）
  if (!A.skipAuto) {
    const tests = sourcesOf("test");
    const files = [...new Set(tests.map((t) => t.s.file))];
    log(`自动行：${new Set(tests.map((t) => t.row.id)).size} 行、${files.length} 个测试文件（sqlite${A.noPg ? "" : " + pg"}）`);
    mkdirSync(join(OUT, "tests"), { recursive: true });
    const tapOf = { sqlite: new Map(), pg: new Map() };
    await pool(files, 4, async (f) => {
      const r = await run(process.execPath, ["--import", "tsx", "--test", "--test-reporter=tap", f], { cwd: SRC, env: { ...process.env, KUMI_SKIP_DOTENV: "1" }, timeoutMs: 20 * 60_000 });
      writeFileSync(join(OUT, "tests", f.replace(/\//g, "_") + ".sqlite.tap"), r.out);
      tapOf.sqlite.set(f, { code: r.code, tests: parseTap(r.out) });
      log(`  sqlite ${f}：${r.code === 0 ? "通过" : "失败"}（${Math.round(r.ms / 1000)}s）`);
    });
    if (!A.noPg)
      for (const f of files) {
        const r = await run(process.execPath, ["--import", "tsx", "--test", "--test-reporter=tap", "--test-concurrency=1", f], { cwd: SRC, env: { ...process.env, KUMI_SKIP_DOTENV: "1", TEST_DB: "pg", DB_SMOKE: "1", TEST_PG_URL: A.pgUrl }, timeoutMs: 20 * 60_000 });
        writeFileSync(join(OUT, "tests", f.replace(/\//g, "_") + ".pg.tap"), r.out);
        tapOf.pg.set(f, { code: r.code, tests: parseTap(r.out) });
        log(`  pg ${f}：${r.code === 0 ? "通过" : "失败"}（${Math.round(r.ms / 1000)}s）`);
      }
    for (const { row, s } of tests) {
      const verdicts = [];
      for (const db of A.noPg ? ["sqlite"] : ["sqlite", "pg"]) {
        const t = tapOf[db].get(s.file);
        if (!t) continue;
        if (!s.names?.length) {
          verdicts.push({ db, pass: t.code === 0, detail: t.code === 0 ? "整个文件通过" : `文件失败：${t.tests.filter((x) => !x.ok).map((x) => x.name).slice(0, 3).join("；") || "进程退出码 " + t.code}` });
          continue;
        }
        for (const n of s.names) {
          const hits = t.tests.filter((x) => x.name === n || x.name.includes(n));
          if (!hits.length) verdicts.push({ db, pass: false, detail: `找不到测试「${n}」` });
          // 用例标了 todo：按达标线写好了、产品还没达到（门槛红，原因写在 todo 里）
          else if (hits.some((x) => x.todo)) verdicts.push({ db, pass: false, detail: `「${n}」未达标：${hits.find((x) => x.todo).todo}` });
          else if (hits.every((x) => x.skipped)) verdicts.push({ db, pass: false, detail: `测试「${n}」被跳过` });
          else verdicts.push({ db, pass: hits.every((x) => x.ok), detail: hits.every((x) => x.ok) ? `「${n}」通过` : `「${n}」失败` });
        }
      }
      const bad = verdicts.filter((v) => !v.pass);
      part(row.id, {
        kind: "test",
        pass: verdicts.length ? !bad.length : null,
        actual: bad.length ? bad.map((v) => `${v.db}：${v.detail}`).join("；") : `${s.file}${s.names?.length ? ` · ${s.names.length} 个用例` : ""} 通过（${[...new Set(verdicts.map((v) => v.db))].join(" + ")}）`,
        evidence: `${OUT}/tests/${s.file.replace(/\//g, "_")}.{sqlite,pg}.tap`,
        repro: `node --import tsx --test ${s.names?.length ? `--test-name-pattern="${s.names[0].replace(/"/g, '\\"')}" ` : ""}${s.file}${A.noPg ? "" : `（pg：TEST_DB=pg DB_SMOKE=1 TEST_PG_URL=… --test-concurrency=1）`}`,
      });
    }
  }

  // ---- 3. 走查行（走查脚本只在失败时打印断言；check 是这一行依赖的断言名，写进报告。按「脚本 + 环境变量」各跑一次）
  if (!A.skipWalk) {
    const walks = sourcesOf("walk");
    const keyOf = (s) => s.script + (s.env ? " " + Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join(" ") : "");
    const runs = [...new Map(walks.map((w) => [keyOf(w.s), w.s])).values()];
    log(`走查行：${new Set(walks.map((w) => w.row.id)).size} 行、${runs.length} 次走查`);
    mkdirSync(join(OUT, "walks"), { recursive: true });
    const outOf = new Map();
    for (const s of runs) {
      const k = keyOf(s);
      const file = join(OUT, "walks", k.replace(/[\/ =]/g, "_") + ".log");
      const r = await run(process.execPath, ["--import", "tsx", s.script], { cwd: SRC, env: { ...process.env, KUMI_SKIP_DOTENV: "1", KUMI_SERVER_JS: join(SRC, "dist/server.js"), ...(s.env ?? {}) }, timeoutMs: 40 * 60_000 });
      writeFileSync(file, r.out);
      outOf.set(k, { ...r, file });
      log(`  ${k}：${r.code === 0 ? "通过" : `失败（退出码 ${r.code}${r.signal ? " " + r.signal : ""}）`}（${Math.round(r.ms / 1000)}s）`);
    }
    for (const { row, s } of walks) {
      const r = outOf.get(keyOf(s));
      const repro = `npm run build && ${s.env ? Object.entries(s.env).map(([k, v]) => `${k}=${v} `).join("") : ""}GATE_ROWS=${row.id} node --import tsx ${s.script}`;
      // 门槛走查的逐行结果：输出里 `GATE <行号> PASS|FAIL <说明>`；有这一行的结果就按它判（不受同一脚本里别的行影响）
      const lines = [...r.out.matchAll(new RegExp(`^GATE ${row.id} (PASS|FAIL) ?(.*)$`, "gm"))].map((m) => ({ ok: m[1] === "PASS", text: m[2] }));
      if (lines.length) {
        const bad = lines.filter((l) => !l.ok);
        part(row.id, { kind: "walk", pass: !bad.length, actual: bad.length ? `${s.script}：${bad.map((l) => l.text).join("；").slice(0, 600)}` : `${s.script}：${lines.length} 项检查通过`, evidence: r.file, repro });
        continue;
      }
      const pass = r.code === 0;
      const tail = r.out.trim().split("\n").filter(Boolean).slice(-4).join(" / ").slice(0, 400);
      part(row.id, { kind: "walk", pass, actual: pass ? `${keyOf(s)} 通过${s.check ? `（含断言「${s.check}」）` : ""}` : `${keyOf(s)} 失败：${tail}`, evidence: r.file, repro });
    }
  }

  // ---- 4. 性能行
  if (!A.skipPerf) {
    const perfs = sourcesOf("perf");
    if (perfs.length) {
      log(`性能行：${perfs.map((p) => p.row.id).join("、")}`);
      const { runPerf } = await import(join(REPO, "scripts/gate/perf.mjs"));
      let r;
      try {
        r = await runPerf({ serverJs: join(SRC, "dist/server.js"), only: perfs.map((p) => p.s.key), log: (s) => log("  " + s) });
      } catch (e) {
        r = Object.fromEntries(perfs.map((p) => [p.s.key, { pass: false, actual: "性能脚本出错：" + String(e?.message ?? e).slice(0, 300) }]));
      }
      writeFileSync(join(OUT, "perf.json"), JSON.stringify(r, null, 1));
      for (const { row, s } of perfs) part(row.id, { kind: "perf", pass: r[s.key]?.pass ?? false, actual: r[s.key]?.actual ?? "没有结果", evidence: `${OUT}/perf.json`, repro: `node scripts/gate/perf.mjs --server dist/server.js --only ${s.key}` });
    }
  }

  // ---- 5. 真实行
  let realEnv = null;
  if (!A.skipReal) {
    const reals = sourcesOf("real");
    if (reals.length) {
      const { runRealRows } = await import(join(REPO, "scripts/gate/real-env.mjs"));
      realEnv = await runRealRows({ rows: [...new Set(reals.map((x) => x.row))], A, SRC, OUT, REPO, log, part });
    }
  }

  // ---- 6. 判定与报告
  let rows = GATE_ROWS.map((r) => {
    const base = { id: r.id, category: r.category, behavior: r.behavior, scenario: r.scenario, threshold: r.threshold, methodText: r.methodText, level: r.level, status: r.status, source: r.source };
    if (!selected.includes(r)) return { ...base, verdict: "notrun", actual: "这次没选" };
    if (r.status === "pending") return { ...base, verdict: "skip", actual: `待功能：${r.feature ?? ""}` };
    const todo = r.source.filter((s) => s.kind === "todo");
    const ps = results.get(r.id) ?? [];
    const ran = ps.filter((p) => p.pass !== null);
    const failed = ps.filter((p) => p.pass === false);
    if (todo.length && !failed.length)
      return { ...base, verdict: "red", noMethod: true, actual: `测法还没写：${todo.map((t) => t.note).join("；")}${ran.length ? `（已有部分：${ran.map((p) => p.actual).join("；")}）` : ""}`, reason: "设计状态「新」，计划 G4 / G3 要写的测法尚未实现", suspect: todo.map((t) => t.suspect).filter(Boolean).join("；") || undefined };
    if (!ran.length) return { ...base, verdict: "notrun", actual: ps.map((p) => p.actual).join("；") || "这次没跑（--skip-*）" };
    if (failed.length) return { ...base, verdict: "red", actual: failed.map((p) => p.actual).join("；"), reason: failed.map((p) => p.reason).filter(Boolean).join("；") || undefined, repro: failed.map((p) => p.repro).filter(Boolean).join("；"), evidence: failed.map((p) => p.evidence).filter(Boolean).join("；"), suspect: r.suspect };
    return { ...base, verdict: "green", actual: ran.map((p) => p.actual).join("；") };
  });
  // --merge：这次没跑（没选 / --skip-*）的行沿用上一份报告的结果（例如先跑完自动行，再单独跑真实行）
  if (A.merge) {
    const prev = JSON.parse(readFileSync(A.merge, "utf8"));
    for (let i = 0; i < rows.length; i++) {
      const p = prev.rows.find((x) => x.id === rows[i].id);
      if (rows[i].verdict === "notrun" && p && p.verdict !== "notrun") rows[i] = { ...p, merged: prev.env?.commit };
      else if (p && p.verdict !== "notrun" && rows[i].verdict !== "skip" && results.has(rows[i].id)) {
        // 同一行两次各跑了一部分（例如自动 + 真实）：合起来判
        const other = p.verdict === "red" ? p : null;
        if (other && rows[i].verdict === "green" && !rows[i].source.every((x) => (results.get(rows[i].id) ?? []).some((q) => q.kind === x.kind))) rows[i] = { ...rows[i], verdict: "red", noMethod: p.noMethod, actual: `${rows[i].actual}；${p.actual}`, reason: p.reason, repro: p.repro, evidence: p.evidence, suspect: p.suspect };
      }
    }
    for (const a of prev.real ?? []) if (!(realEnv?.attempts ?? []).length) (realEnv ??= { attempts: [] }).attempts.push(a);
    if (!realEnv?.tokens && prev.env?.tokens) Object.assign((realEnv ??= {}), { tokens: prev.env.tokens, model: prev.env.model, modelConnection: prev.env.modelConnection, notes: prev.env.notes });
  }
  const finishedAt = new Date();
  const hhmm = (d) => d.toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const env = {
    branch, commit, startedAt: hhmm(startedAt), finishedAt: hhmm(finishedAt), repeats: A.repeats,
    modelConnection: realEnv?.modelConnection, model: realEnv?.model, tokens: realEnv?.tokens,
    notes: {
      输出目录: OUT,
      快照: SRC,
      "pg 库": A.noPg ? "未跑 pg" : A.pgUrl.replace(/\/\/[^@]*@/, "//"),
      耗时: `${Math.round((finishedAt - startedAt) / 60000)} 分钟`,
      类型检查: typecheck,
      ...(realEnv?.notes ?? {}),
    },
  };
  const { renderHtml, renderMarkdown, summarize } = await import(join(REPO, "scripts/gate/report.mjs"));
  const report = { version: 1, generatedAt: finishedAt.toISOString(), env, categories: GATE_CATEGORIES, summary: summarize(rows), rows, real: realEnv?.attempts ?? [] };
  writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 1));
  writeFileSync(join(OUT, "report.md"), renderMarkdown(report));
  writeFileSync(join(OUT, "report.html"), renderHtml(report));
  if (!A.out || resolve(A.out) !== "/tmp/kumi-gate") for (const f of ["report.json", "report.md", "report.html"]) cpSync(join(OUT, f), join("/tmp/kumi-gate", f));
  const s = report.summary;
  if (A.record) {
    const file = join(REPO, "docs/product-review/release-gates.md");
    appendFileSync(file, `| ${finishedAt.toISOString().slice(0, 10)} | ${commit} | ${s.green} | ${s.red} | ${s.pending} | ${rows.filter((r) => r.verdict === "red" && r.level === "block").map((r) => r.id).join("、") || "—"} | ${env.notes.耗时} | ${realEnv?.tokens ? `${realEnv.tokens.input} 输入 / ${realEnv.tokens.output} 输出` : "—"} |\n`);
  }
  log(`完成：绿 ${s.green} / 红 ${s.red}（阻塞红 ${s.blockRed}，其中无测法 ${s.noMethod}）/ 待功能 ${s.pending} / 未跑 ${s.notRun} → ${join(OUT, "report.html")}`);
  process.exit(s.releasable ? 0 : 1);
}

// 需要 tsx 加载器（读 server/evals/gate.ts、shared/eval-gate.ts）：没带就带上它重开自己
if (!process.execArgv.some((a) => a.includes("tsx")) && !process.env.KUMI_GATE_CHILD) {
  const r = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit", cwd: REPO, env: { ...process.env, KUMI_GATE_CHILD: "1" } });
  r.on("exit", (code) => process.exit(code ?? 1));
} else await main();
