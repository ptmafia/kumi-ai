"""原有用例（不含新增的 ML-retr）首字 P50 / P90，三侧；另给逐轮配对（同一轮三侧同时跑）的 P50 差"""
import json, sys, statistics
d = sys.argv[1]; rounds = sys.argv[2].split(",")
def pct(xs, p):
    xs = sorted(xs); k = (len(xs) - 1) * p; f = int(k); c = min(f + 1, len(xs) - 1)
    return round(xs[f] + (xs[c] - xs[f]) * (k - f))
keep = lambda c: not c.startswith("ML-retr")
data = lambda c: c.startswith(("Q", "TD-")) or (c.startswith("ML-") and not c.startswith(("ML-retr", "ML-mem")))
per = {}
for s in ["base", "baseu", "branch"]:
    allx, datax = [], []
    per[s] = {}
    for r in rounds:
        xs = [json.loads(l) for l in open(f"{d}/m-r{r}-{s}.jsonl")]
        a = [x["firstTextMs"] for x in xs if x.get("firstTextMs") and keep(x["caseId"])]
        allx += a; datax += [x["firstTextMs"] for x in xs if x.get("firstTextMs") and data(x["caseId"])]
        per[s][r] = pct(a, .5)
    print(f"{s}: 原有用例首字 P50 {pct(allx, .5)} P90 {pct(allx, .9)}（n={len(allx)}）；问数用例 P50 {pct(datax, .5)} P90 {pct(datax, .9)}（n={len(datax)}）")
for a, b in [("branch", "base"), ("branch", "baseu"), ("baseu", "base")]:
    ds = [per[a][r] - per[b][r] for r in rounds]
    print(f"逐轮 P50 差 {a} − {b}：中位 {statistics.median(ds):+.0f}，{sum(1 for x in ds if x < 0)}/{len(ds)} 轮更快；各轮 {ds}")
