import json,sys
import os
case=sys.argv[1]; field=sys.argv[2] if len(sys.argv)>2 else None
for l in open(os.environ.get("STAB_ROOT", "/tmp/stab") + "/runs.jsonl"):
    r=json.loads(l)
    if r['caseId']!=case or r.get('tag') in ('smoke','A0-discard'): continue
    print(r['model'],r['repeat'],r['pass'],r['sessionId'],r['reason'][:200])
    if field: print('   ',str(r.get(field))[:1500])
