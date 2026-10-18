# 用法：python3 sim_agg.py base.jsonl branch.jsonl —— 模拟网关下的起草成功率、状态码分布、耗时 P50 / P90 / 最大（秒）
import json, sys, collections
def pct(xs, q):
    xs = sorted(xs)
    if not xs: return None
    k = (len(xs) - 1) * q; f = int(k); c = min(f + 1, len(xs) - 1)
    return round((xs[f] + (xs[c] - xs[f]) * (k - f)) / 1000, 1)
print("| 侧 | 拿到草稿 | 状态码 | 耗时 P50 / P90 / 最大（全部） | 成功的耗时 P50 / P90 | 交的是改好的稿 |")
print("|---|---|---|---|---|---|")
for name, p in zip(["基线", "修后"], sys.argv[1:3]):
    rs = [json.loads(l) for l in open(p) if l.strip()]
    ok = [r for r in rs if r["ok"]]
    st = collections.Counter(f'{r["status"]}{"/" + r["code"] if r["code"] else ""}' for r in rs)
    ms = [r["ms"] for r in rs]
    oms = [r["ms"] for r in ok]
    good = sum(r["prompt"] == "good" for r in ok)
    print(f'| {name} | {len(ok)}/{len(rs)} | {dict(st)} | {pct(ms, .5)} / {pct(ms, .9)} / {round(max(ms) / 1000, 1)} | {pct(oms, .5)} / {pct(oms, .9)} | {good}/{len(ok)} |')
