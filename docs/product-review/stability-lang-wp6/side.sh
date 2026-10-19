#!/bin/zsh
# 一侧的稳定性矩阵：起假平台 → 建库副本 → 3 轮 232 用例 → 停假平台。用法：side.sh <name> <tree> <fakePort>
name=$1; tree=$2; port=$3
log=/tmp/wp6stab/m-$name.log
cd $tree
WT=$tree FAKE_PORT=$port node --import tsx $tree/scripts/stability/fake.mjs > /tmp/wp6stab/m-fake-$name.log 2>&1 &
fake=$!
echo "fake pid $fake" >> $log
sleep 5
STAB_ROOT=/tmp/wp6stab/m-root-$name STAB_W=$tree GATE_FAKE_URL=http://127.0.0.1:$port node --import tsx $tree/scripts/stability/setup.mjs >> $log 2>&1
cd /tmp/wp6stab/min
STAB_ROOT=/tmp/wp6stab/m-root-$name STAB_W=$tree STAB_FAKE_URL=http://127.0.0.1:$port node --import tsx /tmp/wp6stab/min/scripts/stability/stab.mjs --model ds --repeats 3 --concurrency 3 --tag $name --cases "$(cat /tmp/wp6stab/cases.txt)" >> $log 2>&1
kill $fake
echo SIDE-DONE >> $log
