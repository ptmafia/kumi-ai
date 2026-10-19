#!/bin/zsh
# r14 latency 稳定性对照：三侧同时跑（基线 main 0df39c9e、A/A = main + compute_metric 说明末尾一个空格、修后 fix/r14-latency），
# 各用独立假平台（每个平台请求先等 FAKE_DELAY_MS）与独立副本，各自生产构建。不碰 3008、不读 .env。
SIDES=${SIDES:?}
ROUNDS=${ROUNDS:-"1 2 3"}
OUT=${OUT:-/tmp/r14lat/stab}
DELAY=${DELAY:-3000}
mkdir -p "$OUT"
export TSX_DISABLE_CACHE=1
ML=""
for l in zh en ja ko es de fr pt-BR th vi id zh-en ja-en ko-en es-en; do ML="$ML,ML-today@$l,ML-d11@$l"; done
CASESB="S-today,S-yesterday,S-meta-week,S-today-en,S-week-ja,S-meta-week-how,S-next-click,S-roas-month$ML"
side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-$1"
  if ! lsof -nP -iTCP:$PORT -sTCP:LISTEN > /dev/null; then
    (cd "$W" && WT="$W" FAKE_PORT=$PORT FAKE_DELAY_MS=$DELAY node --import tsx scripts/stability/fake.mjs > "$OUT/$name-fake.log" 2>&1 &)
    sleep 5
  fi
  for r in ${=ROUNDS}; do
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-$r.log" 2>&1) || { echo "$name 第 $r 轮准备失败"; continue; }
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --caps 1 > "$OUT/$name-r${r}A.log" 2>&1)
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --cases "$CASESB" > "$OUT/$name-r${r}B.log" 2>&1)
    mv "$ROOT/runs.jsonl" "$OUT/$name-r$r.jsonl" 2>/dev/null
    echo "$name 第 $r 轮完成 $(date +%H:%M)"
  done
  rm -rf "$ROOT"
}
for s in ${=SIDES}; do
  IFS=: read -r n w p <<< "$s"
  side "$n" "$w" "$p" &
done
wait
echo "完成：$OUT"
