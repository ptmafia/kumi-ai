import json, sys, statistics as st
from collections import defaultdict
def load(p):
    return [json.loads(l) for l in open(p) if l.strip()]
sides = {"base": load(sys.argv[1]), "after": load(sys.argv[2])}
def grp(r):
    if r["caseId"].startswith("ML-upload"): return "ML-upload"
    if r["cap"] == 12: return "ML-*（6 问法 × 15 写法）"
    if r["cap"] == 3: return "能力 3"
    if r["cap"] == 1: return "能力 1"
    return "其他"
def pct(xs, q):
    xs = sorted(x for x in xs if x is not None)
    if not xs: return None
    k = (len(xs) - 1) * q
    f = int(k); c = min(f + 1, len(xs) - 1)
    return round(xs[f] + (xs[c] - xs[f]) * (k - f))
rows = defaultdict(dict)
for s, rs in sides.items():
    g = defaultdict(list)
    for r in rs: g[grp(r)].append(r); g["合计"].append(r)
    for k, v in g.items():
        rows[k][s] = (sum(r["pass"] for r in v), len(v), pct([r["firstTextMs"] for r in v], .5), pct([r["firstTextMs"] for r in v], .9))
print("| 分组 | 基线 | 修后 | 首字 P50 基线 → 修后 | 首字 P90 |")
print("|---|---|---|---|---|")
for k in ["合计", "能力 1", "能力 3", "ML-upload", "ML-*（6 问法 × 15 写法）"]:
    b = rows[k].get("base"); a = rows[k].get("after")
    if not b or not a: continue
    print(f"| {k} | {b[0]}/{b[1]} | {a[0]}/{a[1]} | {b[2]} → {a[2]} ms | {b[3]} → {a[3]} ms |")
# per case diff
pc = defaultdict(lambda: {"base": [0, 0], "after": [0, 0]})
for s, rs in sides.items():
    for r in rs:
        pc[r["caseId"]][s][0] += r["pass"]; pc[r["caseId"]][s][1] += 1
print("\n用例差异：")
for k, v in sorted(pc.items()):
    if v["base"][0] * v["after"][1] != v["after"][0] * v["base"][1]:
        print(f"- {k}: {v['base'][0]}/{v['base'][1]} → {v['after'][0]}/{v['after'][1]}")
print("\n修后失败：")
for r in sides["after"]:
    if not r["pass"]: print("-", r["caseId"], r["repeat"], r["reason"][:200].replace("\n", " "))
print("\n基线失败类型（ML-upload）：")
for r in sides["base"]:
    if not r["pass"] and r["caseId"].startswith("ML-upload"): print("-", r["caseId"], r["failTypes"])
