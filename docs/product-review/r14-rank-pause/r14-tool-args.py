import json, sys, os, sqlite3
d = sys.argv[1]
db = sqlite3.connect(sys.argv[2])
for f in ["p1-worst3", "p1-pause-chat", "p2-es", "p2-ko", "p2-de", "p2-th", "p2-ja", "p2-mix", "p2r-de1", "p2r-es1", "p2r-zh1", "p2r-zh2"]:
    j = json.load(open(os.path.join(d, f + ".json")))
    rid = j["runInfo"][0]["id"]
    rows = db.execute("select data from events where runId=? and type='tool_started' order by id", (rid,)).fetchall()
    ut = db.execute("select data from events where runId=? and type='run_started'", (rid,)).fetchone()
    q = ""
    if ut:
        try:
            q = json.loads(ut[0]).get("input", "")[:80]
        except Exception:
            q = ut[0][:200]
    print("##", f, rid, q)
    for (r,) in rows:
        x = json.loads(r)
        if x["name"] in ("计算指标", "查询对象") or x["name"].startswith("本体动作"):
            print("   ", x["name"], json.dumps(x["args"], ensure_ascii=False)[:400])
