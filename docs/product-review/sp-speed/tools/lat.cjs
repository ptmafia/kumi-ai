const {DatabaseSync}=require("node:sqlite");
const db=new DatabaseSync("/tmp/kumi-sp-data/kumi.sqlite",{readOnly:true});
const a=require("./cm.json");
const q=(a,p)=>{const s=[...a].sort((x,y)=>x-y);return s[Math.min(s.length-1,Math.floor(p*s.length))]};
const pr=db.prepare("select data,createdAt from events where type='tool_progress' and json_extract(data,'$.callId')=?");
const per={Meta:[],Shopify:[]}; const tail={Meta:[],Shopify:[]}; const timeouts={Meta:0,Shopify:0}; const n={Meta:0,Shopify:0};
for(const o of a){ if(!o.nprog) continue; const ev=pr.all(o.callId);
  for(const P of ["Meta","Shopify"]){ const xs=ev.map(e=>({t:e.createdAt,it:JSON.parse(e.data).items.find(i=>i.platform===P)})).filter(x=>x.it);
    if(!xs.length) continue; n[P]++;
    const done=xs.find(x=>x.it.done>=1&&x.it.done===x.it.total); 
    if(done){ per[P].push(done.t-o.t0); tail[P].push(o.ms-(done.t-o.t0)); } else timeouts[P]++;
  }}
for(const P of ["Meta","Shopify"]) console.log(P,"calls",n[P],"reachedAllDone",per[P].length,"neverDone",timeouts[P],"fetch-done p50",q(per[P],.5),"p90",q(per[P],.9),"after-fetch p50",q(tail[P],.5),"p90",q(tail[P],.9));
