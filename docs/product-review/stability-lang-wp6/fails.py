# 两侧失败的用例与原因（WP6 对照排查用）：python3 -I fails.py <基线 jsonl> <A/A jsonl> <分支 jsonl>
import json, sys, collections
sides = {}
for name, f in zip(["base", "aa", "branch"], sys.argv[1:4]):
    sides[name] = [json.loads(l) for l in open(f) if l.strip()]
for name, rs in sides.items():
    print("==", name, sum(not r["pass"] for r in rs), "fails")
    for r in rs:
        if not r["pass"]:
            print(f"  {r['caseId']}#{r['repeat']} {r['reason'][:260]}")
