# 用法：python3 agg.py base.jsonl branch.jsonl —— 按能力的通过数、首字 / 首卡 P50 P90、能力 14 的退回次数
import json, sys, statistics
def load(p): return [json.loads(l) for l in open(p) if l.strip()]
def pct(xs, q):
    xs = sorted(x for x in xs if x is not None)
    if not xs: return None
    k = (len(xs) - 1) * q; f = int(k); c = min(f + 1, len(xs) - 1)
    return round((xs[f] + (xs[c] - xs[f]) * (k - f)) / 1000, 1)
sides = {name: load(p) for name, p in zip(["base", "branch"], sys.argv[1:3])}
caps = sorted({r["cap"] for rs in sides.values() for r in rs})
print("| 能力 | 基线 | 修后 |\n|---|---|---|")
for cap in caps + ["all"]:
    row = []
    for rs in sides.values():
        xs = [r for r in rs if cap == "all" or r["cap"] == cap]
        row.append(f'{sum(r["pass"] for r in xs)}/{len(xs)}')
    print(f"| {cap} | {row[0]} | {row[1]} |")
print()
for name, rs in sides.items():
    qa = [r for r in rs if r["cap"] != 14 or not r["caseId"].startswith("ML-draft")]
    print(name, "首字 P50/P90", pct([r["firstTextMs"] for r in qa], .5), pct([r["firstTextMs"] for r in qa], .9), "首卡 P50/P90", pct([r["firstCardMs"] for r in qa], .5), pct([r["firstCardMs"] for r in qa], .9))
print()
for name, rs in sides.items():
    by = {}
    for r in rs:
        if r["cap"] != 14: continue
        b = by.setdefault(r["caseId"], [0, 0, 0])
        b[0] += r["pass"]; b[1] += 1; b[2] += (r.get("extra") or {}).get("refusals") or 0
    print(name, {k: f"{v[0]}/{v[1]} 退回{v[2]}" for k, v in sorted(by.items())})
print()
for name, rs in sides.items():
    fails = {}
    for r in rs:
        for t in r["failTypes"]: fails[t] = fails.get(t, 0) + 1
    print(name, "失败类型", dict(sorted(fails.items(), key=lambda x: -x[1])))
