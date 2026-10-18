import json, sys, statistics, collections
def load(p):
    return [json.loads(l) for l in open(p) if l.strip()]
def pct(xs, q):
    xs = sorted(x for x in xs if isinstance(x, (int, float)))
    if not xs: return None
    k = (len(xs) - 1) * q
    f = int(k); c = min(f + 1, len(xs) - 1)
    return round((xs[f] + (xs[c] - xs[f]) * (k - f)) / 1000, 1)
sides = {'base': load(sys.argv[1]), 'br': load(sys.argv[2])}
def group(r):
    if r['caseId'].startswith('S-'): return 'S-* 速度'
    if r['caseId'].startswith('T-'): return 'T-* 取数触发'
    if r['cap'] == 12: return '12 ML-*'
    return f"{r['cap']}"
print('| 组 | 基线 | 修后 |')
print('|---|---|---|')
keys = sorted({group(r) for s in sides.values() for r in s})
tot = {k: [0, 0] for k in sides}
for g in keys:
    cells = []
    for k, rs in sides.items():
        xs = [r for r in rs if group(r) == g]
        p = sum(r['pass'] for r in xs)
        tot[k][0] += p; tot[k][1] += len(xs)
        cells.append(f"{p}/{len(xs)}")
    print(f"| {g} | {' | '.join(cells)} |")
print(f"| 合计 | {tot['base'][0]}/{tot['base'][1]}（{100*tot['base'][0]/max(1,tot['base'][1]):.0f}%） | {tot['br'][0]}/{tot['br'][1]}（{100*tot['br'][0]/max(1,tot['br'][1]):.0f}%） |")
print()
print('| 时延（秒） | 基线 P50 / P90 | 修后 P50 / P90 |')
print('|---|---|---|')
for label, sel, f in [('首字 · 全部', lambda r: True, 'firstTextMs'), ('首字 · S-*', lambda r: r['caseId'].startswith('S-'), 'firstTextMs'), ('首张卡片 · S-*', lambda r: r['caseId'].startswith('S-'), 'firstCardMs'), ('首张卡片 · 全部', lambda r: True, 'firstCardMs'), ('总耗时 · S-*', lambda r: r['caseId'].startswith('S-'), 'totalMs'), ('首字 · cap 1', lambda r: r['cap'] == 1, 'firstTextMs'), ('首张卡片 · cap 1', lambda r: r['cap'] == 1, 'firstCardMs')]:
    cells = []
    for k, rs in sides.items():
        xs = [r[f] for r in rs if sel(r)]
        cells.append(f"{pct(xs, .5)} / {pct(xs, .9)}（n={len([x for x in xs if x])}）")
    print(f"| {label} | {' | '.join(cells)} |")
print()
print('失败用例（基线 / 修后）：')
for k, rs in sides.items():
    c = collections.Counter(r['caseId'] for r in rs if not r['pass'])
    print(k, dict(c))
print()
print('按用例的 S-* 首张卡片中位数（秒）：')
for cid in sorted({r['caseId'] for s in sides.values() for r in s if r['caseId'].startswith('S-')}):
    print(cid, *[pct([r['firstCardMs'] for r in rs if r['caseId'] == cid], .5) for rs in sides.values()], *[pct([r['firstTextMs'] for r in rs if r['caseId'] == cid], .5) for rs in sides.values()])
