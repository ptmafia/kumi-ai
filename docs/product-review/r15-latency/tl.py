import sqlite3, sys, json
db = sqlite3.connect('/tmp/fix-r15-latency/kumi.sqlite')
R = sys.argv[1]
full = len(sys.argv) > 2
row = db.execute("select createdAt, finishedAt, turns, toolCalls, inputTokens, outputTokens, reasoningMs, waitedMs, queued from runs where id=?", (R,)).fetchone()
t0 = row[0]
print('run', R, 'total', (row[1]-t0)/1000 if row[1] else None, 'turns', row[2], 'tools', row[3], 'in', row[4], 'out', row[5], 'reasoningMs', row[6], 'waitedMs', row[7], 'queued', row[8])
print('== spans')
for s in db.execute("select startedAt, endedAt, name, attributes, status, parentId, id from spans where runId=? order by startedAt", (R,)):
    a = s[3] if full else s[3][:300]
    print(f"{(s[0]-t0)/1000:8.2f} +{(s[1]-s[0])/1000:7.2f} {s[2]} [{s[4]}] {a}")
print('== events')
skip = {'message_update', 'text_delta', 'thinking_delta', 'toolcall_delta'}
for e in db.execute("select createdAt, type, data from events where runId=? order by id", (R,)):
    if e[1] in skip and not full: continue
    print(f"{(e[0]-t0)/1000:8.2f} {e[1]} {e[2][:200]}")
