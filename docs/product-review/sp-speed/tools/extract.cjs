// 从 3008 只读副本里取「真实问题」的 compute_metric 调用序列（10-17 之后，两个接了真实 Meta / Shopify 的空间），写成重放样本
const a=require("./cm.json");
const KEEP=new Set(["花费","ROAS（平台口径）","转化数（平台口径）","单次转化成本（平台口径）","转化价值（平台口径）","订单数","订单金额","曝光","点击","CTR","CPC","客单价","新客数","新客首单数","新客复购率","点击率","单次点击成本"]);
const WS={ws_091529902726443e8a16cf7e4d4be9de:"demo",ws_083e2f4b988b46a2a2f4077b5920c8b6:"dev"};
const sel=a.filter(o=>WS[o.ws]&&o.t0>=Date.parse("2026-10-17T00:00Z")&&KEEP.has(o.args.metric)).sort((x,y)=>x.t0-y.t0);
const out=[];let dropped=0;
for(const o of sel){const s=JSON.stringify(o.args); if(/"o[a-z0-9]{20}"/.test(s)){dropped++;continue}
 const {ontology,...args}=o.args; out.push({ws:WS[o.ws],run:o.run.slice(-6),t:o.t0,day:new Date(o.t0+8*3600e3).toISOString().slice(0,10),realMs:o.ms,args});}
require("fs").writeFileSync(process.argv[2],JSON.stringify({source:"3008 只读副本 events（tool_started / tool_finished 计算指标），2026-10-17 ~ 10-26",dropped_oid_filters:dropped,calls:out},null,1));
console.log(out.length,"dropped",dropped, "runs",new Set(out.map(x=>x.run)).size);
