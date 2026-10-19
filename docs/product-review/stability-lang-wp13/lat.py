import json,sys,glob,statistics,re,collections
D=sys.argv[1]
def load(s):
  rs=[]
  for p in sorted(glob.glob(f"{D}/{s}-[rd]*.jsonl")): rs+=[json.loads(l) for l in open(p) if l.strip()]
  return rs
B,A,R=load('base'),load('aa'),load('branch')
def med(rs,cid,k='firstTextMs'):
  xs=[r[k] for r in rs if r['caseId']==cid and r[k] is not None]
  return statistics.median(xs) if xs else None
g=collections.defaultdict(lambda:[[],[]])
for cid in {r['caseId'] for r in B}:
  m=re.match(r'(ML-[a-z0-9-]+)@',cid); key=m.group(1) if m else cid
  b=med(B,cid); a=med(A,cid); r=med(R,cid)
  if b is None: continue
  if r is not None: g[key][0].append(r-b)
  if a is not None: g[key][1].append(a-b)
for k,(br,aa) in sorted(g.items()):
  print(f"{k:24} branch−base {round(statistics.median(br)) if br else '-':>7} (n{len(br)})   aa−base {round(statistics.median(aa)) if aa else '-':>7}")
