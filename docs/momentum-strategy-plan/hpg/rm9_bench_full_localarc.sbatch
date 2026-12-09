#!/bin/bash
#SBATCH -J rm9-bench-localarc
#SBATCH --account=dream_team
#SBATCH --qos=dream_team
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=8
#SBATCH --mem=48gb
#SBATCH --time=06:00:00
#SBATCH --output=/blue/dream_team/juancavallin/momentum/rm9-full-01/logs/%x-%j.log
# Full benchmark with BOTH the run root and a copy of the sealed archive on node-local disk.
set -uo pipefail
module load conda
source activate /blue/dream_team/juancavallin/envs/rm9
cd /blue/dream_team/juancavallin/momentum/research-python-rm9
T=/tmp/$USER-$SLURM_JOB_ID; mkdir -p "$T/numba"
export NUMBA_CACHE_DIR="$T/numba"
unset ALPACA_DATA_KEY ALPACA_DATA_SECRET
echo "copying sealed archive to node-local disk"; date
cp -r /blue/dream_team/juancavallin/momentum/rm9-full-data "$T/archive"; date
( cd /blue/dream_team/juancavallin/momentum/rm9-full-data && find . -type f | sort | xargs sha256sum | sha256sum ) > "$T/src.sum"
( cd "$T/archive" && find . -type f | sort | xargs sha256sum | sha256sum ) > "$T/dst.sum"
cmp "$T/src.sum" "$T/dst.sum" && echo "archive copy verified identical" || { echo "ARCHIVE COPY MISMATCH"; exit 4; }
ROOT=$T/root; A=$T/archive
OUT=/blue/dream_team/juancavallin/momentum/rm9-full-bench-localarc-$SLURM_JOB_ID
trap 'mkdir -p "$OUT"; cp -r "$ROOT/." "$OUT/" 2>/dev/null; echo "copied results to $OUT"' EXIT
python -u scripts/momentum/rm9.py benchmark --mode full --approximate-master --root "$ROOT" --archive "$A" --workers "$SLURM_CPUS_PER_TASK"; rc=$?
echo "benchmark exit=$rc"; exit $rc
