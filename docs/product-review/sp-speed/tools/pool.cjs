const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync("/tmp/kumi-sp-data/kumi.sqlite",{readOnly:true});
const titles=new Set();
for(const e of db.prepare("select data from events where type='tool_finished' and (json_extract(data,'$.name') in ('计算指标','查找对象','查询对象','展示卡片'))").all()){
  const d=JSON.parse(e.data); const t=(d.result?.content||[]).map(c=>c.text||"").join("")+JSON.stringify(d.result?.details??{});
  for(const m of t.matchAll(/"(?:title|label|campaign)":\s*"([^"]{2,140})"/g)) titles.add(m[1].replace(/（(同名 · 第 \d+ 个|[^（）]*)）$/,"").trim());
}
require("fs").writeFileSync("pool.json",JSON.stringify([...titles]));console.log(titles.size);
