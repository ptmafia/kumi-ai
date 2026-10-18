import json, statistics, collections, sys
def load(ps): return [json.loads(l) for p in ps.split(",") for l in open(p) if l.strip()]
B, A = load(sys.argv[1]), load(sys.argv[2])
def by(rs, k):
    d = collections.defaultdict(list)
    for r in rs:
        if r.get(k):
            d[r["caseId"]].append(r[k])
    return d
q = lambda xs, p: sorted(xs)[int((len(xs) - 1) * p)]
for k in ("firstTextMs", "firstCardMs", "totalMs"):
    b, a = by(B, k), by(A, k)
    cs = sorted(set(b) & set(a))
    diffs = [statistics.median(a[c]) - statistics.median(b[c]) for c in cs]
    allb = [x for c in cs for x in b[c]]; alla = [x for c in cs for x in a[c]]
    print(f"| {k} | {len(cs)} | {round(statistics.median(diffs)):+d} | {q(allb, .5)} → {q(alla, .5)} | {q(allb, .9)} → {q(alla, .9)} |")
# 不同轮的同一份代码：基线自己和自己比（噪声）
