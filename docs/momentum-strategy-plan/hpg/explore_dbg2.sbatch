#!/bin/bash
#SBATCH --job-name=explore-dbg2
#SBATCH --account=dream_team
#SBATCH --qos=dream_team
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=2
#SBATCH --mem=16gb
#SBATCH --time=01:00:00
#SBATCH --output=/blue/dream_team/juancavallin/momentum/logs/%x-%j.log
M=/blue/dream_team/juancavallin/momentum
E=/blue/dream_team/juancavallin/envs/rm9
L=/tmp/$USER-env-$SLURM_JOB_ID
export NUMBA_CACHE_DIR=/tmp/$USER-numba; mkdir -p "$NUMBA_CACHE_DIR"
cd $M/research-python-exp; export PYTHONPATH=$PWD/src
W=/tmp/$USER-dbg2-$SLURM_JOB_ID; mkdir -p $W
echo "node $(hostname)"
run() { "$1" -X faulthandler -u scripts/momentum/explore_backtest.py "$2" --store $M/store --work "$3" --limit 30 --workers 1 2>&1 | grep -v "^Extension modules" | tail -6; return ${PIPESTATUS[0]}; }
echo "== A: lustre env x3, build only"
for i in 1 2 3; do run $E/bin/python build $W/a$i; echo "exit=$?"; done
echo "== copying env to local disk"; time cp -a $E $L
echo "== B: local env x3, build only"
for i in 1 2 3; do run $L/bin/python build $W/b$i; echo "exit=$?"; done
echo "== C: local env, full pipeline"
for ph in build clean run report; do run $L/bin/python $ph $W/c; rc=$?; echo "$ph exit=$rc"; [ $rc = 0 ] || break; done
rm -rf $W $L
