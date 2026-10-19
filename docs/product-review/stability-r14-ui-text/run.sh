#!/bin/zsh
# r14-ui-text 稳定性对照：三侧同时跑（基线 main 0df39c9e、A/A = main + load_skill 说明末尾一个空格、修后 fix/r14-ui-text），
# 各用独立假平台与独立副本（scripts/stability/setup.mjs：3008 库只读备份 + 门槛种子），各自生产构建（事先 npm run build）。
# 不碰 3008、不读 .env。用法：SIDES="base:/tmp/r14ui-base:47931 aa:/tmp/r14ui-aa:47932 branch:<worktree>:47933" ROUNDS="1 2" zsh run.sh
# 用例：--caps 1,12,13（能力 1、ML-* 15 种写法、多语言问数 / 确认卡）+ --cases T-week,T-stock,T-color,T-handle（改动涉及的说明：自然周、库存提醒、同名几件、主推）
SIDES=${SIDES:?}
ROUNDS=${ROUNDS:-"1 2"}
OUT=${OUT:-/tmp/r14ui-stab}
mkdir -p "$OUT"
export TSX_DISABLE_CACHE=1
side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-$1"
  if ! lsof -nP -iTCP:$PORT -sTCP:LISTEN > /dev/null; then
    (cd "$W" && WT="$W" FAKE_PORT=$PORT node --import tsx scripts/stability/fake.mjs > "$OUT/$name-fake.log" 2>&1 &)
    sleep 5
  fi
  for r in ${=ROUNDS}; do
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-$r.log" 2>&1) || { echo "$name 第 $r 轮准备失败"; continue; }
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --caps 1,12,13 > "$OUT/$name-r${r}A.log" 2>&1)
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --cases T-week,T-stock,T-color,T-handle > "$OUT/$name-r${r}B.log" 2>&1)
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
