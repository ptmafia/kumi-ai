#!/bin/zsh
# pg 全量分 4 组、各用独立库（kumi_genchk_g1..4，5433 的 kumi-pg 容器）并行跑；结果写 $OUT/pg-g*.log
# 用法（cwd = worktree）：zsh docs/product-review/generalize-check/pg-groups.sh
OUT=${OUT:-/tmp/fix-generalize-check/pg}
mkdir -p "$OUT"
files=(tests/*.test.ts)
n=${#files}
per=$(( (n + 3) / 4 ))
for g in 1 2 3 4; do
  start=$(( (g - 1) * per + 1 ))
  end=$(( g * per ))
  chunk=(${files[$start,$end]})
  TSX_DISABLE_CACHE=1 TEST_DB=pg DB_SMOKE=1 TEST_PG_URL=postgres://postgres:postgres@127.0.0.1:5433/kumi_genchk_g$g node --import tsx --test --test-concurrency=1 $chunk > "$OUT/pg-g$g.log" 2>&1 &
done
wait
for g in 1 2 3 4; do echo "g$g"; grep -E "^ℹ (tests|pass|fail)" "$OUT/pg-g$g.log"; done
