"""汇总基线 / 分支的多轮记录：同一用例集合计的成功率、每个用例、首字 P50 / P90（毫秒）、show_card 退回次数。
用法：python3 -I agg.py base1.jsonl,base2.jsonl after1.jsonl,after2.jsonl"""
import json, sys, collections, statistics

def load(paths):
    out = []
    for p in paths.split(","):
        for l in open(p):
            if l.strip():
                out.append(json.loads(l))
    return out

def pct(xs, q):
    xs = sorted(xs)
    if not xs:
        return None
    k = (len(xs) - 1) * q
    f, c = int(k), min(int(k) + 1, len(xs) - 1)
    return round(xs[f] + (xs[c] - xs[f]) * (k - f))

base, after = load(sys.argv[1]), load(sys.argv[2])
cases = sorted(set(r["caseId"] for r in base) & set(r["caseId"] for r in after))
def by(rs):
    d = collections.defaultdict(list)
    for r in rs:
        d[r["caseId"]].append(r)
    return d
B, A = by(base), by(after)
CAP = {1: "能力 1 问数", 8: "能力 8 意图", 12: "多语言 ML-*"}
print("| 能力 | 基线 | 分支 |\n|---|---|---|")
tot = [0, 0, 0, 0]
for cap in (1, 8, 12):
    cs = [c for c in cases if B[c][0]["cap"] == cap]
    bp = sum(r["pass"] for c in cs for r in B[c]); bn = sum(len(B[c]) for c in cs)
    ap = sum(r["pass"] for c in cs for r in A[c]); an = sum(len(A[c]) for c in cs)
    tot = [tot[0] + bp, tot[1] + bn, tot[2] + ap, tot[3] + an]
    print(f"| {CAP[cap]} | {bp}/{bn}（{bp / bn:.0%}） | {ap}/{an}（{ap / an:.0%}） |")
print(f"| 合计 | {tot[0]}/{tot[1]}（{tot[0] / tot[1]:.1%}） | {tot[2]}/{tot[3]}（{tot[2] / tot[3]:.1%}） |\n")
print("| 用例 | 基线 | 分支 | 分支失败原因 |\n|---|---|---|---|")
for c in cases:
    bp = sum(r["pass"] for r in B[c]); ap = sum(r["pass"] for r in A[c])
    why = collections.Counter((r.get("reason") or "").split("：")[0] for r in A[c] if not r["pass"])
    print(f"| {c} | {bp}/{len(B[c])} | {ap}/{len(A[c])} | {'、'.join(f'{k}×{v}' for k, v in why.items())} |")
def ft(rs, caps):
    return [r["firstTextMs"] for r in rs if r.get("firstTextMs") and r["cap"] in caps]
print("\n| 首字（毫秒） | 基线 P50 / P90 | 分支 P50 / P90 | 差 P50 / P90 |\n|---|---|---|---|")
for name, caps in (("能力 1", {1}), ("能力 8", {8}), ("多语言 ML-*", {12}), ("全部", {1, 8, 12})):
    b = ft([r for c in cases for r in B[c]], caps); a = ft([r for c in cases for r in A[c]], caps)
    b50, b90, a50, a90 = pct(b, .5), pct(b, .9), pct(a, .5), pct(a, .9)
    print(f"| {name}（n={len(b)} / {len(a)}） | {b50} / {b90} | {a50} / {a90} | {a50 - b50:+d} / {a90 - b90:+d} |")
