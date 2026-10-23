import json,sys
for f in sys.argv[1:]:
  print('==',f)
  for l in open(f):
    r=json.loads(l)
    for k in ['t1','t2']:
        t=r.get(k)
        if not t: continue
        print(r['i'],k,t['status'],'approvals',t.get('approvals') if 'approvals' in t else t.get('notices'),'leak',t['leak'])
        print('  tools:',[ (x['tool'],x['error']) for x in t['tools']])
        for x in t['tools']:
            if x['tool'] in('run_skill_script','bash'): print('   ',x['tool'],':',x['text'][:260].replace('\n',' '))
        print('  answer:',t['answer'][:420].replace('\n',' '))
