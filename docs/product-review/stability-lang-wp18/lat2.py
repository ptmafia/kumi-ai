import json, sys, statistics
d = sys.argv[1]; rounds = sys.argv[2].split(",")
def data_case(c):
    return c.startswith(("Q", "TD-")) or (c.startswith("ML-") and not c.startswith(("ML-retr", "ML-mem")))
for side in ["base", "branch"]:
    line = []
    for r in rounds:
        xs = [json.loads(l) for l in open(f"{d}/runs-r{r}-{side}.jsonl")]
        ft = sorted(x["firstTextMs"] for x in xs if x.get("firstTextMs") and data_case(x["caseId"]))
        line.append(f"r{r} P50 {ft[len(ft)//2]} P90 {ft[int(len(ft)*0.9)]}")
    print(side, " | ".join(line))
# 同一用例两侧配对：修后 − 基线 的中位数（逐用例中位数差，再取中位）
from collections import defaultdict
v = defaultdict(lambda: {"base": [], "branch": []})
for side in ["base", "branch"]:
    for r in rounds:
        for l in open(f"{d}/runs-r{r}-{side}.jsonl"):
            x = json.loads(l)
            if x.get("firstTextMs"):
                v[x["caseId"]][side].append(x["firstTextMs"])
diffs = [statistics.median(v[k]["branch"]) - statistics.median(v[k]["base"]) for k in v if v[k]["base"] and v[k]["branch"]]
print("逐用例首字中位数差：中位", statistics.median(diffs), "均值", round(statistics.mean(diffs)), "用例数", len(diffs), "变快的用例", sum(1 for x in diffs if x < 0))
