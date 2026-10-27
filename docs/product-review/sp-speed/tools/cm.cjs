// 3008 只读副本：逐个 compute_metric 调用拆时间（tool_started/finished + tool_progress 时间戳）
const {DatabaseSync}=require("node:sqlite");
const db=new DatabaseSync(process.argv[2]||"/tmp/kumi-sp-data/kumi.sqlite",{readOnly:true});
const starts=new Map();
for (const e of db.prepare("select runId,workspaceId,data,createdAt from events where type='tool_started' and json_extract(data,'$.name')='计算指标'").all()) { const d=JSON.parse(e.data); starts.set(d.callId,{run:e.runId,ws:e.workspaceId,args:d.args,t0:e.createdAt}); }
const prog=new Map();
for (const e of db.prepare("select data,createdAt from events where type='tool_progress'").all()) { const d=JSON.parse(e.data); if(!prog.has(d.callId)) prog.set(d.callId,[]); prog.get(d.callId).push({t:e.createdAt,items:d.items}); }
const out=[];
for (const e of db.prepare("select data,createdAt from events where type='tool_finished' and json_extract(data,'$.name')='计算指标'").all()) {
  const d=JSON.parse(e.data); const s=starts.get(d.callId); if(!s) continue;
  const ms=(d.endedAt??e.createdAt)-(d.startedAt??s.t0);
  const p=prog.get(d.callId)||[];
  const txt=(d.result?.content||[]).map(c=>c.text||"").join("");
  const det=d.result?.details||{};
  const plats={}; for(const x of p) for(const it of x.items){ const k=it.platform; plats[k]=plats[k]||{maxTotal:0,kinds:new Set(),first:x.t,last:x.t}; plats[k].maxTotal=Math.max(plats[k].maxTotal,it.total||0); plats[k].kinds.add(it.kind); plats[k].last=x.t; }
  out.push({callId:d.callId,run:s.run,ws:s.ws,ms,isError:d.isError,args:s.args,nprog:p.length,firstProgMs:p.length?p[0].t-s.t0:null,plats:Object.fromEntries(Object.entries(plats).map(([k,v])=>[k,{total:v.maxTotal,kinds:[...v.kinds]}])),txt:txt.slice(0,300),detKind:det.kind,t0:s.t0});
}
require("fs").writeFileSync("/tmp/kumi-sp-tools/cm.json",JSON.stringify(out));
const q=(a,p)=>{const s=[...a].sort((x,y)=>x-y);return s[Math.min(s.length-1,Math.floor(p*s.length))]};
const live=out.filter(o=>o.nprog>0);
console.log("calls",out.length,"withProgress",live.length);
const msAll=out.map(o=>o.ms); console.log("all p50",q(msAll,.5),"p90",q(msAll,.9));
const msL=live.map(o=>o.ms); console.log("progress p50",q(msL,.5),"p90",q(msL,.9));
// buckets by total calls
const byTot={}; for(const o of live){const tot=Object.values(o.plats).reduce((a,v)=>a+v.total,0); const k=tot<=1?"1":tot<=4?"2-4":tot<=10?"5-10":"11+"; (byTot[k]=byTot[k]||[]).push(o.ms);}
for(const [k,v] of Object.entries(byTot)) console.log("calls",k,"n",v.length,"p50",q(v,.5),"p90",q(v,.9));
const byPlat={}; for(const o of live){const k=Object.keys(o.plats).sort().join("+"); (byPlat[k]=byPlat[k]||[]).push(o.ms);}
for(const [k,v] of Object.entries(byPlat)) console.log("plat",k,"n",v.length,"p50",q(v,.5),"p90",q(v,.9));
const kinds={}; for(const o of live) for(const v of Object.values(o.plats)) for(const k of v.kinds) kinds[k]=(kinds[k]||0)+1; console.log("kinds",kinds);
