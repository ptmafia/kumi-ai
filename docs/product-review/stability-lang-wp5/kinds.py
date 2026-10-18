"""show_card 退回按种类计数：python3 -I kinds.py <side> <runs.jsonl>"""
import sqlite3, json, re, sys, collections
side, path = sys.argv[1], sys.argv[2]
db = sqlite3.connect(f"file:/tmp/wp5/stab-{side}/data/kumi.sqlite?mode=ro", uri=True)
sids = set(json.loads(l)["sessionId"] for l in open(path) if l.strip())
rows = db.execute("select e.data, r.sessionId from events e join runs r on r.id=e.runId where e.type='tool_finished'").fetchall()
tot = collections.Counter(); kinds = collections.Counter()
for d, sid in rows:
    if sid not in sids:
        continue
    d = json.loads(d)
    if d.get("name") != "展示卡片":
        continue
    tot["calls"] += 1
    if not d.get("isError"):
        continue
    tot["refused"] += 1
    res = d.get("result")
    content = res.get("content") if isinstance(res, dict) else res
    txt = "\n".join(c.get("text", "") for c in content) if isinstance(content, list) else str(content)
    ms = re.findall(r"^- ([\w\.\[\]]+) \((\w+)\)", txt, re.M)
    if ms:
        for f, c in set((re.sub(r"\[\d+\]", "[]", f), c) for f, c in ms):
            kinds[f"{f} ({c})"] += 1
    else:
        kinds["其他：" + re.sub(r"\s+", " ", txt.replace("<harness>", "").replace("[error]", ""))[:60]] += 1
print(side, dict(tot))
for k, v in kinds.most_common():
    print(f"  {v} × {k}")
