#!/bin/zsh
# r14 稳定性对照：三侧同时跑（基线 main 0df39c9e、A/A = 基线 + load_skill 说明末尾一个空格、修后 fix/r14-rank-pause），
# 各用独立假平台与独立副本（scripts/stability/setup.mjs：3008 库只读备份 + 门槛种子），各自生产构建（事先 npm run build）。
# 用例脚本统一用修后分支的 scripts/stability（S），被测服务按 STAB_W 指到各侧。不碰 3008、不读 .env。
# 用法：S=<分支 worktree> SIDES="base:/tmp/r14-base:47941 aa:/tmp/r14-aa:47942 branch:<worktree>:47943" ROUNDS="1 2 3" zsh run.sh
# 用例：Q3-rank、ML-rank@15 种写法、ML-pause@15 种写法、能力 5（W1/W2/W3/TD-pause）、T-rank-pause（r14 原句「准备暂停」）；另外 zero 场景下 T-rank-zero
SIDES=${SIDES:?}
S=${S:?}
ROUNDS=${ROUNDS:-"1 2 3"}
OUT=${OUT:-/tmp/r14-stab}
mkdir -p "$OUT"
export TSX_DISABLE_CACHE=1
CASES="Q3-rank,W1-pause-approve,W2-pause-reject,W3-budget-approve,TD-pause,T-rank-pause"
for m in ML-rank ML-pause; do for l in zh en ja ko es de fr pt-BR th vi id zh-en ja-en ko-en es-en; do CASES="$CASES,$m@$l"; done; done
side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-$1"
  if ! lsof -nP -iTCP:$PORT -sTCP:LISTEN > /dev/null; then
    (cd "$S" && WT="$W" FAKE_PORT=$PORT node --import tsx scripts/stability/fake.mjs > "$OUT/$name-fake.log" 2>&1 &)
    sleep 6
  fi
  for r in ${=ROUNDS}; do
    curl -s "http://127.0.0.1:$PORT/__ctl/refresh" > /dev/null
    (cd "$S" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-$r.log" 2>&1) || { echo "$name 第 $r 轮准备失败"; continue; }
    (cd "$S" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --cases "$CASES" > "$OUT/$name-r${r}A.log" 2>&1)
    curl -s "http://127.0.0.1:$PORT/__ctl/scenario?name=zero" > /dev/null
    (cd "$S" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --cases T-rank-zero > "$OUT/$name-r${r}B.log" 2>&1)
    curl -s "http://127.0.0.1:$PORT/__ctl/refresh" > /dev/null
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
