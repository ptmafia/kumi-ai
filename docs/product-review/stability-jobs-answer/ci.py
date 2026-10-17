"""能力 1 / 3 合并成功率与 95% Wilson 区间、差值的 95% 区间（Newcombe），逐用例、失败类型。python3 -I ci.py base.jsonl after.jsonl"""
import json, math, re, sys
from collections import Counter, defaultdict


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


base, after = load(sys.argv[1]), load(sys.argv[2])
print("| 能力 | main e470e86e | 分支 | 差（分支 − main）95% 区间 |")
print("|---|---|---|---|")
for cap in (1, 3):
    b = [r for r in base if r["cap"] == cap]
    a = [r for r in after if r["cap"] == cap]
    pb, pa = sum(r["pass"] for r in b), sum(r["pass"] for r in a)
    lb, ub = wilson(pb, len(b))
    la, ua = wilson(pa, len(a))
    d = pa / len(a) - pb / len(b)
    lo = d - math.sqrt((pa / len(a) - la) ** 2 + (ub - pb / len(b)) ** 2)
    hi = d + math.sqrt((ua - pa / len(a)) ** 2 + (pb / len(b) - lb) ** 2)
    print(f"| {cap} | {pb}/{len(b)} = {pb / len(b):.0%}（{lb:.0%}–{ub:.0%}） | {pa}/{len(a)} = {pa / len(a):.0%}（{la:.0%}–{ua:.0%}） | {d:+.0%}（{lo:+.0%} ~ {hi:+.0%}） |")
print()
print("| 用例 | main | 分支 |")
print("|---|---|---|")
for k in sorted({r["caseId"] for r in base + after if r["cap"] in (1, 3)}):
    b = [r for r in base if r["caseId"] == k]
    a = [r for r in after if r["caseId"] == k]
    print(f"| {k} | {sum(r['pass'] for r in b)}/{len(b)} | {sum(r['pass'] for r in a)}/{len(a)} |")
print()
for name, rows in (("main", base), ("分支", after)):
    c = Counter()
    for r in rows:
        if r["pass"]:
            continue
        m = re.search(r"\[error\]\s*(?:Tool call blocked:\s*)?(.{0,30})", r["reason"])
        c[f"{r['caseId']}｜{r['reason'].split('：')[0]}" + (f"：{m.group(1)}" if m else "")] += 1
    print(f"失败类型（{name}）：")
    for k, v in c.most_common():
        print(f"  {v} × {k}")
