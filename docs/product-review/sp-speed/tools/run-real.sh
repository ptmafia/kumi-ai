#!/bin/zsh
# 用法：zsh run-real.sh（基线 /tmp/kumi-sp-base、修后 /tmp/kumi-sp 先后跑；假平台都用修后 worktree 里的（和真实 Shopify 一样 customers 不认 created_at））
OUT=${OUT:-/tmp/kumi-sp-real}; mkdir -p $OUT
export TSX_DISABLE_CACHE=1
side() {
  local name=$1 W=$2 PORT=$3 ROOT=$OUT/root-$1
  (cd /tmp/kumi-sp && WT=/tmp/kumi-sp FAKE_PORT=$PORT node --import tsx /tmp/kumi-sp-tools/fake-sp.mjs > $OUT/$name-fake.log 2>&1 & echo $! > $OUT/$name-fake.pid)
  sleep 8
  (cd $W && STAB_ROOT=$ROOT STAB_W=$W GATE_FAKE_URL=http://127.0.0.1:$PORT node --import tsx scripts/stability/setup.mjs > $OUT/$name-setup.log 2>&1) || { echo "$name setup failed"; kill $(cat $OUT/$name-fake.pid); return; }
  # 修后：这个空间的公共本体是 3008 早先套的 Shopify 数据包（客户来源写的 created_at），等于重新套一次修后的数据包——只换客户来源的筛选字段
  [ "$name" = "branch" ] && node -e '
const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1]);
const r=db.prepare("select id,draft,published from asset_ontologies where workspaceId=? and slug=?").get("ws_083e2f4b988b46a2a2f4077b5920c8b6","core");
const fix=(s)=>{const d=JSON.parse(s);for(const t of d.types??[])for(const src of t.sources??[])if(src.action==="list_customers"&&src.input?.variables?.query)src.input.variables.query=src.input.variables.query.replace(/created_at:/g,"customer_date:");return JSON.stringify(d)};
db.prepare("update asset_ontologies set draft=?, published=? where id=?").run(fix(r.draft),fix(r.published),r.id);console.log("patched customers query");' $ROOT/data/kumi.sqlite >> $OUT/$name-setup.log
  (cd $W && STAB_ROOT=$ROOT STAB_W=$W STAB_FAKE_URL=http://127.0.0.1:$PORT SIDE=$name OUT=$OUT/$name.jsonl RUNS=${RUNS:-2} MODELS=${MODELS:-gemini,sonnet} node --import tsx /tmp/kumi-sp-tools/compare.mjs > $OUT/$name.log 2>&1)
  kill $(cat $OUT/$name-fake.pid) 2>/dev/null
  echo "$name done $(date +%H:%M)"
}
${SKIP_BASE:+:} side base /tmp/kumi-sp-base 47681 &
${SKIP_BRANCH:+:} side branch /tmp/kumi-sp 47682 &
wait
