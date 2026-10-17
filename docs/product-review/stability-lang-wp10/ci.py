"""基线 vs 修后：每项能力的成功率、95% Wilson 区间、差值 95% 区间（Newcombe）、逐用例、失败类型、首字 P50 / P90。
用法：python3 -I ci.py base.jsonl branch.jsonl"""
import json, math, sys
from collections import Counter

CAP = {1: "问数", 2: "从零搭场景（含 es / ko）", 3: "套数据包搭场景", 8: "意图", 11: "多场景选择", 12: "多语言 ML-*"}


def wilson(p, n, z=1.96):
    if not n:
        return (0.0, 0.0)
    ph = p / n
    d = 1 + z * z / n
    c = (ph + z * z / (2 * n)) / d
    h = z * math.sqrt(ph * (1 - ph) / n + z * z / (4 * n * n)) / d
    return (c - h, c + h)


def load(p):
    return [json.loads(l) for l in open(p, encoding="utf-8") if l.strip()]


def pct(xs, q):
    xs = sorted(x for x in xs if isinstance(x, (int, float)))
    if not xs:
        return None
    return xs[min(len(xs) - 1, int(round(q * (len(xs) - 1))))]


def row(name, b, a):
    pb, pa = sum(r["pass"] for r in b), sum(r["pass"] for r in a)
    lb, ub = wilson(pb, len(b))
    la, ua = wilson(pa, len(a))
    rb, ra = pb / len(b), pa / len(a)
    d = ra - rb
    lo = d - math.sqrt((ra - la) ** 2 + (ub - rb) ** 2)
    hi = d + math.sqrt((ua - ra) ** 2 + (rb - lb) ** 2)
    fb = [r.get("firstTextMs") for r in b]
    fa = [r.get("firstTextMs") for r in a]
    f = lambda v: "—" if v is None else f"{v / 1000:.1f}"
    print(f"| {name} | {pb}/{len(b)} = {rb:.0%}（{lb:.0%}–{ub:.0%}） | {pa}/{len(a)} = {ra:.0%}（{la:.0%}–{ua:.0%}） | {d:+.0%}（{lo:+.0%} ~ {hi:+.0%}） | {f(pct(fb, .5))} / {f(pct(fb, .9))} | {f(pct(fa, .5))} / {f(pct(fa, .9))} |")


base, after = load(sys.argv[1]), load(sys.argv[2])
print("| 能力 | 基线 | 修后 | 差（修后 − 基线）95% 区间 | 首字 P50 / P90 s 基线 | 修后 |")
print("|---|---|---|---|---|---|")
for cap in sorted({r["cap"] for r in base + after}):
    b = [r for r in base if r["cap"] == cap]
    a = [r for r in after if r["cap"] == cap]
    if b and a:
        row(f"{cap} {CAP.get(cap, '')}", b, a)
b, a = base, after
row("合计", b, a)
print()
print("| 用例 | 基线 | 修后 |")
print("|---|---|---|")
for k in sorted({r["caseId"] for r in base + after}):
    b = [r for r in base if r["caseId"] == k]
    a = [r for r in after if r["caseId"] == k]
    if sum(r["pass"] for r in b) != len(b) or sum(r["pass"] for r in a) != len(a):
        print(f"| {k} | {sum(r['pass'] for r in b)}/{len(b)} | {sum(r['pass'] for r in a)}/{len(a)} |")
print("（只列两侧不全通过的用例）")
print()
for name, rows in (("基线", base), ("修后", after)):
    c = Counter(f"能力 {r['cap']}｜{t}" for r in rows if not r["pass"] for t in r["failTypes"])
    print(f"失败类型（{name}）：" + ("；".join(f"{k} {v}" for k, v in c.most_common()) or "无"))
    builds = [r for r in rows if r["cap"] in (2, 3)]
    tools = [t for r in builds for t in ((r.get("extra") or {}).get("tools") or [])]
    if builds:
        print(f"  能力 2 / 3：ask_user {tools.count('ask_user') + tools.count('ask_user!')} 次（被退回 {tools.count('ask_user!')}），save_ontology {tools.count('save_ontology') + tools.count('save_ontology!')} 次（被退回 {tools.count('save_ontology!')}），平均耗时 {sum(r['totalMs'] for r in builds) / len(builds) / 1000:.0f}s")
