import json, sys
for p in sys.argv[1:]:
    d = json.load(open(p))
    w = d['write']
    print(p.split('/')[-1], 'pass', w['pass'], 'contentLang', w['contentLang'], w['byLang'])
    bad = {}
    for r in w['rows']:
        if r.get('contentLangOk') is False and r['lang'] not in ('zh', 'ja'):
            bad[r['id']] = bad.get(r['id'], 0) + 1
    print('   wrong-language by case:', bad)
