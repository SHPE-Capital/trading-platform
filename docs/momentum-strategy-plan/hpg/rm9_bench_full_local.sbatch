#!/bin/bash
#SBATCH -J rm9-bench-full
#SBATCH --account=dream_team
#SBATCH --qos=dream_team
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=8
#SBATCH --mem=48gb
#SBATCH --time=06:00:00
#SBATCH --output=/blue/dream_team/juancavallin/momentum/rm9-full-01/logs/%x-%j.log
# Full-mode benchmark. Run root on node-local disk; results copied back to /blue on exit.
set -uo pipefail
module load conda
source activate /blue/dream_team/juancavallin/envs/rm9
cd /blue/dream_team/juancavallin/momentum/research-python-rm9
T=/tmp/$USER-$SLURM_JOB_ID; mkdir -p "$T/numba"
export NUMBA_CACHE_DIR="$T/numba"
unset ALPACA_DATA_KEY ALPACA_DATA_SECRET
ROOT=$T/root; A=/blue/dream_team/juancavallin/momentum/rm9-full-data
OUT=/blue/dream_team/juancavallin/momentum/rm9-full-bench-$SLURM_JOB_ID
trap 'mkdir -p "$OUT"; cp -r "$ROOT/." "$OUT/" 2>/dev/null; echo "copied results to $OUT"' EXIT
python -u scripts/momentum/rm9.py benchmark --mode full --root "$ROOT" --archive "$A" --workers "$SLURM_CPUS_PER_TASK"; rc=$?
echo "benchmark exit=$rc"; exit $rc
