#!/bin/zsh
# WP13 稳定性对照（基线 main 与 lang/wp13-intent 各一侧，同时跑，各用独立假平台与独立副本）。
# 方法同 scripts/stability/：3008 库只读备份 + 门槛种子做副本（setup.mjs；副本里带上服务端自己解密连接要用的 .encryption-key，脚本不读它的内容），
# 两侧各自生产构建、随机端口；不碰 3008、不读 .env。
#
# 用法（在本分支 worktree 根目录）：
#   BASE_W=<main 的 worktree> REPEATS=3 zsh docs/product-review/stability-lang-wp13/run.sh
# 结果：$OUT/<side>-<轮>.jsonl（默认 OUT=data/stab-wp13，跑完挑出来放进本目录），副本在 $ROOT_BASE / $ROOT_BR，用完删掉。
#
# 用例：
#   A. --caps 1,2,3,8,12：能力 1（含 Q1-today、TD-overview、Q6-missing）、2、3、8（含 I-vg-app）、12（ML-*：ML-today / d11 / rank / ask / pause / build × 15 种写法）；
#   B. --cases（only 用例要点名）：S-today、S-today-en、Q6-missing-es / ko / de / pt / th / ja、ML-intent-today / rule / schedule × 15 种写法。
set -e
BR_W=${BR_W:-$(cd "$(dirname "$0")/../../.." && pwd)}
BASE_W=${BASE_W:?要指向 main 的 worktree}
REPEATS=${REPEATS:-3}
OUT=${OUT:-$BR_W/data/stab-wp13}
ROOT_BASE=${ROOT_BASE:-$BR_W/data/stab-wp13/root-base}
ROOT_BR=${ROOT_BR:-$BR_W/data/stab-wp13/root-branch}
PORT_BASE=${PORT_BASE:-47391}
PORT_BR=${PORT_BR:-47392}
mkdir -p "$OUT"
export TSX_DISABLE_CACHE=1

LANGS=$(cd "$BR_W" && node --import tsx -e 'const m = await import("./server/evals/multilingual/langs.ts"); console.log(m.LANGS.join(" "))')
CASES_B="S-today,S-today-en,Q6-missing-es,Q6-missing-ko,Q6-missing-de,Q6-missing-pt,Q6-missing-th,Q6-missing-ja"
for m in ML-intent-today ML-intent-rule ML-intent-schedule; do for l in ${=LANGS}; do CASES_B="$CASES_B,$m@$l"; done; done

side() {
  local name=$1 W=$2 ROOT=$3 PORT=$4
  (cd "$W" && npm run build > "$OUT/$name-build.log" 2>&1)
  WT="$W" FAKE_PORT=$PORT node --import tsx "$W/scripts/stability/fake.mjs" > "$OUT/$name-fake.log" 2>&1 &
  local FAKE_PID=$!
  sleep 3
  for r in $(seq 1 $REPEATS); do
    # 每轮一份新副本（基线与修后同一时刻备份同一个库）
    (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" GATE_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/setup.mjs > "$OUT/$name-setup-$r.log" 2>&1)
    for part in A B; do
      local args
      if [[ $part == A ]]; then args=(--caps 1,2,3,8,12); else args=(--cases "$CASES_B"); fi
      (cd "$W" && STAB_ROOT="$ROOT" STAB_W="$W" STAB_FAKE_URL="http://127.0.0.1:$PORT" node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --tag "$name-r$r$part" "${args[@]}" > "$OUT/$name-r$r$part.log" 2>&1) || true
    done
    cp "$ROOT/runs.jsonl" "$OUT/$name-r$r.jsonl" 2>/dev/null || true
    rm -f "$ROOT/runs.jsonl"
  done
  kill $FAKE_PID 2>/dev/null || true
}

# B 用例名在基线里可能不存在（ML-intent-* 与新加的 Q6-missing-* 是本分支加的）：基线一侧用本分支的 cases.mjs
cp "$BR_W/scripts/stability/cases.mjs" "$OUT/cases.branch.mjs"
cp "$BR_W/scripts/stability/cases.mjs" "$BASE_W/scripts/stability/cases.mjs"
side base "$BASE_W" "$ROOT_BASE" $PORT_BASE &
side branch "$BR_W" "$ROOT_BR" $PORT_BR &
wait
(cd "$BASE_W" && git checkout -- scripts/stability/cases.mjs)
rm -rf "$ROOT_BASE" "$ROOT_BR"
echo "完成：$OUT"
