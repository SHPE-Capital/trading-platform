#!/bin/bash
#SBATCH --job-name=explore-bt
#SBATCH --account=dream_team
#SBATCH --qos=dream_team
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --mem=48gb
#SBATCH --time=12:00:00
#SBATCH --signal=B:USR1@180
#SBATCH --output=/blue/dream_team/juancavallin/momentum/logs/%x-%j.log
set -eo pipefail
M=/blue/dream_team/juancavallin/momentum
module load conda
source activate /blue/dream_team/juancavallin/envs/rm9
export NUMBA_CACHE_DIR=/tmp/$USER-numba; mkdir -p "$NUMBA_CACHE_DIR"
unset ALPACA_DATA_KEY ALPACA_DATA_SECRET
cd $M/research-python-exp
export PYTHONPATH=$PWD/src
W=/tmp/$USER-explore-$SLURM_JOB_ID
OUT=$M/explore-bt-$SLURM_JOB_ID
mkdir -p "$W" "$OUT"
trap 'cp -f "$W"/*.json "$W"/report.md "$OUT"/ 2>/dev/null || true; rm -rf "$W"' EXIT
df -h /tmp | tail -1
echo "== smoke (30 symbols)"
python -u scripts/momentum/explore_backtest.py all --store $M/store --work "$W/smoke" --limit 30 --workers 2 | tail -5
rm -rf "$W/smoke"
echo "== full"
python -u scripts/momentum/explore_backtest.py all --store $M/store --work "$W" --workers 4
