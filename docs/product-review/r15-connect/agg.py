# r15-connect 稳定性对照汇总（沿用 r14-behavior 的 agg.py；T-connect-history 单列）。用法：python3 -I agg.py <目录>（里面是 base-r*.jsonl、aa-r*.jsonl、branch-r*.jsonl）
# 输出：按能力 / 用例组的通过数、「回答语言不对」次数（ML-pause / ML-rank 单列）、首字 P50 / P90、逐用例中位数配对差、各侧失败明细
import json, sys, glob, os, statistics, re
D = sys.argv[1]
SIDES = ["base", "aa", "branch"]
def load(side):
    rs = []
    for p in sorted(glob.glob(os.path.join(D, f"{side}-r[0-9].jsonl"))):
        rs += [json.loads(l) for l in open(p) if l.strip()]
    return rs
data = {s: load(s) for s in SIDES if glob.glob(os.path.join(D, f"{s}-r[0-9].jsonl"))}
names = list(data)
def pct(xs, q):
    xs = sorted(x for x in xs if x is not None)
    if not xs: return None
    k = (len(xs) - 1) * q; f = int(k); c = min(f + 1, len(xs) - 1)
    return round((xs[f] + (xs[c] - xs[f]) * (k - f)) / 1000, 1)
def group(cid):
    m = re.match(r"(ML-[a-z0-9-]+)@", cid)
    if m: return m.group(1)
    m = re.match(r"(ML-(?:spend|rank|approve))-", cid)
    if m: return m.group(1) + "（能力 13）"
    if cid == "T-connect-history": return cid
    if cid.startswith("T-"): return "T-*"
    return None
def row(label, f):
    print(f"| {label} | " + " | ".join(f(data[s]) for s in names) + " |")
frac = lambda xs: f'{sum(r["pass"] for r in xs)}/{len(xs)}'
print("| 能力 | " + " | ".join(names) + " |\n|---|" + "---|" * len(names))
for cap in sorted({r["cap"] for rs in data.values() for r in rs}):
    row(str(cap), lambda rs: frac([r for r in rs if r["cap"] == cap]))
row("合计", lambda rs: frac(rs))
print()
print("| 用例组 | " + " | ".join(names) + " |\n|---|" + "---|" * len(names))
for g in sorted({g for rs in data.values() for r in rs for g in [group(r["caseId"])] if g}):
    row(g, lambda rs: frac([r for r in rs if group(r["caseId"]) == g]))
print()
lang_bad = lambda xs: sum("回答语言不对" in r["failTypes"] for r in xs)
print("| 回答语言不对（次数 / 用例数） | " + " | ".join(names) + " |\n|---|" + "---|" * len(names))
for label, pred in [("ML-pause@*", lambda c: c.startswith("ML-pause@")), ("ML-rank@*", lambda c: c.startswith("ML-rank@")), ("能力 12 全部 ML-*", lambda c: re.match(r"ML-[a-z]+@", c)), ("能力 13（多语言问数 / 确认卡）", lambda c: re.match(r"ML-(spend|rank|approve)-", c))]:
    row(label, lambda rs: f'{lang_bad([r for r in rs if pred(r["caseId"])])}/{len([r for r in rs if pred(r["caseId"])])}')
print()
print("| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |\n|---|---|---|")
for s in names:
    rs = data[s]
    print(f'| {s} | {pct([r["firstTextMs"] for r in rs], .5)} / {pct([r["firstTextMs"] for r in rs], .9)} | {pct([r["firstCardMs"] for r in rs], .5)} / {pct([r["firstCardMs"] for r in rs], .9)} |')
def med(rs, cid, k):
    xs = [r[k] for r in rs if r["caseId"] == cid and r[k] is not None]
    return statistics.median(xs) if xs else None
if "base" in data:
    print()
    for other in [s for s in names if s != "base"]:
        for k, label in [("firstTextMs", "首字"), ("firstCardMs", "首卡")]:
            diffs = []
            for cid in {r["caseId"] for r in data["base"]}:
                a, b = med(data["base"], cid, k), med(data[other], cid, k)
                if a is not None and b is not None: diffs.append(b - a)
            if diffs: print(f"{other} − base {label}：逐用例中位数配对差的中位 {round(statistics.median(diffs))} ms（{len(diffs)} 个用例）")
print()
for s in names:
    fails = [r for r in data[s] if not r["pass"]]
    print(f"### {s} 失败 {len(fails)}")
    for r in sorted(fails, key=lambda r: r["caseId"]):
        print(f'- {r["tag"]} {r["caseId"]}：{"、".join(r["failTypes"])} — {str(r.get("reason",""))[:140]}')
