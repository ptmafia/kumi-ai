# 用法：python3 agg.py <目录>（里面是 base-r*.jsonl、aa-r*.jsonl、branch-r*.jsonl）
# 输出：按能力 / 用例组的通过数、首字 / 首卡 P50 P90、逐用例中位数配对差（修后 − 基线、A/A − 基线）、失败类型
import json, sys, glob, os, statistics, re
D = sys.argv[1]
SIDES = ["base", "aa", "branch"]
def load(side):
    rs = []
    for p in sorted(glob.glob(os.path.join(D, f"{side}-[rd][0-9].jsonl"))):
        rs += [json.loads(l) for l in open(p) if l.strip()]
    return rs
data = {s: load(s) for s in SIDES if glob.glob(os.path.join(D, f"{s}-[rd][0-9].jsonl"))}
def pct(xs, q):
    xs = sorted(x for x in xs if x is not None)
    if not xs: return None
    k = (len(xs) - 1) * q; f = int(k); c = min(f + 1, len(xs) - 1)
    return round((xs[f] + (xs[c] - xs[f]) * (k - f)) / 1000, 1)
def group(cid):
    m = re.match(r"(ML-[a-z0-9-]+)@", cid)
    if m: return m.group(1)
    if cid.startswith("Q6-missing"): return "Q6-missing" + ("" if cid == "Q6-missing" else "-多语言")
    return None
names = list(data)
print("| 能力 | " + " | ".join(names) + " |\n|---|" + "---|" * len(names))
caps = sorted({r["cap"] for rs in data.values() for r in rs})
for cap in caps + ["合计"]:
    row = []
    for s in names:
        xs = [r for r in data[s] if cap == "合计" or r["cap"] == cap]
        row.append(f'{sum(r["pass"] for r in xs)}/{len(xs)}')
    print(f"| {cap} | " + " | ".join(row) + " |")
print()
groups = sorted({g for rs in data.values() for r in rs for g in [group(r["caseId"])] if g})
print("| 用例组 | " + " | ".join(names) + " |\n|---|" + "---|" * len(names))
for g in groups:
    row = []
    for s in names:
        xs = [r for r in data[s] if group(r["caseId"]) == g]
        row.append(f'{sum(r["pass"] for r in xs)}/{len(xs)}')
    print(f"| {g} | " + " | ".join(row) + " |")
for cid in ["Q1-today", "S-today", "S-today-en", "TD-overview", "I-vg-app"]:
    row = []
    for s in names:
        xs = [r for r in data[s] if r["caseId"] == cid]
        row.append(f'{sum(r["pass"] for r in xs)}/{len(xs)}')
    print(f"| {cid} | " + " | ".join(row) + " |")
print()
print("| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |\n|---|---|---|")
for s in names:
    rs = data[s]
    print(f'| {s} | {pct([r["firstTextMs"] for r in rs], .5)} / {pct([r["firstTextMs"] for r in rs], .9)} | {pct([r["firstCardMs"] for r in rs], .5)} / {pct([r["firstCardMs"] for r in rs], .9)} |')
print()
def med(rs, cid, k):
    xs = [r[k] for r in rs if r["caseId"] == cid and r[k] is not None]
    return statistics.median(xs) if xs else None
if "base" in data:
    for other in [s for s in names if s != "base"]:
        for k, label in [("firstTextMs", "首字"), ("firstCardMs", "首卡")]:
            diffs = []
            for cid in {r["caseId"] for r in data["base"]}:
                a, b = med(data["base"], cid, k), med(data[other], cid, k)
                if a is not None and b is not None: diffs.append(b - a)
            if diffs: print(f"{other} − base 逐用例中位数配对 {label}：{round(statistics.median(diffs))} ms（{len(diffs)} 对）")
print()
for s in names:
    fails = {}
    for r in data[s]:
        for t in r["failTypes"]: fails[t] = fails.get(t, 0) + 1
    print(s, "失败类型", dict(sorted(fails.items(), key=lambda x: -x[1])))
