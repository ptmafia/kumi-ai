import sqlite3, json, glob, os, time
db = sqlite3.connect('/tmp/fix-r15-latency/kumi.sqlite')
recs = []
for f in sorted(glob.glob(os.path.expanduser('~/Downloads/kumi-research/real-tests/r15/rec/*.json'))):
    try:
        d = json.load(open(f))
    except Exception:
        continue
    if not isinstance(d, dict) or not d.get('runInfo'):
        continue
    recs.append(d)
rows = []
for d in recs:
    R = d['runInfo'][-1]['id']
    row = db.execute('select createdAt, finishedAt from runs where id=?', (R,)).fetchone()
    if not row:
        continue
    t0, t1 = row
    spans = db.execute('select name, startedAt, endedAt, attributes from spans where runId=? order by startedAt', (R,)).fetchall()
    mn = 0; ms = 0; fetch = []
    first_tool = None
    for name, st, en, attr in spans:
        a = json.loads(attr); dur = (en - st) / 1000
        if name == 'kumi.model.request':
            mn += 1; ms += dur
        elif name == 'kumi.tool':
            t = a.get('tool')
            if dur >= 0.5:
                fetch.append(f"{t} {dur:.0f}")
        elif name == 'kumi.ontology.query' and dur >= 0.5:
            fetch.append(f"[{a.get('tool')}:{a.get('metric') or a.get('type') or ''} rows={a.get('rows')}]")
    rows.append((t0, d['tag'], (t1 - t0) / 1000, (d.get('firstText') or 0) / 1000, mn, ms, '; '.join(fetch), R))
rows.sort()
print('| 开始 | 轮次 | 总 | 首字 | 模型次/秒 | 慢工具(秒) | run |')
print('|---|---|---|---|---|---|---|')
for t0, tag, tot, ft, mn, ms, f, R in rows:
    print(f"| {time.strftime('%H:%M:%S', time.localtime(t0/1000))} | {tag} | {tot:.1f} | {ft:.1f} | {mn}/{ms:.1f} | {f} | {R[-6:]} |")
