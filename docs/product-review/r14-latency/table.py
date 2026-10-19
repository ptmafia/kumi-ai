import sqlite3, json, glob, os
db = sqlite3.connect('/tmp/r14lat/kumi.sqlite')
recs = {}
for f in sorted(glob.glob(os.path.expanduser('~/Downloads/kumi-research/real-tests/r14/rec/*.json'))):
    try:
        d = json.load(open(f))
    except Exception:
        continue
    if not isinstance(d, dict) or not d.get('runInfo'):
        continue
    recs[d['tag']] = d
want = ['p1-look', 'p1-conv', 'p4-twoweeks', 'p4-twoweeks2', 'p2r-zh1', 'p4-kpi', 'p1-pause-chat', 'p2-de', 'p2-es', 'p2-th', 'p5-define', 'p4-topn', 'p1-worst3', 'p2-ja', 'p2-ko', 'p2-mix', 'p2r-zh2', 'p2r-es1', 'p2r-de1', 'p2-es-spend', 'p2-ko-spend', 'p2-de-spend', 'p7-fast1', 'p3-ask']
print('| 轮次 | 总耗时 | 首字 | 排队+启动 | 决策服务 | 模型（次数 / 合计） | 取数工具（次数 / 合计） | 其他工具 | 主要等在哪 |')
print('|---|---|---|---|---|---|---|---|---|')
for tag in want:
    d = recs.get(tag)
    if not d:
        continue
    R = d['runInfo'][-1]['id'] if tag not in ('p1-worst3-next', 'p5-same') else d['runInfo'][-1]['id']
    row = db.execute('select createdAt, finishedAt from runs where id=?', (R,)).fetchone()
    if not row:
        continue
    t0, t1 = row
    spans = db.execute('select name, startedAt, endedAt, attributes, status from spans where runId=? order by startedAt', (R,)).fetchall()
    first_model = None
    model_n = 0; model_ms = 0
    fetch_n = 0; fetch_ms = 0
    other = {}
    decide = []
    for name, st, en, attr, status in spans:
        a = json.loads(attr)
        dur = (en - st) / 1000
        if name == 'kumi.model.request':
            model_n += 1; model_ms += dur
            if first_model is None: first_model = (st - t0) / 1000
        elif name == 'kumi.tool':
            tool = a.get('tool', '?')
            if tool in ('计算指标', '查询对象', '查背景信息'):
                fetch_n += 1; fetch_ms += dur
            elif dur >= 0.5:
                other[tool] = other.get(tool, 0) + dur
        elif name.startswith('kumi.decide.') and name != 'kumi.decide.leak':
            decide.append(f"{name.split('.')[-1]} {a.get('status')} {a.get('ms')}ms")
    total = (t1 - t0) / 1000
    ft = d.get('firstText')
    o = '、'.join(f'{k} {v:.0f}s' for k, v in other.items()) or '—'
    where = '取数' if fetch_ms > total * 0.6 else ('模型' if model_ms > total * 0.6 else '混合')
    print(f"| {tag} | {total:.1f}s | {ft/1000 if ft else '-'}s | {first_model or 0:.1f}s | {'；'.join(decide) or '—'} | {model_n} / {model_ms:.1f}s | {fetch_n} / {fetch_ms:.1f}s | {o} | {where} |")
