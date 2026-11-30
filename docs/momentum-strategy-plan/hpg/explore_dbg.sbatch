#!/bin/bash
#SBATCH --job-name=explore-dbg
#SBATCH --account=dream_team
#SBATCH --qos=dream_team
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=2
#SBATCH --mem=16gb
#SBATCH --time=00:40:00
#SBATCH --output=/blue/dream_team/juancavallin/momentum/logs/%x-%j.log
M=/blue/dream_team/juancavallin/momentum
module load conda
source activate /blue/dream_team/juancavallin/envs/rm9
export NUMBA_CACHE_DIR=/tmp/$USER-numba; mkdir -p "$NUMBA_CACHE_DIR"
cd $M/research-python-exp; export PYTHONPATH=$PWD/src
W=/tmp/$USER-dbg-$SLURM_JOB_ID; mkdir -p $W
for ph in build clean run report; do
  echo "== $ph"; python -X faulthandler -u scripts/momentum/explore_backtest.py $ph --store $M/store --work $W --limit 30 --workers 1 2>&1 | tail -40
  echo "exit=${PIPESTATUS[0]}"; [ "${PIPESTATUS[0]}" = 0 ] || break
done
du -sh $W; rm -rf $W
