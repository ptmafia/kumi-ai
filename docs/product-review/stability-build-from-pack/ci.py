"""main vs 分支：每项能力的成功率、95% Wilson 区间、差值 95% 区间（Newcombe）、每轮成功率（方差）、逐用例、失败类型；
能力 3 另给「旧判定」（修判定之前：只认 save_ontology 为终点、只认取样 / 套包 / 读集成工具算用了集成）下的成功率，两侧同一套规则。
用法：python3 -I ci.py main.jsonl branch.jsonl"""
import json, math, sys
from collections import Counter, defaultdict

CAP = {1: "问数", 2: "从零搭场景", 3: "套数据包搭场景", 8: "意图"}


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


def old_pass(r):
    """旧判定：终点只认成功的 save_ontology；用了集成只认取样 / 套包 / 读集成的工具"""
    if r["cap"] != 3:
        return r["pass"]
    tools = (r.get("extra") or {}).get("tools") or []
    other = [t for t in r["failTypes"] if t not in ("没用已有集成", "没走到终点")]
    saved = "save_ontology" in tools
    integ = (r.get("extra") or {}).get("oldIntegrationCheck", True)
    return not other and saved and integ


def row(name, b, a, pb, pa):
    lb, ub = wilson(pb, len(b))
    la, ua = wilson(pa, len(a))
    rb, ra = pb / len(b), pa / len(a)
    d = ra - rb
    lo = d - math.sqrt((ra - la) ** 2 + (ub - rb) ** 2)
    hi = d + math.sqrt((ua - ra) ** 2 + (rb - lb) ** 2)
    print(f"| {name} | {pb}/{len(b)} = {rb:.0%}（{lb:.0%}–{ub:.0%}） | {pa}/{len(a)} = {ra:.0%}（{la:.0%}–{ua:.0%}） | {d:+.0%}（{lo:+.0%} ~ {hi:+.0%}） |")


base, after = load(sys.argv[1]), load(sys.argv[2])
print("| 能力 | main | 分支 | 差（分支 − main）95% 区间 |")
print("|---|---|---|---|")
for cap in sorted({r["cap"] for r in base + after}):
    b = [r for r in base if r["cap"] == cap]
    a = [r for r in after if r["cap"] == cap]
    if not b or not a:
        continue
    row(f"{cap} {CAP.get(cap, '')}", b, a, sum(r["pass"] for r in b), sum(r["pass"] for r in a))
    if cap == 3:
        row("3（旧判定）", b, a, sum(old_pass(r) for r in b), sum(old_pass(r) for r in a))
print()
print("能力 3 每轮（D1 + D2）通过数：")
for name, rows in (("main", base), ("分支", after)):
    per = defaultdict(int)
    for r in rows:
        if r["cap"] == 3:
            per[r["tag"]] += r["pass"]
    print(f"  {name}：" + "、".join(f"{per[t]}/2" for t in sorted(per)))
print()
print("| 用例 | main | 分支 |")
print("|---|---|---|")
for k in sorted({r["caseId"] for r in base + after}):
    b = [r for r in base if r["caseId"] == k]
    a = [r for r in after if r["caseId"] == k]
    print(f"| {k} | {sum(r['pass'] for r in b)}/{len(b)} | {sum(r['pass'] for r in a)}/{len(a)} |")
print()
for name, rows in (("main", base), ("分支", after)):
    c = Counter(f"能力 {r['cap']}｜{t}" for r in rows if not r["pass"] for t in r["failTypes"])
    saves = [((r.get("extra") or {}).get("saves", 0), (r.get("extra") or {}).get("saveFails", 0)) for r in rows if r["cap"] == 3]
    print(f"失败类型（{name}）：" + ("；".join(f"{k} {v}" for k, v in c.most_common()) or "无"))
    print(f"  能力 3 save_ontology：调用 {sum(s for s, _ in saves)} 次，被退回 {sum(f for _, f in saves)} 次；平均耗时 {sum(r['totalMs'] for r in rows if r['cap'] == 3) / max(1, len([r for r in rows if r['cap'] == 3])) / 1000:.0f}s")
