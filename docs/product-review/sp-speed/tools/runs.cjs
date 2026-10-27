// 含 compute_metric 的运行：整次耗时拆成 模型请求 / 计算指标 / 其它工具 / 等确认 / 其余
const {DatabaseSync}=require("node:sqlite");
const db=new DatabaseSync("/tmp/kumi-sp-data/kumi.sqlite",{readOnly:true});
const runs=db.prepare("select r.id,r.workspaceId ws,r.createdAt,r.finishedAt,r.status,r.turns,r.lane from runs r where r.finishedAt is not null and exists(select 1 from events e where e.runId=r.id and e.type='tool_started' and json_extract(e.data,'$.name')='计算指标')").all();
const sp=db.prepare("select name,attributes,startedAt,endedAt from spans where runId=?");
const q=(a,p)=>{const s=[...a].sort((x,y)=>x-y);return s[Math.min(s.length-1,Math.floor(p*s.length))]};
const rows=[];
for(const r of runs){
  const s=sp.all(r.id); let model=0,cm=0,tool=0,appr=0,nModel=0,nCm=0, firstText=null;
  for(const x of s){const d=x.endedAt-x.startedAt; const a=JSON.parse(x.attributes);
    if(x.name==="kumi.model.request"){model+=d;nModel++;}
    else if(x.name==="kumi.tool"){ if(a.tool==="计算指标"){cm+=d;nCm++;} else tool+=d; }
    else if(x.name==="kumi.approval.wait") appr+=d;
    else if(x.name==="kumi.run.speed") firstText=a.firstTextMs;
  }
  const total=r.finishedAt-r.createdAt;
  rows.push({id:r.id,ws:r.ws,day:new Date(r.createdAt).toISOString().slice(0,10),total,model,nModel,cm,nCm,tool,appr,other:total-model-cm-tool-appr,firstText});
}
require("fs").writeFileSync("/tmp/kumi-sp-tools/runs.json",JSON.stringify(rows));
const pick=(k)=>rows.map(r=>r[k]);
console.log("runs",rows.length);
for(const k of ["total","model","nModel","cm","nCm","tool","appr","other"]) console.log(k.padEnd(7),"p50",q(pick(k),.5),"p90",q(pick(k),.9),"sum",pick(k).reduce((a,b)=>a+b,0));
const nw=rows.filter(r=>r.appr<1000); const T=nw.reduce((a,r)=>a+r.total,0);
console.log("no-approval runs",nw.length,"share model",(nw.reduce((a,r)=>a+r.model,0)/T).toFixed(2),"cm",(nw.reduce((a,r)=>a+r.cm,0)/T).toFixed(2),"tool",(nw.reduce((a,r)=>a+r.tool,0)/T).toFixed(2),"other",(nw.reduce((a,r)=>a+r.other,0)/T).toFixed(2));
const slow=nw.filter(r=>r.total>=q(nw.map(r=>r.total),.9)); const Ts=slow.reduce((a,r)=>a+r.total,0);
console.log("slowest10% n",slow.length,"share model",(slow.reduce((a,r)=>a+r.model,0)/Ts).toFixed(2),"cm",(slow.reduce((a,r)=>a+r.cm,0)/Ts).toFixed(2),"tool",(slow.reduce((a,r)=>a+r.tool,0)/Ts).toFixed(2),"nModel p50",q(slow.map(r=>r.nModel),.5),"nCm p50",q(slow.map(r=>r.nCm),.5));
