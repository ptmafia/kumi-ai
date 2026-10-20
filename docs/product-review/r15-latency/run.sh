#!/bin/zsh
# r15 latency 稳定性对照：三侧同时跑（基线 main a63e01ee、A/A = main + live-cache.ts 一行注释、修后 fix/r15-latency），
# 各用独立假平台（每个平台请求先等 FAKE_DELAY_MS）与独立副本，各自生产构建。不碰 3008、不读 .env。
# 假平台端口先确认空闲，被占用就不跑这一侧（不复用别人的假平台）。
SIDES=${SIDES:?}
ROUNDS=${ROUNDS:-"1 2 3"}
OUT=${OUT:-/tmp/fix-r15-latency/stab}
DELAY=${DELAY:-3000}
mkdir -p "$OUT"
export TSX_DISABLE_CACHE=1
ML=""
for l in zh en ja ko es de fr pt-BR th vi id zh-en ja-en ko-en es-en; do ML="$ML,ML-today@$l,ML-d11@$l"; done
CASESB="S-today,S-yesterday,S-meta-week,S-today-en,S-week-ja,S-meta-week-how,S-next-click,S-roas-month$ML"
side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-$1"
  if lsof -nP -iTCP:$PORT -sTCP:LISTEN > /dev/null; then echo "$name 端口 $PORT 已被占用，不跑"; return 1; fi
  (cd "$W" && WT="$W" FAKE_PORT=$PORT FAKE_DELAY_MS=$DELAY node --import tsx scripts/stability/fake.mjs > "$OUT/$name-fake.log" 2>&1 &)
  sleep 5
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
