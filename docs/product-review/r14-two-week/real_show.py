# 真实复跑记录的摘要：每次的取数参数、卡片结果里的逐行事实、最后的回答。用法：python3 -I real_show.py <real-*.jsonl>
import json, sys
for line in open(sys.argv[1], encoding="utf8"):
    r = json.loads(line)
    print(f"=== 第 {r['i']} 次 {r['status']} {round((r.get('totalMs') or 0) / 1000)}s")
    for m in r["metrics"]:
        a = m["args"]
        print("  取数", a.get("metric"), json.dumps(a.get("period"), ensure_ascii=False), a.get("compare") or "", a.get("periodQuote") or "", "错误" if m["isError"] else "")
    for c in r["cards"]:
        print("  卡片", "退回" if c["isError"] else "成功", (c["args"] or {}).get("subtitle", ""))
        print("   ", c["result"][:900].replace("\n", " "))
    print("  回答", (r["reply"] or "").replace("\n", " "))
