import json, sys, glob, os, re, statistics
D = sys.argv[1]
SIDES = ["base", "aa", "branch"]
data = {}
for s in SIDES:
    rs = []
    for p in sorted(glob.glob(os.path.join(D, f"{s}-r[0-9].jsonl"))):
        rs += [json.loads(l) for l in open(p) if l.strip()]
    data[s] = rs


def group(c):
    if c.startswith("ML-today@"): return "ML-today@*"
    if c.startswith("ML-d11@"): return "ML-d11@*"
    if c.startswith("S-"): return "S-*"
    if re.match(r"Q\d", c): return "能力 1（Q1–Q6）"
    return "其他"


def pct(xs, q):
    xs = sorted(x for x in xs if x is not None)
    if not xs: return "-"
    k = (len(xs) - 1) * q; f = int(k); c = min(f + 1, len(xs) - 1)
    return f"{(xs[f] + (xs[c] - xs[f]) * (k - f)) / 1000:.1f}s"


groups = ["能力 1（Q1–Q6）", "S-*", "ML-today@*", "ML-d11@*"]
print("| 用例组 | " + " | ".join(SIDES) + " |\n|---|---|---|---|")
for g in groups + ["合计"]:
    cells = []
    for s in SIDES:
        xs = [r for r in data[s] if g == "合计" or group(r["caseId"]) == g]
        cells.append(f'{sum(r["pass"] for r in xs)}/{len(xs)}')
    print(f"| {g} | " + " | ".join(cells) + " |")
print()
print("| 耗时（P50 / P90） | " + " | ".join(SIDES) + " |\n|---|---|---|---|")
for g in groups + ["合计"]:
    for metric, label in [("totalMs", "总"), ("firstTextMs", "首字"), ("firstCardMs", "首卡")]:
        cells = []
        for s in SIDES:
            xs = [r.get(metric) for r in data[s] if g == "合计" or group(r["caseId"]) == g]
            cells.append(f"{pct(xs, .5)} / {pct(xs, .9)}")
        print(f"| {g} {label} | " + " | ".join(cells) + " |")
print()
# 逐用例总耗时中位数（对基线的配对差）
cases = sorted({r["caseId"] for rs in data.values() for r in rs})
for s in ["aa", "branch"]:
    diffs = []
    for c in cases:
        a = [r["totalMs"] for r in data["base"] if r["caseId"] == c and r.get("totalMs")]
        b = [r["totalMs"] for r in data[s] if r["caseId"] == c and r.get("totalMs")]
        if a and b: diffs.append(statistics.median(b) - statistics.median(a))
    print(f"{s} 对基线：逐用例总耗时中位数配对差的中位数 {statistics.median(diffs):+.0f} ms（{len(diffs)} 个用例）")
print()
print("能力 1 逐用例总耗时中位数：")
for c in [c for c in cases if re.match(r"Q\d|S-", c)]:
    cells = []
    for s in SIDES:
        xs = [r["totalMs"] for r in data[s] if r["caseId"] == c and r.get("totalMs")]
        p = sum(r["pass"] for r in data[s] if r["caseId"] == c); n = len([r for r in data[s] if r["caseId"] == c])
        cells.append(f"{p}/{n} {statistics.median(xs) / 1000:.1f}s" if xs else f"{p}/{n} -")
    print(f"| {c} | " + " | ".join(cells) + " |")
print()
for s in SIDES:
    print(f"## {s} 失败")
    for r in data[s]:
        if not r["pass"]: print(f"- {r['tag']} {r['caseId']}: {r['reason'][:160]}")
