#!/bin/bash
#SBATCH --job-name=sqlite-bisect
#SBATCH --account=dream_team
#SBATCH --qos=dream_team
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=1
#SBATCH --mem=8gb
#SBATCH --time=00:15:00
#SBATCH --output=/blue/dream_team/juancavallin/momentum/logs/%x-%j.log
M=/blue/dream_team/juancavallin/momentum
module load conda
source activate /blue/dream_team/juancavallin/envs/rm9
cp $M/store/archive_manifest.sqlite /tmp/$USER-man.sqlite
cat > /tmp/$USER-b.py <<'PY'
import sys, importlib
for m in sys.argv[2].split(","):
    if m: importlib.import_module(m)
import sqlite3
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
n = sum(1 for _ in db.execute("select feed,timeframe,adjustment,symbol,period,file,rows,win_start,win_end,complete from units"))
print("OK", n)
PY
for mods in "" numpy pandas pyarrow pyarrow.parquet scipy.stats psutil yaml numba "numpy,pandas,pyarrow.parquet,numba"; do
  for f in $M/store/archive_manifest.sqlite /tmp/$USER-man.sqlite; do
    r=$(python /tmp/$USER-b.py $f "$mods" 2>&1 | tail -1 | cut -c1-40); echo "[${mods:-none}] $(basename $(dirname $f)) -> ${r:-CRASH rc=$?}"
  done
done
rm -f /tmp/$USER-man.sqlite
