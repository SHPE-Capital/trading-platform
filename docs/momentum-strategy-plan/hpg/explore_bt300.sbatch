#!/bin/bash
#SBATCH --job-name=explore-bt300
#SBATCH --account=dream_team
#SBATCH --qos=dream_team
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --mem=32gb
#SBATCH --time=02:00:00
#SBATCH --output=/blue/dream_team/juancavallin/momentum/logs/%x-%j.log
set -eo pipefail
M=/blue/dream_team/juancavallin/momentum
module load conda
source activate /blue/dream_team/juancavallin/envs/rm9
export NUMBA_CACHE_DIR=/tmp/$USER-numba; mkdir -p "$NUMBA_CACHE_DIR"
unset ALPACA_DATA_KEY ALPACA_DATA_SECRET
cd $M/research-python-exp; export PYTHONPATH=$PWD/src
W=/tmp/$USER-explore300-$SLURM_JOB_ID; OUT=$M/explore-bt300-$SLURM_JOB_ID; mkdir -p "$W" "$OUT"
trap 'cp -f "$W"/*.json "$W"/report.md "$OUT"/ 2>/dev/null || true; rm -rf "$W"' EXIT
python -u scripts/momentum/explore_backtest.py all --store $M/store --work "$W" --limit 300 --workers 4
