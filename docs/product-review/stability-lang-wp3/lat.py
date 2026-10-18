import json, sys, statistics as st
from collections import defaultdict
def load(p): return [json.loads(l) for l in open(p) if l.strip()]
b, a = load(sys.argv[1]), load(sys.argv[2])
excl = lambda r: not r["caseId"].startswith("ML-upload")
def pct(xs, q):
    xs = sorted(x for x in xs if x is not None)
    k = (len(xs) - 1) * q; f = int(k); c = min(f + 1, len(xs) - 1)
    return round(xs[f] + (xs[c] - xs[f]) * (k - f))
for name, f in [("不含 ML-upload", excl), ("只看通过的、不含 ML-upload", lambda r: excl(r) and r["pass"])]:
    bb = [r["firstTextMs"] for r in b if f(r)]; aa = [r["firstTextMs"] for r in a if f(r)]
    print(name, "P50", pct(bb, .5), "->", pct(aa, .5), "P90", pct(bb, .9), "->", pct(aa, .9), "n", len(bb), len(aa))
# 逐用例首字中位数之差
bm = defaultdict(list); am = defaultdict(list)
for r in b:
    if excl(r) and r["firstTextMs"] is not None: bm[r["caseId"]].append(r["firstTextMs"])
for r in a:
    if excl(r) and r["firstTextMs"] is not None: am[r["caseId"]].append(r["firstTextMs"])
d = [st.median(am[k]) - st.median(bm[k]) for k in bm if k in am]
print("逐用例中位数差：中位", round(st.median(d)), "均值", round(st.mean(d)), "用例数", len(d))
up = lambda rs: [r["firstTextMs"] for r in rs if r["caseId"].startswith("ML-upload") and r["firstTextMs"] is not None]
if up(b) and up(a): print("ML-upload P50", pct(up(b), .5), "->", pct(up(a), .5), "P90", pct(up(b), .9), "->", pct(up(a), .9))
