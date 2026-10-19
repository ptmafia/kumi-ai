#!/bin/zsh
# WP13 稳定性对照：几侧同时跑（默认三侧：基线 main、A/A（main 加一个无意义空格，量首字的批次噪声）、修后 lang/wp13-intent），
# 各用独立假平台与独立副本。方法同 scripts/stability/：3008 库只读备份 + 门槛种子做副本（setup.mjs；副本里带上服务端自己解密连接要用的
# .encryption-key，脚本不读它的内容），各侧自己生产构建、随机端口；不碰 3008、不读 .env。
#
# 用法（在本分支 worktree 根目录）：
#   SIDES="base:<main worktree>:47441 aa:<main+空格 worktree>:47442 branch:$PWD:47443" REPEATS=3 zsh docs/product-review/stability-lang-wp13/run.sh
# 结果：$OUT/<side>-r<轮>.jsonl（默认 OUT=data/stab-wp13），副本在 $OUT/root-<side>，用完删掉。
#
# 用例：
#   A. --caps 1,2,3,8,12：能力 1（含 Q1-today、TD-overview、Q6-missing）、2、3、8（含 I-vg-app）、12（ML-*：ML-today / d11 / rank / ask / pause / build × 15 种写法）；
#   B. --cases（only 用例要点名）：S-today、S-today-en、Q6-missing-es / ko / de / pt / th / ja、ML-intent-today / rule / schedule × 15 种写法。
# 基线一侧没有本分支新加的用例：跑之前把本分支的 cases.mjs 拷过去，跑完还原。
BR_W=${BR_W:-$(cd "$(dirname "$0")/../../.." && pwd)}
SIDES=${SIDES:?例如 "base:/path/main:47441 branch:$BR_W:47443"}
REPEATS=${REPEATS:-3}
OUT=${OUT:-$BR_W/data/stab-wp13}
mkdir -p "$OUT"
export TSX_DISABLE_CACHE=1

LANGS=$(cd "$BR_W" && node --import tsx -e 'const m = await import("./server/evals/multilingual/langs.ts"); console.log(m.LANGS.join(" "))')
CASES_B="S-today,S-today-en,Q6-missing-es,Q6-missing-ko,Q6-missing-de,Q6-missing-pt,Q6-missing-th,Q6-missing-ja"
for m in ML-intent-today ML-intent-rule ML-intent-schedule; do for l in ${=LANGS}; do CASES_B="$CASES_B,$m@$l"; done; done

side() {
  local name=$1 W=$2 PORT=$3 ROOT="$OUT/root-$1"
  [[ "$W" != "$BR_W" ]] && cp "$BR_W/scripts/stability/cases.mjs" "$W/scripts/stability/cases.mjs"
  (cd "$W" && npm run build > "$OUT/$name-build.log" 2>&1) || { echo "$name 构建失败"; return 1; }
  WT="$W" FAKE_PORT=$PORT node --import tsx "$W/scripts/stability/fake.mjs" > "$OUT/$name-fake.log" 2>&1 &
  local FAKE_PID=$!
  sleep 5
  for r in $(seq 1 $REPEATS); do
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-$r.log" 2>&1) || { echo "$name 第 $r 轮准备失败"; continue; }
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --caps 1,2,3,8,12 > "$OUT/$name-r${r}A.log" 2>&1)
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r" --cases "$CASES_B" > "$OUT/$name-r${r}B.log" 2>&1)
    mv "$ROOT/runs.jsonl" "$OUT/$name-r$r.jsonl" 2>/dev/null
    echo "$name 第 $r 轮完成"
  done
  kill $FAKE_PID 2>/dev/null
  [[ "$W" != "$BR_W" ]] && (cd "$W" && git checkout -- scripts/stability/cases.mjs)
  rm -rf "$ROOT"
}

for s in ${=SIDES}; do
  IFS=: read -r n w p <<< "$s"
  side "$n" "$w" "$p" &
done
wait
echo "完成：$OUT"
