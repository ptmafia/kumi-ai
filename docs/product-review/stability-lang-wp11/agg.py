# WP11 稳定性对照汇总：python3 agg.py <基线.jsonl> <A/A.jsonl> <修后.jsonl>
# 分组：能力 3（D1 / D2 + ML-upbuild）、ML-upload、ML-*（6 问法 × 15 写法）、ML-retr；首字按「修后 − A/A」看（WP18 查因结论）。
import json, sys
from collections import defaultdict

def load(p):
    return [json.loads(l) for l in open(p) if l.strip()]

names = ["base", "aa", "after"]
sides = dict(zip(names, (load(p) for p in sys.argv[1:4])))

def grp(r):
    c = r["caseId"]
    if c.startswith("ML-upbuild"): return "ML-upbuild（新增）"
    if c.startswith("ML-upload"): return "ML-upload"
    if c.startswith("ML-retr"): return "ML-retr"
    if r["cap"] == 3: return "能力 3（D1 / D2）"
    if r["cap"] == 12: return "ML-*（6 问法 × 15 写法）"
    return "其他"

def pct(xs, q):
    xs = sorted(x for x in xs if x is not None)
    if not xs: return None
    k = (len(xs) - 1) * q
    f = int(k); c = min(f + 1, len(xs) - 1)
    return round(xs[f] + (xs[c] - xs[f]) * (k - f))

order = ["合计", "合计（不含 ML-upbuild）", "能力 3（D1 / D2）", "ML-upbuild（新增）", "ML-upload", "ML-*（6 问法 × 15 写法）", "ML-retr"]
rows = defaultdict(dict)
for s, rs in sides.items():
    g = defaultdict(list)
    for r in rs:
        g[grp(r)].append(r); g["合计"].append(r)
        if not r["caseId"].startswith("ML-upbuild"): g["合计（不含 ML-upbuild）"].append(r)
    for k, v in g.items():
        ft = [r["firstTextMs"] for r in v]
        rows[k][s] = (sum(bool(r["pass"]) for r in v), len(v), pct(ft, .5), pct(ft, .9))

print("| 分组 | 基线 | A/A 对照 | 修后 |")
print("|---|---|---|---|")
for k in order:
    if k not in rows: continue
    print(f"| {k} | " + " | ".join(f"{rows[k][s][0]}/{rows[k][s][1]}" if s in rows[k] else "—" for s in names) + " |")
print("\n首字（firstTextMs，P50 / P90，ms）")
print("| 分组 | 基线 | A/A 对照 | 修后 | 修后 − A/A（P50 / P90） |")
print("|---|---|---|---|---|")
for k in order:
    if k not in rows or not all(s in rows[k] for s in names): continue
    b, a, f = (rows[k][s] for s in names)
    d50 = f[2] - a[2] if f[2] is not None and a[2] is not None else None
    d90 = f[3] - a[3] if f[3] is not None and a[3] is not None else None
    print(f"| {k} | {b[2]} / {b[3]} | {a[2]} / {a[3]} | {f[2]} / {f[3]} | {d50:+} / {d90:+} |" if d50 is not None else f"| {k} | — | — | — | — |")

# 逐轮 P50（不含 ML-upbuild：基线在那组大多走不到同样的路径）
print("\n逐轮首字 P50（不含 ML-upbuild）")
for s in names:
    by = defaultdict(list)
    for r in sides[s]:
        if not r["caseId"].startswith("ML-upbuild"): by[r["repeat"]].append(r["firstTextMs"])
    print(s, {k: pct(v, .5) for k, v in sorted(by.items())})

# 逐用例首字中位数之差（修后 − A/A）
med = {s: defaultdict(list) for s in names}
for s in names:
    for r in sides[s]: med[s][r["caseId"]].append(r["firstTextMs"])
diffs = []
for c in med["after"]:
    if c in med["aa"] and not c.startswith("ML-upbuild"):
        x, y = pct(med["after"][c], .5), pct(med["aa"][c], .5)
        if x is not None and y is not None: diffs.append(x - y)
print("\n逐用例首字中位数之差（修后 − A/A，不含 ML-upbuild）中位：", pct(diffs, .5), "个数", len(diffs))

pc = defaultdict(lambda: {s: [0, 0] for s in names})
for s, rs in sides.items():
    for r in rs:
        pc[r["caseId"]][s][0] += bool(r["pass"]); pc[r["caseId"]][s][1] += 1
print("\n用例差异（基线 / A/A / 修后）：")
for k, v in sorted(pc.items()):
    vals = [v[s][0] / v[s][1] if v[s][1] else None for s in names]
    if len(set(vals)) > 1: print(f"- {k}: " + " / ".join(f"{v[s][0]}/{v[s][1]}" for s in names))
for s in names:
    print(f"\n{s} 失败：")
    for r in sides[s]:
        if not r["pass"]: print("-", r["caseId"], r["repeat"], (r.get("reason") or "")[:220].replace("\n", " "))
