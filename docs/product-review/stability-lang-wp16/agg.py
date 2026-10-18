# WP16 稳定性对照汇总：python3 agg.py 名字=文件 名字=文件 ...（第一个当基线）
# 分组同 WP9（能力 1 / 8 / 11、ML-* 12 / 13、ML-rank）；首字 / 首张卡片 P50 / P90；场景选择相关用例（J-*、ML-<语言>-<场景>）逐条。
import json, sys, collections
def load(p): return [json.loads(l) for l in open(p) if l.strip()]
def pct(xs, q):
    xs = sorted(x for x in xs if isinstance(x, (int, float)))
    if not xs: return None
    k = (len(xs) - 1) * q; f = int(k); c = min(f + 1, len(xs) - 1)
    return round((xs[f] + (xs[c] - xs[f]) * (k - f)) / 1000, 1)
sides = dict(a.split('=', 1) for a in sys.argv[1:])
sides = {k: load(v) for k, v in sides.items()}
def group(r):
    c = r['caseId']
    if c.startswith('ML-rank'): return 'ML-rank（12 + 13）'
    if r['cap'] == 12: return '12 ML-*（不含 rank）'
    if r['cap'] == 13: return '13 ML-*（不含 rank）'
    return str(r['cap'])
names = list(sides)
print('| 组 | ' + ' | '.join(names) + ' |\n|---|' + '---|' * len(names))
tot = {k: [0, 0] for k in names}
for g in sorted({group(r) for s in sides.values() for r in s}):
    cells = []
    for k in names:
        xs = [r for r in sides[k] if group(r) == g]
        p = sum(r['pass'] for r in xs); tot[k][0] += p; tot[k][1] += len(xs)
        cells.append(f"{p}/{len(xs)}")
    print(f"| {g} | {' | '.join(cells)} |")
print('| 合计 | ' + ' | '.join(f"{a}/{b}（{100*a/max(1,b):.1f}%）" for a, b in tot.values()) + ' |\n')
print('| 时延（秒，P50 / P90） | ' + ' | '.join(names) + ' |\n|---|' + '---|' * len(names))
for label, sel, f in [('首字 · 全部', lambda r: True, 'firstTextMs'), ('首张卡片 · 全部', lambda r: True, 'firstCardMs'), ('首字 · 能力 1', lambda r: r['cap'] == 1, 'firstTextMs'), ('首字 · 能力 11', lambda r: r['cap'] == 11, 'firstTextMs'), ('首字 · ML-*', lambda r: r['cap'] in (12, 13), 'firstTextMs')]:
    print(f"| {label} | " + ' | '.join(f"{pct([r[f] for r in sides[k] if sel(r)], .5)} / {pct([r[f] for r in sides[k] if sel(r)], .9)}" for k in names) + ' |')
print('\n能力 11（场景选择）逐条（通过 / 次数）：')
for cid in sorted({r['caseId'] for s in sides.values() for r in s if r['cap'] == 11}):
    cells = [f"{sum(r['pass'] for r in sides[k] if r['caseId'] == cid)}/{sum(1 for r in sides[k] if r['caseId'] == cid)}" for k in names]
    if len(set(cells)) > 1 or any(not c.startswith(c.split('/')[1] + '/') for c in cells):
        print(f"  {cid}: {'  '.join(cells)}")
print('\n失败用例：')
for k in names:
    print(' ', k, dict(collections.Counter(r['caseId'] for r in sides[k] if not r['pass']).most_common()))
