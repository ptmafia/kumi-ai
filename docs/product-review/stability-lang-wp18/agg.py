"""WP18 稳定性对照汇总：python3 agg.py <dir> <round,...>  读 runs-r<N>-base.jsonl / runs-r<N>-branch.jsonl"""
import json, sys, statistics
from collections import defaultdict

d = sys.argv[1]
rounds = sys.argv[2].split(",")

def group(cid):
    if cid.startswith("ML-retr"):
        return "ML-retr（往期对话，es / ko，新增）"
    if cid.startswith("ML-mem"):
        return "ML-memdef（es / ko）"
    if cid.startswith("ML-"):
        return "ML-* 核心（es / ko / en / ja）"
    if cid.startswith("M"):
        return "记忆 M1–M3"
    if cid == "T-hist":
        return "T-hist"
    return "能力 1（Q1–Q6、TD-overview）"

def pct(xs, p):
    xs = sorted(xs)
    if not xs:
        return None
    k = (len(xs) - 1) * p
    f = int(k)
    c = min(f + 1, len(xs) - 1)
    return round(xs[f] + (xs[c] - xs[f]) * (k - f))

res = {}
for side in ["base", "branch"]:
    recs = []
    for r in rounds:
        with open(f"{d}/runs-r{r}-{side}.jsonl") as fh:
            recs += [json.loads(l) for l in fh if l.strip()]
    res[side] = recs

groups = sorted({group(x["caseId"]) for s in res.values() for x in s})
print("| 分组 | 基线 | 修后 |\n|---|---|---|")
tot = {}
for side in res:
    tot[side] = (sum(x["pass"] for x in res[side]), len(res[side]))
print(f"| 合计 | {tot['base'][0]}/{tot['base'][1]} | {tot['branch'][0]}/{tot['branch'][1]} |")
for g in groups:
    row = []
    for side in ["base", "branch"]:
        xs = [x for x in res[side] if group(x["caseId"]) == g]
        row.append(f"{sum(x['pass'] for x in xs)}/{len(xs)}")
    print(f"| {g} | {row[0]} | {row[1]} |")
print()
for side in ["base", "branch"]:
    ft = [x["firstTextMs"] for x in res[side] if x.get("firstTextMs")]
    tt = [x["totalMs"] for x in res[side] if x.get("totalMs")]
    print(f"{side}: 首字 P50 {pct(ft, .5)} P90 {pct(ft, .9)} (n={len(ft)})；总耗时 P50 {pct(tt, .5)} P90 {pct(tt, .9)}")
print()
# 只看问数用例的首字（能力 1 + ML 核心），以及 find_context / search_history 调用
for side in ["base", "branch"]:
    xs = [x for x in res[side] if group(x["caseId"]).startswith("能力 1") or group(x["caseId"]).startswith("ML-* 核心")]
    ft = [x["firstTextMs"] for x in xs if x.get("firstTextMs")]
    fc = sum(1 for x in res[side] if any(t.startswith("find_context") for t in x.get("tools", [])))
    sh = sum(1 for x in res[side] if any(t.startswith("search_history") for t in x.get("tools", [])))
    print(f"{side}: 问数用例首字 P50 {pct(ft, .5)} P90 {pct(ft, .9)} (n={len(ft)})；调 find_context 的运行 {fc}；调 search_history 的运行 {sh}")
print()
by = defaultdict(lambda: {"base": [0, 0], "branch": [0, 0]})
for side in res:
    for x in res[side]:
        by[x["caseId"]][side][0] += x["pass"]
        by[x["caseId"]][side][1] += 1
print("| 用例 | 基线 | 修后 |\n|---|---|---|")
for cid in sorted(by):
    b, a = by[cid]["base"], by[cid]["branch"]
    if b[0] != b[1] or a[0] != a[1]:
        print(f"| {cid} | {b[0]}/{b[1]} | {a[0]}/{a[1]} |")
print()
for side in res:
    for x in res[side]:
        if x["caseId"].startswith("ML-retr"):
            print(side, x["tag"], x["caseId"], x["pass"], json.dumps(x.get("extra", {}).get("injected")), json.dumps(x.get("extra", {}).get("searched")), x["reason"][:120])
print()
for side in res:
    for x in res[side]:
        if not x["pass"]:
            print(side, x["tag"], x["caseId"], "；".join(x["failTypes"]), x["reason"][:160])
