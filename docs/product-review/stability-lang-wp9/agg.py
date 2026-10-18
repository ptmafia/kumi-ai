# WP9 稳定性对照汇总：python3 agg.py <基线 jsonl> <修后 jsonl>
import json, sys, collections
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
    c = r['caseId']
    if c.startswith('ML-rank'): return 'ML-rank（12 + 13）'
    if r['cap'] == 12: return '12 ML-*（不含 rank）'
    if r['cap'] == 13: return '13 ML-*（旧写法，不含 rank）'
    return str(r['cap'])
print('| 组 | 基线 | 修后 |\n|---|---|---|')
tot = {k: [0, 0] for k in sides}
for g in sorted({group(r) for s in sides.values() for r in s}):
    cells = []
    for k, rs in sides.items():
        xs = [r for r in rs if group(r) == g]
        p = sum(r['pass'] for r in xs); tot[k][0] += p; tot[k][1] += len(xs)
        cells.append(f"{p}/{len(xs)}")
    print(f"| {g} | {' | '.join(cells)} |")
print('| 合计 | ' + ' | '.join(f"{a}/{b}（{100*a/max(1,b):.1f}%）" for a, b in tot.values()) + ' |\n')
print('| 时延（秒） | 基线 P50 / P90 | 修后 P50 / P90 |\n|---|---|---|')
for label, sel, f in [('首字 · 全部', lambda r: True, 'firstTextMs'), ('首张卡片 · 全部', lambda r: True, 'firstCardMs'), ('首字 · cap 1', lambda r: r['cap'] == 1, 'firstTextMs'), ('首张卡片 · cap 1', lambda r: r['cap'] == 1, 'firstCardMs'), ('首字 · ML-*', lambda r: r['cap'] in (12, 13), 'firstTextMs'), ('首张卡片 · ML-*', lambda r: r['cap'] in (12, 13), 'firstCardMs'), ('首字 · ML-rank', lambda r: r['caseId'].startswith('ML-rank'), 'firstTextMs'), ('首张卡片 · ML-rank', lambda r: r['caseId'].startswith('ML-rank'), 'firstCardMs')]:
    cells = []
    for k, rs in sides.items():
        xs = [r[f] for r in rs if sel(r)]
        cells.append(f"{pct(xs, .5)} / {pct(xs, .9)}（n={len([x for x in xs if x])}）")
    print(f"| {label} | {' | '.join(cells)} |")
print('\nML-rank 按写法（基线 / 修后，通过数 / 次数；问场景卡的次数）：')
for cid in sorted({r['caseId'] for s in sides.values() for r in s if r['caseId'].startswith('ML-rank')}):
    cells = []
    for rs in sides.values():
        xs = [r for r in rs if r['caseId'] == cid]
        asks = sum(1 for r in xs if 'scene' in json.dumps(r.get('extra') or {}) or any('ask_user' in t for t in r['tools']))
        cells.append(f"{sum(r['pass'] for r in xs)}/{len(xs)}（ask {asks}）")
    print(cid, *cells)
print('\n失败用例（次数）：')
for k, rs in sides.items():
    print(k, dict(sorted(collections.Counter(r['caseId'] for r in rs if not r['pass']).items())))
print('\n失败类型：')
for k, rs in sides.items():
    print(k, dict(collections.Counter(t for r in rs if not r['pass'] for t in r['failTypes'])))
