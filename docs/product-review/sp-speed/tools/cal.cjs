const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync("/tmp/kumi-sp-data/kumi.sqlite",{readOnly:true});
const a=require("./cm.json");const q=(a,p)=>{const s=[...a].sort((x,y)=>x-y);return s.length?s[Math.min(s.length-1,Math.floor(p*s.length))]:null};
const pr=db.prepare("select data,createdAt from events where type='tool_progress' and json_extract(data,'$.callId')=?");
const heavy=/ROAS|转化|CPA|单次转化/; const cls={};
for(const o of a){ if(o.t0<Date.parse("2026-10-17T00:00Z"))continue; const ev=pr.all(o.callId).map(e=>({t:e.createdAt-o.t0,it:JSON.parse(e.data).items}));
 const meta=ev.filter(e=>e.it.some(i=>i.platform==="Meta")); if(!meta.length) continue;
 const first=meta.find(e=>e.it.find(i=>i.platform==="Meta").done>=1); const total=Math.max(...meta.map(e=>e.it.find(i=>i.platform==="Meta").total));
 const daily=JSON.stringify(o.args).includes("date")||JSON.stringify(o.args).includes("grain");
 const k=(heavy.test(o.args.metric)?"heavy":"light")+(daily?"-daily":"-agg")+(total>1?"-multi":"-1");
 (cls[k]=cls[k]||{done:[],never:0,ms:[]}); if(first) cls[k].done.push(first.t); else cls[k].never++; cls[k].ms.push(o.ms);
}
for(const [k,v] of Object.entries(cls)) console.log(k,"n",v.done.length+v.never,"never",v.never,"firstDone p50",q(v.done,.5),"p90",q(v.done,.9),"| call p50",q(v.ms,.5),"p90",q(v.ms,.9));
