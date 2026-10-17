"""列出某一侧 show_card 退回里的每一项（用例、字段、说明）：python3 -I hints.py <side> <runs.jsonl> [正则]"""
import sqlite3, json, re, sys
side, path = sys.argv[1], sys.argv[2]
pat = re.compile(sys.argv[3]) if len(sys.argv) > 3 else None
runs = {json.loads(l)["sessionId"]: json.loads(l)["caseId"] for l in open(path) if l.strip()}
db = sqlite3.connect(f"file:/tmp/wp5/stab-{side}/data/kumi.sqlite?mode=ro", uri=True)
rows = db.execute("select e.data, r.sessionId from events e join runs r on r.id=e.runId where e.type='tool_finished' order by e.id").fetchall()
for d, sid in rows:
    if sid not in runs:
        continue
    d = json.loads(d)
    if d.get("name") != "展示卡片" or not d.get("isError"):
        continue
    res = d.get("result")
    content = res.get("content") if isinstance(res, dict) else res
    txt = "\n".join(c.get("text", "") for c in content) if isinstance(content, list) else str(content)
    for line in txt.split("\n"):
        if line.startswith("- ") and (not pat or pat.search(line)):
            print(runs[sid], sid[-8:], line[:330])
