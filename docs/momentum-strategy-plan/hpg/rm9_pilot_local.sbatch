#!/bin/bash
#SBATCH -J rm9-pilot-local
#SBATCH --account=dream_team
#SBATCH --qos=dream_team
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --mem=16gb
#SBATCH --time=04:00:00
#SBATCH --output=/blue/dream_team/juancavallin/momentum/rm9-pilot-01/logs/%x-%j.log
# Run root on node-local disk (memory-mapped prepared arrays misbehave on Lustre); results copied back.
set -uo pipefail
module load conda
source activate /blue/dream_team/juancavallin/envs/rm9
cd /blue/dream_team/juancavallin/momentum/research-python-rm9
T=/tmp/$USER-$SLURM_JOB_ID; mkdir -p "$T/numba"
export NUMBA_CACHE_DIR="$T/numba"
unset ALPACA_DATA_KEY ALPACA_DATA_SECRET
ROOT=$T/root; A=/blue/dream_team/juancavallin/momentum/rm9-pilot-data
OUT=/blue/dream_team/juancavallin/momentum/rm9-pilot-local-$SLURM_JOB_ID
trap 'mkdir -p "$OUT"; cp -r "$ROOT/." "$OUT/" 2>/dev/null; echo "copied results to $OUT"' EXIT
for P in benchmark run; do
  python -u scripts/momentum/rm9.py $P --mode pilot --root "$ROOT" --archive "$A" --workers "$SLURM_CPUS_PER_TASK" > "$T/$P.out"; rc=$?
  echo "$P exit=$rc"; tail -1 "$T/$P.out" | cut -c1-300; [ $rc -eq 0 ] || exit $rc
done
python -u scripts/momentum/rm9.py verify --mode pilot --deep --root "$ROOT" --archive "$A" | tail -1 | cut -c1-300
echo "verify exit=${PIPESTATUS[0]}"
