const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync("/tmp/kumi-sp-data/kumi.sqlite",{readOnly:true});
const st=new Map();for(const e of db.prepare("select data,createdAt,workspaceId from events where type='tool_started' and json_extract(data,'$.name')='查找对象'").all()){const d=JSON.parse(e.data);st.set(d.callId,{args:d.args,t:e.createdAt,ws:e.workspaceId})}
const out=[];
for(const e of db.prepare("select data from events where type='tool_finished' and json_extract(data,'$.name')='查找对象' order by id").all()){const d=JSON.parse(e.data);const s=st.get(d.callId);const txt=(d.result?.content||[]).map(c=>c.text||"").join("");
let j=null;try{j=JSON.parse(txt.replace(/^\[step:[^\]]*\]/,""))}catch{}
out.push({t:new Date(s?.t+8*3600e3).toISOString().slice(5,16),ws:s?.ws.slice(-4),args:s?.args,isError:d.isError,match:j?.match??j?.status??null,txt:txt})}
require("fs").writeFileSync("re.json",JSON.stringify(out,null,1));
const c={};for(const o of out){c[o.match]=(c[o.match]||0)+1};console.log(out.length,c);
