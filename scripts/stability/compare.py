#!/usr/bin/env python3 -I
# 基线 vs 修后的对比表：python3 -I compare.py <基线 runs.jsonl> <修后 runs.jsonl> [--caps 1,2,3]
#  - 每项能力 × 模型：通过/次数、成功率、总耗时 P50、未命中缓存输入合计（两边并排，下降的标 ↓）
#  - 每个用例：两边通过数与修后的失败类型
#  - 搭建链路：save_ontology 调用 / 被退回、有保存的搭建里一次保存成功的次数、改公共本体（没单独确认 / 单独确认）
import json, sys, collections

CAP = {1: "问数", 2: "新建场景本体", 3: "接入数据", 4: "记忆", 5: "确认卡", 6: "插话与取消", 7: "中断恢复", 8: "意图", 9: "三语", 10: "长会话", 11: "多场景选择", 13: "多语言（回答语言）"}
MODEL = {"ds": "deepseek", "sonnet": "sonnet"}
args = sys.argv[1:]
caps = None
if "--caps" in args:
    i = args.index("--caps"); caps = {int(x) for x in args[i + 1].split(",")}; del args[i:i + 2]
load = lambda p: [r for r in (json.loads(l) for l in open(p)) if (caps is None or r["cap"] in caps) and r.get("tag") not in ("smoke", "A0-discard")]
base, after = load(args[0]), load(args[1])

def p50(xs):
    xs = sorted(x for x in xs if x is not None)
    return xs[len(xs) // 2] if xs else None
def stat(rows):
    n = len(rows); ok = sum(r["pass"] for r in rows)
    return {"n": n, "ok": ok, "rate": ok / n if n else None, "p50": p50([r["totalMs"] for r in rows]), "inp": sum(r["tokens"]["input"] for r in rows)}
fmt_rate = lambda s: "—" if not s["n"] else f"{s['ok']}/{s['n']}（{s['rate'] * 100:.0f}%）"
fmt_s = lambda ms: "—" if ms is None else f"{ms / 1000:.1f}s"

print("| 能力 | 模型 | 基线 | 修后 | 变化 | 总耗时 P50 基线 → 修后 | 未命中缓存输入 基线 → 修后 |")
print("|---|---|---|---|---|---|---|")
for cap in sorted({r["cap"] for r in base + after}):
    for m in ("ds", "sonnet"):
        b = stat([r for r in base if r["cap"] == cap and r["model"] == m]); a = stat([r for r in after if r["cap"] == cap and r["model"] == m])
        if not a["n"]: continue
        d = "" if b["rate"] is None else ("↓ 下降" if a["rate"] < b["rate"] - 1e-9 else "↑" if a["rate"] > b["rate"] + 1e-9 else "持平")
        print(f"| {cap} {CAP.get(cap, '')} | {MODEL[m]} | {fmt_rate(b)} | {fmt_rate(a)} | {d} | {fmt_s(b['p50'])} → {fmt_s(a['p50'])} | {b['inp']:,} → {a['inp']:,} |")

print("\n| 用例 | 能力 | deepseek 基线 → 修后 | sonnet 基线 → 修后 | 修后失败类型（次数） |")
print("|---|---|---|---|---|")
ids = []
for r in base + after:
    if r["caseId"] not in ids and any(x["caseId"] == r["caseId"] for x in after): ids.append(r["caseId"])
for cid in ids:
    cell = []
    for m in ("ds", "sonnet"):
        b = stat([r for r in base if r["caseId"] == cid and r["model"] == m]); a = stat([r for r in after if r["caseId"] == cid and r["model"] == m])
        cell.append(f"{b['ok']}/{b['n']} → {a['ok']}/{a['n']}" if a["n"] else "—")
    fails = collections.Counter(t for r in after if r["caseId"] == cid and not r["pass"] for t in r["failTypes"])
    cap = next(r["cap"] for r in after if r["caseId"] == cid)
    print(f"| {cid} | {cap} | {cell[0]} | {cell[1]} | {'、'.join(f'{k}×{v}' for k, v in fails.items())} |")

def build(rows, m):
    rows = [r for r in rows if r["cap"] in (2, 3) and r["model"] == m]
    calls = errs = withsave = first_ok = core_plain = core_sep = 0
    for r in rows:
        tools = (r.get("extra") or {}).get("tools") or r["tools"]
        saves = [t for t in tools if t.rstrip("!") == "save_ontology"]
        calls += len(saves); errs += sum(t.endswith("!") for t in saves)
        if saves:
            withsave += 1; first_ok += not saves[0].endswith("!")
        ft = set(r["failTypes"]) | set((r.get("orig") or {}).get("failTypes", []))
        core_plain += any(t == "写了公共本体" for t in r["failTypes"])
        core_sep += any(t == "写了公共本体（单独确认）" for t in r["failTypes"])
    return {"runs": len(rows), "calls": calls, "errs": errs, "withsave": withsave, "first_ok": first_ok, "core_plain": core_plain, "core_sep": core_sep}
print("\n| 搭建链路 | 模型 | 搭建次数 | save_ontology 调用 / 被退回 | 有保存的搭建里一次保存成功 | 写进公共本体（没单独确认） | 改公共本体（单独确认） |")
print("|---|---|---|---|---|---|---|")
for m in ("ds", "sonnet"):
    for name, rows in (("基线", base), ("修后", after)):
        s = build(rows, m)
        if not s["runs"]: continue
        rate = f"{s['errs']}/{s['calls']}（{s['errs'] / s['calls'] * 100:.0f}%）" if s["calls"] else "0/0"
        print(f"| {name} | {MODEL[m]} | {s['runs']} | {s['calls']} / {rate} | {s['first_ok']}/{s['withsave']} | {s['core_plain']} | {s['core_sep']} |")
