"""三侧对照汇总：python3 agg3.py <dir> <rounds> [prefix]  读 <prefix>-r<N>-<side>.jsonl，side = base / baseu / branch"""
import json, sys, statistics
from collections import defaultdict

d, rounds = sys.argv[1], sys.argv[2].split(",")
prefix = sys.argv[3] if len(sys.argv) > 3 else "m"
SIDES = ["base", "baseu", "branch"]

def group(c):
    if c.startswith("ML-retr"): return "ML-retr（新增）"
    if c.startswith("ML-mem"): return "ML-memdef"
    if c.startswith("ML-"): return "ML-* 核心"
    if c.startswith("M"): return "记忆 M1–M3"
    if c == "T-hist": return "T-hist"
    return "能力 1"

def data_case(c):
    return c.startswith(("Q", "TD-")) or (c.startswith("ML-") and not c.startswith(("ML-retr", "ML-mem")))

def pct(xs, p):
    xs = sorted(xs)
    if not xs: return None
    k = (len(xs) - 1) * p; f = int(k); c = min(f + 1, len(xs) - 1)
    return round(xs[f] + (xs[c] - xs[f]) * (k - f))

res = {}
for s in SIDES:
    res[s] = []
    for r in rounds:
        try:
            res[s] += [json.loads(l) for l in open(f"{d}/{prefix}-r{r}-{s}.jsonl") if l.strip()]
        except FileNotFoundError:
            pass
print("| 分组 | 基线 | 基线·A/A 对照 | 修后 |\n|---|---|---|---|")
row = lambda xs: f"{sum(x['pass'] for x in xs)}/{len(xs)}"
print("| 合计 | " + " | ".join(row(res[s]) for s in SIDES) + " |")
for g in sorted({group(x["caseId"]) for s in SIDES for x in res[s]}):
    print(f"| {g} | " + " | ".join(row([x for x in res[s] if group(x["caseId"]) == g]) for s in SIDES) + " |")
print()
print("| 首字 | 基线 | 基线·A/A 对照 | 修后 |\n|---|---|---|---|")
for label, f in [("全部 P50 / P90", lambda x: True), ("问数用例 P50 / P90", lambda x: data_case(x["caseId"]))]:
    cells = []
    for s in SIDES:
        ft = [x["firstTextMs"] for x in res[s] if x.get("firstTextMs") and f(x)]
        cells.append(f"{pct(ft, .5)} / {pct(ft, .9)}（n={len(ft)}）")
    print(f"| {label} | " + " | ".join(cells) + " |")
print()
# 逐用例配对：修后 − A/A 对照、基线·A/A − 基线
v = defaultdict(lambda: defaultdict(list))
for s in SIDES:
    for x in res[s]:
        if x.get("firstTextMs"): v[x["caseId"]][s].append(x["firstTextMs"])
def paired(a, b):
    ds = [statistics.median(v[k][a]) - statistics.median(v[k][b]) for k in v if v[k][a] and v[k][b]]
    return f"中位 {statistics.median(ds):+.0f} ms，均值 {statistics.mean(ds):+.0f} ms，{len(ds)} 个用例里 {sum(1 for x in ds if x < 0)} 个变快"
print("逐用例首字中位数差：")
print("  修后 − 基线：", paired("branch", "base"))
print("  修后 − A/A 对照：", paired("branch", "baseu"))
print("  A/A 对照 − 基线：", paired("baseu", "base"))
print()
for s in SIDES:
    for x in res[s]:
        if not x["pass"]:
            print(s, x["tag"], x["caseId"], "；".join(x["failTypes"]), x["reason"][:140])
